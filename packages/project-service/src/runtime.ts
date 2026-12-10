import {
  createProgramStyleServiceV1,
  warmProgramStyleCompilerV1,
  type ProgramStyleServiceV1,
} from "./program-styles.js";
import { effectsAnalysisConfirmationsNote, type KarstVerification } from "./verification.js";
import {
  admitProjectStartupConfigurationV1,
  createRepairSectionV1,
  heldStartDependencyExclusiveV1,
  heldStartSettledV1,
  isRepairableStartupRefusal,
  sectionedHeldRepairAuthoringV1,
  isStartupAssessmentRefusal,
  repairHeldFolderStartV1,
  StartupCaptureStaleError,
  StartupConfirmationRequiredError,
  sameCandidateKeyWire,
  type HeldStartConfirmationPendingV1,
  type HeldStartDependencyGateV1,
  type StartupConfirmationWaitV1,
} from "./startup-admission.js";
import type { NativeWorkspaceBindingV2 } from "@karst/authoring/project-workspace";
import { chmod, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  bindProjectAuthoringAttemptLifecycleV1,
  type NativeAcceptedProjectHistory,
  type ProjectSnapshotV3,
  type SolidCatalogSurface,
} from "@karst/authoring/project-session";
import type { AcceptedProjectRevisionV3, ResolvedDerivationContextV1 } from "@karst/authoring";
import type { AcceptedSourceSnapshotV1 } from "@karst/authoring/project-authoring-wire";
import {
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
} from "@karst/authoring/program-admission";
import {
  createProjectTemplateFillerV1,
  type ProjectTemplateFillerV1,
  type ProgramTemplatePortsV1,
} from "./program-template-fill.js";
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { agentBashFetchV1 } from "@karst/authoring-surface/agent-bash-runner";
import { compileAgentPrompt } from "@karst/authoring-surface/agent-prompt-compiler";
import { AgentProtocolRegistryError } from "@karst/authoring-surface/agent-protocol-registry";
import { createPatchSourceObservationToolsV1 } from "@karst/authoring-surface/patch-source-observation";
import type { JsonValue } from "@karst/chat/protocol";
import { ownDatabaseCleanupStatusV1 } from "@karst/authoring-surface/final-authoring-surface";
import type { CurrentClientApplicationPlanV1, ProjectDependencyFileV1 } from "@karst/atlas";
import {
  captureProjectWorkspace,
  openProjectSourceStores,
  type CapturedProjectWorkspace,
  type ProjectSourceStores,
} from "./bootstrap.js";
import { type ControlProtocolHandler, type ControlServerDependencies } from "./control-server.js";
import type {
  HelmLaunchDependencies,
  HelmProgramConversations,
  HelmProgramLinkV1,
} from "./helm-session.js";
import { HelmProgramRecordMissingError } from "./helm-program-record-missing.js";
import type { SameThreadBoundaryModeV1, ServingEndV1 } from "./boundary-mode.js";
import { openAuthoringEndV1 } from "./serving-proxy.js";
import { closeRuntimeInOrder } from "./runtime-close.js";
import type { AuthoringPortsV1, ServingListeningV1, ServingPortsV1 } from "./runtime-boundary.js";
import {
  createAgentAttachmentRegistry,
  UNDETACHED_GRANT_GRACE_MS,
  releaseAgentGrant,
  type BoundAgentAttachment,
} from "./attachment.js";
import {
  createProjectServiceProtocolHost,
  startAgentServer,
  type ProjectAgentAttachmentPortsV1,
  type ProjectReprintPortV1,
  type RunningAgentServer,
} from "./agent-server.js";
import { createProjectReprint, reprintInChunksV1 } from "./project-reprint.js";
import {
  errorDetail,
  isProjectDiagnosticError,
  lifecycleDiagnosticError,
  type ProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import {
  agentAttachmentNotDetachedRow,
  agentAttachmentRefused,
  conversationInstructionSetGone,
  projectHistoryStartupUpgradeHeld,
  projectStartupUpgradeHeld,
  type StartupUpgradeHeldReasonV1,
  projectHostFailed,
  projectPromotionAuthorityFailed,
  projectPromotionHeld,
  projectRuntimeFailed,
  type ProjectRuntimeFailureComponent,
} from "./diagnostics.js";
import type { ProjectMutationLease } from "./mutation-lease.js";
import { nodeHostNetworkFacts, nodeHttpEndpoints, nodeOwnedDirectory } from "@karst/os/node";
import { BrowserRuntimeProfileError, type BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { hostPhotoService, photoToolHandlers } from "./photo-tools.js";
import {
  controlDependenciesOf,
  nodeProjectConfigurationFileSystem,
  nodeProjectSecretsFileSystem,
  nodeProjectEntropy,
  nodeProjectRootFileSystem,
} from "./node-adapters.js";
import {
  createProjectConfigurationCommands,
  type ProjectConfigurationCommandsV1,
} from "./configuration-commands.js";
import {
  createProjectSecretsCommands,
  savedEnvironmentApply,
  type ProjectSecretsApplyV1,
  type ProjectSecretsCommandsV1,
} from "./project-secrets.js";
import { controlMembers, createAuthorRequests } from "./author-routes.js";
import { serviceEnvironmentFile } from "./service-profile-inputs.js";
import { sameEnvironmentValues, type ProjectEnvironmentFileV1 } from "./project-env.js";
import type { ProjectAcceptedEntitiesReadV1 } from "./project-access-role-admission.js";
import {
  createProjectUserAssertionKey,
  projectUserAssertionSigner,
  acceptedCollectionListing,
  acceptedRulesUnheldRoles,
  projectAuthStartupLines,
  projectAuthStatement,
} from "./project-auth-start.js";
import {
  createProjectLifecycleRoutes,
  type ProjectLifecycleRoutes,
  type ProjectLifecycleSupervisorV1,
} from "./project-lifecycle-routes.js";
import {
  startProjectWorkspaceCoordinator,
  type FolderProjectWorkspaceCoordinator,
  type HistoryProjectWorkspaceCoordinator,
  type ProjectSourceCoordinatorV1,
  type ProjectWorkspaceCoordinator,
  type ProjectAcceptedHead,
} from "./paused-binding.js";
import { createHistoryWorkspaceCoordinator } from "./history-workspace-coordinator.js";
import type { MutableProjectState, MutableProjectStateOpening } from "./project-service.js";
import { acceptKarstConfiguration, type ValidatedProjectRoot } from "./project-root.js";
import {
  admissionConfirmationsForConfiguration,
  attachmentHooksForConfiguration,
  nativeFilesystemForConfiguration,
  removedDataForConfiguration,
  typeCheckerForConfiguration,
  entryModuleForConfiguration,
  KARST_TYPE_CHECKERS,
} from "./definition.js";
import { projectOpeningContent } from "./source-mode.js";
import { recordedStarterPlaceholders, untouchedStarterReader } from "./project-starter.js";
import {
  sameProjectDependencyFiles,
  withProjectDependencyFiles,
  type DependencyContentIds,
} from "./dependency-files.js";
import {
  browserServiceHistoryDatabase,
  createProjectSessionStateOpening,
  type OpenedProjectServiceHistory,
  type FinalProjectAuthoringRuntime,
  type FinalProjectSessionAuthoritySet,
  type ProjectSessionState,
  type ReadyProjectSessionState,
  type StartupUpgradeHeldV1,
} from "./session-composition.js";
import { DerivationContextOwnersV1 } from "./context-owners.js";
import {
  acceptedLibraryLinkDiffersV1,
  createProjectSessionAuthorities,
  installedAuthorityIdentityV1,
  projectBaseDerivationContextV1,
  projectEcosystemMaterialRoot,
  sameInstalledAuthorityIdentityV1,
  type InstalledAuthorityIdentityV1,
  type ProjectSessionAuthorities,
} from "./session-authorities.js";
import {
  closeSessionCatalogValuesV1,
  type SessionCatalogValuesV1,
} from "./session-catalog-values.js";
import { changedSwappedLibraries } from "./library-partition-store.js";
import {
  createLibrarySwapsV1,
  LIBRARY_SWAP_UI_STYLESHEET,
  librarySwapAdoptionV1,
  librarySwapRefusedV1,
  type InstalledLibrarySwapInputV1,
  type InstalledLibrarySwapResultV1,
} from "./library-swap.js";
import { requireInstalledPackageDirectory } from "./installed-input.js";
import { diskFileStore } from "@karst/dependencies/files-node";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import type { ProjectDependencies } from "./project-dependencies.js";
import {
  bareImportRuleOf,
  clientImageIdOf,
  runtimeOnlyPackagesOf,
  urlImportRuleOf,
  urlImportUnavailableDiagnostic,
  urlImportsVendoredDiagnostic,
  type UrlImportRule,
} from "./project-dependencies.js";
import { createFsEcosystemMaterialStore } from "./ecosystem-material.js";
import { buildProjectControlStatus, createProjectDeliveryStatusObservation } from "./status.js";
import {
  createRuntimeDatabaseCleanup,
  createRuntimeDatabaseCleanupInspection,
} from "./project-database-cleanup-runtime.js";
import { databaseCleanupConfirmationPath } from "./project-database-cleanup.js";
import { createRuntimeDataTools } from "./project-data-tools-runtime.js";
import {
  createProjectApplicationEndpointPlan,
  PROJECT_BROWSER_DEFAULT_PORT,
} from "./project-endpoints.js";
import {
  localProcessPublicEnvironment,
  localProcessServerSide,
  type AcknowledgedShapeActivationV1,
  type ProjectLocalProcessLifecycle,
  type RuntimeSuccessorExecutionDispositionV1,
  type RuntimeSuccessorStateResetV1,
} from "./local-process-lifecycle.js";
import { authoringProcessResources } from "./process-resources.js";
import { ownLocalProcessManifest } from "./local-process-manifest.js";
import {
  createProjectManagedPostgresLifecycle,
  type ProjectManagedPostgresLifecycle,
} from "./managed-postgres.js";
import {
  createProjectPgliteLifecycle,
  type ProjectPgliteLifecycle,
} from "./pglite-infrastructure.js";
import { inspectDatabaseKindChange } from "./database-kind-change.js";
import { browserDatabaseKindRetention, nativeDatabaseKindRetention } from "./database-retention.js";
import { createProjectSqliteLifecycle } from "./sqlite-infrastructure.js";
import {
  browserPGliteStoreV1,
  browserSqliteStoreV1,
  type DatabaseStoreRequestV1,
} from "./browser-store-port.js";
import {
  projectPublicationApplicationPlan,
  projectPublicationEnvironmentNames,
  publicationAt,
  retainedProjectPublicationFromAcceptedRevision,
  type BoundProjectPublication,
  type ProjectPublicationActivationBinding,
  type ProjectPublicationActivationSelector,
} from "./publication-store.js";
import {
  createFinalProjectDeliveryPortV1,
  type FinalProjectDeliveryFaultsV1,
} from "./project-delivery-adapter.js";
import { serializeProjectDelivery } from "./project-delivery-order.js";
import { createFinalProjectPublicationBuilderV2 } from "./project-delivery-materializer.js";
import { createPostedIssuedRecordRetentionV1 } from "./publication-crossing.js";
import {
  createProjectAuthoringReadinessGateV1,
  type ProjectAuthoringDeliveryEnvironmentV2,
  type ProjectAuthoringHostV2,
} from "./project-authoring-host.js";
import {
  confirmHelmDatabaseHoldV1,
  confirmHelmOperationV1,
  isDatabaseCleanupOperationIdV1,
  projectDraftControlStatus,
} from "./project-patch-control.js";
import {
  ownProjectContentDigest,
  ownProjectPublicationRef,
  ownProjectVersionId,
} from "./publication-receipt.js";
import {
  ProjectPromotionWorker,
  createProjectPromotionLifecycleAuthority,
  projectPromotionCandidate,
  type ProjectPromotionRecord,
} from "./project-promotion.js";
import { loadFrozenProjectShellAssets } from "./frozen-project-shell.js";
import { createServedRelease, type ServedReleaseV1 } from "./served-release.js";
import { createAuthoringEvents, type AuthoringEventV1 } from "./authoring-events.js";

import {
  projectInspectDiagnosticFrom,
  type ProjectAcceptedHeadStatus,
  type ProjectAcceptedHeadDeliveryStatus,
  type ProjectAgentAttachmentGrant,
  type ProjectApplicationStatus,
  type ProjectCandidateKeyWire,
  type ProjectControlStatus,
  type ProjectInspectDiagnostic,
  type ProjectPromotionStatus,
  type ProjectWorkspaceConfirmationOutcome,
} from "./control-protocol.js";
import {
  PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER,
  bindProjectAgentComposition,
  projectChatTargetScope,
  targetSourceProtocols,
  compileConversationGrant,
  conversationTargetScope,
  terminalAttachmentBinding,
  type ConversationGrantBindingV1,
  type HelmToolHandler,
  type ProjectAgentComposition,
  type ProjectAgentCompositionMaterial,
  type ProjectAgentCompositionMaterialResolver,
} from "./agent-composition.js";
import { sameAdmissionConfigurationV1 } from "@karst/authoring/project-session";
import {
  admissionConfigurationForConfiguration,
  authRolesForConfiguration,
  authEnabledForConfiguration,
  type KarstAdmissionRuntime,
  type KarstTypeChecker,
} from "./definition.js";
import { inspectProjectConfigurationDrift } from "./configuration-drift.js";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { EMPTY_PAGE_STARTER } from "@karst/catalog/starters";
import { servedLibraryTemplateRecords } from "./catalog-serving.js";
import { emitProjectDialectDts, resolveResultType } from "@karst/nf-transform";
import {
  ProgramQuestionError,
  conversationQuestionAsk,
  conversationRowHold,
  createProgramQuestions,
  type TemplateFormRequestV1,
  type ProgramQuestions,
} from "./program-questions.js";
import { isCanonicalProjectModulePath, type EntityStatement } from "@karst/nf-core";
import { acceptedModuleNfV1 } from "@karst/authoring/accepted-project-history";
import { installedCheckerProjectDialectV1 } from "@karst/ts-checker";
import type { TemplateExpressionLaunchV1 } from "./template-expression-check.js";
import { installedTypeCheckerAuthority } from "./installed-checker-authority.js";
import type { LibraryTemplateRecordV1 } from "./library-templates.js";
import {
  installedKarstRuntimeAuthority,
  type InstalledKarstRuntimeAuthority,
} from "./installed-runtime-authority.js";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import type { BareImportRule } from "@karst/authoring/server-module-packages";
import type { InstalledPackageTypesV1 } from "@karst/authoring/installed-package-types";
import type { CandidateDiscoveryMode, NormProject } from "@karst/nf-transform";
import { installedPackageTypesV1 } from "./installed-solid-authority.js";
import { composeProjectAgentAttachmentFacts } from "./project-agent-attachment-facts.js";
import {
  autoRepairForConfiguration,
  previewImpactForConfiguration,
  autoReprintForConfiguration,
  candidateDiscoveryModeForConfiguration,
} from "./definition.js";
import {
  createInstalledCheckerSelectionOwnerV1,
  type InstalledCheckerSelectionOwnerV1,
} from "./installed-checker-selection.js";
import { createProjectAdmissionPolicyV1 } from "./project-admission-policy.js";
import {
  type CreateFinalAuthoringInvocationEngineInputV1,
  type FinalAuthoringDeliveryPortV1,
  type FinalAuthoringDeliveryV1,
  type ProspectiveDeliveryV1,
} from "./project-authoring-invocation.js";
import { BOUNDED_SERVER_NF_PROFILE } from "@karst/authoring/project-session";
import { createProjectSourceObservation } from "./project-source-observation.js";
import {
  bindProjectSessionAuthorityReadinessV1,
  projectReadinessNativeBindingWorkV1,
  projectReadinessStatusDiagnosticsV1,
  projectSessionReadinessV1,
  type ProjectSessionAuthorityReadinessAttemptV1,
} from "./project-readiness.js";
import { publishInstalledMeasurement } from "./installed-measurement.js";
import { createProjectHistoryService } from "./project-history.js";
import {
  createHistoricalProjectActivationPort,
  retainedPublicationMatchesInstallation,
} from "./project-historical-activation.js";
import { HistoryStateError } from "./project-history-diagnostics.js";
import {
  createProjectActivityBus,
  type ProjectActivityBus,
  type ProjectActivityEmit,
} from "./activity.js";
import { writeAgentPromptLog } from "./agent-prompt-log.js";
import { ProjectInstanceIdentityOwner } from "./project-instance-identity.js";
import {
  acceptedHistoryEjectReader,
  composedExportRefusal,
  excludedAttachmentsV1,
  streamedExportOutcome,
  type ProjectExportLockfileV1,
  type ProjectExportOutcomeV1,
  type ProjectExportPortV1,
  type ProjectExporterV1,
} from "./source-export.js";
import { createLocalProjectExport, type ProjectExportRouteV1 } from "./project-export-route.js";
import {
  projectDeployPort,
  createProjectDeployRoute,
  deployRevisionV1,
  type ProjectDeployRouteV1,
} from "./cloudflare/deploy-route.js";
import { programClientLibrariesForV1 } from "./program-client-library-material.js";
import {
  retainedProgramDependencies,
  retainedProgramHostAuthority,
  programMaterialCodecV1,
} from "./program-assembly.js";
import type { AtomicFileSystem } from "./atomic-store.js";
import { createReplayReset } from "./replay-reset.js";
import { FsProgramStore, programCatalogRecordResolverV1 } from "./program-store.js";
import {
  createProgramService,
  type ProgramService,
  type ProgramPreparedSubmissionV1,
} from "./program-service.js";
import {
  FsProgramGenerationStore,
  type ProgramConversationLink,
  type ProgramGenerationListEntry,
} from "./program-generation-store.js";
import {
  createProgramGeneration,
  helmProgramRunPorts,
  type ProgramGeneration,
} from "./program-generation.js";
import {
  createProgramIds,
  gateProgramWritesV1,
  type ProgramIds,
  type ProgramOwnersChangeV1,
} from "./program-ids.js";
import { programOwnersUnknown } from "./program-owners-mirror.js";
import { createTemplateFormV1 } from "./template-form-create.js";
import { listProgramMountTargets, resolveProgramMountContext } from "./program-mount-context.js";
import { createProgramLifetimes, type ProgramLifetimes } from "./program-lifetimes.js";
import { createProgramSaver, type ProgramSaver } from "./program-save.js";
import type { ProgramHostRequestV1 } from "@karst/authoring-surface/program-contract";
import { conversationProgramCaller, writesProgram } from "./program-reach.js";
import { createProgramIngress, readProgramList, type ProgramIngress } from "./program-ingress.js";
import type { ApplicationProjectionPortV1 } from "./application-projection-routes.js";
import {
  createApplicationProjectionPortV1,
  type AcceptedAssetsV1,
  HELM_PROJECTION_ATTACHMENT_KEY,
} from "./application-projection-port.js";
import { createConversationWriterHolds } from "./conversation-writer-holds.js";
import { createProgramWorkspace, type ProgramWorkspacePort } from "./program-workspace.js";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import { type ProgramDiagnostic, type ProgramRevisionId } from "./program-records.js";
import type { ConversationBindingV1 } from "./conversation-policy.js";
import { createProgramReconciler, type ProgramReconciler } from "./program-reconciler.js";
import {
  createAttachmentCoordinatorV1,
  type AttachmentCoordinatorV1,
} from "./attachment-coordinator.js";
import { createAttachmentAuthoringV1, type AttachmentAuthoringV1 } from "./attachment-authoring.js";
import { createAttachmentSiteRebaserV1 } from "./attachment-correspondence.js";
import type { ApplicationSiteRebasePortsV1 } from "./application-site-rebase.js";
import { FsAttachmentSelectionFactsStore } from "./attachment-selection-store.js";
import { readPageContextToolV1 } from "@karst/classifier/page-context-host";
import { attachmentSaveToolV1 } from "@karst/authoring-surface/attachment-save";
import {
  createServerFunctionFailures,
  readServerFailuresToolV1,
} from "./server-function-failures.js";
import {
  createProgramSourceTargetAdapterV1,
  programObservationCurrentBasisV1,
} from "./program-source-target.js";
import {
  createProjectSourceTargetAdapterV1,
  createProjectOperationsServiceV1,
  readProjectAcceptedNormV1,
  readProjectDraftNormV1,
  type ProjectSourceHeldRepairV1,
  type ProjectSourceTargetAdapterV1,
} from "./project-source-target.js";
import { refuseUnansweredShapeRenamesV1 } from "./project-shape-rename-admission.js";
import {
  createProjectSourcePreviewDeliveryV1,
  saveFocusOfV1,
} from "./project-source-preview-delivery.js";
import {
  isToolInvocationIdV1,
  type ToolInvocationIdV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import type { SourceTargetResultV1 } from "@karst/authoring-surface/source-target-contract";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createFsSourceTargetAuthoringBackingV1,
  summarizeSourceTargetModulesV1,
  type SourceTargetHoldEventV1,
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetQueueV1,
  type SourceTargetAuthoringBackingV1,
} from "./source-target-authoring.js";
import { workingStateSetAsideNote, type WorkingStateSetAside } from "./working-state.js";
import {
  createSourceTargetToolHostV1,
  type SourceTargetOwnerV1,
} from "./source-target-tool-host.js";
import { resolveTargetOverServingV1 } from "@karst/classifier/resolve-target";
import { createClassifierContextProgramSource } from "@karst/classifier/context-selection";
import { createClassifierAuthoringRequests } from "./classifier-authoring-requests.js";
import type { ClassifierClientOverridesV1 } from "@karst/classifier/client";
import {
  classifierDraftOnlyPort,
  createClassifierDraftOnlyModes,
  withClassifierDraftOnly,
} from "@karst/classifier/draft-only";
import {
  ownSourceTargetV1,
  type SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import {
  createSourceTargetPreviewsV1,
  type SourceTargetPreviewsV1,
} from "./source-target-previews.js";
import {
  agentNetworkForConfiguration,
  agentNetworkRelayForConfiguration,
  previewsForConfiguration,
  partialComponentPreviewsForConfiguration,
} from "./definition.js";
import { packageApprovalForConfiguration } from "./definition.js";
import {
  publishedEntitiesFromPublication,
  shapeEntitiesDigest,
  shapeEntityCanonicalJson,
} from "./production-host-activation.js";
import { workCount, workTimedAsync } from "@karst/crypto/work";
import { WARM_WORK_QUIET_MS } from "./warm-work.js";
import { serviceIdle } from "./service-idle.js";
import { readRunningReleaseV1 } from "./running-release.js";
import { runningReleaseDependencies } from "./project-dependencies.js";
import {
  createAnsweredDeliveriesV1,
  inspectWorkspaceDiagnostic,
} from "./accepted-delivery-retry.js";
import { admitDependencyRevisionV1 } from "./startup-admission.js";
import type { RestoreDerivationContextV1 } from "./paused-binding.js";
import {
  NO_SHAPE_RENAMES,
  type ProjectShapeMisfitAssessmentV1,
  type ProjectShapeRenameInputV1,
  type ProjectShapeRenameAssessmentV1,
  type ProjectShapeTransitionAssessmentV1,
} from "./project-shape-misfits.js";
import {
  createDependencyTransactions,
  DependencyTurnYieldV1,
  watchDependencyFiles,
  type DependencyAdmissionOutcomeV1,
  type DependencyAdmissionPortV1,
  type DependencyInstaller,
  type DependencyManagerRunner,
  type DependencyRestoreInput,
  type DependencySectionDeliveryV1,
  type DependencyTransactionsV1,
} from "./dependency-transaction.js";
import {
  createProgramActivations,
  createProgramServerHostClient,
  createPromotionProgramActivationReleases,
  type ProgramActivations,
} from "./program-activations.js";
import {
  createProgramPromotion,
  createProgramRestore,
  type ProgramHistoryPort,
} from "./program-promotion.js";
import { retainedApplicationProjectionV1 } from "./application-write.js";
import { observeRoutesV1 } from "./render-evidence-routes.js";

/** One frozen event: a history change carries no data. */
const HISTORY_CHANGED: AuthoringEventV1 = Object.freeze({ kind: "history-changed" });

/**
 * What one attach grants: a service conversation's binding, or a terminal attachment's (the
 * standard policy without a question host, and no conversation the service runs).
 */
type AttachmentBindingV1 =
  | ConversationBindingV1
  | (ConversationGrantBindingV1 & { readonly conversationId?: undefined });

export interface ProjectRuntimeState extends MutableProjectState {
  readonly session: ProjectSessionState;
  readonly agentComposition: ProjectAgentComposition;
  readonly browserUrl: string;
  /**
   * Adopt the `karst/helm` and `karst/catalog` builds under
   * `overlayRoot`. Refused (KST_SWAP_ADOPTION_FAILED) unless a native folder session is ready. No MCP or browser route.
   */
  swapInstalledLibraries(input: InstalledLibrarySwapInputV1): Promise<InstalledLibrarySwapResultV1>;
  /** Internal program submission port; present only for a ready session. No MCP or browser route. */
  readonly programs?: ProgramService;
  /** Internal program restore and promotion; present with `programs`. No MCP or browser route. */
  readonly programHistory?: ProgramHistoryPort;
  /**
   * Internal program reconciliation, status and activation gate; present with
   * `programs`. Every new program activation passes its gate. No MCP or browser route.
   */
  readonly programReconciler?: ProgramReconciler;
  /**
   * Internal program activation owner: gated opens, client-to-server routing and
   * release. Present with `programs`. The gateway is created before it, so the gateway
   * reaches it through a late-bound option, as it does Helm.
   */
  readonly programActivations?: ProgramActivations;
  /**
   * Internal application generation runner: generate, repair, retry, cancel,
   * status and run changes. Present with `programs`; the gateway's generation routes call it.
   */
  readonly programGeneration?: ProgramGeneration;
  /**
   * Internal end of a live ephemeral program: the panel's Discard
   * (`discarded`, the workspace `discard` route) and the application provider's `release`
   * (`released`, the gateway's `release-program` route) call it. It answers once the program's record is gone and its teardown started; a saved
   * program reports `durable` and changes nothing. Present with `programs`.
   */
  readonly programLifetimes?: Pick<ProgramLifetimes, "end">;
  /**
   * Internal save of a live ephemeral program: `save_program` reaches
   * it through the ingress; the panel's Save and the provider's `save` reach it through the
   * gateway's `save` route. Present with `programs`.
   */
  readonly programSaver?: Pick<ProgramSaver, "save">;
  /** Present with auth enabled. The link is for `karst start` to print; nothing else carries it. */
  readonly auth?: ProjectAuthStartOutput;
  /**
   * Internal save of one asset on the accepted head as one revision (`attachment_save`): the
   * project target's `asset-save` under the conversation's attachment key and the MCP invocation
   * id, behind the authoring guard every project write meets. A retried invocation id answers its
   * first result and writes no second revision. Present with a ready session. No MCP or browser route.
   */
  readonly saveProjectAsset?: (request: ProjectAssetSaveRequestV1) => Promise<SourceTargetResultV1>;
  status(): Promise<ProjectControlStatus>;
}

/** One asset save: `bytes` at `path` (under `src/` or `public/`), for this conversation's call. */
export interface ProjectAssetSaveRequestV1 {
  readonly attachmentKey: string;
  readonly invocationId: ToolInvocationIdV1;
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface ProjectAuthStartOutput {
  /** A fresh admin link while no admin exists, which invalidated the last. */
  readonly adminLink: string | null;
  /** The lines `karst start` prints about what auth covers, read when the service opened. */
  readonly statement: readonly string[];
}

export interface ProjectRuntimeDependencies {
  /** Selected once at service startup; omitted checks are disabled. */
  readonly verification?: KarstVerification;
  /** The browser runtime image profile (`readValidatedBrowserRuntimeProfile`), read once at start. */
  readonly browserProfile?: BrowserRuntimeProfile;
  /** Retained supervisor preview origin, selected by the browser profile. */
  readonly browserAdvertisedOrigin?: string;
  /** The karstbox page (sandbox) origin from `KARST_BROWSER_PAGE_ORIGIN`; present with `browserProfile`. */
  readonly browserPageOrigin?: string;
  /** Root containing the selected dependency installation; defaults to the authored project root. */
  readonly installedAuthorityRoot?: string;
  /** The dependency state read at start; session authorities read it when omitted. */
  readonly projectDependencies?: ProjectDependencies;
  /**
   * The history the start opened and recovered before reading its dependency files; the session
   * opening takes it. Omitted, the session opening opens the history.
   */
  readonly openedHistory?: OpenedProjectServiceHistory;
  /**
   * Run dependency changes in this service: the `dependency_*` operations,
   * restores that change dependency files, and changes observed on disk. `karst start` sets it;
   * the dependency root must be the project root. Absent, operations refuse and restore keeps
   * the installed dependency files.
   */
  readonly dependencyChanges?: Readonly<{
    /** Quiet period after the last file event before an observed change runs; default 1000 ms. */
    quietMs?: number;
    /** Interval of the files' comparison when no event arrives; default 30 s, 0 disables it. */
    auditMs?: number;
    /**
     * Whether the running service watches and audits the dependency files; default true. The
     * The browser runtime passes false: only Karst writes its project files, so a change outside a
     * transaction can only predate the service, which the start's check observes.
     */
    observeFiles?: boolean;
    /** Test seam for the manager runs. */
    runManager?: DependencyManagerRunner;
    /** The browser runtime's Karst installer; absent, the project's manager runs. */
    installer?: DependencyInstaller;
    /** Test seam for registry maintainer names. */
    maintainers?: (name: string) => Promise<readonly string[]>;
    /** The start's dependency content ids, which the transactions' reads reuse and extend. */
    contentIds?: DependencyContentIds;
  }>;
  /** The installed `karst` package of the start's dependency state. */
  readonly installedRuntimeAuthority: InstalledKarstRuntimeAuthority;
  readonly authorities?: ProjectSessionAuthorities;
  /** Startup-bound catalog surface shared with Agent serving composition. */
  readonly solidCatalog?: SolidCatalogSurface;
  readonly control?: ControlServerDependencies;
  readonly createSourceStores?: (project: ValidatedProjectRoot) => Promise<ProjectSourceStores>;
  /** Invocation-only browser endpoint selection; never durable project configuration. */
  readonly browserPort?: number;
  /** Invocation-only browser bind address (`--host`); omitted binds loopback. */
  readonly browserHost?: string;
  /**
   * Where auth writes console mail codes and library error lines, with auth enabled: the
   * operator's terminal, never the activity log or a file. Defaults to standard error.
   */
  readonly writeTerminal?: (line: string) => void;
  /** Activity bus; the runtime creates one when the caller passes none. */
  readonly activity?: ProjectActivityBus;
  /**
   * Settles once the caller reported the start; the session's warm list starts after it, once no
   * gate mutation ran for `WARM_WORK_QUIET_MS` (`startWarmWork`). Absent, the wait starts when
   * `open` returns.
   */
  readonly startReported?: Promise<void>;
  /**
   * Helm launch overrides: Pi entry paths for a source-tree
   * service, and test seams for spawn and preflight. Omitted fields use the packaged defaults.
   */
  readonly helmLaunch?: Partial<HelmLaunchDependencies>;
  /** Classifier transport override; omitted fields use the configured production client. */
  readonly classifierClient?: ClassifierClientOverridesV1;
  /**
   * `karst eject --native` projection behind the `export` control method and Helm's local Export
   * route (outside karstbox); absent refuses the method and answers the route 404.
   */
  readonly exporter?: ProjectExportPortV1;
  /** The browser runtime's export lockfile writer (`ProjectExporterV1`'s `lockfile`); absent natively. */
  readonly exportLockfile?: ProjectExportLockfileV1;
  /**
   * `karst start`'s restart and reset; absent answers 404. Serving's: authoring reaches it as
   * `ServingPortsV1.lifecycle`.
   */
  readonly projectLifecycle?: ProjectLifecycleSupervisorV1;
  /** Test-only source-tree override; packed releases use the adjacent child entry. */
  readonly serverHostChildEntryPath?: string;
  /** Test-only source-tree override; packed releases use the adjacent PGlite worker entry. */
  readonly pgliteWorkerEntryPath?: string;
  /** Test-only allowance for loading the source-tree child bundle under shared CI load. */
  readonly localProcessReadinessTimeoutMs?: number;
  /** Test-only application-host creation observation for focused work-shape proof. */
  readonly onHostProcessCreated?: (processId: number) => void;
  /** Test-only exact-successor execution observation for focused work-shape proof. */
  readonly onRuntimeSuccessorActivated?: (
    disposition: RuntimeSuccessorExecutionDispositionV1,
    stateReset?: RuntimeSuccessorStateResetV1,
  ) => void;
  readonly deliveryFaults?: FinalProjectDeliveryFaultsV1;
  /** Test-only first delay of an accepted delivery's retry, 5 s by default. */
  readonly deliveryRetryBaseMs?: number;
  /** Test-only wait for a closed agent socket's detach before it is reported, 10 s by default. */
  readonly undetachedAgentGraceMs?: number;
  /** Test-only program grace: an application-created program nothing holds ends after it, 10 min by default. */
  readonly programGraceMs?: number;
  /** Test-only client grace: a browser client with no open feed ends after it, 10 min by default. */
  readonly clientGraceMs?: number;
  readonly patchFaults?: CreateFinalAuthoringInvocationEngineInputV1["faults"];
  /** Test-only filesystem of the program store, for write-fault injection. */
  readonly programStoreFileSystem?: AtomicFileSystem;
  readonly agentCompositionMaterial: ProjectAgentCompositionMaterial;
  /** Test-only future-registry resolver for saved-configuration drift. */
  readonly configurationDriftMaterialResolver?: ProjectAgentCompositionMaterialResolver;
  /**
   * How authoring and serving reach each other on this thread (`boundary-mode.ts`); `direct` when
   * absent. Ignored with `servingEnd`.
   */
  readonly boundaryMode?: SameThreadBoundaryModeV1;
  /** In the authoring Worker (`authoring-worker.ts`): the channel to serving on the main thread. */
  readonly servingEnd?: ServingEndV1;
}

/** Coalesces concurrent observational status requests into one live inspection. */
export function createSingleFlightProjectStatusInspection<T>(
  inspect: () => Promise<T>,
): () => Promise<T> {
  let current: Promise<T> | undefined;
  return () => {
    if (current !== undefined) return current;
    const started = inspect();
    let shared: Promise<T>;
    shared = started.finally(() => {
      if (current === shared) current = undefined;
    });
    current = shared;
    return shared;
  };
}

/** The installation a retained publication must match to serve again. */
function installationOf(authorities: ProjectSessionAuthorities) {
  return Object.freeze({
    dependencyIdentity: authorities.projectDependencies.identity,
    clientLibraryHash: authorities.finalDerivation.clientLibraryHash,
  });
}

function sameFinalHead(
  left: {
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly seq: number;
    readonly projectId: string;
  },
  right: {
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly seq: number;
    readonly projectId: string;
  },
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

type ProjectWorkspacePrecondition = ReturnType<
  ProjectAuthoringDeliveryEnvironmentV2["workspacePrecondition"]
>;

/** @internal Pure selection rule kept testable at the fresh-opening race boundary. */
export function projectWorkspacePrecondition(
  input: Readonly<{
    /** `false` for a history-sourced project, which has no workspace to observe. */
    readonly nativeFilesystem?: boolean;
    readonly openingWorkspace?: Extract<
      ProjectWorkspacePrecondition,
      { readonly kind: "observed" }
    >["workspace"];
    readonly accepted: boolean;
    readonly currentWorkspace?:
      | Extract<ProjectWorkspacePrecondition, { readonly kind: "observed" }>["workspace"]
      | null;
    /** The workspace revision the durable acknowledgement names, when one exists. */
    readonly acknowledgedWorkspace?:
      | Extract<ProjectWorkspacePrecondition, { readonly kind: "observed" }>["workspace"]
      | null;
  }>,
): ProjectWorkspacePrecondition {
  if (input.nativeFilesystem === false) return Object.freeze({ kind: "absent" });
  if (!input.accepted && input.openingWorkspace !== undefined) {
    return Object.freeze({ kind: "observed", workspace: input.openingWorkspace });
  }
  // A folder whose content differs from the acknowledgement holds an unadmitted save (a refused
  // one, or one still being assessed). Installation expects the acknowledged revision, so it never
  // writes over that save (no clobber).
  const acknowledged = input.acknowledgedWorkspace;
  if (
    acknowledged !== undefined &&
    acknowledged !== null &&
    input.currentWorkspace !== undefined &&
    input.currentWorkspace !== null &&
    input.currentWorkspace.contentId !== acknowledged.contentId
  ) {
    return Object.freeze({ kind: "observed", workspace: acknowledged });
  }
  if (input.currentWorkspace !== undefined && input.currentWorkspace !== null) {
    return Object.freeze({ kind: "observed", workspace: input.currentWorkspace });
  }
  throw new TypeError("final project workspace precondition is unavailable");
}

/** A start hold's own row, as a refused template catalog or fill answers it. */
function holdRefusalRow(hold: ProjectDiagnosticError): ProgramDiagnostic {
  const prefix = `${hold.code}: `;
  return {
    code: hold.code,
    fault: hold.fault,
    message: hold.message.startsWith(prefix) ? hold.message.slice(prefix.length) : hold.message,
    repair: {
      id: hold.repair.id,
      params: JSON.parse(JSON.stringify(hold.repair.params)) as Record<string, JsonValue>,
    },
  };
}

/**
 * Reports `error` as status. An uncoded failure is attributed to `owner`, the
 * runtime component that reported it; only promotion authority reports KST_PROMOTION_STATE_FAILED.
 */
function inspectDiagnostic(
  error: unknown,
  owner: ProjectRuntimeFailureComponent | "project-promotion",
): ProjectInspectDiagnostic {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "fault" in error &&
    (error.fault === "user" || error.fault === "system")
  ) {
    const repair =
      "repair" in error
        ? error.repair
        : "repairId" in error &&
            typeof error.repairId === "string" &&
            "params" in error &&
            Array.isArray(error.params) &&
            error.params.every(
              (row) =>
                typeof row === "object" &&
                row !== null &&
                "key" in row &&
                typeof row.key === "string" &&
                "value" in row &&
                typeof row.value === "string",
            )
          ? Object.freeze({
              id: error.repairId,
              params: Object.freeze(
                Object.fromEntries(error.params.map((row) => [row.key, row.value])),
              ),
            })
          : undefined;
    return projectInspectDiagnosticFrom({
      code: error.code,
      fault: error.fault,
      message:
        "message" in error && typeof error.message === "string"
          ? error.message
          : `Project operation reported ${error.code}.`,
      ...(repair === undefined ? {} : { repair }),
    });
  }
  const evidence = errorDetail(error);
  return inspectDiagnostic(
    owner === "project-promotion"
      ? projectPromotionAuthorityFailed("state-corrupt", evidence)
      : projectRuntimeFailed(owner, evidence),
    owner,
  );
}

/** @internal Authoring-ready diagnostics for one native synchronization query. */
export function nativeSynchronizationReadinessDiagnosticsV1(
  query: Readonly<{ readonly outcome: string; readonly diagnostics: readonly unknown[] }>,
): readonly ProjectInspectDiagnostic[] {
  if (query.outcome !== "held" && query.outcome !== "cancelled") return Object.freeze([]);
  return Object.freeze(
    (query.diagnostics.length === 0
      ? [new TypeError(`native synchronization proof was ${query.outcome}`)]
      : query.diagnostics
    ).map((error) => inspectDiagnostic(error, "native-binding")),
  );
}

function confirmationOutcome(
  result: Awaited<ReturnType<FolderProjectWorkspaceCoordinator["confirm"]>>,
  basis: ProjectAcceptedHeadStatus,
): ProjectWorkspaceConfirmationOutcome {
  if (result.phase === "awaiting-confirmation") {
    return Object.freeze({ kind: "confirmation-required" });
  }
  const acknowledgedAcceptance =
    result.accepted !== null &&
    result.workspace !== null &&
    result.acknowledgement !== null &&
    !sameFinalHead(result.accepted.head, basis) &&
    sameFinalHead(result.acknowledgement.head, result.accepted.head) &&
    result.acknowledgement.workspace.attachmentId === result.workspace.attachmentId &&
    result.acknowledgement.workspace.bindingIncarnation === result.workspace.bindingIncarnation &&
    result.acknowledgement.workspace.generation === result.workspace.generation &&
    result.acknowledgement.workspace.contentId === result.workspace.contentId;
  if (result.accepted !== null && (result.phase === "synchronized" || acknowledgedAcceptance)) {
    const head = result.accepted.head;
    return Object.freeze({
      kind: "accepted",
      acceptedHead: Object.freeze({
        sessionId: head.sessionId,
        walEpoch: head.walEpoch,
        seq: head.seq,
        projectId: String(head.projectId),
      }),
    });
  }
  if (result.phase === "refused") return Object.freeze({ kind: "refused" });
  if (result.phase === "stale") return Object.freeze({ kind: "stale" });
  if (result.phase === "held") return Object.freeze({ kind: "reconciling" });
  return Object.freeze({ kind: "unavailable" });
}

export async function inspectProjectApplicationStatus(
  lifecycle: Pick<ProjectLocalProcessLifecycle, "inspect">,
): Promise<{
  readonly status: ProjectApplicationStatus;
  readonly diagnostic?: ProjectInspectDiagnostic;
}> {
  const inspected = await lifecycle.inspect();
  if (!inspected.ok) {
    return Object.freeze({
      status: Object.freeze({ kind: "unavailable", reason: "authority-failed" }),
      diagnostic: inspectDiagnostic(inspected, "project-promotion"),
    });
  }
  if (inspected.status !== "active") {
    return Object.freeze({
      status: Object.freeze({
        kind: "inactive",
        lifecycleState: inspected.status,
        lifecycleGeneration: inspected.generation,
      }),
    });
  }
  if (inspected.active === undefined) {
    const diagnostic = projectPromotionAuthorityFailed(
      "lifecycle-authority-failed",
      "active lifecycle inspection omitted active evidence",
    );
    return Object.freeze({
      status: Object.freeze({ kind: "unavailable", reason: "authority-failed" }),
      diagnostic: inspectDiagnostic(diagnostic, "project-promotion"),
    });
  }
  try {
    const active = inspected.active;
    const publicationRef = ownProjectPublicationRef(active.publication.publicationRef);
    const versionId = ownProjectVersionId(active.publication.acceptedVersionId);
    const manifestDigest = ownProjectContentDigest(
      active.manifest.manifestDigest,
      "active manifest digest",
    );
    const acceptedHead = active.manifest.acceptedHead;
    const acceptedRevisionId = active.manifest.acceptedRevisionId;
    const acceptedRecordId = active.manifest.acceptedRecordId;
    if (
      acceptedHead === undefined ||
      !isCanonicalId("npr2_b3:", acceptedHead.projectId) ||
      !isCanonicalId("apr2_b3:", acceptedRevisionId) ||
      !isCanonicalId("aprr3_b3:", acceptedRecordId)
    ) {
      throw new TypeError("active lifecycle omitted its exact final accepted selector");
    }
    // The lifecycle's active binding is the proof: it names the publication its host serves.
    const endpoint = (
      active.manifest as {
        readonly endpoint?: { readonly host?: unknown; readonly port?: unknown };
      }
    ).endpoint;
    if (
      endpoint?.host !== "127.0.0.1" ||
      typeof endpoint.port !== "number" ||
      !Number.isInteger(endpoint.port) ||
      endpoint.port < 1 ||
      endpoint.port > 65_535
    ) {
      throw new TypeError("active lifecycle endpoint is invalid");
    }
    return Object.freeze({
      status: Object.freeze({
        kind: "active",
        acceptedRevisionId,
        acceptedRecordId,
        acceptedHead: Object.freeze({
          sessionId: acceptedHead.sessionId,
          walEpoch: acceptedHead.walEpoch,
          seq: acceptedHead.seq,
          projectId: String(acceptedHead.projectId),
        }),
        publicationRef,
        versionId,
        lifecycleGeneration: active.manifest.generation,
        manifestDigest,
        endpoint: Object.freeze({ host: "127.0.0.1", port: endpoint.port }),
      }),
    });
  } catch (error) {
    const diagnostic = projectPromotionAuthorityFailed(
      "lifecycle-authority-failed",
      errorDetail(error).slice(0, 512),
    );
    return Object.freeze({
      status: Object.freeze({ kind: "unavailable", reason: "authority-failed" }),
      diagnostic: inspectDiagnostic(diagnostic, "project-promotion"),
    });
  }
}

function promotionStatusFromRecord(record: ProjectPromotionRecord): ProjectPromotionStatus {
  return Object.freeze({
    kind: "served",
    acceptedRevisionId: record.acceptedRevisionId,
    acceptedRecordId: record.acceptedRecordId,
    // `durable-prior` is no longer emitted: promotion records live in memory.
    availability: "active",
    acceptedHead: Object.freeze({
      sessionId: record.acceptedHead.sessionId,
      walEpoch: record.acceptedHead.walEpoch,
      seq: record.acceptedHead.seq,
      projectId: String(record.acceptedHead.projectId),
    }),
    promotionCursor: record.promotionCursor,
    publicationRef: record.browserRelease.publicationRef,
    versionId: record.browserRelease.versionId,
    clientImageId: record.browserRelease.clientImageId,
  });
}

function projectAcceptedDeliveryStatus(
  input: Readonly<{
    history: NativeAcceptedProjectHistory;
    snapshot: ProjectSnapshotV3;
    binding: ProjectWorkspaceCoordinator | undefined;
    currentSynchronization: boolean;
    publicationReady: boolean;
    application: ProjectApplicationStatus;
    promotion: ProjectPromotionStatus;
  }>,
): ProjectAcceptedHeadDeliveryStatus {
  const readiness = input.history.deliveryStatus();
  if (readiness.kind === "none") return Object.freeze({ kind: "none" });
  const accepted = readiness.accepted;
  const exact =
    accepted.acceptedRevisionId === input.snapshot.accepted.acceptedRevisionId &&
    accepted.acceptedRecordId === input.snapshot.accepted.acceptedRecordId &&
    sameFinalHead(accepted.head, input.snapshot.head);
  if (readiness.kind === "complete" && exact) {
    return Object.freeze({
      kind: "served",
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      acceptedHead: Object.freeze({ ...accepted.head, projectId: String(accepted.head.projectId) }),
    });
  }
  // Recorded history sourcing has no folder step, so no
  // `source-synchronizing` stage; a pending delivery waits on publication.
  const historySourced = input.history.nativeFilesystem === false;
  const native = input.binding?.status();
  const nativeReady =
    historySourced ||
    (input.currentSynchronization &&
      native?.accepted?.acceptedRecordId === accepted.acceptedRecordId &&
      native.acknowledgement !== null &&
      sameFinalHead(native.acknowledgement.head, accepted.head) &&
      native.workspace !== null &&
      native.acknowledgement.workspace.attachmentId === native.workspace.attachmentId &&
      native.acknowledgement.workspace.bindingIncarnation === native.workspace.bindingIncarnation &&
      native.acknowledgement.workspace.generation === native.workspace.generation &&
      native.acknowledgement.workspace.contentId === native.workspace.contentId);
  const applicationReady =
    input.application.kind === "active" &&
    input.application.acceptedRevisionId === accepted.acceptedRevisionId &&
    input.application.acceptedRecordId === accepted.acceptedRecordId;
  const promotionReady =
    input.promotion.kind === "served" &&
    input.promotion.acceptedRevisionId === accepted.acceptedRevisionId &&
    input.promotion.acceptedRecordId === accepted.acceptedRecordId;
  const stage =
    !exact || !nativeReady
      ? historySourced
        ? ("publication-pending" as const)
        : ("source-synchronizing" as const)
      : !input.publicationReady
        ? ("publication-pending" as const)
        : !applicationReady
          ? ("lifecycle-pending" as const)
          : !promotionReady
            ? ("promotion-pending" as const)
            : ("promotion-pending" as const);
  return Object.freeze({
    kind: "pending",
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
    acceptedHead: Object.freeze({ ...accepted.head, projectId: String(accepted.head.projectId) }),
    stage,
  });
}

/** The served release's record; `none` while the running service serves no release. */
export async function inspectProjectPromotionStatus(
  served: Pick<ServedReleaseV1, "activeRecord" | "phase">,
): Promise<{
  readonly status: ProjectPromotionStatus;
  readonly diagnostic?: ProjectInspectDiagnostic;
}> {
  try {
    const observedPhase = served.phase;
    const admitted = served.activeRecord;
    if (observedPhase === "active") {
      if (admitted === null) {
        throw projectPromotionAuthorityFailed(
          "state-corrupt",
          "active browser gateway omitted its exact admitted promotion record",
        );
      }
      return Object.freeze({ status: promotionStatusFromRecord(admitted) });
    }
    return Object.freeze({ status: Object.freeze({ kind: "none" as const }) });
  } catch (error) {
    return Object.freeze({
      status: Object.freeze({ kind: "unavailable", reason: "authority-failed" }),
      diagnostic: inspectDiagnostic(error, "project-promotion"),
    });
  }
}

export async function projectRecoveryHeadCorresponds(
  state: ProjectSessionState,
  selector: ProjectPublicationActivationSelector,
): Promise<boolean> {
  if (state.kind !== "ready") return false;
  const current = state.acceptedSnapshot();
  if (
    current.head.sessionId !== selector.head.sessionId ||
    current.head.walEpoch !== selector.head.walEpoch ||
    selector.head.seq > current.head.seq
  )
    return false;
  const selected = Object.freeze({
    acceptedRevisionId: selector.acceptedRevisionId,
    acceptedRecordId: selector.acceptedRecordId,
  });
  const loaded = await state.acceptedHistory.loadAcceptedRevision(selected);
  return (
    loaded.kind === "loaded" &&
    loaded.value.acceptedRevisionId === selector.acceptedRevisionId &&
    loaded.value.acceptedRecordId === selector.acceptedRecordId &&
    sameFinalHead(loaded.value.head, selector.head)
  );
}

/**
 * The publication a restart serves (M1): the newer, by history entry sequence, of history's newest
 * acknowledged record and the project database's committed activation, built from accepted
 * history. A committed activation history does not hold loses; its activation then refuses
 * KST_DATABASE_EXECUTION_FAILED. Null when neither names a record, or when a release is already served (M2).
 */
export async function restartPublication(
  state: ReadyProjectSessionState,
  lifecycle: Pick<ProjectLocalProcessLifecycle, "committedActivation">,
  served: Pick<ServedReleaseV1, "activeRecord">,
): Promise<ProjectPublicationActivationBinding | null> {
  // The pending head was delivered: recovery would serve nothing, so nothing is built.
  if (served.activeRecord !== null) return null;
  const acknowledged = state.acceptedHistory.newestDeliveredSelector();
  const committed = (await lifecycle.committedActivation?.())?.acceptedSelector;
  const selector =
    committed !== undefined &&
    (acknowledged === null || committed.head.seq > acknowledged.head.seq) &&
    (await projectRecoveryHeadCorresponds(state, committed))
      ? committed
      : acknowledged;
  if (selector === null) return null;
  if (!(await projectRecoveryHeadCorresponds(state, selector))) {
    throw projectPromotionHeld(
      "accepted-head-conflict",
      "the restart record does not correspond to the opened Session lineage",
    );
  }
  return Object.freeze({
    publication: await publicationAt(state.acceptedHistory, selector),
    selector,
  });
}

async function hasEntryModule(project: ValidatedProjectRoot): Promise<boolean> {
  try {
    const stats = await lstat(
      join(project.root, entryModuleForConfiguration(project.configuration)),
    );
    return stats.isFile() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

function acceptedHeadOf(state: ReadyProjectSessionState): Promise<ProjectAcceptedHead> {
  const selected = state.acceptedSnapshot();
  return Promise.resolve(
    Object.freeze({
      sessionId: selected.head.sessionId,
      walEpoch: selected.head.walEpoch,
      seq: selected.head.seq,
      projectId: selected.head.projectId,
    }),
  );
}

/**
 * Wraps the test-only host-process lifecycle hooks so a `host-process` activity event
 * is always emitted, whether or not a test dependency also observes the
 * same transition. `"none"` and `"created"` successor dispositions emit nothing: creation is
 * already reported by `onHostProcessCreated`.
 */
export function hostProcessActivityHooks(
  emit: ProjectActivityEmit,
  dependencies: Pick<
    ProjectRuntimeDependencies,
    "onHostProcessCreated" | "onRuntimeSuccessorActivated"
  >,
): Required<
  Pick<ProjectRuntimeDependencies, "onHostProcessCreated" | "onRuntimeSuccessorActivated">
> {
  return {
    onHostProcessCreated(processId: number) {
      dependencies.onHostProcessCreated?.(processId);
      emit({ kind: "host-process", disposition: "created", processId });
    },
    onRuntimeSuccessorActivated(
      disposition: RuntimeSuccessorExecutionDispositionV1,
      stateReset?: RuntimeSuccessorStateResetV1,
    ) {
      dependencies.onRuntimeSuccessorActivated?.(disposition, stateReset);
      // An in-place interpreted update also keeps the host process.
      if (disposition === "reused" || disposition === "updated") {
        emit({ kind: "host-process", disposition: "reused" });
      }
    },
  };
}

/** The database-cleanup workspace basis of a history-sourced project. */
const HISTORY_SOURCED_CLEANUP_WORKSPACE = Object.freeze({ kind: "history-sourced" as const });
const UTF8 = new TextEncoder();
/** The control status's share for held operations' misfits: within its 64 KiB frame. */
const STATUS_MISFITS_MAX_BYTES = 40 * 1024;

class LateBoundFinalDeliveryPort implements FinalAuthoringDeliveryPortV1 {
  private delegate: FinalAuthoringDeliveryPortV1 | undefined;

  bind(delegate: FinalAuthoringDeliveryPortV1): void {
    if (this.delegate !== undefined) {
      throw new TypeError("final project delivery port is already bound");
    }
    this.delegate = delegate;
  }

  deliver(
    accepted: AcceptedProjectRevisionV3,
    signal: AbortSignal,
    observeWork: (work: Readonly<Record<string, number>>) => void,
    sourceSettled?: () => void,
    serving?: () => void,
    prospective?: ProspectiveDeliveryV1,
  ): Promise<FinalAuthoringDeliveryV1> {
    if (this.delegate === undefined) {
      throw new TypeError("final project delivery port is not bound");
    }
    return this.delegate.deliver(
      accepted,
      signal,
      observeWork,
      sourceSettled,
      serving,
      prospective,
    );
  }
}

async function acceptedSourceSnapshot(
  state: ReadyProjectSessionState,
  selector?: ProjectSnapshotV3,
): Promise<AcceptedSourceSnapshotV1 | null> {
  return createProjectSourceObservation({
    host: state,
    history: state.acceptedHistory,
  })(selector);
}

/**
 * Whether the transition from `acknowledged` to `target` only adds entities: every declared entity
 * is declared again unchanged (equal canonical JSON), so nothing is removed or renamed; no two
 * target entities share a table name (the lowercased name); and no added entity's table is one
 * retained storage may hold, which only a known `retainedEntities` rules out. Such a transition
 * asks no rename question (a question needs a removed entity or field), lists no misfit (an added
 * entity is a new table with no rows) and refuses nothing from declarations, so its read answers
 * no rename and no misfit. A table outside the recorded shape under an added name is not read here
 * either way: the activation's DDL refuses it.
 */
function additionsOnlyShapeTransition(
  acknowledged: AcknowledgedShapeActivationV1,
  target: readonly EntityStatement[],
): boolean {
  const retained = acknowledged.retainedEntities;
  if (retained === undefined) return false;
  const prior = acknowledged.entityJson;
  const tables = new Set<string>();
  let kept = 0;
  for (const entity of target) {
    const table = entity.name.toLowerCase();
    if (tables.has(table)) return false;
    tables.add(table);
    const before = prior.get(entity.name);
    if (before === undefined) {
      if (retained.has(table)) return false;
    } else {
      if (before !== shapeEntityCanonicalJson(entity)) return false;
      kept += 1;
    }
  }
  return kept === prior.size;
}

/**
 * The rows a refused startup admission or repair candidate reports under its hold: the
 * assessment's own rows, none for a capture a newer save superseded (it is captured again) or one
 * that waits for a confirmation, a coded error as itself, and an uncoded one as a system fault.
 */
function startupRefusalRows(error: unknown): readonly unknown[] {
  if (
    error instanceof StartupCaptureStaleError ||
    error instanceof StartupConfirmationRequiredError
  )
    return [];
  if (typeof error === "object" && error !== null) {
    const diagnostics = Reflect.get(error, "diagnostics") as unknown;
    if (Array.isArray(diagnostics) && diagnostics.length > 0) return diagnostics;
    if (
      typeof Reflect.get(error, "code") === "string" &&
      (Reflect.get(error, "fault") === "user" || Reflect.get(error, "fault") === "system")
    )
      return [error];
  }
  return [projectHostFailed("startup-upgrade", "session-state-failed", errorDetail(error), error)];
}

/**
 * What made the session context differ from the one that accepted `accepted`: the type checker
 * when the other checker's context under the accepted admission configuration and the installed
 * dependencies is the head's, else a dependency change. Called only after a startup re-check
 * refused, so the probe's cost (hashing that checker's installed files) is paid only then.
 */
async function startupDriftReasonOf(
  authorities: ProjectSessionAuthorities,
  accepted: AcceptedProjectRevisionV3,
  selected: KarstTypeChecker,
): Promise<"type-checker" | "installed-dependencies"> {
  const baseContext = projectBaseDerivationContextV1(
    authorities,
    accepted.admissionConfiguration.candidateDiscoveryMode,
    undefined,
    accepted.admissionConfiguration,
  );
  for (const typeChecker of KARST_TYPE_CHECKERS) {
    if (typeChecker === selected) continue;
    const probe = createInstalledCheckerSelectionOwnerV1(
      authorities.projectDependencies,
      authorities.servingProjection,
      { checker: typeChecker, editorTypings: false },
    );
    try {
      const { context } = probe.select(baseContext);
      if (context.id === accepted.derivationAuthority.derivationContextId) return "type-checker";
    } catch {
      // Not installed: this checker did not accept the head here.
    } finally {
      await probe.close();
    }
  }
  return "installed-dependencies";
}

/**
 * The owners of one dependency identity: the session authorities (the
 * client extension and installed partition), the installed type checker selection, and what the
 * host derives from them.
 */
interface DependencyOwnerV1 {
  readonly authorities: ProjectSessionAuthorities;
  readonly installedChecker: InstalledCheckerSelectionOwnerV1;
  readonly installedRuntime: InstalledKarstRuntimeAuthority;
  readonly builder: EcosystemBundleBuilder;
  readonly bareImports: BareImportRule;
  readonly urlImports: UrlImportRule;
  readonly packageTypes: InstalledPackageTypesV1;
  /** The requested base context under these owners, derived once. */
  requestedBaseContext?: ResolvedDerivationContextV1;
  /**
   * The shell these owners serve, built from the serving shell with this
   * partition's panel library; absent before the gateway exists.
   */
  readonly shell?: ProjectShellAssets;
}

/** Elapsed milliseconds of a swap's phases, by name. */
type LibrarySwapTimingsV1 = Record<string, number>;

/** The swapped libraries of a candidate owner. */
interface LibrarySwapOwnersV1 {
  readonly overlayRoot: string;
  readonly catalogValues: SessionCatalogValuesV1;
  /** The overlay's UI stylesheet; absent keeps the serving one. */
  readonly uiStylesheet?: Uint8Array;
}

/** A candidate prepared outside the gate, against the owners serving then. */
interface PreparedDependencyOwnerV1 {
  readonly owner: DependencyOwnerV1;
  readonly basis: DependencyOwnerV1;
  readonly libraries: LibrarySwapOwnersV1;
  readonly timings: LibrarySwapTimingsV1;
}

function dependencyOwnerOf(
  authorities: ProjectSessionAuthorities,
  installedChecker: InstalledCheckerSelectionOwnerV1,
  installedRuntime: InstalledKarstRuntimeAuthority,
  runtime: KarstAdmissionRuntime,
): DependencyOwnerV1 {
  return {
    authorities,
    installedChecker,
    installedRuntime,
    builder: authorities.clientEcosystemBuilderFor(),
    bareImports: bareImportRuleOf(authorities.projectDependencies),
    // Only a local project vendors URL imports; the browser runtime refuses them.
    urlImports: urlImportRuleOf(
      authorities.projectDependencies,
      runtime === "native" ? "local" : "browser-runtime",
    ),
    packageTypes: installedPackageTypesV1(authorities.projectDependencies),
  };
}

/** An ecosystem builder that answers with the serving owner's builder at each call. */
function delegatingEcosystemBuilder(current: () => EcosystemBundleBuilder): EcosystemBundleBuilder {
  const builder = (options: Parameters<EcosystemBundleBuilder>[0]) => current()(options);
  Object.defineProperties(builder, {
    library: { get: () => current().library, enumerable: true },
    installedGraphIdentity: { get: () => current().installedGraphIdentity, enumerable: true },
    barrels: { get: () => current().barrels, enumerable: true },
    libraryModulesOf: {
      value: (link: Parameters<NonNullable<EcosystemBundleBuilder["libraryModulesOf"]>>[0]) =>
        current().libraryModulesOf!(link),
      enumerable: true,
    },
    uiAssetsOf: {
      value: (link: Parameters<NonNullable<EcosystemBundleBuilder["uiAssetsOf"]>>[0]) =>
        current().uiAssetsOf!(link),
      enumerable: true,
    },
    candidateFor: {
      value: (...args: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>) =>
        current().candidateFor?.(...args),
      enumerable: true,
    },
  });
  return Object.freeze(builder) as EcosystemBundleBuilder;
}

/** A bare import rule that answers with, and is named by, the serving owner's rule. */
function delegatingBareImportRule(current: () => BareImportRule): BareImportRule {
  const rule = (specifier: string) => current()(specifier);
  Object.defineProperty(rule, "identity", { get: () => current().identity, enumerable: true });
  return Object.freeze(rule) as BareImportRule;
}

/** What a dependency change admitted while a start is held did to the hold. */
type HeldDependencyChangeV1 =
  /** The start serves this revision: the change's commit, or the head when its context came back. */
  | { readonly kind: "lift"; readonly accepted: AcceptedProjectRevisionV3 }
  /** The session kept the refused candidate: these rows hold it now. */
  | { readonly kind: "kept"; readonly refusal: { readonly diagnostics: readonly unknown[] } }
  /** Nothing the hold depends on changed. */
  | { readonly kind: "none" };

/**
 * A held start, either source mode, from the hold until it ends: its hold row, and the seam a
 * dependency change admitted while held answers it through.
 */
interface StandingStartHoldV1 extends HeldStartDependencyGateV1 {
  /** The record id of the head the start held on. */
  readonly head: string | undefined;
  hold(): unknown;
  /**
   * Whether a change still answers the hold: no repair committed or was handed over yet, and the
   * head is the one it held on.
   */
  repairing(head: string | undefined): boolean;
  /**
   * A dependency change is admitted while held, before it can commit: the returned function
   * settles what it did once it is known.
   */
  dependencyChange(): (change: HeldDependencyChangeV1) => void;
  /**
   * Resolves once the start stopped waiting on the hold: undefined when `serving-ready` lifted,
   * otherwise what holds it.
   */
  readonly ended: Promise<unknown>;
}

/**
 * The serving dependency owners of the bound runtime; a dependency transaction or a library swap
 * replaces them.
 */
interface DependencyOwnersV1 {
  /** The serving dependency state's identity: the dependency transaction's basis. */
  dependencyIdentity(): string;
  /** The serving installed authority. */
  identity(): InstalledAuthorityIdentityV1;
  readonly serving: () => DependencyOwnerV1;
  /** Owners of the serving dependency state with `libraries` swapped in, beside the serving ones. */
  prepare(libraries: LibrarySwapOwnersV1): Promise<PreparedDependencyOwnerV1>;
  /** Close a prepared candidate that was not adopted. */
  release(prepared: PreparedDependencyOwnerV1): Promise<void>;
  /**
   * Serve the owners of `dependencies` (the same ones when their identity is unchanged) or a
   * prepared candidate (prepared again when the serving owners changed since). `context` is the
   * candidate's derivation context; `keep` makes contexts, the session and the shell follow the
   * new owners once a revision is accepted, `revert` serves the prior owners again.
   */
  adopt(next: ProjectDependencies | PreparedDependencyOwnerV1): Promise<{
    context(snapshot: ProjectSnapshotV3): Promise<ResolvedDerivationContextV1>;
    /** `seq`: the accepted sequence of the revision kept under the new owners. */
    keep(seq?: number): Promise<void>;
    revert(): Promise<void>;
  }>;
}

class ProjectRuntimeOpening implements MutableProjectStateOpening {
  private readonly sessionOpening;
  /** Set when this start opens a project with no history (`createFreshOpening`). */
  private openedFresh = false;
  private runtime: ProjectRuntimeState | undefined;
  private rollbackPromise: Promise<void> | undefined;
  private authorities: ProjectSessionAuthorities | undefined;
  private ownsAuthorities = false;
  /** The installed `karst` package of the serving dependency state; a dependency change replaces it. */
  private installedRuntime: InstalledKarstRuntimeAuthority;
  /** The serving dependency owners, bound with the final runtime. */
  private dependencyOwners: DependencyOwnersV1 | undefined;
  /** The shell the gateway serves. */
  private shellAssets: ProjectShellAssets | undefined;
  /**
   * The shell of each partition by the accepted sequence its first revision took, oldest first;
   * before the first entry, the startup shell. A promoted release takes the shell of its sequence.
   */
  private readonly shellEpochs: { readonly fromSeq: number; shell: ProjectShellAssets }[] = [];
  private startupShell: ProjectShellAssets | undefined;
  /** Kept owners by the derivation contexts they issued and their partitions: what a revision was admitted under. */
  private readonly contextOwners = new DerivationContextOwnersV1<DependencyOwnerV1>();
  /** Library swaps, once authoring is ready. */
  private librarySwaps:
    | ReturnType<typeof createLibrarySwapsV1<PreparedDependencyOwnerV1>>
    | undefined;
  /** The dependency transaction and its file watcher, once authoring is ready. */
  private dependencyTransactions:
    | DependencyTransactionsV1<ProjectAuthoringHostV2, RestoreDerivationContextV1>
    | undefined;

  /**
   * Vendor the URL imports an agent's or a human's change was refused
   * for (KST_URL_IMPORT_NOT_VENDORED) as a dependency change; `vendored` carries KST_URL_IMPORTS_NOW_VENDORED and the KST_URL_IMPORT_UNTYPED warnings.
   */
  private async vendorUrlImports(
    urls: readonly string[],
  ): Promise<{ readonly kind: "vendored" | "failed"; readonly diagnostics: readonly unknown[] }> {
    const transactions = this.dependencyTransactions;
    if (transactions === undefined) {
      return {
        kind: "failed",
        diagnostics: urls.map((url) => urlImportUnavailableDiagnostic(url, false)),
      };
    }
    const result = await transactions.vendor(urls);
    return result.outcome === "accepted" || result.outcome === "unchanged"
      ? {
          kind: "vendored",
          diagnostics: [
            urlImportsVendoredDiagnostic(urls, result.acceptedRevisionId),
            ...result.warnings,
          ],
        }
      : { kind: "failed", diagnostics: result.diagnostics };
  }
  private dependencyWatcher: { close(): void } | undefined;
  private readonly activity: ProjectActivityBus;
  private readonly deliveryObservation = createProjectDeliveryStatusObservation();
  /**
   * Client NF records leased by publication builds and the served release; serving's copy follows
   * them by `issued-record` events.
   */
  private readonly issuedRecords = createPostedIssuedRecordRetentionV1((event) =>
    this.events.post(event),
  );
  /** A caller may pass any bus, so the runtime's own observation is guarded like every owner's. */
  private readonly emitActivity: ProjectActivityEmit = (event) => {
    this.deliveryObservation.observe(event);
    try {
      this.activity.emit(event);
    } catch {
      // Observation cannot change a settled transition.
    }
  };
  private readonly serverFunctionFailures = createServerFunctionFailures(this.emitActivity);
  /** Accepted history bound to the serving authorities; the source of every retained publication. */
  private servingHistory: NativeAcceptedProjectHistory | undefined;
  private lifecycle:
    | ProjectLocalProcessLifecycle
    | ProjectManagedPostgresLifecycle
    | ProjectPgliteLifecycle
    | undefined;
  /**
   * Restore and source-target admission read the project database through the lifecycle, which
   * is composed after them.
   */
  private readonly shapeMisfits: ProjectShapeMisfitAssessmentV1 = (target, signal, renames) => {
    const lifecycle = this.lifecycle;
    if (lifecycle === undefined || !("assessShapeMisfits" in lifecycle)) {
      throw new TypeError("project database lifecycle is not composed");
    }
    workCount("project-service.shape-read.admission");
    // A removal asks only when removed data is deleted; retained, nothing is lost.
    return workTimedAsync("project-service.shape-read", () =>
      lifecycle.assessShapeMisfits(
        target,
        signal,
        renames,
        removedDataForConfiguration(this.project.configuration),
      ),
    );
  };
  /**
   * Whether a read of the transition to `target` would read nothing: it declares, composes and
   * answers no rename, and from the activation the lifecycle last saw acknowledged (the database's
   * latest accepted one) on the database's current resource identity it is the identity or adds
   * entities only (`additionsOnlyShapeTransition`). Neither asks a rename question or lists a
   * misfit (`listShapeMisfits` lists only transition steps).
   */
  private async shapeReadSkipped(
    lifecycle: Pick<ProjectLocalProcessLifecycle, "acknowledgedShapeActivation">,
    target: readonly EntityStatement[],
    input: ProjectShapeRenameInputV1,
  ): Promise<boolean> {
    if (input.declared !== undefined || input.composed !== undefined || input.answers !== undefined)
      return false;
    const acknowledged = await lifecycle.acknowledgedShapeActivation?.();
    if (acknowledged === undefined) return false;
    return (
      shapeEntitiesDigest(target) === acknowledged.entitiesDigest ||
      additionsOnlyShapeTransition(acknowledged, target)
    );
  }
  /**
   * A source write's renames and misfits, in one database snapshot. A write with no choices whose
   * transition reads nothing (`shapeReadSkipped`) is null. A streamed
   * preview's read (`preview`) is counted apart and restores no missing archive.
   */
  private readonly shapeTransition: ProjectShapeTransitionAssessmentV1 = async (
    target,
    input,
    signal,
  ) => {
    const lifecycle = this.lifecycle;
    if (lifecycle === undefined || !("assessShapeTransition" in lifecycle)) {
      throw new TypeError("project database lifecycle is not composed");
    }
    if (input.choices === undefined && (await this.shapeReadSkipped(lifecycle, target, input))) {
      return null;
    }
    workCount(
      input.preview === true
        ? "project-service.shape-read.preview"
        : "project-service.shape-read.admission",
    );
    return workTimedAsync("project-service.shape-read", () =>
      lifecycle.assessShapeTransition(
        target,
        {
          ...(input.declared === undefined ? {} : { declared: input.declared }),
          ...(input.composed === undefined ? {} : { composed: input.composed }),
          ...(input.answers === undefined ? {} : { answers: input.answers }),
          ...(input.preview === true ? { preview: true } : {}),
        },
        signal,
        removedDataForConfiguration(this.project.configuration),
      ),
    );
  };
  /**
   * A held folder start's repair candidate that waits for the person's confirmation: status lists
   * it as a workspace confirmation and `karst confirm` answers it, as for a running folder save.
   */
  private heldStartConfirmation:
    | HeldStartConfirmationPendingV1<AcceptedProjectRevisionV3>
    | undefined;
  /**
   * A held history-sourced start's repair, from the hold until the repair lifts it (or the session
   * ends): the project target's draft tools assess their complete source as its candidate.
   */
  private heldHistoryRepair: ProjectSourceHeldRepairV1 | undefined;
  /** A held start (either source mode), from the hold until `ended`. */
  private standingStart: StandingStartHoldV1 | undefined;
  /**
   * The dependency files a held start's session kept from a refused dependency change, which no
   * revision records; undefined while the installed files are the head's. Dependency changes take
   * them as their basis and repair candidates record them.
   */
  private heldDependencyFiles: readonly ProjectDependencyFileV1[] | undefined;
  /**
   * Held across each repair attempt of a held start (a folder capture's admission, a history
   * draft's assessment and commit) and each dependency change admitted while held, so no change
   * installs a new dependency state between a repair's assessment and its commit.
   */
  private readonly repairSection = createRepairSectionV1();
  /** Counts the dependency states a held start's session installed (kept or lifted on). */
  private heldDependencyState = 0;
  /** A held start stopped holding. */
  private startHoldEnded(start: StandingStartHoldV1): void {
    if (this.standingStart !== start) return;
    this.standingStart = undefined;
    this.heldDependencyFiles = undefined;
  }
  /**
   * Rename questions, read through the same lifecycle; a transition that reads nothing
   * (`shapeReadSkipped`) asks none. Every save that cannot answer a
   * question (an editor's, the invocation engine's) reads them at assessment.
   */
  private readonly shapeRenames: ProjectShapeRenameAssessmentV1 = async (target, input, signal) => {
    const lifecycle = this.lifecycle;
    if (lifecycle === undefined || !("assessShapeRenames" in lifecycle)) {
      throw new TypeError("project database lifecycle is not composed");
    }
    if (await this.shapeReadSkipped(lifecycle, target, input)) return NO_SHAPE_RENAMES;
    workCount("project-service.shape-read.admission");
    return workTimedAsync("project-service.shape-read", () =>
      lifecycle.assessShapeRenames(target, input, signal),
    );
  };
  /**
   * The publication of an activated accepted record (Q7, A15): the served release's active or recent
   * release for it, else, for the accepted head, a build from accepted history; null for an older
   * record no release holds. The head counts as activated while a failed delivery holds it.
   */
  private async activatedPublicationAt(
    selected: ProjectSnapshotV3,
  ): Promise<BoundProjectPublication | null> {
    const record = this.served.retainedRecordAt(selected.accepted);
    if (record !== null)
      return sameFinalHead(record.acceptedHead, selected.head) ? record.publication : null;
    const history = this.servingHistory;
    const head = history?.accepted() ?? null;
    if (
      history === undefined ||
      head === null ||
      head.acceptedRecordId !== selected.accepted.acceptedRecordId ||
      head.acceptedRevisionId !== selected.accepted.acceptedRevisionId ||
      !sameFinalHead(head.head, selected.head)
    )
      return null;
    return publicationAt(history, {
      head: selected.head,
      acceptedRevisionId: selected.accepted.acceptedRevisionId,
      acceptedRecordId: selected.accepted.acceptedRecordId,
    });
  }
  /** An activated accepted revision's declarations (`activatedPublicationAt`), else null. */
  private readonly acceptedEntitiesAt: ProjectAcceptedEntitiesReadV1 = async (selected) => {
    const publication = await this.activatedPublicationAt(selected);
    return publication === null ? null : publishedEntitiesFromPublication(publication);
  };
  /**
   * Drops what removals left for deletion once the predecessor drained. Bound when
   * the database cleanup owner is composed; each delivery runs it after the predecessor retires.
   */
  private dropRemovedStorage: (() => void) | undefined;
  private promotionWorker: ProjectPromotionWorker | undefined;
  /**
   * Everything serving hears from authoring, in one order. A listener error that fails no post is
   * logged as an activity note; a failure delivering that note is not reported again, or one
   * failing listener would loop.
   */
  private readonly events = createAuthoringEvents((error, event) => {
    if (
      event.kind === "activity" &&
      event.event.kind === "note" &&
      event.event.component === "authoring-events"
    )
      return;
    this.emitActivity({
      kind: "note",
      component: "authoring-events",
      level: "error",
      message: `a ${event.kind} event listener failed: ${error instanceof Error ? error.message : String(error)}`,
    });
  });
  private readonly served: ServedReleaseV1;
  /** Serving's ack across a channel (G13); undefined in `direct` mode. */
  private servingAck: (() => Promise<void>) | undefined;
  private currentViewSelection: () => import("@karst/authoring/project-history-metadata").ProjectViewSelectionV1 =
    () => ({ mode: "latest", generation: 0 });
  private sourceTargetAcceptedDelivery:
    | ((
        accepted: AcceptedProjectRevisionV3,
        serving?: () => void,
        prospective?: ProspectiveDeliveryV1,
      ) => Promise<unknown>)
    | undefined;
  /**
   * Project source target deliveries a save answered at `serving`, while their tail runs. Every
   * gated commit waits for them, and close drains them before accepted history closes.
   */
  private readonly answered = createAnsweredDeliveriesV1();
  /**
   * The accepted delivery of a restore under a dependency change, which runs inside the exclusive
   * section: it does not wait on the gate that section holds.
   */
  private sectionAcceptedDelivery: DependencySectionDeliveryV1 | undefined;
  /**
   * Counts work the gated host does not see (accepted deliveries, program saves) in the authoring
   * gate, so a dependency change waits for it. Bound with the final runtime.
   */
  private gateMutation: (<T>(operation: () => Promise<T>) => Promise<T>) | undefined;
  private readonly counted = <T>(operation: () => Promise<T>): Promise<T> =>
    this.gateMutation === undefined ? operation() : this.gateMutation(operation);
  /** `counted` for a save's prospective delivery, inside its commit's shared mutation. */
  private gateJoined: (<T>(operation: () => Promise<T>) => Promise<T>) | undefined;
  private readonly joined = <T>(operation: () => Promise<T>): Promise<T> =>
    this.gateJoined === undefined ? operation() : this.gateJoined(operation);
  private startupDeliveriesReleased = false;
  /** Bound once program reconciliation exists. */
  private attachmentCoordinator: AttachmentCoordinatorV1 | undefined;
  private workspace: ProjectWorkspaceCoordinator | undefined;
  /**
   * Native edit deliveries wait until startup promotion recovery settles. An edit accepted during
   * startup would otherwise activate its lifecycle before recovery reconciles the prior durable
   * promotion entry against it.
   */
  private releaseStartupDeliveries: () => void = () => undefined;
  /** Set by `open()`: publishes the control channel once accepted history is recovered. */
  private historyRecovered: ((history: NativeAcceptedProjectHistory) => void) | undefined;
  /**
   * `bash`'s `curl` in the service process (plan `agent-bash-protocol` P01): just-bash's own network layer cannot
   * run there, so `agentBashFetchV1` enforces `agent.network` over the service process's runtime `fetch`, or under
   * `agent.networkRelay` over the relay-routed one, which refuses every non-loopback request
   * naming the missing relay when the page configured none.
   */
  private browserAgentFetch() {
    const material = this.dependencies.agentCompositionMaterial;
    const relayFetch = nodeHostNetworkFacts.relayFetch;
    if (relayFetch === undefined)
      throw new TypeError("the browser runtime has no relay-routed fetch");
    return agentBashFetchV1(
      material.agentNetwork,
      agentNetworkRelayForConfiguration(material.startup.configuration)
        ? relayFetch
        : (url, init) => globalThis.fetch(url, init),
    );
  }

  /** The browser-runtime profile never admits authored `node:` imports. */
  private get admissionRuntime(): KarstAdmissionRuntime {
    return this.dependencies.browserProfile === undefined ? "native" : "browser-runtime";
  }
  /** The environment file the launch reads and Helm Secrets edits, by profile. */
  private get environmentFile(): ProjectEnvironmentFileV1 {
    return serviceEnvironmentFile(this.project, this.dependencies.browserProfile);
  }
  private readonly startupDeliveries = new Promise<void>((resolve) => {
    this.releaseStartupDeliveries = () => {
      this.startupDeliveriesReleased = true;
      resolve();
    };
  });

  constructor(
    private readonly project: ValidatedProjectRoot,
    private readonly lease: ProjectMutationLease,
    private readonly dependencies: ProjectRuntimeDependencies,
    canBootstrap: boolean,
  ) {
    this.activity = dependencies.activity ?? createProjectActivityBus();
    this.served = createServedRelease({
      currentSelection: () => this.currentViewSelection(),
      subscribeActivity: (listener) => this.activity.subscribe(listener),
      interpreted: this.issuedRecords,
      events: this.events,
      acknowledge: () => this.servingAck?.(),
    });
    this.installedRuntime = dependencies.installedRuntimeAuthority;
    // One subscriber publishes the delivery milestone measurement, for every
    // `serving` event whatever emitted it. One opening is constructed per
    // service start, so the subscription's lifetime is the service's.
    this.activity.subscribe((event) => {
      if (
        event.kind === "delivery-started" ||
        event.kind === "delivery-step" ||
        event.kind === "browser-release-broadcast"
      ) {
        // Edit latency attribution.
        publishInstalledMeasurement(() => ({
          kind: event.kind,
          ...(event.kind === "delivery-step"
            ? { phase: event.step, elapsedMs: event.elapsedMs }
            : {}),
        }));
        return;
      }
      if (event.kind !== "serving") return;
      publishInstalledMeasurement(() => ({
        kind: "project-delivery-milestone",
        milestone: "serving",
        projectRoot: this.project.root,
        acceptedRevisionId: event.acceptedRevisionId,
        acceptedRecordId: event.acceptedRecordId,
        acceptedHead: event.acceptedHead,
        publicationRef: event.publicationRef,
        versionId: event.versionId,
        promotionCursor: event.promotionCursor,
      }));
    });
    const candidateDiscovery = candidateDiscoveryModeForConfiguration(project.configuration);
    const typeChecker = typeCheckerForConfiguration(project.configuration, this.admissionRuntime);
    // A history-sourced project has no folder to capture or bind.
    const nativeFilesystem = nativeFilesystemForConfiguration(project.configuration);
    const authoring = Object.freeze({
      autoRepair: autoRepairForConfiguration(project.configuration),
      autoReprint: autoReprintForConfiguration(project.configuration),
    });
    const browserProfile = this.dependencies.browserProfile;
    const openedHistory = this.dependencies.openedHistory;
    this.sessionOpening = createProjectSessionStateOpening({
      onHistoryRecovered: async (history) => {
        this.historyRecovered?.(history);
      },
      recoveryAfterServing: true,
      ...(openedHistory !== undefined
        ? { openedHistory }
        : {
            ...(browserProfile === undefined
              ? {}
              : { browserHistoryDatabase: browserServiceHistoryDatabase(project, browserProfile) }),
          }),
      // The invocation engine's saves cannot answer rename questions: it refuses them.
      shapeRenames: this.shapeRenames,
      acceptedEntities: this.acceptedEntitiesAt,
      admissionRuntime: this.admissionRuntime,
      agentComposition: this.dependencies.agentCompositionMaterial,
      warmProgramStyles: async (pace) => {
        const record = this.served.activeRecord;
        return record !== null
          ? warmProgramStyleCompilerV1(record.publication, await this.ensureAuthorities(), pace)
          : false;
      },
      ...(canBootstrap
        ? {
            createFreshOpening: ({ historyIdentity, opening }) => {
              let stores: ProjectSourceStores | undefined;
              let installedChecker: InstalledCheckerSelectionOwnerV1 | undefined;
              return {
                open: async () => {
                  this.openedFresh = true;
                  const authorities = await this.ensureAuthorities();
                  let capture: CapturedProjectWorkspace | undefined;
                  let content: Pick<CapturedProjectWorkspace, "source" | "assets">;
                  if (nativeFilesystem) {
                    stores = await this.openStores();
                    capture = await this.captureWorkspace(stores);
                    content = capture;
                  } else {
                    if (opening === undefined) {
                      throw new TypeError("history-sourced fresh opening has no opening file");
                    }
                    const openingContent = projectOpeningContent(opening);
                    content = {
                      source: await withProjectDependencyFiles(
                        this.project.root,
                        openingContent.source,
                      ),
                      assets: openingContent.assets,
                    };
                  }
                  const baseContext = projectBaseDerivationContextV1(
                    authorities,
                    candidateDiscovery,
                    authoring,
                    admissionConfigurationForConfiguration(
                      this.project.configuration,
                      this.admissionRuntime,
                    ),
                  );
                  installedChecker = createInstalledCheckerSelectionOwnerV1(
                    authorities.projectDependencies,
                    authorities.servingProjection,
                    { checker: typeChecker, editorTypings: nativeFilesystem },
                  );
                  const selected = installedChecker.select(baseContext);
                  const identity =
                    historyIdentity ??
                    Object.freeze({
                      revision: 1 as const,
                      sessionId: `session:${nodeProjectEntropy.randomToken()}`,
                      walEpoch: `epoch:${nodeProjectEntropy.randomToken()}`,
                    });
                  const unstored = authorities.projectDependencies.unstoredDerivation;
                  return Object.freeze({
                    identity,
                    historyMode: "serving" as const,
                    ...(unstored === undefined
                      ? {}
                      : {
                          dependencyDerivation: Object.freeze({
                            identity: authorities.projectDependencies.identity,
                            bytes: unstored,
                          }),
                        }),
                    opening: Object.freeze({
                      kind: "project-opening" as const,
                      source: content.source,
                      assets: content.assets,
                      derivationContext: selected.context,
                    }),
                    authorities: this.finalAuthoritySet({
                      authorities,
                      baseContext,
                      installedChecker,
                      ...(stores === undefined ? {} : { stores }),
                      ...(capture === undefined ? {} : { initialCapture: capture }),
                      candidateDiscovery,
                    }),
                  });
                },
                rollback: async () => {
                  await installedChecker?.close();
                  await stores?.close();
                },
              };
            },
          }
        : {}),
      createRecoveryAuthoritiesOpening: ({ accepted, history }) => {
        let stores: ProjectSourceStores | undefined;
        let installedChecker: InstalledCheckerSelectionOwnerV1 | undefined;
        return {
          open: async () => {
            const authorities = await this.ensureAuthorities();
            if (nativeFilesystem) stores = await this.openStores();
            const baseContext = projectBaseDerivationContextV1(
              authorities,
              accepted.admissionConfiguration.candidateDiscoveryMode,
              authoring,
              accepted.admissionConfiguration,
            );
            // The current configuration selects the checker. Another checker than the one
            // that accepted this history changes the selected context, so startup re-checks below.
            installedChecker = createInstalledCheckerSelectionOwnerV1(
              authorities.projectDependencies,
              authorities.servingProjection,
              { checker: typeChecker, editorTypings: nativeFilesystem },
            );
            const selected = installedChecker.select(baseContext);
            let upgrade:
              | { readonly basis: string; readonly predecessor: CurrentClientApplicationPlanV1 }
              | undefined;
            let capture: CapturedProjectWorkspace | undefined;
            // A partition is not part of the context: its change shows only in the accepted link.
            if (
              selected.context.id !== accepted.derivationAuthority.derivationContextId ||
              (await acceptedLibraryLinkDiffersV1(accepted, authorities))
            ) {
              // The installed authority changed (a partition, a dependency state): the start upgrades the
              // latest revision. A selected historical view would refuse it and leave no service to
              // return to latest with, so the start returns to latest; a view selection is not data.
              if ((await history.readViewSelection()).mode === "historical") {
                await history.mutateHistory(
                  hashCanonicalId(
                    "history_",
                    new TextEncoder().encode(
                      JSON.stringify([
                        "startup-upgrade-latest",
                        accepted.acceptedRevisionId,
                        selected.context.id,
                      ]),
                    ),
                  ),
                  { kind: "view-latest" },
                );
                this.emitActivity({
                  kind: "note",
                  component: "history",
                  level: "warn",
                  message:
                    "the installed libraries changed since the last start; the historical view returned to latest",
                });
              }
              const predecessor = await history.loadAcceptedRevision(accepted);
              if (
                predecessor.kind !== "loaded" ||
                predecessor.material.deliveryIntent === undefined
              ) {
                throw new TypeError("startup upgrade cannot load its predecessor publication");
              }
              const retained = await retainedProjectPublicationFromAcceptedRevision({
                loaded: predecessor,
                intent: predecessor.material.deliveryIntent,
              });
              upgrade = {
                basis: accepted.acceptedRevisionId,
                predecessor: projectPublicationApplicationPlan(retained),
              };
              if (stores !== undefined) capture = await this.captureWorkspace(stores);
            }
            return this.finalAuthoritySet({
              authorities,
              baseContext,
              installedChecker,
              ...(upgrade === undefined ? {} : { upgrade }),
              ...(capture === undefined ? {} : { initialCapture: capture }),
              ...(stores === undefined ? {} : { stores }),
              candidateDiscovery,
            });
          },
          rollback: async () => {
            await installedChecker?.close();
            await stores?.close();
          },
        };
      },
    })(project, lease);
  }

  private captureWorkspace(stores: ProjectSourceStores): Promise<CapturedProjectWorkspace> {
    return captureProjectWorkspace(this.project, stores);
  }

  /**
   * A folder start whose upgrade refused: its hold (KST_STARTUP_UPGRADE_HELD, then the refusal's
   * rows) and the capture loop that repairs it from the person's saves. The paused binding still
   * captures the folder on each watch event; a new content id is a save to assess. Karst writes
   * nothing to the folder meanwhile.
   */
  private heldFolderStart(input: {
    readonly reason: StartupUpgradeHeldReasonV1;
    readonly refusal: unknown;
    readonly refused: Pick<CapturedProjectWorkspace, "source" | "assets"> | undefined;
    readonly stores: ProjectSourceStores;
    readonly acceptedRecord: () => string | undefined;
    readonly binding: () => NativeWorkspaceBindingV2 | undefined;
    readonly admit: (
      capture: CapturedProjectWorkspace,
      signal: AbortSignal,
      awaitConfirmation: StartupConfirmationWaitV1,
    ) => Promise<AcceptedProjectRevisionV3>;
  }): StartupUpgradeHeldV1 {
    /** A dependency change the session kept while held makes the dependencies the cause. */
    let reason = input.reason;
    const holdOf = (error: unknown) =>
      projectStartupUpgradeHeld(
        reason,
        startupRefusalRows(error),
        error,
        error instanceof StartupConfirmationRequiredError ? error.reasons : undefined,
      );
    /**
     * The hold once no confirmation request is open: the latest refusal's, or, when the start's
     * own candidate asked, the hold of a folder assessed again.
     */
    let standing = holdOf(
      input.refusal instanceof StartupConfirmationRequiredError
        ? new StartupCaptureStaleError({ kind: "withdrawn" })
        : input.refusal,
    );
    /** Replaces both milestones' hold, once the start parked on it. */
    let publish: ((hold: unknown) => void) | undefined;
    /** The loop's listeners for dependency changes admitted while held. */
    const external = new Set<{
      interrupt(): void;
      changed(outcome: Promise<AcceptedProjectRevisionV3 | "reassess" | undefined>): void;
    }>();
    /** A repair committed or was handed over: later changes no longer answer the hold. */
    let repaired = false;
    let endHold!: (failure: unknown) => void;
    const ended = new Promise<unknown>((resolve) => {
      endHold = resolve;
    });
    const start: StandingStartHoldV1 = Object.freeze({
      head: input.acceptedRecord(),
      hold: () => standing,
      repairing: (head: string | undefined) => !repaired && head === start.head,
      interrupt: () => {
        for (const listener of external) listener.interrupt();
      },
      dependencyChange: () => {
        let settle!: (outcome: AcceptedProjectRevisionV3 | "reassess" | undefined) => void;
        const outcome = new Promise<AcceptedProjectRevisionV3 | "reassess" | undefined>(
          (resolve) => {
            settle = resolve;
          },
        );
        for (const listener of external) listener.changed(outcome);
        return (change: HeldDependencyChangeV1) => {
          if (change.kind === "lift") {
            repaired = true;
            settle(change.accepted);
          } else if (change.kind === "kept") {
            // The folder's source is assessed again under the kept dependencies (`reassess`).
            reason = "installed-dependencies";
            standing = holdOf(change.refusal);
            publish?.(standing);
            settle("reassess");
          } else settle(undefined);
        };
      },
      ended,
    });
    this.standingStart = start;
    return Object.freeze({
      kind: "upgrade-held" as const,
      hold: holdOf(input.refusal),
      ended: (failure?: unknown) => {
        this.startHoldEnded(start);
        endHold(failure);
      },
      repaired: (signal: AbortSignal, refused: (hold: unknown) => void) => {
        publish = refused;
        return repairHeldFolderStartV1({
          ...(input.refused === undefined ? {} : { refused: input.refused }),
          external: (listener) => {
            external.add(listener);
            return () => external.delete(listener);
          },
          section: this.repairSection,
          recordOf: (accepted) => accepted.acceptedRecordId,
          observe: (changed) => {
            const binding = input.binding();
            if (binding === undefined) return () => undefined;
            let seen = binding.status().workspace?.contentId;
            return binding.subscribe((status) => {
              const current = status.workspace?.contentId;
              if (current === undefined || current === seen) return;
              seen = current;
              changed();
            });
          },
          capture: () => this.captureWorkspace(input.stores),
          admit: input.admit,
          acceptedRecord: input.acceptedRecord,
          refusedAttempt: (error) => {
            // One line per refused save, as the binding reports one; status holds the rows.
            this.emitActivity(
              Object.freeze({
                kind: "workspace-status",
                phase: "refused",
                diagnostics: Object.freeze(
                  startupRefusalRows(error).map((row) => {
                    const { code, fault, message, repair } = inspectDiagnostic(
                      row,
                      "native-binding",
                    );
                    return Object.freeze({
                      code,
                      fault,
                      message,
                      ...(repair === undefined ? {} : { repair }),
                    });
                  }),
                ),
              }),
            );
            standing = holdOf(error);
            refused(standing);
          },
          awaiting: (pending, answered) => {
            const prior = this.heldStartConfirmation;
            this.heldStartConfirmation = pending ?? undefined;
            if (pending === null) {
              // A request withdrawn before `karst confirm` took it (a newer save, a close); an
              // answered one reports its resolution where it was answered.
              if (prior !== undefined && answered !== true)
                this.emitActivity(
                  Object.freeze({
                    kind: "confirmation-resolved",
                    source: "workspace",
                    operationId: prior.request.assessmentId,
                    resolution: "cleared",
                  }),
                );
              // Withdrawn or answered, nothing asks any more: the hold says what it said before
              // the request until the next attempt ends (a commit lifts it).
              refused(standing);
              return;
            }
            const { reasons } = pending.request;
            this.emitActivity(
              Object.freeze({
                kind: "confirmation-required",
                source: "workspace",
                operationId: pending.request.assessmentId,
                ...(reasons.length === 0 ? {} : { reasons }),
              }),
            );
            refused(holdOf(new StartupConfirmationRequiredError(reasons)));
          },
          signal,
        }).then((accepted) => {
          repaired = true;
          return accepted;
        });
      },
    });
  }

  /**
   * A history-sourced start whose upgrade refused: its hold (KST_STARTUP_UPGRADE_HELD, then the
   * refusal's rows) and the repair the agent's project drafts make. Each draft admission assesses
   * its complete source as a `project-upgrade` candidate (`heldRepair` of the project source
   * target); the first that commits resolves `repaired`, and the save answers once the start lifted
   * the hold (`ended`). A refused draft changes no row: the head is what is held; a dependency
   * change the session keeps replaces them, since the head is then held under it. After a
   * configuration change alone the head's facts were recovered and nothing recovers the repaired
   * head, so its upgrade keeps the facts it was admitted with (`startupConfiguration`).
   */
  private heldHistoryStart(input: {
    readonly reason: StartupUpgradeHeldReasonV1;
    /** The start's refusal, or the confirmation its unchanged source asks for. */
    readonly refusal:
      | { readonly diagnostics: readonly unknown[] }
      | StartupConfirmationRequiredError;
    readonly history: NativeAcceptedProjectHistory;
    readonly host: ProjectAuthoringHostV2;
    readonly context: (snapshot: ProjectSnapshotV3) => Promise<ResolvedDerivationContextV1>;
  }): StartupUpgradeHeldV1 {
    let hold: unknown =
      input.refusal instanceof StartupConfirmationRequiredError
        ? projectHistoryStartupUpgradeHeld(input.reason, [], input.refusal, input.refusal.reasons)
        : projectHistoryStartupUpgradeHeld(input.reason, input.refusal.diagnostics, input.refusal);
    /** Replaces both milestones' hold, once the start parked on it. */
    let publish: ((hold: unknown) => void) | undefined;
    /** A repair committed or was handed over: later changes no longer answer the hold. */
    let repaired = false;
    let commit!: (accepted: AcceptedProjectRevisionV3) => void;
    const committed = new Promise<AcceptedProjectRevisionV3>((resolve) => {
      commit = resolve;
    });
    let lift!: (failure: unknown) => void;
    const lifted = new Promise<unknown>((resolve) => {
      lift = resolve;
    });
    const repair: ProjectSourceHeldRepairV1 = Object.freeze({
      get hold() {
        return hold;
      },
      derivationContext: input.context,
      dependencies: () => this.heldDependencyFiles,
      ...(input.reason === "admission-configuration"
        ? { startupConfiguration: true as const }
        : {}),
      // A repair cannot answer rename questions: it changes the shape in a later save (D6).
      authoring: (() => {
        const shaped = refuseUnansweredShapeRenamesV1({
          host: input.host,
          shapeRenames: this.shapeRenames,
          ways: ["separate-saves"],
        });
        const authoring = sectionedHeldRepairAuthoringV1({
          shaped,
          section: this.repairSection,
          state: () => this.heldDependencyState,
          hold: () => (repaired ? undefined : hold),
        });
        bindProjectAuthoringAttemptLifecycleV1(authoring, shaped, (operation) => operation());
        return authoring;
      })(),
      committed: async (accepted: AcceptedProjectRevisionV3) => {
        repaired = true;
        commit(accepted);
        await lifted;
      },
    });
    this.heldHistoryRepair = repair;
    const start: StandingStartHoldV1 = Object.freeze({
      head: input.history.accepted()?.acceptedRecordId,
      hold: () => hold,
      repairing: (head: string | undefined) => !repaired && head === start.head,
      // A draft repair asks nothing it waits on inside the repair section.
      interrupt: () => undefined,
      dependencyChange: () => (change: HeldDependencyChangeV1) => {
        if (change.kind === "lift") {
          repaired = true;
          commit(change.accepted);
        } else if (change.kind === "kept") {
          // The head is held under the kept dependencies: the next draft admission assesses under them.
          hold = projectHistoryStartupUpgradeHeld(
            "installed-dependencies",
            change.refusal.diagnostics,
            change.refusal,
          );
          publish?.(hold);
        }
      },
      ended: lifted,
    });
    this.standingStart = start;
    return Object.freeze({
      kind: "upgrade-held" as const,
      hold,
      repaired: (signal: AbortSignal, refused: (hold: unknown) => void) =>
        new Promise<AcceptedProjectRevisionV3>((resolve, reject) => {
          publish = refused;
          const aborted = () => reject(signal.reason);
          if (signal.aborted) return aborted();
          signal.addEventListener("abort", aborted, { once: true });
          void committed.then((accepted) => {
            signal.removeEventListener("abort", aborted);
            // The draft committed on the head this hold names; anything else is no repair.
            if (input.history.accepted()?.acceptedRecordId !== accepted.acceptedRecordId)
              reject(new TypeError("the accepted head moved under a held start's repair"));
            else resolve(accepted);
          });
        }),
      ended: (failure?: unknown) => {
        if (this.heldHistoryRepair === repair) this.heldHistoryRepair = undefined;
        this.startHoldEnded(start);
        lift(failure);
      },
    });
  }

  /**
   * `karst confirm` for a held start's repair candidate: the same request a running folder save
   * takes (its assessment id and candidate key). Undefined when no held candidate waits.
   */
  private async confirmHeldStart(request: {
    readonly patchId: string;
    readonly candidateKey: ProjectCandidateKeyWire;
  }): Promise<ProjectWorkspaceConfirmationOutcome | undefined> {
    const pending = this.heldStartConfirmation;
    if (pending === undefined) return undefined;
    const outcome = await pending.answer(request);
    // Still waiting: the request named another candidate, and nothing was resolved.
    if (this.heldStartConfirmation === pending) return Object.freeze({ kind: "stale" });
    this.emitActivity(
      Object.freeze({
        kind: "confirmation-resolved",
        source: "workspace",
        operationId: pending.request.assessmentId,
        resolution: outcome.kind === "accepted" ? "confirmed" : "cleared",
      }),
    );
    if (outcome.kind === "stale") return Object.freeze({ kind: "stale" });
    if (outcome.kind === "refused") {
      const diagnostics = startupRefusalRows(outcome.error)
        .slice(0, 8)
        .map((row) => inspectDiagnostic(row, "native-binding"));
      return Object.freeze({
        kind: "refused",
        ...(diagnostics.length === 0 ? {} : { diagnostics: Object.freeze(diagnostics) }),
      });
    }
    const head = outcome.accepted.head;
    return Object.freeze({
      kind: "accepted",
      acceptedHead: Object.freeze({
        sessionId: head.sessionId,
        walEpoch: head.walEpoch,
        seq: head.seq,
        projectId: String(head.projectId),
      }),
    });
  }

  private async ensureAuthorities(): Promise<ProjectSessionAuthorities> {
    if (this.authorities !== undefined) return this.authorities;
    if (this.dependencies.authorities !== undefined) {
      this.adoptAuthorities(this.dependencies.authorities);
      return this.dependencies.authorities;
    }
    const authorities = await createProjectSessionAuthorities(
      this.dependencies.installedAuthorityRoot ?? this.project.root,
      this.installedRuntime,
      this.dependencies.agentCompositionMaterial.servingProjection,
      createFsEcosystemMaterialStore(projectEcosystemMaterialRoot(this.project.root)),
      this.dependencies.solidCatalog,
      this.dependencies.projectDependencies,
    );
    this.adoptAuthorities(authorities);
    this.ownsAuthorities = true;
    return authorities;
  }

  /** The session authorities now; serving hears their catalog values when those change. */
  private adoptAuthorities(next: ProjectSessionAuthorities | undefined): void {
    const values = next?.catalogValues ?? null;
    const changed = values !== (this.authorities?.catalogValues ?? null);
    this.authorities = next;
    if (changed) this.events.post(Object.freeze({ kind: "catalog-values", values }));
  }

  /**
   * Build the owners of `dependencies` beside the serving ones. They keep
   * the prior owners' swapped libraries unless `libraries` replaces them; a
   * dependency change cannot drop a swap.
   */
  private async dependencyOwnerFor(
    dependencies: ProjectDependencies,
    prior: DependencyOwnerV1,
    libraries?: LibrarySwapOwnersV1,
    timings?: LibrarySwapTimingsV1,
  ): Promise<DependencyOwnerV1> {
    let started = performance.now();
    const lap = (name: string) => {
      const now = performance.now();
      if (timings !== undefined) timings[name] = now - started;
      started = now;
    };
    const installedRuntime = installedKarstRuntimeAuthority(
      dependencies,
      prior.installedRuntime.packageRoot,
    );
    const overlayRoot = libraries?.overlayRoot ?? prior.authorities.libraryOverlayRoot;
    const authorities = await createProjectSessionAuthorities(
      this.dependencies.installedAuthorityRoot ?? this.project.root,
      installedRuntime,
      this.dependencies.agentCompositionMaterial.servingProjection,
      createFsEcosystemMaterialStore(projectEcosystemMaterialRoot(this.project.root)),
      this.dependencies.solidCatalog,
      dependencies,
      {
        ...(overlayRoot === undefined ? {} : { overlayRoot }),
        catalogValues: libraries?.catalogValues ?? prior.authorities.catalogValues,
        // A dependency change keeps the serving partition when every answer its compile read is
        // unchanged (`projectLibraryPartitionV1`); a swap compiles its overlay.
        ...(libraries === undefined && prior.authorities.compiledLibraryPartition !== undefined
          ? { compiledPartition: prior.authorities.compiledLibraryPartition }
          : {}),
        ...(timings === undefined
          ? {}
          : {
              onPhase: (phase: string, ms: number) => {
                timings[`prepare.authorities.${phase}`] = ms;
              },
            }),
      },
    );
    // The partition compile, the catalog theme and the style natives.
    lap("prepare.authorities");
    let shell: ProjectShellAssets | undefined;
    try {
      // A swap refuses a Helm without a panel library; a dependency change serves the shell as before.
      shell = await this.shellAssetsFor(
        authorities,
        libraries !== undefined,
        libraries?.uiStylesheet,
      );
      lap("prepare.shell");
    } catch (error) {
      await authorities.close?.().catch(() => undefined);
      throw error;
    }
    // The checker reads the dependency state, not the library partition: a swap keeps the serving
    // checker, so its relink successor checks warm.
    const installedChecker =
      dependencies.identity === prior.authorities.projectDependencies.identity
        ? prior.installedChecker
        : createInstalledCheckerSelectionOwnerV1(dependencies, authorities.servingProjection, {
            checker: typeCheckerForConfiguration(this.project.configuration, this.admissionRuntime),
            editorTypings: nativeFilesystemForConfiguration(this.project.configuration),
          });
    const next = {
      ...dependencyOwnerOf(authorities, installedChecker, installedRuntime, this.admissionRuntime),
      ...(shell === undefined ? {} : { shell }),
    };
    lap("prepare.owners");
    return next;
  }

  /** The serving shell with `authorities`' panel library and, when given, another UI stylesheet. */
  private async shellAssetsFor(
    authorities: ProjectSessionAuthorities,
    requirePanel: boolean,
    uiStylesheet?: Uint8Array,
  ): Promise<ProjectShellAssets | undefined> {
    const current = this.shellAssets;
    if (current === undefined) return undefined;
    const panel = requirePanel
      ? await authorities.shellPanelLibrary()
      : await authorities.shellPanelLibrary().catch(() => undefined);
    // The shell keeps its members' assets; only a replaced UI stylesheet is hashed.
    return current.withPanel(panel, uiStylesheet);
  }

  /**
   * In the browser runtime `.karst/outcomes` (source-target drafts) is a storage-backed
   * folder, whose quota and commit failures are coded refusals.
   */
  private outcomesStorageFolder(): { readonly storageFolder?: string } {
    return this.dependencies.browserProfile === undefined
      ? {}
      : { storageFolder: join(this.project.karstDirectory, "outcomes") };
  }

  private openStores(): Promise<ProjectSourceStores> {
    return this.dependencies.createSourceStores === undefined
      ? openProjectSourceStores(
          this.project,
          this.dependencies.browserProfile === undefined ? undefined : nodeOwnedDirectory,
        )
      : this.dependencies.createSourceStores(this.project);
  }

  private finalAuthoritySet(input: {
    readonly authorities: ProjectSessionAuthorities;
    readonly baseContext: ResolvedDerivationContextV1;
    readonly installedChecker: InstalledCheckerSelectionOwnerV1;
    /** Absent exactly for a history-sourced project. */
    readonly stores?: ProjectSourceStores;
    readonly initialCapture?: CapturedProjectWorkspace;
    readonly candidateDiscovery: CandidateDiscoveryMode;
    readonly upgrade?: {
      readonly basis: string;
      readonly predecessor: CurrentClientApplicationPlanV1;
    };
  }): FinalProjectSessionAuthoritySet {
    const delivery = new LateBoundFinalDeliveryPort();
    let history: NativeAcceptedProjectHistory | undefined;
    let coordinator: ProjectWorkspaceCoordinator | undefined;
    /**
     * The capture a held start's repair candidate admits: its commit's installation expects exactly
     * that capture, which the binding then adopts as its fence.
     */
    let repairWorkspace: CapturedProjectWorkspace["revision"]["ref"] | undefined;
    let activateAuthoring:
      | ((signal?: AbortSignal) => Promise<ProjectSessionAuthorityReadinessAttemptV1>)
      | undefined;
    let activateRecovery: (() => void) | undefined;
    let closed = false;
    let coordinatorClosed = false;
    let checkerClosed = false;
    let storesClosed = false;
    const requestedAdmissionConfiguration = admissionConfigurationForConfiguration(
      this.project.configuration,
      this.admissionRuntime,
    );
    // The dependency owners serve one dependency identity at a time. The host
    // reads them through the delegates below, so a dependency change replaces them without a new
    // host. Contexts follow `contextOwner`, which moves only once a dependency revision is
    // accepted: a context requested while a candidate is assessed still names the accepted state.
    let owner = dependencyOwnerOf(
      input.authorities,
      input.installedChecker,
      this.installedRuntime,
      this.admissionRuntime,
    );
    let contextOwner = owner;
    const contextFor = async (
      snapshot: ProjectSnapshotV3,
      recovery = false,
    ): Promise<ResolvedDerivationContextV1> => {
      const accepted = history?.accepted();
      if (
        accepted === null ||
        accepted === undefined ||
        accepted.acceptedRevisionId !== snapshot.accepted.acceptedRevisionId ||
        accepted.acceptedRecordId !== snapshot.accepted.acceptedRecordId ||
        accepted.head.sessionId !== snapshot.head.sessionId ||
        accepted.head.walEpoch !== snapshot.head.walEpoch ||
        accepted.head.seq !== snapshot.head.seq ||
        accepted.head.projectId !== snapshot.head.projectId
      ) {
        throw new TypeError("derivation context request differs from accepted history");
      }
      const selector = contextOwner;
      const baseContextFor = (configuration: typeof requestedAdmissionConfiguration) =>
        projectBaseDerivationContextV1(
          selector.authorities,
          configuration.candidateDiscoveryMode,
          undefined,
          configuration,
        );
      const baseContext = recovery
        ? baseContextFor(accepted.admissionConfiguration)
        : (selector.requestedBaseContext ??= baseContextFor(requestedAdmissionConfiguration));
      const selected = selector.installedChecker.select(baseContext);
      if (recovery && selected.context.id !== snapshot.derivationContextId) {
        throw new TypeError("reacquired derivation context differs from accepted history");
      }
      this.contextOwners.issued(selected.context.id, selector);
      return selected.context;
    };
    const publication = createFinalProjectPublicationBuilderV2({
      authorities: () => Promise.resolve(owner.authorities),
      installedRuntimeAuthority: () => owner.installedRuntime,
      emit: this.emitActivity,
      interpreted: this.issuedRecords,
      servedPublication: () => this.served.activeRecord?.publication,
    });
    const clientPorts = Object.freeze({
      publish: async (modules: readonly { readonly hash: string }[]) =>
        Object.freeze({
          imageId: clientImageIdOf(owner.authorities.projectDependencies.identity, modules),
        }),
    });
    const authoritySet = Object.freeze<FinalProjectSessionAuthoritySet>({
      host: Object.freeze({
        authorities: Object.freeze({
          tenantId: input.authorities.tenantId,
          clientEcosystemBuilder: delegatingEcosystemBuilder(() => owner.builder),
          solidCatalog: input.authorities.solidCatalog,
          createCheckerBackend: Object.freeze({
            select: (roster: readonly string[], context: ResolvedDerivationContextV1) =>
              owner.installedChecker.backendSelector.select(roster, context),
          }),
          bareImports: delegatingBareImportRule(() => owner.bareImports),
          urlImports: (specifier: string, changeUrls: readonly string[]) =>
            owner.urlImports(specifier, changeUrls),
        }),
        installedPackageTypes: Object.freeze({
          get root() {
            return owner.packageTypes.root;
          },
          get identity() {
            return owner.packageTypes.identity;
          },
        }),
        producers: Object.freeze({
          projectId: ".",
          activationId: hashCanonicalId(
            "b3:",
            new TextEncoder().encode("project-activation-v1\0."),
          ),
          linkedProfile: BOUNDED_SERVER_NF_PROFILE,
          preferredModule: entryModuleForConfiguration(this.project.configuration),
          clientPorts,
          ...(input.authorities.finalDerivation.serverModuleContextMode === undefined
            ? {}
            : {
                contextMode: input.authorities.finalDerivation.serverModuleContextMode,
              }),
          // Every publication carries the
          // generated Helm root. Under SSR both entries carry it; the server renders the
          // panel's client-only placeholder and the panel mounts after hydration.
          helmRoot: true,
        }),
        style: Object.freeze({
          candidateDiscovery: requestedAdmissionConfiguration.candidateDiscoveryMode,
          provenance: Object.freeze({
            origin: "session" as const,
            generationTier: "workspace-author" as const,
          }),
          // The style owners follow the serving owner, like the delegates above.
          get native() {
            return owner.authorities.finalStyle.native;
          },
          get admitted() {
            return owner.authorities.finalStyle.admitted;
          },
          get catalogContract() {
            return owner.authorities.finalStyle.catalogContract;
          },
          ...(input.authorities.finalStyle.loadClassScannerProvider === undefined
            ? {}
            : {
                loadClassScannerProvider: input.authorities.finalStyle.loadClassScannerProvider,
              }),
          ...(input.authorities.finalStyle.loadCssTransformProvider === undefined
            ? {}
            : {
                loadCssTransformProvider: input.authorities.finalStyle.loadCssTransformProvider,
              }),
          ...(input.authorities.finalStyle.cssTransformProvider === undefined
            ? {}
            : {
                cssTransformProvider: input.authorities.finalStyle.cssTransformProvider,
              }),
          ...(input.authorities.finalStyle.classScannerProvider === undefined
            ? {}
            : {
                classScannerProvider: input.authorities.finalStyle.classScannerProvider,
              }),
        }),
        policy: createProjectAdmissionPolicyV1({
          confirmations: admissionConfirmationsForConfiguration(this.project.configuration),
        }),
        autoRepair: autoRepairForConfiguration(this.project.configuration),
        autoReprint: autoReprintForConfiguration(this.project.configuration),
        previewImpact: previewImpactForConfiguration(this.project.configuration),
        delivery: Object.freeze({
          publication,
          ...(input.upgrade === undefined
            ? {}
            : { releaseUpgradePredecessor: input.upgrade.predecessor }),
          workspacePrecondition: () =>
            repairWorkspace !== undefined
              ? Object.freeze({ kind: "observed" as const, workspace: repairWorkspace })
              : projectWorkspacePrecondition({
                  // The recorded mode once bound. Before binding only the fresh opening commits,
                  // and it records the configured mode in the history it creates.
                  nativeFilesystem:
                    history === undefined
                      ? nativeFilesystemForConfiguration(this.project.configuration)
                      : history.nativeFilesystem,
                  openingWorkspace: input.initialCapture?.revision.ref,
                  accepted: history?.accepted() != null,
                  currentWorkspace: coordinator?.status().workspace,
                  acknowledgedWorkspace: coordinator?.status().acknowledgement?.workspace,
                }),
        }),
      }),
      beforeCommit: () => this.answered.drained(),
      invocation: Object.freeze({
        readDefaultMilestoneId: () => history?.readDefaultMilestoneId() ?? Promise.resolve(null),
        authoringGuard: async () => {
          if (history !== undefined && (await history.readViewSelection()).mode === "historical") {
            throw new HistoryStateError(
              "historical-mode",
              "Return to latest before changing authored source.",
            );
          }
        },
        // Authoring assesses in the requested configuration. Only a held start's head is in
        // another one (a refused startup configuration change): its repair assesses under the
        // session context itself, so any other submit refuses here with the hold (either source
        // mode). Restore reads `contextFor`.
        derivationContext: (snapshot) => {
          const accepted = history?.accepted();
          if (
            accepted != null &&
            !sameAdmissionConfigurationV1(
              accepted.admissionConfiguration,
              requestedAdmissionConfiguration,
            )
          ) {
            const hold = this.standingStart?.hold();
            if (hold !== undefined) throw hold;
            throw new TypeError(
              "the accepted head's admission configuration is not the session's, and no start hold stands",
            );
          }
          return contextFor(snapshot);
        },
        recoveryDerivationContext: (snapshot) => contextFor(snapshot, true),
        // The dependency transaction vendors a refused change's URLs.
        vendorUrlImports: (urls) => this.vendorUrlImports(urls),
        ...(input.upgrade === undefined ? {} : { upgradeBeforeRecovery: true as const }),
        ...(input.upgrade === undefined &&
        sameAdmissionConfigurationV1(
          input.baseContext.admissionConfiguration,
          requestedAdmissionConfiguration,
        )
          ? {}
          : {
              admitStartupConfiguration: async (
                runtime: import("./session-composition.js").FinalProjectAuthoringRuntime,
                signal: AbortSignal,
              ) => {
                if (history === undefined)
                  throw new TypeError("configuration admission has no bound history");
                const admitting = history;
                const stores = input.stores;
                /** The start's admission, or with `workspace` and `repair` a repair candidate's. */
                const admit = (
                  workspace: CapturedProjectWorkspace | undefined,
                  attemptSignal: AbortSignal,
                  repair?: true,
                  awaitConfirmation?: StartupConfirmationWaitV1,
                ) =>
                  admitProjectStartupConfigurationV1({
                    ...(awaitConfirmation === undefined ? {} : { awaitConfirmation }),
                    history: admitting,
                    host: runtime.host,
                    configuration: requestedAdmissionConfiguration,
                    context: (snapshot) => contextFor(snapshot),
                    signal: attemptSignal,
                    ...(input.upgrade === undefined ? {} : { installedAuthorityChanged: true }),
                    ...(workspace === undefined || stores === undefined
                      ? {}
                      : { workspace: { capture: workspace, snapshotter: stores.snapshotter } }),
                    ...(repair === undefined ? {} : { repair }),
                    // A repair records the dependency files a held start's session installed.
                    ...(repair === undefined || this.heldDependencyFiles === undefined
                      ? {}
                      : { dependencies: this.heldDependencyFiles }),
                    shapeRenames: this.shapeRenames,
                  });
                const before = admitting.accepted();
                // A configuration change alone admits the accepted source; drift admits the
                // folder's capture.
                const startCapture = input.upgrade === undefined ? undefined : input.initialCapture;
                try {
                  return await admit(startCapture, signal);
                } catch (error) {
                  const accepted = admitting.accepted();
                  if (accepted === null) throw error;
                  // A folder project repairs its folder: the start parks, and the first save that
                  // passes is the upgrade. Only a refusal of the source parks; a Karst fault, a
                  // refusal that left a revision (held after commit) or a close does not.
                  if (
                    stores !== undefined &&
                    admitting.nativeFilesystem !== false &&
                    !signal.aborted &&
                    isRepairableStartupRefusal(error) &&
                    accepted.acceptedRecordId === before?.acceptedRecordId
                  ) {
                    const loaded = await admitting.loadAcceptedRevision(accepted);
                    if (loaded.kind !== "loaded") throw error;
                    const reason: StartupUpgradeHeldReasonV1 =
                      input.upgrade === undefined
                        ? "admission-configuration"
                        : await startupDriftReasonOf(
                            contextOwner.authorities,
                            accepted,
                            typeCheckerForConfiguration(
                              this.project.configuration,
                              this.admissionRuntime,
                            ),
                          );
                    return this.heldFolderStart({
                      reason,
                      refusal: error,
                      // A stale capture was never assessed to the end, and one that asks for a
                      // confirmation is asked again: nothing is skipped.
                      refused:
                        error instanceof StartupCaptureStaleError ||
                        error instanceof StartupConfirmationRequiredError
                          ? undefined
                          : (startCapture ?? loaded.material),
                      stores,
                      acceptedRecord: () => admitting.accepted()?.acceptedRecordId,
                      binding: () =>
                        coordinator?.kind === "folder" ? coordinator.binding : undefined,
                      // The committed capture is the head's installation precondition and the
                      // binding's fence, so installation acknowledges the folder without writing.
                      admit: async (capture, attemptSignal, awaitConfirmation) => {
                        repairWorkspace = capture.revision.ref;
                        let repaired: AcceptedProjectRevisionV3;
                        try {
                          repaired = await admit(capture, attemptSignal, true, awaitConfirmation);
                        } finally {
                          repairWorkspace = undefined;
                        }
                        if (coordinator?.kind === "folder")
                          await coordinator.binding.adoptAdmittedCapture(capture.revision);
                        return repaired;
                      },
                    });
                  }
                  // History-sourced: a refusal of the source whose rows are all user faults parks,
                  // and so does an unchanged source that asks for a confirmation (the agent's
                  // accept_draft on a clean draft submits it again and relays the answer); anything
                  // else (a fault, a close) holds as itself.
                  if (
                    signal.aborted ||
                    accepted.acceptedRecordId !== before?.acceptedRecordId ||
                    (!(error instanceof StartupConfirmationRequiredError) &&
                      (!isStartupAssessmentRefusal(error) ||
                        // A Karst fault among the rows is no user hold: it stays a system fault.
                        !error.diagnostics.every(
                          (row) => (row as { readonly fault?: unknown }).fault === "user",
                        )))
                  )
                    throw error;
                  // The start parks, and the agent's first draft that passes under the session
                  // context is the upgrade.
                  return this.heldHistoryStart({
                    reason:
                      input.upgrade === undefined
                        ? "admission-configuration"
                        : await startupDriftReasonOf(
                            contextOwner.authorities,
                            accepted,
                            typeCheckerForConfiguration(
                              this.project.configuration,
                              this.admissionRuntime,
                            ),
                          ),
                    refusal: error,
                    history: admitting,
                    host: runtime.host,
                    context: (snapshot) => contextFor(snapshot),
                  });
                }
              },
            }),
        delivery,
        ...(this.dependencies.patchFaults === undefined
          ? {}
          : { faults: this.dependencies.patchFaults }),
      }),
      bindRuntime: async ({
        host,
        acceptedHistory,
      }: Parameters<FinalProjectSessionAuthoritySet["bindRuntime"]>[0]) => {
        if (history !== undefined || coordinator !== undefined) {
          throw new TypeError("final project runtime is already bound");
        }
        const lifecycle = this.lifecycle;
        const promotions = this.promotionWorker;
        if (lifecycle === undefined || promotions === undefined) {
          throw new TypeError("serving authorities are not open before final host binding");
        }
        // The recorded source mode selects the coordinator.
        const historySourced = acceptedHistory.nativeFilesystem === false;
        const stores = input.stores;
        if (historySourced !== (stores === undefined)) {
          throw new TypeError("project source stores disagree with the recorded source mode");
        }
        history = acceptedHistory;
        this.servingHistory = acceptedHistory;
        this.dependencyOwners = Object.freeze<DependencyOwnersV1>({
          dependencyIdentity: () => owner.authorities.projectDependencies.identity,
          identity: () => installedAuthorityIdentityV1(owner.authorities),
          serving: () => owner,
          prepare: async (libraries) => {
            const basis = owner;
            const timings: LibrarySwapTimingsV1 = {};
            return Object.freeze({
              owner: await this.dependencyOwnerFor(
                basis.authorities.projectDependencies,
                basis,
                libraries,
                timings,
              ),
              basis,
              libraries,
              timings,
            });
          },
          release: async (prepared) => {
            // A swap's owners share the checker of the owners they were prepared from.
            if (
              prepared.owner.installedChecker === owner.installedChecker ||
              prepared.owner.installedChecker === contextOwner.installedChecker
            )
              return;
            await prepared.owner.installedChecker.close().catch(() => undefined);
          },
          adopt: async (requested) => {
            const prior = owner;
            let next: DependencyOwnerV1;
            if ("owner" in requested) {
              next = await librarySwapAdoptionV1({
                prepared: requested,
                serving: prior,
                release: (stale) => this.dependencyOwners!.release(stale),
                prepareAgain: (serving) =>
                  this.dependencyOwnerFor(
                    serving.authorities.projectDependencies,
                    serving,
                    requested.libraries,
                  ),
              });
            } else {
              if (requested.identity === prior.authorities.projectDependencies.identity) {
                // The other installed authorities are functions of the installed state: unchanged too.
                return Object.freeze({
                  context: (snapshot: ProjectSnapshotV3) => contextFor(snapshot),
                  keep: async () => undefined,
                  revert: async () => undefined,
                });
              }
              next = await this.dependencyOwnerFor(requested, prior);
            }
            // Only the host's delegates name the candidate: the transaction's admission is the one
            // host work that runs while the gate is exclusive, and accepted deliveries and program
            // saves count in the gate. Everything else reads `this.authorities` and
            // `this.installedRuntime`, which name the candidate only once it is kept.
            owner = next;
            let settled = false;
            const issued: string[] = [];
            return Object.freeze({
              // The candidate's context: the installed checker authority under the candidate's
              // dependency state; the roster no longer enters it.
              context: async (snapshot: ProjectSnapshotV3) => {
                const accepted = history?.accepted();
                if (
                  accepted === null ||
                  accepted === undefined ||
                  accepted.acceptedRevisionId !== snapshot.accepted.acceptedRevisionId
                ) {
                  throw new TypeError("dependency admission context differs from accepted history");
                }
                const base = (next.requestedBaseContext ??= projectBaseDerivationContextV1(
                  next.authorities,
                  requestedAdmissionConfiguration.candidateDiscoveryMode,
                  undefined,
                  requestedAdmissionConfiguration,
                ));
                const context = next.installedChecker.select(base).context;
                // Named before the revision is durable: its program requalification may start then.
                issued.push(context.id);
                this.contextOwners.issued(context.id, next);
                return context;
              },
              keep: async (seq?: number) => {
                if (settled) return;
                settled = true;
                contextOwner = next;
                this.adoptAuthorities(next.authorities);
                this.installedRuntime = next.installedRuntime;
                // Prior partitions stay open: replaced shells and link closures still read them.
                const fromSeq = seq ?? history?.accepted()?.head.seq;
                if (next.shell !== undefined && fromSeq !== undefined)
                  this.keepShell(fromSeq, next.shell);
                if (prior.installedChecker !== next.installedChecker)
                  await prior.installedChecker.close().catch(() => undefined);
              },
              revert: async () => {
                if (settled) return;
                settled = true;
                owner = prior;
                for (const id of issued) this.contextOwners.revoked(id, next);
                if (next.installedChecker !== prior.installedChecker)
                  await next.installedChecker.close().catch(() => undefined);
              },
            });
          },
        });
        const authoringGate = createProjectAuthoringReadinessGateV1(host, acceptedHistory);
        let composedDelivery: FinalAuthoringDeliveryPortV1 | undefined;
        const deliverAccepted = async (
          accepted: AcceptedProjectRevisionV3,
          gate: <T>(operation: () => Promise<T>) => Promise<T>,
          serving?: () => void,
          prospective?: ProspectiveDeliveryV1,
        ) => {
          // A delivery that waits for startup recovery lets its revision's write run first.
          if (!this.startupDeliveriesReleased) prospective?.start();
          await this.startupDeliveries;
          if (composedDelivery === undefined) {
            prospective?.start();
            throw new TypeError("final accepted delivery is not composed");
          }
          return gate(() =>
            delivery.deliver(
              accepted,
              new AbortController().signal,
              () => undefined,
              undefined,
              serving,
              prospective,
            ),
          );
        };
        // A prospective delivery runs inside its commit's shared mutation, which waits for it:
        // it joins the gate instead of queueing behind an exclusive operation that waits for that
        // commit.
        const onAccepted = (
          accepted: AcceptedProjectRevisionV3,
          serving?: () => void,
          prospective?: ProspectiveDeliveryV1,
        ) =>
          deliverAccepted(
            accepted,
            prospective === undefined ? this.counted : this.joined,
            serving,
            prospective,
          );
        this.sourceTargetAcceptedDelivery = onAccepted;
        this.sectionAcceptedDelivery = (accepted) =>
          deliverAccepted(accepted, (operation) => operation());
        let folder: FolderProjectWorkspaceCoordinator | undefined;
        let historyCoordinator: HistoryProjectWorkspaceCoordinator | undefined;
        const shapeMisfits = this.shapeMisfits;
        const shapeRenames = this.shapeRenames;
        if (stores === undefined) {
          historyCoordinator = createHistoryWorkspaceCoordinator({
            history: acceptedHistory,
            deliveryRetryBaseMs: this.dependencies.deliveryRetryBaseMs,
            acceptedDelivery: {
              onAccepted,
              answered: this.answered,
              projectRoot: this.project.root,
              restore: {
                host: authoringGate.host,
                derivationContext: contextFor,
                shapeMisfits,
                shapeRenames,
              },
            },
            // A history-sourced project runs dependency transactions only with the browser runtime's installer.
            ...(this.dependencies.dependencyChanges?.installer === undefined
              ? {}
              : { dependencyRestore: this.dependencyRestore }),
          });
          coordinator = historyCoordinator;
        } else {
          folder = await startProjectWorkspaceCoordinator({
            emit: this.emitActivity,
            project: this.project,
            stores,
            host: authoringGate.host,
            history: acceptedHistory,
            derivationContext: contextFor,
            shapeMisfits,
            shapeRenames,
            ...(input.initialCapture === undefined ? {} : { initialCapture: input.initialCapture }),
            onAccepted,
            answered: this.answered,
            deliveryRetryBaseMs: this.dependencies.deliveryRetryBaseMs,
            vendorUrlImports: (urls) => this.vendorUrlImports(urls),
            ...(this.dependencies.dependencyChanges === undefined
              ? {}
              : { dependencyRestore: this.dependencyRestore }),
          });
          coordinator = folder;
        }
        this.workspace = coordinator;
        await coordinator.setHistoricalMode(
          (await acceptedHistory.readViewSelection()).mode === "historical",
        );
        composedDelivery = createFinalProjectDeliveryPortV1({
          history: acceptedHistory,
          currentSelection: () => this.currentViewSelection(),
          nativeDelivery: coordinator.delivery,
          lifecycle,
          promotions,
          recheckCompletedServing: this.dependencies.browserProfile !== undefined,
          emit: this.emitActivity,
          faults: this.dependencies.deliveryFaults,
        });
        const settledCoordinator = coordinator;
        const composed = composedDelivery;
        // Report initial delivery settlement before either source coordinator can retry it.
        delivery.bind(
          Object.freeze({
            ...composed,
            deliver: async (...args: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>) => {
              const [accepted, signal, observeWork, sourceSettled, serving, prospective] = args;
              // The commit's remaining fact retention runs once its revision is served, or the
              // delivery settled without serving: after the caller's reply turn, on the host queue.
              const retain = (): void => {
                setImmediate(() => host.settleAcceptedRetention());
              };
              let delivered: Awaited<ReturnType<FinalAuthoringDeliveryPortV1["deliver"]>> | null =
                null;
              try {
                delivered = await composed.deliver(
                  accepted,
                  signal,
                  observeWork,
                  sourceSettled,
                  () => {
                    serving?.();
                    retain();
                  },
                  prospective,
                );
                return delivered;
              } finally {
                retain();
                settledCoordinator.deliverySettled(args[0], delivered);
                // The delivery retired its predecessor, so what it removed may be dropped now.
                if (delivered !== null) this.dropRemovedStorage?.();
              }
            },
          }),
        );
        activateRecovery = authoringGate.activate;
        const folderCoordinator = folder;
        const historySourceCoordinator = historyCoordinator;
        activateAuthoring = async (signal) => {
          authoringGate.activate();
          // A history-sourced project has no filesystem writer and no folder
          // to prove synchronized: authoring is ready once recovery is, and
          // pending delivery resumes as it does for the filesystem writer.
          if (folderCoordinator === undefined) {
            await historySourceCoordinator?.resumeDelivery();
            return Object.freeze({
              kind: "ready" as const,
              diagnostics: Object.freeze([]),
              work: Object.freeze({}),
            });
          }
          await folderCoordinator.enterFilesystemWriter(signal);
          // Authoring-ready certifies recovered analysis roots, not a quiet workspace.
          // The query queues behind in-flight native work; a
          // human edit still being assessed is `not-synchronized` and stays ordinary native
          // work, because each agent writer proves exact synchronization for itself. Only a
          // failed proof holds, and a held milestone lasts for the session.
          const query = await folderCoordinator.querySynchronization(signal);
          const held = query.outcome === "held" || query.outcome === "cancelled";
          return Object.freeze({
            kind: held ? ("held" as const) : ("ready" as const),
            diagnostics: nativeSynchronizationReadinessDiagnosticsV1(query),
            work: projectReadinessNativeBindingWorkV1(folderCoordinator.status().work),
          });
        };
      },
      close: async () => {
        if (closed) return;
        const failures: unknown[] = [];
        if (!coordinatorClosed) {
          try {
            await coordinator?.close();
            coordinatorClosed = true;
          } catch (error) {
            failures.push(error);
          }
        }
        if (!checkerClosed) {
          try {
            await owner.installedChecker.close();
            checkerClosed = true;
          } catch (error) {
            failures.push(error);
          }
        }
        if (!storesClosed) {
          try {
            await input.stores?.close();
            storesClosed = true;
          } catch (error) {
            failures.push(error);
          }
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1) {
          throw new AggregateError(failures, "final project authority cleanup failed");
        }
        closed = true;
      },
    });
    bindProjectSessionAuthorityReadinessV1(authoritySet, {
      recoveryReady: () => {
        if (activateRecovery === undefined) {
          throw new TypeError("project runtime is not bound before recovery readiness");
        }
        activateRecovery();
      },
      authoringReady: (signal) => {
        if (activateAuthoring === undefined) {
          throw new TypeError("project runtime is not bound before authoring readiness");
        }
        return activateAuthoring(signal);
      },
    });
    return authoritySet;
  }

  /** The dependency transaction's restore, once it runs. */
  private readonly dependencyRestore = <T>(
    restore: DependencyRestoreInput<ProjectAuthoringHostV2, RestoreDerivationContextV1, T>,
  ): Promise<T> => {
    const transactions = this.dependencyTransactions;
    if (transactions === undefined) {
      throw new HistoryStateError(
        "stale-observation",
        "Dependency changes are not running yet; retry the restore.",
      );
    }
    return transactions.restore(restore);
  };

  /**
   * Run dependency changes in this service. The transaction serves the
   * candidate owners while it admits, under the final runtime's exclusive gate section; an
   * accepted revision is delivered after that section ends.
   */
  private startDependencyTransactions(
    history: NativeAcceptedProjectHistory,
    runtime: import("./session-composition.js").FinalProjectAuthoringRuntime,
  ): void {
    const options = this.dependencies.dependencyChanges!;
    const owners = this.dependencyOwners;
    if (owners === undefined) throw new TypeError("dependency owners are not bound");
    let acceptedFiles:
      | { readonly id: string; readonly files: readonly ProjectDependencyFileV1[] }
      | undefined;
    const transactions = createDependencyTransactions<
      ProjectAuthoringHostV2,
      RestoreDerivationContextV1
    >({
      root: this.project.root,
      // The start's read of the running release (null in a source checkout), when the start passed
      // its dependency state.
      release:
        this.dependencies.projectDependencies === undefined
          ? runningReleaseDependencies(readRunningReleaseV1())
          : this.dependencies.projectDependencies.release,
      approval: () => packageApprovalForConfiguration(this.project.configuration),
      emit: this.emitActivity,
      ...(options.runManager === undefined ? {} : { runManager: options.runManager }),
      ...(options.installer === undefined ? {} : { installer: options.installer }),
      ...(options.maintainers === undefined ? {} : { maintainers: options.maintainers }),
      ...(options.contentIds === undefined ? {} : { contentIds: options.contentIds }),
      session: Object.freeze({
        acceptedFiles: async () => {
          const accepted = history.accepted();
          if (accepted === null) return null;
          if (acceptedFiles?.id !== accepted.acceptedRevisionId) {
            const loaded = await history.loadAcceptedRevision(accepted);
            if (loaded.kind !== "loaded")
              throw new TypeError("the accepted revision is unavailable");
            acceptedFiles = {
              id: accepted.acceptedRevisionId,
              files: loaded.material.source.dependencies ?? [],
            };
          }
          // A held start's session may have kept a change no revision records.
          return this.heldDependencyFiles ?? acceptedFiles.files;
        },
        currentIdentity: () => owners.dependencyIdentity(),
        settled: () =>
          heldStartSettledV1({
            standing: () => this.standingStart,
            acceptedRecord: () => history.accepted()?.acceptedRecordId,
          }),
        // A historical view cannot take a dependency revision; it waits for latest. A held start
        // takes it: the change can lift the hold (`admitWhileHeld`).
        deferral: async () =>
          (await history.readViewSelection()).mode === "historical"
            ? new HistoryStateError(
                "historical-mode",
                "Return to latest to change dependencies; the selected historical view keeps serving.",
              )
            : undefined,
        exclusive: <T>(
          operation: (
            admission: DependencyAdmissionPortV1<
              ProjectAuthoringHostV2,
              RestoreDerivationContextV1
            >,
          ) => Promise<T>,
          options?: { readonly yieldTurn?: boolean },
        ) =>
          heldStartDependencyExclusiveV1({
            standing: () => this.standingStart,
            acceptedRecord: () => history.accepted()?.acceptedRecordId,
            section: this.repairSection,
            ...(options?.yieldTurn === true ? { resumed: () => new DependencyTurnYieldV1() } : {}),
            exclusive: () =>
              runtime.exclusive((host) =>
                operation(
                  Object.freeze<
                    DependencyAdmissionPortV1<ProjectAuthoringHostV2, RestoreDerivationContextV1>
                  >({
                    admit: async ({ files, dependencies }) =>
                      this.admitDependencyChange(
                        history,
                        host,
                        await owners.adopt(dependencies),
                        files,
                      ),
                    adopt: async (dependencies) => {
                      const adoption = await owners.adopt(dependencies);
                      return Object.freeze({
                        host,
                        derivationContext: adoption.context,
                        deliver: (accepted: AcceptedProjectRevisionV3) => {
                          if (this.sectionAcceptedDelivery === undefined) {
                            throw new TypeError("final accepted delivery is not composed");
                          }
                          return this.sectionAcceptedDelivery(accepted);
                        },
                        keep: adoption.keep,
                        revert: adoption.revert,
                      });
                    },
                  }),
                ),
              ),
          }),
      }),
    });
    this.dependencyTransactions = transactions;
    if (options.observeFiles !== false)
      this.dependencyWatcher = watchDependencyFiles({
        root: this.project.root,
        check: (retry) => transactions.check(retry),
        ...(options.quietMs === undefined ? {} : { quietMs: options.quietMs }),
        ...(options.auditMs === undefined ? {} : { auditMs: options.auditMs }),
      });
    // Files changed while the service was stopped, or a start whose dependency files differ from
    // the accepted revision's, are an observed change.
    void transactions.check(true).catch(() => undefined);
  }

  /**
   * The authorities a revision was admitted under: the owners that issued its
   * derivation context with its partition; the serving ones for a revision this process did not
   * admit. Between a swap's commit and its keep, `this.authorities` still names the prior
   * partition, so program requalification of the new revision reads its own owners here.
   */
  private async authoritiesOf(occurrence: {
    readonly value: AcceptedProjectRevisionV3;
  }): Promise<ProjectSessionAuthorities> {
    return (
      (await this.contextOwners.ownerOf(occurrence.value))?.authorities ?? this.ensureAuthorities()
    );
  }

  /** The serving session's catalog values; a library swap replaces them. */
  private servingCatalogValues(): SessionCatalogValuesV1 {
    if (this.authorities === undefined)
      throw new TypeError("catalog values are read before the session authorities open");
    return this.authorities.catalogValues;
  }

  /**
   * Adopt rebuilt `karst/helm` and `karst/catalog` libraries. The
   * candidate owners are prepared outside the gate; the adoption and its `library` revision run
   * under the final runtime's exclusive section, as a dependency transaction's do, and the
   * revision is delivered after it.
   */
  private startLibrarySwaps(
    history: NativeAcceptedProjectHistory,
    runtime: import("./session-composition.js").FinalProjectAuthoringRuntime,
    agentEditing: () => boolean,
    subscribeWaiting: (listener: () => void) => () => void,
  ): void {
    const owners = this.dependencyOwners;
    if (owners === undefined) throw new TypeError("dependency owners are not bound");
    const waiting = async () =>
      agentEditing() || (await history.readViewSelection()).mode === "historical";
    this.librarySwaps = createLibrarySwapsV1<PreparedDependencyOwnerV1>({
      waiting,
      subscribeWaiting,
      prepare: async (input) => {
        const catalogValues =
          input.catalogValues === undefined
            ? owners.serving().authorities.catalogValues
            : closeSessionCatalogValuesV1(input.catalogValues);
        const uiStylesheet = await readFile(
          join(input.overlayRoot, LIBRARY_SWAP_UI_STYLESHEET),
        ).then(
          (bytes) => new Uint8Array(bytes),
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          },
        );
        return owners.prepare({
          overlayRoot: input.overlayRoot,
          catalogValues,
          ...(uiStylesheet === undefined ? {} : { uiStylesheet }),
        });
      },
      changes: async (prepared) => {
        // Only the files the candidate partition read, against the same files of the serving root.
        const basisRoot =
          prepared.basis.authorities.libraryOverlayRoot ??
          requireInstalledPackageDirectory(
            "karst",
            prepared.basis.authorities.projectDependencies.root,
          );
        const libraries = [
          ...(await changedSwappedLibraries(
            diskFileStore(),
            prepared.owner.authorities.libraryReads ?? new Map(),
            basisRoot,
          )),
        ];
        if (
          !libraries.includes("catalog") &&
          prepared.basis.authorities.catalogValues.styleContract.id !==
            prepared.owner.authorities.catalogValues.styleContract.id
        ) {
          libraries.push("catalog");
        }
        return Object.freeze({
          libraries: Object.freeze(libraries),
          // Identity alone decides: an identity-equal admission would be a no-op upgrade.
          authority: !sameInstalledAuthorityIdentityV1(
            installedAuthorityIdentityV1(prepared.basis.authorities),
            installedAuthorityIdentityV1(prepared.owner.authorities),
          ),
          shell:
            prepared.owner.shell !== undefined &&
            prepared.owner.shell.identity !==
              (this.shellEpochs.at(-1)?.shell ?? this.startupShell)?.identity,
        });
      },
      admit: (prepared, libraries) =>
        runtime.exclusive(async (host) => {
          // A view or a turn may have changed while the gate drained; nothing is adopted then.
          if (await waiting()) return Object.freeze({ kind: "waiting" as const });
          const started = performance.now();
          const adoption = await owners.adopt(prepared);
          prepared.timings["admit.adopt"] = performance.now() - started;
          return this.admitAdopted(
            history,
            host,
            adoption,
            { libraryChange: libraries },
            prepared.timings,
          );
        }),
      replaceShell: (prepared) => {
        if (prepared.owner.shell !== undefined) this.replaceServingShell(prepared.owner.shell);
      },
      release: (prepared) => owners.release(prepared),
      servingOverlayRoot: () => owners.serving().authorities.libraryOverlayRoot ?? null,
      settled: (result) => this.emitLibrarySwap(result),
      finished: (prepared, outcome) =>
        this.emitActivity({
          kind: "note",
          component: "library-swap",
          level: "info",
          message: `library swap ${outcome.outcome}: ${Object.entries(prepared.timings)
            .map(([phase, ms]) => `${phase} ${Math.round(ms)}ms`)
            .join(", ")}`,
          detail: Object.freeze({
            outcome: outcome.outcome,
            timings: Object.freeze({ ...prepared.timings }),
          }),
        }),
    });
  }

  /**
   * A dependency transaction's admission (`admitAdopted`). While a start is held on the head, nothing
   * serves and the change answers the hold (design held-start-repair D3): a commit is handed to
   * the start, which recovers, serves and lifts it, and the change delivers nothing itself; a
   * candidate under which the head's own context comes back lifts on the head with no revision; a
   * refusal whose rows are all user faults keeps the candidate installed and becomes the hold's
   * rows, so the next repair is assessed under it. A change made after a repair committed runs
   * unheld and delivers once the start lifted.
   */
  private async admitDependencyChange(
    history: NativeAcceptedProjectHistory,
    host: ProjectAuthoringHostV2,
    adoption: Awaited<ReturnType<DependencyOwnersV1["adopt"]>>,
    files: readonly ProjectDependencyFileV1[],
  ): Promise<DependencyAdmissionOutcomeV1> {
    const start = this.standingStart;
    const head = history.accepted();
    if (start === undefined) return this.admitAdopted(history, host, adoption, { files });
    // After a repair committed the change runs unheld: operations and observed changes waited for
    // the start to end before their turn (`settled`); vendoring for a resumed save does not.
    if (!start.repairing(head?.acceptedRecordId))
      return this.admitAdopted(history, host, adoption, { files });
    /** The start served the hand-over: the change answers then, or with what holds it. */
    const lifted = async () => {
      const failure = await start.ended;
      if (failure !== undefined) throw failure;
    };
    // Registered before anything can commit: the folder loop reads it before the moved head.
    const settle = start.dependencyChange();
    try {
      const snapshot = host.acceptedSnapshot();
      if (head === null || snapshot === null)
        throw new TypeError("a held start's dependency change has no accepted head");
      const loaded = await history.loadAcceptedRevision(head);
      if (loaded.kind !== "loaded")
        throw new TypeError("the accepted revision is unavailable for dependency admission");
      const context = await adoption.context(snapshot);
      if (
        context.id === snapshot.derivationContextId &&
        sameAdmissionConfigurationV1(context.admissionConfiguration, head.admissionConfiguration) &&
        sameProjectDependencyFiles(files, loaded.material.source.dependencies ?? [])
      ) {
        // The head's own context is the session's again: the head passed under it, so it serves.
        await adoption.keep();
        this.heldDependencyFiles = undefined;
        this.heldDependencyState += 1;
        settle(Object.freeze({ kind: "lift", accepted: head }));
        return Object.freeze({
          kind: "accepted",
          acceptedRevisionId: head.acceptedRevisionId,
          deliver: lifted,
        });
      }
      const admitted = await this.admitAdopted(
        history,
        host,
        adoption,
        { files },
        undefined,
        // A Karst fault never parks behind the user's hold: the change reverts as unheld.
        (rows) => rows.length > 0 && rows.every((row) => row.fault === "user"),
      );
      if (admitted.kind === "accepted") {
        this.heldDependencyFiles = undefined;
        this.heldDependencyState += 1;
        settle(Object.freeze({ kind: "lift", accepted: admitted.accepted }));
        return Object.freeze({
          kind: "accepted",
          acceptedRevisionId: admitted.acceptedRevisionId,
          deliver: lifted,
        });
      }
      if (!admitted.kept) {
        settle(Object.freeze({ kind: "none" }));
        return admitted;
      }
      this.heldDependencyFiles = files;
      this.heldDependencyState += 1;
      settle(
        Object.freeze({
          kind: "kept",
          refusal: Object.freeze({ kind: "refused", diagnostics: admitted.diagnostics }),
        }),
      );
      return Object.freeze({
        kind: "kept",
        diagnostics: Object.freeze([
          projectInspectDiagnosticFrom(start.hold() as never),
          ...admitted.diagnostics,
        ]),
      });
    } catch (error) {
      settle(Object.freeze({ kind: "none" }));
      throw error;
    }
  }

  /**
   * Admit the accepted source under `adoption`'s candidate owners (a dependency change or a library
   * swap): the candidate is kept once the revision is committed, and served by the prior owners
   * again on a refusal or an error, unless `keepRefused` keeps it (a held start's session, which
   * serves nothing). The revision is delivered by `deliver`, after the exclusive section.
   */
  private async admitAdopted(
    history: NativeAcceptedProjectHistory,
    host: ProjectAuthoringHostV2,
    adoption: Awaited<ReturnType<DependencyOwnersV1["adopt"]>>,
    request: Pick<Parameters<typeof admitDependencyRevisionV1>[0], "files" | "libraryChange">,
    timings?: LibrarySwapTimingsV1,
    keepRefused?: (diagnostics: readonly ProjectInspectDiagnostic[]) => boolean,
  ): Promise<
    | {
        readonly kind: "accepted";
        readonly accepted: AcceptedProjectRevisionV3;
        readonly acceptedRevisionId: `apr2_b3:${string}`;
        deliver(): Promise<void>;
      }
    | (Extract<
        Awaited<ReturnType<typeof admitDependencyRevisionV1>>,
        { readonly kind: "refused" }
      > & { readonly kept: boolean })
  > {
    let kept = false;
    let admitted: Awaited<ReturnType<typeof admitDependencyRevisionV1>>;
    try {
      admitted = await admitDependencyRevisionV1({
        history,
        host,
        ...request,
        context: adoption.context,
        diagnostic: (row: unknown) => inspectWorkspaceDiagnostic(this.project.root, row),
        committed: async (accepted) => {
          kept = true;
          await adoption.keep(accepted.head.seq);
        },
        signal: new AbortController().signal,
        ...(timings === undefined
          ? {}
          : {
              onPhase: (phase: string, ms: number) => {
                timings[`admit.${phase}`] = ms;
              },
            }),
      });
    } catch (error) {
      if (!kept) await adoption.revert();
      throw error;
    }
    if (admitted.kind === "refused") {
      const keep = keepRefused?.(admitted.diagnostics) === true;
      await (keep ? adoption.keep() : adoption.revert());
      return Object.freeze({ ...admitted, kept: keep });
    }
    const accepted = admitted.accepted;
    await adoption.keep(accepted.head.seq);
    if (admitted.diagnostics !== undefined && admitted.diagnostics.length > 0) {
      this.emitActivity({
        kind: "note",
        component: "dependency-admission",
        level: "error",
        message: "dependency revision held after commit",
        detail: admitted.diagnostics,
      });
    }
    return Object.freeze({
      kind: "accepted" as const,
      accepted,
      acceptedRevisionId: accepted.acceptedRevisionId,
      deliver: async () => {
        const started = performance.now();
        try {
          await this.sourceTargetAcceptedDelivery?.(accepted);
        } finally {
          if (timings !== undefined) timings.deliver = performance.now() - started;
        }
      },
    });
  }

  /**
   * The served shell follows the partition of the served release. A kept
   * adoption records its shell from the sequence of the revision it kept; the served release takes it when
   * a release of that partition is promoted (`followServedShell`), whose reload covers it. With no
   * application served nothing does, so the shell is pushed at once.
   */
  private keepShell(fromSeq: number, shell: ProjectShellAssets): void {
    this.shellEpochs.push({ fromSeq, shell });
    if (this.served.activeRecord === null) this.serveShell(shell, true);
  }

  private shellAt(seq: number): ProjectShellAssets | undefined {
    for (let index = this.shellEpochs.length - 1; index >= 0; index -= 1) {
      const epoch = this.shellEpochs[index]!;
      if (epoch.fromSeq <= seq) return epoch.shell;
    }
    return this.startupShell;
  }

  private serveShell(shell: ProjectShellAssets, notify: boolean): void {
    this.shellAssets = shell;
    this.served.replaceShellAssets(shell, { notify });
  }

  /** A promoted release takes its partition's shell, just before the served release posts it. */
  private followServedShell(record: ProjectPromotionRecord): void {
    const shell = this.shellAt(record.acceptedHead.seq);
    if (shell !== undefined) this.serveShell(shell, false);
  }

  /**
   * A shell-only swap (the UI stylesheet): the serving partition's shell is replaced and pushed,
   * since no release changes to reload the page.
   */
  private replaceServingShell(shell: ProjectShellAssets): void {
    const latest = this.shellEpochs.at(-1);
    if (latest === undefined) this.startupShell = shell;
    else latest.shell = shell;
    const served = this.served.activeRecord;
    const servedShell =
      served === null || served === undefined ? shell : this.shellAt(served.acceptedHead.seq);
    if (servedShell !== undefined) this.serveShell(servedShell, true);
  }

  /** Activity for a swap that ran after its call returned (a deferred one). */
  private emitLibrarySwap(result: InstalledLibrarySwapResultV1): void {
    this.emitActivity({
      kind: "note",
      component: "library-swap",
      level: result.outcome === "refused" ? "error" : "info",
      message: `deferred library swap ${result.outcome}`,
      detail: result,
    });
  }

  private async closeDependencyTransactions(): Promise<void> {
    const swaps = this.librarySwaps;
    this.librarySwaps = undefined;
    const swapsClosed = swaps?.close();
    this.dependencyWatcher?.close();
    this.dependencyWatcher = undefined;
    const transactions = this.dependencyTransactions;
    this.dependencyTransactions = undefined;
    await transactions?.close();
    await swapsClosed;
  }

  private async disposeOwnedAuthorities(): Promise<void> {
    if (!this.ownsAuthorities || this.authorities === undefined) return;
    const authorities = this.authorities;
    await authorities.close?.();
    if (this.authorities === authorities) {
      this.adoptAuthorities(undefined);
      this.ownsAuthorities = false;
    }
  }

  /**
   * The service: authoring composes, hands its ports to serving's composition, and drives serving's
   * steps in startup order. Each side reaches the other only through `runtime-boundary.ts`.
   */
  async open(): Promise<ProjectRuntimeState> {
    const { boundaryMode = "direct", servingEnd } = this.dependencies;
    // In a Worker, serving was composed on the main thread before the Worker started, and this
    // thread loads no serving composition.
    const connect: (authoring: AuthoringPortsV1) => ServingPortsV1 =
      servingEnd !== undefined
        ? (authoring) => openAuthoringEndV1(servingEnd.port, authoring, servingEnd.serving)
        : await import("./same-thread-boundary.js").then(
            ({ composeServingInMode }) =>
              (authoring) =>
                composeServingInMode(boundaryMode, {
                  project: this.project,
                  dependencies: this.dependencies,
                  environmentPath: this.environmentFile.path,
                  authoring,
                }),
          );
    return this.composeAuthoring((authoring) => {
      const serving = connect(authoring);
      this.servingAck = serving.fence;
      return serving;
    });
  }

  /** Authoring's half: everything that touches a candidate, history and the lifecycle. */
  private async composeAuthoring(
    connectServing: (authoring: AuthoringPortsV1) => ServingPortsV1,
  ): Promise<ProjectRuntimeState> {
    if (
      this.dependencies.browserAdvertisedOrigin !== undefined &&
      this.dependencies.browserProfile === undefined
    ) {
      throw new BrowserRuntimeProfileError("boot-config-invalid");
    }
    const startupAdmissionConfiguration = admissionConfigurationForConfiguration(
      this.project.configuration,
      this.admissionRuntime,
    );
    const confirmationsNote = effectsAnalysisConfirmationsNote(
      admissionConfirmationsForConfiguration(this.project.configuration),
      startupAdmissionConfiguration,
    );
    if (confirmationsNote !== undefined) this.emitActivity(confirmationsNote);
    /** A held history-sourced start's repair, while one stands (read from nested hosts). */
    const heldHistoryRepair = () => this.heldHistoryRepair;
    const tmpDirectory = join(this.project.karstDirectory, "tmp");
    await mkdirExactDirectory(tmpDirectory, "project tmp directory");
    await chmod(tmpDirectory, 0o700);
    await mkdirExactDirectory(
      join(this.project.karstDirectory, "runtime"),
      "project runtime directory",
    );
    // An accepted revision's publication: the one the served release holds, else built from accepted
    // history (a restart's, the database's committed activation, a retiring predecessor).
    const publicationAtSelector = async (selector: ProjectPublicationActivationSelector) => {
      const served = this.served.activeRecord;
      if (
        served !== undefined &&
        served !== null &&
        served.acceptedRecordId === selector.acceptedRecordId &&
        served.acceptedRevisionId === selector.acceptedRevisionId &&
        sameFinalHead(served.acceptedHead, selector.head)
      )
        return served.publication;
      const history = this.servingHistory;
      if (history === undefined) throw new TypeError("accepted history is not bound to serving");
      return publicationAt(history, selector);
    };
    // Activation carries the row rules and renames stored in the exact accepted
    // record it selects.
    const acceptedAdmission = async (selector: ProjectPublicationActivationSelector) => {
      const history = this.servingHistory;
      if (history === undefined) throw new TypeError("accepted history is not bound to serving");
      // A save's revision activates while its history write waits: its built record is read.
      for (const resident of [history.accepted(), history.prospectiveAccepted()])
        if (
          resident !== null &&
          resident.acceptedRecordId === selector.acceptedRecordId &&
          resident.acceptedRevisionId === selector.acceptedRevisionId
        )
          return resident.admission;
      const loaded = await history.loadAcceptedRevision({
        acceptedRevisionId: selector.acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      });
      if (loaded.kind !== "loaded")
        throw new TypeError("accepted history cannot load the activated record");
      return loaded.value.admission;
    };
    const acceptedRowRules = async (selector: ProjectPublicationActivationSelector) =>
      (await acceptedAdmission(selector)).rowRules;
    const acceptedRenames = async (selector: ProjectPublicationActivationSelector) =>
      (await acceptedAdmission(selector)).renames;
    const browserPort = this.dependencies.browserPort ?? PROJECT_BROWSER_DEFAULT_PORT;
    const endpointPlan = createProjectApplicationEndpointPlan({
      canonicalProjectRoot: this.project.root,
      browserPort,
    });
    // Bound only for a session whose serving awaits recovery, so a folder-sourced restart's recovery
    // starts once the serving operation's host child passed its launch gate: the child boots in its
    // own process while this thread waits for its readiness, and starting at spawn would starve the
    // parent's poll for the child's launch owner, which holds the gate. A session that serves before
    // it recovers leaves this unbound and starts recovery at `portsWired` (`establishServing`).
    let hostGateOpenedDuringServing: (() => void) | undefined;
    const hostProcessHooks = hostProcessActivityHooks(this.emitActivity, this.dependencies);
    // The configured database adopts the one durable Project Instance Identity instead of minting its own.
    const projectInstanceId = await new ProjectInstanceIdentityOwner(this.project, this.lease, {
      database: this.project.configuration.data.database.kind,
    }).resolve();
    // Each host child links release and undeclared closure packages from
    // the runtime and direct dependencies from the project.
    const runtimeOnlyPackages = async () =>
      runtimeOnlyPackagesOf((await this.ensureAuthorities()).projectDependencies);
    const environmentPath = this.environmentFile.path;
    const databaseKind = this.project.configuration.data.database.kind;
    const databaseKindChange = await inspectDatabaseKindChange(
      this.dependencies.browserProfile === undefined
        ? nativeDatabaseKindRetention(this.project.karstDirectory)
        : browserDatabaseKindRetention(this.project.root),
      databaseKind,
    );
    // Before the lifecycle, which puts the public half in every launch's payload. Authoring and
    // serving each build their own signer from the key; serving receives it at `listen` (G15).
    const userAssertionKey = authEnabledForConfiguration(this.project.configuration)
      ? await createProjectUserAssertionKey(projectInstanceId)
      : undefined;
    const userAssertionSigner =
      userAssertionKey === undefined
        ? undefined
        : await projectUserAssertionSigner(userAssertionKey);
    const userAssertion =
      userAssertionSigner === undefined ? {} : { userAssertion: userAssertionSigner.verification };
    const authEnabled = userAssertionSigner !== undefined;
    // In the browser the store is serving's: the lifecycle reaches it by requests, once connected.
    let servingStore: DatabaseStoreRequestV1 | undefined;
    const browserStore =
      this.dependencies.browserProfile === undefined
        ? undefined
        : {
            project: this.project,
            lease: this.lease,
            request: ((member, ...args) => {
              if (servingStore === undefined)
                throw new TypeError("serving's database store is not connected");
              return servingStore(member, ...args);
            }) satisfies DatabaseStoreRequestV1,
          };
    const pgliteLifecycle =
      databaseKind !== "pglite"
        ? undefined
        : createProjectPgliteLifecycle({
            project: this.project,
            lease: this.lease,
            ...(browserStore === undefined
              ? {}
              : { infrastructure: browserPGliteStoreV1(browserStore) }),
            publicationAt: publicationAtSelector,
            verifyServing: this.dependencies.verification?.serving,
            acceptedRowRules,
            acceptedRenames,
            portForGeneration: endpointPlan.portForGeneration,
            environmentPath,
            ...userAssertion,
            runtimeOnlyPackages,
            installationEpochIdentity: () => this.installedRuntime.installedGraphIdentity,
            serverHostChildEntryPath: this.dependencies.serverHostChildEntryPath,
            workerEntryPath: this.dependencies.pgliteWorkerEntryPath,
            onHostGateOpened: () => hostGateOpenedDuringServing?.(),
            onHandlerFailure: (failure) => this.serverFunctionFailures.record(failure),
            mintProjectInstanceId: () => projectInstanceId,
            ...(this.dependencies.localProcessReadinessTimeoutMs === undefined
              ? {}
              : { readinessTimeoutMs: this.dependencies.localProcessReadinessTimeoutMs }),
            ...hostProcessHooks,
          });
    const sqliteLifecycle =
      databaseKind !== "sqlite" || pgliteLifecycle !== undefined
        ? undefined
        : createProjectSqliteLifecycle({
            projectInstanceId,
            ...(browserStore === undefined
              ? {}
              : { infrastructure: browserSqliteStoreV1(browserStore) }),
            project: this.project,
            lease: this.lease,
            publicationAt: publicationAtSelector,
            verifyServing: this.dependencies.verification?.serving,
            acceptedRowRules,
            acceptedRenames,
            portForGeneration: endpointPlan.portForGeneration,
            environmentPath,
            ...userAssertion,
            runtimeOnlyPackages,
            installationEpochIdentity: () => this.installedRuntime.installedGraphIdentity,
            serverHostChildEntryPath: this.dependencies.serverHostChildEntryPath,
            onHostGateOpened: () => hostGateOpenedDuringServing?.(),
            onHandlerFailure: (failure) => this.serverFunctionFailures.record(failure),
            ...(this.dependencies.localProcessReadinessTimeoutMs === undefined
              ? {}
              : { readinessTimeoutMs: this.dependencies.localProcessReadinessTimeoutMs }),
            ...hostProcessHooks,
          });
    const lifecycle =
      pgliteLifecycle ??
      sqliteLifecycle ??
      createProjectManagedPostgresLifecycle({
        mintProjectInstanceId: () => projectInstanceId,
        project: this.project,
        environment: "local",
        lease: this.lease,
        publicationAt: publicationAtSelector,
        verifyServing: this.dependencies.verification?.serving,
        acceptedRowRules,
        acceptedRenames,
        portForGeneration: endpointPlan.portForGeneration,
        environmentPath,
        ...userAssertion,
        runtimeOnlyPackages,
        installationEpochIdentity: () => this.installedRuntime.installedGraphIdentity,
        serverHostChildEntryPath: this.dependencies.serverHostChildEntryPath,
        onHandlerFailure: (failure) => this.serverFunctionFailures.record(failure),
      });
    this.lifecycle = lifecycle;
    // Every internal request to the host child; the release variant's platform alias selects
    // node:http natively and thin HTTP in the browser.
    const httpEndpoints = nodeHttpEndpoints;
    let worker: ProjectPromotionWorker | undefined;
    /**
     * Serving publishes the control channel once accepted history is recovered, before authorities
     * and serving, and answers `export` from then on. Every other request waits for the full
     * handler, which is bound where the channel used to start; a failed open refuses the waiting
     * requests.
     */
    let controlPublished = false;
    let bindControl!: (handler: ControlProtocolHandler) => void;
    let refuseControl!: (error: unknown) => void;
    const controlHandler = new Promise<ControlProtocolHandler>((resolve, reject) => {
      bindControl = resolve;
      refuseControl = reject;
    });
    controlHandler.catch(() => undefined);
    /**
     * The browser gateway serves before this open binds its late ports (Helm, dependencies,
     * programs, ...). Settled where the control handler binds, and first thing when the open
     * fails: a request for a port still unbound waits until then, and so does the recovery of a
     * session that serves before it recovers.
     */
    let portsWired!: () => void;
    const gatewayPortsWired = new Promise<void>((resolve) => {
      portsWired = resolve;
    });
    let agent: RunningAgentServer | undefined;
    let session: ProjectSessionState | undefined;
    /**
     * The accepted project's collections, read only for the auth statement, from the current accepted
     * publication on each call; null when it cannot be read.
     */
    const acceptedEntities = async (): Promise<readonly EntityStatement[] | null> => {
      if (session?.kind !== "ready") return null;
      try {
        return await this.acceptedEntitiesAt(session.acceptedSnapshot());
      } catch {
        return null;
      }
    };
    const collectionListingOf = (entities: readonly EntityStatement[] | null) =>
      entities === null ? null : acceptedCollectionListing(entities);
    let historyService: Awaited<ReturnType<typeof createProjectHistoryService>> | undefined;
    let programs: ProgramService | undefined;
    let projectTemplates: ProjectTemplateFillerV1 | undefined;
    let templateExpressionLaunch:
      | {
          readonly authorities: object;
          readonly launch: Readonly<{
            launch: TemplateExpressionLaunchV1;
            checker: KarstTypeChecker;
          }>;
        }
      | undefined;
    let programReconciler: ProgramReconciler | undefined;
    /** The attached agent's program tools; present with `programs`. */
    let programIngress: ProgramIngress | undefined;
    /** The product agent's attachment discovery, placement and inspection. */
    let attachmentAuthoring: AttachmentAuthoringV1 | undefined;
    /** Helm workspace's reads and restore over the ingress. */
    let programWorkspace: ProgramWorkspacePort | undefined;
    /** Program conversations use the same source owner as development authoring. */
    let programConversations: HelmProgramConversations | undefined;
    /** Application generation runs; recovered before anything can start a run. */
    let programGeneration: ProgramGeneration | undefined;
    /** Serving's `startHelm` resolved: the runner's program child requests reach Helm. */
    let helmStarted = false;
    let programNames: ProgramIds | undefined;
    /** With auth enabled. Null from a program ID index not rebuilt proves nothing, so that throws. */
    const programOwner = (programId: string): string | null => {
      if (programNames?.ownersKnown() !== true) throw programOwnersUnknown();
      return programNames.ownerOf(programId as ProgramId);
    };
    /** Ephemeral program lifetime records; present with `programs`. */
    let programLifetimes: ProgramLifetimes | undefined;
    const programExists = async (programId: string): Promise<boolean> =>
      programLifetimes?.has(ownProgramId(programId)) === true ||
      (await programs?.open(ownProgramId(programId))) != null;
    let programSaver: ProgramSaver | undefined;
    let questions: ProgramQuestions | undefined;
    let programActivations: ProgramActivations | undefined;
    let programStyles: ProgramStyleServiceV1 | undefined;
    /** Unsubscribes reconciliation from accepted history and drains its work; before the session closes. */
    let stopProgramReconciliation: (() => Promise<void>) | undefined;
    let sourcePreviews: SourceTargetPreviewsV1 | undefined;
    const previewAttachments = new Map<string, Set<string>>();
    const stopSourceObservers: Array<() => void> = [];
    const stopSourcePreviews = async () => {
      for (const stop of stopSourceObservers.splice(0)) stop();
      await Promise.all(
        [...previewAttachments.values()]
          .flatMap((keys) => [...keys])
          .map((key) => sourcePreviews?.cancelAttachment(key) ?? Promise.resolve()),
      );
      previewAttachments.clear();
      await sourcePreviews?.idle();
    };
    const selectionSnapshot = () =>
      historyService?.selectionSnapshot() ?? { mode: "latest" as const, generation: 0 };
    this.currentViewSelection = selectionSnapshot;
    const currentSelection = async () =>
      session?.kind === "ready" ? session.acceptedHistory.readViewSelection() : selectionSnapshot();
    let lifecycleTouched = false;
    /** Helm's projection routes; bound once the source target host and the writer holds exist. */
    let projectionRoutes: ApplicationProjectionPortV1 | undefined;
    /** Whether a service conversation's turn or run holds the agent writer (Helm's edit lock); browser history status names it. */
    let agentEditing = false;
    /** Hear each change of `agentEditing` (a deferred library swap runs once it ends). */
    const agentEditingListeners = new Set<() => void>();
    /**
     * Browser history status `untouchedStarter`; bound with the history service. Before that, a
     * fresh opening's content is the opening's, so its recorded starter answers: its first
     * promotion runs inside `sessionOpening.open()`, before the history binds.
     */
    let untouchedStarter = untouchedStarterReader(this.project, {
      openingContentKept: () => this.openedFresh,
    });
    /** Browser history status `starterContent`; bound with the history service. */
    let starterContent = (): boolean => false;
    /** Serving's listener, with the stores Helm owns that authoring reads too. */
    let listening: ServingListeningV1 | undefined;
    // Each change posts in its own task (R3), before the attach, consume or release answers.
    // Set once the grants table exists; a report needs a grant's binding.
    let reportUndetached: ((attachmentId: string) => void) | undefined;
    const attachment = createAgentAttachmentRegistry(
      join(this.project.socketsDirectory, "agent.sock"),
      (attachments) => this.events.post(Object.freeze({ kind: "agent-attachments", attachments })),
      {
        graceMs: this.dependencies.undetachedAgentGraceMs ?? UNDETACHED_GRANT_GRACE_MS,
        report: (attachmentId) => reportUndetached?.(attachmentId),
      },
    );
    let closing = false;
    const exporter = this.dependencies.exporter;
    const exportRoot = this.project.root;
    const exportFrom = async (
      history: NativeAcceptedProjectHistory,
      request: Parameters<ProjectExporterV1>[0]["request"],
    ): Promise<ProjectExportOutcomeV1> => {
      if (exporter === undefined) throw new TypeError("export has no exporter");
      if (request.composition === "attachments") return composedExportRefusal();
      try {
        const lockfile = this.dependencies.exportLockfile;
        const outcome = await exporter.export({
          history: acceptedHistoryEjectReader(history),
          request,
          projectRoot: exportRoot,
          ...(lockfile === undefined ? {} : { lockfile }),
        });
        // A base-only checkpoint export names the attachments it leaves out; with none, unchanged.
        // The files leave as stream items, so the outcome is data that crosses the boundary.
        const entries = this.attachmentCoordinator?.entries() ?? [];
        const streamed = streamedExportOutcome(outcome);
        return streamed.outcome === "exported" && entries.length > 0
          ? Object.freeze({ ...streamed, excludedAttachments: excludedAttachmentsV1(entries) })
          : streamed;
      } catch (error) {
        // Refusals are returned coded; anything thrown is a history fault.
        throw projectHostFailed(
          exportRoot,
          "session-state-failed",
          `export failed: ${errorDetail(error)}`,
          error,
        );
      }
    };
    // The exporter in-process: Helm's local Export natively (karstbox exports through its page),
    // and the export Helm's Deploy runs in every host.
    const readyHistory = (): NativeAcceptedProjectHistory => {
      if (session?.kind !== "ready") {
        throw projectHostFailed(
          exportRoot,
          "session-state-failed",
          "export requires an accepted project",
        );
      }
      return session.acceptedHistory;
    };
    const inProcessExport: ProjectExportRouteV1 | undefined =
      exporter === undefined
        ? undefined
        : createLocalProjectExport({
            root: exportRoot,
            port: exporter,
            history: () => acceptedHistoryEjectReader(readyHistory()),
            exportFrom: async (request) => exportFrom(readyHistory(), request),
          });
    const browserRuntime = this.dependencies.browserProfile !== undefined;
    const localExport = browserRuntime ? undefined : inProcessExport;
    const projectDeploy: ProjectDeployRouteV1 | undefined =
      inProcessExport === undefined
        ? undefined
        : createProjectDeployRoute(
            projectDeployPort({
              exportRoute: inProcessExport,
              browserRuntime,
              nodeEgress: nodeHostNetworkFacts.nodeEgress,
              fetch: (url, init) => globalThis.fetch(url, init),
              revision: () =>
                deployRevisionV1(
                  exportRoot,
                  acceptedHistoryEjectReader(readyHistory()),
                  this.served.activeRecord,
                ),
              build: async ({ tree, facts }) =>
                (await import("./cloudflare/build/launch.js")).buildCloudflareWorkerOffThread(
                  tree,
                  {
                    projectRoot: inProcessExport.root,
                    facts,
                  },
                ),
            }),
          );
    /** `karst eject --native` from recovered accepted history, before the full handler is bound. */
    let earlyExport: ControlProtocolHandler["exportProject"];
    /** Helm's ports, bound before serving listens. */
    let configurationCommands: ProjectConfigurationCommandsV1 | undefined;
    let secretsCommands: ProjectSecretsCommandsV1 | undefined;
    let projectLifecycle: ProjectLifecycleRoutes | undefined;
    // The author routes and the control commands cross to authoring through this one port.
    const authorRequests = createAuthorRequests({
      history: () =>
        historyService === undefined
          ? undefined
          : {
              // Helm's history commands: its Undo and Redo restores record `undo` and `redo`.
              history: historyService.helmHistory,
              agentEditing: () => agentEditing,
              untouchedStarter: () => untouchedStarter(),
              starterContent: () => starterContent(),
            },
      dependencies: () => this.dependencyTransactions,
      configuration: () => configurationCommands,
      secrets: () => secretsCommands,
      servedEnvironmentNames: () => {
        const publication = this.served.activeRecord?.publication;
        return publication === undefined ? [] : projectPublicationEnvironmentNames(publication);
      },
      projectLifecycle: () => projectLifecycle,
      ...(localExport === undefined ? {} : { projectExport: localExport }),
      ...(projectDeploy === undefined ? {} : { projectDeploy }),
      projection: () => projectionRoutes,
      programGeneration: () => programGeneration,
      program: () => programActivations,
      programStyles: () => programStyles,
      programExists,
      ...(userAssertionSigner === undefined ? {} : { mintUserAssertion: userAssertionSigner.mint }),
      // The provider's save/release; both exist once programs run.
      programLifetimes: () =>
        programSaver === undefined || programLifetimes === undefined
          ? undefined
          : Object.freeze({
              save: programSaver.save.bind(programSaver),
              end: programLifetimes.end.bind(programLifetimes),
            }),
      programNames: () => programNames,
      programQuestions: () => questions,
      programNameHead: async (programId) =>
        (await programs?.open(ownProgramId(programId)))?.head.revisionId ?? null,
      programMountContext: (selector, address) =>
        session?.kind === "ready"
          ? resolveProgramMountContext(session.acceptedHistory, selector, address)
          : Promise.resolve(null),
      programWorkspace: () => programWorkspace,
      portsWired: gatewayPortsWired,
      control: { ready: controlHandler, exportProject: () => earlyExport },
    });
    // Bound once the authoring runtime exists; until then a report is quoted without a location
    // and a save's render evidence counts every saved path.
    let factsHost: ProjectAuthoringHostV2 | undefined;
    const controlMemberList = controlHandler.then(controlMembers);
    controlMemberList.catch(() => undefined);
    // Serving joins the event port here, before anything posts.
    const serving = connectServing(
      Object.freeze<AuthoringPortsV1>({
        events: this.events,
        portsWired: gatewayPortsWired,
        emitActivity: this.emitActivity,
        requests: authorRequests,
        controlMembers: controlMemberList,
        checkAttachments: (base) => this.attachmentCoordinator?.checkAt(base),
        locateStatement: async (record, modulePath, statement) =>
          factsHost?.acceptedStatementLines?.(record, modulePath, statement),
        acceptedCollections: async () => collectionListingOf(await acceptedEntities()),
        resources: () => authoringProcessResources(this.project.karstDirectory),
        // G2: the refused codec's next post crosses whole; a refused promotion holds delivery
        // until the next promotion. A refusal during its reopen's post rejects that reopen, so the
        // delivery records the hold; a later one (a Worker's reply) is recorded here, and status
        // keeps it even past a `serving` for that promotion.
        servedRefused: (refusal) => {
          if (refusal.cursor === null) {
            if (refusal.staged === true) this.served.refused(refusal);
            else this.issuedRecords.reset();
            return;
          }
          const record = this.served.refused(refusal);
          if (record === undefined) return;
          this.emitActivity(
            Object.freeze({
              kind: "delivery-held",
              revision: record.acceptedHead.seq,
              acceptedRecordId: record.acceptedRecordId,
              stage: "promotion-pending",
              diagnostic: refusal.diagnostic,
              refusedPromotion: refusal.cursor,
            }),
          );
        },
      }),
    );
    servingStore = serving.databaseStore;
    /** Publishes once; publication failures surface where the full handler is bound. */
    const publishControl = (history: NativeAcceptedProjectHistory | undefined): void => {
      if (controlPublished) return;
      controlPublished = true;
      if (exporter !== undefined && history !== undefined)
        earlyExport = (request) => exportFrom(history, request);
      serving.publishControl({ exportProject: earlyExport !== undefined });
    };
    this.historyRecovered = (history) => publishControl(history);

    /**
     * Closes what the open built, in one order for a failed open and for `close`. A step that
     * completed is skipped when a failed close is retried.
     */
    const closed = new Set<string>();
    const closeOpened = async (failedOpen: boolean): Promise<void> => {
      closing = true;
      questions?.close();
      historyService?.close();
      // Refuses new dependency changes now; the running one is awaited before the session closes.
      // Awaiting here would yield before the stops below, and a queued generation run could then
      // start Pi before Helm closes.
      const dependencyTransactionsClosed = this.closeDependencyTransactions();
      dependencyTransactionsClosed.catch(() => undefined);
      attachment.stop();
      this.served.closeAdmissions("reconciling");
      // Runs left running stay unsettled: the next start reports them interrupted.
      programGeneration?.close();
      await closeRuntimeInOrder(
        {
          previews: stopSourcePreviews,
          programs: () => programs?.close(),
          templates: () => projectTemplates?.close(),
          helm: serving.closeHelm,
          ...(failedOpen
            ? {
                refuseControl: () =>
                  refuseControl(
                    projectHostFailed(
                      this.project.root,
                      "session-state-failed",
                      "the project service did not start",
                    ),
                  ),
              }
            : {}),
          control: serving.closeControl,
          agent: () => agent?.close(),
          attachments: () => attachment.drainAndClear(),
          dependencyTransactions: dependencyTransactionsClosed,
          session: async () => {
            // A save answered at `serving`; its delivery tail still writes accepted history.
            await this.answered.drained();
            // Stop reconciliation reading accepted history before it closes.
            await stopProgramReconciliation?.();
            await session?.close();
          },
          worker: () => worker?.quiesce(),
          ...(lifecycleTouched
            ? {
                lifecycle: async () => {
                  const stopped = await lifecycle.stop();
                  if (!stopped.ok) throw lifecycleDiagnosticError(stopped);
                },
              }
            : {}),
          listener: serving.closeListener,
          authorities: () => this.disposeOwnedAuthorities(),
        },
        closed,
        failedOpen ? "project runtime rollback failed" : "project runtime cleanup failed",
      );
    };

    try {
      // The shell's Helm loads from the release partition. Without it the
      // service still serves, and the shell reports Helm unavailable.
      const panel = await this.ensureAuthorities()
        .then(
          (authorities) => authorities.shellPanelLibrary(),
          () => undefined,
        )
        .catch(() => undefined);
      const shell = await loadFrozenProjectShellAssets(
        this.dependencies.installedRuntimeAuthority,
        panel,
      );
      this.shellAssets = shell;
      this.startupShell = shell;
      // Helm's `karst.config.json` editor. Drift is
      // `karst inspect`'s, against the startup composition; nothing it writes applies before a restart.
      const startupMaterial = this.dependencies.agentCompositionMaterial;
      const configurationResolver =
        this.dependencies.configurationDriftMaterialResolver ??
        PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER;
      configurationCommands = createProjectConfigurationCommands({
        project: this.project,
        running: this.project.configuration,
        runtime: startupMaterial.admissionRuntime,
        registries: configurationResolver.registries,
        fileSystem: nodeProjectConfigurationFileSystem,
        inspectDrift: (fileSystem) =>
          inspectProjectConfigurationDrift({
            project: this.project,
            startup: startupMaterial,
            resolveMaterial: configurationResolver,
            fileSystem,
          }),
      });
      // Helm's Secrets section over the profile's environment file, the file each launch reads.
      // A save applies its file to the live host child on the common delivery queue, so the apply
      // never runs beside a delivery's activation or a recovered host's reactivation.
      const applySaved = savedEnvironmentApply<ProjectPromotionRecord>({
        served: () => (closing ? null : this.served.activeRecord),
        apply: async (environment, prior) =>
          (await lifecycle.applyEnvironment(environment, prior?.lifecycle.manifest)).applied,
        // Pages read the host child's `PUBLIC_` values and server-side value from the served
        // release's record: the same release promoted again, under a new cursor, carries the
        // child's. A renewed server side is a switch for open pages: their plain queries read once.
        pagesStale: (prior) => {
          const manifest = ownLocalProcessManifest(prior.lifecycle.manifest);
          const held = localProcessPublicEnvironment(this.project.root, manifest);
          if (held !== undefined && !sameEnvironmentValues(held, prior.publicEnvironment ?? {}))
            return true;
          const serverSide = localProcessServerSide(
            this.project.root,
            manifest,
            prior.publicationReceipt.publicationRef,
          );
          return serverSide !== undefined && serverSide !== prior.serverSide;
        },
        promote: async (prior) => {
          const promoted = await worker!.reactivate(prior, {
            beforeBroadcast: () => {
              if (closing || this.served.activeRecord !== prior) {
                throw projectPromotionAuthorityFailed(
                  "browser-reopen-failed",
                  "the served release changed before its environment was promoted",
                );
              }
            },
          });
          return promoted.kind === "active"
            ? { active: true }
            : { active: false, code: promoted.diagnostic.code };
        },
      });
      const applySavedEnvironment: ProjectSecretsApplyV1 = (environment) =>
        serializeProjectDelivery(lifecycle.deliveryKey ?? lifecycle, () => applySaved(environment));
      secretsCommands = createProjectSecretsCommands({
        file: this.environmentFile,
        fileSystem: nodeProjectSecretsFileSystem,
        apply: applySavedEnvironment,
      });
      const lifecycleSupervisor = serving.lifecycle;
      projectLifecycle =
        lifecycleSupervisor === undefined
          ? undefined
          : createProjectLifecycleRoutes({
              supervisor: lifecycleSupervisor,
              configurationPath: this.project.configurationPath,
              inspectDrift: () =>
                inspectProjectConfigurationDrift({
                  project: this.project,
                  startup: startupMaterial,
                  resolveMaterial: configurationResolver,
                }),
              runs: () => serving.runs,
              // Created below; until then no run can be claimed.
              runClaims: () => programGeneration,
            });
      // Activity reaches serving on the authoring event port, after the served release saw it.
      stopSourceObservers.push(
        this.activity.subscribe((event) =>
          this.events.post(Object.freeze({ kind: "activity", event })),
        ),
      );
      // A shell kept since startup (`keepShell` before the listener existed) is the one served.
      listening = await serving.listen(
        this.served.shellData(this.shellAssets ?? shell),
        userAssertionKey,
      );
      const served = this.served;
      worker = new ProjectPromotionWorker({
        lifecycle: createProjectPromotionLifecycleAuthority(lifecycle),
        // A promoted release takes its partition's shell before it is served.
        browser: Object.freeze({
          get activeRecord() {
            return served.activeRecord;
          },
          stage: (publication: Parameters<ServedReleaseV1["stage"]>[0]) =>
            served.stage(publication),
          reopen: (
            request: Parameters<ServedReleaseV1["reopen"]>[0],
            admission?: Parameters<ServedReleaseV1["reopen"]>[1],
          ) =>
            served.reopen(
              request,
              admission === undefined
                ? undefined
                : Object.freeze({
                    ...admission,
                    beforeBroadcast: () => {
                      admission.beforeBroadcast?.();
                      this.followServedShell(admission.record);
                    },
                  }),
            ),
        }),
        currentSelection,
        // The `PUBLIC_` values the record's host child holds: its launch's read of `.env`, then
        // each saved environment applied to it.
        publicEnvironment: (manifest) =>
          localProcessPublicEnvironment(this.project.root, ownLocalProcessManifest(manifest)),
        serverSide: (manifest, publicationRef) =>
          localProcessServerSide(
            this.project.root,
            ownLocalProcessManifest(manifest),
            publicationRef,
          ),
        // Helm's dock starts centred over an untouched empty starter (`untouchedStarter`).
        emptyPage: () => untouchedStarter() === EMPTY_PAGE_STARTER,
      });
      // Recovery finishes outside the lifecycle queue. Rebind the served release on the common
      // delivery queue, preserving the served selector even when a newer acceptance is held.
      lifecycle.onHostRecovered?.((active, previous) => {
        const prior = served.activeRecord;
        const view = selectionSnapshot();
        if (
          closing ||
          prior === null ||
          prior.lifecycle.manifestDigest !== previous.manifest.manifestDigest
        )
          return;
        void serializeProjectDelivery(lifecycle.deliveryKey ?? lifecycle, async () => {
          if (
            closing ||
            served.activeRecord !== prior ||
            selectionSnapshot().generation !== view.generation
          )
            return;
          const candidate = await projectPromotionCandidate({
            publication: prior.publication,
            lifecycle: active,
            ...(prior.selection === undefined ? {} : { selection: prior.selection }),
          });
          let broadcast = false;
          const reactivated = worker!.reactivate(candidate, {
            beforeBroadcast: () => {
              lifecycle.assertActivationCurrent?.(active.manifest);
              if (
                closing ||
                served.activeRecord !== prior ||
                selectionSnapshot().generation !== view.generation
              ) {
                throw projectPromotionAuthorityFailed(
                  "browser-reopen-failed",
                  "recovered browser selection was superseded",
                );
              }
            },
            onBroadcast: () => {
              broadcast = true;
              lifecycle.settleBroadcast?.(active, { broadcast: true });
            },
          });
          // A held reactivation (a refused promotion included) settles its launch unbroadcast.
          const result = await reactivated.finally(() => {
            if (!broadcast) lifecycle.settleBroadcast?.(active, { broadcast: false });
          });
          if (result.kind === "held") throw result.diagnostic;
        }).catch((error) => {
          if (closing || served.activeRecord !== prior) return;
          const diagnostic = inspectDiagnostic(error, "project-promotion");
          extraDiagnostics.push(diagnostic);
          served.closeAdmissions("reconciling");
          served.observeServingHeld([diagnostic]);
        });
      });
      this.promotionWorker = worker;
      lifecycleTouched = true;
      // An existing project database starts beside session opening, derivation and acceptance;
      // the first reconcile joins it. Rollback's lifecycle stop also joins it.
      pgliteLifecycle?.prepareDatabase();
      session = await this.sessionOpening.open();
      // A fresh opening recovered no history before it; publish now (a no-op after recovery).
      publishControl(session.kind === "ready" ? session.acceptedHistory : undefined);

      const openingDiagnostics: readonly ProjectInspectDiagnostic[] =
        session.kind === "ready"
          ? (session.opening?.diagnostics ?? []).map((error) =>
              inspectDiagnostic(error, "session-opening"),
            )
          : [];
      const extraDiagnostics: ProjectInspectDiagnostic[] =
        databaseKindChange === undefined ? [] : [databaseKindChange];
      let finalRuntime: FinalProjectAuthoringRuntime | undefined;
      let acceptedHead: ProjectAcceptedHead | undefined;
      let sourceTargetHost: SourceTargetToolHostV1 | undefined;
      let saveProjectAsset: ProjectRuntimeState["saveProjectAsset"];
      let siteRebase: ApplicationSiteRebasePortsV1 | undefined;
      let acceptedAssets: (() => Promise<AcceptedAssetsV1 | null>) | undefined;
      // A classifier handoff turn's conversation writes only to its working draft.
      const classifierDraftOnly = createClassifierDraftOnlyModes();
      /**
       * The binding each live attachment was granted under, and whether its grant has the classifier
       * helpers: its surface is compiled from the same two facts.
       */
      const attachmentGrants = new Map<
        string,
        { readonly binding: AttachmentBindingV1; readonly helpers: boolean }
      >();
      /**
       * Each chat's rows its `data_create` calls created, by collection, for this runtime's life: a
       * restart forgets them, so after one every change to them asks the person again.
       */
      const createdRowsByConversation = new Map<string, Map<string, Set<string>>>();
      const createdRowsOf = (conversationId: string) => {
        let rows = createdRowsByConversation.get(conversationId);
        if (rows === undefined) createdRowsByConversation.set(conversationId, (rows = new Map()));
        return rows;
      };
      /** The terminal grants (no conversation) that hold the agent writer and were never detached. */
      const undetachedTerminalGrants = (): readonly string[] =>
        attachment.undetachedIds.filter((attachmentId) => {
          const granted = attachmentGrants.get(attachmentId);
          return granted !== undefined && granted.binding.conversationId === undefined;
        });
      // The dev terminal names a grant held after its caller ended once; status lists it until a
      // detach or restart releases it.
      reportUndetached = (attachmentId) => {
        if (!undetachedTerminalGrants().includes(attachmentId)) return;
        const row = agentAttachmentNotDetachedRow(attachmentId);
        this.emitActivity({
          kind: "note",
          component: "agent",
          level: "warn",
          message: `${row.code}: ${row.message}`,
          detail: row,
        });
      };
      /**
       * The user a tool call's unnamed ephemeral create belongs to: with auth enabled, the owner the
       * grant of the call's conversation carries (its binding's `ownerUserId`; live or socket-retired,
       * until detach); else, and for a call no conversation grant names, the project (null).
       * HRD-441: the key is the client's claim, not the calling attachment.
       */
      const ephemeralOwnerOf = (context: ToolInvocationContextV1): string | null => {
        const key = context.attachment?.key;
        if (!authEnabled || key === undefined) return null;
        for (const { binding } of attachmentGrants.values())
          if (binding.conversationId === key) return binding.ownerUserId ?? null;
        return null;
      };
      let projectSourceOwner: SourceTargetOwnerV1 | undefined;
      let sourceOwnerFor: ((target: SourceTargetV1) => SourceTargetOwnerV1) | undefined;
      /** Restore and reprint refuse while any served project draft is dirty, an invalidated one included. */
      const dirtySourceDrafts = async () =>
        (await projectSourceOwner?.coordinator.hasDirtyDraft()) ?? false;
      const sourceOwners = new Map<string, SourceTargetOwnerV1>();
      const countedSourceCalls = new Set<string>();
      const previewStreams = new Map<string, string>();
      let countGenerationSourceCall: (
        programId: ProgramId,
        runId: string,
      ) => Promise<number> = async () => 0;
      let linkSourceCreatingConversation: (
        programId: ProgramId,
        key: string,
      ) => Promise<void> = async () => undefined;
      /** The live programs a conversation created; none until programs run. */
      let createdProgramsOf: (
        conversationId: string,
      ) => Promise<readonly string[]> = async () => [];
      /** Every recorded creating conversation and every program end: Helm re-reads its lists. */
      const createdProgramsChanged = (): void =>
        this.events.post(Object.freeze({ kind: "created-programs" }));
      let generationStoreForProgram: (
        programId: ProgramId,
      ) => ReturnType<FsProgramGenerationStore["open"]> = async () => undefined;
      const sourceProtocols = this.dependencies.agentCompositionMaterial.protocolDefinitions
        .map((definition) => definition.id)
        .filter((id): id is "patch" | "source-edit" => id === "patch" || id === "source-edit");

      if (session.kind === "ready") {
        const sessionReadiness = projectSessionReadinessV1(session);
        // A startup serving hold outside any delivery stage (promotion recovery, serving context, a
        // held start) reaches the served release with its rows, and again whenever they are
        // replaced, so a held start's page follows them; a delivery hold reaches it as activity.
        sessionReadiness.readiness.onHeld("serving-ready", (rows) =>
          this.served.observeServingHeld(rows, { replaceable: true }),
        );
        acceptedHead = await acceptedHeadOf(session);
        finalRuntime = sessionReadiness.runtimeForComposition();
        factsHost = finalRuntime.host;
        this.gateMutation = finalRuntime.shared;
        this.gateJoined = finalRuntime.joined;
        const readyForDrafts = session;
        const historicalActivation = createHistoricalProjectActivationPort({
          history: session.acceptedHistory,
          lifecycle,
          promotions: worker!,
          latestAccepted: () => readyForDrafts.acceptedHistory.accepted(),
          currentSelection: selectionSnapshot,
          runIfCurrent: (selection, operation) =>
            historyService!.runIfCurrent(selection, operation),
          qualify: async (_loaded, publication) => {
            // A held head (a refused kind switch) has not opened this kind's database; a view
            // would open it.
            const head = readyForDrafts.acceptedHistory.accepted();
            if (
              head != null &&
              head.admissionConfiguration.databaseEngine !==
                admissionConfigurationForConfiguration(
                  this.project.configuration,
                  this.admissionRuntime,
                ).databaseEngine
            ) {
              return {
                kind: "incompatible" as const,
                detail: "This project is held on a refused change of database kind.",
              };
            }
            const authorities = await this.ensureAuthorities();
            return retainedPublicationMatchesInstallation(
              publication.receipt.compilerInputs,
              installationOf(authorities),
            )
              ? { kind: "compatible" as const }
              : {
                  kind: "incompatible" as const,
                  detail:
                    "Retained application belongs to another installed runtime or dependency graph.",
                };
          },
        });
        historyService = await createProjectHistoryService({
          history: session.acceptedHistory,
          workspace: this.workspace!,
          emit: this.emitActivity,
          dirtySourceDrafts,
          activate: (request) => historicalActivation.activate(request),
          status: () => status(),
          subscribeStatus: (listener) => {
            const stopActivity = this.activity.subscribe((event) => {
              if (
                event.kind === "delivery-started" ||
                event.kind === "delivery-step" ||
                event.kind === "delivery-held" ||
                event.kind === "serving"
              )
                listener();
            });
            const stopAccepted = readyForDrafts.observeAcceptedProgress(listener);
            return () => {
              stopActivity();
              stopAccepted();
            };
          },
          useAuthoring: (operation) =>
            readyForDrafts.useAuthoring(async () => {
              return finalRuntime!.engine.runHistoryControl(operation);
            }),
        });
        // History changes (accepted progress included) reach serving on the authoring event port.
        stopSourceObservers.push(historyService.subscribe(() => this.events.post(HISTORY_CHANGED)));
        untouchedStarter = untouchedStarterReader(this.project, session.acceptedHistory);
        const openingHistory = session.acceptedHistory;
        starterContent = () => openingHistory.openingContentKept();
        const servingPosture = this.dependencies.agentCompositionMaterial.servingProjection.posture;
        const templatePorts: ProgramTemplatePortsV1 = {
          // Read on the first template fill; a start never parses the shipped tables. The agent's
          // posture withholds templates that need a capability it lacks.
          get library() {
            return servedLibraryTemplateRecords(
              libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
              servingPosture,
            );
          },
          catalogValues: () => this.servingCatalogValues(),
          serving: this.dependencies.agentCompositionMaterial.servingProjection,
          // Built on the first fill that defers a slot to the selected checker and rebuilt when the
          // installed authorities change, so verdicts never use stale types; the filler owns the checker.
          expressionLaunch: async () => {
            const authorities = await this.ensureAuthorities();
            if (templateExpressionLaunch?.authorities === authorities)
              return templateExpressionLaunch.launch;
            // Fills check with the project's checker.
            const checker = typeCheckerForConfiguration(
              this.project.configuration,
              this.admissionRuntime,
            );
            const launch = Object.freeze({
              launch: installedTypeCheckerAuthority(
                authorities.projectDependencies,
                false,
                installedCheckerProjectDialectV1(
                  emitProjectDialectDts(authorities.servingProjection),
                ),
                checker,
              ),
              checker,
            });
            templateExpressionLaunch = { authorities, launch };
            return launch;
          },
        };
        // One rebaser (and its link cache) serves program saves, the attachment coordinator and Helm's selection rebase.
        const attachmentRebaser = createAttachmentSiteRebaserV1(session.acceptedHistory);
        siteRebase = { history: session.acceptedHistory, rebase: attachmentRebaser };
        // Helm's Files reads assets from the accepted head's material, in either source mode.
        const assetSession = session;
        acceptedAssets = async () => {
          const snapshot = assetSession.acceptedSnapshot();
          if (snapshot === null) return null;
          const loaded = await assetSession.acceptedHistory.loadAcceptedRevision(snapshot.accepted);
          return loaded.kind === "loaded" ? loaded.material : null;
        };
        const programStore = new FsProgramStore(this.project, this.lease, {
          projectId: projectInstanceId,
          material: programMaterialCodecV1(),
          admitUserScope: authEnabledForConfiguration(this.project.configuration),
          ...(this.dependencies.programStoreFileSystem === undefined
            ? {}
            : { fileSystem: this.dependencies.programStoreFileSystem }),
        });
        // One ID registry over the generation records, recovered by the
        // generation runner below; until then every program create refuses. Heads are read
        // through the service, which holds each live ephemeral program in its own memory store.
        const generation = new FsProgramGenerationStore(this.project, this.lease, {
          programHead: async (programId) =>
            (await programs!.open(programId))?.head.revisionId ?? null,
          createCheck: (programId) => programIds.runRefusal(programId),
        });
        const lifetimes = createProgramLifetimes({
          ...(this.dependencies.programGraceMs === undefined
            ? {}
            : { programGraceMs: this.dependencies.programGraceMs }),
          durable: programStore,
          marked: (programId) => programIds.ephemeral(programId),
          // An end first settles an uncertain save of the program from the durable store.
          resolveSave: (programId) => programSaver?.settle(programId) ?? Promise.resolve(),
          // A failed teardown step is reported on status, never swallowed.
          teardownFailed: (failure) =>
            extraDiagnostics.push(
              inspectDiagnostic(
                projectRuntimeFailed(
                  "program-end",
                  `${failure.owner} teardown of ${failure.programId}: ${errorDetail(failure.error)}`.slice(
                    0,
                    512,
                  ),
                ),
                "program-end",
              ),
            ),
        });
        programLifetimes = lifetimes;
        questions = createProgramQuestions({
          programExists,
          ownerOf: (programId) => programIds.ownerOf(ownProgramId(programId)),
          lower: async (result) => {
            const inline = resolveResultType(result);
            if (inline.ok || !inline.reason.startsWith("project-module-not-found:")) return inline;
            // Import types bind to the current head's NF.
            const loaded = await readyForDrafts.acceptedHistory.loadAcceptedRevision(
              readyForDrafts.acceptedSnapshot().accepted,
            );
            return resolveResultType(
              result,
              loaded.kind === "loaded"
                ? { moduleAt: acceptedModuleNfV1(loaded.material.normalized) }
                : {},
            );
          },
          endEphemeral: async (programId) => {
            const ended = await lifetimes.end(ownProgramId(programId), "released");
            if (!ended.ok) throw new ProgramQuestionError(ended.diagnostic);
          },
          isEphemeral: (programId) => lifetimes.has(ownProgramId(programId)),
          // An unreadable record names no creator: the form stays rather than ending on a guess.
          creatingConversation: async (programId) =>
            (await generation.open(ownProgramId(programId)).catch(() => undefined))
              ?.creatingConversation?.attachmentKey,
          cleanupFailed: (error) => extraDiagnostics.push(inspectDiagnostic(error, "program-end")),
          // A run's open question stops its deadline clock.
          runQuestionsChanged: (runId) => programGeneration?.runQuestionsChanged(runId),
        });
        stopSourceObservers.push(
          lifetimes.subscribe((change) => questions?.programEnded(change.programId)),
        );
        stopSourceObservers.push(
          questions.subscribe((change) =>
            this.events.post(Object.freeze({ kind: "program-question", change })),
          ),
        );
        const programIds = gateProgramWritesV1(
          createProgramIds({ lifetimes, durable: programStore, generation }),
          this.counted,
        );
        programNames = programIds;
        stopSourceObservers.push(
          programIds.subscribeNames((change) =>
            this.events.post(Object.freeze({ kind: "program-name", change })),
          ),
        );
        // Serving's owner mirror: an empty change first says the index exists.
        const postOwners = (change: ProgramOwnersChangeV1) =>
          this.events.post(Object.freeze({ kind: "program-owners", change }));
        stopSourceObservers.push(programIds.subscribeOwners(postOwners));
        postOwners(Object.freeze({ known: programIds.ownersKnown(), owners: Object.freeze([]) }));
        programs = createProgramService({
          store: programStore,
          ids: programIds,
          history: session.acceptedHistory,
          dependencies: async (occurrence) => {
            const authorities = await this.authoritiesOf(occurrence);
            return retainedProgramDependencies(
              occurrence,
              Object.keys(await authorities.clientLibraryIds()),
              authorities.projectDependencies,
            );
          },
          hostAuthority: async (occurrence, projections) => {
            const [retained, ids] = await Promise.all([
              retainedProgramHostAuthority(occurrence, projections),
              (await this.authoritiesOf(occurrence)).clientLibraryIds(),
            ]);
            return { ...retained, clientEcosystem: new Map(Object.entries(ids)) };
          },
          clientLibraries: async (specifiers, occurrence, relink) =>
            programClientLibrariesForV1(await this.authoritiesOf(occurrence), specifiers, relink),
          templates: templatePorts,
          autoReprint: autoReprintForConfiguration(this.project.configuration),
          // Derive declared contracts at the save base and
          // requalify inherited ones forward.
          attachments: {
            support: (accepted) => finalRuntime?.host.acceptedAttachmentSupport?.(accepted),
            rebase: attachmentRebaser,
          },
        });
        const authoringHistory = session.acceptedHistory;
        const project = this.project;
        attachmentAuthoring = createAttachmentAuthoringV1({
          coordinator: () => this.attachmentCoordinator,
          accepted: () => authoringHistory.accepted(),
          support: (accepted) => finalRuntime?.host.acceptedAttachmentSupport?.(accepted),
          // Re-read for inspection only; the running setting changes only at restart.
          async configuredHooks() {
            try {
              return attachmentHooksForConfiguration(
                (await acceptKarstConfiguration(project, nodeProjectRootFileSystem)).configuration,
              );
            } catch {
              return null;
            }
          },
          programs: programs,
          pages: serving.attachmentPageStatus,
        });
        const authoring = attachmentAuthoring;
        let placeholders: ReadonlyMap<string, string> | undefined;
        const starterPlaceholders = () => (placeholders ??= recordedStarterPlaceholders(project));
        projectTemplates = createProjectTemplateFillerV1({
          autoReprint: autoReprintForConfiguration(this.project.configuration),
          entryModule: entryModuleForConfiguration(this.project.configuration),
          starterPlaceholders,
          installedPackageTypes: () => finalRuntime!.host.installedPackageTypes,
          templates: templatePorts,
          history: readyForDrafts.acceptedHistory,
          currentSnapshot: () => finalRuntime!.host.acceptedSnapshot(),
          // A held start's head has no accepted NF under the session context, so a catalog or
          // fill on it (the classifier's) refuses with the hold, as every other write does.
          acceptedNormProject: async (snapshot) => {
            const hold = this.standingStart?.hold();
            if (isProjectDiagnosticError(hold))
              return { kind: "refused", diagnostics: [holdRefusalRow(hold)] };
            return readProjectAcceptedNormV1(
              { host: finalRuntime!.host, derivationContext: finalRuntime!.derivationContext },
              snapshot,
            );
          },
          normalize: async (files, draft) =>
            (draft === undefined
              ? null
              : await readProjectDraftNormV1(
                  {
                    host: finalRuntime!.host,
                    derivationContext: finalRuntime!.derivationContext,
                    emit: this.emitActivity,
                  },
                  draft.snapshot,
                  draft.accepted,
                  files,
                )) ??
            normalizeProjectSourcesForDerive(
              files.filter((file) => isCanonicalProjectModulePath(file.path)),
              {
                catalogRecords: catalogRecordResolverOfHistoryV1(readyForDrafts.acceptedHistory),
                authorImportableMembership: acceptedSourceAuthorImportableMembership(),
                nodeBuiltinImports: "admitted",
              },
            ),
        });
        finalRuntime!.host.authoring.configureOperations!(
          createProjectOperationsServiceV1({
            templates: projectTemplates,
            history: readyForDrafts.acceptedHistory,
          }),
        );
        const sourceService = programs;
        // One FIFO per target for every owner of it.
        const targetQueue = createSourceTargetQueueV1();
        const karstDirectory = this.project.karstDirectory;
        const outcomesFolder = this.outcomesStorageFolder();
        /** A dirty draft whose basis history no longer reads is dropped on load; say so once. */
        const draftDropped =
          (target: SourceTargetV1) =>
          (dropped: { readonly attachment: string; readonly reason: string }): void =>
            this.emitActivity(
              Object.freeze({
                kind: "note",
                component: "source-target-drafts",
                level: "warn",
                message: `A dirty draft of ${target.kind === "project" ? "the project" : `program ${target.programId}`} was dropped: its basis revision could not be read (${dropped.reason}).`,
                detail: Object.freeze({ attachment: dropped.attachment }),
              }),
            );
        /** A state record whose content could not be read was moved aside; say so once. */
        const stateSetAside = (aside: WorkingStateSetAside) =>
          this.emitActivity(
            workingStateSetAsideNote(this.project.root, "source-target-drafts", aside),
          );
        /**
         * A live ephemeral program's drafts, bases and invocation results
         * stay in memory backings, never on disk. The cached owner reaches
         * them through these switches, so a save moves them to the durable backings in place:
         * the owner, and any operation queued behind the save holding it, then use the durable ones.
         */
        const memoryBackings = new Map<
          string,
          {
            readonly authoring: { current: SourceTargetAuthoringBackingV1 };
            readonly memory: { readonly authoring: SourceTargetAuthoringBackingV1 };
          }
        >();
        const ownerFor = (target: SourceTargetV1): SourceTargetOwnerV1 => {
          const key = target.kind === "project" ? "project" : target.programId;
          const existing = sourceOwners.get(key);
          if (existing !== undefined) return existing;
          let backing: SourceTargetAuthoringBackingV1 | undefined;
          if (target.kind === "program" && programIds.live(ownProgramId(target.programId))) {
            const memory = { authoring: createMemorySourceTargetAuthoringBackingV1() };
            const held = { authoring: { current: memory.authoring }, memory };
            memoryBackings.set(key, held);
            backing = {
              read: () => held.authoring.current.read(),
              replace: (value) => held.authoring.current.replace(value),
              hold: (value) => held.authoring.current.hold(value),
            };
          }
          const adapter =
            target.kind === "project"
              ? createProjectSourceTargetAdapterV1({
                  host: finalRuntime!.host,
                  history: readyForDrafts.acceptedHistory,
                  derivationContext: finalRuntime!.derivationContext,
                  templates: projectTemplates,
                  entryModule: entryModuleForConfiguration(this.project.configuration),
                  shapeTransition: this.shapeTransition,
                  heldRepair: heldHistoryRepair,
                  saveFocus: (candidate) => saveFocusOfV1(finalRuntime!.host, candidate),
                  deliver: (accepted, serving, prospective, follow) => {
                    // Its release carries the follow: before delivery promotes it.
                    if (follow !== undefined)
                      this.served.follow(accepted.acceptedRevisionId, follow);
                    return this.answered.deliver(
                      accepted.acceptedRecordId,
                      (entered) =>
                        this.sourceTargetAcceptedDelivery!(accepted, entered, prospective),
                      serving,
                    );
                  },
                })
              : createProgramSourceTargetAdapterV1({
                  programId: target.programId,
                  service: sourceService,
                  history: readyForDrafts.acceptedHistory,
                });
          const coordinator = createSourceTargetAuthoringCoordinatorV1({
            target,
            adapter,
            queue: targetQueue,
            ...(target.kind === "project" ? { starterPlaceholders } : {}),
            backing:
              backing ??
              createFsSourceTargetAuthoringBackingV1(
                karstDirectory,
                target,
                outcomesFolder,
                adapter,
                draftDropped(target),
                stateSetAside,
              ),
            // Log only: how often a fill splices a module and which guard makes it print whole.
            observeModules: (modules) =>
              this.emitActivity(
                Object.freeze({
                  kind: "note",
                  component: "catalog-modules",
                  level: "info",
                  message: summarizeSourceTargetModulesV1(modules),
                  detail: modules.flatMap((row) =>
                    row.change === "reprinted" ? [{ path: row.path, reason: row.reason }] : [],
                  ),
                }),
              ),
            // A project save held for misfit rows or rename questions waits for an answer: Helm and `karst start` say how.
            ...(target.kind !== "project"
              ? {}
              : {
                  observeHold: (event: SourceTargetHoldEventV1) =>
                    this.emitActivity(
                      Object.freeze(
                        event.kind === "held"
                          ? {
                              kind: "confirmation-required" as const,
                              source: "agent-working-draft" as const,
                              operationId: event.operationId,
                              reasons: Object.freeze([...event.reasons]),
                              ...(event.misfits === 0 ? {} : { misfits: event.misfits }),
                              ...(event.renameQuestions === undefined
                                ? {}
                                : { renameQuestions: event.renameQuestions }),
                            }
                          : {
                              kind: "confirmation-resolved" as const,
                              source: "agent-working-draft" as const,
                              operationId: event.operationId,
                              resolution: "confirmed" as const,
                            },
                      ),
                    ),
                }),
          });
          const owner = { adapter, coordinator };
          // An ended ephemeral program's owner refuses its KST_PROGRAM_ENDED and is never cached: nothing
          // releases it afterwards.
          if (target.kind === "program" && lifetimes.ended(ownProgramId(target.programId)) !== null)
            return owner;
          sourceOwners.set(key, owner);
          return owner;
        };
        /**
         * Inside the save's queue turn and write lock once the pointer committed: copy the
         * memory authoring state to the durable backing, switching the cached owner to it when the
         * copy reached it. A failed copy is reported on status and the save stands;
         * the owner keeps that memory backing, so its drafts and stored invocation results last
         * for this process (a crash there would lose them, as it would before the save).
         */
        const moveAuthoring = async (programId: ProgramId): Promise<void> => {
          const held = memoryBackings.get(programId);
          if (held === undefined) return;
          memoryBackings.delete(programId);
          const durable = createFsSourceTargetAuthoringBackingV1(
            karstDirectory,
            { kind: "program", programId },
            outcomesFolder,
            sourceOwners.get(programId)?.adapter,
            draftDropped({ kind: "program", programId }),
            stateSetAside,
          );
          try {
            const state = await held.memory.authoring.read();
            if (state !== null) await durable.replace(state);
            held.authoring.current = durable;
          } catch (error) {
            extraDiagnostics.push(inspectDiagnostic(error, "authoring-recovery"));
          }
        };
        const saver = createProgramSaver({
          queue: targetQueue,
          lifetimes,
          service: sourceService,
          moveAuthoring,
          // The saved program's attachment entry joins the durable facts.
          saved: async (programId) => {
            try {
              await this.attachmentCoordinator?.programSaved(programId);
            } catch (error) {
              extraDiagnostics.push(inspectDiagnostic(error, "authoring-recovery"));
            }
          },
        });
        programSaver = saver;
        // An unnamed ephemeral create mints its ID and writes its marker for its invocation; the
        // tool host checks and rebases the request first.
        const targetHost = withClassifierDraftOnly(
          createSourceTargetToolHostV1({
            owner: ownerFor,
            attachmentAnchors: (elements) => authoring.attachmentAnchors(elements),
            createEphemeral: (request) => programIds.createMarked(request),
            ephemeralOwner: ephemeralOwnerOf,
            discardEmptyEphemeral: (programId) =>
              programIds.exclusive(programId, async () => {
                // The coordinator holds the target turn and proved every draft clean with no pending
                // save. The ID lock also excludes direct service writers that do not use that queue.
                if (
                  sourceService.persistence(programId) !== "ephemeral" ||
                  sourceService.saveUncertain(programId) ||
                  (await sourceService.open(programId)) !== null
                )
                  return false;
                return lifetimes.discardUnsettled(programId);
              }),
          }),
          classifierDraftOnly,
        );
        sourceOwnerFor = ownerFor;
        projectSourceOwner = ownerFor({ kind: "project" });
        // A failed preview changes no saved state: it is logged, and status reports the save's own admission.
        const previewDiagnostic = (error: unknown) =>
          this.emitActivity(
            Object.freeze({
              kind: "note",
              component: "source-preview",
              level: "warn",
              message: error instanceof Error ? error.message : String(error),
            }),
          );
        const projectPreview = createProjectSourcePreviewDeliveryV1({
          adapter: projectSourceOwner.adapter as ProjectSourceTargetAdapterV1,
          host: finalRuntime!.host,
          served: this.served,
          // Every lifecycle (local process, PGlite, managed Postgres; the browser runtime's guest
          // runs the same) reaches its live host child's provisional update.
          server: {
            port: {
              basis: (saved) => this.lifecycle?.previewBasis(saved),
              apply: (epoch, callId, basis, material, shape) => {
                const lifecycle = this.lifecycle;
                if (lifecycle === undefined)
                  return Promise.reject(new TypeError("project lifecycle is not composed"));
                return lifecycle.applyPreview(
                  material,
                  Object.freeze({ epoch, callId, basis }),
                  shape,
                );
              },
              abort: (epoch) => this.lifecycle?.abortPreview(epoch) ?? Promise.resolve(),
              onEnded: (listener) => this.lifecycle?.onPreviewEnded(listener),
            },
            endPreview: (epoch) => sourcePreviews?.endPreview(epoch) ?? Promise.resolve(),
            diagnostic: previewDiagnostic,
          },
        });
        this.served.onAwaitingPreviewReverted((epoch) => projectPreview.awaitingReverted(epoch));
        const projectOwner = projectSourceOwner;
        saveProjectAsset = async (request) => {
          sessionReadiness.firstEditSubmitted();
          try {
            return await sessionReadiness.afterAuthoring(async () => {
              await historyService!.authoringGuard();
              return projectOwner.coordinator.mutate({
                invocationId: request.invocationId,
                attachmentKey: request.attachmentKey,
                operation: "asset-save",
                asset: { path: request.path, bytes: request.bytes },
                ...(classifierDraftOnly.active(request.attachmentKey) ? { draftOnly: true } : {}),
              });
            });
          } finally {
            sessionReadiness.firstEditCompleted();
          }
        };
        sourceTargetHost = {
          ...targetHost,
          // What a project write meets below before it reaches the coordinator; `preview` meets neither.
          async admitDryRun(target) {
            if (target.kind === "project")
              await sessionReadiness.afterAuthoring(() => historyService!.authoringGuard());
          },
          async mutate(requested, request) {
            // An unnamed target is an ephemeral create (the surface admits it only with that basis);
            // the tool host mints it, and its result names the minted program. No generation run
            // can own a program this call mints.
            const named =
              requested.kind === "program" && requested.programId === undefined
                ? undefined
                : ownSourceTargetV1(requested);
            // A held history-sourced start admits only its repair: a program write, a create
            // included, refuses with the hold.
            const held = heldHistoryRepair();
            if (held !== undefined && named?.kind !== "project") throw held.hold;
            if (named?.kind === "project") sessionReadiness.firstEditSubmitted();
            try {
              const runRecord =
                named?.kind === "program"
                  ? await generationStoreForProgram(ownProgramId(named.programId))
                  : undefined;
              const ownRun =
                runRecord?.run?.status === "running" &&
                runRecord.conversation?.sessionId === request.context.attachment?.key;
              if (ownRun && named?.kind === "program") {
                const key = `${runRecord.run!.runId}:${request.context.invocationId}`;
                if (!countedSourceCalls.has(key)) {
                  await countGenerationSourceCall(
                    ownProgramId(named.programId),
                    runRecord.run!.runId,
                  );
                  countedSourceCalls.add(key);
                }
              }
              // While a history-sourced start is held, only the draft's edits, accept and discard
              // run (its repair); every other write refuses with the hold.
              const repairs =
                request.operation === undefined ||
                request.operation === "accept-draft" ||
                request.operation === "discard-draft";
              const result =
                named?.kind === "project"
                  ? await sessionReadiness.afterAuthoring(
                      async () => {
                        await historyService!.authoringGuard();
                        return targetHost.mutate(named, request);
                      },
                      repairs ? () => heldHistoryRepair() !== undefined : undefined,
                    )
                  : await targetHost.mutate(named ?? requested, request);
              const target = result.target;
              if (
                result.status === "saved" &&
                target.kind === "program" &&
                runRecord?.creatingConversation == null &&
                result.savedBasis?.kind === "program" &&
                request.context.attachment?.client === "pi" &&
                request.context.attachment.key !== undefined
              ) {
                // Attribute only the actual initial revision, including an exact retry after later saves.
                const savedHead = result.savedBasis.head;
                const created = (
                  await sourceService.history(target.programId).catch(() => undefined)
                )?.find((revision) => revision.revisionId === savedHead);
                if (created?.baseRevisionId === null) {
                  await linkSourceCreatingConversation(
                    ownProgramId(target.programId),
                    request.context.attachment.key,
                  ).catch(() => undefined);
                }
              }
              // A project commit ends the project's previews as history accepts it (the observer
              // below). A `saved` result can replay an earlier save, whose release already came.
              if (result.status === "saved" && target.kind === "program")
                await sourcePreviews?.saved(target);
              if (ownRun && target.kind === "program")
                await programGeneration?.sourceSettled(target.programId, result);
              return result;
            } finally {
              if (named?.kind === "project") sessionReadiness.firstEditCompleted();
            }
          },
          // `recover` is the tool host's: it reads a recorded outcome and commits nothing, so it
          // ends no preview.
        };
        sourcePreviews = createSourceTargetPreviewsV1({
          owner: ownerFor,
          catalogRecords: async (target, texts) =>
            target.kind === "project"
              ? catalogRecordResolverOfHistoryV1(readyForDrafts.acceptedHistory)
              : programCatalogRecordResolverV1(
                  sourceService.catalogRecordReads(ownProgramId(target.programId)),
                  texts,
                ),
          // An `application_write` prefix refuses as its write would in a classifier handoff turn.
          draftOnly: (attachmentKey) => classifierDraftOnly.active(attachmentKey),
          enabled: previewsForConfiguration(this.project.configuration),
          partialComponentPreviews: partialComponentPreviewsForConfiguration(
            this.project.configuration,
          ),
          // A held start's repair paints nothing: its candidate's preview needs recovered facts.
          holds: (preview) =>
            preview.target.kind === "project" &&
            (heldHistoryRepair() !== undefined || projectPreview.holds(preview)),
          deliver: async (preview) => {
            if (preview.target.kind === "project") return projectPreview.deliver(preview);
            if (preview.target.kind !== "program" || preview.basis.kind !== "program")
              return "held";
            const port = programActivations?.streams;
            if (port === undefined) return "held";
            let streamId = previewStreams.get(preview.epoch);
            if (streamId === undefined) {
              const begun = await port.begin({
                programId: preview.target.programId,
                expectedHead: preview.basis.head,
              });
              if (!begun.ok) return "held";
              streamId = begun.streamId;
              previewStreams.set(preview.epoch, streamId);
            }
            const plan = preview.preparedPlan as unknown as {
              prepared: ProgramPreparedSubmissionV1;
            };
            await port.candidate({
              streamId,
              material: plan.prepared.material,
              ...(preview.projection === undefined
                ? {}
                : { partialProjectionId: preview.projection.id }),
            });
            return "delivered";
          },
          revert: async (target, epoch, untilRelease) => {
            if (target.kind === "project") {
              await projectPreview.revert(epoch, untilRelease);
              return;
            }
            const streamId = previewStreams.get(epoch);
            if (streamId === undefined) return;
            previewStreams.delete(epoch);
            await programActivations?.streams.end({ streamId, outcome: "abandoned" });
            if (target.kind === "program" && (await programs?.open(target.programId)) == null)
              questions?.authoringFailed(target.programId);
          },
          diagnostic: previewDiagnostic,
          // A held prefix asks on its call's tool row in the conversation that owns the call. Only a
          // project call ever asks, and only a project save takes the answers: a program target's
          // adapter has no `confirmationForPlan` or `previewShape`, so its prefixes never hold.
          // Helm is serving's: the ask is a request, the close is posted after it.
          ask: serving.askPreview,
          resolved: serving.resolvePreview,
          typeErrors: serving.previewTypeErrors,
        });
        // A program's save moved no head, so its previews stay current.
        stopSourceObservers.push(
          sourceService.observeChanges((programId, kind) => {
            if (kind !== "persistence") void sourcePreviews?.saved({ kind: "program", programId });
          }),
        );
        stopSourceObservers.push(
          readyForDrafts.observeAcceptedProgress((event) => {
            if (event.kind !== "delivered") void sourcePreviews?.saved({ kind: "project" });
          }),
        );
        // Accepted history is recovered, so subscribe first, then
        // reconcile the durable occurrence before serving enables activation.
        // Eligibility is pending until recovery completes. A recovery fault
        // never holds source serving; it is read live from the reconciler's
        // per-program status (KST_PROGRAM_RECONCILIATION_FAILED), not recorded here.
        const reconciler = createProgramReconciler({
          service: programs,
          history: session.acceptedHistory,
        });
        programReconciler = reconciler;
        const service = programs;
        generationStoreForProgram = (programId) => generation.open(programId);
        countGenerationSourceCall = (programId, runId) =>
          generation.recordSubmission(programId, runId);
        linkSourceCreatingConversation = async (programId, key) => {
          await generation.recordCreatingConversation(programId, { attachmentKey: key });
          createdProgramsChanged();
        };
        createdProgramsOf = async (conversationId) => {
          // Listed programs are live: durable ones and ephemeral ones that have not ended.
          const { result, records } = await readProgramList({ service, generation });
          return result.programs
            .filter(
              (row) =>
                row.head !== null &&
                records.get(row.programId)?.creatingConversation?.attachmentKey === conversationId,
            )
            .map((row) => row.programId);
        };
        stopSourceObservers.push(lifetimes.subscribe(() => createdProgramsChanged()));
        programIngress = createProgramIngress({
          service,
          restore: createProgramRestore(service),
          save: (request) => saver.save(request),
          // The ingress's own create records its creating conversation; listeners hear it.
          generation: {
            open: (programId) => generation.open(programId),
            list: () => generation.list(),
            recordCreatingConversation: async (programId, creating) => {
              const recorded = await generation.recordCreatingConversation(programId, creating);
              createdProgramsChanged();
              return recorded;
            },
          },
          status: (programId) => reconciler.status(programId),
          // Created below; until then no client activation runs.
          running: (programId) =>
            (programActivations?.running(programId) ?? []) as readonly ProgramRevisionId[],
          attachments: authoring,
          ...(authEnabled ? { ownerOf: programOwner } : {}),
          mounts: async (owner) => {
            const selected = readyForDrafts.acceptedHistory.accepted();
            if (selected === null) return [];
            const mounts = await listProgramMountTargets(readyForDrafts.acceptedHistory, selected);
            return mounts.map((mount) => ({
              ...mount,
              programId: programIds.resolveMount(owner, mount.name),
            }));
          },
        });
        programWorkspace = createProgramWorkspace({
          ingress: programIngress,
          ports: { service, generation },
          lifetimes,
        });
        // The runner owns run settlement; its recovery interrupts runs an earlier
        // service left running, before anything here can reserve or start one. Its first `list`
        // is recovery's read of every record, kept to seed Helm's program links below.
        let recoveryList: Promise<readonly ProgramGenerationListEntry[]> | undefined;
        const runner = createProgramGeneration({
          service,
          generation: Object.freeze({
            open: generation.open.bind(generation),
            list() {
              const listed = generation.list();
              recoveryList ??= listed;
              return listed;
            },
            reserve: generation.reserve.bind(generation),
            startRun: generation.startRun.bind(generation),
            settle: generation.settle.bind(generation),
            recordSave: generation.recordSave.bind(generation),
            interruptRunning: generation.interruptRunning.bind(generation),
            exclusive: generation.exclusive.bind(generation),
          }),
          sessions: () => (helmStarted ? serving.programChild : undefined),
          // Each client that requested or joined a running run keeps an application-created program.
          reference: (programId) => lifetimes.reference(programId),
          status: (programId) => reconciler.status(programId),
          ids: programIds,
          runQuestions: (runId) => questions?.runCount(runId) ?? 0,
          // A run streams through the activation owner created below.
        });
        await runner.recover();
        programGeneration = runner;
        stopSourceObservers.push(
          runner.subscribe((change) =>
            this.events.post(Object.freeze({ kind: "program-generation", change })),
          ),
        );
        stopSourceObservers.push(
          runner.subscribe((change) => {
            if (change.run.status === "running" || change.run.settledRevisionId != null) return;
            void programs?.open(change.programId).then((program) => {
              if (program === null) questions?.authoringFailed(change.programId);
            });
          }),
        );
        // Helm's copy of the linked set (`helm-mirror.ts`): the whole set, posted now and after
        // each link in the task its write settled, so it precedes the link's reply (R1, R3). Only
        // `linkConversation` writes a record's conversation, and records are never removed. An
        // unreadable record lists no conversation; its program reports KST_PROGRAM_GENERATION_RECORD_UNREADABLE. When recovery
        // could not list the records (KST_PROGRAM_GENERATION_REFUSED) the set is unknown and nothing is posted: Helm
        // lists no program rows and prunes no program session on a partial set.
        const recovered = await recoveryList?.catch(() => undefined);
        const links = recovered === undefined ? undefined : new Map<string, HelmProgramLinkV1>();
        const linkOf = (programId: string, conversation: ProgramConversationLink) =>
          links?.set(programId, Object.freeze({ programId, ...conversation }));
        const postLinks = () => {
          if (links !== undefined)
            this.events.post(
              Object.freeze({ kind: "program-links", links: Object.freeze([...links.values()]) }),
            );
        };
        for (const entry of recovered ?? [])
          if (entry.kind === "record" && entry.record.conversation !== null)
            linkOf(entry.record.programId, entry.record.conversation);
        postLinks();
        programConversations = Object.freeze({
          async conversation(programId: string) {
            const record = await generation.open(ownProgramId(programId));
            if (record === undefined) throw new HelmProgramRecordMissingError(programId);
            return record.conversation;
          },
          // A program without a generation record (none of its creates or runs wrote one) gets one
          // holding the link; callers link only programs that exist.
          async link(
            programId: string,
            conversation: { readonly sessionId: string; readonly path?: string },
          ) {
            const record = await generation.linkConversation(
              ownProgramId(programId),
              conversation,
              undefined,
              { createRecord: true },
            );
            linkOf(record.programId, record.conversation!);
            postLinks();
          },
          async exists(programId: string) {
            let owned: ProgramId;
            try {
              owned = ownProgramId(programId);
            } catch {
              return false;
            }
            if (lifetimes.has(owned) || (await service.open(owned)) !== null) return true;
            // A program reserved for its first run has a record before any head.
            return (await generation.open(owned)) !== undefined;
          },
        });
        const unsubscribeReconciler = session.observeAcceptedProgress(reconciler.observe);
        // One succession sequence per runtime start, with a
        // fresh host incarnation. Its opening selection is built for the current accepted base.
        const acceptedHistory = session.acceptedHistory;
        const attachments = createAttachmentCoordinatorV1({
          projectInstanceId,
          facts: new FsAttachmentSelectionFactsStore(this.project, this.lease, {
            projectId: projectInstanceId,
          }),
          programs: programs,
          ...(authEnabled ? { programOwner } : {}),
          async verdict({ programId, revision, accepted }) {
            const verdict = await reconciler.occurrenceVerdict(
              programId,
              {
                acceptedRevisionId: accepted.acceptedRevisionId,
                acceptedRecordId: accepted.acceptedRecordId,
              },
              revision,
            );
            return verdict === "missing" || verdict === null ? null : verdict;
          },
          // The verdict above activated the program; this waits for that requalification to settle.
          successorSettled: ({ programId }) =>
            reconciler.eligibility(programId, { waitMs: 60_000, activate: true }),
          support: (accepted) => finalRuntime?.host.acceptedAttachmentSupport?.(accepted),
          rebase: attachmentRebaser,
          async loadAccepted(selector) {
            const loaded = await acceptedHistory.loadAcceptedRevision(selector);
            return loaded.kind === "loaded" ? loaded.value : null;
          },
          currentAccepted: () => acceptedHistory.accepted(),
          // Serving holds what is posted; requalification runs when a page asks (FIRST RENDER),
          // after its release went out bare.
          post: (state) => this.events.post(Object.freeze({ kind: "attachments", state })),
        });
        this.attachmentCoordinator = attachments;
        // An ended program's unsaved entry detaches as an expired one does,
        // and every viewer receives that successor.
        lifetimes.teardown("attachments", (change) => attachments.programEnded(change.programId));
        const openingAccepted = acceptedHistory.accepted();
        // Facts only: a page's snapshot requalifies.
        if (openingAccepted !== null) void attachments.open(openingAccepted);
        stopProgramReconciliation = async () => {
          unsubscribeReconciler();
          reconciler.close();
          attachments.close();
          this.attachmentCoordinator = undefined;
          await attachments.idle();
          await reconciler.idle();
        };
        void reconciler.recover();
        // Activations resolve the page's release against the gateway's admitted
        // promotion, reach its host with that manifest's bearer token, and live only while a
        // browser client references them. Nothing is journaled.
        const programReleases = createPromotionProgramActivationReleases({
          activeRecord: () => this.served.activeRecord,
          retainedRecord: (release) => this.served.retainedRecord(release),
        });
        programStyles = createProgramStyleServiceV1({
          authorities: () => this.ensureAuthorities(),
          resolveRetained: (release) => programReleases.resolveRetained(release),
        });
        programActivations = createProgramActivations({
          reconciler,
          // The head record a verdict-admitted update issues from.
          programs: programs,
          history: session.acceptedHistory,
          // Streamed candidates assemble against durable source; nothing is saved.

          releases: programReleases,
          host: createProgramServerHostClient({ fetch: httpEndpoints.fetch }),
          ...(authEnabled ? { ownerOf: programOwner } : {}),
          // An ended program never starts a server activation again.
          ended: (programId) =>
            lifetimes.ended(ownProgramId(programId)) as ProgramDiagnostic | null,
          // Each client activation keeps an application-created program, Helm's view included.
          reference: (programId) => lifetimes.reference(ownProgramId(programId)),
        });
        const activations = programActivations;
        stopSourceObservers.push(
          activations.subscribe((event) =>
            this.events.post(Object.freeze({ kind: "program", event })),
          ),
        );
        // Program end tears down what each owner holds for the program. Every
        // step starts at once; the activation step resolves when its server activations drained.
        lifetimes.teardown("generation", (change) =>
          runner.programEnded(change.programId, change.diagnostic),
        );
        lifetimes.teardown("authoring", async (change) => {
          const target = { kind: "program" as const, programId: change.programId };
          sourceOwners.delete(change.programId);
          memoryBackings.delete(change.programId);
          // Ends its preview calls; each revert ends its activation preview stream.
          await sourcePreviews?.saved(target);
        });
        lifetimes.teardown("activations", (change) =>
          activations.programEnded(change.programId, change.diagnostic as ProgramDiagnostic),
        );
        lifetimes.teardown("reconciler", (change) => {
          reconciler.programEnded(change.programId);
        });
        // Drops the in-memory program last and emits the change event that stops its mounts.
        lifetimes.teardown("service", (change) => {
          service.programEnded(change.programId);
        });
        try {
          await sessionReadiness.establishServing(
            async () => {
              try {
                let recovery: Awaited<ReturnType<ProjectPromotionWorker["recover"]>>;
                if (
                  (await readyForDrafts.acceptedHistory.readViewSelection()).mode === "historical"
                ) {
                  const recovered = await historyService!.recoverSelection();
                  if (recovered?.kind === "returned-to-latest") {
                    extraDiagnostics.push(
                      ...recovered.diagnostics.map(projectInspectDiagnosticFrom),
                    );
                    this.emitActivity({
                      kind: "note",
                      component: "history",
                      level: "warn",
                      message: recovered.diagnostics[0]!.message,
                    });
                  }
                  return;
                }
                const restart = await restartPublication(readyForDrafts, lifecycle, this.served);
                if (restart === null) return;
                recovery = await worker!.recover(restart, {
                  beforeBroadcast: (record) =>
                    lifecycle.assertActivationCurrent?.(record.lifecycle.manifest),
                  onBroadcast: (record) =>
                    lifecycle.settleBroadcast?.(
                      {
                        publication: {
                          publicationRef: record.publicationReceipt.publicationRef,
                          acceptedVersionId: record.publicationReceipt.versionId,
                          acceptedHead: record.acceptedHead,
                          acceptedRevisionId: record.acceptedRevisionId,
                          acceptedRecordId: record.acceptedRecordId,
                        },
                        manifest: record.lifecycle.manifest,
                        readiness: record.lifecycle.readiness,
                      },
                      { broadcast: true },
                    ),
                });
                for (const result of recovery) {
                  if (result.kind === "held") {
                    throw result.diagnostic;
                  }
                  this.emitActivity(
                    Object.freeze({
                      kind: "serving" as const,
                      revision: result.record.acceptedHead.seq,
                      acceptedRevisionId: result.record.acceptedRevisionId,
                      acceptedRecordId: result.record.acceptedRecordId,
                      acceptedHead: result.record.acceptedHead,
                      publicationRef: result.record.publicationReceipt.publicationRef,
                      versionId: result.record.publicationReceipt.versionId,
                      promotionCursor: result.record.promotionCursor,
                    }),
                  );
                }
              } finally {
                // Native retries retain their existing release point after promotion recovery.
                if (readyForDrafts.acceptedHistory.nativeFilesystem !== false)
                  this.releaseStartupDeliveries();
              }
            },
            {
              onServingStart: (hostGateOpened) => {
                hostGateOpenedDuringServing = hostGateOpened;
              },
              portsWired: gatewayPortsWired,
            },
          );
        } finally {
          hostGateOpenedDuringServing = undefined;
          this.releaseStartupDeliveries();
        }
        // A held authoring readiness reports into status as its readiness rows
        // (`projectReadinessStatusDiagnosticsV1`); nothing lists the held value again.
      } else {
        this.releaseStartupDeliveries();
        extraDiagnostics.push(
          Object.freeze({
            code: "KST_PROJECT_BOOTSTRAP_REFUSED",
            fault: "user",
            message: `project needs bootstrap: create ${entryModuleForConfiguration(this.project.configuration)} before opening authoring`,
          }),
        );
      }

      const readySession = session.kind === "ready" ? session : undefined;
      const readySessionReadiness =
        readySession === undefined ? undefined : projectSessionReadinessV1(readySession);
      const databaseCleanup = createRuntimeDatabaseCleanup({
        emit: this.emitActivity,
        removedData: removedDataForConfiguration(this.project.configuration),
        project: this.project,
        servedPublication: () => this.served.activeRecord?.publication,
        publicationAt: publicationAtSelector,
        host: finalRuntime?.host,
        lifecycle,
        // A history-sourced project has no saved files to change under a cleanup, so
        // its basis is fixed; accepted changes are already in the cleanup's basis. Only the
        // saved content binds a hold: the ref's generation advances on every settled turn.
        savedWorkspace: () => {
          if (this.workspace?.kind === "history") return HISTORY_SOURCED_CLEANUP_WORKSPACE;
          const saved = this.workspace?.status().workspace;
          return saved === null || saved === undefined ? saved : { contentId: saved.contentId };
        },
      });
      await databaseCleanup.recover();
      this.dropRemovedStorage = () => {
        databaseCleanup.dropRemoved().catch((error: unknown) => {
          this.emitActivity(
            Object.freeze({
              kind: "note",
              component: "database-cleanup",
              level: "error",
              message: `dropping removed data failed: ${error instanceof Error ? error.message : String(error)}`,
            }),
          );
        });
      };
      // A restart between a removal and its drop completes the drop.
      this.dropRemovedStorage();
      const databaseCleanupInspection = createRuntimeDatabaseCleanupInspection(databaseCleanup);
      // A history-sourced project runs them in the browser runtime, where its installer is the Karst installer.
      if (
        this.dependencies.dependencyChanges !== undefined &&
        readySession !== undefined &&
        finalRuntime !== undefined &&
        (this.workspace?.kind === "folder" ||
          this.dependencies.dependencyChanges.installer !== undefined)
      ) {
        this.startDependencyTransactions(readySession.acceptedHistory, finalRuntime);
      }
      // A native folder project adopts rebuilt release libraries.
      if (
        readySession !== undefined &&
        finalRuntime !== undefined &&
        this.workspace?.kind === "folder" &&
        this.dependencies.browserProfile === undefined
      ) {
        const views = historyService;
        this.startLibrarySwaps(
          readySession.acceptedHistory,
          finalRuntime,
          () => agentEditing,
          (listener) => {
            const stopView = views?.subscribe(listener);
            agentEditingListeners.add(listener);
            return () => {
              stopView?.();
              agentEditingListeners.delete(listener);
            };
          },
        );
      }
      /** `read_programs` and the program tools, as the chat's row owner, or the author tier. */
      const chatPrograms = (ownerUserId: string | undefined) => {
        const ingress = programIngress;
        if (ingress === undefined) return {};
        if (!authEnabled) return { programs: ingress };
        const caller = conversationProgramCaller(ownerUserId);
        return { programs: (request: ProgramHostRequestV1) => ingress(request, caller) };
      };
      const photoService = hostPhotoService(this.dependencies.browserProfile !== undefined);
      const protocolHostInput: Parameters<typeof createProjectServiceProtocolHost>[0] = {
        runtime: finalRuntime,
        ...(sourceTargetHost === undefined ? {} : { sourceTargetHost }),
        history: historyService?.history,
        cleanupDatabase: databaseCleanup.request,
        dataRemove: databaseCleanup.requestRowRemove,
        dataUpdate: databaseCleanup.requestRowUpdate,
        ...createRuntimeDataTools({
          servedPublication: () => this.served.activeRecord?.publication,
          host: finalRuntime?.host,
          lifecycle,
        }),
        ...(this.dependencyTransactions === undefined
          ? {}
          : {
              dependencyChange: this.dependencyTransactions.run,
            }),
        ...chatPrograms(undefined),
        ...(attachmentAuthoring === undefined
          ? {}
          : { attachedPrograms: attachmentAuthoring.attachProgram }),
        ...(this.dependencies.browserProfile === undefined
          ? {}
          : { agentFetch: this.browserAgentFetch() }),
        ...(photoService === undefined ? {} : { photoTools: photoToolHandlers(photoService) }),
        acceptedSource:
          readySession === undefined
            ? async () => null
            : (selector) => acceptedSourceSnapshot(readySession, selector),
      };
      const protocolHost = createProjectServiceProtocolHost(protocolHostInput);
      const projectChatScope =
        !authEnabled ||
        targetSourceProtocols(this.dependencies.agentCompositionMaterial.protocolDefinitions) ===
          undefined
          ? undefined
          : projectChatTargetScope(programOwner);
      const agentComposition = bindProjectAgentComposition(
        this.dependencies.agentCompositionMaterial,
        protocolHost,
        projectChatScope === undefined ? {} : { scope: projectChatScope },
      );
      // Classifier helpers (resolve_target) classify through serving's classifier, over the stores
      // Helm's Settings uses. They are decided per grant when a conversation attaches; a later
      // Settings change applies to the next attachment.
      const classifierResolveTarget = resolveTargetOverServingV1(serving.classifier);
      // Context selection reads the conversation's components and declarations with `peek`, so
      // Pi's working draft never moves. A Helm conversation reads the project target only when its
      // tools use it.
      const classifierProgramContext = createClassifierContextProgramSource({
        owner: () => sourceOwnerFor,
        projectTarget: sourceProtocols.length > 0,
      });
      // Composed on the first attach with helpers enabled; other projects never build it.
      let helperComposition: ReturnType<typeof bindProjectAgentComposition> | undefined;
      const helpersOffered = this.dependencies.agentCompositionMaterial.helpers !== undefined;
      const helperCompositionFor = () =>
        (helperComposition ??= bindProjectAgentComposition(
          this.dependencies.agentCompositionMaterial,
          protocolHost,
          {
            resolveTarget: classifierResolveTarget,
            ...(projectChatScope === undefined ? {} : { scope: projectChatScope }),
          },
        ));
      // The panel's source suggestions are a local read of the selected source surface. The
      // observer binds the same Pi session id and source owner used by tool mutations.
      // This never exposes the attachment credential or a generic MCP invocation to the page.
      const hasSourceObservation = this.dependencies.agentCompositionMaterial.sourceTarget;
      const sourceView = sourceProtocols.length > 0 ? ("draft" as const) : ("accepted" as const);
      // Helm's source routes read the accepted source through the same tools.
      const acceptedObservation = createPatchSourceObservationToolsV1(protocolHost);
      const acceptedList = acceptedObservation.source_list;
      const listSource = hasSourceObservation
        ? async (
            request: {
              readonly view?: "accepted" | "draft";
              readonly pathPrefix?: string;
              readonly match?: string;
              readonly limit?: number;
              readonly cursor?: string;
            },
            sessionId: string | undefined,
          ): Promise<JsonValue> => {
            const view = request.view ?? sourceView;
            const args = {
              ...(request.pathPrefix === undefined ? {} : { pathPrefix: request.pathPrefix }),
              ...(request.match === undefined ? {} : { match: request.match }),
              ...(request.limit === undefined ? {} : { limit: request.limit }),
              ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
            };
            const result =
              sourceProtocols.length > 0
                ? await agentComposition.surface.call(
                    "source_list",
                    { ...args, view },
                    {
                      revision: 1,
                      transport: "mcp",
                      invocationId: `ati1_b3:${"0".repeat(32)}`,
                      attachment: {
                        revision: 1,
                        client: "pi",
                        ...(sessionId === undefined ? {} : { key: sessionId }),
                      },
                    },
                  )
                : await acceptedList(args);
            return (result as { structuredContent: JsonValue }).structuredContent;
          }
        : undefined;
      const inspectStatus = async (): Promise<ProjectControlStatus> => {
        const selected = session?.kind === "ready" ? session.acceptedSnapshot() : undefined;
        // The coordinator's own correspondence, not a fresh folder scan: the binding verifies the
        // folder when it captures, commits and installs, and a status inspection repeats none of it.
        const workspace = this.workspace;
        const synchronization =
          workspace === undefined
            ? undefined
            : workspace.kind !== "folder"
              ? Object.freeze({ outcome: "not-applicable" as const })
              : Object.freeze({
                  outcome:
                    workspace.correspondence === "synchronized"
                      ? ("synchronized" as const)
                      : ("not-synchronized" as const),
                });
        const [
          application,
          promotion,
          configurationDrift,
          patchOperation,
          publication,
          databaseState,
        ] = await Promise.all([
          inspectProjectApplicationStatus({
            inspect: () =>
              "inspectSnapshot" in lifecycle && typeof lifecycle.inspectSnapshot === "function"
                ? lifecycle.inspectSnapshot()
                : lifecycle.inspect(),
          }),
          inspectProjectPromotionStatus(this.served),
          inspectProjectConfigurationDrift({
            project: this.project,
            startup: agentComposition,
            resolveMaterial: this.dependencies.configurationDriftMaterialResolver,
          }),
          (async () => {
            const confirmations =
              (await projectSourceOwner?.coordinator.inspectConfirmations()) ?? [];
            if (confirmations.length > 0) {
              // Each held operation's misfits and rename questions are bounded by their contracts; together they
              // take at most STATUS_MISFITS_MAX_BYTES of the 64 KiB status. An operation past that share
              // is left out of the status (its card in Helm still answers it) rather than failing every status read.
              let misfitBytes = 0;
              const listed = confirmations.flatMap((row) => {
                if (
                  row.basis.kind !== "project" ||
                  row.confirmation === undefined ||
                  !isToolInvocationIdV1(row.confirmation.operationId)
                )
                  throw new TypeError(
                    "Project confirmation does not bind its actual source operation",
                  );
                const { misfits, renameQuestions, renames } = row.confirmation;
                if (
                  misfits !== undefined ||
                  renameQuestions !== undefined ||
                  renames !== undefined
                ) {
                  misfitBytes += UTF8.encode(
                    JSON.stringify([misfits, renameQuestions, renames]),
                  ).byteLength;
                  if (misfitBytes > STATUS_MISFITS_MAX_BYTES) return [];
                }
                return [
                  {
                    revision: 3 as const,
                    operationId: row.confirmation.operationId,
                    basis: row.basis.snapshot.head,
                    confirmation: {
                      assessmentId: row.confirmation.assessmentId,
                      reasons: row.confirmation.reasons,
                      ...(misfits === undefined ? {} : { misfits }),
                      ...(renameQuestions === undefined ? {} : { renameQuestions }),
                      ...(renames === undefined ? {} : { renames }),
                    },
                  },
                ];
              });
              if (listed.length > 0) return listed;
            }
            return null;
          })(),
          // The delivery-stage hint: whether the served release holds the selected record.
          Promise.resolve(
            selected === undefined
              ? undefined
              : (() => {
                  const served = this.served.activeRecord;
                  return served !== undefined &&
                    served !== null &&
                    served.acceptedRecordId === selected.accepted.acceptedRecordId &&
                    served.acceptedRevisionId === selected.accepted.acceptedRevisionId &&
                    sameFinalHead(served.acceptedHead, selected.head)
                    ? served.publication
                    : undefined;
                })(),
          ),
          lifecycle.inspectDatabaseState(),
        ]);
        const openingDelivery =
          session?.kind === "ready" ? session.acceptedHistory.deliveryStatus() : undefined;
        const openingSelected =
          session?.kind === "ready" &&
          session.opening !== null &&
          selected !== undefined &&
          selected.accepted.acceptedRevisionId === session.opening.accepted.acceptedRevisionId &&
          selected.accepted.acceptedRecordId === session.opening.accepted.acceptedRecordId;
        // `not-applicable` settles the source only under recorded history sourcing.
        const historySourced =
          session?.kind === "ready" && session.acceptedHistory.nativeFilesystem === false;
        const sourceSettled =
          synchronization?.outcome === "synchronized" ||
          (historySourced && synchronization?.outcome === "not-applicable");
        const openingDiagnosticsRelevant =
          openingSelected && (openingDelivery?.kind === "pending" || !sourceSettled);
        const readinessDiagnostics =
          readySessionReadiness === undefined
            ? []
            : projectReadinessStatusDiagnosticsV1(readySessionReadiness.readiness.observe());
        const diagnostics = [
          ...(openingDiagnosticsRelevant ? openingDiagnostics : []),
          ...extraDiagnostics,
          ...(this.dependencyTransactions?.diagnostics() ?? []),
          ...readinessDiagnostics,
          ...undetachedTerminalGrants().map((attachmentId) =>
            projectInspectDiagnosticFrom(agentAttachmentNotDetachedRow(attachmentId)),
          ),
        ];
        for (const diagnostic of [application.diagnostic, promotion.diagnostic]) {
          if (diagnostic !== undefined) diagnostics.push(diagnostic);
        }
        if ("diagnostic" in configurationDrift) diagnostics.push(configurationDrift.diagnostic);
        const head = selected?.head ?? acceptedHead;
        const inspected = buildProjectControlStatus({
          databaseKind: this.project.configuration.data.database.kind,
          databaseCleanup: databaseCleanupInspection.cached(),
          databaseState,
          session,
          acceptedHead: head,
          binding: this.workspace,
          ...(synchronization === undefined ? {} : { synchronization }),
          ...(session?.kind === "ready"
            ? { nativeFilesystem: session.acceptedHistory.nativeFilesystem }
            : {}),
          attachments: attachment.attachmentIds.flatMap((attachmentId) => {
            const granted = attachmentGrants.get(attachmentId);
            return granted === undefined
              ? []
              : [{ attachmentId, preset: granted.binding.policy.preset }];
          }),
          application: application.status,
          promotion: promotion.status,
          // A held start's waiting candidate is the workspace's: `karst confirm` takes it in the
          // phase a running folder save waits in, though the binding itself is paused.
          ...(this.heldStartConfirmation !== undefined
            ? {
                bindingPhase: "awaiting-confirmation" as const,
                confirmation: Object.freeze({
                  kind: "required" as const,
                  patchId: this.heldStartConfirmation.request.assessmentId,
                  candidateKey: this.heldStartConfirmation.request.candidateKey,
                }),
              }
            : patchOperation === null || patchOperation.length === 0
              ? {}
              : { confirmation: projectDraftControlStatus(patchOperation) }),
          delivery:
            selected === undefined || session?.kind !== "ready"
              ? Object.freeze({ kind: "none" as const })
              : this.deliveryObservation.project(
                  projectAcceptedDeliveryStatus({
                    history: session.acceptedHistory,
                    snapshot: selected,
                    binding: this.workspace,
                    currentSynchronization: synchronization?.outcome === "synchronized",
                    publicationReady: publication !== undefined,
                    application: application.status,
                    promotion: promotion.status,
                  }),
                ),
          configuration: configurationDrift.status,
          ...(this.dependencyTransactions === undefined
            ? {}
            : {
                dependencyChange: this.dependencyTransactions.status(),
              }),
          extraDiagnostics: diagnostics,
        });
        const cleanup = await databaseCleanupInspection.forProjectStatus(inspected);
        const result = Object.freeze({
          ...inspected,
          ...(historyService === undefined ? {} : { viewing: historyService.viewing() }),
          data: Object.freeze({
            ...inspected.data,
            cleanup: ownDatabaseCleanupStatusV1(cleanup),
          }),
        });
        publishInstalledMeasurement(() => ({
          kind: "readiness-snapshot",
          projectRoot: this.project.root,
          dependencyIdentity: this.authorities?.projectDependencies.identity ?? null,
          acceptedSelector:
            selected === undefined
              ? null
              : Object.freeze({
                  head: selected.head,
                  acceptedRevisionId: selected.accepted.acceptedRevisionId,
                  acceptedRecordId: selected.accepted.acceptedRecordId,
                }),
          readiness: readySessionReadiness?.readiness.observe() ?? null,
        }));
        return result;
      };
      const status = createSingleFlightProjectStatusInspection(inspectStatus);

      const runningSession = session;
      const runningSessionReadiness =
        runningSession.kind === "ready" ? projectSessionReadinessV1(runningSession) : undefined;
      const runningRuntime = finalRuntime;
      const runningBinding: ProjectSourceCoordinatorV1 | undefined = this.workspace;
      /** Workspace confirmation needs the folder binding; a history-sourced project has none. */
      const runningFolder = this.workspace?.kind === "folder" ? this.workspace : undefined;
      /** A held start's repair candidate takes `karst confirm` before the folder binding. */
      const confirmHeldStart = this.confirmHeldStart.bind(this);
      const agentPath = join(this.project.socketsDirectory, "agent.sock");
      const projectForDrift = this.project;
      const resolver = this.dependencies.configurationDriftMaterialResolver;
      const emitActivity = this.emitActivity;
      /** One reprint port per caller identity over the shared invocation engine. */
      const reprintFor = (
        transport: Parameters<typeof createProjectReprint>[0]["transport"],
      ): ProjectReprintPortV1 | undefined => {
        if (runningSession.kind !== "ready" || runningRuntime === undefined) return undefined;
        const port = createProjectReprint({
          engine: runningRuntime.engine,
          host: runningRuntime.host,
          history: runningSession.acceptedHistory,
          transport,
          dirtySourceDrafts,
        });
        return async (request) => {
          runningSessionReadiness?.firstEditSubmitted();
          try {
            if (runningSessionReadiness !== undefined) {
              await runningSessionReadiness.readiness.authoringReady;
            }
            return await port(request);
          } finally {
            runningSessionReadiness?.firstEditCompleted();
          }
        };
      };
      const runningPrograms = programs;
      /**
       * Program restore and promotion. Restore is a
       * program submission; promotion is one ordinary accepted change through
       * the shared invocation engine under the control-plane identity.
       */
      const programHistory: ProgramHistoryPort | undefined =
        runningPrograms === undefined ||
        runningSession.kind !== "ready" ||
        runningRuntime === undefined
          ? undefined
          : (() => {
              const promote = createProgramPromotion({
                engine: runningRuntime.engine,
                history: runningSession.acceptedHistory,
                programs: runningPrograms,
                transport: "program-direct",
              });
              return Object.freeze({
                restore: createProgramRestore(runningPrograms),
                async promote(request: Parameters<ProgramHistoryPort["promote"]>[0]) {
                  runningSessionReadiness?.firstEditSubmitted();
                  try {
                    if (runningSessionReadiness !== undefined) {
                      await runningSessionReadiness.readiness.authoringReady;
                    }
                    return await promote(request);
                  } finally {
                    runningSessionReadiness?.firstEditCompleted();
                  }
                },
              });
            })();
      /**
       * The project facts a prompt renders: accepted source and its exact retained publication.
       * Undefined when the policy renders neither (a program chat), so its attach needs no publication.
       */
      const promptProjectFacts = async (
        binding: ConversationGrantBindingV1,
        snapshot: ReturnType<ReadyProjectSessionState["acceptedSnapshot"]>,
      ) => {
        if (!binding.policy.prompt.projectFacts && !binding.policy.prompt.inlineSource)
          return undefined;
        if (runningSession.kind !== "ready" || runningRuntime === undefined)
          throw agentAttachmentRefused(
            agentPath,
            "no-accepted-head",
            "final project authoring is not ready",
          );
        const source = await acceptedSourceSnapshot(runningSession);
        if (source === null) {
          throw agentAttachmentRefused(
            agentPath,
            "held",
            "accepted source snapshot is unavailable from final history",
          );
        }
        // Activated only (Q7, A15): a release's publication for this exact record, or the head's.
        const publication = await this.activatedPublicationAt(snapshot);
        if (publication === null) {
          throw agentAttachmentRefused(
            agentPath,
            "held",
            "accepted snapshot is neither the accepted head nor an activated publication",
          );
        }
        // With auth enabled, the no-`access` collections of this attach's accepted snapshot, capped as
        // Helm's list is. Read here at each attach, so an edit shows at the next one.
        let noAccessCollections: { names: readonly string[]; omitted: number } | undefined;
        if (authEnabledForConfiguration(this.project.configuration)) {
          const entities = await this.acceptedEntitiesAt(snapshot);
          if (entities !== null) {
            const { collections, omitted = 0 } = projectAuthStatement(
              acceptedCollectionListing(entities),
            );
            noAccessCollections = { names: collections!.open, omitted };
          }
        }
        // A held start's head is in another derivation context than the session's, in which the
        // app settings read its NF: its facts name the hold row and the refusal's rows, as status
        // lists them, and carry no app settings.
        const heldStart =
          heldHistoryRepair() === undefined
            ? undefined
            : Object.freeze({
                rows: Object.freeze(
                  (
                    runningSessionReadiness?.readiness.observe().milestones["authoring-ready"]
                      .diagnostics ?? []
                  )
                    .slice(0, 8)
                    .map((row) =>
                      Object.freeze({
                        code: row.code,
                        message: row.message,
                        ...(row.repair === undefined ? {} : { repair: row.repair }),
                      }),
                    ),
                ),
              });
        // The app settings read locates the app config's fields in the NF of the head `source` is,
        // which is stale only when the head moved during this attach.
        let acceptedNorm: NormProject | undefined;
        if (agentComposition.clientEnabled && heldStart === undefined) {
          const norm = await readProjectAcceptedNormV1(
            { host: runningRuntime.host, derivationContext: runningRuntime.derivationContext },
            source.snapshot,
          );
          if (norm.kind !== "available")
            throw agentAttachmentRefused(
              agentPath,
              "held",
              norm.diagnostics[0]?.code === "KST_SOURCE_TARGET_STALE"
                ? "the accepted head moved while the attach read it; attach again"
                : `the accepted NF is unavailable: ${norm.diagnostics[0]?.message ?? "no diagnostic"}`,
            );
          acceptedNorm = norm.project;
        }
        return composeProjectAgentAttachmentFacts({
          source,
          publication: publication.receipt,
          clientEnabled: agentComposition.clientEnabled,
          ...(acceptedNorm === undefined ? {} : { acceptedNorm }),
          ...(noAccessCollections === undefined ? {} : { noAccessCollections }),
          ...(heldStart === undefined ? {} : { heldStart }),
          ...(sourceProtocols.length > 0
            ? { workingDraft: Object.freeze({ served: true as const }) }
            : {}),
          ...(agentComposition.startup.configuration.routing === undefined
            ? {}
            : { routing: agentComposition.startup.configuration.routing }),
        });
      };
      /**
       * A conversation's grant on the accepted `snapshot`: the composition's manifest and its prompt
       * compiled with the facts its policy renders. The stored binding selects its surface.
       */
      const projectAgentGrant = async (
        composition: ProjectAgentComposition,
        binding: AttachmentBindingV1,
        snapshot: ReturnType<ReadyProjectSessionState["acceptedSnapshot"]>,
        helpers: boolean,
      ) => {
        const composedPrompt = composition.composedPrompt;
        const project = await promptProjectFacts(binding, snapshot);
        const compiled = compileAgentPrompt(composedPrompt, {
          snapshot,
          deployment: agentComposition.servingProjection,
          ...(project === undefined ? {} : { acceptedHead: project.acceptedHead, project }),
        });
        await writeAgentPromptLog(
          projectForDrift.karstDirectory,
          { prompt: compiled.prompt, promptDigest: compiled.digest },
          emitActivity,
        );
        const grant = attachment.attach(Object.freeze({ ...snapshot.head }));
        attachmentGrants.set(grant.attachmentId, Object.freeze({ binding, helpers }));
        return Object.freeze({
          ...grant,
          protocolIds: agentComposition.startup.protocols.ids,
          instructionSet: composedPrompt.instructionSet.selection,
          agentNetwork: agentNetworkForConfiguration(agentComposition.startup.configuration),
          manifest: composition.manifest,
          manifestDigest: composedPrompt.manifestDigest,
          snapshot,
          prompt: compiled.prompt,
          promptDigest: compiled.digest,
          promptSections: compiled.sections,
        });
      };
      /** Whether `attachmentId` is a terminal attachment: it holds the agent writer for its whole attachment. */
      const terminalAttachment = (attachmentId: string) => {
        const granted = attachmentGrants.get(attachmentId);
        return granted !== undefined && granted.binding.conversationId === undefined;
      };
      /** The conversation and preset an attachment's activity names. */
      const attachmentActivity = (binding: AttachmentBindingV1) =>
        Object.freeze({
          ...(binding.conversationId === undefined ? {} : { conversation: binding.conversationId }),
          preset: binding.policy.preset,
        });
      /**
       * The targets a program conversation may use: its own program, programs it
       * created, new unnamed ephemeral programs (forms), and the project when granted. Anything else
       * refuses KST_TARGET_OUTSIDE_PROGRAM_GRANT `target-not-granted`.
       */
      const targetScope = (binding: ConversationGrantBindingV1) => {
        const caller = conversationProgramCaller(binding.ownerUserId);
        return (
          conversationTargetScope(
            binding,
            async (id) => {
              let created: ProgramId;
              try {
                created = ownProgramId(id);
              } catch {
                return undefined;
              }
              return (await generationStoreForProgram(created).catch(() => undefined))
                ?.creatingConversation?.attachmentKey;
            },
            authEnabled ? (id) => writesProgram(programOwner(id), caller) : undefined,
          ) ?? projectChatScope
        );
      };
      /**
       * Every service conversation's turns and generation runs hold the agent writer only while they
       * run, when its grant admits the project target; terminal attachments hold it throughout.
       * Authoring's: the holds, the coordinator whose queue reads their `leave` predicate and the
       * attachments they drain are all on its side. Helm, on serving's, sends `begin` and `end` by
       * conversation id as requests.
       */
      const conversationWriters = createConversationWriterHolds({
        enter: async () => {
          if (runningBinding === undefined)
            throw agentAttachmentRefused(
              agentPath,
              "no-accepted-head",
              "final project authoring is not ready",
            );
          try {
            await runningBinding.enterAgentWriter(async () => undefined);
          } catch (error) {
            if (isProjectDiagnosticError(error)) throw error;
            throw agentAttachmentRefused(
              agentPath,
              "held",
              `project source could not be handed to the agent writer: ${errorDetail(error)}`,
            );
          }
        },
        leave: async (shouldLeave) => {
          if (!closing) await runningBinding?.leaveAgentWriter(shouldLeave);
        },
        terminalCount: () => attachment.attachmentIds.filter(terminalAttachment).length,
        // An aborted or crashed turn's server-side tool call, on any attachment the conversation
        // still holds, finishes before human saves resume.
        drained: async (conversationId) => {
          await Promise.all(
            attachment.attachmentIds
              .filter((id) => attachmentGrants.get(id)?.binding.conversationId === conversationId)
              .map((id) => attachment.workDrained(id)),
          );
        },
        // Helm's own projection writes hold under their key and are not an agent editing.
        changed: () => {
          const editing = conversationWriters.heldByOthers(HELM_PROJECTION_ATTACHMENT_KEY);
          if (editing === agentEditing) return;
          agentEditing = editing;
          emitActivity({ kind: "agent-editing", editing });
          for (const listener of agentEditingListeners) listener();
        },
      });
      /** A terminal detach leaves the writer only when no terminal grant or conversation hold keeps it. */
      const noWriterHolds = () =>
        !attachment.attachmentIds.some(terminalAttachment) && !conversationWriters.held();
      // Helm's repairs save through the wrapped host and hold the writer as a turn does.
      if (sourceTargetHost !== undefined) {
        projectionRoutes = createApplicationProjectionPortV1({
          host: sourceTargetHost,
          writer: conversationWriters,
          templates: () => projectTemplates,
          servedUnit: (basis, path) => this.served.servedUnit(basis, path),
          source: acceptedObservation,
          ...(siteRebase === undefined ? {} : { sites: siteRebase }),
          ...(acceptedAssets === undefined ? {} : { acceptedAssets }),
          emit: this.emitActivity,
        });
      }
      /**
       * Mutable-agent attachment handlers, shared by the control plane
       * (`karst agent`) and the in-process Helm.
       */
      const agentAttachmentHandlers: Required<
        Pick<ControlProtocolHandler, "rollbackAgent" | "detachAgent">
      > & {
        attachConversation(binding: AttachmentBindingV1): Promise<ProjectAgentAttachmentGrant>;
      } = {
        /**
         * One attach for every conversation: drift check,
         * readiness, the grant its binding compiles, the prompt log and one `agent-attached`. Only a
         * terminal attachment enters the agent writer here, on the exact saved/accepted basis; a
         * service conversation's turns and runs hold it (`conversationWriters`).
         */
        async attachConversation(binding: AttachmentBindingV1) {
          // The grant is compiled from the startup serving projection; refuse it after drift too.
          const drift = await inspectProjectConfigurationDrift({
            project: projectForDrift,
            startup: agentComposition,
            resolveMaterial: resolver,
          });
          if ("error" in drift) throw drift.error;
          // A conversation attaches only with its own instruction options: a selection this build
          // cannot compose (an option removed, or two now in one group) refuses, never falling
          // back to the project's.
          if (binding.conversationId !== undefined) {
            try {
              agentComposition.instructionSets.resolve(binding.instructionSet);
            } catch (error) {
              if (!(error instanceof AgentProtocolRegistryError)) throw error;
              throw conversationInstructionSetGone(
                binding.conversationId,
                binding.instructionSet,
                error.message,
              );
            }
          }
          if (
            runningSession.kind !== "ready" ||
            runningRuntime === undefined ||
            runningBinding === undefined ||
            (binding.boundProgram !== undefined &&
              (sourceTargetHost === undefined || programIngress === undefined))
          ) {
            throw agentAttachmentRefused(
              agentPath,
              "no-accepted-head",
              "final project authoring is not ready",
            );
          }
          const helpers = helpersOffered && (await serving.classifier.helpersEnabled());
          try {
            // A held history-sourced start admits the attach: the agent's drafts repair it.
            await runningSessionReadiness!.afterAuthoring(
              () => undefined,
              () => heldHistoryRepair() !== undefined,
            );
          } catch (error) {
            // An attach that waited while the start assessed finds the history-sourced hold: it is
            // admitted, as above. Authoring held for a repair the person makes (a held folder
            // start's KST_STARTUP_UPGRADE_HELD): the attach refuses as not ready, naming the hold;
            // status lists its rows.
            if (heldHistoryRepair()?.hold !== error) {
              if (isProjectDiagnosticError(error) && error.code === "KST_STARTUP_UPGRADE_HELD")
                throw agentAttachmentRefused(
                  agentPath,
                  "no-accepted-head",
                  `project authoring is held: ${error.message}`,
                  error,
                );
              throw error;
            }
          }
          const composition = compileConversationGrant(
            helpers ? helperCompositionFor() : agentComposition,
            binding,
          );
          const granted =
            binding.conversationId !== undefined
              ? await projectAgentGrant(
                  composition,
                  binding,
                  runningSession.acceptedSnapshot(),
                  helpers,
                )
              : await runningBinding.enterAgentWriter(async (basis) => {
                  const snapshot = runningSession.acceptedSnapshot();
                  if (
                    basis.acceptedHead.sessionId !== snapshot.head.sessionId ||
                    basis.acceptedHead.walEpoch !== snapshot.head.walEpoch ||
                    basis.acceptedHead.seq !== snapshot.head.seq ||
                    basis.acceptedHead.projectId !== snapshot.head.projectId
                  ) {
                    throw agentAttachmentRefused(
                      agentPath,
                      "held",
                      "saved workspace and final authoring snapshot differ",
                    );
                  }
                  return projectAgentGrant(composition, binding, snapshot, helpers);
                });
          emitActivity({
            kind: "agent-attached",
            attachmentId: granted.attachmentId,
            ...attachmentActivity(binding),
            instructionSet: granted.instructionSet,
            promptDigest: granted.promptDigest,
          });
          return granted;
        },
        async rollbackAgent(request) {
          // No `await` before `attachment.rollback`: Helm's release checks the grant is
          // unconsumed and rolls it back in one task (`releaseAgentGrant`).
          const granted = attachmentGrants.get(request.attachmentId);
          if (granted === undefined || !attachment.rollback(request)) {
            throw new Error("undelivered mutable-agent grant no longer matches its attachment");
          }
          attachmentGrants.delete(request.attachmentId);
          if (granted.binding.conversationId === undefined && !closing)
            await runningBinding?.leaveAgentWriter(noWriterHolds);
          // `attachConversation` already emitted `agent-attached` for this grant.
          emitActivity({
            kind: "agent-detached",
            attachmentId: request.attachmentId,
            ...attachmentActivity(granted.binding),
            reason: "detached",
          });
        },
        async detachAgent(request) {
          // A disconnected socket leaves a credential-bearing retired grant until this exact
          // terminal detach. The caller has waited for provider close before reaching here.
          // Serving releases only this attachment's claims, after the credential check here.
          attachment.authorize(request);
          // The caller is detaching: its grace for KST_AGENT_ATTACHMENT_NOT_DETACHED stops now,
          // not after serving's release.
          attachment.detaching(request.attachmentId);
          await serving.providerClaims({
            action: "release-attachment",
            attachmentId: request.attachmentId,
          });
          const granted = attachmentGrants.get(request.attachmentId);
          if (!(await attachment.detach(request))) return;
          attachmentGrants.delete(request.attachmentId);
          if (granted === undefined) return;
          if (granted.binding.conversationId === undefined && !closing)
            await runningBinding?.leaveAgentWriter(noWriterHolds);
          emitActivity({
            kind: "agent-detached",
            attachmentId: request.attachmentId,
            ...attachmentActivity(granted.binding),
            reason: "detached",
          });
        },
      };
      // Helm and its classifier controller start on serving, over authoring's Helm ports.
      await serving.startHelm({
        attachment: {
          attachConversation: agentAttachmentHandlers.attachConversation,
          releaseAgent: (grant) => releaseAgentGrant(attachment, agentAttachmentHandlers, grant),
        },
        writerHolds: { begin: conversationWriters.begin, end: conversationWriters.end },
        createdPrograms: (conversationId: string) => createdProgramsOf(conversationId),
        ...(programConversations === undefined ? {} : { programs: programConversations }),
        ...(programGeneration === undefined
          ? {}
          : (() => {
              const runner = programGeneration;
              const service = programs!;
              return {
                programRuns: {
                  // Stop's cancel and viewers' claims, decided from the runner's own table.
                  ...helmProgramRunPorts(runner, (programId, error) =>
                    emitActivity({
                      kind: "note",
                      component: "program-generation",
                      level: "error",
                      message: `could not cancel the run of ${programId}: ${error instanceof Error ? error.message : String(error)}`,
                    }),
                  ),
                  // An ended program's conversation stays readable; new turns refuse.
                  async ended(programId: string) {
                    const ended = await service.ended(ownProgramId(programId));
                    const reason = (
                      ended?.repair.params as { readonly reason?: unknown } | undefined
                    )?.reason;
                    return reason === "discarded" ||
                      reason === "released" ||
                      reason === "closed" ||
                      reason === "restart"
                      ? reason
                      : null;
                  },
                },
              };
            })()),
        ...(listSource === undefined ? {} : { listSource }),
        ...(questions === undefined
          ? {}
          : {
              questions: {
                reply: questions.reply,
                abortConversation: questions.abortConversation,
              },
            }),
        // The person's confirmation from the panel: the same coordinator or cleanup owner call as
        // `karst confirm`.
        confirmOperation: (operationId, choices, renames) =>
          isDatabaseCleanupOperationIdV1(operationId)
            ? confirmHelmDatabaseHoldV1(databaseCleanup, operationId)
            : confirmHelmOperationV1(
                projectSourceOwner?.coordinator,
                operationId,
                choices,
                renames,
              ),
        // The person's answer to a streamed call's preview question, from the panel only.
        // A request: the coordinator checks and records the answer in one step.
        ...(sourcePreviews === undefined
          ? {}
          : (() => {
              const previews = sourcePreviews;
              return {
                previewQuestions: { answer: async (...args) => previews.answer(...args) },
              };
            })()),
        async programCurrent(programId) {
          if (sourceOwnerFor === undefined) return null;
          return programObservationCurrentBasisV1(
            sourceOwnerFor({ kind: "program", programId: ownProgramId(programId) }).adapter,
          );
        },
        // What history status reports as latest; a prompt records it before it reaches Pi.
        async latestAcceptedRevision() {
          return runningSession.kind === "ready"
            ? (runningSession.acceptedHistory.accepted()?.acceptedRevisionId ?? null)
            : null;
        },
        // An in-place replay load's authoring checks and reset (`replay-load.ts`).
        ...(historyService === undefined || runningSession.kind !== "ready"
          ? {}
          : (() => {
              const history = historyService;
              const accepted = runningSession.acceptedHistory;
              const project = this.project;
              const resolveMaterial = this.dependencies.configurationDriftMaterialResolver;
              const replayReset = createReplayReset({
                deliveryComplete: () => accepted.deliveryStatus().kind === "complete",
                dirtyDraft: dirtySourceDrafts,
                confirmationHeld: async () => {
                  const data = databaseCleanup.status().operation?.outcome;
                  return (
                    data === "confirmation-required" ||
                    data === "waiting" ||
                    ((await projectSourceOwner?.coordinator.inspectConfirmations()) ?? []).length >
                      0
                  );
                },
                configurationCurrent: async () =>
                  (
                    await inspectProjectConfigurationDrift({
                      project,
                      startup: agentComposition,
                      ...(resolveMaterial === undefined ? {} : { resolveMaterial }),
                    })
                  ).status.state === "current",
                admissionConfigurations: async () => {
                  const latest = accepted.accepted();
                  const opening = await accepted.loadAcceptedRecord(
                    await accepted.resolveRevisionRef("#0"),
                  );
                  return latest === null || opening.kind !== "loaded"
                    ? undefined
                    : {
                        opening: opening.value.admissionConfiguration,
                        latest: latest.admissionConfiguration,
                      };
                },
                secrets: () => secretsCommands,
                resetToOpening: (operationId) => history.resetToOpening(operationId),
                emptyDatabase:
                  sqliteLifecycle === undefined
                    ? undefined
                    : async () => {
                        const stopped = await sqliteLifecycle.emptyDatabase();
                        if (!stopped.ok) throw lifecycleDiagnosticError(stopped);
                        // A settled confirmation names tables the emptying dropped.
                        await rm(databaseCleanupConfirmationPath(project.karstDirectory), {
                          force: true,
                        });
                        await databaseCleanup.recover();
                      },
                serveLatest: async () => {
                  const latest = accepted.accepted();
                  if (latest === null || this.sourceTargetAcceptedDelivery === undefined)
                    throw new TypeError("no accepted delivery is composed");
                  await this.sourceTargetAcceptedDelivery(latest);
                  const inspected = await lifecycle.inspect();
                  if (!inspected.ok) throw lifecycleDiagnosticError(inspected);
                  if (inspected.status !== "active")
                    throw new Error(
                      `the app server is ${inspected.status} after delivering latest`,
                    );
                },
              });
              return { replayReset };
            })()),
        // Begun before the handoff packet reaches Pi, so Pi's tool calls (over the agent socket)
        // find the mode held.
        draftOnly: classifierDraftOnlyPort(classifierDraftOnly),
        classifierProgramContext,
        // Before the project session is ready the controller's turns refuse coded.
        ...(sourceTargetHost === undefined
          ? {}
          : (() => {
              const classifier = createClassifierAuthoringRequests({
                host: sourceTargetHost,
                programs: () => programs,
                projectTemplates: () => projectTemplates,
              });
              return { classifier, peerFailed: classifier.closeSessions };
            })()),
      });
      helmStarted = true;
      const dependencyTransactions = () => this.dependencyTransactions;
      const fullControlHandler: ControlProtocolHandler = {
        status,
        history: historyService?.history,
        async providerSession(request) {
          attachment.authorize(request);
          const grant = attachment.get(request.attachmentId);
          if (
            (request.action === "claim" || request.action === "reserve-transition") &&
            grant === null
          ) {
            throw agentAttachmentRefused(
              agentPath,
              "no-live-attachment",
              "new provider ownership requires a live grant",
            );
          }
          // Serving owns the claims; this is the only place a control command reaches them, after
          // the credential check above.
          const { credential: _credential, ...operation } = request;
          return serving.providerClaims(operation);
        },
        async reprint(paths) {
          const port = reprintFor("program-direct");
          if (
            port === undefined ||
            runningSession.kind !== "ready" ||
            runningRuntime === undefined
          ) {
            throw projectHostFailed(
              projectForDrift.root,
              "session-state-failed",
              "reprint requires an accepted project",
            );
          }
          if (runningSessionReadiness !== undefined)
            await runningSessionReadiness.readiness.authoringReady;
          // One accepted change carries at most 64 files, so the control plane
          // submits every changed path in chunks, each its own accepted change.
          return reprintInChunksV1(
            {
              host: runningRuntime.host,
              history: runningSession.acceptedHistory,
              reprint: port,
              dirtySourceDrafts,
            },
            paths,
          );
        },
        ...(exporter === undefined
          ? {}
          : {
              async exportProject(request: Parameters<ProjectExporterV1>[0]["request"]) {
                if (runningSession.kind !== "ready") {
                  throw projectHostFailed(
                    projectForDrift.root,
                    "session-state-failed",
                    "export requires an accepted project",
                  );
                }
                return exportFrom(runningSession.acceptedHistory, request);
              },
            }),
        requestDatabaseCleanup: databaseCleanup.request,
        inspectDatabaseCleanup: databaseCleanupInspection.inspect,
        // `karst agent`: a terminal attachment.
        attachAgent: (harness) =>
          agentAttachmentHandlers.attachConversation(terminalAttachmentBinding(harness)),
        rollbackAgent: agentAttachmentHandlers.rollbackAgent,
        detachAgent: agentAttachmentHandlers.detachAgent,
        async confirm(request) {
          if (request.kind === "database-cleanup") {
            return Object.freeze({
              kind: "database-cleanup" as const,
              result: await databaseCleanup.confirm(request.operationId),
            });
          }
          if (request.kind === "dependency-change") {
            const transactions = dependencyTransactions();
            if (transactions === undefined) return Object.freeze({ kind: "unavailable" as const });
            return Object.freeze({
              kind: "dependency-change" as const,
              result: await transactions.confirm(request.operationId, true),
            });
          }
          if (request.kind === "agent") {
            // The person's control-plane confirmation: always a person channel, so it answers misfits.
            const targetResult = isToolInvocationIdV1(request.operationId)
              ? await projectSourceOwner?.coordinator.confirm(
                  request.operationId,
                  request.choices ?? {},
                  request.renames,
                )
              : null;
            if (targetResult !== null && targetResult !== undefined) {
              if (targetResult.status === "saved" && targetResult.savedBasis?.kind === "project")
                return {
                  kind: "accepted" as const,
                  acceptedHead: {
                    ...targetResult.savedBasis.snapshot.head,
                    projectId: String(targetResult.savedBasis.snapshot.head.projectId),
                  },
                };
              // Why it asks again or refused (changed misfits, KST_SHAPE_ROW_RULE_INVALID, an unreadable database) reaches the person.
              const diagnostics = targetResult.diagnostics
                .slice(0, 8)
                .map(projectInspectDiagnosticFrom);
              const coded = diagnostics.length === 0 ? {} : { diagnostics };
              if (targetResult.status === "confirmation-required")
                return { kind: "confirmation-required" as const, ...coded };
              if (targetResult.status === "uncertain") return { kind: "reconciling" as const };
              if (targetResult.status === "refused" || targetResult.status === "drafted")
                return { kind: "refused" as const, ...coded };
              return { kind: "unavailable" as const };
            }
            return Object.freeze({ kind: "unavailable" as const });
          }
          const held = await confirmHeldStart(request);
          if (held !== undefined) return held;
          if (runningFolder === undefined) return Object.freeze({ kind: "unavailable" });
          const bindingStatus = runningFolder.status();
          const candidate = bindingStatus.candidateKey;
          if (
            bindingStatus.confirmation === null ||
            candidate === null ||
            !sameCandidateKeyWire(candidate, request.candidateKey)
          ) {
            return Object.freeze({ kind: "stale" as const });
          }
          return confirmationOutcome(
            await runningFolder.confirm({
              assessmentId: bindingStatus.confirmation.assessmentId,
              confirmationId: request.patchId,
            }),
            request.candidateKey.head,
          );
        },
      };
      await serving.controlServer();
      bindControl(fullControlHandler);
      portsWired();

      // read_page_context reads the snapshots kept by the conversation whose child holds the attachment.
      const pageRead = (bound: BoundAgentAttachment) =>
        readPageContextToolV1((snapshotId) =>
          serving.readPageContext(bound.attachmentId, snapshotId),
        );
      /** Ends a template form no question shows; an already ended one stays ended. */
      const discardForm = async (programId: string) => {
        try {
          await programLifetimes?.end(ownProgramId(programId), "discarded");
        } catch (error) {
          extraDiagnostics.push(inspectDiagnostic(error, "program-end"));
        }
      };
      /** await_program's template shape, through the host that records an unnamed create's creator. */
      const templateForms = {
        ownerOf: ephemeralOwnerOf,
        discard: discardForm,
        create: (request: TemplateFormRequestV1, context: ToolInvocationContextV1) => {
          const host = sourceTargetHost;
          const service = programs;
          const ids = programNames;
          if (host === undefined || service === undefined || ids === undefined)
            throw new TypeError(
              "Template forms require the program service and source target host",
            );
          return createTemplateFormV1({
            basisId: (hint) => ids.mint(hint),
            fill: (fill) => service.applyTemplateFillSet(fill),
            mutate: (target, mutation) => host.mutate(target, mutation),
            minted: (invocationId) => ids.invocation("conversation", invocationId)?.programId,
            discard: discardForm,
          })(request, context);
        },
      };
      /**
       * await_program and ask_questions for the conversation whose child holds the attachment: its
       * bound program's runs and its target scope's forms.
       */
      const questionAsk = (
        bound: BoundAgentAttachment,
        binding: ConversationGrantBindingV1,
        scope: ReturnType<typeof targetScope>,
      ): { readonly awaitProgram: HelmToolHandler; readonly askQuestions: HelmToolHandler } => {
        const owned =
          binding.boundProgram === undefined ? undefined : ownProgramId(binding.boundProgram);
        return conversationQuestionAsk<ToolInvocationContextV1>({
          questions: () => questions,
          conversation: () => serving.conversationForAttachment(bound.attachmentId),
          templateForms,
          ...(owned === undefined
            ? {}
            : {
                boundProgram: {
                  programId: owned,
                  run: () => programGeneration?.activeRun(owned) ?? null,
                },
              }),
          ...(scope === undefined
            ? {}
            : {
                admit: (programId, context) =>
                  scope.admit({ kind: "program", programId }, context, "await_program"),
              }),
        });
      };
      /**
       * A program target's reads carry the accepted application source as read-only context.
       * FILE · COMMENT (security-finding-triage): a no-role account's chat reads it too, server modules
       * included, which `/m/debug/*` keeps from them; a generated program needs the application's
       * exports. Chokepoint: `observe` below. Reassess before admitting external users.
       */
      const programSourceTargetHost = (owned: ProgramId): SourceTargetToolHostV1 => {
        if (sourceTargetHost === undefined)
          throw new TypeError("Program conversations require the standard source target host");
        const targetHost = sourceTargetHost;
        return {
          ...targetHost,
          async recover(target, invocationId, binding) {
            const result = await targetHost.recover(target, invocationId, binding);
            if (result !== null && target.kind === "program" && target.programId === owned) {
              await programGeneration?.sourceSettled(owned, result);
            }
            return result;
          },
          async observe(target, key, view) {
            const observed = await targetHost.observe(target, key, view);
            if (target.kind !== "program") return observed;
            const owner = sourceOwnerFor!(target);
            const context = await owner.adapter.snapshot();
            // Read-only context is source the program's accepted view holds too (`bash`'s /accepted).
            const readOnly = context.context.filter(
              (file) => !owner.adapter.allowsWrite(file.path),
            );
            return {
              ...observed,
              files: [...readOnly, ...observed.files],
              acceptedFiles: [...readOnly, ...observed.acceptedFiles],
            };
          },
        };
      };
      agent = await startAgentServer({
        project: this.project,
        dependencies: controlDependenciesOf(this.dependencies),
        browserProfile: this.dependencies.browserProfile,
        attachment,
        surface: agentComposition.surface,
        conversationPreset: (bound: BoundAgentAttachment) =>
          attachmentGrants.get(bound.attachmentId)?.binding.policy.preset,
        createAttachmentSurface: (
          bound: BoundAgentAttachment,
          ports: ProjectAgentAttachmentPortsV1,
        ) => {
          const granted = attachmentGrants.get(bound.attachmentId);
          if (granted === undefined)
            throw new TypeError("agent attachment has no conversation grant");
          const { binding, helpers } = granted;
          const scope = targetScope(binding);
          const program =
            binding.boundProgram === undefined ? undefined : ownProgramId(binding.boundProgram);
          const browserBound = this.dependencies.browserProfile !== undefined;
          // The browser runtime binds its ports into a fresh host; Node passes them per call. A program
          // conversation binds its own source target host and scope.
          const base =
            !browserBound && program === undefined
              ? helpers
                ? helperCompositionFor()
                : agentComposition
              : bindProjectAgentComposition(
                  this.dependencies.agentCompositionMaterial,
                  createProjectServiceProtocolHost({
                    ...protocolHostInput,
                    ...chatPrograms(binding.ownerUserId),
                    ...(program === undefined
                      ? {}
                      : { sourceTargetHost: programSourceTargetHost(program) }),
                    ...(browserBound ? { attachmentPorts: ports } : {}),
                  }),
                  {
                    ...(helpers ? { resolveTarget: classifierResolveTarget } : {}),
                    ...(scope === undefined ? {} : { scope }),
                  },
                );
          const asks = questionAsk(bound, binding, scope);
          return compileConversationGrant(base, binding, {
            ask: asks.awaitProgram,
            askQuestions: asks.askQuestions,
            readPage: pageRead(bound),
            readServerFailures: readServerFailuresToolV1(this.serverFunctionFailures),
            // bash's `/attachments`: the files of the conversation whose child holds the attachment.
            attachments: () => serving.attachmentFiles(bound.attachmentId),
            // attachment_save: an attachment of that same conversation, saved at the accepted head.
            saveAttachment: attachmentSaveToolV1({
              read: (id) => serving.attachmentBytes(bound.attachmentId, id),
              assets: async () => {
                const accepted = await acceptedAssets?.();
                return (accepted?.assetRefs ?? []).map((ref, at) => ({
                  path: ref.path,
                  bytes: accepted!.assets.assets[at]!.bytes,
                }));
              },
              save: (request) => {
                if (saveProjectAsset === undefined)
                  throw new TypeError("attachment_save needs a ready project session");
                return saveProjectAsset(request);
              },
            }),
            // Only a saved path that declares a component can show (Render evidence, `helm.md`);
            // without the saved revision's facts every saved path counts.
            renderEvidence: (request, signal) => {
              const paths = factsHost?.acceptedComponentPaths?.(
                request.acceptedRecordId,
                request.paths,
              );
              return serving.renderEvidence(
                bound.attachmentId,
                paths === undefined ? request : { ...request, paths },
                signal,
              );
            },
            // Only state already held at the saved record: the image's file pages, and the
            // projection an `application_write` derived there.
            observeRoutes: (acceptedRecordId, paths) => {
              const adapter = projectSourceOwner?.adapter;
              const filePages = factsHost?.acceptedFilePages?.(acceptedRecordId);
              const projection =
                adapter === undefined
                  ? undefined
                  : retainedApplicationProjectionV1(adapter, acceptedRecordId);
              return observeRoutesV1(paths, {
                ...(filePages === undefined ? {} : { filePages }),
                ...(projection === undefined ? {} : { projection }),
              });
            },
            appRequest: (request, signal) =>
              serving.appRequest(bound.attachmentId, request, signal),
            serverFailures: this.serverFunctionFailures,
            holdRows: conversationRowHold<ToolInvocationContextV1>({
              questions: () => questions,
              conversation: () => serving.conversationForAttachment(bound.attachmentId),
              answers: databaseCleanup,
            }),
            ...(binding.conversationId === undefined
              ? {}
              : {
                  createdRows: createdRowsOf(binding.conversationId),
                }),
          }).surface;
        },
        sourcePreview: async (bound, context, event) => {
          if (context.attachment?.key !== undefined) {
            const keys = previewAttachments.get(bound.attachmentId) ?? new Set<string>();
            keys.add(context.attachment.key);
            previewAttachments.set(bound.attachmentId, keys);
          }
          // A program conversation previews its own program by default, and only targets it may use.
          const granted = attachmentGrants.get(bound.attachmentId);
          const scope = granted === undefined ? undefined : targetScope(granted.binding);
          await sourcePreviews?.event(
            context,
            event,
            scope === undefined
              ? undefined
              : {
                  defaultTarget: scope.defaultTarget,
                  admits: (target) =>
                    scope.admit(target, context, "preview").then(
                      () => true,
                      () => false,
                    ),
                },
          );
        },
        createReprintPort: () => reprintFor("mcp"),
        async onDisconnect(bound: BoundAgentAttachment) {
          const keys = previewAttachments.get(bound.attachmentId);
          previewAttachments.delete(bound.attachmentId);
          if (keys !== undefined)
            await Promise.all(
              [...keys].map((key) => sourcePreviews?.cancelAttachment(key) ?? Promise.resolve()),
            );
          // A terminal grant remains held as a retired tombstone, and keeps the writer, until the
          // provider closes and its caller presents the credential on control detach. No detach
          // event is emitted yet.
        },
      });

      let closedRuntime = false;
      let closePromise: Promise<void> | undefined;
      const startupEntities = authEnabled ? await acceptedEntities() : null;
      const runtime: ProjectRuntimeState = Object.freeze({
        session,
        agentComposition,
        browserUrl: listening.browserUrl,
        ...(!authEnabled
          ? {}
          : {
              auth: Object.freeze({
                adminLink: listening.adminLink ?? null,
                statement: projectAuthStartupLines(
                  collectionListingOf(startupEntities),
                  acceptedRulesUnheldRoles(
                    startupEntities ?? [],
                    authRolesForConfiguration(this.project.configuration),
                  ),
                ),
              }),
            }),
        swapInstalledLibraries: (swap: InstalledLibrarySwapInputV1) =>
          this.librarySwaps?.swap(swap) ??
          Promise.resolve(
            Object.freeze({
              outcome: "refused" as const,
              diagnostics: librarySwapRefusedV1(
                new TypeError("library swaps need a ready native folder session"),
              ),
              servingOverlayRoot: this.authorities?.libraryOverlayRoot ?? null,
            }),
          ),
        ...(programs === undefined ? {} : { programs }),
        ...(programHistory === undefined ? {} : { programHistory }),
        ...(programReconciler === undefined ? {} : { programReconciler }),
        ...(programActivations === undefined ? {} : { programActivations }),
        ...(programGeneration === undefined ? {} : { programGeneration }),
        ...(programLifetimes === undefined
          ? {}
          : {
              programLifetimes: Object.freeze({
                end: programLifetimes.end.bind(programLifetimes),
              }),
            }),
        ...(programSaver === undefined
          ? {}
          : {
              programSaver: Object.freeze({
                save: programSaver.save.bind(programSaver),
              }),
            }),
        ...(saveProjectAsset === undefined ? {} : { saveProjectAsset }),
        status,
        close: () => {
          if (closedRuntime) return Promise.resolve();
          closePromise ??= closeOpened(false).then(
            () => {
              closedRuntime = true;
            },
            (error: unknown) => {
              closePromise = undefined;
              throw error;
            },
          );
          return closePromise;
        },
      });
      this.runtime = runtime;
      if (readySessionReadiness !== undefined) {
        void (this.dependencies.startReported ?? Promise.resolve())
          .then(() => serviceIdle.quiet(WARM_WORK_QUIET_MS))
          .then(() => readySessionReadiness.startWarmWork());
      }
      return runtime;
    } catch (error) {
      // First: a request waiting for a late port answers now, whatever the rollback below does.
      portsWired();
      this.releaseStartupDeliveries();
      try {
        this.rollbackPromise ??= closeOpened(true);
        await this.rollbackPromise;
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "project runtime open and rollback both failed",
          { cause: error },
        );
      }
      throw error;
    }
  }

  rollback(): Promise<void> {
    this.rollbackPromise ??=
      this.runtime === undefined
        ? this.sessionOpening.rollback().then(() => this.disposeOwnedAuthorities())
        : this.runtime.close();
    return this.rollbackPromise;
  }
}

async function mkdirExactDirectory(path: string, label: string): Promise<void> {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      error.code !== "EEXIST"
    )
      throw error;
  }
  const observed = await lstat(path);
  if (!observed.isDirectory() || observed.isSymbolicLink()) {
    throw new TypeError(`${label} is not an exact directory`);
  }
}

export function createProjectRuntimeOpening(
  dependencies: ProjectRuntimeDependencies,
): (project: ValidatedProjectRoot, lease: ProjectMutationLease) => MutableProjectStateOpening {
  return (project, lease) => {
    let inner: ProjectRuntimeOpening | undefined;
    return {
      async open() {
        // A history-sourced project always reaches the fresh
        // opening, which reads its opening file and refuses when it is missing.
        inner = new ProjectRuntimeOpening(
          project,
          lease,
          dependencies,
          !nativeFilesystemForConfiguration(project.configuration) ||
            (await hasEntryModule(project)),
        );
        return inner.open();
      },
      rollback: () => inner?.rollback() ?? Promise.resolve(),
    };
  };
}
