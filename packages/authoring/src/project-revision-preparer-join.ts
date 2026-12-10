/** The single cold preparation join. */
import { retainedFileRoutePagesV1 } from "./file-route-inventory.js";
import { codedDiagnosticRowsV1 } from "./coded-diagnostic-rows.js";
import type { NativeFileRoutePagesV1 } from "@karst/atlas";
import type { ProjectAnalysisCacheOwnerV1 } from "./project-analysis-cache.js";
import { projectStageTimings } from "./project-stage-timings.js";
import type { InterpretedPreparationReportV1 } from "./interpreted-successor.js";
import { retainedInterpretedReportsV1 } from "./interpreted-successor-application.js";
import type { InvalidationWorkItemV1 } from "./semantic-invalidation-basis.js";
import type { ProjectOperationsDerivationV1 } from "./project-template-fill.js";
import { observeProjectSourceViewV1, type FinalProjectHeadRefV2, type SlotId } from "@karst/atlas";
import { canonicalBytewiseCompare } from "@karst/crypto";
import { reuseAssertEnabled, workCount } from "@karst/crypto/work";
import { ComponentDecl, FuncDecl, ImportDecl, type SplitNodeOf } from "@karst/nf-core/nodes";
import {
  entityStatementFromNorm,
  nativeFileRoutesOwnerV1,
  nativeRouteAuthoredRouterSlotV1,
  unitEnvironmentReadNamesRowsV1,
  type NormalizeProjectOptions,
  type NormFile,
  type NormProject,
} from "@karst/nf-transform";
import {
  forEachRuntimeChild,
  importTargetOf,
  isImportStatement,
  plainRelativeSpecifier,
  moduleStatements,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import {
  CLIENT_MISSING_CLIENT_ENTRY_KIND,
  clientOwnerCompilationFactsV1,
  computedImportStatementSpecifiersV1,
  holdClientTransformIdleScansV1,
  releaseRestoredClientClosureFactsV1,
  resolveClientEntry,
  restoreClientCompileJobsV1,
  restoredClientCompileJobsAcceptanceV1,
  ClientAnalysisRestoreRejectedError,
  createClientRestoreGuardV1,
  type ClientCompileJobRestoreV1,
  type ClientRestoreGuardV1,
  type InstalledLibraryIdOf,
} from "@karst/client-compiler/session-compile";
import {
  attachmentSupportFromTablesV1,
  type AttachmentSupportV1,
} from "@karst/client-compiler/attachment-support";
import {
  attachmentSupportByExecutorV1,
  interpretedAttachmentSupportV1,
} from "@karst/client-compiler/interpreted-attachment-support";
import type {
  AcceptedColdStyleMaterialV1,
  BoundColdStyleSettlementV2,
  PreparedColdStyleV1,
  StagedColdStyleRecoveryV2,
  WarmStyleWork,
} from "@karst/style-engine/cold-style-provider";
import { coldStyleCatalogActiveV1 } from "@karst/style-engine/cold-style-runtime";
import type { InstalledCheckerVerdictProofV1 } from "@karst/ts-checker";

import type { ProjectOwnerOutputsV1 } from "./project-owner-outputs.js";
import type { ProjectOwnerWorkEventV1 } from "./project-owner-provider.js";
import type {
  FinalPreparationRequest as PreparationRequest,
  RecoveryBasis,
} from "./project-authoring-input.js";
import { checkCatalogTier0V1 } from "./project-derive.js";
import type { SolidCatalogSurface } from "./solid-catalog-surface.js";
import type {
  ProjectColdStyleProvider,
  ProjectWarmStyleChainV1,
  ProjectWarmStylePrepareAttempt,
} from "./project-cold-style-provider.js";
import {
  isAuthenticProjectColdStyleProviderV1,
  isAuthenticProjectColdStyleRecoveryAttemptV1,
  isAuthenticProjectColdStyleRecoveryV1,
} from "./project-cold-style-provider.js";
import { emptyContentIndexWork } from "./project-content-index.js";
import { emptySemanticInventoryWork } from "./project-semantic-inventory.js";
import { emptyResolutionWork } from "./project-resolution-index.js";
import {
  isNativeServerFunctionTargetV1,
  nativeDataEvidenceV1,
  nativeServerCallTargetsV1,
  nativeServerOrDataCallsAtV1,
  nativeQuerySourceModulesV1,
  nativeTargetModuleV1,
  nativeTargetModulesAtV1,
} from "./native-owner-evidence.js";
import {
  AcceptedFactRetentionRefusal,
  agentPositionedPreparedDiagnosticsV1,
  retainedFileRouteInventoryV1,
  candidatePositionedDiagnosticsV1,
  createColdProjectRevisionPreparer,
  emptyNativeReconciliationWork,
  mergeColdDerivationWork,
  mergeColdStyleWork,
  nativeFactsViewOfV1,
  retainedProjectSelectsStyleV1,
  retainedInvalidationScheduleV1,
  projectFactAnalysisSnapshotV1,
  prepareProjectFactAnalysisSnapshotV1,
  projectAnalysisCacheOfV1,
  retainedCurrentOwnerFactsV1,
  retainedDeclaredRouteProjectionV1,
  ownerFactSnapshotV1,
  withOwnerOutputsV1,
  type OwnerCompleteFactsV1,
  type ColdAcceptedFactSnapshot,
  type ColdFactSnapshot,
  type ColdFactDiagnostic,
  type RepairedColdFactDiagnostic,
  type ColdFactProvider,
  type ColdPreparationAttempt,
  type ColdPreparedRevision,
  type ColdProjectRevisionPreparer,
  type ColdReconciliationRepair,
  type DerivationBasisOutcomeV1,
  isRestoredNormalizationFactsV1,
  type DerivationWorkReport,
  type NormalizationRestoreLoaderV1,
} from "./project-revision-preparer.js";
import { projectNormalizationSnapshotV1 } from "./project-normalization-restore.js";
import { serverAnalysisRetentionsOfV1 } from "./server-analysis-retention.js";
import {
  installedMeasurementStartNs,
  publishInstalledMeasurement,
} from "./installed-measurement.js";
import { createProjectReleaseUpgradePreparer } from "./project-release-upgrade.js";
import type {
  ProjectAnalysisSnapshotStoreV2,
  ProjectAnalysisSnapshotV2,
} from "./project-analysis-snapshot-v2.js";
import {
  acceptedArtifactAuthorityIdsV1,
  decodeProjectSnapshotV3,
  encodeProjectSnapshotV3,
  preparedRevisionV3,
} from "./project-revision-codecs.js";
import { factAuthoredSiteRosterV1 } from "./authored-site-occurrences.js";
import {
  mintVerifiedAcceptedAuthoredSiteAttemptV1,
  type VerifiedAcceptedAuthoredSiteAttemptV1,
} from "./accepted-authored-site-attempt.js";
import {
  clientRevisionCompileUnitsV1,
  clientRevisionAttachmentSupportV1,
  acceptClientRevisionAcceptedModuleV1,
  clientRevisionEntryCarrierV1,
  clientRevisionInstalledLibraryIdOfV1,
  clientRevisionLibraryLinkV1,
  clientRevisionPreferredModuleV1,
  clientRevisionApplicationClientV1,
  clientRevisionApplicationTransitionV1,
  type ClientRevisionClaimOwnerV1,
  type CurrentClientCompilerFactsV1,
} from "./client-revision-core.js";
import type {
  AcceptedArtifactAuthorityIdsV1,
  AcceptedProjectRevisionV3,
  ColdReason,
  PreparedRevisionV3,
  ProjectSnapshotV3,
  ProspectiveAcceptedOccurrenceProjectionV2,
} from "./project-revision-values.js";
import {
  emptyProjectInstalledCheckerWorkV1,
  exactProjectInstalledCheckerRosterV1,
  mergeProjectInstalledCheckerWorkV1,
  requireSelectedProjectInstalledCheckerEcosystemV1,
  systemDiagnostic as checkerFaultDiagnostic,
  type InstalledCheckerEarlyCheckV1,
  type ProjectInstalledCheckerBackendFactoryV1,
  type ProjectInstalledCheckerBackendSelectorV1,
  type ProjectInstalledCheckerRosterSelectionV1,
  type ProjectInstalledCheckerVerdictProviderV1,
  type ProjectInstalledCheckerWorkV1,
} from "./project-installed-checker-verdict.js";
import {
  refuseUnresolvedProjectImportV1,
  type ProjectExecutableProjectionV1,
} from "./project-executable-projection.js";
import type { NativeOptimisticSourceTargetsV1 } from "./native-optimistic-template-census.js";
import { createProjectInstalledCheckerVerdictProviderV1 } from "./project-installed-checker-verdict.js";
import {
  prepareProjectAdmissionPolicyFactsV1,
  type PreparedProjectAdmissionPolicyFactsV1,
  type ProjectAdmissionPolicyFactProjectionEventV1,
  type ProjectAdmissionPolicyFactProjectionWorkV1,
} from "./project-admission-policy-facts.js";
import {
  restoreServerModuleEmissionsV1,
  restoreServerRouteMetadataV1,
  serverArtifactUiOwnerPieceRowsV1,
  serverModuleEmissionUnitsV1,
  serverRouteMetadataRowsV1,
  type ServerModuleEmissionRestoreV1,
  type ServerRouteMetadataRestoreV1,
} from "./publish.js";
import {
  isAuthenticServerOperationClaimOwnerV1,
  restoreServerArtifactPiecesV1,
  serverArtifactSnapshotPiecesV1,
  serverOperationRetainedNativeSolidDataOperationsV1,
  type ServerArtifactPieceRestoreV1,
} from "./server-operation-artifact.js";
import { nativeRouteLevelFactsV1, nativeRouterTableCallV1 } from "./native-solid-data-artifact.js";
import { restoreUiOwnerPiecesV1, type UiOwnerPieceRestoreV1 } from "./ui-plan-emission.js";

/** Raw facts completed with their owner outputs (`withOwnerOutputsV1`). */
export type CompleteColdFactsV1 = OwnerCompleteFactsV1;

/**
 * The client NF record (units and record) prepared once, cold, by the compile
 * these complete facts' client owner came from. Undefined when no module is interpreted.
 */
export function applicationClientOfFactsV1(
  facts: OwnerCompleteFactsV1,
): import("@karst/nf-interpreter").PreparedNfRecord | undefined {
  return clientRevisionApplicationClientV1(facts.ownerOutputs.client);
}

/**
 * The installed library the image compiled from these facts binds `specifier` to, with its
 * barrel table; undefined for a specifier its library link does not serve.
 */
export function installedLibraryIdOfFactsV1(facts: OwnerCompleteFactsV1): InstalledLibraryIdOf {
  return clientRevisionInstalledLibraryIdOfV1(facts.ownerOutputs.client);
}

/** The library link these facts' installed library ids resolve through, with its closure. */
export function libraryLinkOfFactsV1(facts: OwnerCompleteFactsV1) {
  return clientRevisionLibraryLinkV1(facts.ownerOutputs.client);
}

/** The client and server artifact authority ids of the owners these complete facts hold. */
export function artifactAuthorityIdsOfFactsV1(
  facts: OwnerCompleteFactsV1,
): AcceptedArtifactAuthorityIdsV1 {
  return acceptedArtifactAuthorityIdsV1(facts.ownerOutputs);
}

/** The file-page inventory these facts' preparation retained (`routing.pages: "files"`), else undefined. */
export function filePageInventoryOfFactsV1(facts: OwnerCompleteFactsV1) {
  return facts.admissionConfiguration.routing?.pages === "files"
    ? retainedFileRouteInventoryV1(facts)?.inventory
    : undefined;
}

/**
 * The authored Router table these facts' server artifact carries: its tree
 * (`nativeSolidDataOperations.router`), each route's component and source module, and its
 * `createRouter` call, as the native data assembly retained them beside it
 * (`nativeRouteLevelFactsV1`, `nativeRouterTableCallV1`); undefined without them, as for file
 * pages or a generated root.
 */
export function nativeRouterTableOfFactsV1(facts: OwnerCompleteFactsV1) {
  const owner = facts.ownerOutputs.server;
  if (!isAuthenticServerOperationClaimOwnerV1(owner)) return undefined;
  const native = serverOperationRetainedNativeSolidDataOperationsV1(owner);
  if (native === undefined) return undefined;
  const levels = nativeRouteLevelFactsV1(native);
  const call = nativeRouterTableCallV1(native);
  return levels === undefined || call === undefined
    ? undefined
    : { router: native.operations.router, levels, call };
}

/** The client entry carrier the compile of these complete facts selected: a route owner before any default export. */
export function clientEntryCarrierOfFactsV1(facts: OwnerCompleteFactsV1): SlotId {
  return clientRevisionEntryCarrierV1(facts.ownerOutputs.client);
}

/**
 * Why an owner pass prepared the complete owner set: an opening or accepted
 * reconstruction, or the affected request's ESM reason. Interpreted code never selects it; its
 * own cold reasons are in `IncrementalPreparationOwnerWorkV1.interpreted`.
 */
export type CompleteOwnerReasonV1 =
  | "opening"
  | "recovery"
  | "ui-placement-absent"
  | "helm-root"
  | "source-maps"
  | "attachment-hooks"
  | "runtime-tracking"
  | "global-rebuild"
  | "ui-relink"
  | "needs-ecosystem"
  | "needs-complete"
  | "relink";

interface IncrementalPreparationOwnerWorkV1 {
  /** The complete owner pass's reason; absent for an affected pass. */
  readonly complete?: CompleteOwnerReasonV1;
  /** The interpreted successor's report per projection; absent without interpreted code. */
  readonly interpreted?: readonly InterpretedPreparationReportV1[];
  readonly sourcePathsRead: number;
  readonly nfOwnersRead: number;
  readonly catalogSitesRead: number;
  readonly completeSourceRostersScanned: number;
  readonly completeNfRostersScanned: number;
  readonly completeCatalogRostersScanned: number;
  readonly producerIndexReads: number;
  readonly producerIndexWrites: number;
  readonly producerCompiles: number;
  readonly producerEmits: number;
}

export type ColdPreparationOwnerAttemptV1 =
  | { readonly kind: "prepared"; readonly owners: ProjectOwnerOutputsV1 }
  | { readonly kind: "cancelled" }
  | { readonly kind: "stale" }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
    };

export interface CurrentOwnerCompilerFactsV1 {
  readonly path: string;
  /** Exact current source/NF/native closure consumed by the owner compiler. */
  readonly client: CurrentClientCompilerFactsV1 | null;
  /**
   * The owner declares or calls server code, calls a Router-native export, or has query or Router
   * action use sites (`nativeServerOrDataCallsAtV1`, `queries`, `routerActions`).
   */
  readonly nativeExecution: boolean;
  /** Modules of the owner's server functions, call edge targets and value-use targets. */
  readonly nativeTargetPaths: readonly string[];
  readonly queries: ColdFactSnapshot["queries"];
  readonly routerActions: ColdFactSnapshot["routerActions"];
}

/**
 * Immutable compiler preparation for one exact fact snapshot. It retains every
 * analysis, placement and generated-import decision emission consumes; producing
 * it performs no CSS compilation, executable emission, bundling or server
 * artifact generation. The provider that minted it authenticates it at `emit`.
 */
export interface PreparedOwnerCompilerInputsV1 {
  /** Exact fact snapshot object this preparation consumed. */
  readonly facts: ColdAcceptedFactSnapshot["facts"];
  /** Complete owner construction, or an addressed successor over retained outputs. */
  readonly scope: "complete" | "affected";
  /** Why a complete scope was chosen. */
  readonly completeReason?: CompleteOwnerReasonV1;
  /** Exact sorted client ecosystem roster emission requests; empty means no bundle. */
  readonly requestedEcosystemSpecifiers: readonly string[];
  /**
   * Current executable projection (compile witness, census, placement) derived
   * by this preparation; null when every native owner is retained.
   */
  readonly executable: ProjectExecutableProjectionV1 | null;
}

export type ColdPreparationOwnerCompileAttemptV1 =
  | { readonly kind: "prepared"; readonly prepared: PreparedOwnerCompilerInputsV1 }
  | { readonly kind: "cancelled" }
  | { readonly kind: "stale" }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
    };

/**
 * Two-phase execution owners. Compiler preparation runs before the checker
 * verdict; emission may overlap the check, but its outputs remain private until it succeeds.
 * The owners' constructors retain the provenance checked later by `checkOwnerOutputsV1`.
 */
export interface ColdPreparationOwnerProviderV1 {
  prepare(
    facts: ColdAcceptedFactSnapshot["facts"],
    signal: AbortSignal,
    observe?: (event: ProjectOwnerWorkEventV1) => void,
  ): Promise<ColdPreparationOwnerCompileAttemptV1>;
  /**
   * Prepare the owner set for one exact durable accepted occurrence. The
   * accepted record, when supplied, selects the durable delivery shape the
   * reconstruction must reproduce (for example, a UI plan carrier).
   */
  prepareAccepted(
    facts: ColdAcceptedFactSnapshot["facts"],
    acceptedHead: FinalProjectHeadRefV2,
    signal: AbortSignal,
    observe?: (event: ProjectOwnerWorkEventV1) => void,
    accepted?: AcceptedProjectRevisionV3,
    /**
     * A restart restore attempt's guard: checks whose inputs it proves equal to the accepted
     * preparation's are skipped (`ClientRestoreGuardV1`).
     */
    restoreGuard?: ClientRestoreGuardV1,
    /**
     * The restart snapshot's server-analysis frame, which replaces the attempt's server analysis
     * under `restoreGuard`; a frame the provider cannot use it reports and derives instead.
     */
    restoredFrame?: RestoredServerAnalysisFrameInputV1,
  ): Promise<ColdPreparationOwnerCompileAttemptV1>;
  /**
   * The server-analysis frame of the accepted revision at `acceptedHead`, for the restart snapshot.
   * It runs at a frame flush, when no preparation is running, and reuses the retained contributions
   * and the placement analyses `client` holds for `facts`.
   */
  serverAnalysisFrameSnapshot?(
    facts: ColdAcceptedFactSnapshot["facts"],
    acceptedHead: FinalProjectHeadRefV2,
    client: ClientRevisionClaimOwnerV1,
  ): Promise<Uint8Array>;
  /** The modules whose restored server-analysis parts still derive at their first read. */
  lazyServerAnalysisModules?(): readonly string[];
  /** Derive one such module's parts, as their first read would. */
  materializeServerAnalysisModule?(path: string): void;
  /**
   * Prepare the current project-level producer inputs from the retained
   * outputs and the scheduler's exact successor closure. Full-build decisions
   * resolve here, before any emission.
   */
  prepareAffected?(
    request: Readonly<{
      /**
       * The derivation basis: the accepted revision's facts and owner outputs, or a clean
       * candidate's at the same accepted revision (chained call preparation).
       */
      beforeFacts: ColdAcceptedFactSnapshot["facts"];
      before: ProjectOwnerOutputsV1;
      /**
       * The accepted revision's, when the derivation basis is a candidate: the record predecessor
       * of the transition outputs (the authored-site transition, the catalog relation, the
       * interpreted transition). Absent, the derivation basis is the accepted revision.
       */
      record?: Readonly<{
        normalizedProjectRevisionId: string;
        client: ProjectOwnerOutputsV1["client"];
      }>;
      /** The changed paths from `beforeFacts`; absent, the prospective impact's. */
      changedPaths?: readonly string[];
      /** The preparation audit's shadow: it neither reads nor writes the interpreted unit store. */
      audit?: true;
      prospective: ColdAcceptedFactSnapshot["facts"];
      /** Final retained source proof, supplied before compiler preparation. */
      authoredSiteTransition?: ColdPreparedRevision["authoredSites"];
      catalogEvidence?: ColdPreparedRevision["catalogEvidence"];
      affectedPaths: readonly string[];
      /**
       * The preparer's work items with their reasons (`retainedInvalidationScheduleV1`): they
       * drive the interpreted successor's cutoff loop. Absent (a direct caller), every affected
       * path counts as its own source change.
       */
      workItems?: readonly InvalidationWorkItemV1[];
      /**
       * A relink successor (no source change): the client owners are emitted again by the current
       * ecosystem builder, with the predecessor's retained server parts reused by their keys.
       */
      relink?: true;
      /** True exactly when current entry selection names another authored slot. */
      currentEntryChanged: boolean;
      /** Current addressed-inventory/native facts addressed to the exact affected source owners. */
      currentCompilerFacts: readonly CurrentOwnerCompilerFactsV1[];
      observe: (event: ProjectOwnerWorkEventV1) => void;
    }>,
    signal: AbortSignal,
  ): Promise<ColdPreparationOwnerCompileAttemptV1>;
  /**
   * Emit every owner output from inputs this provider prepared from exactly `facts`.
   * Restored compile outputs replace compiling a job with the same input, and restored server
   * module emissions replace emitting those modules; the caller checks the resulting client and
   * server artifacts.
   */
  emit(
    facts: ColdAcceptedFactSnapshot["facts"],
    prepared: PreparedOwnerCompilerInputsV1,
    signal: AbortSignal,
    observe?: (event: ProjectOwnerWorkEventV1) => void,
    restored?: OwnerEmissionRestoreV1,
  ): Promise<ColdPreparationOwnerAttemptV1>;
}

/** A restart snapshot's server-analysis frame, offered to one restore attempt under its guard. */
export interface RestoredServerAnalysisFrameInputV1 {
  readonly bytes: Uint8Array;
  /** The stored frame is malformed: the attempt derived the analysis instead. */
  rejected(): void;
}

/** Restart snapshot outputs a complete owner emission takes instead of producing them. */
export interface OwnerEmissionRestoreV1 {
  readonly compileJobs?: ClientCompileJobRestoreV1;
  readonly serverEmissions?: ServerModuleEmissionRestoreV1;
  /** The accepted server artifact's module pieces, used under `guard`. */
  readonly serverPieces?: ServerArtifactPieceRestoreV1;
  /** The accepted server artifact's route metadata, used under `guard`. */
  readonly serverRoutes?: ServerRouteMetadataRestoreV1;
  /** The accepted UI plan's owner pieces, used under `guard`. */
  readonly uiOwnerPieces?: UiOwnerPieceRestoreV1;
  /**
   * The attempt's guard; the caller compares the resulting artifacts with the accepted ones.
   * Absent, nothing is skipped and no stored matcher is used.
   */
  readonly guard?: ClientRestoreGuardV1;
  /**
   * The accepted record's server artifact id, read only under `guard`: a server artifact encoding
   * to it skips admission.
   */
  readonly accepted?: Pick<AcceptedArtifactAuthorityIdsV1, "serverArtifactAuthorityId">;
}

export type ColdPreparationStyleMaterialAttemptV1 =
  | { readonly kind: "loaded"; readonly material: AcceptedColdStyleMaterialV1 }
  | { readonly kind: "unselected" }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
    }
  | { readonly kind: "stale" | "cancelled" };

/** History-owned authority needed to reconstruct each exact accepted role. */
export interface ColdPreparationRecoveryAuthorityV1 {
  loadStyle(
    accepted: AcceptedProjectRevisionV3,
    signal: AbortSignal,
  ): Promise<ColdPreparationStyleMaterialAttemptV1>;
}

type RefreshProjectSnapshotRepairV1 = Readonly<{
  kind: "refresh-project-snapshot";
}>;

export type PreparationOutcome =
  | { readonly kind: "prepared"; readonly revision: PreparedRevisionV3 }
  | {
      readonly kind: "normalized-source-noop";
      readonly snapshot: ProjectSnapshotV3;
      readonly rewrittenPaths?: ColdPreparedRevision["rewrittenPaths"];
    }
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
      /**
       * Asked for (`prepare`'s `keepRefused`): the refused candidate kept as a derivation basis,
       * pending like a prepared one, with its handoff (`preparedHandoff`: policy facts and bound
       * style) but no checker candidate, so it never commits.
       */
      readonly basis?: PreparedRevisionV3;
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
      readonly repairs: readonly ColdReconciliationRepair[];
    }
  | { readonly kind: "stale"; readonly repair: RefreshProjectSnapshotRepairV1 }
  | { readonly kind: "cold-required"; readonly reason: ColdReason }
  | { readonly kind: "cancelled" };

export interface PreparationAttempt {
  readonly outcome: PreparationOutcome;
  readonly work: ProjectPreparationWorkReportV1;
}

export type RecoveredFactBasis =
  | {
      readonly kind: "accepted-revision";
      readonly acceptedFacts: ProjectFactSnapshotRefV1;
    }
  | {
      readonly kind: "native-reconciliation";
      readonly acceptedFacts: ProjectFactSnapshotRefV1;
      readonly acknowledgedContentFacts: ProjectFactSnapshotRefV1;
    };

export interface ProjectFactSnapshotRefV1 {
  readonly projectFactSnapshotId: `b3:${string}`;
  readonly derivationContextId: `dc1_b3:${string}`;
}

export type RecoveryOutcome =
  | { readonly kind: "recovered"; readonly facts: RecoveredFactBasis }
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
    }
  | { readonly kind: "stale"; readonly repair: RefreshProjectSnapshotRepairV1 }
  | { readonly kind: "cancelled" };

export interface RecoveryAttempt {
  readonly outcome: RecoveryOutcome;
  readonly work: ProjectPreparationWorkReportV1;
}

type PreparationStage =
  | "fact-derivation"
  | "owner-preparation"
  | "checker-selection"
  | "checker-verdict"
  | "checker-recheck"
  | "style-preparation"
  | "server-client-emission"
  | "catalog-completion"
  | "revision-binding";
type PreparationTimings = ReturnType<typeof projectStageTimings<PreparationStage>>;

export type ProjectPreparationWorkReportV1 = DerivationWorkReport &
  Readonly<{
    /**
     * Outer preparation stages; the checker verdict may overlap owner preparation, style and
     * emission. Nested details are separate.
     */
    stageDurationsMs?: Readonly<Partial<Record<PreparationStage, number>>>;
    incrementalStyle?: WarmStyleWork;
    /** Observed producer work in cold and warm attempts, including terminal failures. */
    incrementalOwners?: IncrementalPreparationOwnerWorkV1;
    installedChecker?: ProjectInstalledCheckerWorkV1;
    policyFacts?: ProjectAdmissionPolicyFactProjectionWorkV1;
  }>;

export interface ProjectRevisionPreparer {
  /**
   * `basis`: a pending prepared revision of this preparer, the derivation basis of a later
   * preparation of its call (`chained-call-preparation.md` §2.4). A successor derived from it
   * checks on its checker candidate (§2.5), which it supersedes; any other preparation abandons
   * that candidate. It keeps its fact lease and owner outputs until it is settled, which then only
   * releases it. `keepRefused`: a candidate only the checker refuses, its emission complete, is
   * completed as a prepared one (policy facts, style binding, handoff) and kept as such a basis
   * (the refused outcome's `basis`), with no checker candidate.
   */
  prepare(
    request: PreparationRequest,
    signal: AbortSignal,
    templateFill?: ProjectOperationsDerivationV1,
    basis?: PreparedRevisionV3,
    keepRefused?: boolean,
  ): Promise<PreparationAttempt>;
  recover(basis: RecoveryBasis, reason: ColdReason, signal: AbortSignal): Promise<RecoveryAttempt>;
}

/** Exact package-private material consumed after a prepared outcome. */
export interface PreparedRevisionHandoffV1 {
  /** Explicit release upgrade: delivery takes its predecessor from the retained release plan. */
  readonly fullSuccessorCensus?: true;
  readonly revision: PreparedRevisionV3;
  readonly facts: CompleteColdFactsV1;
  /**
   * Exact recovered predecessor facts: delivery materializes the predecessor client publication
   * from their owner outputs, previews compare against them, and the gate proves the successor.
   */
  readonly acceptedFacts?: CompleteColdFactsV1;
  readonly correspondence: ColdPreparedRevision["correspondence"];
  /** Private authored-site authority; history installs this instead of the V1 field. */
  readonly authoredSites?: ColdPreparedRevision["authoredSites"];
  readonly catalogEvidence?: ColdPreparedRevision["catalogEvidence"];
  /** Paths whose candidate bytes differ from the change's own bytes. */
  readonly rewrittenPaths?: ColdPreparedRevision["rewrittenPaths"];
  /** Immutable authenticated semantic projection consumed by admission policy. */
  readonly policy: PreparedProjectAdmissionPolicyFactsV1;
  readonly style: PreparedColdStyleV1 | null;
  readonly nativeContent?: Readonly<{
    workspace: import("./project-preparation-foundation.js").WorkspaceRevisionRefV2;
    disposition: "exact-captured" | "install-required";
  }>;
}

export interface PrivatePreparationSettlementV1 {
  settle(
    prepared: PreparedRevisionV3,
    result:
      | {
          readonly kind: "committed";
          readonly preparedRevisionId: PreparedRevisionV3["preparedId"];
          readonly acceptedRevisionId: `apr2_b3:${string}`;
        }
      | {
          readonly kind: "not-committed";
          readonly preparedRevisionId: PreparedRevisionV3["preparedId"];
        },
  ): Promise<
    | {
        readonly kind: "settled" | "already-settled" | "absent";
        readonly work: ProjectInstalledCheckerWorkV1;
      }
    | {
        readonly kind: "held";
        readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
        readonly work: ProjectInstalledCheckerWorkV1;
      }
  >;
  /**
   * Keep an unsettled prepared candidate the gate refused as a derivation basis: its checker
   * candidate is abandoned, so its successors check from the accepted revision, and it never
   * commits. False when it is absent or settled; it is then not kept.
   */
  keepAsBasis(prepared: PreparedRevisionV3): Promise<boolean>;
}

type AcceptedProjectInspectionBasisV1 = Pick<
  CompleteColdFactsV1,
  "derived" | "source" | "normalized" | "admissionConfiguration"
> & {
  /**
   * The accepted file-page structure under `routing.pages: "files"` with file-route ids in
   * `projectScope`, the structure the accepted image binds; else undefined.
   */
  readonly filePages: (projectScope: string) => NativeFileRoutePagesV1 | undefined;
};

type AcceptedProjectInspectionAttemptV1 =
  | {
      readonly kind: "available";
      readonly snapshot: ProjectSnapshotV3;
      readonly basis: AcceptedProjectInspectionBasisV1;
    }
  | { readonly kind: "stale" }
  | { readonly kind: "cold-required"; readonly reason: "accepted-facts-missing" };

/**
 * One open of the installed checker over the recovered accepted revision: it adopts the revision's
 * recorded verdict and runs no check. `none`: nothing to do (the checker retains the accepted
 * revision, nothing was kept, or a preparation holds the checker and opens it itself if it needs
 * to).
 */
export type AcceptedCheckerOpenV1 = Readonly<{
  kind: "opened" | "none" | "held" | "cancelled";
  work: ProjectInstalledCheckerWorkV1;
  diagnostics?: readonly RepairedColdFactDiagnostic[];
}>;

/**
 * What one analysis snapshot flush did. `skipped` built no snapshot: nothing is accepted, or the
 * accepted revision's facts are not retained. `failed` is a build or write error, which a flush
 * never throws, since the snapshot is disposable.
 */
export type AnalysisSnapshotFlushV1 =
  | Readonly<{ kind: "written" | "unchanged" | "stale" | "failed" | "no-store" }>
  | Readonly<{ kind: "skipped"; reason: "no-accepted" | "facts-missing" }>;

export interface ProjectRevisionPreparerCompositionV1 {
  readonly preparer: ProjectRevisionPreparer;
  readonly settlement: PrivatePreparationSettlementV1;
  preparedHandoff(prepared: PreparedRevisionV3): PreparedRevisionHandoffV1 | undefined;
  authoredSiteAttempt(
    prepared: PreparedRevisionV3,
    occurrence: ProspectiveAcceptedOccurrenceProjectionV2,
  ): VerifiedAcceptedAuthoredSiteAttemptV1 | undefined;
  acceptedInspection(snapshot: ProjectSnapshotV3): AcceptedProjectInspectionAttemptV1;
  /** The derived files of a draft outside a commit, or null; see the core's entry. */
  draftDerivedFiles: ColdProjectRevisionPreparer["draftDerivedFiles"];
  /**
   * Finish the last commit's fact retention: what the accepted revision's facts displaced is
   * unpinned and forgotten. The host calls it once that revision is served; the next preparation,
   * recovery or draft read runs it first if it has not run.
   */
  settleAcceptedRetention(): void;
  /**
   * Attachment support of the current accepted revision when it has attachment hooks on, else
   * undefined: this process retains facts for no earlier revision. Answered from commit on, before
   * the revision's settlement retains its facts. Each declaration is answered by its executor's
   * provider.
   */
  acceptedAttachmentSupport(accepted: AcceptedProjectRevisionV3): AttachmentSupportV1 | undefined;
  /** Write the current accepted revision's restart snapshot now, with its frame. */
  flushAnalysisSnapshot(): Promise<AnalysisSnapshotFlushV1>;
  /**
   * Mark a write in progress until the returned release runs: the snapshot's timed flushes wait
   * for it, as for a preparation. Releasing twice releases once.
   */
  holdAnalysisSnapshot(): () => void;
  /**
   * Open the checker over the inputs recovery kept: install the accepted revision and adopt its
   * recorded verdict without a check, then settle. Holds at most one open in flight; a second
   * caller joins it.
   */
  openAcceptedChecker(signal: AbortSignal): Promise<AcceptedCheckerOpenV1>;
  /**
   * Derive the server-analysis parts a restore left to their first read, over the accepted
   * revision's frozen values, yielding between modules. `none` when no part is left: a fresh project
   * or a rejected restore adopted none. `cancelled` on abort or once the accepted revision moved; an
   * edit in flight reads what is done and derives the rest once.
   */
  materializeServerAnalysisParts(signal: AbortSignal): Promise<ServerAnalysisMaterializationV1>;
}

interface ServerAnalysisMaterializationV1 {
  readonly kind: "none" | "completed" | "cancelled";
  readonly diagnostics?: readonly unknown[];
}

/** Analysis snapshot writer timing: after acceptances are quiet, and at most this long after the first. */
const ANALYSIS_SNAPSHOT_QUIET_MS = 1_000;
const ANALYSIS_SNAPSHOT_CAP_MS = 30_000;

/** Why a timed analysis snapshot flush runs: a quiet period, the cap, or the cap's idle catch-up. */
export type AnalysisSnapshotTriggerV1 = "quiet" | "cap" | "idle";

export interface AnalysisSnapshotScheduleV1 {
  /** An accepted revision awaits its snapshot: arm the quiet period, and the cap if unarmed. */
  schedule(): void;
  /** A flush starts: it covers the pending revision; one with the frame also covers the cap. */
  flushing(withFrame: boolean): void;
  beginPreparation(): void;
  endPreparation(): void;
  /** A write in progress until the returned release runs; releasing twice releases once. */
  hold(): () => void;
  /** Preparations in progress. */
  preparing(): number;
}

/**
 * When the restart snapshot's timed flushes run. A flush runs on the main thread, so it waits for
 * idle: no preparation and no write in progress (`hold`, from a write's assessment through its
 * commit, including the operations phase before its preparation). The quiet period restarts when
 * the last of them ends, and a cap that falls during one flushes (`idle`) when it ends. A write
 * holds only while its body runs, and the host runs bodies one at a time, so a cap's flush runs
 * when the running write ends, before a queued one starts. The quiet
 * flush follows every accepted edit and leaves out the server-analysis frame, which costs a
 * projection and a whole-frame rewrite; the cap stays armed across it, so edits take a frame at
 * most once per cap, and the requested flush of a clean close takes one for the head it closes on.
 */
export function createAnalysisSnapshotScheduleV1(input: {
  readonly flush: (trigger: AnalysisSnapshotTriggerV1) => void;
}): AnalysisSnapshotScheduleV1 {
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  let snapshotPending = false;
  let flushWhenIdle = false;
  let preparing = 0;
  let writing = 0;
  const idle = (): boolean => preparing === 0 && writing === 0;
  const stopQuiet = (): void => {
    clearTimeout(quietTimer);
    quietTimer = undefined;
  };
  const armQuietTimer = (): void => {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      quietTimer = undefined;
      // A busy period re-arms it when it ends (`endWork`).
      if (idle()) input.flush("quiet");
    }, ANALYSIS_SNAPSHOT_QUIET_MS);
    quietTimer.unref?.();
  };
  const capReached = (): void => {
    capTimer = undefined;
    if (!idle()) flushWhenIdle = true;
    else input.flush("cap");
  };
  const endWork = (): void => {
    if (!idle()) return;
    if (flushWhenIdle) input.flush("idle");
    else if (snapshotPending) armQuietTimer();
  };
  return Object.freeze({
    schedule() {
      snapshotPending = true;
      armQuietTimer();
      if (capTimer === undefined) {
        capTimer = setTimeout(capReached, ANALYSIS_SNAPSHOT_CAP_MS);
        capTimer.unref?.();
      }
    },
    flushing(withFrame: boolean) {
      stopQuiet();
      snapshotPending = false;
      if (withFrame) {
        clearTimeout(capTimer);
        capTimer = undefined;
        flushWhenIdle = false;
      }
    },
    beginPreparation() {
      preparing += 1;
      stopQuiet();
    },
    endPreparation() {
      preparing -= 1;
      endWork();
    },
    hold() {
      writing += 1;
      stopQuiet();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        writing -= 1;
        endWork();
      };
    },
    preparing: () => preparing,
  });
}

const REFRESH = Object.freeze({ kind: "refresh-project-snapshot" as const });
const EMPTY_PHASES = Object.freeze({
  "basis-validation": 0,
  "content-projection": 0,
  parse: 0,
  "dependency-closure": 0,
  normalization: 0,
  "correspondence-impact": 0,
  "use-sites": 0,
  "style-evidence": 0,
  "style-candidates": 0,
  "style-compile": 0,
  "prepared-revision": 0,
});

function incrementalOwnerWorkV1(facts?: ColdAcceptedFactSnapshot["facts"]): {
  readonly work: IncrementalPreparationOwnerWorkV1;
  readonly observe: (event: ProjectOwnerWorkEventV1) => void;
  readonly add: (work: IncrementalPreparationOwnerWorkV1 | undefined) => void;
  readonly complete: (reason: CompleteOwnerReasonV1 | undefined) => void;
} {
  let complete: CompleteOwnerReasonV1 | undefined;
  const added: InterpretedPreparationReportV1[] = [];
  const counts = {
    sourcePathsRead: 0,
    nfOwnersRead: 0,
    catalogSitesRead: 0,
    completeSourceRostersScanned: 0,
    completeNfRostersScanned: 0,
    completeCatalogRostersScanned: 0,
    producerIndexReads: 0,
    producerIndexWrites: 0,
    producerCompiles: 0,
    producerEmits: 0,
  };
  return {
    get work() {
      // The interpreted reports are complete once emission prepared the server projection.
      const interpreted = [
        ...added,
        ...(facts === undefined ? [] : (retainedInterpretedReportsV1(facts) ?? [])),
      ];
      return Object.freeze({
        ...(complete === undefined ? {} : { complete }),
        ...(interpreted.length === 0 ? {} : { interpreted: Object.freeze(interpreted) }),
        ...counts,
      });
    },
    add(work) {
      if (work === undefined) return;
      for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
        counts[key] += work[key];
      }
      added.push(...(work.interpreted ?? []));
    },
    complete(reason) {
      complete = reason;
    },
    observe(event) {
      if (event.kind === "source-path") counts.sourcePathsRead += 1;
      else if (event.kind === "nf-owner") counts.nfOwnersRead += 1;
      else if (event.kind === "catalog-site") counts.catalogSitesRead += 1;
      else if (event.kind === "producer-index-read") counts.producerIndexReads += 1;
      else if (event.kind === "producer-index-write") counts.producerIndexWrites += 1;
      else if (event.kind === "producer-compile") counts.producerCompiles += 1;
      else if (event.kind === "producer-emit") counts.producerEmits += 1;
      else if (event.kind === "complete-roster") {
        if (event.roster === "source") counts.completeSourceRostersScanned += 1;
        else if (event.roster === "nf") counts.completeNfRostersScanned += 1;
        else counts.completeCatalogRostersScanned += 1;
      }
    },
  };
}

interface CurrentClientEntryCandidateV1 {
  readonly path: string;
  readonly local: string | undefined;
  readonly kind: string;
  readonly defaultExport: boolean;
  readonly exported: boolean;
}

function currentClientEntryCandidatesV1(
  facts: ColdFactSnapshot,
  path: string,
  observe: (path: string) => void,
): readonly CurrentClientEntryCandidateV1[] {
  const current = retainedCurrentOwnerFactsV1(facts, path, observe);
  const file = current?.normalizedFile;
  if (current === undefined || file === null || file === undefined) return Object.freeze([]);
  return Object.freeze([
    ...moduleStatements(file.nf).flatMap((declaration) =>
      declaration.kind !== "ComponentDecl" && declaration.defaultExport !== true
        ? []
        : [
            Object.freeze({
              path,
              // Only a ComponentDecl or a FuncDecl carries `defaultExport` (validateNode).
              local: ComponentDecl.is(declaration)
                ? ComponentDecl.name(declaration)
                : FuncDecl.is(declaration)
                  ? FuncDecl.name(declaration)
                  : undefined,
              kind: declaration.kind,
              defaultExport: declaration.defaultExport === true,
              exported: declaration.exported === true,
            }),
          ],
    ),
  ]);
}

function sameCurrentClientEntryCandidatesV1(
  left: readonly CurrentClientEntryCandidateV1[],
  right: readonly CurrentClientEntryCandidateV1[],
): boolean {
  return (
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        row.path === other.path &&
        row.local === other.local &&
        row.kind === other.kind &&
        row.defaultExport === other.defaultExport &&
        row.exported === other.exported
      );
    })
  );
}

function retainedAuthoredClientEntryV1(before: ClientRevisionClaimOwnerV1): SlotId {
  const retained = clientRevisionEntryCarrierV1(before);
  if (retained.slice(0, retained.lastIndexOf("#")) !== before.entryPath) {
    throw new TypeError("retained client entry carrier path mismatch");
  }
  return retained;
}

/** Current authored entry and exact extra owner paths required by an entry transition. */
export function currentClientEntrySelectionV1(
  beforeFacts: ColdFactSnapshot,
  facts: ColdFactSnapshot,
  affectedPaths: readonly string[],
  before: ClientRevisionClaimOwnerV1,
  observe: (path: string) => void,
): Readonly<{ entry: SlotId; affectedPaths: readonly string[]; changed: boolean }> {
  const retainedEntry = retainedAuthoredClientEntryV1(before);
  const candidatesChanged = affectedPaths.some(
    (path) =>
      !sameCurrentClientEntryCandidatesV1(
        currentClientEntryCandidatesV1(beforeFacts, path, observe),
        currentClientEntryCandidatesV1(facts, path, observe),
      ),
  );
  if (!candidatesChanged) {
    return Object.freeze({ entry: retainedEntry, affectedPaths, changed: false });
  }
  const currentFiles = facts.derived.files.map((file) => {
    const current = retainedCurrentOwnerFactsV1(facts, file.path, observe);
    if (
      current?.source === null ||
      current?.source === undefined ||
      current.normalizedFile === null
    ) {
      throw new TypeError(`current client entry source is unavailable at ${file.path}`);
    }
    return current;
  });
  const files = Object.freeze(currentFiles.map((current) => current.normalizedFile!));
  const project = Object.freeze({
    files,
    autofixCount: 0,
    rewrites: Object.freeze([]),
    classDegrades: Object.freeze([]),
  });
  const entry = resolveClientEntry(
    project,
    clientRevisionPreferredModuleV1(before),
    facts.admissionConfiguration.routing,
  ).slot;
  return Object.freeze({
    entry,
    changed: entry !== retainedEntry,
    affectedPaths:
      entry === retainedEntry
        ? affectedPaths
        : Object.freeze(
            [
              ...new Set([
                ...affectedPaths,
                before.entryPath,
                entry.slice(0, entry.lastIndexOf("#")),
              ]),
            ].sort(canonicalBytewiseCompare),
          ),
  });
}

export function currentOwnerCompilerFactsV1(
  facts: ColdFactSnapshot,
  paths: readonly string[],
  entry: SlotId,
  observe: (path: string) => void,
): readonly CurrentOwnerCompilerFactsV1[] {
  const view = nativeFactsViewOfV1(facts);
  // An authored Router declaration (the file-pages root or a `createRouter` table) is a component
  // its importers render.
  const inventory =
    facts.admissionConfiguration.routing?.pages === "files"
      ? retainedFileRouteInventoryV1(facts)?.inventory
      : undefined;
  const declared = retainedDeclaredRouteProjectionV1(facts);
  const authoredRouterSlot =
    declared === undefined
      ? inventory === undefined
        ? undefined
        : nativeFileRoutesOwnerV1(view, inventory, "")?.routerSlot
      : nativeRouteAuthoredRouterSlotV1(declared.owner);
  // The modules a Router declaration's tree reads: each page under file pages; under a
  // `createRouter` table, the modules of its rows and of what they name (components, preloads).
  const routeModules =
    authoredRouterSlot === undefined
      ? []
      : inventory !== undefined
        ? inventory.pages.map((page) => page.file)
        : (declared?.rows ?? []).flatMap((route) => {
            if (!("modulePath" in route)) return [];
            const row = route.row;
            return [
              route.modulePath,
              ...(row.kind !== "route"
                ? []
                : [row.component, row.preload?.target ?? null].flatMap((target) => {
                    const module = target === null ? undefined : nativeTargetModuleV1(target);
                    return module === undefined ? [] : [module];
                  })),
            ];
          });
  const owners = new Map<string, ReturnType<typeof retainedCurrentOwnerFactsV1>>();
  const ownerAt = (path: string) => {
    if (!owners.has(path)) owners.set(path, retainedCurrentOwnerFactsV1(facts, path, observe));
    return owners.get(path);
  };
  const projectOf = (files: readonly NormFile[]): NormProject =>
    Object.freeze({
      files: Object.freeze([...files]),
      autofixCount: 0,
      rewrites: Object.freeze([]),
      classDegrades: Object.freeze([]),
    });
  return Object.freeze(
    [...paths].sort(canonicalBytewiseCompare).map((path) => {
      const current = ownerAt(path);
      const serverTargets = current === undefined ? [] : nativeServerCallTargetsV1(view, path);
      const ownerFile = current?.normalizedFile ?? null;
      // A name the target re-exports is grouped under its declaring module, with
      // the specifier normalization routed the owner's import to.
      const pathLookup = { has: (candidate: string) => ownerAt(candidate)?.normalizedFile != null };
      if (ownerFile !== null) refuseUnresolvedProjectImportV1(ownerFile, view, pathLookup);
      const declaringOwner = (targetPath: string, name: string) => {
        const seen = new Set<string>();
        for (
          let owner = ownerAt(targetPath);
          owner?.normalizedFile != null && !seen.has(owner.path);
        ) {
          seen.add(owner.path);
          if (owner.exportDeclarations.has(name)) return owner;
          // NamespaceImportDecl cannot reach here (a namespace import is never re-exported).
          const reExport = moduleStatements(owner.normalizedFile.nf).find(
            (node): node is SplitNodeOf<"ImportDecl"> =>
              ImportDecl.is(node) &&
              node.exported === true &&
              Array.from({ length: ImportDecl.bindingCount(node) }, (_, index) =>
                ImportDecl.bindingImported(node, index),
              ).includes(name),
          );
          const next =
            reExport === undefined ||
            ImportDecl.targetKind(reExport) !== "project" ||
            !pathLookup.has(ImportDecl.target(reExport))
              ? null
              : ImportDecl.target(reExport);
          owner = next === null ? undefined : ownerAt(next);
        }
        return undefined;
      };
      // Rows are keyed as the client compile joins them (`routedSpecifier`): a static value binding
      // under its declaring module's exact relative path, as the manifest spells it
      // (`exactImportSpecifier`), a literal import() under its text. Neither spelling depends on
      // which `.ts`/`.tsx` twins exist, and each names one module.
      const targetGroups = new Map<
        string,
        {
          readonly target: NonNullable<ReturnType<typeof ownerAt>>;
          readonly names: Set<string>;
        }
      >();
      const groupFor = (specifier: string, target: NonNullable<ReturnType<typeof ownerAt>>) => {
        const group = targetGroups.get(specifier) ?? { target, names: new Set<string>() };
        if (group.target !== target) {
          throw Object.assign(
            new Error(
              `project import key ${JSON.stringify(specifier)} of ${path} names ${group.target.path} and ${target.path}`,
            ),
            {
              code: "KST_INTERNAL_FAULT",
              fault: "system",
              repair: Object.freeze({
                id: "report-system-fault",
                params: Object.freeze({ path, specifier }),
              }),
            },
          );
        }
        targetGroups.set(specifier, group);
        return group;
      };
      let computedTargets: ReadonlySet<string> = new Set();
      if (current !== undefined && ownerFile !== null) {
        // A literal import() needs the complete target namespace even when a static import of the
        // same module supplies named rows, and so does each import statement's target in a module
        // whose computed import() may load it (`computedImportStatementSpecifiersV1`).
        computedTargets = computedImportStatementSpecifiersV1(
          ownerFile,
          (target) => ownerAt(target)?.normalizedFile?.nf ?? undefined,
          // A server-rendered island serves no project namespace.
          !(
            facts.admissionConfiguration.ssr &&
            facts.admissionConfiguration.defaultExecutor.client === "esm"
          ),
        );
        const dynamicSpecifiers = new Set(computedTargets);
        // Runtime-analysis walk: `import()` is an expression, so it never sits below a type edge.
        const collectDynamic = (node: NormFile["nf"]): void => {
          const specifier = constantImportSpecifierV1(ownerFile.nf, node);
          if (specifier !== undefined) dynamicSpecifiers.add(specifier);
          forEachRuntimeChild(node, collectDynamic);
        };
        collectDynamic(ownerFile.nf);
        // Project modules the owner's import statements name, side-effect imports included.
        const importedTargets = new Set<string>();
        for (const node of moduleStatements(ownerFile.nf)) {
          const target = isImportStatement(node) ? importTargetOf(node) : undefined;
          if (target?.kind === "project") importedTargets.add(target.target);
        }
        for (const resolution of new Map(
          current.resolutions.flatMap((row) =>
            row.domain !== "project-module" || row.status !== "resolved" || row.targetPath === null
              ? []
              : [[row.specifier, row] as const],
          ),
        ).values()) {
          const target = ownerAt(resolution.targetPath!);
          if (target?.normalizedFile === null || target?.normalizedFile === undefined) {
            throw new TypeError("current project import target has no normalized file");
          }
          const named = current.resolutions.filter(
            (row) => row.specifier === resolution.specifier && row.imported !== null,
          );
          const dynamic = dynamicSpecifiers.has(resolution.specifier);
          // A star re-export, a literal import() and a module reference with no import statement
          // (`import("./m").T`, a path reference) read the target's whole roster.
          if (
            dynamic ||
            named.some((row) => row.imported === "*") ||
            (named.length === 0 && !importedTargets.has(target.path))
          ) {
            for (const name of target.exportDeclarations.keys())
              groupFor(resolution.specifier, target).names.add(name);
            if (!dynamic || named.length === 0) continue;
          }
          for (const row of named) {
            const name = row.imported!;
            const declaring = target.exportDeclarations.has(name)
              ? target
              : declaringOwner(target.path, name);
            if (declaring === undefined) {
              throw new TypeError(
                "current project import target export has no normalized declaration",
              );
            }
            groupFor(plainRelativeSpecifier(path, declaring.path), declaring).names.add(name);
          }
          groupFor(resolution.specifier, target);
        }
      }
      const resolvedTargets = Object.freeze(
        [...targetGroups].map(([specifier, { target, names }]) =>
          Object.freeze({
            routedSpecifier: specifier,
            targetPath: target.path,
            targetModuleId: target.normalizedFile!.nf.id,
            ...(computedTargets.has(specifier) ? { computedImportTarget: true as const } : {}),
            exports: Object.freeze(
              [...names].sort(canonicalBytewiseCompare).map((name) => {
                const declaration = target.exportDeclarations.get(name);
                if (declaration === undefined) {
                  throw new TypeError(
                    "current project import target export has no normalized declaration",
                  );
                }
                return Object.freeze({ authored: name, declaration });
              }),
            ),
          }),
        ),
      );
      // The owner and the modules its Router query reads, server function uses and query or
      // server-callable argument sites name, plus the source modules of the queries a read module
      // declares (their census rows are minted from those sources). A module the owner reaches
      // only through a Router action (a call or a `useAction`/`useSubmissions` argument) stays
      // out: the owner emits its own action uses, the action's projection root is emitted and
      // verified with its declaring module, and that root alone would lack its source
      // declaration's module.
      // An authored Router declaration reads its route modules: their components, preloads and
      // configuration enter its tree, so their native reads join its own and its route
      // correspondence check resolves them.
      const nativeRoots =
        authoredRouterSlot !== undefined &&
        authoredRouterSlot.slice(0, authoredRouterSlot.lastIndexOf("#")) === path
          ? [...new Set([path, ...routeModules])]
          : [path];
      const nativePathSet = new Set<string>(current === undefined ? [] : nativeRoots);
      if (current !== undefined)
        for (const root of nativeRoots) {
          const readModules = new Set<string>();
          for (const call of view.calls(root)) {
            const target = call.edge === null ? undefined : nativeTargetModuleV1(call.edge.target);
            if (target === undefined) continue;
            if (call.edge!.kind === "query-read") readModules.add(target);
            if (
              call.edge!.kind === "query-read" ||
              isNativeServerFunctionTargetV1(view, call.edge!.target)
            ) {
              nativePathSet.add(target);
            }
          }
          for (const module of readModules) {
            for (const source of nativeQuerySourceModulesV1(view, module))
              nativePathSet.add(source);
          }
          for (const reference of view.references(root)) {
            if (isNativeServerFunctionTargetV1(view, reference.value))
              nativePathSet.add(nativeTargetModuleV1(reference.value)!);
          }
          for (const site of view.argumentSites(root)) {
            const target = site.role === "action" ? undefined : nativeTargetModuleV1(site.target);
            if (target !== undefined) nativePathSet.add(target);
          }
        }
      const nativePaths = Object.freeze([...nativePathSet].sort(canonicalBytewiseCompare));
      const nativeOwners = nativePaths.map(ownerAt);
      const verificationFiles = Object.freeze(
        nativeOwners.flatMap((owner) =>
          owner?.normalizedFile === null || owner?.normalizedFile === undefined
            ? []
            : [owner.normalizedFile],
        ),
      );
      const admittedEntityNames = Object.freeze(
        [
          ...new Set(
            [
              ...(current?.normalizedFile == null
                ? []
                : moduleStatements(current.normalizedFile.nf)),
              ...resolvedTargets.flatMap((target) => target.exports.map((row) => row.declaration)),
            ].flatMap((node) => {
              const entity = entityStatementFromNorm(node);
              return entity === null ? [] : [entity.name];
            }),
          ),
        ].sort(canonicalBytewiseCompare),
      );
      const client =
        current?.normalizedFile === null ||
        current?.normalizedFile === undefined ||
        current.source === null
          ? null
          : Object.freeze({
              ownerProject: projectOf([current.normalizedFile]),
              verificationProject: projectOf(verificationFiles),
              ownerCompilation: clientOwnerCompilationFactsV1({
                entry,
                owner: current.normalizedFile,
                ...(authoredRouterSlot === undefined ? {} : { authoredRouterSlot }),
                resolvedTargets: resolvedTargets.map((target) =>
                  Object.freeze({
                    ...target,
                    // Type aliases remain in canonical source for the checker. They have no
                    // runtime binding and must not enter dynamic-import namespaces.
                    exports: Object.freeze(
                      target.exports.filter(
                        (row) =>
                          row.declaration.kind !== "TypeAliasDecl" &&
                          row.declaration.kind !== "InterfaceDecl",
                      ),
                    ),
                  }),
                ),
              }),
              admittedEntityNames,
              sources: Object.freeze(
                nativeOwners.flatMap((owner) =>
                  owner?.source === null || owner?.source === undefined ? [] : [owner.source],
                ),
              ),
              nativeEvidence: Object.freeze({
                ...nativeDataEvidenceV1(view, nativePaths),
                // Without an authored Router the generated root reads no route rows: a stray
                // `defineRoutes` export is ordinary code, as in the cold compile.
                ...(authoredRouterSlot === undefined ? { routes: false } : {}),
              }),
              view,
            });
      const queries = current?.queries ?? Object.freeze([]);
      const routerActions = current?.routerActions ?? Object.freeze([]);
      return Object.freeze({
        path,
        client,
        nativeExecution:
          queries.length > 0 ||
          routerActions.length > 0 ||
          (current !== undefined && nativeServerOrDataCallsAtV1(view, path)),
        nativeTargetPaths:
          current === undefined
            ? Object.freeze([])
            : Object.freeze(
                [
                  ...new Set([
                    ...(view.serverFunctions(path).length > 0 ? [path] : []),
                    ...serverTargets,
                    ...nativeTargetModulesAtV1(view, path, false),
                  ]),
                ].sort(canonicalBytewiseCompare),
              ),
        queries,
        routerActions,
      });
    }),
  );
}

/**
 * Final-join style selection: a resolved stylesheet (from the retained resolution summary) or an
 * active catalog, whose stylesheet ships without any project CSS: `buildColdStyleCorpus`'s
 * activation. A project whose first catalog import arrives in a successor opens its style
 * lifecycle there (#1043).
 */
export function currentProjectSelectsStyleV1(facts: ColdFactSnapshot): boolean {
  return retainedProjectSelectsStyleV1(facts) || coldStyleCatalogActiveV1(facts.derived.files);
}

function publicWork(
  report: DerivationWorkReport,
  incrementalStyle?: WarmStyleWork,
  incrementalOwners?: IncrementalPreparationOwnerWorkV1,
  installedChecker?: ProjectInstalledCheckerWorkV1,
): ProjectPreparationWorkReportV1 {
  return Object.freeze({
    ...report,
    ...(incrementalStyle === undefined ? {} : { incrementalStyle }),
    ...(incrementalOwners === undefined ? {} : { incrementalOwners }),
    ...(installedChecker === undefined ? {} : { installedChecker }),
  });
}

function withInstalledCheckerWork(
  report: ProjectPreparationWorkReportV1,
  installedChecker: ProjectInstalledCheckerWorkV1,
): ProjectPreparationWorkReportV1 {
  return Object.freeze({
    ...report,
    installedChecker: mergeProjectInstalledCheckerWorkV1(
      report.installedChecker,
      installedChecker,
    )!,
  });
}

type MutablePolicyFactWork = {
  -readonly [
    K in keyof ProjectAdmissionPolicyFactProjectionWorkV1
  ]: ProjectAdmissionPolicyFactProjectionWorkV1[K];
};

function emptyPolicyFactWork(): MutablePolicyFactWork {
  return {
    pathsRead: 0,
    modulesInspected: 0,
    linkedEffectRowsRead: 0,
    serverCallableRowsRead: 0,
    callableRowsProjected: 0,
    objectUnitIndexReads: 0,
    authoredObjectOwnersProjected: 0,
    objectRowsProjected: 0,
    impactGapPathIndexReads: 0,
    impactGapResolutionRowsRead: 0,
    impactGapRowsProjected: 0,
  };
}

function observePolicyFactWork(
  work: MutablePolicyFactWork,
  event: ProjectAdmissionPolicyFactProjectionEventV1,
): void {
  if (event.kind === "path-read") work.pathsRead += 1;
  else if (event.kind === "module-inspected") work.modulesInspected += 1;
  else if (event.kind === "linked-effect-rows") work.linkedEffectRowsRead += event.count;
  else if (event.kind === "server-callable-rows") work.serverCallableRowsRead += event.count;
  else if (event.kind === "callable-row-projected") work.callableRowsProjected += 1;
  else if (event.kind === "object-unit-index-read") work.objectUnitIndexReads += 1;
  else if (event.kind === "authored-object-owner-projected")
    work.authoredObjectOwnersProjected += 1;
  else if (event.kind === "object-row-projected") work.objectRowsProjected += 1;
  else if (event.kind === "impact-gap-path-index-read") work.impactGapPathIndexReads += 1;
  else if (event.kind === "impact-gap-resolution-row-read") work.impactGapResolutionRowsRead += 1;
  else work.impactGapRowsProjected += 1;
}

function withPolicyFactWork(
  report: ProjectPreparationWorkReportV1,
  policyFacts: ProjectAdmissionPolicyFactProjectionWorkV1,
): ProjectPreparationWorkReportV1 {
  return Object.freeze({ ...report, policyFacts: Object.freeze({ ...policyFacts }) });
}

function emptyWorkLike(report: DerivationWorkReport): DerivationWorkReport {
  return Object.freeze({
    mode: report.mode,
    ...(report.mode === "cold" ? { coldReason: report.coldReason } : {}),
    nativeReconciliation: Object.freeze(emptyNativeReconciliationWork()),
    stableCapture: Object.freeze({
      ...emptyContentIndexWork(),
      sourceUnitsEnumerated: 0,
      assetUnitsEnumerated: 0,
      sourceUnitsCopied: 0,
      assetUnitsCopied: 0,
      sourceUnitsCanonicalized: 0,
      assetUnitsCanonicalized: 0,
      sourceUnitsHashed: 0,
      assetUnitsHashed: 0,
      sourceSortComparisons: 0,
      assetSortComparisons: 0,
      rootSourceUnitsRead: 0,
      rootAssetUnitsRead: 0,
      rootHashes: 0,
      rootAuthorityTransitionsRead: 0,
    }),
    acknowledgedInput: Object.freeze({
      ...emptyContentIndexWork(),
      sourceUnitsEnumerated: 0,
      assetUnitsEnumerated: 0,
      sourceUnitsCopied: 0,
      assetUnitsCopied: 0,
      sourceUnitsCanonicalized: 0,
      assetUnitsCanonicalized: 0,
      sourceUnitsHashed: 0,
      assetUnitsHashed: 0,
      sourceSortComparisons: 0,
      assetSortComparisons: 0,
      rootSourceUnitsRead: 0,
      rootAssetUnitsRead: 0,
      rootHashes: 0,
      rootAuthorityTransitionsRead: 0,
    }),
    acknowledgedBasisAudit: Object.freeze({
      sourceViewReads: 0,
      sourceViewRowsRead: 0,
      sourceViewIndexReads: 0,
      sourceViewPathComparisons: 0,
      sourceViewSortComparisons: 0,
      identityComparisons: 0,
      sourceUnitsEnumerated: 0,
      assetUnitsEnumerated: 0,
      sourceUnitsCompared: 0,
      assetUnitsCompared: 0,
      sourceUnitsHashed: 0,
    }),
    contentProjection: Object.freeze({
      sourceViewReads: 0,
      sourceViewRowsRead: 0,
      sourceViewIndexReads: 0,
      sourceViewPathComparisons: 0,
      sourceViewSortComparisons: 0,
      ...emptyContentIndexWork(),
      sourceUnitsEnumerated: 0,
      assetUnitsEnumerated: 0,
      sourceUnitsCompared: 0,
      assetUnitsCompared: 0,
      assetUnitsCanonicalized: 0,
      assetSavedUnitsCopied: 0,
      sourceUnitsHashed: 0,
      assetUnitsHashed: 0,
      sourceTreeNodesRead: 0,
      sourceTreeNodesWritten: 0,
      assetTreeNodesRead: 0,
      assetTreeNodesWritten: 0,
    }),
    resolution: Object.freeze(emptyResolutionWork()),
    changedSourceUnits: 0,
    changedAssetUnits: 0,
    parsedSourceUnits: 0,
    analysisSnapshotsRejected: 0,
    affectedSourceUnits: 0,
    normalizedLeavesRead: 0,
    normalizedLeavesWritten: 0,
    normalizedTreeNodesRead: 0,
    normalizedTreeNodesWritten: 0,
    queryUseSiteRowsHashed: 0,
    routerActionUseSiteRowsHashed: 0,
    readSetTreeNodesRead: 0,
    readSetTreeNodesWritten: 0,
    declarationSummaryUnits: 0,
    legacyDerivedUnitsProjected: 0,
    correspondenceInventoryUnitsScanned: 0,
    correspondenceCanonicalRowsEncoded: 0,
    semanticInventories: emptySemanticInventoryWork(),
    affectedSubjects: 0,
    reusedFactCount: 0,
    candidateSourceUnitsScanned: 0,
    candidateAdditions: 0,
    styleAccumulatorReset: false,
    tailwindBuilds: 0,
    tailwindCandidatesSubmitted: 0,
    tailwindCompilerRebuilds: 0,
    lightningPasses: 0,
    styleEvidenceUnitsRecomputed: 0,
    wholeProjectAffected: false,
    phaseDurationsMs: EMPTY_PHASES,
  }) as DerivationWorkReport;
}

/** Capture synchronous view consumption; no observer survives an async boundary. */
interface AnalysisSnapshotRestoreV1 {
  /** The accepted record's artifact authority ids; restored owners must reproduce both. */
  readonly accepted: AcceptedArtifactAuthorityIdsV1;
  /** Compile outputs of the accepted client partitions; absent when none were stored. */
  readonly compileJobs?: ClientCompileJobRestoreV1;
  /** Server-module emissions of the accepted server artifact; absent when none were stored. */
  readonly serverEmissions?: ServerModuleEmissionRestoreV1;
  /** Module pieces of the accepted server artifact; absent when none were stored. */
  readonly serverPieces?: ServerArtifactPieceRestoreV1;
  /** Route metadata of the accepted server artifact; absent when none was stored. */
  readonly serverRoutes?: ServerRouteMetadataRestoreV1;
  /** Owner pieces of the accepted UI plan; absent when none were stored. */
  readonly uiOwnerPieces?: UiOwnerPieceRestoreV1;
  /** The attempt's guard, settled by recovery before it returns. */
  readonly guard: ClientRestoreGuardV1;
  /** The stored server-analysis frame, used under `guard`; absent when none was stored. */
  readonly serverAnalysisFrame?: Uint8Array;
  /** The stored snapshot's key; it needs no rewrite once its restore succeeds. */
  readonly key: string;
}

function withRejectedAnalysisSnapshot(report: DerivationWorkReport): DerivationWorkReport {
  return Object.freeze({
    ...report,
    analysisSnapshotsRejected: report.analysisSnapshotsRejected + 1,
  });
}

function measureSourceView<T>(
  report: DerivationWorkReport,
  record: (next: DerivationWorkReport) => void,
  operation: () => T,
): T {
  const empty = emptyWorkLike(report);
  const contentProjection = { ...empty.contentProjection };
  try {
    return observeProjectSourceViewV1((event) => {
      const key = (
        {
          "source-view-read": "sourceViewReads",
          "source-view-row-read": "sourceViewRowsRead",
          "source-view-index-read": "sourceViewIndexReads",
          "source-view-path-compare": "sourceViewPathComparisons",
          "source-view-sort-compare": "sourceViewSortComparisons",
        } as const
      )[event.kind];
      contentProjection[key] += 1;
    }, operation);
  } finally {
    record(mergeColdDerivationWork(report, { ...empty, contentProjection }));
  }
}

/**
 * The preparation step an uncoded throw came from, as KST_AUTHORING_COORDINATION_FAILED names it. A history input fault
 * reaches preparation coded, as `accepted-history-input`, and keeps its own row.
 */
export type PreparationFaultStepV1 =
  | "template-fill"
  | "preparer-call"
  | "owner-preparation"
  | "owner-emission"
  | "style-preparation"
  | "style-settlement"
  | "catalog-completion"
  | "installed-check"
  | "ecosystem-selection"
  | "revision-identity"
  | "accepted-basis"
  | "policy-facts"
  | "accepted-recovery"
  | "settlement";

function preparationFaultDiagnostic(
  error: unknown,
  step: PreparationFaultStepV1,
): RepairedColdFactDiagnostic {
  return Object.freeze({
    code: "KST_AUTHORING_COORDINATION_FAILED",
    fault: "system",
    message: error instanceof Error ? error.message : "cold preparation join failed",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "project-preparation", step }),
    }),
  });
}

/** The diagnostic of an uncoded throw at `step`; its stack goes to the service process's log. */
function diagnosticFromUnknown(
  error: unknown,
  step: PreparationFaultStepV1,
): RepairedColdFactDiagnostic {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`preparation-fault: ${step}: ${detail}\n`);
  return preparationFaultDiagnostic(error, step);
}

const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/;

/** Lost commit/WAL/history proof and legitimate malformed internal envelopes stay reconciling. */
const INDETERMINATE_ACCEPTANCE_CODES = new Set([
  "KST_AUTHORING_COORDINATION_FAILED",
  "KST_HISTORY_INTEGRITY_FAILED",
  "KST_HISTORY_WRITE_OUTCOME_UNKNOWN",
  "KST_DELIVERY_PENDING",
  "KST_DELIVERY_INTEGRITY_FAILED",
  "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
]);

function freezeDiagnosticRepair(
  repair: Readonly<{ readonly id: string; readonly params?: Readonly<Record<string, unknown>> }>,
): RepairedColdFactDiagnostic["repair"] {
  return Object.freeze({
    id: repair.id,
    params: Object.freeze({ ...repair.params }),
  });
}

function freezeColdDiagnostic(row: ColdFactDiagnostic): ColdFactDiagnostic {
  return Object.freeze({
    code: row.code,
    fault: row.fault,
    message: row.message,
    ...(row.node === undefined ? {} : { node: row.node }),
    ...(row.file === undefined ? {} : { file: row.file }),
    ...(row.line === undefined ? {} : { line: row.line }),
    ...(row.col === undefined ? {} : { col: row.col }),
    ...(row.repair === undefined ? {} : { repair: freezeDiagnosticRepair(row.repair) }),
  });
}

function locationFromProducer(
  error: object,
): Pick<ColdFactDiagnostic, "file" | "node" | "line" | "col"> {
  const row = error as {
    readonly file?: unknown;
    readonly node?: unknown;
    readonly line?: unknown;
    readonly col?: unknown;
    readonly slot?: unknown;
  };
  const location: {
    file?: string;
    node?: string;
    line?: number;
    col?: number;
  } = {};
  if (typeof row.file === "string" && row.file.length > 0) location.file = row.file;
  if (typeof row.node === "string" && row.node.length > 0) location.node = row.node;
  if (typeof row.line === "number" && Number.isSafeInteger(row.line)) location.line = row.line;
  if (typeof row.col === "number" && Number.isSafeInteger(row.col)) location.col = row.col;
  if (
    location.file === undefined &&
    typeof row.slot === "string" &&
    row.slot.length > 0 &&
    !row.slot.startsWith("<")
  ) {
    const hash = row.slot.indexOf("#");
    const path = hash === -1 ? row.slot : row.slot.slice(0, hash);
    if (path.length > 0) location.file = path;
  }
  return location;
}

function unresolvedEcosystemSpecifier(error: {
  readonly code?: unknown;
  readonly slot?: unknown;
  readonly phase?: unknown;
  readonly message?: unknown;
}): string | undefined {
  if (
    error.code !== "KST_CLIENT_COMPILE_FAILED" ||
    error.slot !== "<ecosystem>" ||
    error.phase !== "transpile" ||
    typeof error.message !== "string"
  )
    return undefined;
  return /Could not resolve "([^"\r\n]+)"/.exec(error.message)?.[1];
}

function codedProducerDiagnostic(error: unknown): ColdFactDiagnostic | null {
  if (typeof error !== "object" || error === null) return null;
  const row = error as {
    readonly code?: unknown;
    readonly fault?: unknown;
    readonly message?: unknown;
    readonly slot?: unknown;
    readonly phase?: unknown;
    readonly repair?: { readonly id?: unknown; readonly params?: unknown };
  };
  if (typeof row.code !== "string" || !DIAGNOSTIC_CODE.test(row.code)) return null;
  const message =
    typeof row.message === "string" && row.message.length > 0
      ? row.message
      : "coded preparation refusal";
  const location = locationFromProducer(error);
  if ((error as { readonly kind?: unknown }).kind === CLIENT_MISSING_CLIENT_ENTRY_KIND) {
    return freezeColdDiagnostic({
      code: "KST_CLIENT_ENTRY_MISSING",
      fault: "user",
      message: "KST_CLIENT_ENTRY_MISSING: revision has no client declaration to enter",
      repair: { id: "add-client-entry", params: { action: "add a client entry" } },
    });
  }
  const unresolvedSpecifier = unresolvedEcosystemSpecifier(row);
  if (unresolvedSpecifier !== undefined) {
    return freezeColdDiagnostic({
      code: "KST_UNLOADABLE_IMPORT_SPECIFIER",
      fault: "user",
      message: `KST_UNLOADABLE_IMPORT_SPECIFIER: admitted foreign specifier ${JSON.stringify(unresolvedSpecifier)} does not resolve`,
      repair: { id: "remove-import", params: { specifier: unresolvedSpecifier } },
    });
  }
  if (row.fault === "user" || row.fault === "system") {
    const params =
      row.repair?.params !== undefined &&
      typeof row.repair.params === "object" &&
      row.repair.params !== null &&
      !Array.isArray(row.repair.params)
        ? (row.repair.params as Record<string, unknown>)
        : {};
    // A registered code with no typed repair (`repairId: null`, such as
    // KST_INTERPRETED_FORM_UNSUPPORTED) still owns its code and fault axis, and carries no repair. Falling through to `diagnosticFromUnknown` relabelled an author-repairable refusal as
    // a KST_AUTHORING_COORDINATION_FAILED system fault and HELD the attempt.
    return freezeColdDiagnostic({
      code: row.code,
      fault: row.fault,
      message,
      ...location,
      ...(typeof row.repair?.id === "string" ? { repair: { id: row.repair.id, params } } : {}),
    });
  }
  if (row.code === "KST_UNSUPPORTED_SOURCE_FORM") {
    return freezeColdDiagnostic({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      fault: "user",
      message,
      ...location,
      repair: { id: "fix-parse-error", params: {} },
    });
  }
  return null;
}

/**
 * Map author-repairable producer failures to refusal and system failures to a hold. A coded
 * error carrying its complete row set reports every row; one system or indeterminate row holds.
 * `step` names where an uncoded throw came from and logs it. Without one the call only classifies:
 * the owner provider reads `kind` while owners prepare and rethrows what holds, so the catch
 * that takes the throw reports it once.
 */
export function adaptPreparationFailureV1(
  error: unknown,
  step?: PreparationFaultStepV1,
): {
  readonly kind: "refused" | "held";
  readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
} {
  const coded = codedDiagnosticRowsV1(error) ?? codedProducerDiagnostic(error);
  if (coded !== null) {
    const diagnostics = "code" in coded ? ([coded] as const) : coded;
    const holds = (row: ColdFactDiagnostic) =>
      row.fault === "system" || INDETERMINATE_ACCEPTANCE_CODES.has(row.code);
    if (!diagnostics.some(holds)) return Object.freeze({ kind: "refused" as const, diagnostics });
    // The rows that hold lead: some consumers show only the first row.
    return Object.freeze({
      kind: "held" as const,
      diagnostics: [
        ...diagnostics.filter(holds),
        ...diagnostics.filter((row) => !holds(row)),
      ] as unknown as readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]],
    });
  }
  return Object.freeze({
    kind: "held" as const,
    diagnostics: [
      step === undefined
        ? preparationFaultDiagnostic(error, "owner-preparation")
        : diagnosticFromUnknown(error, step),
    ] as const,
  });
}

function factsFailure(
  error: unknown,
  step: PreparationFaultStepV1,
  work: DerivationWorkReport,
  extras: {
    readonly incrementalStyle?: WarmStyleWork;
    readonly incrementalOwners?: IncrementalPreparationOwnerWorkV1;
    readonly cleanup?: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
    readonly analysisRestoreRejected?: true;
  } = {},
): Extract<CompleteFactsAttempt, { readonly kind: "refused" | "held" }> {
  const adapted = adaptPreparationFailureV1(error, step);
  const diagnostics =
    extras.cleanup === undefined
      ? adapted.diagnostics
      : adapted.kind === "held"
        ? extras.cleanup
        : ([...adapted.diagnostics, ...extras.cleanup] as const);
  return {
    kind: adapted.kind,
    diagnostics,
    work,
    ...(extras.cleanup === undefined ? {} : { cleanupDiagnostics: extras.cleanup }),
    ...(extras.incrementalStyle === undefined ? {} : { incrementalStyle: extras.incrementalStyle }),
    ...(extras.incrementalOwners === undefined
      ? {}
      : { incrementalOwners: extras.incrementalOwners }),
    ...(extras.analysisRestoreRejected === undefined ? {} : { analysisRestoreRejected: true }),
  };
}

/**
 * KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH: cold recovery's rebuilt owners must reproduce the accepted record's client and server
 * artifact authority ids. One diagnostic per side that differs;
 * undefined when both match.
 */
function artifactAuthorityMismatchDiagnostics(
  accepted: AcceptedProjectRevisionV3,
  rebuilt: AcceptedArtifactAuthorityIdsV1,
): readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]] | undefined {
  const diagnostics: ColdFactDiagnostic[] = (["client", "server"] as const)
    .filter(
      (side) => rebuilt[`${side}ArtifactAuthorityId`] !== accepted[`${side}ArtifactAuthorityId`],
    )
    .map((side) =>
      Object.freeze({
        code: "KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH",
        fault: "system" as const,
        message: `cold recovery rebuilt another ${side} artifact than accepted revision ${accepted.acceptedRevisionId} records`,
        repair: Object.freeze({
          id: "report-system-fault",
          params: Object.freeze({
            component: "accepted-artifact-reconstruction",
            reason: `${side}-artifact-authority`,
            acceptedRevisionId: accepted.acceptedRevisionId,
          }),
        }),
      }),
    );
  return diagnostics.length === 0
    ? undefined
    : (diagnostics as [ColdFactDiagnostic, ...ColdFactDiagnostic[]]);
}

function styleDiagnostics(
  values: readonly {
    readonly code: string;
    readonly fault: "user" | "system";
    readonly message: string;
    readonly repair: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
  }[],
): readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]] {
  return values.map((value) =>
    Object.freeze({
      code: value.code,
      fault: value.fault,
      message: value.message,
      repair: Object.freeze({
        id: value.repair.id,
        params: Object.freeze({ ...value.repair.params }),
      }),
    }),
  ) as [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
}

/**
 * The optimistic check targets this compiler preparation derived. Only the
 * executable projection holds the native facts, action roots/projections and
 * server references/operations the census consumes, so the verdict provider
 * receives them from here rather than deriving them again. An addressed
 * successor over retained outputs recomputes no executable projection and
 * names no path; the provider then keeps the targets the compiler holds for
 * exactly the owners that preparation retained.
 */
function preparedOptimisticTargetsV1(
  prepared: PreparedOwnerCompilerInputsV1,
): readonly NativeOptimisticSourceTargetsV1[] {
  return prepared.executable?.optimisticTargets ?? Object.freeze([]);
}

/**
 * The complete optimistic target roster of an edit's candidate whose checker holds no accepted
 * proof: the edit's own targets, and the accepted revision's for every other current module. A
 * successor keeps those same accepted targets from the compiler.
 */
function candidateOptimisticTargetsV1(
  accepted: readonly NativeOptimisticSourceTargetsV1[],
  prepared: readonly NativeOptimisticSourceTargetsV1[],
  facts: ColdFactSnapshot,
): readonly NativeOptimisticSourceTargetsV1[] {
  const modules = new Set(
    facts.source.source.files.filter((file) => file.kind === "module").map((file) => file.path),
  );
  const roster = new Map<string, NativeOptimisticSourceTargetsV1>();
  for (const row of accepted) if (modules.has(row.path)) roster.set(row.path, row);
  for (const row of prepared) roster.set(row.path, row);
  return Object.freeze([...roster.values()]);
}

/**
 * Checker diagnostics as fact diagnostics. With the checked candidate `facts`, a
 * user diagnostic's position becomes candidate location params (BUG-005).
 */
function checkerDiagnostics(
  values: readonly {
    readonly code: string;
    readonly fault: "user" | "system";
    readonly message: string;
    readonly repair: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
    readonly file?: string;
    readonly line?: number;
    readonly col?: number;
  }[],
  candidate?: Readonly<{ facts: ColdFactSnapshot }>,
): readonly [RepairedColdFactDiagnostic, ...RepairedColdFactDiagnostic[]] {
  const diagnostics =
    candidate === undefined
      ? values.map((value) =>
          Object.freeze({
            code: value.code,
            fault: value.fault,
            message: value.message,
            repair: Object.freeze({
              id: value.repair.id,
              params: Object.freeze({ ...value.repair.params }),
            }),
          }),
        )
      : candidatePositionedDiagnosticsV1(candidate.facts, values);
  return diagnostics.length === 0
    ? [
        diagnosticFromUnknown(
          new TypeError("installed checker refused without a diagnostic"),
          "installed-check",
        ),
      ]
    : (diagnostics as [RepairedColdFactDiagnostic, ...RepairedColdFactDiagnostic[]]);
}

function projectFactRef(facts: ColdAcceptedFactSnapshot["facts"]): ProjectFactSnapshotRefV1 {
  return Object.freeze({
    projectFactSnapshotId: facts.projectFactSnapshotId,
    derivationContextId: facts.derivationContextId,
  });
}

function sameAcceptedRevision(
  left: AcceptedProjectRevisionV3 | null,
  right: AcceptedProjectRevisionV3,
): boolean {
  return (
    left?.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId &&
    left.head.sessionId === right.head.sessionId &&
    left.head.walEpoch === right.head.walEpoch &&
    left.head.seq === right.head.seq &&
    left.head.projectId === right.head.projectId
  );
}

type CompleteAcceptedFactSnapshotV1 = Omit<ColdAcceptedFactSnapshot, "facts"> & {
  readonly facts: CompleteColdFactsV1;
};

interface CompleteFactsResult {
  readonly facts: CompleteColdFactsV1;
  readonly style: PreparedColdStyleV1 | null;
  readonly ecosystem: NonNullable<ClientRevisionClaimOwnerV1["ecosystem"]>["identity"] | null;
  readonly work: DerivationWorkReport;
  readonly incrementalStyle?: WarmStyleWork;
  readonly incrementalOwners?: IncrementalPreparationOwnerWorkV1;
}

type CompleteFactsAttempt = (
  | { readonly kind: "complete"; readonly value: CompleteFactsResult }
  | { readonly kind: "cancelled"; readonly work: DerivationWorkReport }
  | { readonly kind: "stale"; readonly work: DerivationWorkReport }
  | {
      readonly kind: "cold-required";
      readonly reason: ColdReason;
      readonly work: DerivationWorkReport;
    }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
      readonly work: DerivationWorkReport;
    }
) & {
  readonly incrementalStyle?: WarmStyleWork;
  readonly incrementalOwners?: IncrementalPreparationOwnerWorkV1;
  readonly analysisRestoreRejected?: true;
  /** Discard failures are distinct from diagnostics produced by speculative generation. */
  readonly cleanupDiagnostics?: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
};

/** The prepared revision of emitted facts. */
function preparedRevisionOf(raw: ColdPreparedRevision, value: CompleteFactsResult) {
  return preparedRevisionV3({
    revision: 3,
    admissionConfiguration: raw.admissionConfiguration,
    derivationContextId: raw.derivationContextId,
    input: raw.input,
    occurrenceRequest: raw.occurrenceRequest,
    normalizedProject: value.facts.normalized.revision,
    derivedManifest: value.facts.normalized.manifest,
    correspondence:
      raw.correspondence.kind === "opening"
        ? { kind: "opening" }
        : { kind: "successor", correspondenceId: raw.correspondence.value.correspondenceId },
    ...(value.ecosystem === null ? {} : { ecosystem: value.ecosystem }),
    ...(value.style === null ? {} : { style: value.style.binding }),
    semanticFacts: {
      projectFactSnapshotId: value.facts.projectFactSnapshotId,
      ...value.facts.roots,
    },
  });
}

/**
 * The preparation audit (§2.8.2, test lanes only): a chained preparation and its shadow, the same
 * input prepared from the accepted revision after it, report what is compared. The shadow neither
 * reads nor writes the interpreted unit store and runs no checker: it stops at emission.
 */
interface PreparationAuditV1 {
  readonly shadow: boolean;
  readonly report: (summary: string) => void;
  /**
   * The complete-check audit (§2.8.3): the chained run's check on its tip, or the shadow's
   * complete check on a fresh backend (`checkSummary`).
   */
  readonly check?: (summary: string) => void;
}

/** An audit summary of a check: its verdict and sorted diagnostics. */
function checkSummary(kind: string, diagnostics: readonly object[]): string {
  return JSON.stringify({
    kind,
    diagnostics: diagnostics.map((row) => JSON.stringify(row)).sort(),
  });
}

/** An audit summary of a preparation that stopped before emission: outcome and sorted codes. */
function outcomeSummary(outcome: PreparationOutcome): string {
  return JSON.stringify({
    outcome: outcome.kind,
    ...("diagnostics" in outcome
      ? { codes: outcome.diagnostics.map((row) => row.code).sort() }
      : {}),
  });
}

/**
 * An audit summary of an emission: its outcome or, complete, the identities it binds. The
 * interpreted transition counts only for a client artifact other than the accepted revision's:
 * a kept client carries its own inbound transition, a rebuilt equal one the accepted revision's.
 */
function emissionSummary(
  raw: ColdPreparedRevision,
  emitted: CompleteFactsAttempt,
  accepted: CompleteColdFactsV1 | undefined,
): string {
  if (emitted.kind !== "complete") {
    return JSON.stringify({
      outcome: emitted.kind,
      ...("diagnostics" in emitted
        ? { codes: emitted.diagnostics.map((row) => row.code).sort() }
        : {}),
    });
  }
  const { facts, style } = emitted.value;
  const owners = artifactAuthorityIdsOfFactsV1(facts);
  const clientKept =
    accepted !== undefined &&
    artifactAuthorityIdsOfFactsV1(accepted).clientArtifactAuthorityId ===
      owners.clientArtifactAuthorityId;
  let preparedId: string | null;
  try {
    preparedId = preparedRevisionOf(raw, emitted.value).preparedId;
  } catch {
    preparedId = null;
  }
  return JSON.stringify({
    outcome: "emitted",
    derivationContextId: raw.derivationContextId,
    preparedId,
    owners,
    interpreted: applicationClientOfFactsV1(facts)?.id ?? null,
    transition: clientKept
      ? "accepted-client"
      : (clientRevisionApplicationTransitionV1(facts.ownerOutputs.client) ?? null),
    style: style?.binding.acceptedStyleStateId ?? null,
  });
}

/** Exact compiler inputs plus the join context their emission needs. */
interface OwnerPreparationV1 {
  readonly prepared: PreparedOwnerCompilerInputsV1;
  /** Shared counter: preparation and the later emission report into one owner work row. */
  readonly ownerWork: ReturnType<typeof incrementalOwnerWorkV1>;
  /**
   * `before`: the derivation basis; `record`: the accepted revision's facts when that basis is a
   * candidate (style stays on the accepted revision).
   */
  readonly warm?: Readonly<{
    before: CompleteColdFactsV1;
    affectedPaths: readonly string[];
    record?: CompleteColdFactsV1;
  }>;
}

type OwnerPreparationAttemptV1 =
  | { readonly kind: "prepared"; readonly value: OwnerPreparationV1 }
  | Exclude<CompleteFactsAttempt, { readonly kind: "complete" }>;

/**
 * What an open of the checker over a recovered accepted revision takes: its facts and the complete
 * optimistic target roster recovery's owner pass derived.
 */
interface AcceptedCheckerOpenInputsV1 {
  readonly acceptedRevisionId: string;
  readonly facts: ColdFactSnapshot;
  readonly targets: readonly NativeOptimisticSourceTargetsV1[];
}

interface CurrentAcceptedFactsV1 {
  readonly snapshot: CompleteAcceptedFactSnapshotV1;
  readonly style: AcceptedColdStyleMaterialV1 | undefined;
  /** The checker's accepted proof; undefined after a recovery until the checker is opened. */
  readonly installedChecker: InstalledCheckerVerdictProofV1 | undefined;
  /** Kept by recovery until this entry is replaced; a provider reset leaves them. */
  readonly checkerOpen?: AcceptedCheckerOpenInputsV1;
}

/**
 * Attachment support per retained client owner: one provider per accepted revision's facts, each
 * declaration answered by its executor's provider. Interpreted answers are computed on first
 * query and dropped with the owner.
 */
const ATTACHMENT_SUPPORT = new WeakMap<ClientRevisionClaimOwnerV1, AttachmentSupportV1>();

export function createProjectRevisionPreparer(input: {
  readonly facts: ColdFactProvider;
  /** Exact installed checker backend factory for this preparer lifecycle. */
  readonly installedChecker:
    | ProjectInstalledCheckerBackendFactoryV1
    | ProjectInstalledCheckerBackendSelectorV1;
  readonly owners: ColdPreparationOwnerProviderV1;
  /** The session's catalog membership (`ProjectSessionAuthorities.solidCatalog`); the catalog
   * Tier-0 check (KST_ELEMENT_BINDING_INVALID) resolves every Element occurrence against it. */
  readonly solidCatalog: SolidCatalogSurface;
  readonly style: ProjectColdStyleProvider;
  readonly recovery: ColdPreparationRecoveryAuthorityV1;
  /** Test-only operation boundary; values carry no authority and are not retained. */
  readonly observeIncrementalOwnerExtraction?: (event: ProjectOwnerWorkEventV1) => void;
  /** Test-only prepared policy fact projection boundary. */
  readonly observePolicyFactProjection?: (
    event: ProjectAdmissionPolicyFactProjectionEventV1,
  ) => void;
  /**
   * Effective auto-repair (`autoRepairForConfiguration`). Startup-bound;
   * the same value keys the derivation context. Absent is off.
   */
  readonly autoRepair?: boolean;
  /** Effective auto-reprint (`autoReprintForConfiguration`). Startup-bound; absent is off. */
  readonly autoReprint?: boolean;
  /**
   * The project's rule for authored URL imports, from its dependency state
   * (`NormalizeProjectOptions.urlImports`). Absent: URL imports are not checked.
   */
  readonly urlImports?: NormalizeProjectOptions["urlImports"];
  /** Restart snapshot storage; absent, restart rebuilds cold. */
  readonly analysisSnapshots?: ProjectAnalysisSnapshotStoreV2;
  /**
   * The project's analysis cache, shared with its owner provider so retained producer pieces
   * count against the same semantic fact-page budget. Absent, the preparer owns one.
   */
  readonly analysisCache?: ProjectAnalysisCacheOwnerV1;
}): ProjectRevisionPreparerCompositionV1 {
  const coreOptions = Object.freeze({
    ...(input.analysisCache === undefined ? {} : { analysisCache: input.analysisCache }),
    autoRepair: input.autoRepair === true,
    autoReprint: input.autoReprint === true,
    ...(input.urlImports === undefined ? {} : { urlImports: input.urlImports }),
  });
  let core = createColdProjectRevisionPreparer(input.facts, coreOptions);
  // The owners' retained server analysis counts against the current core's analysis budget.
  const bindServerAnalysisCache = (): void => {
    const cache = projectAnalysisCacheOfV1(core);
    if (cache !== undefined)
      for (const retention of serverAnalysisRetentionsOfV1(input.owners)) retention.useCache(cache);
  };
  bindServerAnalysisCache();
  const upgradeCore = createProjectReleaseUpgradePreparer(input.facts, coreOptions);
  const installedChecker: ProjectInstalledCheckerVerdictProviderV1 =
    createProjectInstalledCheckerVerdictProviderV1(input.installedChecker);
  if (!isAuthenticProjectColdStyleProviderV1(input.style)) {
    throw new TypeError("cold preparation requires the canonical T3S project provider");
  }
  /**
   * Facts of the current accepted revision: the warm basis of the next preparation. Earlier
   * revisions keep none, so a preparation or lookup that names one finds nothing.
   */
  let currentFacts: CurrentAcceptedFactsV1 | undefined;
  const factsOf = (acceptedRevisionId: string) =>
    currentFacts?.snapshot.accepted.acceptedRevisionId === acceptedRevisionId
      ? currentFacts
      : undefined;
  /** The one in-flight open; `prepare` and `recover` wait for it before any checker call. */
  let checkerOpen: Promise<AcceptedCheckerOpenV1> | undefined;
  /** Waits for an open in flight. The caller's abort ends its wait; the open keeps its lifetime. */
  const checkerOpenSettled = (signal: AbortSignal): Promise<void> => {
    const open = checkerOpen;
    if (open === undefined || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = (): void => {
        signal.removeEventListener("abort", finish);
        resolve();
      };
      signal.addEventListener("abort", finish);
      void open.then(finish);
    });
  };
  /**
   * Inputs of the open the current revision still needs; undefined when it needs none. A settlement
   * held after commit keeps the entry of the superseded revision, which opens nothing.
   */
  const checkerOpenInputs = (): AcceptedCheckerOpenInputsV1 | undefined =>
    currentFacts?.checkerOpen?.acceptedRevisionId !== input.facts.accepted()?.acceptedRevisionId ||
    (currentFacts?.installedChecker !== undefined &&
      installedChecker.retainsAccepted(currentFacts.installedChecker))
      ? undefined
      : currentFacts?.checkerOpen;
  /**
   * The kept inputs adopted and settled accepted. Recovery kept them only after the selected
   * checker's derivation context matched the facts', so the revision's recorded verdict holds.
   */
  const openAndSettleChecker = async (
    inputs: AcceptedCheckerOpenInputsV1,
    signal: AbortSignal,
  ): Promise<
    | Readonly<{
        kind: "opened";
        candidate: InstalledCheckerVerdictProofV1;
        work: ProjectInstalledCheckerWorkV1;
      }>
    | Readonly<{
        kind: "held";
        diagnostics: readonly [RepairedColdFactDiagnostic, ...RepairedColdFactDiagnostic[]];
        work: ProjectInstalledCheckerWorkV1;
      }>
  > => {
    const checked = await installedChecker.adopting(inputs.facts, inputs.targets, signal);
    if (checked.kind === "cold-required") {
      return Object.freeze({
        kind: "held",
        diagnostics: [
          diagnosticFromUnknown(
            new TypeError("installed checker open lost its compiler state"),
            "installed-check",
          ),
        ] as const,
        work: checked.work,
      });
    }
    if (checked.kind !== "checked") {
      return Object.freeze({
        kind: "held",
        diagnostics: checkerDiagnostics(checked.diagnostics, { facts: inputs.facts }),
        work: checked.work,
      });
    }
    const settled = await installedChecker.settle(checked.candidate, "accepted", signal);
    const work = mergeProjectInstalledCheckerWorkV1(checked.work, settled.work)!;
    return settled.kind === "held"
      ? Object.freeze({ kind: "held", diagnostics: checkerDiagnostics(settled.diagnostics), work })
      : Object.freeze({ kind: "opened", candidate: checked.candidate, work });
  };
  /**
   * The accepted revision whose adoption held. Its edits check their candidate whole instead of
   * adopting again.
   */
  let heldAdoption: string | undefined;
  /**
   * Starts the one open. A failure resets the provider and keeps the inputs; a hold marks the
   * revision, so its edits check their candidate whole.
   */
  const startCheckerOpen = (
    inputs: AcceptedCheckerOpenInputsV1,
    signal: AbortSignal,
  ): Promise<AcceptedCheckerOpenV1> => {
    const run = (async (): Promise<AcceptedCheckerOpenV1> => {
      try {
        let result: AcceptedCheckerOpenV1;
        try {
          const opened = await openAndSettleChecker(inputs, signal);
          if (
            opened.kind === "opened" &&
            currentFacts?.snapshot.accepted.acceptedRevisionId === inputs.acceptedRevisionId
          ) {
            currentFacts = Object.freeze({ ...currentFacts, installedChecker: opened.candidate });
            return Object.freeze({ kind: "opened", work: opened.work });
          }
          result =
            opened.kind === "opened"
              ? Object.freeze({ kind: "none", work: opened.work })
              : signal.aborted
                ? Object.freeze({ kind: "cancelled", work: opened.work })
                : Object.freeze({
                    kind: opened.kind,
                    diagnostics: opened.diagnostics,
                    work: opened.work,
                  });
        } catch (error) {
          result = Object.freeze({
            kind: signal.aborted ? "cancelled" : "held",
            diagnostics: [
              signal.aborted
                ? preparationFaultDiagnostic(error, "installed-check")
                : diagnosticFromUnknown(error, "installed-check"),
            ],
            work: Object.freeze({ ...emptyProjectInstalledCheckerWorkV1(), unknownOperations: 1 }),
          });
        }
        await installedChecker.reset().catch(() => undefined);
        if (result.kind === "held") heldAdoption = inputs.acceptedRevisionId;
        return result;
      } finally {
        checkerOpen = undefined;
      }
    })();
    checkerOpen = run;
    return run;
  };
  const handoffs = new WeakMap<object, PreparedRevisionHandoffV1>();
  const settlements = new WeakMap<
    object,
    {
      readonly provider: ProjectColdStyleProvider;
      readonly value: BoundColdStyleSettlementV2;
      readonly style: PreparedColdStyleV1;
      settled?: Parameters<PrivatePreparationSettlementV1["settle"]>[1];
    }
  >();
  interface AcceptedCandidateV1 {
    readonly owner: Pick<ColdProjectRevisionPreparer, "retainAccepted" | "releasePrepared">;
    readonly core: ColdPreparedRevision;
    /**
     * A restore or a startup configuration upgrade: its facts, derived by the release-upgrade
     * core, are kept in `core` at commit.
     */
    readonly retainInCore: boolean;
    readonly facts: CompleteColdFactsV1;
    readonly correspondence: ColdPreparedRevision["correspondence"];
    readonly style: PreparedColdStyleV1 | null;
    /**
     * Its pending checker candidate. Absent for a refused candidate kept as a basis, and once a
     * later preparation of its call took it (a chained check superseded it, or a check from the
     * accepted revision abandoned it first): it can then only be released, and its successors
     * check from the accepted revision.
     */
    installedChecker?: InstalledCheckerVerdictProofV1;
    readonly revision: PreparedRevisionV3;
    settled?: Parameters<PrivatePreparationSettlementV1["settle"]>[1];
  }
  const acceptedCandidates = new WeakMap<object, AcceptedCandidateV1>();

  /** Prepared revisions whose checker candidate is unsettled: the checker is theirs until then. */
  const unsettledCandidates = new Set<object>();

  /** `candidate`'s prepared fact frontier is `accepted`'s: its facts are that revision's facts. */
  const candidateFactsAre = (
    candidate: AcceptedCandidateV1,
    accepted: AcceptedProjectRevisionV3,
  ): boolean =>
    accepted.normalizedProjectRevisionId ===
      candidate.revision.normalizedProject.normalizedProjectRevisionId &&
    accepted.sourceManifestId === candidate.facts.source.manifest.manifestId &&
    accepted.projectAssetManifestId === candidate.facts.assets.manifest.manifestId &&
    accepted.derivedManifestId === candidate.facts.normalized.manifest.manifestId &&
    (candidate.style === null) === (accepted.styleRoot === undefined) &&
    (candidate.style === null ||
      candidate.style.binding.acceptedStyleStateId === accepted.styleRoot?.acceptedStyleStateId);

  /**
   * Facts of the current accepted revision between its commit and its settlement, which retains
   * them as `currentFacts`: serving may promote the revision in that window, and a page's
   * attachment check then asks for its support.
   */
  const committedFactsOf = (
    accepted: AcceptedProjectRevisionV3,
  ): CompleteColdFactsV1 | undefined => {
    if (!sameAcceptedRevision(input.facts.accepted(), accepted)) return undefined;
    for (const revision of unsettledCandidates) {
      const candidate = acceptedCandidates.get(revision);
      if (
        candidate?.installedChecker !== undefined &&
        candidate.settled === undefined &&
        candidateFactsAre(candidate, accepted)
      )
        return candidate.facts;
    }
    return undefined;
  };

  /**
   * Take `tip`'s checker candidate from it: a chained check supersedes it, any other check
   * `abandon`s it first. A failed abandon leaves the backend unknown: the next check starts a
   * fresh one.
   */
  const takeTipChecker = async (tip: AcceptedCandidateV1, abandon: boolean): Promise<void> => {
    const taken = tip.installedChecker;
    if (tip.settled !== undefined || taken === undefined) return;
    delete tip.installedChecker;
    unsettledCandidates.delete(tip.revision);
    if (!abandon) return;
    const abandoned = await abandonChecker(taken);
    if (abandoned.diagnostics !== undefined) await installedChecker.reset().catch(() => undefined);
  };

  const resetPartialRecovery = (): void => {
    // The discarded core's retained facts leave the shared cache with it.
    input.analysisCache?.clearClass("decoded");
    core = createColdProjectRevisionPreparer(input.facts, coreOptions);
    bindServerAnalysisCache();
    currentFacts = undefined;
  };

  /**
   * Finish the core's last fact retention (`settleRetention`): after serving, and before the core's
   * next use. A throw may follow a partial change, so the core is discarded and the next save
   * recovers the head from history, as for a failed restore retention.
   */
  const settleRetention = (): void => {
    try {
      core.settleRetention();
    } catch {
      resetPartialRecovery();
      workCount("gate.retention.failed");
    }
  };

  /**
   * The committed facts of a restore or a startup configuration upgrade, derived by the
   * release-upgrade core, kept in the ordinary core so the next save starts from them instead of
   * recovering the head. A release upgrade's are not: its explicit recovery must derive them. The
   * counters keep their restore names for both. The core's own retention guards
   * decide. A guard refusal changes nothing in the core: the lease is released (the facts are
   * forgotten) and the next save recovers the head. Any other throw may follow a
   * partial change, so the core is discarded and the next save recovers the head from history.
   * Neither turns the settled commit held.
   */
  const retainFullSnapshotFacts = (
    prepared: ColdPreparedRevision,
    accepted: AcceptedProjectRevisionV3,
  ): void => {
    settleRetention();
    try {
      core.acquirePrepared(prepared);
      try {
        core.retainAccepted(prepared, accepted);
        return;
      } catch (error) {
        if (!(error instanceof AcceptedFactRetentionRefusal)) throw error;
      }
      core.releasePrepared(prepared);
      workCount("gate.restore-facts.dropped");
    } catch {
      resetPartialRecovery();
      workCount("gate.restore-facts.failed");
    }
  };

  const discardRaw = async (
    style: PreparedColdStyleV1 | null,
  ): Promise<readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]] | undefined> => {
    if (style === null) return undefined;
    try {
      const discarded = await input.style.discardSettlement(style.settlement);
      return discarded.kind === "held" ? styleDiagnostics(discarded.diagnostics) : undefined;
    } catch (error) {
      return [diagnosticFromUnknown(error, "style-settlement")];
    }
  };

  /** Abandon `candidate`'s checker candidate, unless a successor derived from it already did. */
  const abandonOwnChecker = (candidate: AcceptedCandidateV1): ReturnType<typeof abandonChecker> =>
    candidate.installedChecker === undefined
      ? Promise.resolve(Object.freeze({ work: emptyProjectInstalledCheckerWorkV1() }))
      : abandonChecker(candidate.installedChecker);
  const abandonChecker = async (
    candidate: InstalledCheckerVerdictProofV1,
  ): Promise<
    Readonly<{
      work: ProjectInstalledCheckerWorkV1;
      diagnostics?: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
    }>
  > => {
    try {
      const abandoned = await installedChecker.settle(candidate, "abandoned");
      return abandoned.kind === "settled"
        ? Object.freeze({ work: abandoned.work })
        : Object.freeze({
            work: abandoned.work,
            diagnostics: checkerDiagnostics(abandoned.diagnostics),
          });
    } catch (error) {
      return Object.freeze({
        work: Object.freeze({ ...emptyProjectInstalledCheckerWorkV1(), unknownOperations: 1 }),
        diagnostics: [diagnosticFromUnknown(error, "installed-check")],
      });
    }
  };

  /**
   * Every terminal arm after a successful verdict: abandon the pending checked
   * candidate, then discard staged style. A failed cleanup is an explicit hold
   * and can never leave the successful proof retained.
   */
  const settleCheckedFailure = async (
    candidate: InstalledCheckerVerdictProofV1,
    style: PreparedColdStyleV1 | null,
    work: ProjectPreparationWorkReportV1,
    outcome: PreparationOutcome,
  ): Promise<PreparationAttempt> => {
    const abandoned = await abandonChecker(candidate);
    const settledWork = withInstalledCheckerWork(work, abandoned.work);
    const cleanup = await discardRaw(style);
    const failures = abandoned.diagnostics ?? cleanup;
    if (failures === undefined) return { outcome, work: settledWork };
    // A failed abandon or discard is systemic, so this attempt holds. The
    // original outcome's diagnostics are carried, not replaced: an author
    // whose patch was refused must still be told what to repair rather than
    // only that the host broke.
    const original: readonly ColdFactDiagnostic[] =
      "diagnostics" in outcome ? outcome.diagnostics : Object.freeze([]);
    return {
      outcome: {
        kind: "held",
        diagnostics: [...original, ...failures] as [ColdFactDiagnostic, ...ColdFactDiagnostic[]],
        repairs: outcome.kind === "held" ? outcome.repairs : Object.freeze([]),
      },
      work: settledWork,
    };
  };

  /**
   * Compiler preparation only: owner analysis and lane inputs. Nothing here
   * compiles CSS, emits JavaScript or generates a server artifact.
   */
  const prepareOwners = async (
    raw: ColdAcceptedFactSnapshot["facts"],
    baseWork: DerivationWorkReport,
    signal: AbortSignal,
    warmBefore?: CompleteColdFactsV1,
    acceptedRevision?: AcceptedProjectRevisionV3,
    authoredSiteTransition?: ColdPreparedRevision["authoredSites"],
    catalogEvidence?: ColdPreparedRevision["catalogEvidence"],
    /** A relink successor: the client owners are linked again by the current ecosystem builder. */
    relink = false,
    /** A restart restore attempt's guard (`ColdPreparationOwnerProviderV1.prepareAccepted`). */
    restoreGuard?: ClientRestoreGuardV1,
    restoredFrame?: RestoredServerAnalysisFrameInputV1,
    /**
     * `warmBefore` is a candidate: the work items and changed paths from it, and the accepted
     * revision's completed facts.
     */
    chained?: Readonly<{
      workItems: readonly InvalidationWorkItemV1[];
      changedPaths: readonly string[];
      record: CompleteColdFactsV1;
    }>,
    /** The preparation audit's shadow (`PreparationAuditV1`). */
    shadow?: boolean,
  ): Promise<OwnerPreparationAttemptV1> => {
    const ownerWork = incrementalOwnerWorkV1(raw);
    const observe = (event: ProjectOwnerWorkEventV1) => {
      ownerWork.observe(event);
      input.observeIncrementalOwnerExtraction?.(event);
    };
    let attempt: ColdPreparationOwnerCompileAttemptV1;
    let warm: OwnerPreparationV1["warm"];
    try {
      if (warmBefore !== undefined) {
        const invalidations = chained?.workItems ?? retainedInvalidationScheduleV1(raw);
        if (invalidations === undefined) {
          throw new TypeError("warm preparation lost its authenticated invalidation schedule");
        }
        if (input.owners.prepareAffected === undefined) {
          throw new TypeError("warm preparation requires the addressed current-owner provider");
        }
        const beforeFacts = ownerFactSnapshotV1(warmBefore);
        const beforeOwners = warmBefore.ownerOutputs;
        const observeOwnerPath = (path: string) =>
          observe(Object.freeze({ kind: "producer-index-read" as const, path }));
        const currentEntry = currentClientEntrySelectionV1(
          beforeFacts,
          raw,
          invalidations.map((item) => item.owner),
          beforeOwners.client,
          observeOwnerPath,
        );
        const affectedPaths = currentEntry.affectedPaths;
        const currentCompilerFacts = currentOwnerCompilerFactsV1(
          raw,
          affectedPaths,
          currentEntry.entry,
          observeOwnerPath,
        );
        warm = Object.freeze({
          before: warmBefore,
          affectedPaths,
          ...(chained === undefined ? {} : { record: chained.record }),
        });
        attempt = await input.owners.prepareAffected(
          {
            beforeFacts,
            before: beforeOwners,
            ...(chained === undefined
              ? {}
              : {
                  record: Object.freeze({
                    normalizedProjectRevisionId:
                      chained.record.normalized.revision.normalizedProjectRevisionId,
                    client: chained.record.ownerOutputs.client,
                  }),
                  changedPaths: chained.changedPaths,
                }),
            ...(shadow === true ? { audit: true as const } : {}),
            prospective: raw,
            ...(authoredSiteTransition === undefined ? {} : { authoredSiteTransition }),
            ...(catalogEvidence === undefined ? {} : { catalogEvidence }),
            affectedPaths,
            workItems: invalidations,
            ...(relink ? { relink: true as const } : {}),
            currentEntryChanged: currentEntry.changed,
            currentCompilerFacts,
            observe,
          },
          signal,
        );
      } else if (acceptedRevision === undefined) {
        attempt = await input.owners.prepare(raw, signal, observe);
      } else {
        attempt = await input.owners.prepareAccepted(
          raw,
          acceptedRevision.head,
          signal,
          observe,
          acceptedRevision,
          restoreGuard,
          restoredFrame,
        );
      }
      if (attempt.kind === "prepared") {
        ownerWork.complete(attempt.prepared.completeReason);
        if (attempt.prepared.facts !== raw) {
          throw new TypeError("owner compiler preparation names another fact snapshot");
        }
        exactProjectInstalledCheckerRosterV1(attempt.prepared.requestedEcosystemSpecifiers);
      }
    } catch (error) {
      return factsFailure(error, "owner-preparation", baseWork, {
        incrementalOwners: ownerWork.work,
      });
    }
    if (signal.aborted)
      return { kind: "cancelled", work: baseWork, incrementalOwners: ownerWork.work };
    if (attempt.kind !== "prepared") {
      return attempt.kind === "cancelled" || attempt.kind === "stale"
        ? { kind: attempt.kind, work: baseWork, incrementalOwners: ownerWork.work }
        : {
            kind: attempt.kind,
            diagnostics: attempt.diagnostics,
            work: baseWork,
            incrementalOwners: ownerWork.work,
          };
    }
    return {
      kind: "prepared",
      value: Object.freeze({
        prepared: attempt.prepared,
        ownerWork,
        ...(warm === undefined ? {} : { warm }),
      }),
    };
  };

  /**
   * Private generation: style, owner emission from the prepared inputs, then
   * the catalog Tier-0 check and the owner-output check. Acceptance still requires a successful
   * verdict.
   */
  const emitFacts = async (
    raw: ColdAcceptedFactSnapshot["facts"],
    owners: OwnerPreparationV1,
    kind: "opening" | "ordinary-successor" | "portable-re-admission",
    acceptedStyle: AcceptedColdStyleMaterialV1 | undefined,
    baseWork: DerivationWorkReport,
    signal: AbortSignal,
    restore?: AnalysisSnapshotRestoreV1,
    timings?: PreparationTimings,
    stagedRecovery?: StagedColdStyleRecoveryV2,
    /** A chained preparation's tip: its unsettled style and the paths changed since its facts. */
    styleChain?: ProjectWarmStyleChainV1,
  ): Promise<CompleteFactsAttempt> => {
    let report = baseWork;
    // Style prepares from the accepted revision; a chained step continues its tip's style
    // (`prepareWarm`'s `chain`).
    const warmBefore = owners.warm?.record ?? owners.warm?.before;
    const ownerWork = owners.ownerWork;
    const observeOwner = (event: ProjectOwnerWorkEventV1) => {
      ownerWork.observe(event);
      input.observeIncrementalOwnerExtraction?.(event);
    };
    let styleAttempt:
      | Awaited<ReturnType<ProjectColdStyleProvider["prepare"]>>
      | ProjectWarmStylePrepareAttempt
      | undefined;
    let incrementalStyle: WarmStyleWork | undefined;
    const stopStyle = timings?.start("style-preparation");
    try {
      const prospectiveSelectsStyle =
        acceptedStyle === undefined && currentProjectSelectsStyleV1(raw);
      const opensStyle = acceptedStyle === undefined && prospectiveSelectsStyle;
      if (warmBefore !== undefined && acceptedStyle === undefined && !prospectiveSelectsStyle) {
        styleAttempt = undefined;
      } else if (
        warmBefore !== undefined &&
        acceptedStyle !== undefined &&
        input.style.prepareWarm !== undefined &&
        warmBefore.derivationContextId === raw.derivationContextId
      ) {
        const warmAttempt = await input.style.prepareWarm(
          {
            before: warmBefore,
            prospective: raw,
            accepted: acceptedStyle,
            ...(styleChain === undefined ? {} : { chain: styleChain }),
          },
          signal,
        );
        styleAttempt = warmAttempt;
        incrementalStyle = warmAttempt.work;
      } else {
        styleAttempt = await input.style.prepare(
          {
            // The project's first selected stylesheet opens the style lifecycle
            // even when the enclosing project revision is a successor.
            kind: opensStyle ? "opening" : kind,
            facts: raw,
            ...(acceptedStyle === undefined ? {} : { accepted: acceptedStyle }),
            ...(stagedRecovery === undefined ? {} : { stagedRecovery }),
          },
          signal,
        );
      }
    } catch (error) {
      return {
        kind: "held",
        diagnostics: [diagnosticFromUnknown(error, "style-preparation")],
        work: report,
        incrementalOwners: ownerWork.work,
      };
    } finally {
      stopStyle?.();
    }
    if (styleAttempt !== undefined) report = mergeColdStyleWork(report, styleAttempt.work);
    const style = styleAttempt?.kind === "prepared" ? styleAttempt.style : null;
    if (styleAttempt?.kind === "cancelled" || signal.aborted) {
      const cleanup = await discardRaw(style);
      if (cleanup !== undefined) {
        return {
          kind: "held",
          diagnostics: cleanup,
          cleanupDiagnostics: cleanup,
          work: report,
          incrementalStyle,
          incrementalOwners: ownerWork.work,
        };
      }
      return {
        kind: "cancelled",
        work: report,
        incrementalStyle,
        incrementalOwners: ownerWork.work,
      };
    }
    if (styleAttempt?.kind === "refused" || styleAttempt?.kind === "held") {
      return {
        kind: styleAttempt.kind,
        diagnostics: styleAttempt.diagnostics,
        work: report,
        incrementalStyle,
        incrementalOwners: ownerWork.work,
      };
    }
    if (styleAttempt?.kind === "cold-required") {
      return {
        kind: "cold-required",
        reason: "style-compiler-frontier-missing",
        work: report,
        incrementalStyle,
        incrementalOwners: ownerWork.work,
      };
    }
    let emitted: ColdPreparationOwnerAttemptV1;
    // Stored closure facts serve only this attempt, which the comparison below checks; the facts
    // it read stay with their owners. A failure after reading one may come from it.
    let closureFactsRead = false;
    const releaseClosureFacts = () => {
      if (restore?.compileJobs !== undefined)
        closureFactsRead ||= releaseRestoredClientClosureFactsV1(restore.compileJobs);
    };
    const stopEmission = timings?.start("server-client-emission");
    // The owners compile and link one after another; the transform Worker's idle chunk scans wait
    // for the end, so no owner's requests wait for a scan started between two owners.
    const releaseIdleScans = holdClientTransformIdleScansV1();
    try {
      const compileJobs = restore?.compileJobs;
      const serverEmissions = restore?.serverEmissions;
      emitted = await input.owners.emit(raw, owners.prepared, signal, observeOwner, restore);
      // Restored compile outputs, server module emissions and facts (which decide what is
      // compiled) become served code only when the owners they produce reproduce the accepted
      // record's client and server artifact authority ids. Restored native SSR outputs
      // are served only through the UI artifact, which the server artifact names by
      // content id, so the server id binds every SSR module linked from them. The server id
      // hashes the artifact bytes: each restored module's source, re-import facts and project
      // edges exactly, its capability and package edges as a union over modules. Checks the
      // attempt skipped (`restore.guard.used`) rest on the same comparison. The outer recovery retries once with every snapshot reuse family disabled.
      const restoredFacts = isRestoredNormalizationFactsV1(raw);
      if (
        emitted.kind === "prepared" &&
        (compileJobs !== undefined ||
          serverEmissions !== undefined ||
          restoredFacts ||
          restore?.guard.used === true)
      ) {
        const ids = acceptedArtifactAuthorityIdsV1(emitted.owners);
        if (
          restore === undefined ||
          ids.clientArtifactAuthorityId !== restore.accepted.clientArtifactAuthorityId ||
          ids.serverArtifactAuthorityId !== restore.accepted.serverArtifactAuthorityId
        ) {
          throw new ClientAnalysisRestoreRejectedError(
            compileJobs !== undefined || serverEmissions !== undefined
              ? "restored compile outputs or server emissions differ from accepted artifacts"
              : restoredFacts
                ? "restored facts differ from accepted artifacts"
                : "a guarded restore attempt differs from accepted artifacts",
          );
        }
        // The outputs and link scans the attempt restored reproduced the accepted artifacts;
        // they enter the process stores, as a cold restart's would, once recovery accepts it.
        const acceptance =
          compileJobs === undefined
            ? undefined
            : restoredClientCompileJobsAcceptanceV1(compileJobs);
        if (acceptance !== undefined) restore.guard.use(acceptance);
      }
      if (emitted.kind === "prepared") acceptClientRevisionAcceptedModuleV1(emitted.owners.client);
    } catch (error) {
      releaseClosureFacts();
      // A failure met after the abort (the client compile's `ClientEmissionCancelledError`) is the
      // preparation's cancellation, which the arm below takes: no diagnostic of it is shown.
      if (!signal.aborted) {
        const cleanup = await discardRaw(style);
        return factsFailure(error, "owner-emission", report, {
          incrementalStyle,
          incrementalOwners: ownerWork.work,
          ...(cleanup === undefined ? {} : { cleanup }),
          // A throw while emitting restored server modules or closure facts may come from them.
          ...(error instanceof ClientAnalysisRestoreRejectedError ||
          restore?.serverEmissions !== undefined ||
          closureFactsRead
            ? { analysisRestoreRejected: true as const }
            : {}),
        });
      }
      emitted = { kind: "cancelled" };
    } finally {
      releaseIdleScans();
      releaseClosureFacts();
      stopEmission?.();
    }
    if (signal.aborted || emitted.kind !== "prepared") {
      const cleanup = await discardRaw(style);
      const incrementalOwners = ownerWork.work;
      if (cleanup !== undefined) {
        return {
          kind: "held",
          diagnostics: cleanup,
          cleanupDiagnostics: cleanup,
          work: report,
          incrementalStyle,
          incrementalOwners,
        };
      }
      if (signal.aborted || emitted.kind === "cancelled") {
        return { kind: "cancelled", work: report, incrementalStyle, incrementalOwners };
      }
      if (emitted.kind === "stale")
        return { kind: "stale", work: report, incrementalStyle, incrementalOwners };
      return {
        ...(closureFactsRead ? { analysisRestoreRejected: true as const } : {}),
        kind: emitted.kind as "refused" | "held",
        diagnostics: (
          emitted as Extract<ColdPreparationOwnerAttemptV1, { readonly kind: "refused" | "held" }>
        ).diagnostics,
        work: report,
        incrementalStyle,
        incrementalOwners,
      };
    }
    const emittedOwners = emitted.owners;
    const stopJoin = timings?.start("catalog-completion");
    try {
      // The catalog Tier-0 check and the owner-output completion.
      let completed: OwnerCompleteFactsV1;
      try {
        completed = measureSourceView(
          report,
          (next) => {
            report = next;
          },
          () => {
            checkCatalogTier0V1(
              input.solidCatalog,
              raw,
              owners.warm?.affectedPaths ?? null,
              owners.warm === undefined
                ? undefined
                : (operation, path) => {
                    observeOwner(
                      operation === "lookup"
                        ? Object.freeze({ kind: "producer-index-read", path })
                        : Object.freeze({ kind: "catalog-site", path }),
                    );
                  },
            );
            return withOwnerOutputsV1(raw, emittedOwners, owners.warm?.affectedPaths ?? null);
          },
        );
      } catch (error) {
        const cleanup = await discardRaw(style);
        return factsFailure(error, "catalog-completion", report, {
          incrementalStyle,
          incrementalOwners: ownerWork.work,
          ...(cleanup === undefined ? {} : { cleanup }),
        });
      }
      return {
        kind: "complete",
        value: {
          facts: completed,
          style,
          ecosystem: emittedOwners.client.ecosystem?.identity ?? null,
          work: report,
          incrementalStyle,
          incrementalOwners: ownerWork.work,
        },
      };
    } finally {
      stopJoin?.();
    }
  };

  const terminalPreparation = (
    attempt: Exclude<CompleteFactsAttempt, { readonly kind: "complete" }>,
  ): PreparationAttempt => {
    const work = publicWork(attempt.work, attempt.incrementalStyle, attempt.incrementalOwners);
    if (attempt.kind === "cancelled") return { outcome: { kind: "cancelled" }, work };
    if (attempt.kind === "stale") return { outcome: { kind: "stale", repair: REFRESH }, work };
    if (attempt.kind === "cold-required") {
      return { outcome: { kind: "cold-required", reason: attempt.reason }, work };
    }
    if (attempt.kind === "refused") {
      return { outcome: { kind: "refused", diagnostics: attempt.diagnostics }, work };
    }
    return {
      outcome: { kind: "held", diagnostics: attempt.diagnostics, repairs: Object.freeze([]) },
      work,
    };
  };

  /**
   * The first edit after a recovery opens the checker by adopting the accepted revision, then runs
   * its successor over that proof, so the edit's own check covers its closure only. When the
   * revision's adoption held, the edit does not adopt again: it gets `held` and checks its
   * candidate whole.
   */
  const openCheckerForEdit = (
    inputs: AcceptedCheckerOpenInputsV1,
    signal: AbortSignal,
  ): Promise<AcceptedCheckerOpenV1> =>
    heldAdoption === inputs.acceptedRevisionId
      ? Promise.resolve(Object.freeze({ kind: "held", work: emptyProjectInstalledCheckerWorkV1() }))
      : startCheckerOpen(inputs, signal);

  /** One preparation; `onPrepared` receives the prepared revision the core produced. */
  /** The style chain of a preparation derived from `tip` (`chained`): its unsettled style. */
  const styleChainOf = (
    tip: AcceptedCandidateV1 | undefined,
    chained: Readonly<{ changedPaths: readonly string[] }> | undefined,
  ): ProjectWarmStyleChainV1 | undefined => {
    const tipStyle = tip === undefined ? undefined : settlements.get(tip.revision);
    return chained === undefined || tipStyle === undefined || tipStyle.settled !== undefined
      ? undefined
      : Object.freeze({
          basis: tipStyle.value,
          before: tip!.facts,
          changedPaths: chained.changedPaths,
        });
  };

  /**
   * One preparation. `exit` receives the checker work of an early check that an exit before the
   * verdict branch waited for and abandoned, which `prepareOnce` adds to the attempt's report.
   */
  const prepareAttempt = async (
    exit: { work?: ProjectInstalledCheckerWorkV1 },
    request: PreparationRequest,
    signal: AbortSignal,
    onPrepared: (prepared: ColdPreparedRevision | undefined) => void,
    timings: PreparationTimings,
    templateFill?: ProjectOperationsDerivationV1,
    /** The derivation basis: a clean candidate of this preparer (`prepare`'s `basis`). */
    tip?: AcceptedCandidateV1,
    /** Hears what became of `tip`; a context retry hears again. */
    onBasis?: (outcome: DerivationBasisOutcomeV1) => void,
    /** The preparation audit (`prepare`): it hears the emission, where the shadow stops. */
    audit?: PreparationAuditV1,
    /** `prepare`'s `keepRefused`. */
    keepRefused = false,
  ): Promise<PreparationAttempt> => {
    const fullSnapshot = request.kind === "project-upgrade" || request.kind === "project-restore";
    const upgrading = request.kind === "project-upgrade";
    const relinking = request.kind === "project-relink";
    // Before the core is read: a retention that fails here discards it.
    settleRetention();
    const owner = fullSnapshot ? upgradeCore.owner : core;
    const upgradeBasis = upgrading ? input.facts.accepted() : undefined;
    const result = await timings.measure("fact-derivation", (): Promise<ColdPreparationAttempt> =>
      "source" in request && "snapshot" in request
        ? upgradeCore.prepare(request, signal)
        : core.prepare(
            request,
            signal,
            templateFill,
            tip === undefined ? undefined : { prepared: tip.core, observe: onBasis ?? (() => {}) },
          ),
    );
    if (result.kind === "normalized-source-noop") {
      return {
        outcome: {
          kind: "normalized-source-noop",
          snapshot: result.snapshot,
          ...(result.rewrittenPaths === undefined ? {} : { rewrittenPaths: result.rewrittenPaths }),
        },
        work: publicWork(result.work),
      };
    }
    if (result.kind !== "prepared") {
      if (result.kind === "cancelled") {
        return { outcome: { kind: "cancelled" }, work: publicWork(result.work) };
      }
      if (result.kind === "stale") {
        return { outcome: { kind: "stale", repair: REFRESH }, work: publicWork(result.work) };
      }
      if (result.kind === "cold-required") {
        return {
          outcome: { kind: "cold-required", reason: result.reason },
          work: publicWork(result.work),
        };
      }
      if (result.kind === "refused") {
        return {
          outcome: { kind: "refused", diagnostics: result.diagnostics },
          work: publicWork(result.work),
        };
      }
      if ("repairs" in result) {
        return {
          outcome: {
            kind: "held",
            diagnostics: result.diagnostics,
            repairs: result.repairs,
          },
          work: publicWork(result.work),
        };
      }
      return { outcome: { kind: result.kind, repair: REFRESH }, work: publicWork(result.work) };
    }

    onPrepared(result.prepared);
    let handedOff = false;
    let stopBinding: (() => void) | undefined;
    /** The check started before owner preparation, and whether the verdict branch took it. */
    let early: Readonly<{ check: InstalledCheckerEarlyCheckV1; onTip: boolean }> | undefined;
    let earlyTaken = false;
    let earlySelectionWork: ProjectInstalledCheckerWorkV1 | undefined;
    let earlyAuthorityChanged = false;
    try {
      const occurrenceRequest = result.prepared.occurrenceRequest;
      const acceptedId =
        occurrenceRequest.kind === "successor"
          ? occurrenceRequest.from.acceptedRevisionId
          : undefined;
      const accepted = acceptedId === undefined ? undefined : factsOf(acceptedId);
      if (!upgrading && result.prepared.input.kind !== "opening" && accepted === undefined) {
        // A basis overtaken during fact derivation has no facts because it is no longer current.
        if (acceptedId !== undefined && input.facts.accepted()?.acceptedRevisionId !== acceptedId) {
          return { outcome: { kind: "stale", repair: REFRESH }, work: publicWork(result.work) };
        }
        return {
          outcome: { kind: "cold-required", reason: "accepted-facts-missing" },
          work: publicWork(result.work),
        };
      }
      const raw = result.prepared;
      const rawFacts = raw.facts;
      // A candidate derived from the tip derives its owners from the tip's.
      const chained =
        result.derivation === undefined || tip === undefined || accepted === undefined
          ? undefined
          : Object.freeze({ ...result.derivation, record: accepted.snapshot.facts });
      const warmBefore = upgrading
        ? undefined
        : chained === undefined
          ? accepted?.snapshot.facts
          : tip!.facts;
      const authorityContextChanged =
        accepted !== undefined &&
        accepted.snapshot.facts.derivationContextId !== rawFacts.derivationContextId;
      // 0. The successor check starts before compiler preparation, under the basis targets, so the
      // checker computes in its own process while this thread prepares owners
      // (`type-check-beside-owner-preparation.md`). Openings, upgrades, restores, relinks, a changed
      // context or authority, a checker open still owed and the audit shadow check after it.
      if (
        !fullSnapshot &&
        !relinking &&
        audit?.shadow !== true &&
        raw.input.kind !== "opening" &&
        accepted !== undefined &&
        !authorityContextChanged
      ) {
        // `select` can close the backend, so it waits for an open in flight.
        await checkerOpenSettled(signal);
        if (!signal.aborted && checkerOpenInputs() === undefined) {
          let selected: ProjectInstalledCheckerRosterSelectionV1 | undefined;
          try {
            selected = await timings.measure("checker-selection", () =>
              installedChecker.select([], request.derivationContext),
            );
          } catch {
            // The late selection meets the same failure, after owner preparation, as before.
          }
          earlySelectionWork = selected?.work;
          if (selected?.authorityChanged === true) earlyAuthorityChanged = true;
          else if (selected !== undefined && selected.context.id === request.derivationContext.id) {
            // A chained check supersedes the tip's checker candidate; any other abandons it first.
            const tipChecker = tip?.installedChecker;
            const onTip =
              chained !== undefined &&
              tipChecker !== undefined &&
              installedChecker.chainable(tipChecker);
            const chain = onTip
              ? Object.freeze({
                  basis: tipChecker!,
                  changedPaths: chained!.changedPaths,
                  affectedPaths: chained!.affectedPaths,
                })
              : undefined;
            // A changed path that owns basis targets checks after owner preparation, as before.
            if (installedChecker.earlyTargetsHold(rawFacts, chain)) {
              if (chained !== undefined && tipChecker !== undefined && !onTip)
                workCount("gate.chain.checker-reset");
              if (tip !== undefined) await takeTipChecker(tip, !onTip);
              const stopVerdict = timings.start("checker-verdict");
              const check = installedChecker.earlySuccessor(
                onTip ? tip!.facts : accepted.snapshot.facts,
                rawFacts,
                new AbortController().signal,
                templateFill,
                chain,
              );
              void check.checked.then(stopVerdict, stopVerdict);
              early = Object.freeze({ check, onTip });
              await check.sent;
            } else workCount("gate.checker.early.declined");
          }
        }
      }
      // 1. Compiler preparation: analysis and lane inputs, no generation.
      const owners = await timings.measure("owner-preparation", () =>
        prepareOwners(
          rawFacts,
          result.work,
          signal,
          warmBefore,
          undefined,
          raw.authoredSites,
          raw.catalogEvidence,
          relinking,
          undefined,
          undefined,
          chained,
          audit?.shadow,
        ),
      );
      if (owners.kind !== "prepared") return terminalPreparation(owners);
      const ownerWork = owners.value.ownerWork;
      if (audit?.shadow === true) {
        // The shadow stops at emission: the checker holds the chained candidate.
        const emitted = await emitFacts(
          rawFacts,
          owners.value,
          "ordinary-successor",
          accepted?.style,
          result.work,
          signal,
        );
        audit.report(emissionSummary(raw, emitted, accepted?.snapshot.facts));
        if (emitted.kind === "complete") await discardRaw(emitted.value.style);
        if (audit.check !== undefined) {
          const complete = await installedChecker.checkIsolated(
            rawFacts,
            preparedOptimisticTargetsV1(owners.value.prepared),
            signal,
          );
          audit.check(checkSummary(complete.kind, complete.diagnostics));
        }
        return { outcome: { kind: "cancelled" }, work: publicWork(result.work) };
      }
      // A check from the accepted revision abandons the tip's checker candidate first.
      if (tip !== undefined && chained === undefined) await takeTipChecker(tip, true);
      // 2. The checker selected for the request's context, with the prepared roster's evidence.
      // `select` can close the backend, so it waits for an open in flight.
      await checkerOpenSettled(signal);
      if (signal.aborted) {
        return {
          outcome: { kind: "cancelled" },
          work: publicWork(result.work, undefined, ownerWork.work),
        };
      }
      let selection: ProjectInstalledCheckerRosterSelectionV1;
      try {
        selection = await timings.measure("checker-selection", () =>
          installedChecker.select(
            owners.value.prepared.requestedEcosystemSpecifiers,
            request.derivationContext,
          ),
        );
      } catch (error) {
        return {
          outcome: {
            kind: "held",
            diagnostics: [diagnosticFromUnknown(error, "installed-check")],
            repairs: Object.freeze([]),
          },
          work: publicWork(result.work, undefined, ownerWork.work),
        };
      }
      // The selected context names the request's dependency state and configuration, never its
      // roster: another one means the request was issued under another dependency state.
      if (selection.context.id !== request.derivationContext.id) {
        return {
          outcome: { kind: "stale", repair: REFRESH },
          work: publicWork(result.work, undefined, ownerWork.work, selection.work),
        };
      }
      const authorityChanged = selection.authorityChanged || earlyAuthorityChanged;
      // A changed authority closed the backend that held the tip's checker candidate.
      if (tip !== undefined && authorityChanged) await takeTipChecker(tip, false);
      // 3–4. Check and generate this final unchanged-context candidate concurrently.
      const preparedOptimisticTargets = preparedOptimisticTargetsV1(owners.value.prepared);
      /** The check runs on the tip's installed documents (`chained-call-preparation.md` §2.5). */
      let checkedOnTip = false;
      // Both branches settle before any terminal result. Generation owns its staged
      // style until it completes; no handoff or revision binding is reachable until the
      // checker accepts the same prepared inputs. A request in flight never sees this preparation's
      // abort: an aborted request closes its backend, and an aborted settle leaves its candidate
      // unsettled, either of which would break the next preparation. The abort is read before a
      // request starts and after the verdict, and a checked candidate is then abandoned like
      // any other failure.
      const checkerSignal = new AbortController().signal;
      /**
       * The early check's verdict when it checked under the prepared targets, or held or went cold;
       * otherwise its candidate is abandoned and the check runs again from the accepted revision
       * with them (`checker-recheck`).
       */
      const adoptEarly = async (
        started: NonNullable<typeof early>,
      ): Promise<Awaited<ReturnType<ProjectInstalledCheckerVerdictProviderV1["successor"]>>> => {
        const { attempt, adopts } = await started.check.checked;
        // The same context selects the same authority: another one closed the backend under it.
        if (selection.authorityChanged) {
          return Object.freeze({
            kind: "held",
            diagnostics: Object.freeze([
              checkerFaultDiagnostic(
                new TypeError("installed checker authority changed under an early check"),
              ),
            ]),
            work: attempt.work,
          });
        }
        // A held or cold early check is the verdict: a held one may have closed the backend.
        if (
          attempt.kind === "held" ||
          attempt.kind === "cold-required" ||
          adopts(preparedOptimisticTargets)
        ) {
          workCount("gate.checker.early.adopted");
          checkedOnTip = started.onTip;
          return attempt;
        }
        workCount("gate.checker.early.targets-changed");
        const abandoned =
          attempt.kind === "checked" ? await abandonChecker(attempt.candidate) : undefined;
        if (abandoned?.diagnostics !== undefined) await installedChecker.reset().catch(() => {});
        const discarded = mergeProjectInstalledCheckerWorkV1(attempt.work, abandoned?.work)!;
        if (signal.aborted) {
          return Object.freeze({ kind: "held", diagnostics: Object.freeze([]), work: discarded });
        }
        const late = await timings.measure("checker-recheck", () =>
          installedChecker.successor(
            accepted!.snapshot.facts,
            rawFacts,
            preparedOptimisticTargets,
            checkerSignal,
            templateFill,
          ),
        );
        return Object.freeze({
          ...late,
          work: mergeProjectInstalledCheckerWorkV1(discarded, late.work)!,
        });
      };
      const earlyCheck = early;
      earlyTaken = true;
      const [verdict, emission] = await Promise.allSettled([
        earlyCheck !== undefined
          ? adoptEarly(earlyCheck)
          : timings.measure("checker-verdict", async () => {
              // A candidate derived from the tip checks the change from it on the tip's pending
              // candidate, which it supersedes; otherwise the tip's is abandoned first. A context
              // other than the accepted revision's opens completely (not chained: not built).
              const tipChecker = tip?.installedChecker;
              if (chained !== undefined && tipChecker !== undefined) {
                if (!authorityContextChanged && installedChecker.chainable(tipChecker)) {
                  await takeTipChecker(tip!, false);
                  checkedOnTip = true;
                  return installedChecker.successor(
                    tip!.facts,
                    rawFacts,
                    preparedOptimisticTargets,
                    checkerSignal,
                    templateFill,
                    Object.freeze({
                      basis: tipChecker,
                      changedPaths: chained.changedPaths,
                      affectedPaths: chained.affectedPaths,
                    }),
                  );
                }
                workCount("gate.chain.checker-reset");
                await takeTipChecker(tip!, true);
              }
              // Full re-admission starts a fresh checker lifecycle.
              if (upgrading || authorityContextChanged) await installedChecker.reset();
              if (upgrading || raw.input.kind === "opening" || authorityContextChanged) {
                return installedChecker.opening(rawFacts, preparedOptimisticTargets, checkerSignal);
              }
              const kept = authorityChanged ? undefined : checkerOpenInputs();
              const opened =
                kept === undefined ? undefined : await openCheckerForEdit(kept, checkerSignal);
              if (opened?.kind === "cancelled" || (opened?.kind === "held" && signal.aborted)) {
                return Object.freeze({
                  kind: "held",
                  diagnostics: opened.diagnostics ?? Object.freeze([]),
                  work: opened.work,
                });
              }
              if (opened?.kind === "held") {
                // No accepted proof to succeed: one complete check of the candidate, so an edit that
                // repairs the drift lands and any other is judged on the candidate's whole content.
                const checked = await installedChecker.opening(
                  rawFacts,
                  candidateOptimisticTargetsV1(kept!.targets, preparedOptimisticTargets, rawFacts),
                  checkerSignal,
                );
                return Object.freeze({
                  ...checked,
                  work: mergeProjectInstalledCheckerWorkV1(opened.work, checked.work)!,
                });
              }
              if (signal.aborted) {
                return Object.freeze({
                  kind: "held",
                  diagnostics: Object.freeze([]),
                  work: opened?.work ?? emptyProjectInstalledCheckerWorkV1(),
                });
              }
              const checked = await installedChecker.successor(
                accepted!.snapshot.facts,
                rawFacts,
                preparedOptimisticTargets,
                checkerSignal,
                templateFill,
              );
              return opened === undefined
                ? checked
                : Object.freeze({
                    ...checked,
                    work: mergeProjectInstalledCheckerWorkV1(opened.work, checked.work)!,
                  });
            }),
        emitFacts(
          rawFacts,
          owners.value,
          upgrading
            ? "portable-re-admission"
            : raw.input.kind === "opening"
              ? "opening"
              : "ordinary-successor",
          // Re-admission derives exact-current style under the new context.
          upgrading ? undefined : accepted?.style,
          result.work,
          signal,
          undefined,
          timings,
          undefined,
          styleChainOf(tip, chained),
        ),
      ]);
      const completed =
        emission.status === "fulfilled"
          ? emission.value
          : factsFailure(emission.reason, "owner-emission", result.work, {
              incrementalOwners: ownerWork.work,
            });
      audit?.report(emissionSummary(raw, completed, accepted?.snapshot.facts));
      const emittedWork = completed.kind === "complete" ? completed.value : completed;
      let work = withInstalledCheckerWork(
        publicWork(emittedWork.work, emittedWork.incrementalStyle, emittedWork.incrementalOwners),
        mergeProjectInstalledCheckerWorkV1(earlySelectionWork, selection.work)!,
      );
      // A failed checker has no successful proof to abandon, but a completed
      // speculative style still has a prospective frontier to discard.
      const discardEmission = async (outcome: PreparationOutcome): Promise<PreparationAttempt> => {
        const cleanup =
          completed.kind === "complete"
            ? await discardRaw(completed.value.style)
            : completed.cleanupDiagnostics;
        if (cleanup === undefined) return { outcome, work };
        const original = "diagnostics" in outcome ? outcome.diagnostics : [];
        return {
          outcome: {
            kind: "held",
            diagnostics: [...original, ...cleanup] as [ColdFactDiagnostic, ...ColdFactDiagnostic[]],
            repairs: Object.freeze([]),
          },
          work,
        };
      };
      /**
       * 6. Basis currency, policy facts, style binding and handoff of `revision`: undefined once
       * bound, else the outcome of the step that failed. Its policy work is added to `work`.
       */
      const bindRevision = async (
        revision: PreparedRevisionV3,
        value: CompleteFactsResult,
      ): Promise<PreparationOutcome | undefined> => {
        let remainedCurrent: boolean;
        try {
          remainedCurrent = upgrading
            ? upgradeBasis != null && sameAcceptedRevision(input.facts.accepted(), upgradeBasis)
            : raw.input.kind === "opening"
              ? input.facts.accepted() === null
              : accepted !== undefined &&
                sameAcceptedRevision(input.facts.accepted(), accepted.snapshot.accepted);
        } catch (error) {
          return {
            kind: "held",
            diagnostics: [diagnosticFromUnknown(error, "accepted-basis")],
            repairs: Object.freeze([]),
          };
        }
        if (!remainedCurrent) return { kind: "stale", repair: REFRESH };
        if (signal.aborted) return { kind: "cancelled" };
        let policy: PreparedProjectAdmissionPolicyFactsV1;
        const policyFactWork = emptyPolicyFactWork();
        try {
          policy = prepareProjectAdmissionPolicyFactsV1({
            facts: value.facts,
            ...(accepted === undefined ? {} : { acceptedFacts: accepted.snapshot.facts }),
            // A held start's upgrade: the head was never recovered here, so its facts are absent.
            ...(accepted === undefined && raw.changesAuthoredSource === true
              ? { unknownImpact: true as const }
              : {}),
            correspondence: raw.correspondence,
            observe: (event) => {
              observePolicyFactWork(policyFactWork, event);
              input.observePolicyFactProjection?.(event);
            },
          });
        } catch (error) {
          work = withPolicyFactWork(work, policyFactWork);
          return {
            kind: "held",
            diagnostics: [diagnosticFromUnknown(error, "policy-facts")],
            repairs: Object.freeze([]),
          };
        }
        work = withPolicyFactWork(work, policyFactWork);
        if (value.style !== null) {
          let bound: Awaited<ReturnType<ProjectColdStyleProvider["bindSettlement"]>>;
          try {
            const pending = input.style.bindSettlement(value.style.settlement, revision);
            bound = pending instanceof Promise ? await pending : pending;
          } catch (error) {
            return {
              kind: "held",
              diagnostics: [diagnosticFromUnknown(error, "style-settlement")],
              repairs: Object.freeze([]),
            };
          }
          if (bound.kind === "held") {
            return {
              kind: "held",
              diagnostics: styleDiagnostics(bound.diagnostics),
              repairs: Object.freeze([]),
            };
          }
          settlements.set(revision, {
            provider: input.style,
            value: bound.value,
            style: value.style,
          });
        }
        handoffs.set(
          revision,
          Object.freeze({
            ...(upgrading ? { fullSuccessorCensus: true as const } : {}),
            revision,
            facts: value.facts,
            ...(accepted === undefined ? {} : { acceptedFacts: accepted.snapshot.facts }),
            correspondence: raw.correspondence,
            ...(raw.authoredSites === undefined ? {} : { authoredSites: raw.authoredSites }),
            ...(raw.catalogEvidence === undefined ? {} : { catalogEvidence: raw.catalogEvidence }),
            ...(raw.rewrittenPaths === undefined ? {} : { rewrittenPaths: raw.rewrittenPaths }),
            policy,
            style: value.style,
            ...(raw.nativeContent === undefined ? {} : { nativeContent: raw.nativeContent }),
          }),
        );
        return undefined;
      };
      if (verdict.status === "rejected") {
        await installedChecker.reset().catch(() => undefined);
        work = withInstalledCheckerWork(
          work,
          Object.freeze({
            ...emptyProjectInstalledCheckerWorkV1(),
            unknownOperations: 1,
          }),
        );
        return discardEmission({
          kind: "held",
          diagnostics: [diagnosticFromUnknown(verdict.reason, "installed-check")],
          repairs: Object.freeze([]),
        });
      }
      const checkerAttempt = verdict.value;
      work = withInstalledCheckerWork(work, checkerAttempt.work);
      if (checkedOnTip && checkerAttempt.kind === "checked") audit?.check?.(checkSummary("ok", []));
      if (checkedOnTip && checkerAttempt.kind === "refused")
        audit?.check?.(checkSummary("refused", checkerAttempt.diagnostics));
      if (checkerAttempt.kind === "cold-required") {
        return discardEmission({
          kind: "cold-required",
          reason: "installed-checker-state-missing",
        });
      }
      if (checkerAttempt.kind !== "checked") {
        const diagnostics = checkerDiagnostics(checkerAttempt.diagnostics, { facts: rawFacts });
        if (signal.aborted) return discardEmission({ kind: "cancelled" });
        // Admission does not depend on a passing check (types are erased), so a user-fault
        // emission refusal reports beside the type errors instead of after their repair.
        const emissionRefusal =
          checkerAttempt.kind === "refused" &&
          completed.kind === "refused" &&
          completed.cleanupDiagnostics === undefined
            ? completed.diagnostics
            : [];
        const outcome: PreparationOutcome =
          checkerAttempt.kind === "refused"
            ? { kind: "refused", diagnostics: [...diagnostics, ...emissionRefusal] }
            : { kind: "held", diagnostics, repairs: Object.freeze([]) };
        // Only the checker refused (`keepRefused`): the candidate is completed as a prepared one
        // is, with its handoff, policy facts and bound style, but no checker candidate, and kept
        // as a derivation basis. A failure to complete it keeps nothing.
        if (!keepRefused || checkerAttempt.kind !== "refused" || completed.kind !== "complete")
          return discardEmission(outcome);
        let basis: PreparedRevisionV3;
        try {
          requireSelectedProjectInstalledCheckerEcosystemV1(selection, completed.value.ecosystem);
          stopBinding = timings.start("revision-binding");
          basis = measureSourceView(
            work,
            (next) => {
              work = publicWork(
                next,
                completed.value.incrementalStyle,
                completed.value.incrementalOwners,
                work.installedChecker,
              );
            },
            () => preparedRevisionOf(raw, completed.value),
          );
        } catch {
          return discardEmission(outcome);
        }
        // A stale, cancelled or held binding reports the plain checker refusal, with no basis.
        if ((await bindRevision(basis, completed.value)) !== undefined)
          return discardEmission(outcome);
        acceptedCandidates.set(basis, {
          owner,
          core: raw,
          retainInCore: false,
          facts: completed.value.facts,
          correspondence: raw.correspondence,
          style: completed.value.style,
          revision: basis,
        });
        handedOff = true;
        workCount("gate.chain.kept-refused");
        return { outcome: { kind: "refused", diagnostics, basis }, work };
      }
      const checkerCandidate = checkerAttempt.candidate;
      // From here every terminal arm abandons the pending checked candidate.
      if (completed.kind !== "complete") {
        return settleCheckedFailure(
          checkerCandidate,
          null,
          work,
          terminalPreparation(completed).outcome,
        );
      }
      const checkerWork = work.installedChecker!;
      // 5. Emission consumed the checked inputs; its package metadata must name
      // the selected membership. A mismatch holds and never rechecks.
      try {
        requireSelectedProjectInstalledCheckerEcosystemV1(selection, completed.value.ecosystem);
      } catch (error) {
        return settleCheckedFailure(checkerCandidate, completed.value.style, work, {
          kind: "held",
          diagnostics: [diagnosticFromUnknown(error, "ecosystem-selection")],
          repairs: Object.freeze([]),
        });
      }

      work = withInstalledCheckerWork(
        publicWork(
          completed.value.work,
          completed.value.incrementalStyle,
          completed.value.incrementalOwners,
        ),
        checkerWork,
      );
      if (signal.aborted) {
        return settleCheckedFailure(checkerCandidate, completed.value.style, work, {
          kind: "cancelled",
        });
      }
      // 6. Prepared revision, basis currency, policy, style binding, handoff.
      stopBinding = timings.start("revision-binding");
      let revision: PreparedRevisionV3;
      try {
        revision = measureSourceView(
          work,
          (next) => {
            work = publicWork(
              next,
              completed.value.incrementalStyle,
              completed.value.incrementalOwners,
              work.installedChecker,
            );
          },
          () => preparedRevisionOf(raw, completed.value),
        );
      } catch (error) {
        return settleCheckedFailure(checkerCandidate, completed.value.style, work, {
          kind: "held",
          diagnostics: [diagnosticFromUnknown(error, "revision-identity")],
          repairs: Object.freeze([]),
        });
      }
      const unbound = await bindRevision(revision, completed.value);
      if (unbound !== undefined)
        return settleCheckedFailure(checkerCandidate, completed.value.style, work, unbound);
      acceptedCandidates.set(revision, {
        owner,
        core: raw,
        retainInCore:
          request.kind === "project-restore" ||
          (request.kind === "project-upgrade" && request.startupConfiguration === true),
        facts: completed.value.facts,
        correspondence: raw.correspondence,
        style: completed.value.style,
        installedChecker: checkerCandidate,
        revision,
      });
      unsettledCandidates.add(revision);
      handedOff = true;
      return {
        outcome: { kind: "prepared", revision },
        work,
      };
    } finally {
      stopBinding?.();
      // An exit before the verdict branch (an owner refusal, a cancellation, a throw) waits for
      // the early check and abandons its candidate, so no check outlives its preparation.
      if (early !== undefined && !earlyTaken) {
        workCount("gate.checker.early.settled-after-owner-exit");
        const settled = await early.check.checked.then(
          (value) => value.attempt,
          () => undefined,
        );
        const abandoned =
          settled?.kind === "checked" ? await abandonChecker(settled.candidate) : undefined;
        if (abandoned?.diagnostics !== undefined || settled === undefined)
          await installedChecker.reset().catch(() => undefined);
        exit.work = mergeProjectInstalledCheckerWorkV1(
          mergeProjectInstalledCheckerWorkV1(earlySelectionWork, settled?.work),
          abandoned?.work,
        );
      } else if (!earlyTaken) exit.work = earlySelectionWork;
      if (!handedOff) {
        (audit?.shadow === true ? core : owner).releasePrepared(result.prepared);
      }
    }
  };

  const prepareOnce = async (
    ...args: Parameters<typeof prepareAttempt> extends [unknown, ...infer Rest] ? Rest : never
  ): Promise<PreparationAttempt> => {
    const exit: { work?: ProjectInstalledCheckerWorkV1 } = {};
    const attempt = await prepareAttempt(exit, ...args);
    return exit.work === undefined
      ? attempt
      : Object.freeze({ ...attempt, work: withInstalledCheckerWork(attempt.work, exit.work) });
  };

  const preparerValue: ProjectRevisionPreparer = {
    async prepare(
      request: PreparationRequest,
      signal: AbortSignal,
      templateFill?: ProjectOperationsDerivationV1,
      basis?: PreparedRevisionV3,
      keepRefused?: boolean,
    ): Promise<PreparationAttempt> {
      let prepared: ColdPreparedRevision | undefined;
      const timings = projectStageTimings<PreparationStage>(undefined, "gate.prepare");
      const tip = basis === undefined ? undefined : acceptedCandidates.get(basis);
      const chained = tip?.settled === undefined ? tip : undefined;
      // The tip can now only be released, and its style settles not-committed. A tip that
      // extended the accepted compiler first hands it back, before this preparation's style
      // needs it; a failed hand-back only costs a compiler reconstruction. A tip that reset the
      // accumulator settles after this preparation, which may continue its style and take its
      // compiler (`prepareWarm`'s `chain`).
      const releaseTipStyle = async (): Promise<void> => {
        const tipStyle = settlements.get(basis!);
        if (tipStyle === undefined || tipStyle.settled !== undefined) return;
        settlements.delete(basis!);
        await tipStyle.provider
          .settle(tipStyle.value, {
            kind: "not-committed",
            preparedRevisionId: basis!.preparedId,
          })
          .catch(() => undefined);
      };
      if (chained?.style?.binding.accumulatorReset === "none") await releaseTipStyle();
      let chain: DerivationBasisOutcomeV1 | undefined;
      let audited: string | undefined;
      let checked: string | undefined;
      const audit: PreparationAuditV1 | undefined =
        chained === undefined || !reuseAssertEnabled()
          ? undefined
          : Object.freeze({
              shadow: false,
              report: (summary: string) => (audited = summary),
              check: (summary: string) => (checked = summary),
            });
      beginPreparation();
      let attempt: PreparationAttempt;
      try {
        attempt = await prepareOnce(
          request,
          signal,
          (value) => {
            prepared = value;
          },
          timings,
          templateFill,
          chained,
          (outcome) => (chain = outcome),
          audit,
          keepRefused,
        );
        // A preparation that ended before its check leaves no tip a successor could chain on.
        if (chained !== undefined) await takeTipChecker(chained, true);
      } finally {
        if (chained !== undefined) await releaseTipStyle();
        endPreparation();
      }
      if (chain !== undefined)
        workCount(chain === "extended" ? "gate.chain.extended" : `gate.chain.reset.${chain}`);
      if (audit !== undefined && !signal.aborted)
        await auditChained(
          request,
          signal,
          templateFill,
          audited ?? outcomeSummary(attempt.outcome),
          checked,
        );
      attempt = Object.freeze({
        ...attempt,
        work: Object.freeze({
          ...attempt.work,
          stageDurationsMs: timings.snapshot(),
        }),
      });
      // BUG-005: a refusal of prepared candidate bytes addresses the agent's text.
      if (
        prepared === undefined ||
        (attempt.outcome.kind !== "refused" && attempt.outcome.kind !== "held")
      )
        return attempt;
      return Object.freeze({
        ...attempt,
        outcome: Object.freeze({
          ...attempt.outcome,
          diagnostics: agentPositionedPreparedDiagnosticsV1(prepared, attempt.outcome.diagnostics),
        }),
      });
    },

    async recover(
      basis: RecoveryBasis,
      reason: ColdReason,
      signal: AbortSignal,
    ): Promise<RecoveryAttempt> {
      recovering += 1;
      try {
        // An aborted caller stops waiting here; its recovery then cancels before any checker call.
        await checkerOpenSettled(signal);
        // A recovery that restored facts and then failed may have failed on
        // them; it runs once more on cold facts and counts the snapshot.
        const first = await recoverWith(basis, reason, signal, true);
        const outcome = first.attempt.outcome.kind;
        if (
          (!first.restoredFacts && !first.restoreRejected) ||
          (outcome !== "refused" && outcome !== "held") ||
          signal.aborted
        ) {
          return first.attempt;
        }
        const cold = (await recoverWith(basis, reason, signal, false)).attempt;
        return Object.freeze({
          ...cold,
          work: Object.freeze({
            ...cold.work,
            analysisSnapshotsRejected: cold.work.analysisSnapshotsRejected + 1,
          }),
        });
      } finally {
        recovering -= 1;
      }
    },
  };
  /** One recovery; with `restoreFacts`, the normal form may come from the analysis snapshot. */
  async function recoverWith(
    basis: RecoveryBasis,
    reason: ColdReason,
    signal: AbortSignal,
    restoreFacts: boolean,
  ): Promise<
    Readonly<{ attempt: RecoveryAttempt; restoredFacts: boolean; restoreRejected: boolean }>
  > {
    let restoredFacts = false;
    let restoreRejected = false;
    const guards: ClientRestoreGuardV1[] = [];
    const run = (async (): Promise<RecoveryAttempt> => {
      const loadSnapshot = snapshotLoader();
      settleRetention();
      const result = await core.recover(
        basis,
        reason,
        signal,
        restoreFacts
          ? { restoreNormalization: normalizationRestore(loadSnapshot) }
          : { rebuildFacts: true },
      );
      restoredFacts =
        result.kind === "recovered" &&
        result.recovered.some((snapshot) => isRestoredNormalizationFactsV1(snapshot.facts));
      if (result.kind !== "recovered") {
        if (result.kind === "cancelled") {
          return { outcome: { kind: "cancelled" }, work: publicWork(result.work) };
        }
        if (result.kind === "stale") {
          return { outcome: { kind: "stale", repair: REFRESH }, work: publicWork(result.work) };
        }
        if (result.kind === "refused") {
          return {
            outcome: { kind: "refused", diagnostics: result.diagnostics },
            work: publicWork(result.work),
          };
        }
        if ("diagnostics" in result) {
          return {
            outcome: { kind: "held", diagnostics: result.diagnostics },
            work: publicWork(result.work),
          };
        }
        return { outcome: { kind: result.kind, repair: REFRESH }, work: publicWork(result.work) };
      }
      let report = result.work;
      let recoveryCheckerWork: ProjectInstalledCheckerWorkV1 | undefined;
      const recoveryOwnerWork = incrementalOwnerWorkV1();
      const stagedStyle: StagedColdStyleRecoveryV2[] = [];
      const staged: CurrentAcceptedFactsV1[] = [];
      let reuseRetainedChecker = false;
      let restoredSnapshotKey: string | undefined;
      let restoredSnapshotHasFrame = false;
      try {
        const soleRecovery = result.recovered.length === 1 ? result.recovered[0] : undefined;
        const retainedChecker =
          soleRecovery === undefined
            ? undefined
            : factsOf(soleRecovery.accepted.acceptedRevisionId);
        if (soleRecovery !== undefined && retainedChecker !== undefined) {
          // An entry recovered without opening the checker has no checker state to lose.
          reuseRetainedChecker =
            sameAcceptedRevision(retainedChecker.snapshot.accepted, soleRecovery.accepted) &&
            retainedChecker.snapshot.facts.projectFactSnapshotId ===
              soleRecovery.facts.projectFactSnapshotId &&
            retainedChecker.snapshot.facts.derivationContextId ===
              soleRecovery.facts.derivationContextId &&
            (retainedChecker.installedChecker === undefined ||
              installedChecker.retainsAccepted(retainedChecker.installedChecker));
        }
        if (!reuseRetainedChecker) await installedChecker.reset();
        /** A native floor admitted under an earlier context: the merge's content ancestor only. */
        let contentAncestor: (typeof result.recovered)[number] | undefined;
        for (const [index, rawSnapshot] of result.recovered.entries()) {
          if (signal.aborted) throw Object.freeze({ kind: "cancelled" as const });
          // The core recovered its exact source and assets under the head's context. Its durable
          // style belongs to its own context, and nothing downstream reads it.
          if (
            basis.kind === "native-reconciliation" &&
            index < result.recovered.length - 1 &&
            rawSnapshot.facts.derivationContextId !==
              rawSnapshot.accepted.derivationAuthority.derivationContextId
          ) {
            contentAncestor = rawSnapshot;
            continue;
          }
          const styleLoad = await input.recovery.loadStyle(rawSnapshot.accepted, signal);
          if (
            styleLoad.kind === "held" ||
            styleLoad.kind === "stale" ||
            styleLoad.kind === "cancelled"
          ) {
            throw styleLoad;
          }
          const acceptedStyle = styleLoad.kind === "loaded" ? styleLoad.material : undefined;
          if (
            (rawSnapshot.accepted.styleRoot === undefined) !== (acceptedStyle === undefined) ||
            (acceptedStyle !== undefined &&
              (acceptedStyle.acceptedRevisionId !== rawSnapshot.accepted.acceptedRevisionId ||
                acceptedStyle.acceptedRecordId !== rawSnapshot.accepted.acceptedRecordId ||
                acceptedStyle.acceptedStyleState.acceptedStyleStateId !==
                  rawSnapshot.accepted.styleRoot?.acceptedStyleStateId))
          ) {
            throw Object.freeze({
              kind: "held" as const,
              diagnostics: [
                diagnosticFromUnknown(
                  new TypeError("accepted style material does not match its durable occurrence"),
                  "accepted-recovery",
                ),
              ] as const,
            });
          }
          const stageStyleRecovery = async (): Promise<StagedColdStyleRecoveryV2 | undefined> => {
            if (acceptedStyle === undefined) return undefined;
            const styleRecovery = await input.style.recoverFacts(
              {
                facts: rawSnapshot.facts,
                occurrence: {
                  acceptedRevisionId: acceptedStyle.acceptedRevisionId,
                  acceptedRecordId: acceptedStyle.acceptedRecordId,
                  acceptedStyleStateId: acceptedStyle.acceptedStyleState.acceptedStyleStateId,
                },
              },
              signal,
            );
            report = mergeColdStyleWork(report, styleRecovery.work);
            if (!isAuthenticProjectColdStyleRecoveryAttemptV1(input.style, styleRecovery)) {
              throw Object.freeze({
                kind: "held" as const,
                diagnostics: [
                  diagnosticFromUnknown(
                    new TypeError("cold recovery received a noncanonical T3S attempt"),
                    "accepted-recovery",
                  ),
                ] as const,
              });
            }
            if (styleRecovery.kind !== "recovered") {
              if (styleRecovery.kind === "cancelled")
                throw Object.freeze({ kind: "cancelled" as const });
              throw Object.freeze({
                kind: "held" as const,
                diagnostics: styleDiagnostics(styleRecovery.diagnostics),
              });
            }
            if (
              !isAuthenticProjectColdStyleRecoveryV1(
                input.style,
                styleRecovery.staged,
                rawSnapshot.facts,
              )
            ) {
              throw Object.freeze({
                kind: "held" as const,
                diagnostics: [
                  diagnosticFromUnknown(
                    new TypeError("cold recovery received a noncanonical T3S staged token"),
                    "accepted-recovery",
                  ),
                ] as const,
              });
            }
            stagedStyle.push(styleRecovery.staged);
            if (
              styleRecovery.staged.acceptedRevisionId !== acceptedStyle.acceptedRevisionId ||
              styleRecovery.staged.acceptedRecordId !== acceptedStyle.acceptedRecordId ||
              styleRecovery.staged.acceptedStyleStateId !==
                acceptedStyle.acceptedStyleState.acceptedStyleStateId
            ) {
              throw Object.freeze({
                kind: "held" as const,
                diagnostics: [
                  diagnosticFromUnknown(
                    new TypeError("staged style recovery names another accepted occurrence"),
                    "accepted-recovery",
                  ),
                ] as const,
              });
            }
            return styleRecovery.staged;
          };
          // Native recovery above still verifies the capture, acknowledgement and
          // accepted interval. An observation gap does not invalidate the matching
          // immutable producer outputs. Style recovery
          // remains staged separately because its compiler frontier is mutable.
          if (
            basis.kind === "native-reconciliation" &&
            reason === "observation-gap" &&
            reuseRetainedChecker &&
            retainedChecker !== undefined
          ) {
            await stageStyleRecovery();
            staged.push(
              Object.freeze({
                ...retainedChecker,
                snapshot: Object.freeze({ ...rawSnapshot, facts: retainedChecker.snapshot.facts }),
                style: acceptedStyle,
              }),
            );
            continue;
          }
          const snapshotRestore: Awaited<ReturnType<typeof analysisSnapshotRestore>> = restoreFacts
            ? await analysisSnapshotRestore(rawSnapshot, loadSnapshot)
            : { rejected: false };
          if (snapshotRestore.rejected) report = withRejectedAnalysisSnapshot(report);
          if (snapshotRestore.restore !== undefined) guards.push(snapshotRestore.restore.guard);
          // A restored frame replaces this attempt's server analysis, so a failure may be its own.
          let frameRejected = false;
          const storedFrame = snapshotRestore.restore?.serverAnalysisFrame;
          if (storedFrame !== undefined) restoredFacts = true;
          // Compiler preparation, then the checker's selection (or the matching live accepted
          // proof), then generation. The accepted revision passed its check under this derivation
          // context, whose id binds the checker's compiler and installed declarations, so recovery
          // does not check it again; the first edit or warm-up opens the checker over these inputs.
          const owners = await prepareOwners(
            rawSnapshot.facts,
            emptyWorkLike(report),
            signal,
            undefined,
            rawSnapshot.accepted,
            undefined,
            undefined,
            false,
            snapshotRestore.restore?.guard,
            storedFrame === undefined
              ? undefined
              : Object.freeze({
                  bytes: storedFrame,
                  rejected: () => {
                    frameRejected = true;
                  },
                }),
          );
          if (frameRejected) report = withRejectedAnalysisSnapshot(report);
          if (owners.kind !== "prepared") {
            recoveryOwnerWork.add(owners.incrementalOwners);
            throw owners;
          }
          let completed: CompleteFactsAttempt;
          let selectedChecker: ProjectInstalledCheckerRosterSelectionV1 | undefined;
          let checkerCandidate: InstalledCheckerVerdictProofV1 | undefined;
          const checkerOpenAtRecovery: AcceptedCheckerOpenInputsV1 = Object.freeze({
            acceptedRevisionId: rawSnapshot.accepted.acceptedRevisionId,
            facts: rawSnapshot.facts,
            targets: preparedOptimisticTargetsV1(owners.value.prepared),
          });
          try {
            if (
              reuseRetainedChecker &&
              retainedChecker !== undefined &&
              (retainedChecker.snapshot.facts.projectFactSnapshotId !==
                rawSnapshot.facts.projectFactSnapshotId ||
                retainedChecker.snapshot.facts.derivationContextId !==
                  rawSnapshot.facts.derivationContextId)
            ) {
              reuseRetainedChecker = false;
              await installedChecker.reset();
            }
            if (reuseRetainedChecker && retainedChecker !== undefined) {
              checkerCandidate = retainedChecker.installedChecker;
            } else {
              const recoveryContext =
                basis.kind === "accepted-revision"
                  ? basis.derivationContext
                  : basis.request.derivationContext;
              selectedChecker = await installedChecker.select(
                owners.value.prepared.requestedEcosystemSpecifiers,
                recoveryContext,
              );
              recoveryCheckerWork = mergeProjectInstalledCheckerWorkV1(
                recoveryCheckerWork,
                selectedChecker.work,
              );
              if (selectedChecker.context.id !== rawSnapshot.facts.derivationContextId) {
                throw Object.freeze({
                  kind: "held" as const,
                  diagnostics: [
                    diagnosticFromUnknown(
                      new TypeError(
                        "installed checker recovery selection differs from retained derivation context",
                      ),
                      "accepted-recovery",
                    ),
                  ] as const,
                });
              }
            }
            const stagedRecovery = await stageStyleRecovery();
            completed = await emitFacts(
              rawSnapshot.facts,
              owners.value,
              "ordinary-successor",
              acceptedStyle,
              emptyWorkLike(report),
              signal,
              snapshotRestore.restore,
              undefined,
              stagedRecovery,
            );
          } finally {
            // Preparation and emission share one owner work row.
            recoveryOwnerWork.add(owners.value.ownerWork.work);
          }
          if (completed.analysisRestoreRejected === true) restoreRejected = true;
          if (completed.kind !== "complete") throw completed;
          report = mergeColdDerivationWork(report, completed.value.work);
          // A snapshot that restored only in part is rewritten by the next flush.
          if (
            snapshotRestore.restore !== undefined &&
            !snapshotRestore.rejected &&
            !frameRejected
          ) {
            restoredSnapshotKey = snapshotRestore.restore.key;
            restoredSnapshotHasFrame = storedFrame !== undefined;
          }
          try {
            requireSelectedProjectInstalledCheckerEcosystemV1(
              selectedChecker ?? {
                sortedRequestedSpecifiers: owners.value.prepared.requestedEcosystemSpecifiers,
                evidence: null,
              },
              completed.value.ecosystem,
            );
          } catch (error) {
            const cleanup = await discardRaw(completed.value.style);
            throw Object.freeze({
              kind: "held" as const,
              diagnostics: cleanup ?? [diagnosticFromUnknown(error, "accepted-recovery")],
            });
          }
          // The rebuilt owners must reproduce the record's artifact authority ids.
          const cleanup = await discardRaw(completed.value.style);
          if (cleanup !== undefined) {
            throw Object.freeze({ kind: "held" as const, diagnostics: cleanup });
          }
          const mismatches = artifactAuthorityMismatchDiagnostics(
            rawSnapshot.accepted,
            artifactAuthorityIdsOfFactsV1(completed.value.facts),
          );
          if (mismatches !== undefined) {
            throw Object.freeze({ kind: "held" as const, diagnostics: mismatches });
          }
          staged.push(
            Object.freeze({
              snapshot: Object.freeze({ ...rawSnapshot, facts: completed.value.facts }),
              style: acceptedStyle,
              installedChecker: checkerCandidate,
              checkerOpen: checkerOpenAtRecovery,
            }),
          );
        }
        const first = staged[0];
        const last = staged.at(-1);
        if (first === undefined || last === undefined) {
          throw new TypeError("recovery produced no prepared roles");
        }
        if (
          signal.aborted ||
          !sameAcceptedRevision(input.facts.accepted(), last.snapshot.accepted)
        ) {
          throw Object.freeze({
            kind: signal.aborted ? ("cancelled" as const) : ("stale" as const),
          });
        }
        if (stagedStyle.length > 0) {
          const styleSettlement = await input.style.settleRecovery(stagedStyle, "retain");
          if (styleSettlement.kind === "held") {
            throw Object.freeze({
              kind: "held" as const,
              diagnostics: styleDiagnostics(styleSettlement.diagnostics),
            });
          }
        }
        currentFacts = last;
        if (restoredSnapshotKey !== undefined) {
          writtenSnapshotKey = restoredSnapshotKey;
          if (restoredSnapshotHasFrame) writtenFrameKey = restoredSnapshotKey;
        }
        scheduleAnalysisSnapshot();
        const acceptedFacts = projectFactRef(last.snapshot.facts);
        const recoveredFacts: RecoveredFactBasis =
          basis.kind === "native-reconciliation"
            ? Object.freeze({
                kind: "native-reconciliation",
                acceptedFacts,
                acknowledgedContentFacts: projectFactRef((contentAncestor ?? first.snapshot).facts),
              })
            : Object.freeze({ kind: "accepted-revision", acceptedFacts });
        return {
          outcome: { kind: "recovered", facts: recoveredFacts },
          work: publicWork(report, undefined, recoveryOwnerWork.work, recoveryCheckerWork),
        };
      } catch (error) {
        const styleCleanup =
          stagedStyle.length === 0
            ? undefined
            : await input.style.settleRecovery(stagedStyle, "discard");
        if (!reuseRetainedChecker) {
          resetPartialRecovery();
          await installedChecker.reset().catch(() => undefined);
        }
        const terminal = error as {
          readonly kind?: string;
          readonly diagnostics?: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
          readonly work?: DerivationWorkReport;
        };
        if (terminal.work !== undefined) report = mergeColdDerivationWork(report, terminal.work);
        const cleanupDiagnostics =
          styleCleanup?.kind === "held" ? styleDiagnostics(styleCleanup.diagnostics) : undefined;
        const work = publicWork(report, undefined, recoveryOwnerWork.work, recoveryCheckerWork);
        if ((terminal.kind === "cancelled" || signal.aborted) && cleanupDiagnostics === undefined) {
          return { outcome: { kind: "cancelled" }, work };
        }
        if (terminal.kind === "stale" && cleanupDiagnostics === undefined) {
          return { outcome: { kind: "stale", repair: REFRESH }, work };
        }
        const diagnostics = cleanupDiagnostics ??
          terminal.diagnostics ?? [diagnosticFromUnknown(error, "accepted-recovery")];
        return terminal.kind === "refused"
          ? { outcome: { kind: "refused", diagnostics }, work }
          : { outcome: { kind: "held", diagnostics }, work };
      }
    })();
    let attempt: RecoveryAttempt | undefined;
    try {
      attempt = await run;
    } finally {
      const recovered = attempt?.outcome.kind === "recovered";
      // An attempt that skipped a check or used the stored matcher rests on the artifact
      // comparison; any failure of it may come from that, so recovery reruns cold.
      for (const guard of guards) {
        if (guard.used && !recovered) restoreRejected = true;
        guard.settle(recovered);
      }
    }
    return Object.freeze({ attempt, restoredFacts, restoreRejected });
  }
  /**
   * The audit's comparison: `request` prepared from the accepted revision as the shadow, after the
   * chained preparation that reported `chained`. A shadow that needs a cold derivation is not
   * compared: production recovers the accepted revision and prepares again from it. A chained
   * check (`checkedChain`) is compared with the shadow's complete check on a fresh backend.
   */
  const auditChained = async (
    request: PreparationRequest,
    signal: AbortSignal,
    templateFill: ProjectOperationsDerivationV1 | undefined,
    chained: string,
    checkedChain: string | undefined,
  ): Promise<void> => {
    const reported = JSON.parse(chained) as { outcome: string; derivationContextId?: string };
    // A cancelled or overtaken preparation, a held one (held anywhere: owner preparation, the
    // checker's selection, emission or style) or one retried under another context has no oracle.
    if (
      reported.outcome === "cancelled" ||
      reported.outcome === "stale" ||
      reported.outcome === "held" ||
      (reported.derivationContextId ?? request.derivationContext.id) !==
        request.derivationContext.id
    )
      return;
    let shadow: string | undefined;
    let complete: string | undefined;
    let attempt: PreparationAttempt;
    beginPreparation();
    try {
      attempt = await prepareOnce(
        request,
        signal,
        () => {},
        projectStageTimings<PreparationStage>(undefined, "gate.audit"),
        templateFill === undefined
          ? undefined
          : { ...templateFill, normalization: new Set(), moduleTypeChecks: new Set() },
        undefined,
        undefined,
        Object.freeze({
          shadow: true,
          report: (summary: string) => (shadow = summary),
          ...(checkedChain === undefined
            ? {}
            : { check: (summary: string) => (complete = summary) }),
        }),
      );
    } finally {
      endPreparation();
    }
    shadow ??= outcomeSummary(attempt.outcome);
    const outcome = (JSON.parse(shadow) as { outcome: string }).outcome;
    if (signal.aborted || outcome === "cancelled") return;
    if (outcome === "cold-required" && reported.outcome !== "cold-required") return;
    if (shadow !== chained)
      throw new TypeError(
        `chained preparation differs from its preparation from the accepted revision (KARST_REUSE_ASSERT): ${chained} != ${shadow}`,
      );
    if (checkedChain === undefined) return;
    // The complete check (§2.8.3): the same verdict and diagnostics.
    if (complete !== checkedChain)
      throw new TypeError(
        `chained check differs from a complete check from the accepted revision (KARST_REUSE_ASSERT): ${checkedChain} != ${complete}`,
      );
  };
  const preparer = Object.freeze(preparerValue);

  const settlementValue: Pick<PrivatePreparationSettlementV1, "settle"> = {
    async settle(
      prepared: PreparedRevisionV3,
      result: Parameters<PrivatePreparationSettlementV1["settle"]>[1],
    ): ReturnType<PrivatePreparationSettlementV1["settle"]> {
      const candidate = acceptedCandidates.get(prepared);
      const styleEntry = settlements.get(prepared);
      if (candidate === undefined) {
        return { kind: "absent" as const, work: emptyProjectInstalledCheckerWorkV1() };
      }
      if (candidate.settled !== undefined) {
        const same =
          candidate.settled.kind === result.kind &&
          candidate.settled.preparedRevisionId === result.preparedRevisionId &&
          (candidate.settled.kind === "not-committed" ||
            (result.kind === "committed" &&
              candidate.settled.acceptedRevisionId === result.acceptedRevisionId));
        return same
          ? { kind: "already-settled" as const, work: emptyProjectInstalledCheckerWorkV1() }
          : {
              kind: "held" as const,
              diagnostics: [
                diagnosticFromUnknown(
                  new TypeError("preparation settlement conflicts with an already settled result"),
                  "settlement",
                ),
              ],
              work: emptyProjectInstalledCheckerWorkV1(),
            };
      }
      if (result.preparedRevisionId !== prepared.preparedId) {
        const abandoned = await abandonOwnChecker(candidate);
        const cleanup = await discardRaw(candidate.style);
        candidate.owner.releasePrepared(candidate.core);
        settlements.delete(prepared);
        acceptedCandidates.delete(prepared);
        return {
          kind: "held" as const,
          diagnostics: abandoned.diagnostics ??
            cleanup ?? [
              diagnosticFromUnknown(
                new TypeError("preparation settlement names another Prepared Revision"),
                "settlement",
              ),
            ],
          work: abandoned.work,
        };
      }
      let settlementWork = emptyProjectInstalledCheckerWorkV1();
      let checkerFinished = false;
      try {
        let current: AcceptedProjectRevisionV3 | null = null;
        let acceptedStyle: AcceptedColdStyleMaterialV1 | undefined;
        if (result.kind === "committed") {
          current = input.facts.accepted();
          if (
            // Without its checker candidate (taken, or a refused basis) a candidate never commits.
            candidate.installedChecker === undefined ||
            current === null ||
            current.acceptedRevisionId !== result.acceptedRevisionId ||
            !candidateFactsAre(candidate, current)
          ) {
            throw new TypeError("committed occurrence does not match its prepared fact frontier");
          }
          if (candidate.style !== null) {
            acceptedStyle = Object.freeze({
              acceptedRevisionId: current.acceptedRevisionId,
              acceptedRecordId: current.acceptedRecordId,
              ...candidate.style.material,
            });
          }
        }
        const checkerSettlement =
          candidate.installedChecker === undefined
            ? Object.freeze({
                kind: "settled" as const,
                work: emptyProjectInstalledCheckerWorkV1(),
              })
            : await installedChecker.settle(
                candidate.installedChecker,
                result.kind === "committed" ? "accepted" : "abandoned",
              );
        settlementWork = mergeProjectInstalledCheckerWorkV1(
          settlementWork,
          checkerSettlement.work,
        )!;
        checkerFinished = true;
        if (checkerSettlement.kind === "held") {
          const cleanup = await discardRaw(candidate.style);
          candidate.owner.releasePrepared(candidate.core);
          settlements.delete(prepared);
          acceptedCandidates.delete(prepared);
          return {
            kind: "held" as const,
            diagnostics: cleanup ?? checkerDiagnostics(checkerSettlement.diagnostics),
            work: settlementWork,
          };
        }
        if (styleEntry !== undefined) {
          const settled = await styleEntry.provider.settle(styleEntry.value, result);
          if (settled.kind === "held") {
            const cleanup = await discardRaw(styleEntry.style);
            candidate.owner.releasePrepared(candidate.core);
            settlements.delete(prepared);
            acceptedCandidates.delete(prepared);
            return {
              kind: "held" as const,
              diagnostics: cleanup ?? styleDiagnostics(settled.diagnostics),
              work: settlementWork,
            };
          }
        }
        if (result.kind === "committed") {
          const exactCurrent = input.facts.accepted();
          if (current === null || !sameAcceptedRevision(exactCurrent, current)) {
            throw new TypeError("accepted history advanced before fact retention");
          }
          candidate.owner.retainAccepted(candidate.core, current);
          if (candidate.retainInCore) retainFullSnapshotFacts(candidate.core, current);
          currentFacts = Object.freeze({
            snapshot: Object.freeze({
              accepted: current,
              facts: candidate.facts,
              normalized: candidate.facts.normalized,
              ...(candidate.correspondence.kind === "opening"
                ? {}
                : { correspondence: candidate.correspondence.value }),
            }),
            style: acceptedStyle,
            installedChecker: candidate.installedChecker,
          });
          scheduleAnalysisSnapshot();
        } else {
          candidate.owner.releasePrepared(candidate.core);
        }
        candidate.settled = Object.freeze({ ...result });
        if (styleEntry !== undefined) styleEntry.settled = candidate.settled;
        return { kind: "settled" as const, work: settlementWork };
      } catch (caught) {
        let error = caught;
        if (!checkerFinished) {
          const abandoned = await abandonOwnChecker(candidate);
          settlementWork = mergeProjectInstalledCheckerWorkV1(settlementWork, abandoned.work)!;
          if (abandoned.diagnostics !== undefined) error = abandoned.diagnostics[0];
        }
        const cleanup = await discardRaw(candidate.style);
        candidate.owner.releasePrepared(candidate.core);
        settlements.delete(prepared);
        acceptedCandidates.delete(prepared);
        return {
          kind: "held" as const,
          diagnostics: cleanup ?? [diagnosticFromUnknown(error, "settlement")],
          work: settlementWork,
        };
      }
    },
  };
  const settlement: PrivatePreparationSettlementV1 = Object.freeze({
    settle: (
      prepared: PreparedRevisionV3,
      result: Parameters<PrivatePreparationSettlementV1["settle"]>[1],
    ) =>
      settlementValue.settle(prepared, result).finally(() => unsettledCandidates.delete(prepared)),
    async keepAsBasis(prepared: PreparedRevisionV3) {
      const candidate = acceptedCandidates.get(prepared);
      if (candidate === undefined || candidate.settled !== undefined) return false;
      await takeTipChecker(candidate, true);
      workCount("gate.chain.kept-refused");
      return true;
    },
  });

  // Restart snapshot: loaded once per recovered revision, written for
  // the current accepted revision outside acceptance.
  const snapshotKey = (value: {
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
    readonly derivationContextId: string;
  }) => `${value.acceptedRevisionId}\0${value.acceptedRecordId}\0${value.derivationContextId}`;
  let writtenSnapshotKey: string | undefined;
  /** The written snapshot key whose flush also took the server-analysis frame. */
  let writtenFrameKey: string | undefined;
  type SnapshotLoad =
    | Awaited<ReturnType<ProjectAnalysisSnapshotStoreV2["load"]>>
    | { readonly kind: "failed" };
  /** One recovery loads each accepted revision's snapshot once, for normalization and for facts. */
  const snapshotLoader = () => {
    const loads = new Map<string, Promise<SnapshotLoad>>();
    return (accepted: AcceptedProjectRevisionV3): Promise<SnapshotLoad> => {
      const store = input.analysisSnapshots;
      if (store === undefined) return Promise.resolve({ kind: "missing" });
      const key = `${accepted.acceptedRevisionId}\0${accepted.acceptedRecordId}`;
      let load = loads.get(key);
      if (load === undefined) {
        load = store
          .load({
            acceptedRevisionId: accepted.acceptedRevisionId,
            acceptedRecordId: accepted.acceptedRecordId,
          })
          .catch((): SnapshotLoad => ({ kind: "failed" }));
        loads.set(key, load);
      }
      return load;
    };
  };
  const snapshotBinds = (
    value: ProjectAnalysisSnapshotV2,
    accepted: AcceptedProjectRevisionV3,
  ): boolean => value.derivationContextId === accepted.derivationAuthority.derivationContextId;
  /** The stored normal form for the preparer; rejections are counted by `analysisSnapshotRestore`. */
  const normalizationRestore =
    (load: ReturnType<typeof snapshotLoader>): NormalizationRestoreLoaderV1 =>
    async (accepted) => {
      const loaded = await load(accepted);
      if (loaded.kind === "missing") return { kind: "missing" };
      if (loaded.kind !== "loaded" || !snapshotBinds(loaded.snapshot, accepted))
        return { kind: "rejected" };
      const normalization = loaded.snapshot.normalization;
      return normalization === undefined
        ? { kind: "missing" }
        : { kind: "loaded", snapshot: normalization };
    };
  const analysisSnapshotRestore = async (
    snapshot: ColdAcceptedFactSnapshot,
    load: ReturnType<typeof snapshotLoader>,
  ): Promise<{ readonly restore?: AnalysisSnapshotRestoreV1; readonly rejected: boolean }> => {
    if (input.analysisSnapshots === undefined) return { rejected: false };
    const loaded = await load(snapshot.accepted);
    if (loaded.kind === "missing") return { rejected: false };
    if (loaded.kind !== "loaded") return { rejected: true };
    const value = loaded.snapshot;
    if (value.derivationContextId !== snapshot.facts.derivationContextId) return { rejected: true };
    // Unreadable compile outputs or emissions only cost producing them; the rest still restores.
    let compileJobs: ClientCompileJobRestoreV1 | undefined;
    let compileRejected = false;
    if (value.clientCompileUnits.length > 0) {
      try {
        compileJobs = restoreClientCompileJobsV1(value.clientCompileUnits);
      } catch {
        compileRejected = true;
      }
    }
    let serverEmissions: ServerModuleEmissionRestoreV1 | undefined;
    if (value.serverEmissionUnits.length > 0) {
      try {
        serverEmissions = restoreServerModuleEmissionsV1(value.serverEmissionUnits);
      } catch {
        compileRejected = true;
      }
    }
    const listOf = <R, T>(rows: readonly R[], decode: (rows: readonly R[]) => T): T | undefined => {
      if (rows.length === 0) return undefined;
      try {
        return decode(rows);
      } catch {
        compileRejected = true;
        return undefined;
      }
    };
    const serverPieces = listOf(value.serverPieces, restoreServerArtifactPiecesV1);
    const serverRoutes = listOf(value.serverRoutes, restoreServerRouteMetadataV1);
    const uiOwnerPieces = listOf(value.uiOwnerPieces, restoreUiOwnerPiecesV1);
    try {
      return {
        restore: Object.freeze({
          accepted: Object.freeze({
            clientArtifactAuthorityId: snapshot.accepted.clientArtifactAuthorityId,
            serverArtifactAuthorityId: snapshot.accepted.serverArtifactAuthorityId,
          }),
          ...(compileJobs === undefined ? {} : { compileJobs }),
          ...(serverEmissions === undefined ? {} : { serverEmissions }),
          ...(serverPieces === undefined ? {} : { serverPieces }),
          ...(serverRoutes === undefined ? {} : { serverRoutes }),
          ...(uiOwnerPieces === undefined ? {} : { uiOwnerPieces }),
          ...(value.serverAnalysisFrame === undefined
            ? {}
            : { serverAnalysisFrame: value.serverAnalysisFrame }),
          guard: createClientRestoreGuardV1(),
          key: snapshotKey(value),
        }),
        rejected: compileRejected,
      };
    } catch {
      return { rejected: true };
    }
  };
  type SnapshotSkip = Extract<AnalysisSnapshotFlushV1, { readonly kind: "skipped" }>;
  const skipped = (reason: SnapshotSkip["reason"]): SnapshotSkip =>
    Object.freeze({ kind: "skipped", reason });
  const currentAnalysisSnapshot = async (
    withFrame: boolean,
  ): Promise<ProjectAnalysisSnapshotV2 | SnapshotSkip> => {
    const current = input.facts.accepted();
    if (current === null) return skipped("no-accepted");
    const retained = factsOf(current.acceptedRevisionId);
    if (retained === undefined || !sameAcceptedRevision(retained.snapshot.accepted, current))
      return skipped("facts-missing");
    const facts = retained.snapshot.facts;
    let normalization: ReturnType<typeof projectNormalizationSnapshotV1>;
    try {
      await prepareProjectFactAnalysisSnapshotV1(facts);
      normalization = projectNormalizationSnapshotV1(
        facts.derived,
        projectFactAnalysisSnapshotV1(facts, unitEnvironmentReadNamesRowsV1()),
      );
    } catch {
      normalization = undefined;
    }
    // Disposable: a project whose frame cannot be derived or encoded restarts with cold analysis.
    let serverAnalysisFrame: Uint8Array | undefined;
    if (withFrame) {
      try {
        serverAnalysisFrame = await input.owners.serverAnalysisFrameSnapshot?.(
          ownerFactSnapshotV1(facts),
          current.head,
          facts.ownerOutputs.client,
        );
      } catch {
        serverAnalysisFrame = undefined;
      }
    }
    return Object.freeze({
      acceptedRevisionId: current.acceptedRevisionId,
      acceptedRecordId: current.acceptedRecordId,
      derivationContextId: facts.derivationContextId,
      clientCompileUnits: clientRevisionCompileUnitsV1(facts.ownerOutputs.client),
      serverEmissionUnits: serverModuleEmissionUnitsV1(facts.ownerOutputs.server.artifact),
      ...(serverAnalysisFrame === undefined ? {} : { serverAnalysisFrame }),
      serverPieces: serverArtifactSnapshotPiecesV1(facts.ownerOutputs.server.artifact),
      serverRoutes: serverRouteMetadataRowsV1(facts.ownerOutputs.server.artifact),
      uiOwnerPieces: serverArtifactUiOwnerPieceRowsV1(facts.ownerOutputs.server.artifact),
      ...(normalization === undefined ? {} : { normalization }),
    });
  };
  let recovering = 0;
  let flushTail: Promise<void> = Promise.resolve();
  const schedule = createAnalysisSnapshotScheduleV1({
    flush: (trigger) => void flushAnalysisSnapshot(trigger),
  });
  const flushAnalysisSnapshot = (
    trigger: AnalysisSnapshotTriggerV1 | "requested" = "requested",
  ): Promise<AnalysisSnapshotFlushV1> => {
    const withFrame = trigger !== "quiet";
    schedule.flushing(withFrame);
    const store = input.analysisSnapshots;
    if (store === undefined)
      return flushTail.then((): AnalysisSnapshotFlushV1 => Object.freeze({ kind: "no-store" }));
    const snapshotCurrent = (key: string): boolean =>
      key === (withFrame ? writtenFrameKey : writtenSnapshotKey);
    const flushed = flushTail.then(async (): Promise<AnalysisSnapshotFlushV1> => {
      const startedNs = installedMeasurementStartNs();
      let builtNs: bigint | undefined;
      let outcome: "none" | "unchanged" | "written" | "stale" | "failed" = "none";
      let skip: SnapshotSkip | undefined;
      // A disposable snapshot never fails the service; the next restart rebuilds.
      try {
        const accepted = input.facts.accepted();
        if (
          accepted !== null &&
          snapshotCurrent(
            snapshotKey({
              ...accepted,
              derivationContextId: accepted.derivationAuthority.derivationContextId,
            }),
          )
        ) {
          outcome = "unchanged";
        } else {
          const snapshot = await currentAnalysisSnapshot(withFrame);
          if (startedNs !== undefined) builtNs = process.hrtime.bigint();
          if ("kind" in snapshot) skip = snapshot;
          else {
            const key = snapshotKey(snapshot);
            if (snapshotCurrent(key)) outcome = "unchanged";
            else {
              outcome = await store.write(snapshot);
              if (outcome === "written") {
                writtenSnapshotKey = key;
                // An underivable frame is not retried for this revision.
                if (withFrame) writtenFrameKey = key;
              }
            }
          }
        }
      } catch {
        outcome = "failed";
      } finally {
        if (startedNs !== undefined) {
          const endedNs = process.hrtime.bigint();
          publishInstalledMeasurement(() => ({
            kind: "analysis-snapshot-flush",
            trigger,
            outcome,
            startedAtNs: startedNs.toString(),
            buildMs: builtNs === undefined ? null : Number(builtNs - startedNs) / 1e6,
            writeMs: builtNs === undefined ? null : Number(endedNs - builtNs) / 1e6,
          }));
        }
      }
      return skip !== undefined && outcome === "none"
        ? skip
        : Object.freeze({ kind: outcome === "none" ? "failed" : outcome });
    });
    flushTail = flushed.then(() => undefined);
    return flushed;
  };
  const scheduleAnalysisSnapshot = (): void => {
    if (input.analysisSnapshots !== undefined) schedule.schedule();
  };
  const beginPreparation = (): void => schedule.beginPreparation();
  const endPreparation = (): void => schedule.endPreparation();

  return Object.freeze({
    preparer,
    settlement,
    acceptedAttachmentSupport(accepted: AcceptedProjectRevisionV3) {
      // A revision accepted with attachment hooks off has no attachment support.
      if (accepted.admissionConfiguration.attachmentHooks !== true) return undefined;
      const retained = factsOf(accepted.acceptedRevisionId);
      const facts =
        retained !== undefined && sameAcceptedRevision(retained.snapshot.accepted, accepted)
          ? retained.snapshot.facts
          : committedFactsOf(accepted);
      if (facts === undefined) return undefined;
      const owner = facts.ownerOutputs.client;
      let support = ATTACHMENT_SUPPORT.get(owner);
      if (support === undefined) {
        const tables = clientRevisionAttachmentSupportV1(owner);
        const record = clientRevisionApplicationClientV1(owner);
        support = attachmentSupportByExecutorV1(
          attachmentSupportFromTablesV1(tables),
          tables,
          record === undefined ? undefined : interpretedAttachmentSupportV1(record.units),
        );
        ATTACHMENT_SUPPORT.set(owner, support);
      }
      return support;
    },
    draftDerivedFiles(
      request: Parameters<ColdProjectRevisionPreparer["draftDerivedFiles"]>[0],
      signal: AbortSignal,
      reportSystemFaults: Parameters<ColdProjectRevisionPreparer["draftDerivedFiles"]>[2],
    ) {
      settleRetention();
      return core.draftDerivedFiles(request, signal, reportSystemFaults);
    },
    settleAcceptedRetention: settleRetention,
    acceptedInspection(snapshotValue: ProjectSnapshotV3): AcceptedProjectInspectionAttemptV1 {
      let snapshot: ProjectSnapshotV3;
      try {
        snapshot = decodeProjectSnapshotV3(encodeProjectSnapshotV3(snapshotValue));
      } catch {
        return Object.freeze({ kind: "stale" });
      }
      const current = input.facts.accepted();
      if (
        current === null ||
        current.acceptedRevisionId !== snapshot.accepted.acceptedRevisionId ||
        current.acceptedRecordId !== snapshot.accepted.acceptedRecordId ||
        current.head.sessionId !== snapshot.head.sessionId ||
        current.head.walEpoch !== snapshot.head.walEpoch ||
        current.head.seq !== snapshot.head.seq ||
        current.head.projectId !== snapshot.head.projectId ||
        current.derivationAuthority.derivationContextId !== snapshot.derivationContextId
      ) {
        return Object.freeze({ kind: "stale" });
      }
      const retained = factsOf(snapshot.accepted.acceptedRevisionId);
      if (
        retained === undefined ||
        !sameAcceptedRevision(retained.snapshot.accepted, current) ||
        retained.snapshot.facts.derivationContextId !== snapshot.derivationContextId ||
        retained.snapshot.facts.normalized.revision.normalizedProjectRevisionId !==
          snapshot.head.projectId
      ) {
        return Object.freeze({
          kind: "cold-required",
          reason: "accepted-facts-missing",
        });
      }
      return Object.freeze({
        kind: "available",
        snapshot,
        basis: Object.freeze({
          derived: retained.snapshot.facts.derived,
          source: retained.snapshot.facts.source,
          normalized: retained.snapshot.facts.normalized,
          admissionConfiguration: retained.snapshot.facts.admissionConfiguration,
          filePages: (projectScope: string) => {
            const facts = retained.snapshot.facts;
            if (facts.admissionConfiguration.routing?.pages !== "files") return undefined;
            const inventory = retainedFileRouteInventoryV1(facts)?.inventory;
            return inventory === undefined
              ? undefined
              : retainedFileRoutePagesV1(inventory, projectScope);
          },
        }),
      });
    },
    preparedHandoff(prepared: PreparedRevisionV3) {
      return handoffs.get(prepared);
    },
    flushAnalysisSnapshot: () => flushAnalysisSnapshot(),
    holdAnalysisSnapshot: () => schedule.hold(),
    async materializeServerAnalysisParts(signal: AbortSignal) {
      const paths = input.owners.lazyServerAnalysisModules?.() ?? [];
      if (paths.length === 0) return Object.freeze({ kind: "none" as const });
      const start = input.facts.accepted();
      for (const path of paths) {
        if (signal.aborted) return Object.freeze({ kind: "cancelled" as const });
        const current = input.facts.accepted();
        if (
          start === null ||
          current === null ||
          current.acceptedRevisionId !== start.acceptedRevisionId ||
          current.acceptedRecordId !== start.acceptedRecordId
        ) {
          return Object.freeze({
            kind: "cancelled" as const,
            diagnostics: Object.freeze(["the accepted revision moved"]),
          });
        }
        input.owners.materializeServerAnalysisModule?.(path);
        // Reads waiting on the main thread run between modules.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      return Object.freeze({ kind: "completed" as const });
    },
    openAcceptedChecker(signal: AbortSignal): Promise<AcceptedCheckerOpenV1> {
      if (signal.aborted) {
        return Promise.resolve(
          Object.freeze({ kind: "cancelled", work: emptyProjectInstalledCheckerWorkV1() }),
        );
      }
      if (checkerOpen !== undefined) return checkerOpen;
      const inputs = checkerOpenInputs();
      return inputs === undefined ||
        schedule.preparing() > 0 ||
        recovering > 0 ||
        unsettledCandidates.size > 0
        ? Promise.resolve(
            Object.freeze({ kind: "none", work: emptyProjectInstalledCheckerWorkV1() }),
          )
        : startCheckerOpen(inputs, signal);
    },
    authoredSiteAttempt(
      prepared: PreparedRevisionV3,
      occurrence: ProspectiveAcceptedOccurrenceProjectionV2,
    ) {
      const candidate = acceptedCandidates.get(prepared);
      if (candidate === undefined) return undefined;
      const raw = candidate.core;
      if (raw.input.kind === "opening") {
        if (occurrence.kind !== "opening") return undefined;
        const publication = Object.freeze({
          kind: "opening" as const,
          roster: factAuthoredSiteRosterV1(candidate.facts.derived, occurrence.head),
        });
        return mintVerifiedAcceptedAuthoredSiteAttemptV1(prepared, occurrence, publication, {
          rosterId: publication.roster.rosterId,
        });
      }
      const authoredSites = raw.authoredSites;
      if (
        occurrence.kind !== "successor" ||
        authoredSites === undefined ||
        authoredSites.previousRoster.head.sessionId !== occurrence.from.head.sessionId ||
        authoredSites.previousRoster.head.walEpoch !== occurrence.from.head.walEpoch ||
        authoredSites.previousRoster.head.seq !== occurrence.from.head.seq ||
        authoredSites.previousRoster.head.projectId !== occurrence.from.head.projectId ||
        authoredSites.nextRoster.head.sessionId !== occurrence.head.sessionId ||
        authoredSites.nextRoster.head.walEpoch !== occurrence.head.walEpoch ||
        authoredSites.nextRoster.head.seq !== occurrence.head.seq ||
        authoredSites.nextRoster.head.projectId !== occurrence.head.projectId
      )
        return undefined;
      const publication = Object.freeze({
        kind: "successor" as const,
        previousRoster: authoredSites.previousRoster,
        nextRoster: authoredSites.nextRoster,
        declarations: authoredSites.declarations,
        declarationCandidates: authoredSites.declarationCandidates,
        retainedEvidence: authoredSites.retainedEvidence,
        correspondence: authoredSites.correspondence,
      });
      return mintVerifiedAcceptedAuthoredSiteAttemptV1(prepared, occurrence, publication, {
        rosterId: publication.nextRoster.rosterId,
        correspondenceId: publication.correspondence.correspondenceId,
      });
    },
  });
}
