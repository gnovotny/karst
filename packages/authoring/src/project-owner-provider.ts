/** Actual client/server/linked/effect owner composition for preparation. */

import { canonicalBytewiseCompare } from "@karst/crypto";
import { reuseAssertEnabled, workCount, workEnd, workStart } from "@karst/crypto/work";
import {
  entityStatementFromNorm,
  nativeFileRouteDiagnosticsV1,
  nativeRouteAuthoredRouterSlotV1,
  nativeRouterOwnerDiagnosticsV1,
  nativeRouteProjectionV1,
  projectIdOf,
  type NativeFactsViewV1,
  type NativeRouteProjectionV1,
  type NativeRouteRoutingInputV1,
  type NormFile,
  type NormProject,
  type ProjectSource,
  commitDirectiveDiagnosticsV1,
  type FileRouteDiagnosticV1,
} from "@karst/nf-transform";
import {
  assembleDeclIndex,
  type DeclImport,
  declIndexModulePart,
  type DeclIndexModulePart,
  effectsAnalysisEnabledV1,
  isServerModule,
  isServerTierFunction,
  type NfExecutionProfile,
  type NfDiagnostic,
  moduleStatements,
  type NormNode,
  type RoutingConfigurationV1,
  ssrInterpretedModuleRepairParamsV1,
  unloadedServerStatements,
} from "@karst/nf-core";
import { SideEffectImport } from "@karst/nf-core/nodes";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import {
  ApplicationClientAdmissionError,
  HELM_ROOT_SPECIFIER,
  clientModuleRosterSpecifiersV1,
  fileRoutePageComponentSlotV1,
  installedLibraryOf,
  interpretedClientTransportDifferenceV1,
  InterpretedClientContributionsV1,
  resolveClientEntry,
  type ClientRestoreGuardV1,
  type InterpretedClientTransportV1,
} from "@karst/client-compiler/session-compile";
import {
  SOURCE_ONLY_LIBRARY_SPECIFIERS,
  sourceOnlyRequestedEcosystemSpecifiers,
} from "@karst/client-compiler/source-only";
import { deriveApplicationExecutionPlan, executionDirectivesOfModuleV1 } from "./nf-partition.js";
import { environmentReadRefusalV1 } from "./environment-read-admission.js";
import { sameValueV1 } from "./same-value.js";
import type {
  ClientCompiledOwnerV1,
  EcosystemBundleBuilder,
  EmitRevisionInput,
  InstalledLibraryIdOf,
} from "@karst/client-compiler/session-compile";
import {
  authoredSiteBatchRowsV1,
  authoredSiteOperationPairsV1,
  moduleScopeSlot,
  nativeSolidDataOperationsEntryBytesOf,
  nativeSolidDataOperationsOf,
  type AdmittedNativeSolidDataOperationsArtifact,
  type AuthoredSiteOperationPairV1,
  type AuthoredSiteRoster,
  type FinalProjectHeadRefV2,
  type NativeFileRoutePagesV1,
} from "@karst/atlas";
import type { ModuleInvocationContextMode, VersionArtifact } from "@karst/app-host/publication";

import {
  clientEcosystemIncludesSpecifierV1,
  clientRevisionHelmRootV1,
  clientRevisionAttachmentHooksV1,
  clientRevisionRuntimeTrackingV1,
  clientRevisionAuthoredSourceMapsV1,
  clientRevisionEntryCarrierV1,
  clientRevisionHasUiServerUnitsV1,
  clientRevisionGrownLinkV1,
  clientRevisionInstalledLibraryIdOfV1,
  type ClientRevisionEcosystemV1,
  clientRevisionApplicationClientV1,
  interpretedClientTransportOfAttemptV1,
  laneInterpretedClientTransportV1,
  preparedRevisionImageInterpretedTransportV1,
  composeClientRevisionUiEmissionV1,
  type ClientRevisionClaimOwnerV1,
  type CurrentClientCompilerFactsV1,
  deferClientRevisionCarrierPartitionKeyV1,
  clientRevisionRequestedEcosystemSpecifiersV1,
  clientRevisionSourceModuleIdV1,
  clientRevisionSourceMapUpdateV1,
  type ClientRevisionSourceMapUpdateV1,
  emitPreparedClientRevisionClaimPartitionV1,
  type ClientGeneratedOwnersEmissionV1,
  emitPreparedClientRevisionClaimOwnerV1,
  preparedRevisionImageEntryPathV1,
  prepareClientRevisionClaimPartitionV1,
  prepareRevisionImageV1,
  transitionClientRevisionClaimOwnerV1,
  type ClientInterpretedTransitionV1,
  type CompileRevisionInput,
  type CompileRevisionPorts,
  type PreparedClientRevisionClaimPartitionV1,
  type PreparedRevisionImageV1,
} from "./client-revision-core.js";
import {
  isNativeServerFunctionTargetV1,
  nativeServerOrDataCallsAtV1,
  nativeTargetModulesAtV1,
} from "./native-owner-evidence.js";
import type { LinkedOwnerSelectionV1, ProjectOwnerOutputsV1 } from "./project-owner-outputs.js";
import {
  encodeServerAnalysisFrameV1,
  projectExecutableProjectionV1,
  rebindProjectExecutableProjectionV1,
  rederiveProjectPositionRowsV1,
  restoreServerAnalysisFrameV1,
  type ProjectExecutableProjectionV1,
} from "./project-executable-projection.js";
import {
  firstServerAnalysisDifferenceV1,
  jsxTextOnlyChangeV1,
  positionFreeRowsV1,
  replacedNodeIdsV1,
  serverAnalysisOutputIndexV1,
  serverAnalysisOutputUnaffectedV1,
  type ServerAnalysisOutputIndexV1,
} from "./server-analysis-cutoff.js";
import { normalizedSourceFileForDerivedV1, type DerivedProject } from "./project-derive.js";
import {
  nativeFactsViewOfV1,
  retainedCurrentOwnerFactsV1,
  retainedFileRouteInventoryV1,
  retainedRouteRoutingV1,
  retainedDeclaredRouteProjectionV1,
  retainedFileRouteHttpRootsV1,
  retainedFileRouteHttpTableV1,
  retainedServerOnlyModulesV1,
  retainedFileRouteDiagnosticsV1,
  retainedModuleImportersV1,
  type ColdFactSnapshot,
} from "./project-revision-preparer.js";
import { retainedFileRoutePagesV1 } from "./file-route-inventory.js";
import {
  interpretedResolutionOfPortV1,
  interpretedUnitStoreV1,
  type InterpretedProjectionProducerV1,
  type InterpretedUnitStoreV1,
} from "./interpreted-successor.js";
import {
  interpretedFactsPortOfSnapshotV1,
  applicationInterpretedClientProducerV1,
  applicationInterpretedSessionV1,
  type ApplicationInterpretedSessionV1,
} from "./interpreted-successor-application.js";
import type { InvalidationWorkItemV1 } from "./semantic-invalidation-basis.js";
import {
  adaptPreparationFailureV1,
  currentOwnerCompilerFactsV1,
  type CurrentOwnerCompilerFactsV1,
  type CompleteOwnerReasonV1,
  type ColdPreparationOwnerAttemptV1,
  type ColdPreparationOwnerCompileAttemptV1,
  type ColdPreparationOwnerProviderV1,
  type OwnerEmissionRestoreV1,
  type RestoredServerAnalysisFrameInputV1,
  type PreparedOwnerCompilerInputsV1,
} from "./project-revision-preparer-join.js";
import {
  buildPartitionedVersionArtifact,
  partitionedArtifactLinkedOwnerSelectionV1,
  partitionedArtifactWithUiPlanV1,
  type InterpretedServerPublicationV1,
  serverEmissionCollectionDeclarationsV1,
  serverEmissionModuleIdV1,
} from "./publish.js";
import { tableImportsKeyV1 } from "./analysis-import-authorities.js";
import { serverContributorEmittedSourcePathsV1 } from "./project-server-contributor-projection.js";
import type { BareImportRule } from "./server-module-packages.js";
import {
  serverArtifactPiecePathsV1,
  serverOperationArtifactDerivationV1,
  serverOperationClaimOwnerFromArtifactV1,
  serverOperationPartitionAuthorityV1,
  serverOperationProgramIdV1,
  serverOperationRetainedNativeSolidDataOperationsV1,
  type ServerOperationClaimOwnerV1,
} from "./server-operation-artifact.js";
import {
  adoptRestoredServerCallablePartsV1,
  storedServerOperationDerivationV1,
  type ArtifactPins,
  type StoredServerOperationDerivationV1,
} from "./server-operation-derive.js";
import type { AcceptedProjectRevisionV3 } from "./project-revision-values.js";
import {
  deriveAuthenticatedAuthoredSiteRoster,
  factAuthoredSiteRosterV1,
} from "./authored-site-occurrences.js";
import {
  assembleNativeSolidDataOperations,
  nativeRouteLevelFactsV1,
} from "./native-solid-data-artifact.js";
import {
  carriedNativeRouterTreeV1,
  deriveNativeRouterTreeFromWitness,
  nativeRouterConstructionClosureV1,
  nativeRouterRenderEdgePartsOfWitnessV1,
  nativeRouterWitnessOwnerKindV1,
  type NativeRouterConstructionClosureTakenV1,
  type NativeRouterRenderEdgePartV1,
  type NativeRouterTreeTakenV1,
} from "./native-router-tree.js";
import {
  fileRouteClientProjectionV1,
  publicAssetHostPathDiagnosticsV1,
  type FileRouteClientProjectionV1,
} from "./file-route-inventory.js";
import { coldClientEntrySlotV1 } from "./project-cold-style-corpus.js";
import { applicationInterpretedSelectionV1 } from "./application-interpreted-module.js";
import {
  optimisticMappingsOfCompileWitness,
  optimisticReadPathsOfCompileWitness,
  type NativeSolidDataCompileWitness,
} from "./native-router-query-census.js";
import {
  createUiOwnerPieceStoreV1,
  uiClientSelectionV1,
  sealEmittedUiPlanV1,
  type EmittedUiPlanV1,
  type UiOwnerPieceRestoreV1,
  type UiOwnerPieceStoreV1,
} from "./ui-plan-emission.js";
import type { ProjectAnalysisCacheOwnerV1 } from "./project-analysis-cache.js";
import { prepareUiPlacementV1, type PreparedUiPlacementV1 } from "./ui-placement-projection.js";
import { browserHostPathDiagnostics } from "./browser-host-path-admission.js";
import { nativeRecordRouteDiagnosticsV1 } from "./native-record-routes.js";
import { holdsOptimisticSyntaxV1 } from "./native-optimistic-template-census.js";
import {
  createServerAnalysisRetentionV1,
  registerServerAnalysisRetentionV1,
  type ServerAnalysisFrameV1,
  type ServerAnalysisRetentionV1,
} from "./server-analysis-retention.js";
import {
  createExecutionSelectionStoreV1,
  type ExecutionSelectionStoreV1,
} from "./execution-selection-retention.js";

export interface ProjectOwnerProviderOptionsV1 {
  readonly projectId: string;
  readonly tenantId: string;
  readonly activationId: ArtifactPins["activationId"];
  readonly linkedProfile: NfExecutionProfile;
  readonly contextMode?: ModuleInvocationContextMode;
  /**
   * The project's bare package import rule for server ESM and relaxed interpreted modules
   * (`BuildArtifactOptions.bareImports`); absent admits only release packages.
   */
  readonly bareImports?: BareImportRule;
  readonly clientPorts: CompileRevisionPorts;
  readonly clientEcosystemBuilder?: EcosystemBundleBuilder;
  readonly authenticatedModules?: CompileRevisionInput["authenticatedModules"];
  readonly preferredModule?: string;
  readonly onEcosystemCandidate?: CompileRevisionInput["onEcosystemCandidate"];
  /**
   * The delivery shape `accepted` was durably compiled with, or `undefined`
   * when the accepted record has no delivery material. Reconstruction must
   * reproduce the durable owner roots whatever the current delivery setting
   * is; the setting governs plan binding and the next successor only.
   */
  readonly acceptedDelivery?: (
    accepted: AcceptedProjectRevisionV3,
  ) => Promise<AcceptedDeliveryShapeV1 | undefined>;
  /**
   * Wrap every new client publication's executable entry in the generated `karst/helm`
   * root. Off by default; the project service's production composition
   * sets it. An accepted reconstruction follows its durable record instead (see `acceptedDelivery`).
   */
  readonly helmRoot?: boolean;
  /**
   * The project's analysis cache. Retained UI plan owner pieces are byte-accounted and evicted
   * there; absent, the provider keeps its own cache with the same default budget.
   */
  readonly analysisCache?: ProjectAnalysisCacheOwnerV1;
  /**
   * Derive the addressed server analysis beside every reuse of its early cutoff, and each row
   * string the cutoff kept beside its read, and refuse any difference. Default: on under Vitest
   * (the test lane), off otherwise.
   */
  readonly serverAnalysisCutoffCheck?: boolean;
  /**
   * Derive the interpreted client transport through the complete lane input beside every
   * transport an opening or edit builds, and refuse any difference. Default: on under Vitest.
   */
  readonly interpretedTransportCheck?: boolean;
  /** Exact successor head used to bind the complete compiler-input roster. */
  readonly sourceRosterHead: (
    normalizedProjectRevisionId: FinalProjectHeadRefV2["projectId"],
  ) => FinalProjectHeadRefV2 | Promise<FinalProjectHeadRefV2>;
}

export type ProjectOwnerProviderV1 = ColdPreparationOwnerProviderV1;

/** Owner-root choices a complete preparation compiles with. */
interface AcceptedDeliveryShapeV1 {
  readonly authoredSourceMaps?: boolean;
  /** The server artifact carries the UI plan carrier. */
  readonly uiArtifact: boolean;
  /** The client entry is wrapped in the generated Helm root. */
  readonly helmRoot: boolean;
  /** Compiler recipe authority id from verified accepted delivery history. */
  readonly clientHash?: string;
  /** The accepted publication's full client module hash; restored link scans must reproduce it. */
  readonly clientModuleHash?: string;
}

function currentDeliveryShapeV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
): AcceptedDeliveryShapeV1 {
  return Object.freeze({
    uiArtifact: facts.admissionConfiguration.ssr,
    authoredSourceMaps: facts.admissionConfiguration.authoredSourceMaps === true,
    helmRoot: options.helmRoot === true,
  });
}

/**
 * One unit of owner-producer work the provider observed: a roster scan, a path read, a producer
 * index read, a compile, an emission. The preparer counts them into its owner work report.
 */
export type ProjectOwnerWorkEventV1 = Readonly<{
  kind:
    | "source-path"
    | "nf-owner"
    | "catalog-site"
    | "complete-roster"
    | "producer-index-read"
    | "producer-index-write"
    | "producer-compile"
    | "producer-emit"
    // UI-bearing owners: one native SSR partition compile, one component render
    // analysis, one module initializer walked by a render analysis, one UI plan
    // owner piece resealed rather than reused.
    | "producer-ui-compile"
    | "producer-ui-analysis"
    | "producer-ui-module-walk"
    | "producer-ui-seal"
    // One module whose server-analysis contribution an addressed successor re-derived, and one
    // server module it re-emitted.
    | "producer-server-analysis"
    | "producer-server-emit";
  path?: string;
  roster?: "source" | "nf" | "catalog";
}>;

type Observe = (event: ProjectOwnerWorkEventV1) => void;

const CANCELLED = Object.freeze({ kind: "cancelled" as const });
const NO_AFFECTED_PATHS: ReadonlySet<string> = new Set<string>();
/**
 * Complete passes that derive every server-analysis part, server emission and encoding piece: the
 * cold preparations.
 */
const COLD_COMPLETE_REASONS: ReadonlySet<CompleteOwnerReasonV1> = new Set(["opening", "recovery"]);
const UNCHANGED = Object.freeze({ kind: "unchanged" as const });

function cancelled(signal: AbortSignal): typeof CANCELLED | undefined {
  return signal.aborted ? CANCELLED : undefined;
}

/**
 * UI placement retained per emitted client owner and the exact fact snapshot
 * it was prepared from. A successor reuses it only when its predecessor facts
 * are that snapshot; an abandoned attempt can never supply analyses.
 */
const UI_PLACEMENTS = new WeakMap<
  ClientRevisionClaimOwnerV1,
  WeakMap<ColdFactSnapshot, PreparedUiPlacementV1>
>();

/** One snapshot's HTTP client projection per preferred module and resolved entry (empty without HTTP entries). */
const FILE_ROUTE_CLIENT_PROJECTIONS = new WeakMap<
  ColdFactSnapshot,
  Map<string, FileRouteClientProjectionV1>
>();

/**
 * The modules `facts`' client compile omits and the client imports of handler modules it refuses.
 * Cold and addressed preparation read the same projection.
 * `resolvedEntryPath` is the entry the caller already selected for `facts` (the addressed path
 * retains its predecessor's entry unless entry candidates changed); absent, the cold ladder runs,
 * and only when a handler-reached module is an entry candidate.
 */
function fileRouteClientProjectionOfV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
  resolvedEntryPath?: string,
): FileRouteClientProjectionV1 {
  const byEntry =
    FILE_ROUTE_CLIENT_PROJECTIONS.get(facts) ?? new Map<string, FileRouteClientProjectionV1>();
  FILE_ROUTE_CLIENT_PROJECTIONS.set(facts, byEntry);
  const key = JSON.stringify([options.preferredModule ?? null, resolvedEntryPath ?? null]);
  const retained = byEntry.get(key);
  if (retained !== undefined) return retained;
  const moduleAt = (path: string) => retainedCurrentOwnerFactsV1(facts, path)?.normalizedFile?.nf;
  const projection = fileRouteClientProjectionV1({
    entries: retainedFileRouteHttpTableV1(facts)?.entries ?? [],
    moduleAt,
    importersOf: (path) => retainedModuleImportersV1(facts, path),
    // The entry ladder's candidates (`selectClientEntryV1`).
    entryCandidateAt: (path) => {
      const module = moduleAt(path);
      return (
        module !== undefined &&
        moduleStatements(module).some(
          (node) => node.kind === "ComponentDecl" || node.defaultExport === true,
        )
      );
    },
    clientEntryPath: () => {
      if (resolvedEntryPath !== undefined) return resolvedEntryPath;
      const slot = coldClientEntrySlotV1(facts, options.preferredModule);
      return slot === null ? undefined : slot.slice(0, slot.lastIndexOf("#"));
    },
    interpretedAt: (path, host) => {
      const module = moduleAt(path);
      if (module === undefined) return false;
      // A refused directive keeps its own diagnostic.
      const selected = applicationInterpretedSelectionV1(
        module,
        path,
        facts.admissionConfiguration,
      );
      return selected.ok && selected[host] === "interpreter";
    },
    serverOnlyModules: retainedServerOnlyModulesV1(facts),
    filePages: (retainedFileRouteInventoryV1(facts)?.inventory.pages ?? []).map(
      (page) => page.file,
    ),
  });
  // A handler whose executor serves no HTTP entry (KST_HTTP_HANDLER_PROFILE_UNSUPPORTED) refuses here, before the client plan
  // would refuse its module for another reason.
  const profile = retainedFileRouteDiagnosticsV1(facts).filter(
    (row) => row.code === "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
  );
  const refused =
    profile.length === 0
      ? projection
      : Object.freeze({
          serverOnly: projection.serverOnly,
          diagnostics: Object.freeze([...profile, ...projection.diagnostics]),
        });
  byEntry.set(key, refused);
  return refused;
}

/**
 * The environment-read refusals of the complete project `facts` (KST_CLIENT_READS_PROCESS, KST_STRICT_MODULE_READS_ENV). A warm
 * edit normalizes only the modules it changed, so placement is read here, from the whole
 * snapshot, and not in normalization.
 */
function environmentReadRefusalOfV1(facts: ColdFactSnapshot) {
  return environmentReadRefusalV1(facts, () =>
    declarationIndexV1({ files: facts.derived.files.map(normalizedSourceFileForDerivedV1) }),
  );
}

function retainUiPlacementV1(
  client: ClientRevisionClaimOwnerV1,
  facts: ColdFactSnapshot,
  placement: PreparedUiPlacementV1,
): void {
  const byFacts =
    UI_PLACEMENTS.get(client) ?? new WeakMap<ColdFactSnapshot, PreparedUiPlacementV1>();
  byFacts.set(facts, placement);
  UI_PLACEMENTS.set(client, byFacts);
}

const UI_RUNTIME_SPECIFIER = "./runtime.js";

/** UI plan owner pieces retained per provider, keyed by its options. */
const UI_OWNER_PIECES = new WeakMap<ProjectOwnerProviderOptionsV1, UiOwnerPieceStoreV1>();

/** Seal one UI plan from the client owner's retained partitions. Cold and affected share it. */
async function sealClientUiPlanV1(input: {
  readonly options: ProjectOwnerProviderOptionsV1;
  readonly observe?: Observe;
  readonly client: ClientRevisionClaimOwnerV1;
  readonly placement: PreparedUiPlacementV1;
  readonly sourceRoster: AuthoredSiteRoster;
  readonly nativeData: AdmittedNativeSolidDataOperationsArtifact | undefined;
  /** A restart restore attempt's guard (`composeNativeUiEmissionV1`). */
  readonly restoreGuard?: ClientRestoreGuardV1;
  /** The attempt's stored chunk scans, which the island link reads under `restoreGuard`. */
  readonly restoredScans?: ReadonlyMap<string, unknown>;
  /** The attempt's stored owner pieces, which the seal reads under `restoreGuard`. */
  readonly restoredOwnerPieces?: UiOwnerPieceRestoreV1;
}): Promise<EmittedUiPlanV1> {
  if (input.nativeData === undefined)
    throw new TypeError("UI compilation lacks native data authority");
  const { placement, clientDeclarationSlots, serverOwnedDeclarationSlots } = uiClientSelectionV1(
    input.placement,
    input.nativeData,
    input.client.entry,
    clientRevisionEntryCarrierV1(input.client),
  );
  const { browser, server } = await composeClientRevisionUiEmissionV1(input.client, {
    sourceRoster: input.sourceRoster,
    runtimeSpecifier: UI_RUNTIME_SPECIFIER,
    clientDeclarationSlots,
    serverOwnedDeclarationSlots,
    ...(input.restoreGuard === undefined ? {} : { restoreGuard: input.restoreGuard }),
    ...(input.restoredScans === undefined ? {} : { restoredScans: input.restoredScans }),
  });
  return sealEmittedUiPlanV1({
    preparation: placement,
    sourceRoster: input.sourceRoster,
    browser,
    server,
    nativeData: input.nativeData,
    pieces: UI_OWNER_PIECES.get(input.options),
    observeReseal: (path) => input.observe?.(Object.freeze({ kind: "producer-ui-seal", path })),
    ...(input.restoredOwnerPieces === undefined || input.restoreGuard === undefined
      ? {}
      : { restored: { pieces: input.restoredOwnerPieces, guard: input.restoreGuard } }),
  });
}

/**
 * The server owner whose artifact carries exactly `uiPlan` (or no UI carrier). `server` is the
 * predecessor's owner, or this edit's emitted artifact, which has no owner yet. The result's
 * artifact is encoded, admitted and hashed once, by its claim owner; a predecessor owner whose
 * artifact already carries these carriers is returned as it is.
 */
function serverOwnerWithUiPlanV1(
  options: ProjectOwnerProviderOptionsV1,
  server: ServerOperationClaimOwnerV1 | VersionArtifact,
  uiPlan: EmittedUiPlanV1 | undefined,
): ServerOperationClaimOwnerV1 {
  const owner = "artifactBytes" in server ? server : undefined;
  const artifact = owner?.artifact ?? (server as VersionArtifact);
  const unchanged = uiPlan === undefined && artifact.uiArtifact === undefined;
  if (unchanged && owner !== undefined) return owner;
  const claimOwner = serverOperationClaimOwnerFromArtifactV1(
    unchanged ? artifact : partitionedArtifactWithUiPlanV1(artifact, uiPlan),
  );
  if (claimOwner === undefined)
    throw new TypeError("server UI rebinding lost its exact claim owner");
  return claimOwner;
}

async function successorRosterHeadV1(
  options: ProjectOwnerProviderOptionsV1,
  normalizedProjectRevisionId: FinalProjectHeadRefV2["projectId"],
): Promise<FinalProjectHeadRefV2> {
  const head = await options.sourceRosterHead(normalizedProjectRevisionId);
  if (head.projectId !== normalizedProjectRevisionId) {
    throw new TypeError("successor roster head differs from the normalized project revision");
  }
  return head;
}

function observeCompleteRosters(facts: ColdFactSnapshot, observe: Observe): void {
  observe(Object.freeze({ kind: "complete-roster", roster: "source" }));
  for (const file of facts.source.source.files) {
    observe(Object.freeze({ kind: "source-path", path: file.path }));
  }
  observe(Object.freeze({ kind: "complete-roster", roster: "nf" }));
  for (const file of facts.derived.files) {
    observe(Object.freeze({ kind: "nf-owner", path: file.path }));
  }
}

async function retainedCurrentProjectV1(
  facts: ColdFactSnapshot,
  observe?: Observe,
): Promise<
  Readonly<{
    sources: ProjectSource;
    normalized: NormProject;
    project: DerivedProject;
  }>
> {
  if (facts.derived.files.length === 0) {
    throw new TypeError("execution owner production requires a non-empty module project");
  }
  const sources: ProjectSource = Object.freeze(
    facts.derived.files.map((file) => {
      const current = retainedCurrentOwnerFactsV1(facts, file.path, (path) =>
        observe?.(Object.freeze({ kind: "producer-index-read", path })),
      );
      if (
        current?.file !== file ||
        current.source === null ||
        current.normalizedFile === null ||
        normalizedSourceFileForDerivedV1(file) !== current.normalizedFile
      ) {
        throw new TypeError(
          `current execution owner lacks retained source/NF provenance at ${file.path}`,
        );
      }
      return current.source;
    }),
  );
  const normalizedFiles = Object.freeze(
    facts.derived.files.map((file) => normalizedSourceFileForDerivedV1(file)),
  );
  const normalized: NormProject = Object.freeze({
    files: normalizedFiles,
    autofixCount: 0,
    rewrites: facts.derived.rewrites,
    classDegrades: Object.freeze([]),
  });
  const project = Object.freeze({
    files: facts.derived.files,
    autofixCount: 0,
    rewrites: facts.derived.rewrites,
    id: await projectIdOf(normalized),
  });
  return Object.freeze({ sources, normalized, project });
}

function declarationImportsV1(file: NormProject["files"][number]) {
  return file.imports.map((binding) => ({
    local: binding.local,
    imported: binding.imported,
    specifier: binding.specifier,
    resolved: !(file.unresolvedProjectImports ?? []).some(
      (candidate) =>
        candidate.local === binding.local &&
        candidate.imported === binding.imported &&
        candidate.specifier === binding.specifier,
    ),
  }));
}

// A part reads a binding's names, not whether it resolves (the assembly reads that).
function declarationIndexKeyV1(imports: readonly DeclImport[]): string {
  return JSON.stringify(
    imports.map((binding) => [binding.local, binding.imported, binding.specifier]),
  );
}

/**
 * The declaration-index parts behind a restored frame, under its restore guard. A restart does not
 * read the index, and each part is a pure function of its module: the first edit derives them.
 */
function adoptRestoredDeclarationIndexV1(
  normalized: Pick<NormProject, "files">,
  frame: ServerAnalysisFrameV1,
): void {
  for (const file of normalized.files) {
    const imports = declarationImportsV1(file);
    frame.adoptLazy(file.path, "decl-index", declarationIndexKeyV1(imports), () =>
      Object.freeze({
        nf: file.nf,
        part: declIndexModulePart({ path: file.path, module: file.nf, imports }),
      }),
    );
  }
}

/**
 * The declaration index over `normalized`, assembled from per-module parts. With a frame, a
 * module's part is retained and reused while its NF node and import bindings are unchanged.
 */
function declarationIndexV1(normalized: Pick<NormProject, "files">, frame?: ServerAnalysisFrameV1) {
  const modules = normalized.files.map((file) => ({
    path: file.path,
    module: file.nf,
    imports: declarationImportsV1(file),
  }));
  return assembleDeclIndex(modules, (file) => {
    if (frame === undefined) return declIndexModulePart(file);
    const key = declarationIndexKeyV1(file.imports!);
    const retained = frame.reuse<{
      readonly nf: NormProject["files"][number]["nf"];
      readonly part: DeclIndexModulePart;
    }>(file.path, "decl-index", key);
    if (retained?.nf === file.module) return retained.part;
    // An equal module (same NF id) held as another node: records name this module's own
    // declaration nodes, by source order. The rebound part replaces the retained one, so
    // retention holds no superseded tree and later frames reuse it as is.
    if (retained !== undefined) {
      const part = declIndexModulePart(file);
      return frame.refresh(file.path, "decl-index", Object.freeze({ nf: file.module, part })).part;
    }
    const part = declIndexModulePart(file);
    frame.retain(file.path, "decl-index", key, {
      value: Object.freeze({ nf: file.module, part }),
      bytes: 128 + 160 * part.records.length,
    });
    return part;
  });
}

const SERVER_ANALYSIS_RETENTION = new WeakMap<
  ProjectOwnerProviderOptionsV1,
  ServerAnalysisRetentionV1
>();
/** Per-module execution selections retained per provider, charged to its server-analysis retention. */
const EXECUTION_SELECTIONS = new WeakMap<
  ProjectOwnerProviderOptionsV1,
  ExecutionSelectionStoreV1
>();
const SERVER_ANALYSIS_MODULE_KEYS = new WeakMap<DerivedProject["files"][number], string>();
/** The provider's issuer unit store: its owner passes' unit preparations by content. */
const INTERPRETED_UNITS = new WeakMap<ProjectOwnerProviderOptionsV1, InterpretedUnitStoreV1>();

/** A module's own retained-callable placements: its admitted callable closures. */
function callablePlacementsV1(file: DerivedProject["files"][number]) {
  return [...file.module.admittedClosures].flatMap(([name, closure]) =>
    closure.occurrence.owner.modulePath === file.path && closure.occurrence.role === "callable"
      ? [[name, closure.disposition, closure.occurrence] as const]
      : [],
  );
}

function serverAnalysisModuleKeyV1(file: DerivedProject["files"][number]): string {
  let key = SERVER_ANALYSIS_MODULE_KEYS.get(file);
  if (key !== undefined) return key;
  // The NF owns syntax; routed import bindings and retained-callable placement can change in an
  // unchanged module after another module is edited. Every consumer of that module sees all three.
  key = JSON.stringify([file.module.nf.id, file.imports, callablePlacementsV1(file)]);
  SERVER_ANALYSIS_MODULE_KEYS.set(file, key);
  return key;
}

/**
 * What server analysis reads of a module beside its NF and source positions: its routed imports,
 * the imports normalization kept unresolved, its callable placements and its lifted handlers.
 */
function serverAnalysisModuleResidueV1(file: DerivedProject["files"][number]): string {
  return JSON.stringify([
    file.imports,
    normalizedSourceFileForDerivedV1(file).unresolvedProjectImports ?? [],
    callablePlacementsV1(file),
    [...file.module.liftedNodes.keys()],
  ]);
}

/**
 * Each module's server-analysis key: its own key ({@link serverAnalysisModuleKeyV1}) and what its
 * table imports read of the collection roster (`tableImportsKeyV1`), which a roster change can
 * alter in an unchanged module. A namespace import of `karst/db/schema` reads every collection
 * name, so any added or removed collection changes its importer's key.
 */
export function serverAnalysisModuleKeysV1(
  files: DerivedProject["files"],
): ReadonlyMap<string, string> {
  return new Map(
    files.map((file) => {
      const tables = tableImportsKeyV1({ files }, file.imports);
      const key = serverAnalysisModuleKeyV1(file);
      return [file.path, tables === "" ? key : `${key}\0${tables}`] as const;
    }),
  );
}

/**
 * One server-analysis frame over `files`: the provider's retained per-module contributions, the
 * preparer's affected set (`"all"` for a cold complete preparation derives every part; otherwise a
 * part is reused whenever its complete input key holds), and the derivation context, which every
 * part reads. The collection roster is no part of the context: a closure re-checks the collections
 * it looked up on every reuse (`collectionReads`), and a module's key holds its table imports.
 */
function serverAnalysisFrameOfV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
  files: DerivedProject["files"],
  affected: ReadonlySet<string> | "all",
  restored?: Readonly<{
    renderEdges: readonly (readonly [string, NativeRouterRenderEdgePartV1])[];
    guard: ClientRestoreGuardV1;
  }>,
): ServerAnalysisFrameV1 | undefined {
  const retention = SERVER_ANALYSIS_RETENTION.get(options);
  if (retention === undefined) return undefined;
  return retention.frame({
    modules: serverAnalysisModuleKeysV1(files),
    affected,
    context: facts.derivationContextId,
    // A module's NF tree, approximated as the preparer weighs decoded facts.
    treeBytes: new Map(
      facts.semanticUnits.map((unit) => [unit.path, unit.byteLength * 2] as const),
    ),
    ...(restored === undefined
      ? {}
      : { restored: new Map(restored.renderEdges), guard: restored.guard }),
  });
}

/**
 * Per provider: retained server-module emissions, artifact encoding pieces and route-module
 * metadata.
 */
const SERVER_EMISSION_RETENTION = new WeakMap<
  ProjectOwnerProviderOptionsV1,
  Readonly<{
    modules: ServerAnalysisRetentionV1;
    pieces: ServerAnalysisRetentionV1;
    routes: ServerAnalysisRetentionV1;
  }>
>();

/**
 * The server-emission frames of one artifact build: the provider's retained per-module server
 * emissions, encoding pieces and route metadata over `files`, reused whenever their complete input
 * keys hold (`"all"` derives every module). Emissions and pieces read the derivation context
 * alone: an emission keys its own module's collection declarations, and a piece is its own
 * module's or row's encoding. Route metadata also reads the project's collection declarations,
 * which determine its complete project entities, and derives every module under `routeAffected`
 * `"all"`. `restored` module emissions replace emitting those modules, and its pieces and route
 * metadata replace encoding and deriving them under its guard; the caller checks the server
 * artifact.
 */
function serverEmissionFramesOfV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
  files: DerivedProject["files"],
  affected: ReadonlySet<string> | "all",
  restored?: OwnerEmissionRestoreV1,
  routeAffected: ReadonlySet<string> | "all" = affected,
): Readonly<{
  emission?: ServerAnalysisFrameV1;
  encodingPieces?: ServerAnalysisFrameV1;
  routeMetadata?: ServerAnalysisFrameV1;
}> {
  const retention = SERVER_EMISSION_RETENTION.get(options);
  if (retention === undefined) return {};
  const modules = new Map(files.map((file) => [file.path, file.module.nf.id] as const));
  return {
    // An emission keys its own module's server-relevant source; other modules by what it reads.
    emission: retention.modules.frame({
      modules: new Map(files.map((file) => [file.path, serverEmissionModuleIdV1(file)] as const)),
      affected,
      context: facts.derivationContextId,
      ...(restored?.serverEmissions === undefined ? {} : { restored: restored.serverEmissions }),
    }),
    encodingPieces: retention.pieces.frame({
      modules,
      affected,
      context: facts.derivationContextId,
      ...(restored?.serverPieces === undefined || restored.guard === undefined
        ? {}
        : { restored: restored.serverPieces, guard: restored.guard }),
    }),
    routeMetadata: retention.routes.frame({
      modules,
      affected: routeAffected,
      context: [facts.derivationContextId, ...serverEmissionCollectionDeclarationsV1(files)].join(
        "\0",
      ),
      ...(restored?.serverRoutes === undefined || restored.guard === undefined
        ? {}
        : { restored: restored.serverRoutes, guard: restored.guard }),
    }),
  };
}

type AffectedOwnerRequestV1 = Parameters<
  NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>
>[0];

/**
 * The interpreted successor of one owner pass: its session over
 * the pass's fact snapshot, and the modules whose server rows read project-wide facts the edit
 * changed. The client projection is prepared with the client owner, the server projection with
 * the server artifact (or, on a skipped server attempt, its basis carried); the session retains
 * the basis for the snapshot once both are settled.
 */
interface InterpretedPassV1 {
  readonly session: ApplicationInterpretedSessionV1;
  readonly volatile?: readonly string[];
}

/**
 * An opening, recovery or warm successor session for `facts`. Its dirty units may be taken from the
 * provider's unit store, and its preparations are recorded there; with `stored` false (a
 * preparation audit's shadow) it neither reads nor writes the store.
 */
function interpretedPassV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
  serverOnly: readonly string[],
  predecessor:
    | { readonly kind: "opening" | "recovery" }
    | {
        readonly kind: "successor";
        readonly beforeFacts: ColdFactSnapshot;
        readonly workItems: readonly InvalidationWorkItemV1[];
      },
  volatile?: readonly string[],
  stored = true,
): InterpretedPassV1 {
  const units = INTERPRETED_UNITS.get(options);
  return Object.freeze({
    session: applicationInterpretedSessionV1({
      facts,
      predecessor,
      serverOnly,
      ...(units === undefined || !stored ? {} : { units }),
    }),
    ...(volatile === undefined ? {} : { volatile }),
  });
}

/**
 * The application client producer over one image's served libraries and lane input. Its tables key
 * is the library binding of every used environment specifier, and of each barrel name (it binds
 * its defining root), so a changed library rewrites the host rows of unchanged units.
 */
function interpretedClientProducerV1(
  facts: ColdFactSnapshot,
  serverOnly: readonly string[],
  installedLibraryIdOf: InstalledLibraryIdOf,
  transport?: InterpretedClientTransportV1,
): InterpretedProjectionProducerV1 {
  const base = applicationInterpretedClientProducerV1({
    defaults: facts.admissionConfiguration,
    installedLibraryIdOf,
    tablesKey: "installed-libraries",
    serverOnly,
    ...(transport === undefined ? {} : { transport }),
  });
  return Object.freeze({
    ...base,
    tables: (units: Parameters<NonNullable<InterpretedProjectionProducerV1["tables"]>>[0]) =>
      JSON.stringify(
        [
          ...new Set(
            [...units.values()].flatMap((unit) =>
              unit.usedEnvironment.map((row) =>
                // Only a barrel name binds per name; any other row binds its specifier's library.
                JSON.stringify(
                  installedLibraryIdOf.barrelOf?.(row.specifier, row.importedName) === undefined
                    ? [row.specifier, installedLibraryIdOf(row.specifier) ?? null]
                    : [
                        row.specifier,
                        row.importedName,
                        installedLibraryOf(installedLibraryIdOf, row.specifier, row.importedName)
                          .installedLibraryId ?? null,
                      ],
                ),
              ),
            ),
          ),
        ].sort(canonicalBytewiseCompare),
      ),
  });
}

/** The client NF record of `pass`, or undefined without client-owned interpreted code. Refusals are the plan's. */
function interpretedClientRecordV1(
  pass: InterpretedPassV1,
  producer: InterpretedProjectionProducerV1,
): PreparedNfRecord | undefined {
  if (pass.session.refused !== undefined)
    throw new ApplicationClientAdmissionError(pass.session.refused);
  const outcome = pass.session.projection(producer);
  if (!outcome.ok) throw new ApplicationClientAdmissionError(outcome.diagnostics);
  return outcome.successor?.prepared;
}

/**
 * The rendering reach refusal a cold client plan raises with SSR delivery (`planApplicationClient`):
 * a module the entry reaches through its non-server imports must not be interpreted. Stays with
 * the caller of the successor, which has no rendering roots.
 */
function ssrInterpretedReachDiagnosticsV1(
  facts: ColdFactSnapshot,
  entrySlot: string,
  interpreted: { has(path: string): boolean },
): readonly NfDiagnostic[] {
  const port = interpretedFactsPortOfSnapshotV1(facts);
  const resolution = interpretedResolutionOfPortV1(port);
  const pending = [entrySlot.slice(0, entrySlot.lastIndexOf("#"))];
  const reached = new Set<string>();
  while (pending.length > 0) {
    const path = pending.pop()!;
    if (reached.has(path)) continue;
    reached.add(path);
    const module = port.module(path);
    if (module === undefined || isServerModule(module)) continue;
    if (interpreted.has(path)) {
      return [
        Object.freeze({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
          fault: "user" as const,
          modulePath: path,
          reason: "unsupported-projection" as const,
          repair: Object.freeze({
            id: "choose-supported-execution-profile",
            params: ssrInterpretedModuleRepairParamsV1(path),
          }),
        }),
      ];
    }
    for (const row of port.imports(path) ?? []) {
      const key = resolution.imported(path, row.local);
      if (key === undefined) continue;
      const node = resolution.declaration(key)?.declaration;
      if (node?.kind === "FuncDecl" && isServerTierFunction(node)) continue;
      pending.push(key.modulePath);
    }
    for (const node of moduleStatements(module)) {
      // A side-effect import still executes its module when rendering loads this one.
      if (!SideEffectImport.is(node) || SideEffectImport.targetKind(node) !== "project") continue;
      const target = SideEffectImport.target(node);
      if (!target.endsWith(".css")) pending.push(target);
    }
  }
  return [];
}

/** Package-private compiler inputs for one complete owner construction. */
interface PreparedCompleteOwnersV1 {
  readonly kind: "complete";
  readonly options: ProjectOwnerProviderOptionsV1;
  readonly facts: ColdFactSnapshot;
  readonly project: DerivedProject;
  readonly executable: ProjectExecutableProjectionV1;
  readonly authoredSiteRoster: AuthoredSiteRoster;
  readonly image: PreparedRevisionImageV1;
  readonly acceptedClientHash?: string;
  readonly acceptedClientModuleHash?: string;
  readonly reason: CompleteOwnerReasonV1;
  /** The interpreted successor; `clientPrepared` is set when client emission prepared its record. */
  readonly interpreted: Readonly<{ pass: InterpretedPassV1; clientPrepared: { value: boolean } }>;
  /** Under CSR, the analysis's client authority, which keys the carrier on emission. */
  readonly carrierAuthority?: ReturnType<typeof serverClientAuthorityV1>;
}

/** The interpreted slots of `path` in a client record: its module scope and client entries. */
function interpretedSlotsOfV1(
  prepared: PreparedNfRecord | undefined,
  path: string,
): ReadonlySet<string> {
  return prepared === undefined
    ? new Set<string>()
    : new Set([
        moduleScopeSlot(path),
        ...prepared.record.entries.flatMap((entry) =>
          entry.modulePath === path ? [entry.entryId] : [],
        ),
      ]);
}

/**
 * `interpretedSlotsOfV1(prepared, path)` for every `path`, from one pass over the record's entries.
 */
function interpretedSlotsByPathV1(
  prepared: PreparedNfRecord | undefined,
): (path: string) => ReadonlySet<string> {
  if (prepared === undefined) return () => new Set<string>();
  const slots = new Map<string, Set<string>>();
  for (const entry of prepared.record.entries) {
    let set = slots.get(entry.modulePath);
    if (set === undefined)
      slots.set(entry.modulePath, (set = new Set([moduleScopeSlot(entry.modulePath)])));
    set.add(entry.entryId);
  }
  return (path) => slots.get(path) ?? new Set([moduleScopeSlot(path)]);
}

/**
 * The partition input an attempt edit prepares for the carrier at `path` (CSR), over a complete
 * pass's analysis: the complete pass keys its carrier with it as that edit's emission would. Module
 * level, so the returned closure holds only these values.
 */
function completeCarrierPartitionInputV1(
  facts: ColdFactSnapshot,
  client: ClientRevisionClaimOwnerV1,
  path: string,
  authority: ReturnType<typeof serverClientAuthorityV1>,
  admittedServerReferences: ProjectExecutableProjectionV1["nativeServerReferences"],
  interpretedSlots: ReadonlySet<string> | undefined,
) {
  return () => {
    const row = currentOwnerCompilerFactsV1(
      facts,
      [path],
      clientRevisionEntryCarrierV1(client),
      () => {},
    )[0];
    const current = row?.client;
    const file = current?.ownerProject.files[0];
    if (row === undefined || current == null || file === undefined) return undefined;
    return Object.freeze({
      file,
      currentAdmittedServerReferences: admittedServerReferences,
      currentCompilerFacts: carrierCompilerFactsV1(current, authority),
      generatedOwners: "current" as const,
      entryOwner: "current" as const,
      compileUiServer: false,
      carrier: Object.freeze({ nativeTargetPaths: row.nativeTargetPaths, sourceUnchanged: true }),
      ...(interpretedSlots === undefined ? {} : { interpretedSlots }),
    });
  };
}

/** The server artifact's interpreted projection: prepared by the pass's session. */
function interpretedServerPublicationV1(pass: InterpretedPassV1): InterpretedServerPublicationV1 {
  return Object.freeze({
    ...(pass.session.refused === undefined ? {} : { refused: pass.session.refused }),
    prepare: (producer: InterpretedProjectionProducerV1) => pass.session.projection(producer),
    ...(pass.volatile === undefined ? {} : { volatile: pass.volatile }),
  });
}

/** Addressed server graph analysis; the partitioned artifact is emission. */
type AddressedServerAnalysisV1 = Extract<
  Awaited<ReturnType<typeof addressedServerAnalysisV1>>,
  { readonly kind: "prepared" }
>;

/** Package-private compiler inputs for an addressed successor over retained outputs. */
interface PreparedAffectedOwnersV1 {
  readonly kind: "affected";
  readonly options: ProjectOwnerProviderOptionsV1;
  readonly facts: ColdFactSnapshot;
  readonly request: AffectedOwnerRequestV1;
  readonly server: AddressedServerAnalysisV1 | null;
  /** The attempt keeps the predecessor's server owner (`serverOwnerBuildReasonV1`): emission builds no artifact. */
  readonly carriesServer?: boolean;
  readonly sourceMapUpdates: readonly ClientRevisionSourceMapUpdateV1[];
  readonly changes: readonly Readonly<{
    path: string;
    moduleId: `b3:${string}` | null;
    partition?: PreparedClientRevisionClaimPartitionV1;
  }>[];
  /** The link of the grown library roster (`installedRosterChangeV1`); absent: the predecessor's. */
  readonly ecosystem?: ClientRevisionEcosystemV1;
  /** The interpreted successor and its client NF record (undefined: no client-owned interpreted code). */
  readonly interpreted: Readonly<{
    pass: InterpretedPassV1;
    client: PreparedNfRecord | undefined;
    transition?: ClientInterpretedTransitionV1;
  }> | null;
  /** Current UI placement over the complete successor roster, when UI delivery is enabled. */
  readonly ui: Readonly<{
    placement: PreparedUiPlacementV1;
    sourceRoster: AuthoredSiteRoster;
    nativeData: AdmittedNativeSolidDataOperationsArtifact | undefined;
  }> | null;
  /**
   * A user-fault client admission refusal, thrown by emission. Preparation stops at it, so the
   * type check still runs and reports beside it, as on the complete path where admission refuses
   * inside emission. These inputs emit nothing.
   */
  readonly deferredRefusal?: ApplicationClientAdmissionError;
}

const PREPARED_OWNER_INPUTS = new WeakMap<
  PreparedOwnerCompilerInputsV1,
  PreparedCompleteOwnersV1 | PreparedAffectedOwnersV1
>();

function preparedOwnerInputsV1(
  internals: PreparedCompleteOwnersV1 | PreparedAffectedOwnersV1,
  requestedEcosystemSpecifiers: readonly string[],
): ColdPreparationOwnerCompileAttemptV1 {
  const prepared: PreparedOwnerCompilerInputsV1 = Object.freeze({
    facts: internals.facts,
    scope: internals.kind,
    ...(internals.kind === "complete" ? { completeReason: internals.reason } : {}),
    requestedEcosystemSpecifiers: Object.freeze([...requestedEcosystemSpecifiers]),
    executable:
      internals.kind === "complete" ? internals.executable : (internals.server?.executable ?? null),
  });
  PREPARED_OWNER_INPUTS.set(prepared, internals);
  return Object.freeze({ kind: "prepared" as const, prepared });
}

/** The complete project's executable projection, through `frame`'s retained contributions. */
async function completeExecutableProjectionV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
  input: Readonly<{
    current: Awaited<ReturnType<typeof retainedCurrentProjectV1>>;
    routes: ReturnType<typeof snapshotRoutesV1>;
    routeClient: ReturnType<typeof fileRouteClientProjectionOfV1>;
    uiSiteRows: AuthoredSiteRoster["rows"];
    enableUiPlacement: boolean;
    /** A placement of these facts, whose analyses placement reuses. */
    previousUi?: PreparedUiPlacementV1 | undefined;
    pins: ArtifactPins;
    frame: ServerAnalysisFrameV1 | undefined;
    observe?: Observe;
  }>,
): Promise<ProjectExecutableProjectionV1> {
  const { current, routes, frame, observe } = input;
  return projectExecutableProjectionV1({
    defaultCommit: facts.admissionConfiguration.commit,
    effectsAnalysis: effectsAnalysisEnabledV1(facts.admissionConfiguration),
    sources: current.sources,
    normalizedProject: current.normalized,
    derivedProject: current.project,
    view: nativeFactsViewOfV1(facts),
    declarationIndex: declarationIndexV1(current.normalized, frame),
    uiSiteRows: input.uiSiteRows,
    // `current.normalized` holds exactly the snapshot's modules: one projection serves both.
    routing: routes.routing,
    routes: routes.routes,
    enableUiPlacement: input.enableUiPlacement,
    ...(input.previousUi === undefined ? {} : { previousUiPlacement: input.previousUi }),
    uiOmittedPaths: input.routeClient.serverOnly,
    ...(observe === undefined
      ? {}
      : {
          observeUi: (kind: "analysis" | "module-walk", path: string) =>
            observe(Object.freeze({ kind: `producer-ui-${kind}` as const, path })),
        }),
    pins: input.pins,
    ...(frame === undefined ? {} : { frame }),
    httpRoots: retainedFileRouteHttpRootsV1(facts).roots,
  });
}

/**
 * Compiler preparation for the complete owner set: source/NF projection,
 * executable analysis, authored-site roster and the exact client lane input.
 * No CSS, client emission, UI server emission or server artifact runs here.
 */
async function prepareCompleteOwnersV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
  signal: AbortSignal,
  observe?: Observe,
  acceptedRosterHead?: FinalProjectHeadRefV2,
  /** Owner-root choices; an accepted reconstruction follows its durable record. */
  shape: AcceptedDeliveryShapeV1 = currentDeliveryShapeV1(options, facts),
  interpretedTransition?: ClientInterpretedTransitionV1,
  complete: Readonly<{
    reason: CompleteOwnerReasonV1;
    pass?: InterpretedPassV1;
    /**
     * A restart restore attempt's guard: the Router route correspondence check is skipped
     * (`verifyNativeRouterRouteCorrespondenceUnlessGuardedV1`).
     */
    restoreGuard?: ClientRestoreGuardV1;
    /** The snapshot's server-analysis frame, which replaces server analysis under the guard. */
    restoredFrame?: RestoredServerAnalysisFrameInputV1;
  }> = {
    reason: "opening",
  },
): Promise<ColdPreparationOwnerCompileAttemptV1> {
  const routes = snapshotRoutesV1(options, facts);
  const refusedRoutes = routeAdmissionRefusalV1(options, facts, routes);
  if (refusedRoutes !== undefined) return refusedRoutes;
  const routeClient = fileRouteClientProjectionOfV1(options, facts);
  if (routeClient.diagnostics.length > 0) {
    return {
      kind: "refused",
      diagnostics: routeClient.diagnostics as readonly [
        (typeof routeClient.diagnostics)[number],
        ...(typeof routeClient.diagnostics)[number][],
      ],
    };
  }
  // A restored frame belongs to a revision accepted with this refusal passing, under inputs its
  // context and normalized revision bind.
  const restoring = complete.restoredFrame !== undefined && complete.restoreGuard !== undefined;
  if (!restoring) {
    const environmentReads = environmentReadRefusalOfV1(facts);
    if (environmentReads !== undefined) return { kind: "refused", diagnostics: environmentReads };
  }
  if (observe !== undefined) observeCompleteRosters(facts, observe);
  workCount("gate.complete-owners");
  workCount(`gate.complete-owners.${complete.reason}`);
  const pass =
    complete.pass ??
    interpretedPassV1(options, facts, routeClient.serverOnly, {
      kind: complete.reason === "recovery" ? "recovery" : "opening",
    });
  const clientPrepared = { value: false };
  const current = await retainedCurrentProjectV1(facts, observe);
  let stopped = cancelled(signal);
  if (stopped !== undefined) return stopped;

  const compilePath = current.project.files[0]!.path;
  observe?.(Object.freeze({ kind: "producer-compile", path: compilePath }));
  // Derived once, before the projection: UI placement is prepared from these rows, so the seal
  // binds the roster without rebuilding it.
  const authoredSiteRoster = deriveAuthenticatedAuthoredSiteRoster(
    current.project,
    acceptedRosterHead ??
      (await successorRosterHeadV1(options, facts.normalized.revision.normalizedProjectRevisionId)),
  );
  const pins = Object.freeze({
    programId: serverOperationProgramIdV1(current.project),
    activationId: options.activationId,
  });
  let restored: ReturnType<typeof restoreServerAnalysisFrameV1>;
  if (restoring) {
    try {
      restored = restoreServerAnalysisFrameV1({
        bytes: complete.restoredFrame!.bytes,
        normalizedProject: current.normalized,
        normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
        derivedProject: current.project,
        view: nativeFactsViewOfV1(facts),
        pins,
        routing: routes.routing,
        routes: routes.routes,
        enableUiPlacement: shape.uiArtifact,
        uiSiteRows: authoredSiteRoster.rows,
      });
    } catch {
      restored = undefined;
    }
    if (restored === undefined) {
      complete.restoredFrame!.rejected();
      const environmentReads = environmentReadRefusalOfV1(facts);
      if (environmentReads !== undefined) return { kind: "refused", diagnostics: environmentReads };
    }
  }
  // An opening and a restart's recovery derive every contribution cold and retain them for the next
  // warm edit; a restored frame supplies them instead, retained under the guard when recovery
  // accepts the attempt. A warm successor's complete pass (a relink, a global rebuild, a grown
  // roster) reuses each retained contribution whose key holds, as the addressed pass does: the
  // context and module keys name every input a part reads, and a closure also outlives a module
  // change while its read key holds.
  const frame = serverAnalysisFrameOfV1(
    options,
    facts,
    current.project.files,
    COLD_COMPLETE_REASONS.has(complete.reason) ? "all" : NO_AFFECTED_PATHS,
    restored === undefined
      ? undefined
      : { renderEdges: restored.renderEdges, guard: complete.restoreGuard! },
  );
  let executable: ProjectExecutableProjectionV1;
  if (restored === undefined) {
    executable = await completeExecutableProjectionV1(options, facts, {
      current,
      routes,
      routeClient,
      uiSiteRows: authoredSiteRoster.rows,
      enableUiPlacement: shape.uiArtifact,
      pins,
      frame,
      observe,
    });
  } else {
    executable = restored.projection;
    if (frame !== undefined) {
      adoptRestoredDeclarationIndexV1(current.normalized, frame);
      adoptRestoredServerCallablePartsV1(
        current.project,
        restored.closures,
        restored.projection.serverCallableAnalysis,
        frame,
        effectsAnalysisEnabledV1(facts.admissionConfiguration),
      );
    }
  }
  stopped = cancelled(signal);
  if (stopped !== undefined) return stopped;

  const witness = executable.nativeSolidDataCompileWitness;
  const router = deriveNativeRouterTreeFromWitness({
    witness,
    ...(frame === undefined ? {} : { frame }),
    ...(nativeRouterWitnessOwnerKindV1(witness) === "generated-root"
      ? {
          generatedRootEntrySlot: resolveClientEntry(
            current.normalized,
            options.preferredModule,
            facts.admissionConfiguration.routing,
          ).slot,
        }
      : {}),
  });
  const owner = router.emission.owner;
  // An authored Router (file pages or a `createRouter` table) renders under the authored client
  // entry; every page the generated manifest imports is rendered too.
  const renderingRoots =
    owner.kind === "generated-root"
      ? [owner.entrySlot.split("#")[0]!]
      : [
          resolveClientEntry(
            current.normalized,
            options.preferredModule,
            facts.admissionConfiguration.routing,
          ).slot.split("#")[0]!,
          ...(router.emission.filePages?.structure.routes ?? []).slice(1).map((row) => row.file),
        ];
  const selection = deriveApplicationExecutionPlan({
    project: current.project,
    defaults: facts.admissionConfiguration,
    ssr: facts.admissionConfiguration.ssr,
    renderingRoots,
  });
  if (!selection.ok) throw new ApplicationClientAdmissionError(selection.diagnostics);
  EXECUTION_SELECTIONS.get(options)?.retainPlan(facts, selection.plan);
  const project: DerivedProject = Object.freeze({ ...current.project, ...executable });
  const admittedEntityNames = Object.freeze(
    current.normalized.files
      .flatMap((file) =>
        moduleStatements(file.nf).flatMap((node) => {
          const entity = entityStatementFromNorm(node);
          return entity === null ? [] : [entity.name];
        }),
      )
      .sort(canonicalBytewiseCompare),
  );
  observe?.(Object.freeze({ kind: "producer-compile", path: compilePath }));
  const image = await prepareRevisionImageV1({
    project: current.normalized,
    ...(options.clientEcosystemBuilder?.barrels === undefined
      ? {}
      : { barrels: options.clientEcosystemBuilder.barrels }),
    ...(frame === undefined ? {} : { serverAnalysisFrame: frame }),
    serverOnlyPaths: routeClient.serverOnly,
    admissionConfiguration: facts.admissionConfiguration,
    authoredSourceMaps: shape.authoredSourceMaps === true,
    authoredSiteRoster,
    ...(interpretedTransition === undefined ? {} : { interpretedTransition }),
    interpretedClientRecord: (installedLibraryIdOf, transport) => {
      clientPrepared.value = true;
      const prepared = interpretedClientRecordV1(
        pass,
        interpretedClientProducerV1(facts, routeClient.serverOnly, installedLibraryIdOf, transport),
      );
      if (prepared === undefined)
        throw new TypeError(
          "the interpreted client plan names a record its successor does not prepare",
        );
      return prepared;
    },
    projectId: options.projectId,
    ...(options.preferredModule === undefined ? {} : { preferredModule: options.preferredModule }),
    ...(options.authenticatedModules === undefined
      ? {}
      : { authenticatedModules: options.authenticatedModules }),
    admittedServerReferences: executable.nativeServerReferences,
    nativeSolidDataProjection: executable.nativeSolidDataCompileWitness,
    nativeRouterActions: executable.nativeRouterActions,
    admittedEntityNames,
    ...(shape.helmRoot ? { helmRoot: true } : {}),
    ...(complete.restoreGuard === undefined ? {} : { restoreGuard: complete.restoreGuard }),
    interpretedContributions: interpretedTransportContributionsV1(options),
  });
  frame?.finish(current.project.files.map((file) => file.path));
  if (
    pass.session.sources.size > 0 &&
    image.nativeSolidDataOperations !== undefined &&
    (options.interpretedTransportCheck ?? SERVER_ANALYSIS_CUTOFF_CHECK_DEFAULT)
  ) {
    checkInterpretedTransportV1(
      await interpretedClientTransportOfAttemptV1({
        project: current.normalized,
        serverOnlyPaths: routeClient.serverOnly,
        routing: facts.admissionConfiguration.routing,
        authoredSiteRoster,
        witness,
        admittedServerReferences: executable.nativeServerReferences,
        nativeRouterActions: executable.nativeRouterActions,
        nativeRouterTree: router,
        nativeSolidDataOperations: image.nativeSolidDataOperations,
        admittedEntityNames,
      }),
      preparedRevisionImageInterpretedTransportV1(image),
    );
  }
  if (reuseAssertEnabled()) {
    checkRosterPartsV1(
      options,
      facts,
      new Set(routeClient.serverOnly),
      image.requestedEcosystemSpecifiers,
      new Set(image.requestedEcosystemSpecifiers),
      shape.helmRoot,
      executable.nativeSolidDataCompileWitness !== undefined,
      "the cold roster",
    );
  }
  stopped = cancelled(signal);
  if (stopped !== undefined) return stopped;
  return preparedOwnerInputsV1(
    Object.freeze({
      kind: "complete" as const,
      options,
      facts,
      project,
      executable,
      authoredSiteRoster,
      image,
      ...(shape.clientHash === undefined ? {} : { acceptedClientHash: shape.clientHash }),
      ...(shape.clientModuleHash === undefined
        ? {}
        : { acceptedClientModuleHash: shape.clientModuleHash }),
      reason: complete.reason,
      interpreted: Object.freeze({ pass, clientPrepared }),
      ...(facts.admissionConfiguration.ssr || image.nativeSolidDataOperations === undefined
        ? {}
        : {
            carrierAuthority: serverClientAuthorityV1(
              facts,
              current.normalized,
              admittedEntityNames,
              executable,
              {
                nativeRouterTree: router,
                nativeSolidDataOperations: image.nativeSolidDataOperations,
              },
              witness.pins,
            ),
          }),
    }),
    image.requestedEcosystemSpecifiers,
  );
}

/** One settled promise: its value, or what it rejected with. */
type SettledV1<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

function settledV1<T>(promise: Promise<T>): Promise<SettledV1<T>> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/**
 * Emit the complete owner set from exactly its prepared compiler inputs.
 *
 * Without a UI plan the server artifact reads nothing of the client owner: its carrier is the
 * prepared image's entry, and the interpreted session prepares each projection independently. The
 * server artifact is then built on this thread while the client-transform worker runs the client
 * compile's jobs. Outcomes are reported as the sequential order reports them: a client failure
 * before any server failure, and the server build's observations after the client's. A UI plan
 * needs the client owner, and a restore attempt keeps the sequential order, under which a failed
 * client compile leaves the server's restored values unused by the attempt's guard.
 */
async function emitCompleteOwnersV1(
  prepared: PreparedCompleteOwnersV1,
  signal: AbortSignal,
  observe?: Observe,
  restored?: OwnerEmissionRestoreV1,
): Promise<ColdPreparationOwnerAttemptV1> {
  const { options, facts, project, executable, authoredSiteRoster, image } = prepared;
  const restoredCompileJobs = restored?.compileJobs;
  const placement = executable.uiPlacement;
  const compileUiServer = placement !== undefined && placement.declarations.length > 0;
  const emitClient = async (jobsIssued?: () => void): Promise<ClientRevisionClaimOwnerV1> => {
    const client = await emitPreparedClientRevisionClaimOwnerV1(
      image,
      {
        signal,
        ...(jobsIssued === undefined ? {} : { jobsIssued }),
        ports: options.clientPorts,
        ...(options.clientEcosystemBuilder === undefined
          ? {}
          : { clientEcosystemBuilder: options.clientEcosystemBuilder }),
        onEcosystemCandidate: options.onEcosystemCandidate ?? (() => {}),
        compileUiServer,
        ...(restoredCompileJobs === undefined ? {} : { restoredCompileJobs }),
        ...(prepared.acceptedClientHash === undefined
          ? {}
          : { acceptedClientHash: prepared.acceptedClientHash }),
        ...(prepared.acceptedClientModuleHash === undefined
          ? {}
          : { acceptedClientModuleHash: prepared.acceptedClientModuleHash }),
      },
      compileUiServer ? placement : undefined,
    );
    if (client === undefined) throw new TypeError("client compiler did not retain its claim owner");
    return client;
  };
  const checkClient = (client: ClientRevisionClaimOwnerV1): void => {
    observe?.(Object.freeze({ kind: "producer-emit", path: client.entryPath }));
    // Without client-owned interpreted code the image prepared no NF record; its successor has none.
    if (
      !prepared.interpreted.clientPrepared.value &&
      interpretedClientRecordV1(
        prepared.interpreted.pass,
        interpretedClientProducerV1(
          facts,
          fileRouteClientProjectionOfV1(options, facts).serverOnly,
          () => undefined,
        ),
      ) !== undefined
    ) {
      throw new TypeError(
        "the interpreted client successor prepares a record its plan does not name",
      );
    }
  };
  // Synchronous through the partitioned build, so an overlapped call runs it whole at once.
  const buildServer = async (
    entryPath: string,
    uiPlan: Awaited<ReturnType<typeof sealClientUiPlanV1>> | undefined,
    observeServer: Observe | undefined,
  ): Promise<VersionArtifact> => {
    const carrier = project.files.find((file) => file.path === entryPath);
    const retainedCarrier = retainedCurrentOwnerFactsV1(facts, entryPath, (path) =>
      observeServer?.(Object.freeze({ kind: "producer-index-read", path })),
    );
    if (
      carrier === undefined ||
      retainedCarrier?.file !== carrier ||
      retainedCarrier.source === null
    ) {
      throw new TypeError("selected client entry has no exact current server carrier");
    }
    // An opening and a recovery emit every server module and encode every piece cold and retain
    // them for the next warm edit. A warm successor's complete pass (a relink, a global rebuild, a
    // client-side setting change, a grown roster) reuses each whose key holds, as the addressed
    // pass does: no complete reason changes an input of an emission or a piece outside its key.
    // Route metadata is derived again on every complete pass but a relink.
    const frames = serverEmissionFramesOfV1(
      options,
      facts,
      project.files,
      COLD_COMPLETE_REASONS.has(prepared.reason) ? "all" : NO_AFFECTED_PATHS,
      restored,
      prepared.reason === "relink" ? NO_AFFECTED_PATHS : "all",
    );
    const artifactStarted = workStart();
    const built = await buildPartitionedVersionArtifact({
      project,
      tenantId: options.tenantId,
      profile: options.linkedProfile,
      admissionConfiguration: facts.admissionConfiguration,
      interpreted: interpretedServerPublicationV1(prepared.interpreted.pass),
      admission: "deferred",
      ...frames,
      ...httpTableInputV1(options, facts),
      base: Object.freeze({
        modulePath: carrier.path,
        imports: carrier.imports,
        serverOperations: executable.serverOperations,
        ...(options.contextMode === undefined ? {} : { contextMode: options.contextMode }),
        ...(options.bareImports === undefined ? {} : { bareImports: options.bareImports }),
        ...(uiPlan === undefined ? {} : { uiPlan }),
        ...filePagesInputV1(options, facts),
        ...(image.nativeSolidDataOperations === undefined
          ? {}
          : { nativeSolidDataOperations: image.nativeSolidDataOperations }),
      }),
    });
    frames.emission?.finish(serverContributorEmittedSourcePathsV1(built.serverModules));
    frames.encodingPieces?.finish(serverArtifactPiecePathsV1(built));
    workEnd("gate.complete.server-artifact", artifactStarted);
    observeServer?.(Object.freeze({ kind: "producer-emit", path: carrier.path }));
    return built;
  };

  let client: ClientRevisionClaimOwnerV1;
  let artifact: VersionArtifact;
  let stopped: typeof CANCELLED | undefined;
  if (compileUiServer || restored !== undefined) {
    client = await emitClient();
    checkClient(client);
    stopped = cancelled(signal);
    if (stopped !== undefined) return stopped;
    if (placement !== undefined) retainUiPlacementV1(client, facts, placement);
    const uiPlan = !compileUiServer
      ? undefined
      : await sealClientUiPlanV1({
          options,
          ...(observe === undefined ? {} : { observe }),
          client,
          placement: placement!,
          sourceRoster: authoredSiteRoster,
          nativeData: image.nativeSolidDataOperations,
          ...(restored?.guard === undefined ? {} : { restoreGuard: restored.guard }),
          ...(restoredCompileJobs === undefined
            ? {}
            : { restoredScans: restoredCompileJobs.scans }),
          ...(restored?.uiOwnerPieces === undefined
            ? {}
            : { restoredOwnerPieces: restored.uiOwnerPieces }),
        });
    artifact = await buildServer(client.entryPath, uiPlan, observe);
  } else {
    // The server build occupies this thread until it ends, so it starts once the client compile
    // has sent its transform jobs (after its ecosystem link, which may wait on I/O), or once the
    // client settled without sending them. The Worker compiles while the server builds.
    let jobsIssued!: () => void;
    const issued = new Promise<void>((resolve) => (jobsIssued = resolve));
    const clientRun = settledV1(emitClient(jobsIssued));
    await Promise.race([issued, clientRun]);
    // An abort by now ends the attempt with the client's failure or `cancelled`, which come
    // before any server outcome, so the server is not built.
    const serverEvents: ProjectOwnerWorkEventV1[] = [];
    const serverRun = signal.aborted
      ? undefined
      : settledV1(
          buildServer(
            preparedRevisionImageEntryPathV1(image),
            undefined,
            observe === undefined ? undefined : (event) => serverEvents.push(event),
          ),
        );
    const clientOutcome = await clientRun;
    const serverOutcome = await serverRun;
    if (!clientOutcome.ok) throw clientOutcome.error;
    client = clientOutcome.value;
    checkClient(client);
    stopped = cancelled(signal);
    if (stopped !== undefined) return stopped;
    if (serverOutcome === undefined) return CANCELLED;
    if (placement !== undefined) retainUiPlacementV1(client, facts, placement);
    for (const event of serverEvents) observe?.(event);
    if (!serverOutcome.ok) throw serverOutcome.error;
    artifact = serverOutcome.value;
  }
  stopped = cancelled(signal);
  if (stopped !== undefined) return stopped;

  const selection = partitionedArtifactLinkedOwnerSelectionV1(artifact);
  const server = serverOperationClaimOwnerFromArtifactV1(
    artifact,
    restored?.guard === undefined || restored.accepted === undefined
      ? undefined
      : Object.freeze({
          acceptedArtifactId: restored.accepted.serverArtifactAuthorityId,
          guard: restored.guard,
        }),
  );
  if (selection === undefined || server === undefined) {
    throw new TypeError("partitioned publisher did not retain exact current claim owners");
  }
  // Under CSR the carrier is keyed as an attempt edit's emission keys it, so the next attempt edit
  // retains it while its key holds.
  if (prepared.carrierAuthority !== undefined) {
    const path = server.carrierPath;
    deferClientRevisionCarrierPartitionKeyV1(
      client,
      path,
      completeCarrierPartitionInputV1(
        facts,
        client,
        path,
        prepared.carrierAuthority,
        executable.nativeServerReferences,
        prepared.interpreted.pass.session.sources.has(path)
          ? interpretedSlotsOfV1(clientRevisionApplicationClientV1(client), path)
          : undefined,
      ),
    );
  }
  const owners: ProjectOwnerOutputsV1 = Object.freeze({
    client,
    server,
    ...selection,
  });
  return Object.freeze({ kind: "prepared", owners });
}

/** Solid core is served by the runtime in every revision, never by the library link. */
const SOLID_CORE_SPECIFIERS: ReadonlySet<string> = new Set(SOURCE_ONLY_LIBRARY_SPECIFIERS);

/** A specifier the requested roster can hold (`sourceOnlyRequestedEcosystemSpecifiers`). */
function rosterSpecifierV1(specifier: string): boolean {
  return !SOLID_CORE_SPECIFIERS.has(specifier) && !specifier.startsWith("/");
}

/** Per normalized file: its roster specifiers under one routing and barrel table. */
const MODULE_ROSTER_SPECIFIERS = new WeakMap<
  NormFile,
  Readonly<{
    routing: RoutingConfigurationV1 | undefined;
    barrels: EmitRevisionInput["barrels"];
    value: ReturnType<typeof clientModuleRosterSpecifiersV1>;
  }>
>();

function moduleRosterSpecifiersV1(
  file: NormFile,
  routing: RoutingConfigurationV1 | undefined,
  barrels: EmitRevisionInput["barrels"],
): ReturnType<typeof clientModuleRosterSpecifiersV1> {
  const known = MODULE_ROSTER_SPECIFIERS.get(file);
  if (known !== undefined && known.routing === routing && known.barrels === barrels)
    return known.value;
  const value = clientModuleRosterSpecifiersV1(file, routing, barrels);
  MODULE_ROSTER_SPECIFIERS.set(file, Object.freeze({ routing, barrels, value }));
  return value;
}

function samePartV1(
  before: ReturnType<typeof clientModuleRosterSpecifiersV1> | undefined,
  after: ReturnType<typeof clientModuleRosterSpecifiersV1> | undefined,
): boolean {
  if (before === undefined || after === undefined) return before === after;
  const equal = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
    left.size === right.size && [...left].every((specifier) => right.has(specifier));
  return (
    before.projection === after.projection &&
    equal(before.statements, after.statements) &&
    equal(before.dynamic, after.dynamic) &&
    equal(before.uncertain, after.uncertain)
  );
}

/**
 * How the edit changes the client library roster: the requested specifiers cold counts
 * (`collectForeignSpecifiers`), which the predecessor's roster holds for its own facts.
 *
 * Each edited module's part (its NF changed, or it entered or left the server-only set) is read
 * before and after as cold reads it (`clientModuleRosterSpecifiersV1`; none for a server-only
 * module). Cold counts a part's import statements when the module is `projected` and nothing when
 * it is `none`, a fact of the module's own statements, so an unedited module and an edited one
 * with an unchanged part keep their contribution. The roster grows by each specifier a projected
 * module's import statements name that the predecessor's roster lacks. A specifier a projected
 * module named before may leave: it stays only when a projected module's import statements still
 * name it. Whatever cold may or may not count is `changed`: a new specifier only a literal
 * `import()` names, a possible loss no projected module keeps. Under a native witness `@solidjs/router` is
 * the lane's revision-wide term and stays; the caller takes the complete pass when the
 * successor's witness presence differs from the predecessor's.
 */
type InstalledRosterChangeV1 =
  /** `edited`: how many modules' parts were read (an edit of none cannot change the roster). */
  | Readonly<{ kind: "unchanged"; edited: number }>
  | Readonly<{ kind: "grown"; added: readonly string[] }>
  | Readonly<{ kind: "changed" }>;

function installedRosterChangeV1(
  options: ProjectOwnerProviderOptionsV1,
  request: AffectedOwnerRequestV1,
  serverOnly: ReadonlySet<string>,
  priorServerOnly: ReadonlySet<string>,
  serverOnlyChanged: readonly string[],
): InstalledRosterChangeV1 {
  const roster = new Set(retainedRequestedEcosystemSpecifiersV1(request));
  // The lane adds `@solidjs/router` for a native Router tree, which a native witness derives.
  const routerTree = request.before.client.nativeSolidDataProjection !== undefined;
  const barrels = options.clientEcosystemBuilder?.barrels;
  const observe = (visited: string): void =>
    request.observe(Object.freeze({ kind: "producer-index-read", path: visited }));
  const partOf = (facts: ColdFactSnapshot, file: NormFile | null | undefined) =>
    file == null
      ? undefined
      : moduleRosterSpecifiersV1(file, facts.admissionConfiguration.routing, barrels);
  const edited = new Set<string>();
  const read = new Set<string>();
  const added = new Set<string>();
  const dropped = new Set<string>();
  const named = new Set<string>();
  let uncertain = false;
  for (const path of new Set([...request.affectedPaths, ...serverOnlyChanged])) {
    const beforeFile = retainedCurrentOwnerFactsV1(
      request.beforeFacts,
      path,
      observe,
    )?.normalizedFile;
    const afterFile = retainedCurrentOwnerFactsV1(
      request.prospective,
      path,
      observe,
    )?.normalizedFile;
    if (
      beforeFile?.nf.id === afterFile?.nf.id &&
      serverOnly.has(path) === priorServerOnly.has(path)
    )
      continue;
    edited.add(path);
    const before = priorServerOnly.has(path) ? undefined : partOf(request.beforeFacts, beforeFile);
    const after = serverOnly.has(path) ? undefined : partOf(request.prospective, afterFile);
    // A server-only read cold may count or not (`uncertain`): only the complete pass knows.
    if ((before?.uncertain.size ?? 0) > 0 || (after?.uncertain.size ?? 0) > 0) {
      uncertain = true;
      continue;
    }
    if (samePartV1(before, after)) continue;
    read.add(path);
    if (before?.projection === "projected")
      for (const specifier of [...before.statements, ...before.dynamic])
        if (roster.has(specifier) && !(routerTree && specifier === "@solidjs/router"))
          dropped.add(specifier);
    if (after?.projection !== "projected") continue;
    for (const specifier of after.statements) {
      if (!rosterSpecifierV1(specifier) || (routerTree && specifier === "@solidjs/router"))
        continue;
      named.add(specifier);
      if (!roster.has(specifier)) added.add(specifier);
    }
    for (const specifier of after.dynamic) {
      if (!rosterSpecifierV1(specifier) || (routerTree && specifier === "@solidjs/router"))
        continue;
      if (!roster.has(specifier) && !after.statements.has(specifier)) uncertain = true;
    }
  }
  for (const specifier of named) dropped.delete(specifier);
  if (dropped.size > 0) {
    for (const file of request.prospective.derived.files) {
      if (read.has(file.path) || serverOnly.has(file.path)) continue;
      const part = moduleRosterSpecifiersV1(
        normalizedSourceFileForDerivedV1(file),
        request.prospective.admissionConfiguration.routing,
        barrels,
      );
      if (part.projection !== "projected") continue;
      for (const specifier of part.statements) dropped.delete(specifier);
      if (dropped.size === 0) break;
    }
  }
  if (dropped.size > 0 || uncertain) return Object.freeze({ kind: "changed" });
  return added.size === 0
    ? Object.freeze({ kind: "unchanged", edited: edited.size })
    : Object.freeze({ kind: "grown", added: Object.freeze([...added].sort()) });
}

/**
 * Test lanes (`KARST_REUSE_ASSERT`): `roster` is the one its modules' parts derive, as
 * `installedRosterChangeV1` relies on: every specifier a projected module's `statements` name,
 * the lane's revision-wide terms (`@solidjs/router` for a native witness, which always derives a
 * Router tree; the Helm root), and of the parts' `dynamic` and `uncertain` specifiers, which no
 * part decides, those `kept` holds. The roster by change passes its predecessor's roster: the
 * rule never adds such a specifier. Cold's roster passes itself, leaving them unchecked.
 */
function checkRosterPartsV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
  serverOnly: ReadonlySet<string>,
  roster: readonly string[],
  kept: ReadonlySet<string>,
  helmRoot: boolean,
  routerTree: boolean,
  label: string,
): void {
  const barrels = options.clientEcosystemBuilder?.barrels;
  const derived = new Set<string>();
  for (const file of facts.derived.files) {
    if (serverOnly.has(file.path)) continue;
    const part = moduleRosterSpecifiersV1(
      normalizedSourceFileForDerivedV1(file),
      facts.admissionConfiguration.routing,
      barrels,
    );
    if (part.projection === "none") continue;
    for (const specifier of part.statements)
      if (rosterSpecifierV1(specifier)) derived.add(specifier);
    for (const specifier of [...part.dynamic, ...part.uncertain])
      if (rosterSpecifierV1(specifier) && kept.has(specifier)) derived.add(specifier);
  }
  if (routerTree) derived.add("@solidjs/router");
  if (helmRoot) derived.add(HELM_ROOT_SPECIFIER);
  const held = new Set(roster);
  const missing = [...derived].filter((specifier) => !held.has(specifier));
  const extra = roster.filter((specifier) => !derived.has(specifier));
  if (missing.length > 0 || extra.length > 0) {
    throw new TypeError(
      `${label} differs from its modules' parts (KARST_REUSE_ASSERT): missing ${JSON.stringify(missing)}, extra ${JSON.stringify(extra)}`,
    );
  }
}

function affectedPathHasRouterTopologyV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
  path: string,
): boolean {
  return (
    nativeFactsViewOfV1(request.beforeFacts).anchoredRoutes(path).length > 0 ||
    nativeFactsViewOfV1(request.prospective).anchoredRoutes(path).length > 0
  );
}

/**
 * File pages: the generated manifest the Router initializer consumes changes. Either the
 * candidate's route inventory is not the predecessor's object (an unchanged filename structure,
 * role set and config set keep the retained inventory), or an affected page names its component by
 * another default-export declaration (`fileRoutePageComponentSlotV1`), which the manifest's route
 * entries read.
 */
function fileRouteStructureChangedV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
): boolean {
  if (request.prospective.admissionConfiguration.routing?.pages !== "files") return false;
  const inventory = retainedFileRouteInventoryV1(request.prospective)?.inventory;
  if (retainedFileRouteInventoryV1(request.beforeFacts)?.inventory !== inventory) return true;
  if (inventory === undefined) return false;
  const pages = new Set(inventory.pages.map((page) => page.file));
  const slotAt = (facts: ColdFactSnapshot, path: string) =>
    fileRoutePageComponentSlotV1(
      path,
      retainedCurrentOwnerFactsV1(facts, path)?.normalizedFile?.nf,
    );
  return request.affectedPaths.some(
    (path) =>
      pages.has(path) && slotAt(request.beforeFacts, path) !== slotAt(request.prospective, path),
  );
}

/**
 * An affected module the optimistic census reads: one the predecessor's census read (a module
 * holding an optimistic site, or one a vehicle path from it visited: an alias, a re-export hop, the
 * declaring module), or one that now holds a site (`createOptimisticView`, `withOptimism`). A
 * carried witness would keep the predecessor's mappings and optimistic targets. A module joins a
 * vehicle path only through an edit of a module already on it or of the site's own module.
 */
function affectedPathReadByOptimisticCensusV1(
  request: AffectedOwnerRequestV1,
  reads: ReadonlySet<string>,
  path: string,
): boolean {
  if (reads.has(path)) return true;
  const nf = retainedCurrentOwnerFactsV1(request.prospective, path, (visited) =>
    request.observe(Object.freeze({ kind: "producer-index-read", path: visited })),
  )?.normalizedFile?.nf;
  return nf !== undefined && holdsOptimisticSyntaxV1(nf);
}

function affectedPathHasNativeExecutionV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
  facts: ColdFactSnapshot,
  path: string,
): boolean {
  const observe = (visited: string): void =>
    request.observe(
      Object.freeze({
        kind: "producer-index-read",
        path: visited,
      }),
    );
  const owner = retainedCurrentOwnerFactsV1(facts, path, observe);
  if (owner === undefined) return false;
  if (owner.queries.length > 0 || owner.routerActions.length > 0) return true;
  const view = nativeFactsViewOfV1(facts);
  return (
    nativeServerOrDataCallsAtV1(view, path) ||
    view
      .calls(path)
      .some((call) => call.edge?.kind === "query-read" || call.edge?.kind === "action-call")
  );
}

/**
 * Whether the server-relevant rows an unchanged importer holds differ between the predecessor's
 * facts and the prospective ones: anchored routes, query and Router action use sites, calls (their
 * edges name targets by declaration and occurrence, not NF id) and server-or-data calls. Its own
 * server entities, carrier identity, HTTP membership and partition authority read only its own NF.
 */
function unchangedImporterServerRowsChangedV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
  path: string,
): boolean {
  const observe = (visited: string): void =>
    request.observe(Object.freeze({ kind: "producer-index-read", path: visited }));
  const before = nativeFactsViewOfV1(request.beforeFacts);
  const after = nativeFactsViewOfV1(request.prospective);
  const beforeOwner = retainedCurrentOwnerFactsV1(request.beforeFacts, path, observe);
  const afterOwner = retainedCurrentOwnerFactsV1(request.prospective, path, observe);
  const same = (left: unknown, right: unknown): boolean =>
    JSON.stringify(left) === JSON.stringify(right);
  return (
    !same(before.anchoredRoutes(path), after.anchoredRoutes(path)) ||
    !same(beforeOwner?.queries ?? [], afterOwner?.queries ?? []) ||
    !same(beforeOwner?.routerActions ?? [], afterOwner?.routerActions ?? []) ||
    !same(before.calls(path), after.calls(path)) ||
    nativeServerOrDataCallsAtV1(before, path) !== nativeServerOrDataCallsAtV1(after, path)
  );
}

/**
 * The key a client claim partition's preparation reads of the project outside its owner: owner
 * and native-closure NF ids, import targets (slot and placement; `targetModuleId` is never read),
 * admitted entities and native evidence. `undefined` for a path with no client compile facts.
 */
function claimPartitionReuseKeyV1(row: CurrentOwnerCompilerFactsV1): string | undefined {
  const client = row.client;
  if (client === null) return undefined;
  const ids = (project: NormProject) =>
    project.files
      .map((file) => [file.path, file.nf.id] as const)
      .sort((left, right) => canonicalBytewiseCompare(left[0], right[0]));
  return JSON.stringify([
    ids(client.ownerProject),
    ids(client.verificationProject),
    client.ownerCompilation.entry,
    client.ownerCompilation.resolvedProjectSpecifiers.map((resolution) => [
      resolution.importerPath,
      resolution.routedSpecifier,
      resolution.targetPath,
      resolution.exports,
      resolution.computedImportTarget === true,
    ]),
    client.admittedEntityNames,
    client.nativeEvidence,
    row.nativeTargetPaths,
  ]);
}

/**
 * Affected paths whose source did not change and whose NF id equals the predecessor's: importers
 * the edit reaches only through their imports. CSR only, for both executors; under SSR the
 * partition key does not cover UI placement, which is project-wide.
 */
function unchangedImportersV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
): ReadonlySet<string> {
  // A changed derivation context (admission configuration, derivation authorities) can change
  // server output with every module's source and NF unchanged: no path is an unchanged importer.
  if (
    request.prospective.admissionConfiguration.ssr ||
    request.currentEntryChanged ||
    request.beforeFacts.derivationContextId !== request.prospective.derivationContextId
  ) {
    return new Set();
  }
  const observe = (visited: string): void =>
    request.observe(Object.freeze({ kind: "producer-index-read", path: visited }));
  // An edit that leaves the NF unchanged (comments, quotes, literal spelling) still changes the
  // emitted server bytes, which print from source: an edited path is never an unchanged importer.
  return new Set(
    request.affectedPaths.filter((path) => {
      const before = retainedCurrentOwnerFactsV1(request.beforeFacts, path, observe);
      const after = retainedCurrentOwnerFactsV1(request.prospective, path, observe);
      return (
        before?.source != null &&
        after?.source != null &&
        before.source.source === after.source.source &&
        before.normalizedFile != null &&
        after.normalizedFile != null &&
        before.normalizedFile.nf.id === after.normalizedFile.nf.id
      );
    }),
  );
}

/**
 * The unchanged importers whose claim partition key equals the predecessor's.
 *
 * An interpreted unchanged importer keeps two things on a skipped attempt. Its client NF unit is
 * the session's: the session re-prepares it exactly when its unit input key (its NF id, each
 * import's resolved declaration, the summaries it reads) changed, whatever this key says. Its
 * claim partition, when it has one (the Router initializer's generated owners, declarations
 * outside its interpreted slots), reads what an ESM partition reads, so this key decides it: the
 * key holds its NF id and each import's target and exported slots, so a retarget or a changed
 * export of an import target changes it. A `resolution-change` work item alone does not: the
 * schedule files one for every importer of a module whose exported declaration changed, while the
 * importer's unit and partition stay valid.
 */
function reusableImportersV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
  unchanged: ReadonlySet<string>,
): ReadonlySet<string> {
  if (unchanged.size === 0) return unchanged;
  const observe = (visited: string): void =>
    request.observe(Object.freeze({ kind: "producer-index-read", path: visited }));
  const paths = [...unchanged];
  const entry = clientRevisionEntryCarrierV1(request.before.client);
  const supplied = new Map(request.currentCompilerFacts.map((row) => [row.path, row]));
  const missing = paths.filter((path) => !supplied.has(path));
  for (const row of missing.length === 0
    ? []
    : currentOwnerCompilerFactsV1(request.prospective, missing, entry, observe))
    supplied.set(row.path, row);
  const before = new Map(
    currentOwnerCompilerFactsV1(request.beforeFacts, paths, entry, observe).map((row) => [
      row.path,
      row,
    ]),
  );
  return new Set(
    paths.filter((path) => {
      const prior = before.get(path);
      const current = supplied.get(path);
      if (prior === undefined || current === undefined) return false;
      const key = claimPartitionReuseKeyV1(current);
      return key !== undefined && key === claimPartitionReuseKeyV1(prior);
    }),
  );
}

/**
 * Whether `path`'s render edges differ between the predecessor's facts and the prospective ones.
 * The Router tree places each query read by the render graph (its owner routes, settlement and
 * active view), so an edit with no native call that starts or stops rendering a reader re-places
 * the read. Edges name function-like owners and declarations, not JSX positions.
 */
function affectedPathRenderEdgesChangedV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
  path: string,
): boolean {
  return (
    JSON.stringify(nativeFactsViewOfV1(request.beforeFacts).renderEdges(path)) !==
    JSON.stringify(nativeFactsViewOfV1(request.prospective).renderEdges(path))
  );
}

function affectedPathHasServerEntityV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
  facts: ColdFactSnapshot,
  path: string,
): boolean {
  const owner = retainedCurrentOwnerFactsV1(facts, path, (visited) =>
    request.observe(Object.freeze({ kind: "producer-index-read", path: visited })),
  );
  const nf = owner?.file?.module.nf;
  return (
    nf !== undefined && moduleStatements(nf).some((node) => entityStatementFromNorm(node) !== null)
  );
}

function globalOwnerRebuildRequiredV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
  unchangedImporters: ReadonlySet<string> = new Set(),
  paths: readonly string[] = request.affectedPaths,
): boolean {
  if (fileRouteStructureChangedV1(request)) return true;
  let readsQueries: boolean | undefined;
  const projectReadsQueries = (): boolean => {
    if (readsQueries !== undefined) return readsQueries;
    const artifact = serverOperationRetainedNativeSolidDataOperationsV1(request.before.server);
    readsQueries = artifact !== undefined && nativeSolidDataOperationsOf(artifact).reads.length > 0;
    return readsQueries;
  };
  // The image table binds every HTTP route file and versions it by the emitted server modules the
  // route module reaches; those are in the server owner's contributor paths (the emitted graph),
  // which the partition index below covers. A new route file or handler module is not yet there.
  const http = new Set(
    [request.beforeFacts, request.prospective].flatMap((facts) => {
      const rows = retainedFileRouteHttpRootsV1(facts);
      return [...rows.files, ...rows.roots.map((root) => root.modulePath)];
    }),
  );
  const witness = request.before.client.nativeSolidDataProjection;
  const optimisticReads = new Set(
    witness === undefined ? [] : optimisticReadPathsOfCompileWitness(witness),
  );
  for (const path of paths) {
    // An unchanged importer can change the server side only through rows it holds that read an
    // import (an imported query key or argument target), so those are compared.
    if (unchangedImporters.has(path)) {
      if (
        unchangedImporterServerRowsChangedV1(request, path) ||
        (projectReadsQueries() && affectedPathRenderEdgesChangedV1(request, path))
      )
        return true;
      continue;
    }
    if (
      http.has(path) ||
      affectedPathHasRouterTopologyV1(request, path) ||
      affectedPathHasServerEntityV1(request, request.beforeFacts, path) ||
      affectedPathHasServerEntityV1(request, request.prospective, path) ||
      affectedPathHasNativeExecutionV1(request, request.beforeFacts, path) ||
      affectedPathHasNativeExecutionV1(request, request.prospective, path) ||
      affectedPathReadByOptimisticCensusV1(request, optimisticReads, path) ||
      (projectReadsQueries() && affectedPathRenderEdgesChangedV1(request, path)) ||
      path === request.before.server.carrierPath ||
      serverOperationPartitionAuthorityV1(request.before.server, path, (operation, visited) =>
        request.observe(
          Object.freeze({
            kind: `producer-index-${operation}`,
            path: visited,
          }),
        ),
      ) !== undefined
    )
      return true;
    if (request.currentCompilerFacts.find((row) => row.path === path)?.nativeExecution === true)
      return true;
  }
  return false;
}

/**
 * Whether an edited module the predecessor's server image does not load holds a top-level statement
 * a cold build refuses (`unloadedServerStatements`, KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE): one that writes `globalThis` or names
 * an import of a module the server runs: one the predecessor's server loads or reads (its emitted
 * modules and its owner's source, contributor, entity and carrier paths) or, with a server NF record,
 * one the server interprets. The edit then takes the server attempt and builds its artifact, whose
 * check refuses it; a carried artifact would skip the check. False where a cold build never refuses:
 * an image that loads no authored module (no server export, so the graph excludes every module), and
 * a module the server interprets under a record (the record's statement join decides it). Unchanged
 * importers keep their NF and so their statements.
 */
function editedPathsWriteServerStateV1(
  request: AffectedOwnerRequestV1,
  unchangedImporters: ReadonlySet<string>,
): boolean {
  const server = request.before.server;
  const record = server.artifact.serverRecordId !== undefined;
  const emitted = serverContributorEmittedSourcePathsV1(server.artifact.serverModules);
  if (emitted.length === 0 && !record) return false;
  const observe = (visited: string) =>
    request.observe(Object.freeze({ kind: "producer-index-read", path: visited }));
  const interpreted = (path: string, nf: NormNode) => {
    const selection = applicationInterpretedSelectionV1(
      nf,
      path,
      request.prospective.admissionConfiguration,
    );
    return selection.ok && selection.server === "interpreter";
  };
  let loaded: ReadonlySet<string> | undefined;
  for (const path of request.affectedPaths) {
    if (unchangedImporters.has(path) || emitted.includes(path)) continue;
    const facts = retainedCurrentOwnerFactsV1(request.prospective, path, observe);
    const file = facts?.file;
    if (facts === undefined || file == null) continue;
    if (record && interpreted(path, file.module.nf)) continue;
    const hit = unloadedServerStatements(file.module.nf, file.imports, (binding) => {
      const target = facts.resolutions.find(
        (row) =>
          row.specifier === binding.specifier &&
          row.domain === "project-module" &&
          row.status === "resolved",
      )?.targetPath;
      if (target == null) return false;
      loaded ??= new Set([
        ...emitted,
        ...server.sourcePaths,
        ...server.contributorPaths,
        ...server.entityPaths,
        server.carrierPath,
      ]);
      if (loaded.has(target)) return true;
      if (!record) return false;
      const nf = retainedCurrentOwnerFactsV1(request.prospective, target, observe)?.file?.module.nf;
      return nf !== undefined && interpreted(target, nf);
    });
    if (hit.length > 0) return true;
  }
  return false;
}

/** Server/global evidence can change without recompiling every client owner. */
function allowsAddressedServerRebuildV1(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
  /**
   * The server is affected beyond the affected-path tests below: an interpreted edit takes the
   * server attempt (any condition of its rule fired), or an edited unloaded module holds a
   * statement KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE refuses (`editedPathsWriteServerStateV1`).
   */
  serverAttempt: boolean,
): boolean {
  if (request.currentEntryChanged) return false;
  const contributors = new Set([
    ...request.before.server.sourcePaths,
    ...request.before.server.contributorPaths,
    ...request.before.server.entityPaths,
    request.before.server.carrierPath,
  ]);
  // An interpreted edit that takes the server attempt can change its server record or witness
  // through rows no affected-path test below reads (`interpretedServerAttemptReasonsV1`). A changed
  // file-page structure changes the Router tree, whatever the affected modules hold.
  let serverAffected = serverAttempt || fileRouteStructureChangedV1(request);
  for (const path of request.affectedPaths) {
    if (
      contributors.has(path) ||
      affectedPathHasRouterTopologyV1(request, path) ||
      affectedPathHasServerEntityV1(request, request.beforeFacts, path) ||
      affectedPathHasServerEntityV1(request, request.prospective, path) ||
      affectedPathHasNativeExecutionV1(request, request.beforeFacts, path) ||
      affectedPathHasNativeExecutionV1(request, request.prospective, path)
    )
      serverAffected = true;
  }
  return serverAffected || request.currentCompilerFacts.some((facts) => facts.nativeExecution);
}

/** The server functions `path`'s value uses name, by target (a call is a `calls` row). */
function serverFunctionReferencesAtV1(view: NativeFactsViewV1, path: string): string {
  return JSON.stringify(
    view
      .references(path)
      .flatMap((row) => (isNativeServerFunctionTargetV1(view, row.value) ? [row.value] : [])),
  );
}

/**
 * Why an interpreted edit takes the server attempt besides the shared owner criteria
 * (`globalOwnerRebuildRequiredV1`, rule A, which holds F): each condition under which the edit can
 * change the server record, its effects, the native witness or the rows the witness carries. Empty:
 * the edit changes no input of any server unit, and the session may carry the predecessor's server
 * basis (`carryServerBasis` states the precondition these establish). A wrong skip serves a stale
 * server, so a condition this rule cannot decide takes the attempt.
 *
 * - `ssr`, `entry`, `configuration`, `refused`: today's path for SSR (unchanged importers are CSR
 *   only), a changed client entry (the Router tree's entry slot), a changed derivation context
 *   (admission configuration the session's configuration key does not cover) and a refused
 *   session (its refusal is the server attempt's too).
 * - B: the stage is cold (no server basis to carry), modules joined, left or switched server host,
 *   or interpretation turned off.
 * - C: a module entered or left the server-only set (every statement a server root).
 * - D: server ownership or a server entry id changed.
 * - G: an edited path is a module the predecessor witness read (`readPaths`) and its NF id or
 *   imports changed: the witness's admission below compares exactly those and would refuse KST_COMPILE_WITNESS_INVALID.
 *   An edit that keeps both (whitespace, comments) admits the carried witness. It moves no source
 *   position the witness's rows hold: each lies in a module with native execution (a query, a
 *   Router action, a server or data call, a server function), whose edit fires A, or in a server
 *   unit (E). Only the carried `project` keeps the old comment table. An unchanged importer
 *   keeps its NF id and imports, and A compares the rows it holds. Without a retained witness there is no
 *   predecessor authority to carry.
 * - E: a work-item owner of the stage (any reason; a carried basis is never revisited for this
 *   stage's owners) or an affected path has a server unit before or after (stage 1's unit set,
 *   which holds a module gaining a capability import), or a server unit read its summary. A
 *   retarget through a unit-less barrel reaches the importing unit as a work item: the invalidation
 *   schedule files `dependency` for every transitive importer of a changed module
 *   (`scheduleInvalidationV1`).
 * - `server-reference`: an edited path uses a server function as a value, before or after, or an
 *   unchanged importer's such uses changed: the server analysis refuses an unbound one (KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE),
 *   which no client-side check raises.
 */
/**
 * Whether module `path`'s entry in the witness correspondence changed: its NF id or its imports
 * (local, imported, specifier), as `admitNativeSolidDataCompileWitnessCorrespondenceV1` compares
 * them over the normalized files the transport admits against. A module absent on either side
 * changed.
 */
function witnessReadModuleChangedV1(request: AffectedOwnerRequestV1, path: string): boolean {
  const observe = (visited: string): void =>
    request.observe(Object.freeze({ kind: "producer-index-read", path: visited }));
  const before = retainedCurrentOwnerFactsV1(request.beforeFacts, path, observe)?.normalizedFile;
  const after = retainedCurrentOwnerFactsV1(request.prospective, path, observe)?.normalizedFile;
  if (before == null || after == null) return true;
  if (before.nf.id !== after.nf.id || before.imports.length !== after.imports.length) return true;
  return before.imports.some((entry, index) => {
    const other = after.imports[index]!;
    return (
      entry.local !== other.local ||
      entry.imported !== other.imported ||
      entry.specifier !== other.specifier
    );
  });
}

function interpretedServerAttemptReasonsV1(
  request: AffectedOwnerRequestV1,
  session: ApplicationInterpretedSessionV1,
  serverOnlyChanged: readonly string[],
  unchangedImporters: ReadonlySet<string>,
): readonly string[] {
  const reasons: string[] = [];
  if (request.prospective.admissionConfiguration.ssr) reasons.push("ssr");
  if (request.currentEntryChanged) reasons.push("entry");
  if (request.beforeFacts.derivationContextId !== request.prospective.derivationContextId)
    reasons.push("configuration");
  const stage = session.stage;
  if (stage === undefined) return [...reasons, "refused"];
  // B
  const predecessor = stage.predecessor;
  if (session.sources.size === 0) reasons.push("interpretation-off");
  if (stage.cold !== undefined || predecessor === undefined) reasons.push("cold");
  if (stage.added.size > 0 || stage.removed.size > 0 || stage.serverHostChanged.size > 0)
    reasons.push("membership");
  // C
  if (serverOnlyChanged.length > 0) reasons.push("server-only");
  // D
  if (stage.serverOwnershipChanged.length > 0 || stage.serverEntriesChanged.length > 0)
    reasons.push("server-ownership");
  // G
  const witness = request.before.client.nativeSolidDataProjection;
  if (
    witness === undefined ||
    request.before.client.admittedServerReferences === undefined ||
    request.before.client.nativeRouterActions === undefined
  ) {
    reasons.push("witness-absent");
  } else {
    const read = new Set(witness.readPaths);
    if (
      request.affectedPaths.some(
        (path) =>
          !unchangedImporters.has(path) &&
          read.has(path) &&
          witnessReadModuleChangedV1(request, path),
      )
    )
      reasons.push("witness-read");
  }
  // E
  const units = stage.serverUnits;
  for (const path of new Set([...stage.owners, ...request.affectedPaths])) {
    if (
      units.has(path) ||
      predecessor?.serverUnits.has(path) === true ||
      (predecessor?.serverReaders.get(path)?.size ?? 0) > 0
    ) {
      reasons.push("server-unit");
      break;
    }
  }
  const before = nativeFactsViewOfV1(request.beforeFacts);
  const after = nativeFactsViewOfV1(request.prospective);
  const none = JSON.stringify([]);
  for (const path of request.affectedPaths) {
    const prior = serverFunctionReferencesAtV1(before, path);
    const current = serverFunctionReferencesAtV1(after, path);
    if (unchangedImporters.has(path) ? prior !== current : prior !== none || current !== none) {
      reasons.push("server-reference");
      break;
    }
  }
  return reasons;
}

/**
 * Why an attempt builds the server artifact, or undefined when it keeps the predecessor's server
 * owner (artifact, NF record, claim owner) and the interpreted session carries its server basis,
 * as a skipped attempt does (`gate.affected.server-owner.carried`; a build counts its reason as
 * `gate.affected.server-owner.built.*`). A build would produce the predecessor's artifact when:
 * - no edited module forced the attempt for KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE (`editedPathsWriteServerStateV1`): only the
 *   build's check refuses that statement, so it always builds (`unloaded-statement`);
 * - the analysis is a cutoff hit whose basis is the analysis the predecessor's client owner took
 *   (the same witness object), so the reused server operations, callable analysis, effects and
 *   references are the predecessor artifact's inputs;
 * - CSR, the same client entry, derivation context and module paths;
 * - no interpreted attempt reason fired but `witness-read` and `server-reference`: the skip
 *   rule's B-E, under which no input of any interpreted server unit changed
 *   (`carryServerBasis`); the shared owner criteria (A) are what the cutoff re-decided;
 * - no module whose NF or source differs from the basis's is in the predecessor artifact's
 *   canonical project (the modules the ESM image carries) or its owner's source, contributor,
 *   entity or carrier paths (an affected path the edit left unchanged, such as an importer, may
 *   be: its inputs are the basis's);
 * - the analysis's data operations encode to the predecessor artifact's bytes.
 * The client still takes the attempt's rebound witness and data operations.
 */
function serverOwnerBuildReasonV1(
  request: AffectedOwnerRequestV1,
  analysis: AddressedServerAnalysisV1,
  interpretedReasons: readonly string[],
  /** An edited unloaded module holds a statement KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE refuses: only the build checks it. */
  unloadedStatement: boolean,
): string | undefined {
  if (unloadedStatement) return "unloaded-statement";
  const cutoff = analysis.cutoff;
  if (cutoff === undefined) return "derived";
  if (
    cutoff.basis.executable.nativeSolidDataCompileWitness !==
    request.before.client.nativeSolidDataProjection
  )
    return "basis";
  if (request.prospective.admissionConfiguration.ssr) return "ssr";
  if (
    request.currentEntryChanged ||
    request.beforeFacts.derivationContextId !== request.prospective.derivationContextId
  )
    return "configuration";
  if (
    interpretedReasons.some((reason) => reason !== "witness-read" && reason !== "server-reference")
  )
    return "interpreted";
  const before = request.beforeFacts.derived.files;
  const after = request.prospective.derived.files;
  const paths = new Set(before.map((file) => file.path));
  if (before.length !== after.length || after.some((file) => !paths.has(file.path)))
    return "membership";
  const server = request.before.server;
  const held = new Set([
    ...serverArtifactPiecePathsV1(server.artifact),
    ...server.sourcePaths,
    ...server.contributorPaths,
    ...server.entityPaths,
    server.carrierPath,
  ]);
  if ([...cutoff.changed].some((path) => held.has(path))) return "server-module";
  const retained = serverOperationRetainedNativeSolidDataOperationsV1(server);
  const current = analysis.nativeSolidDataOperations;
  if (retained === undefined || current === undefined)
    return retained === current ? undefined : "data-operations";
  const a = nativeSolidDataOperationsEntryBytesOf(retained);
  const b = nativeSolidDataOperationsEntryBytesOf(current);
  return a.length === b.length && a.every((byte, index) => byte === b[index])
    ? undefined
    : "data-operations";
}

type NativeDataWitnessV1 = ProjectExecutableProjectionV1["nativeSolidDataCompileWitness"];
type NativeDataInputV1 = Parameters<typeof assembleNativeSolidDataOperations>[0];

/**
 * The data-operations artifact last assembled (or reused by a frame) for a compile witness, with
 * the other producer rows it read: its operation references, Router actions and Router tree.
 */
const WITNESS_DATA_OPERATIONS = new WeakMap<
  NativeDataWitnessV1,
  Readonly<{
    operationReferences: NativeDataInputV1["operationReferences"];
    routerActions: NativeDataInputV1["routerActions"];
    routerTree: NativeDataInputV1["routerTree"];
    artifact: ReturnType<typeof assembleNativeSolidDataOperations>;
  }>
>();

/**
 * The Router tree and data-operations payload one compile witness and its reference rosters
 * determine. The artifact is a function of its producer rows alone, all of which but the
 * operation references and Router actions the witness and entry slot fix (the tree is the
 * witness's memo, `deriveNativeRouterTreeFromWitness`). So without a frame, a witness whose last
 * artifact read equal references and actions and the same tree reuses it; a skipped server
 * attempt plans from its predecessor's witness on every edit. A frame keeps its own retention.
 */
function nativeDataAuthorityV1(
  witness: NativeDataWitnessV1,
  operationReferences: NativeDataInputV1["operationReferences"],
  routerActions: NativeDataInputV1["routerActions"],
  generatedRootEntrySlot: () => string,
  frame?: ServerAnalysisFrameV1,
  /** The predecessor attempt's authority and the modules that may differ from its project. */
  carry?: Readonly<{ prior: NativeAuthorityTakenV1; affected: ReadonlySet<string> }>,
) {
  const entry =
    nativeRouterWitnessOwnerKindV1(witness) === "generated-root"
      ? generatedRootEntrySlot()
      : undefined;
  const carriedTree =
    carry === undefined
      ? undefined
      : carriedNativeRouterTreeV1(witness, entry, carry.prior, carry.affected);
  const nativeRouterTree =
    carriedTree ??
    deriveNativeRouterTreeFromWitness({
      witness,
      ...(frame === undefined ? {} : { frame }),
      ...(entry === undefined ? {} : { generatedRootEntrySlot: entry }),
    });
  const prior = frame === undefined ? WITNESS_DATA_OPERATIONS.get(witness) : undefined;
  let nativeSolidDataOperations: ReturnType<typeof assembleNativeSolidDataOperations>;
  if (carriedTree !== undefined) {
    // The artifact is a function of its producer rows: the carried tree with the witness rows it
    // joins, and the operation references and Router actions, which a cutoff hit takes from its
    // basis's projection as they are (`cutoffServerProjectionV1`).
    nativeSolidDataOperations = carry!.prior.nativeSolidDataOperations;
    if (reuseAssertEnabled()) {
      const derived = assembleNativeSolidDataOperations({
        operationReferences,
        queryReferences: witness.serverReferences,
        queryCensus: witness.census,
        routerTree: nativeRouterTree,
        routerActions,
        optimisticMappings: optimisticMappingsOfCompileWitness(witness),
      });
      const difference = firstServerAnalysisDifferenceV1(nativeSolidDataOperations, derived);
      if (difference !== undefined) {
        throw new TypeError(
          `the carried data operations differ from their assembly at ${difference} (KARST_REUSE_ASSERT)`,
        );
      }
    }
    workCount("service.native-solid-data-operations.carried");
  } else if (
    prior !== undefined &&
    prior.routerTree === nativeRouterTree &&
    sameValueV1(prior.operationReferences, operationReferences) &&
    sameValueV1(prior.routerActions, routerActions)
  ) {
    workCount("service.native-solid-data-operations.reused");
    nativeSolidDataOperations = prior.artifact;
  } else {
    // A frame counts its own assembly or reuse.
    if (frame === undefined) workCount("service.native-solid-data-operations.assembled");
    nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences,
      queryReferences: witness.serverReferences,
      queryCensus: witness.census,
      routerTree: nativeRouterTree,
      routerActions,
      optimisticMappings: optimisticMappingsOfCompileWitness(witness),
      ...(frame === undefined ? {} : { frame }),
    });
  }
  WITNESS_DATA_OPERATIONS.set(
    witness,
    Object.freeze({
      operationReferences,
      routerActions,
      routerTree: nativeRouterTree,
      artifact: nativeSolidDataOperations,
    }),
  );
  return Object.freeze({ nativeRouterTree, nativeSolidDataOperations, entry });
}

/**
 * What a prepared server attempt took after its analysis: the Router tree, the data operations
 * and the construction closure. The next attempt that hits the server-analysis cutoff against
 * this attempt's basis takes each again while its inputs are equal (`nativeDataAuthorityV1`,
 * `nativeRouterConstructionClosureV1`).
 */
interface NativeAuthorityTakenV1 extends NativeRouterTreeTakenV1 {
  readonly nativeSolidDataOperations: ReturnType<typeof assembleNativeSolidDataOperations>;
  readonly closure: NativeRouterConstructionClosureTakenV1;
}

/** The publication's HTTP method table, scoped by the project id; absent without routing. */
function httpTableInputV1(options: ProjectOwnerProviderOptionsV1, facts: ColdFactSnapshot) {
  const structure = retainedFileRouteHttpTableV1(facts);
  return structure === undefined
    ? {}
    : {
        http: Object.freeze({
          projectScope: options.projectId,
          structure,
          serverOnly: fileRouteClientProjectionOfV1(options, facts).serverOnly,
        }),
      };
}

/**
 * The page structure a file-pages image binds, held by the snapshot's
 * retained inventory object; empty without file pages. Under file pages admission has already
 * refused a snapshot without an inventory.
 */
function filePagesInputV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
): Readonly<{ filePages?: NativeFileRoutePagesV1 }> {
  if (facts.admissionConfiguration.routing?.pages !== "files") return {};
  const inventory = retainedFileRouteInventoryV1(facts)?.inventory;
  if (inventory === undefined) throw new TypeError("file pages have no retained route inventory");
  return { filePages: retainedFileRoutePagesV1(inventory, options.projectId) };
}

/** The snapshot's routing input and its shared route projection over every module. */
function snapshotRoutesV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
): Readonly<{ routing: NativeRouteRoutingInputV1; routes: NativeRouteProjectionV1 }> {
  const routing = retainedRouteRoutingV1(facts, options.projectId);
  return Object.freeze({
    routing,
    routes:
      retainedDeclaredRouteProjectionV1(facts) ??
      nativeRouteProjectionV1({
        view: nativeFactsViewOfV1(facts),
        paths: facts.derived.files.map((file) => file.path),
        ...routing,
      }),
  });
}

/** The refused commit directives of the complete snapshot (KST_COMMIT_DIRECTIVE_INVALID). */
function commitDirectiveRefusalsV1(facts: ColdFactSnapshot): readonly FileRouteDiagnosticV1[] {
  const handlers = new Set(
    (retainedFileRouteInventoryV1(facts)?.inventory.entries ?? []).flatMap((entry) =>
      entry.handlers.flatMap((handler) =>
        handler.declaration === null
          ? []
          : [`${handler.declaration.modulePath}\0${handler.declaration.localName}`],
      ),
    ),
  );
  return commitDirectiveDiagnosticsV1(
    facts.derived.files.map((file) => ({ path: file.path, module: file.module.nf })),
    (path, name) => handlers.has(`${path}\0${name}`),
  );
}

/**
 * Route refusals before any owner compiles. File pages refuse with the snapshot's own codes
 * (KST_ROUTER_ROOT_CONFLICT–KST_ROUTE_CONFIGURATION_INVALID: root, patterns, exports, host paths, configuration), and any Router owner
 * with KST_ROUTER_ROOT_CONFLICT when nothing renders it or no one table owns the declared rows, beside host-namespace
 * claims, so no consumer that needs the generated manifest guesses at them. The retained
 * file-route refusals follow under every routing, so an explicit-pages role export or a
 * `paths-cycle` names its cause before the client compile refuses its symptom; then record routes.
 */
function routeAdmissionRefusalV1(
  options: ProjectOwnerProviderOptionsV1,
  facts: ColdFactSnapshot,
  snapshot: ReturnType<typeof snapshotRoutesV1>,
  /** The selected client entry slot; read only when an authored Router is rendered. */
  entry: () => string | null = () => coldClientEntrySlotV1(facts, options.preferredModule),
): ColdPreparationOwnerCompileAttemptV1 | undefined {
  const fileRoutes = nativeFileRouteDiagnosticsV1(snapshot.routing, snapshot.routes);
  const reported = new Set(fileRoutes);
  const diagnostics = [
    ...fileRoutes,
    ...nativeRouterOwnerDiagnosticsV1(
      snapshot.routing,
      snapshot.routes,
      nativeFactsViewOfV1(facts),
      facts.derived.files.map((file) => file.path),
      entry,
    ),
    ...publicAssetHostPathDiagnosticsV1(
      facts.assets.complete.assets.map((asset) => asset.path),
      options.contextMode === "explicit-browser",
    ),
    ...(options.contextMode === "explicit-browser"
      ? browserHostPathDiagnostics(facts, snapshot.routes)
      : []),
    ...commitDirectiveRefusalsV1(facts),
    // The retained inventory's refusals under every routing: under explicit pages the role
    // exports (KST_ROUTE_EXPORTS_INVALID `page-export-under-explicit`) and HTTP rows, under file pages `paths-cycle`
    // and the HTTP rows. The rows file pages already reported above, the manifest rows the owner
    // check reports, and KST_HTTP_HANDLER_PROFILE_UNSUPPORTED, which the client projection reports, are left out.
    ...retainedFileRouteDiagnosticsV1(facts).filter(
      (row) =>
        !reported.has(row) &&
        row.code !== "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED" &&
        row.repair.params.reason !== "manifest-without-file-pages",
    ),
  ];
  if (diagnostics.length > 0)
    return {
      kind: "refused",
      diagnostics: diagnostics as [(typeof diagnostics)[number], ...typeof diagnostics],
    };
  const records = nativeRecordRouteDiagnosticsV1(facts.derived, snapshot.routes);
  if (records.length > 0)
    return {
      kind: "refused",
      diagnostics: records as readonly [(typeof records)[number], ...(typeof records)[number][]],
    };
  return undefined;
}

/**
 * The last addressed server projection a provider derived or reused, with what it was derived
 * from: the basis of the early cutoff (`server-analysis-cutoff.ts`).
 */
interface ServerAnalysisCutoffBasisV1 {
  readonly executable: ProjectExecutableProjectionV1;
  /** The addressed project it projects. */
  readonly project: DerivedProject;
  /** Every module of the snapshot it was derived from, by path. */
  readonly files: ReadonlyMap<string, DerivedProject["files"][number]>;
  /** Its inputs beside modules and routes: pins, configuration, addressed paths, rewrites. */
  readonly key: string;
  readonly routing: NativeRouteRoutingInputV1;
  readonly routes: NativeRouteProjectionV1;
  readonly httpRoots: unknown;
  /** The native-fact view it was derived over: the row cutoff compares its rows. */
  readonly view: NativeFactsViewV1;
  /**
   * The row strings the row cutoff last took of its modules, by path, for one set of changed
   * modules (`positioned`): a module's server rows without the positions of that set, so a
   * reader's string keeps its own. Each is a function of `view`, `files`, the path and that set,
   * so a comparison against this basis with the same set reads the strings this basis took as
   * the current side and derives the basis side only for a path not kept. The check option
   * derives a kept string again and refuses a difference.
   */
  readonly rowViews: { positioned?: string; readonly rows: Map<string, string> };
  /**
   * What its derivation registered, read when it was derived: later passes over the same project
   * (route projections) add policy analyses that a derivation does not register.
   */
  readonly stored: StoredServerOperationDerivationV1;
  /** Its whole output's index, made at its first text cutoff attempt. */
  index?: ServerAnalysisOutputIndexV1;
  /** The index of the outputs the row cutoff keeps, made at its first row cutoff attempt. */
  keptIndex?: ServerAnalysisOutputIndexV1;
  /** What the attempt took after its analysis, once it took all of it without a refusal. */
  authority?: NativeAuthorityTakenV1;
}

/** A cutoff hit: the rebound projection, the tier that took it, and what it was rebound from. */
interface ServerAnalysisCutoffV1 {
  readonly projection: ProjectExecutableProjectionV1;
  readonly tier: "text" | "rows";
  /** The modules whose NF or source differs from the basis's. */
  readonly changed: ReadonlySet<string>;
  /** The changed modules and every module whose resolved rows read one (`changedReadersV1`). */
  readonly affected: ReadonlySet<string>;
  readonly basis: ServerAnalysisCutoffBasisV1;
}

/**
 * `changed` and every module of `paths` whose resolved rows read one of them, in `paths` order:
 * the modules whose native-fact rows may differ from the basis's (`NativeFactsViewV1.reads`).
 */
function changedReadersV1(
  view: NativeFactsViewV1,
  paths: Iterable<string>,
  changed: ReadonlySet<string>,
): ReadonlySet<string> {
  const affected = new Set<string>();
  for (const path of paths) {
    if (changed.has(path)) affected.add(path);
    else for (const at of changed) if (view.reads(path).has(at)) affected.add(path);
  }
  return affected;
}

/**
 * Per provider: each module's contribution to its interpreted edits' client transports, reused
 * while the module's plan input record is unchanged (`InterpretedClientContributionsV1`).
 */
const INTERPRETED_TRANSPORT_CONTRIBUTIONS = new WeakMap<
  ProjectOwnerProviderOptionsV1,
  InterpretedClientContributionsV1
>();

function interpretedTransportContributionsV1(
  options: ProjectOwnerProviderOptionsV1,
): InterpretedClientContributionsV1 {
  let contributions = INTERPRETED_TRANSPORT_CONTRIBUTIONS.get(options);
  if (contributions === undefined) {
    contributions = new InterpretedClientContributionsV1();
    INTERPRETED_TRANSPORT_CONTRIBUTIONS.set(options, contributions);
  }
  return contributions;
}

const SERVER_ANALYSIS_CUTOFF_BASES = new WeakMap<
  ProjectOwnerProviderOptionsV1,
  ServerAnalysisCutoffBasisV1
>();

/**
 * The first difference between an interpreted transport and the lane input's, refused: the
 * differential check of `interpretedTransportCheck`.
 */
function checkInterpretedTransportV1(
  built: InterpretedClientTransportV1,
  lane: InterpretedClientTransportV1,
): void {
  const difference = interpretedClientTransportDifferenceV1(built, lane);
  if (difference !== undefined) {
    throw new TypeError(
      `interpreted client transport differs from the lane input at ${difference}`,
    );
  }
  workCount("client-revision.interpreted-transport.checked");
}

/**
 * The test lane runs the full analysis beside every cutoff and derives every kept row string
 * again (`serverAnalysisCutoffCheck`).
 */
const SERVER_ANALYSIS_CUTOFF_CHECK_DEFAULT =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.VITEST === "true";

/**
 * Whether module `path` holds server code in `view`: a server function, a `"use server"`
 * directive, an execution or delivery directive (`"use esm"`, `"use interpreter"`, a profile,
 * `"use client"`), an entity, or a route row (its own Router table or one anchored in it).
 */
function holdsServerCodeV1(view: NativeFactsViewV1, path: string, nf: NormNode): boolean {
  const { directives, diagnostics } = executionDirectivesOfModuleV1(nf, path);
  return (
    view.serverFunctions(path).length > 0 ||
    view.directives(path).length > 0 ||
    directives.serverDirective ||
    directives.clientDirective ||
    directives.forceEsm ||
    directives.forceNf ||
    directives.interpreterProfile !== undefined ||
    diagnostics.length > 0 ||
    moduleStatements(nf).some((node) => entityStatementFromNorm(node) !== null) ||
    view.routes(path).length > 0 ||
    view.anchoredRoutes(path).length > 0
  );
}

/**
 * The rows of module `path` server analysis reads, from `view`: its native-fact rows (function-like
 * owners, query-authority violations, calls with a native kind or an edge, value uses, argument
 * sites, action members, render edges, directives, route rows, server functions) and its
 * declaration-index part without its NF nodes and source order.
 */
function serverAnalysisRowsV1(
  view: NativeFactsViewV1,
  path: string,
  file: DerivedProject["files"][number],
): unknown {
  const normalized = normalizedSourceFileForDerivedV1(file);
  const part = declIndexModulePart({
    path,
    module: normalized.nf,
    imports: declarationImportsV1(normalized),
  });
  return {
    owners: view.owners(path),
    violations: view.violations(path),
    calls: view.calls(path),
    references: view.references(path),
    argumentSites: view.argumentSites(path),
    actionMembers: view.actionMembers(path),
    renderEdges: view.renderEdges(path),
    directives: view.directives(path),
    routes: view.routes(path),
    anchoredRoutes: view.anchoredRoutes(path),
    serverFunctions: view.serverFunctions(path),
    declarations: {
      // A declaration's node and source order are its content and position, not a row.
      records: part.records.map(([key, { declaration: _node, sourceOrder: _order, ...record }]) => [
        key,
        record,
      ]),
      exports: part.exports,
      // No resolution flag: a prepared analysis holds no unresolved import (the executable
      // projection refuses one), and a changed module's kept unresolved imports are its residue.
      imports: part.imports,
    },
  };
}

/** Each module's NF in `of`, by path: names the declarations position-free rows stand in. */
function moduleOf(
  of: Pick<ServerAnalysisCutoffBasisV1, "files">,
): (path: string) => NormNode | undefined {
  return (path) => of.files.get(path)?.module.nf;
}

/** The census rows of `paths` a compile witness holds: action roots and uses, query uses. */
function witnessCensusRowsV1(
  witness: NativeSolidDataCompileWitness,
  paths: ReadonlySet<string>,
): unknown {
  return {
    actionRoots: witness.actionRoots.filter((row) => paths.has(row.key.modulePath)),
    actionUses: witness.actionUses.filter((row) => paths.has(row.source.path)),
    actionEmission: witness.actionEmission.uses.filter((row) => paths.has(row.sourceUse.path)),
    queryUses: witness.census.uses.filter((row) => paths.has(row.sourceUse.path)),
    routePreloadQueries: witness.routePreloadQueries.filter((row) => paths.has(row.sourceUse.path)),
  };
}

/** Use-site ids are hashed from occurrence paths: a position-free census row view drops them. */
const CENSUS_POSITION_IDS = new Set([
  "actionUseSiteId",
  "emissionOccurrenceId",
  "targetEmissionOccurrenceId",
  "actionUseSiteIds",
  "delegationTargetIds",
  "submissionsUseSiteId",
  "queryUseSiteId",
  "useSiteId",
  "printed",
  "sourceUse",
]);

function withoutCensusPositionIdsV1(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCensusPositionIdsV1);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) =>
      CENSUS_POSITION_IDS.has(key) ? [] : [[key, withoutCensusPositionIdsV1(entry)]],
    ),
  );
}

/** A cutoff miss, counted by the first condition that failed (`service.server-analysis.cutoff.miss.*`). */
function cutoffMissV1(reason: string): undefined {
  workCount(`service.server-analysis.cutoff.miss.${reason}`);
  return undefined;
}

/**
 * The basis's projection rebound to the current addressed project, when a cutoff rule holds
 * (`server-analysis-cutoff.ts`). Both tiers need the basis's non-module inputs, routing, routes,
 * HTTP roots and module paths, and the residue (`serverAnalysisModuleResidueV1`) of every module.
 *
 * The text tier: every module whose NF or source changed differs in `JsxText` text alone
 * (`jsxTextOnlyChangeV1`), and the whole output names no NF id the change replaced and holds no
 * position in a changed module. `rebindText` reuses the whole analysis.
 *
 * The row tier, otherwise. Each changed module (M):
 * - holds no server code, in the basis or now (`holdsServerCodeV1`), and is none of `serverPaths`
 *   (the predecessor server owner's source, contributor, entity and carrier paths, HTTP files);
 * - keeps its server rows, and every module whose resolved rows read it keeps its rows, with M's
 *   positions removed (`positionFreeRowsV1` over `serverAnalysisRowsV1`). Each side keeps the
 *   strings compared (`rowViews`).
 * The kept outputs (every output but the compile witness, its census and optimistic rows) name no
 * NF id the edit replaced and hold no position in M (`serverAnalysisOutputUnaffectedV1`).
 * `rebindRows` then derives the position rows again, refusing as cold derivation does, and M's
 * census rows must equal the basis's with positions and the ids hashed from them removed.
 *
 * Otherwise undefined: the caller derives.
 */
async function cutoffServerProjectionV1(
  basis: ServerAnalysisCutoffBasisV1 | undefined,
  current: Omit<ServerAnalysisCutoffBasisV1, "executable" | "stored" | "index" | "keptIndex">,
  serverPaths: ReadonlySet<string>,
  check: boolean,
  rebindText: (
    previous: ProjectExecutableProjectionV1,
    stored: StoredServerOperationDerivationV1,
  ) => Promise<ProjectExecutableProjectionV1>,
  rebindRows: (
    previous: ProjectExecutableProjectionV1,
    stored: StoredServerOperationDerivationV1,
  ) => Promise<ProjectExecutableProjectionV1>,
): Promise<ServerAnalysisCutoffV1 | undefined> {
  if (basis === undefined || basis.key !== current.key) return cutoffMissV1("basis");
  if (basis.files.size !== current.files.size) return cutoffMissV1("modules");
  const changed = new Set<string>();
  let textReplaced: string[] | undefined = [];
  for (const [path, file] of current.files) {
    const prior = basis.files.get(path);
    if (prior === undefined) return cutoffMissV1("modules");
    if (prior === file) continue;
    if (serverAnalysisModuleResidueV1(prior) !== serverAnalysisModuleResidueV1(file)) {
      return cutoffMissV1("residue");
    }
    const text =
      textReplaced === undefined ? undefined : jsxTextOnlyChangeV1(prior.module.nf, file.module.nf);
    if (text === undefined) textReplaced = undefined;
    else textReplaced!.push(...text);
    if (prior.module.nf.id !== file.module.nf.id || prior.module.source !== file.module.source) {
      changed.add(path);
    }
  }
  if (
    firstServerAnalysisDifferenceV1(basis.routing, current.routing) !== undefined ||
    firstServerAnalysisDifferenceV1(basis.routes, current.routes) !== undefined ||
    firstServerAnalysisDifferenceV1(basis.httpRoots, current.httpRoots) !== undefined
  ) {
    return cutoffMissV1("routes");
  }
  if (textReplaced !== undefined) {
    basis.index ??= (() => {
      const witness = basis.executable.nativeSolidDataCompileWitness;
      // The witness's project, routing and routes are inputs, compared above or replaced.
      const output = {
        ...basis.executable,
        nativeSolidDataCompileWitness: {
          ...witness,
          project: undefined,
          routing: undefined,
          routeProjection: undefined,
          // Held in a side table, not on the witness: indexed so a replaced id or position in
          // them blocks reuse.
          optimisticMappings: optimisticMappingsOfCompileWitness(witness),
        },
      };
      return serverAnalysisOutputIndexV1([output, basis.stored]);
    })();
    if (serverAnalysisOutputUnaffectedV1(basis.index, textReplaced, changed)) {
      const projection = await rebindText(basis.executable, basis.stored);
      const affected = changedReadersV1(current.view, current.files.keys(), changed);
      return { projection, tier: "text", changed, affected, basis };
    }
  }
  const replaced: string[] = [];
  for (const path of changed) {
    const prior = basis.files.get(path)!;
    const file = current.files.get(path)!;
    if (
      serverPaths.has(path) ||
      holdsServerCodeV1(basis.view, path, prior.module.nf) ||
      holdsServerCodeV1(current.view, path, file.module.nf)
    ) {
      return cutoffMissV1("server-code");
    }
    replaced.push(...replacedNodeIdsV1(prior.module.nf, file.module.nf));
  }
  // M's rows, and the rows of every module whose resolution read M, without M's positions.
  const affected = changedReadersV1(current.view, current.files.keys(), changed);
  const positioned = [...changed].sort(canonicalBytewiseCompare).join("\0");
  const rowsOf = (
    of: Pick<ServerAnalysisCutoffBasisV1, "view" | "files" | "rowViews">,
    path: string,
  ): string => {
    const kept = of.rowViews;
    if (kept.positioned !== positioned) {
      kept.rows.clear();
      kept.positioned = positioned;
    }
    const derived = (): string =>
      positionFreeRowsV1(
        serverAnalysisRowsV1(of.view, path, of.files.get(path)!),
        changed,
        moduleOf(of),
        path,
      );
    let rows = kept.rows.get(path);
    if (rows === undefined) kept.rows.set(path, (rows = derived()));
    else {
      workCount("service.server-analysis.cutoff.rows.kept");
      if (check && rows !== derived()) {
        throw new TypeError(`server analysis cutoff kept rows of ${path} differ from derivation`);
      }
    }
    return rows;
  };
  for (const path of affected) {
    if (rowsOf(basis, path) !== rowsOf(current, path)) return cutoffMissV1("rows");
  }
  basis.keptIndex ??= (() => {
    // The kept outputs: the compile witness, the query census it holds and the optimistic targets
    // are derived again.
    const {
      nativeSolidDataCompileWitness: _witness,
      nativeRouterQueries: _census,
      optimisticTargets: _targets,
      ...kept
    } = basis.executable;
    return serverAnalysisOutputIndexV1([kept, basis.stored]);
  })();
  if (!serverAnalysisOutputUnaffectedV1(basis.keptIndex, replaced, changed))
    return cutoffMissV1("kept-outputs");
  const projection = await rebindRows(basis.executable, basis.stored);
  const censusRows = (
    witness: NativeSolidDataCompileWitness,
    of: Pick<ServerAnalysisCutoffBasisV1, "files">,
  ) =>
    positionFreeRowsV1(
      withoutCensusPositionIdsV1(witnessCensusRowsV1(witness, changed)),
      changed,
      moduleOf(of),
    );
  if (
    censusRows(basis.executable.nativeSolidDataCompileWitness, basis) !==
    censusRows(projection.nativeSolidDataCompileWitness, current)
  ) {
    return cutoffMissV1("census");
  }
  return { projection, tier: "rows", changed, affected, basis };
}

/**
 * Analyze the addressed server graph from retained per-module contributions: `frame` re-derives
 * the contributions of affected modules and of modules whose complete keys changed. Partitioned
 * artifact generation is emission. When the provider's last projection holds for this graph
 * (`cutoffServerProjectionV1`), it is reused instead; the check option derives beside it and
 * refuses any difference.
 */
async function addressedServerAnalysisV1(
  options: ProjectOwnerProviderOptionsV1,
  request: AffectedOwnerRequestV1,
  signal: AbortSignal,
  frame: ServerAnalysisFrameV1 | undefined,
  /** An interpreted attempt: the analysis covers every module (the client transport plans them all). */
  completeGraph = false,
) {
  const pendingPaths = new Set([
    ...request.affectedPaths,
    ...(completeGraph ? request.prospective.derived.files.map((file) => file.path) : []),
    ...request.before.server.sourcePaths,
    ...request.before.server.contributorPaths,
    ...request.before.server.entityPaths,
    request.before.server.carrierPath,
  ]);
  for (const facts of request.currentCompilerFacts) {
    for (const path of facts.nativeTargetPaths) pendingPaths.add(path);
  }
  // The compile witness reads every module of the project that holds a native row, imported or
  // not (a query read in a module no route renders is an `ordinary-revalidation` read). A module
  // the predecessor witness read stays addressed, though no edge reaches it any more (a re-export
  // swap orphans a reader) or ever did; an edited module and its importers are affected paths.
  for (const path of request.before.client.nativeSolidDataProjection?.readPaths ?? [])
    pendingPaths.add(path);
  // HTTP handlers are server entry roots: their route files and declaring modules are owners.
  const http = retainedFileRouteHttpRootsV1(request.prospective);
  for (const path of [...http.files, ...http.roots.map((root) => root.modulePath)])
    pendingPaths.add(path);
  const view = nativeFactsViewOfV1(request.prospective);
  const routing = retainedRouteRoutingV1(request.prospective, options.projectId);
  // File pages: the router root's generated manifest imports every page module,
  // an edge no resolution row names, so the graph holds the root and the pages it reaches.
  for (const path of [
    ...(routing.inventory?.roots ?? []),
    ...(routing.inventory?.pages ?? []).map((page) => page.file),
  ]) {
    pendingPaths.add(path);
  }
  const owners = new Map<string, NonNullable<ReturnType<typeof retainedCurrentOwnerFactsV1>>>();
  const queue = [...pendingPaths].sort(canonicalBytewiseCompare);
  for (let index = 0; index < queue.length; index += 1) {
    const path = queue[index]!;
    const facts = retainedCurrentOwnerFactsV1(request.prospective, path, (visited) =>
      request.observe(Object.freeze({ kind: "producer-index-read", path: visited })),
    );
    if (
      facts?.source === null ||
      facts?.source === undefined ||
      facts.file === null ||
      facts.normalizedFile === null
    )
      continue;
    owners.set(path, facts);
    // A complete graph already holds every module a row or import can name.
    if (completeGraph) continue;
    for (const target of [
      // The declaration index consumes each selected owner's retained imports,
      // including bindings that have no native callable or value edge.
      ...facts.resolutions.flatMap((resolution) =>
        resolution.domain === "project-module" &&
        resolution.status === "resolved" &&
        resolution.targetPath !== null
          ? [resolution.targetPath]
          : [],
      ),
      ...nativeTargetModulesAtV1(view, path, true),
    ]) {
      if (pendingPaths.has(target)) continue;
      pendingPaths.add(target);
      queue.push(target);
    }
  }
  const selected = [...owners.values()].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  );
  const files = Object.freeze(selected.map((owner) => owner.file!));
  const provisional: DerivedProject = Object.freeze({
    files,
    autofixCount: 0,
    rewrites: Object.freeze(
      request.before.server.derivation.project.rewrites.filter((row) =>
        selected.some((owner) => owner.path === row.path),
      ),
    ),
    id: request.before.server.derivation.project.id,
  });
  const project = Object.freeze({
    ...provisional,
    id: serverOperationProgramIdV1(provisional),
  });
  const normalized: NormProject = Object.freeze({
    files: Object.freeze(project.files.map(normalizedSourceFileForDerivedV1)),
    autofixCount: 0,
    rewrites: project.rewrites,
    classDegrades: Object.freeze([]),
  });
  const compilePath = project.files[0]?.path;
  if (compilePath === undefined) throw new TypeError("addressed server graph is empty");
  request.observe(Object.freeze({ kind: "producer-compile", path: compilePath }));
  const pins = Object.freeze({
    programId: serverOperationProgramIdV1(project),
    activationId: options.activationId,
  });
  // The addressed graph may be a subset of the snapshot: project exactly its modules.
  const routes = nativeRouteProjectionV1({
    view,
    paths: normalized.files.map((file) => file.path),
    ...routing,
  });
  const effectsAnalysis = effectsAnalysisEnabledV1(request.prospective.admissionConfiguration);
  const completeProject = () => {
    const complete: NormProject = Object.freeze({
      ...normalized,
      files: Object.freeze(request.prospective.derived.files.map(normalizedSourceFileForDerivedV1)),
    });
    return { files: complete.files, declarationIndex: declarationIndexV1(complete) };
  };
  const derive = (derivedProject: DerivedProject, retained: ServerAnalysisFrameV1 | undefined) =>
    projectExecutableProjectionV1({
      defaultCommit: request.prospective.admissionConfiguration.commit,
      effectsAnalysis,
      sources: Object.freeze(selected.map((owner) => owner.source!)),
      normalizedProject: normalized,
      derivedProject,
      view,
      declarationIndex: declarationIndexV1(normalized, retained),
      routing,
      routes,
      // `view` reads the complete prospective project; its value-use refusal reads the same files.
      completeProject,
      pins,
      ...(retained === undefined ? {} : { frame: retained }),
      httpRoots: http.roots,
      querySourceCheckPaths: request.affectedPaths,
    });
  const basis = Object.freeze({
    project,
    files: new Map(request.prospective.derived.files.map((file) => [file.path, file] as const)),
    key: JSON.stringify([
      pins,
      request.prospective.admissionConfiguration.commit ?? null,
      effectsAnalysis,
      project.files.map((file) => file.path),
      project.rewrites,
    ]),
    routing,
    routes,
    httpRoots: http.roots,
    view,
    rowViews: { rows: new Map<string, string>() },
  });
  // Read once: an interleaved analysis on this provider may replace the stored basis meanwhile.
  const previous = SERVER_ANALYSIS_CUTOFF_BASES.get(options);
  const check = options.serverAnalysisCutoffCheck ?? SERVER_ANALYSIS_CUTOFF_CHECK_DEFAULT;
  const cutoff = await cutoffServerProjectionV1(
    previous,
    basis,
    // The modules whose code the predecessor's server owner holds or reaches.
    new Set([
      ...request.before.server.sourcePaths,
      ...request.before.server.contributorPaths,
      ...request.before.server.entityPaths,
      request.before.server.carrierPath,
      ...http.files,
      ...http.roots.map((root) => root.modulePath),
    ]),
    check,
    (prior, stored) =>
      rebindProjectExecutableProjectionV1({
        previous: prior,
        stored,
        normalizedProject: normalized,
        derivedProject: project,
        view,
        pins,
        routing,
        routes,
        querySourceCheckPaths: request.affectedPaths,
      }),
    (prior, stored) =>
      rederiveProjectPositionRowsV1({
        previous: prior,
        stored,
        sources: Object.freeze(selected.map((owner) => owner.source!)),
        normalizedProject: normalized,
        derivedProject: project,
        view,
        pins,
        routing,
        routes,
        effectsAnalysis,
        completeProject,
        ...(frame === undefined ? {} : { frame }),
        querySourceCheckPaths: request.affectedPaths,
      }),
  );
  const reused = cutoff?.projection;
  if (reused !== undefined) {
    workCount("service.server-analysis.cutoff");
    if (check) {
      // A separate project object, so the check registers nothing on the reused one. The
      // derivation each registers (rows, closures, policy analyses) is compared too.
      const separate: DerivedProject = Object.freeze({
        ...project,
        files: Object.freeze([...project.files]),
      });
      const derived = await derive(separate, undefined);
      // `rowByClosure` is the frame's row cache, which a derivation without a frame leaves empty.
      const registered = (of: DerivedProject, projection: ProjectExecutableProjectionV1) => {
        const { rowByClosure: _cache, ...derivation } = storedServerOperationDerivationV1({
          project: of,
          pins,
          serverOperations: projection.serverOperations,
          callableAnalysis: projection.serverCallableAnalysis,
        });
        return derivation;
      };
      const difference = firstServerAnalysisDifferenceV1(
        [
          reused,
          registered(project, reused),
          optimisticMappingsOfCompileWitness(reused.nativeSolidDataCompileWitness),
        ],
        [
          derived,
          registered(separate, derived),
          optimisticMappingsOfCompileWitness(derived.nativeSolidDataCompileWitness),
        ],
      );
      if (difference !== undefined) {
        throw new TypeError(`server analysis cutoff differs from derivation at ${difference}`);
      }
    }
  }
  const executable = reused ?? (await derive(project, frame));
  const stored: ServerAnalysisCutoffBasisV1 = {
    executable,
    ...basis,
    // A reused projection keeps its basis's kept outputs, so its stored derivation and their
    // index hold; the whole output's index holds only when the text tier kept the witness too.
    ...(cutoff === undefined
      ? {
          stored: storedServerOperationDerivationV1({
            project,
            pins,
            serverOperations: executable.serverOperations,
            callableAnalysis: executable.serverCallableAnalysis,
          }),
        }
      : {
          stored: previous!.stored,
          ...(previous!.keptIndex === undefined ? {} : { keptIndex: previous!.keptIndex }),
          ...(cutoff.tier === "text" && previous!.index !== undefined
            ? { index: previous!.index }
            : {}),
        }),
  };
  SERVER_ANALYSIS_CUTOFF_BASES.set(options, stored);
  // On a cutoff hit, what the basis's attempt took after its analysis is taken again where its
  // inputs are equal: every module outside `affected` holds the NF and rows it held then, and
  // the changed modules' declaration rows without nodes are equal (both tiers establish it).
  const prior = cutoff === undefined ? undefined : cutoff.basis.authority;
  const admittedEntityNames = Object.freeze(
    normalized.files
      .flatMap((file) =>
        moduleStatements(file.nf).flatMap((node) => {
          const entity = entityStatementFromNorm(node);
          return entity === null ? [] : [entity.name];
        }),
      )
      .sort(canonicalBytewiseCompare),
  );
  const nativeData = nativeDataAuthorityV1(
    executable.nativeSolidDataCompileWitness,
    executable.nativeServerReferences,
    executable.nativeRouterActions,
    () =>
      resolveClientEntry(
        normalized,
        options.preferredModule,
        request.prospective.admissionConfiguration.routing,
      ).slot,
    frame,
    prior === undefined ? undefined : { prior, affected: cutoff!.affected },
  );
  // The carrier owner's compile admits this tree against the same verification project; the
  // construction closure is checked here, as cold admission of the complete client input does.
  const closure = nativeRouterConstructionClosureV1(
    normalized,
    nativeData.nativeRouterTree,
    prior === undefined ? undefined : { closure: prior.closure, changed: cutoff!.changed },
  );
  stored.authority = Object.freeze({
    witness: executable.nativeSolidDataCompileWitness,
    generatedRootEntrySlot: nativeData.entry,
    tree: nativeData.nativeRouterTree,
    nativeSolidDataOperations: nativeData.nativeSolidDataOperations,
    closure,
  });
  if (cancelled(signal) !== undefined) return CANCELLED;
  const currentProject: DerivedProject = Object.freeze({
    ...project,
    ...executable,
  });
  const carrier = currentProject.files.find(
    (file) => file.path === request.before.server.carrierPath,
  );
  if (carrier === undefined) throw new TypeError("addressed server graph lost its carrier");
  return Object.freeze({
    kind: "prepared" as const,
    project: currentProject,
    executable,
    carrier,
    nativeSolidDataOperations: nativeData.nativeSolidDataOperations,
    // The cutoff hit this projection reuses, if any: the server owner carry reads it.
    ...(cutoff === undefined ? {} : { cutoff }),
    clientAuthority: serverClientAuthorityV1(
      request.prospective,
      normalized,
      admittedEntityNames,
      executable,
      nativeData,
      pins,
    ),
  });
}

/** The client's native authority from one server analysis of `normalized`. */
function serverClientAuthorityV1(
  facts: ColdFactSnapshot,
  normalized: NormProject,
  admittedEntityNames: readonly string[],
  executable: ProjectExecutableProjectionV1,
  nativeData: Pick<
    ReturnType<typeof nativeDataAuthorityV1>,
    "nativeRouterTree" | "nativeSolidDataOperations"
  >,
  pins: ArtifactPins,
) {
  return Object.freeze({
    generatedVerificationProject: normalized,
    admittedEntityNames,
    nativeRouterTree: nativeData.nativeRouterTree,
    nativeSolidDataOperations: nativeData.nativeSolidDataOperations,
    nativeRouterActions: executable.nativeRouterActions,
    nativeAuthority: Object.freeze({
      pins,
      sourceAuthorities: executable.nativeRouterQueryReferences.sourceAuthorities,
      serverReferences: executable.nativeRouterQueryReferences.serverReferences,
      serverOperations: executable.nativeRouterQueryCallables,
      queryCensus: executable.nativeSolidDataCompileWitness.census,
      actionEmission: executable.nativeSolidDataCompileWitness.actionEmission,
      routing: executable.nativeSolidDataCompileWitness.routing,
      effectsAnalysis: effectsAnalysisEnabledV1(facts.admissionConfiguration),
    }),
  });
}

/** The current compiler facts of the carrier, whose emission replaces the generated owners. */
function carrierCompilerFactsV1(
  current: CurrentClientCompilerFactsV1,
  authority: ReturnType<typeof serverClientAuthorityV1>,
): CurrentClientCompilerFactsV1 {
  return Object.freeze({
    ...current,
    nativeAuthority: authority.nativeAuthority,
    nativeRouterTree: authority.nativeRouterTree,
    nativeSolidDataOperations: authority.nativeSolidDataOperations,
    nativeRouterActions: authority.nativeRouterActions,
    generatedVerificationProject: authority.generatedVerificationProject,
    admittedEntityNames: authority.admittedEntityNames,
  });
}

/**
 * Generate the partitioned server artifact for exactly one addressed analysis, re-emitting only
 * server modules in the preparer's affected set or whose complete emission key changed. The
 * artifact is neither encoded nor admitted here: its claim owner does both once, after the UI
 * carriers are attached.
 */
async function addressedServerArtifactV1(
  options: ProjectOwnerProviderOptionsV1,
  analysis: AddressedServerAnalysisV1,
  request: AffectedOwnerRequestV1,
  facts: ColdFactSnapshot,
  interpreted: InterpretedPassV1 | undefined,
  observe: Observe,
): Promise<VersionArtifact> {
  const nodeBuiltinImports = facts.admissionConfiguration.nodeBuiltinImports === true;
  const frames = serverEmissionFramesOfV1(
    options,
    facts,
    analysis.project.files,
    new Set(request.affectedPaths),
  );
  // The modules the analysis did not address: the unloaded-module check (KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE) reads them, as
  // a cold build reads every module.
  const addressed = new Set(analysis.project.files.map((file) => file.path));
  const outsideModules = request.prospective.derived.files.filter(
    (file) => !addressed.has(file.path),
  );
  const artifact = await buildPartitionedVersionArtifact({
    project: analysis.project,
    tenantId: options.tenantId,
    profile: options.linkedProfile,
    // The cold publisher's execution selection: interpreted server code is the pass's successor.
    admissionConfiguration: facts.admissionConfiguration,
    ...(interpreted === undefined
      ? {}
      : { interpreted: interpretedServerPublicationV1(interpreted) }),
    admission: "deferred",
    ...frames,
    ...httpTableInputV1(options, facts),
    base: Object.freeze({
      modulePath: analysis.carrier.path,
      imports: analysis.carrier.imports,
      serverOperations: analysis.executable.serverOperations,
      ...(options.contextMode === undefined ? {} : { contextMode: options.contextMode }),
      ...(options.bareImports === undefined ? {} : { bareImports: options.bareImports }),
      ...(nodeBuiltinImports ? { nodeBuiltinImports: true } : {}),
      ...filePagesInputV1(options, facts),
      ...(outsideModules.length === 0 ? {} : { outsideModules }),
      ...(analysis.nativeSolidDataOperations === undefined
        ? {}
        : { nativeSolidDataOperations: analysis.nativeSolidDataOperations }),
    }),
  });
  frames.emission?.finish(serverContributorEmittedSourcePathsV1(artifact.serverModules), (path) =>
    observe(Object.freeze({ kind: "producer-server-emit", path })),
  );
  frames.encodingPieces?.finish(serverArtifactPiecePathsV1(artifact));
  observe(Object.freeze({ kind: "producer-emit", path: analysis.carrier.path }));
  if (
    serverOperationArtifactDerivationV1(artifact) === undefined ||
    partitionedArtifactLinkedOwnerSelectionV1(artifact) === undefined
  ) {
    throw new TypeError("addressed server publisher did not retain current owner authority");
  }
  return artifact;
}

/** Compare the exact admitted exported transport bindings owned by each source. */
function changedServerTransportScopesV1(
  previous: ClientRevisionClaimOwnerV1["admittedServerReferences"],
  next: NonNullable<ClientRevisionClaimOwnerV1["admittedServerReferences"]>,
): readonly string[] {
  const roster = (authority: ClientRevisionClaimOwnerV1["admittedServerReferences"]) => {
    const modules = new Map<string, string[]>();
    for (const binding of authority?.bindings ?? []) {
      const rows = modules.get(binding.modulePath) ?? [];
      rows.push(JSON.stringify([binding.exportName, binding.serverReferenceId]));
      modules.set(binding.modulePath, rows);
    }
    return new Map(
      [...modules].map(
        ([path, rows]) => [path, JSON.stringify(rows.sort(canonicalBytewiseCompare))] as const,
      ),
    );
  };
  const before = roster(previous);
  const after = roster(next);
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path) !== after.get(path))
    .sort(canonicalBytewiseCompare);
}

/**
 * Modules whose census query sources differ. A census source's declaration never enters the
 * client (`clientModulePlanV1`), so a server function that becomes, or stops being, a query's
 * source changes its module's partition, though only the query's module (an importer) was edited.
 */
function changedCensusSourceOwnersV1(
  previous: { readonly sources: readonly CensusSourceRowV1[] } | undefined,
  next: { readonly sources: readonly CensusSourceRowV1[] },
): readonly string[] {
  const roster = (sources: readonly CensusSourceRowV1[]) => {
    const modules = new Map<string, string[]>();
    for (const row of sources) {
      const rows = modules.get(row.modulePath);
      if (rows === undefined) modules.set(row.modulePath, [row.exportName]);
      else rows.push(row.exportName);
    }
    return new Map(
      [...modules].map(
        ([path, rows]) => [path, JSON.stringify(rows.sort(canonicalBytewiseCompare))] as const,
      ),
    );
  };
  const before = roster(previous?.sources ?? []);
  const after = roster(next.sources);
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => before.get(path) !== after.get(path),
  );
}

interface CensusSourceRowV1 {
  readonly modulePath: string;
  readonly exportName: string;
}

/**
 * Owners whose component query reads or their active leaf routes differ: the
 * inputs of each read's emitted delivery (`deriveNativeActiveKeyDelivery`).
 * A route edit (a preload added, removed or moved changes its route's id)
 * changes them for components the edited module only references. Route-preload
 * reads stay out: the Router tree owner emits them from its own route table.
 */
function changedQueryDeliveryOwnersV1(
  previous: AdmittedNativeSolidDataOperationsArtifact | undefined,
  next: AdmittedNativeSolidDataOperationsArtifact | undefined,
): readonly string[] {
  const roster = (artifact: AdmittedNativeSolidDataOperationsArtifact | undefined) => {
    const owners = new Map<string, string[]>();
    const push = (map: Map<string, string[]>, key: string, row: string) => {
      const rows = map.get(key);
      if (rows === undefined) map.set(key, [row]);
      else rows.push(row);
    };
    if (artifact !== undefined) {
      const operations = nativeSolidDataOperationsOf(artifact);
      const leaves = new Map<string, string[]>();
      for (const row of operations.activeView) push(leaves, row.queryUseSiteId, row.leafRouteId);
      for (const read of operations.reads) {
        if (read.settlement === "route-preload") continue;
        const hash = read.ownerId.lastIndexOf("#");
        push(
          owners,
          hash < 0 ? read.ownerId : read.ownerId.slice(0, hash),
          JSON.stringify([
            read,
            (leaves.get(read.queryUseSiteId) ?? []).sort(canonicalBytewiseCompare),
          ]),
        );
      }
    }
    return new Map(
      [...owners].map(
        ([path, rows]) => [path, JSON.stringify(rows.sort(canonicalBytewiseCompare))] as const,
      ),
    );
  };
  const before = roster(previous);
  const after = roster(next);
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => before.get(path) !== after.get(path),
  );
}

/**
 * Compiler preparation for an addressed successor. Every full-build decision
 * (previous UI plan, global rebuild, uncovered ecosystem specifier) resolves
 * here to a complete preparation before any partition or artifact is emitted.
 */
/** The rows the change's NF operations kept, paired over the transition's rosters. */
function operationSitePairsV1(
  transition: AffectedOwnerRequestV1["authoredSiteTransition"],
): readonly AuthoredSiteOperationPairV1[] | undefined {
  if (transition?.keptNodes === undefined) return undefined;
  const pairs = authoredSiteOperationPairsV1({
    previousRoster: transition.previousRoster,
    nextRoster: transition.nextRoster,
    modules: transition.keptNodes,
  });
  return pairs.length === 0 ? undefined : pairs;
}

async function prepareAffectedOwnersV1(
  options: ProjectOwnerProviderOptionsV1,
  request: AffectedOwnerRequestV1,
  signal: AbortSignal,
): Promise<ColdPreparationOwnerCompileAttemptV1> {
  const refusedRoutes = routeAdmissionRefusalV1(
    options,
    request.prospective,
    snapshotRoutesV1(options, request.prospective),
    () =>
      request.currentEntryChanged
        ? coldClientEntrySlotV1(request.prospective, options.preferredModule)
        : clientRevisionEntryCarrierV1(request.before.client),
  );
  if (refusedRoutes !== undefined) return refusedRoutes;
  // An unchanged entry is the predecessor's; a changed one was selected by the full ladder.
  const routeClient = fileRouteClientProjectionOfV1(
    options,
    request.prospective,
    request.currentEntryChanged ? undefined : request.before.client.entryPath,
  );
  if (routeClient.diagnostics.length > 0) {
    return {
      kind: "refused",
      diagnostics: routeClient.diagnostics as readonly [
        (typeof routeClient.diagnostics)[number],
        ...(typeof routeClient.diagnostics)[number][],
      ],
    };
  }
  const environmentReads = environmentReadRefusalOfV1(request.prospective);
  if (environmentReads !== undefined) return { kind: "refused", diagnostics: environmentReads };
  // A module entering or leaving the server-only set changes its client partition without an edit.
  const serverOnly = new Set(routeClient.serverOnly);
  const priorServerOnly = new Set(
    fileRouteClientProjectionOfV1(options, request.beforeFacts, request.before.client.entryPath)
      .serverOnly,
  );
  const serverOnlyChanged = [...new Set([...serverOnly, ...priorServerOnly])].filter(
    (path) => serverOnly.has(path) !== priorServerOnly.has(path),
  );
  // A plan binds the complete source head and both projections. The affected
  // path re-derives placement over the complete successor roster, compiles
  // both projections of each affected owner and relinks every retained owner.
  // Without the predecessor's own placement evidence, rebuild instead.
  // An interpreted graph owns live cells across all of its declaration owners.
  // Until the graph successor handoff is installed, emit one complete image.
  // Transition outputs name the accepted revision, which is the record predecessor also when the
  // derivation basis is a candidate of the call.
  const recordRevisionId =
    request.record?.normalizedProjectRevisionId ??
    request.beforeFacts.normalized.revision.normalizedProjectRevisionId;
  const transition = request.authoredSiteTransition;
  if (
    transition !== undefined &&
    (transition.previousRoster.head.projectId !== recordRevisionId ||
      transition.nextRoster.head.projectId !==
        request.prospective.normalized.revision.normalizedProjectRevisionId)
  ) {
    throw new TypeError("ordinary source transition does not name the exact prepared owner facts");
  }
  // The predecessor is the record the before owner's compile prepared; a successor of a
  // non-interpreted owner names none and its state starts fresh.
  const catalogEvidence = request.catalogEvidence;
  if (
    catalogEvidence !== undefined &&
    (catalogEvidence.previousRevisionId !== recordRevisionId ||
      catalogEvidence.nextRevisionId !==
        request.prospective.normalized.revision.normalizedProjectRevisionId)
  ) {
    throw new TypeError("catalog source transition does not name the exact prepared owner facts");
  }
  const catalog = catalogEvidence?.relation;
  const predecessor = clientRevisionApplicationClientV1(
    (request.record ?? request.before).client,
  )?.id;
  const interpretedTransition: ClientInterpretedTransitionV1 | undefined =
    predecessor === undefined
      ? undefined
      : (() => {
          const breaks = Object.freeze(
            (transition?.declarations ?? []).flatMap((row) =>
              row.evidence !== "explicit-break"
                ? []
                : [
                    row.next.scope === "module"
                      ? {
                          scope: "module" as const,
                          path: row.next.modulePath,
                          name: row.next.localName,
                        }
                      : {
                          scope: "component" as const,
                          path: row.next.modulePath,
                          component: row.next.componentName,
                          name: row.next.localName,
                        },
                  ],
            ),
          );
          const sitePairs = operationSitePairsV1(transition);
          // The rows the batch removed or made, from the accepted correspondence its kept nodes
          // took part in; a change without kept nodes has none.
          const batchRows =
            transition?.keptNodes === undefined
              ? undefined
              : authoredSiteBatchRowsV1(transition.correspondence.authoredSites);
          return Object.freeze({
            predecessor,
            breaks,
            ...(sitePairs === undefined ? {} : { sitePairs }),
            ...(batchRows === undefined ? {} : { batchRows }),
            ...(catalog === undefined
              ? {}
              : {
                  catalog: Object.freeze({
                    catalogPairs: catalog.catalogPairs,
                    catalogResets: catalog.catalogResets,
                  }),
                }),
          });
        })();
  workCount("gate.affected.paths", request.affectedPaths.length);
  // The interpreted successor runs over the preparer's work items; a
  // direct caller without them names every affected path as its own source change.
  const sourceItems =
    request.workItems ??
    request.affectedPaths.map((owner) =>
      Object.freeze({
        owner,
        reasons: Object.freeze([Object.freeze({ kind: "source-content" as const, owner })]),
      }),
    );
  // A module entering or leaving the server-only set changes its declaration-graph rows (every
  // statement a server root) without an edit of its own.
  const itemOwners = new Set(sourceItems.map((item) => item.owner));
  const workItems = [
    ...sourceItems,
    ...serverOnlyChanged
      .filter((path) => !itemOwners.has(path))
      .map((owner) =>
        Object.freeze({
          owner,
          reasons: Object.freeze([Object.freeze({ kind: "source-content" as const, owner })]),
        }),
      ),
  ];
  // A changed collection roster reaches every interpreted server unit's effect analysis.
  const entitiesChanged = request.affectedPaths.some(
    (path) =>
      affectedPathHasServerEntityV1(request, request.beforeFacts, path) ||
      affectedPathHasServerEntityV1(request, request.prospective, path),
  );
  const pass = interpretedPassV1(
    options,
    request.prospective,
    routeClient.serverOnly,
    { kind: "successor", beforeFacts: request.beforeFacts, workItems },
    undefined,
    request.audit !== true,
  );
  const interpreted =
    pass.session.sources.size > 0 ||
    request.before.nf !== null ||
    clientRevisionApplicationClientV1(request.before.client) !== undefined;
  const interpretedPass =
    !entitiesChanged || pass.session.sources.size === 0
      ? pass
      : Object.freeze({ ...pass, volatile: Object.freeze([...pass.session.sources.keys()]) });
  // The client projection is prepared once per session: a complete pass after it needs its own.
  let clientPrepared = false;
  const complete = (reason: CompleteOwnerReasonV1) =>
    prepareCompleteOwnersV1(
      options,
      request.prospective,
      signal,
      request.observe,
      undefined,
      undefined,
      interpretedTransition,
      {
        reason,
        pass: !clientPrepared
          ? interpretedPass
          : Object.freeze({
              ...interpretedPass,
              session: interpretedPassV1(
                options,
                request.prospective,
                routeClient.serverOnly,
                { kind: "successor", beforeFacts: request.beforeFacts, workItems },
                undefined,
                request.audit !== true,
              ).session,
            }),
      },
    );
  // Only changed modules of the affected set are selected again. Interpreted code no longer routes
  // to complete preparation: the successor pass above prepares it.
  const selections = EXECUTION_SELECTIONS.get(options)!;
  if (catalog !== undefined || request.affectedPaths.length > 0) {
    selections.successor(
      request.beforeFacts,
      selections.of(request.beforeFacts),
      request.prospective,
      request.affectedPaths,
    );
  } else {
    selections.carry(request.beforeFacts, request.prospective);
  }
  // A relink changes no source: the client owners are linked
  // again through the cold image path by the current ecosystem builder. Server analysis and
  // emission reuse every retained part whose key holds, so only the server artifact is reassembled.
  if (request.relink === true) return complete("relink");
  const uiEnabled = request.prospective.admissionConfiguration.ssr;
  const previousUi = uiEnabled
    ? UI_PLACEMENTS.get(request.before.client)?.get(request.beforeFacts)
    : undefined;
  if (uiEnabled && previousUi === undefined) {
    return complete("ui-placement-absent");
  }
  // A reconstructed predecessor keeps its durable helm-root choice; the
  // current setting decides the successor, and only a complete pass rewraps.
  const previousHelmRoot = clientRevisionHelmRootV1(request.before.client);
  if (previousHelmRoot !== undefined && previousHelmRoot !== (options.helmRoot === true)) {
    return complete("helm-root");
  }
  const previousSourceMaps = clientRevisionAuthoredSourceMapsV1(request.before.client);
  if (
    previousSourceMaps !== undefined &&
    previousSourceMaps !== (request.prospective.admissionConfiguration.authoredSourceMaps === true)
  ) {
    return complete("source-maps");
  }
  // The setting changes every DOM declaration's emitted identity.
  const previousAttachmentHooks = clientRevisionAttachmentHooksV1(request.before.client);
  if (
    previousAttachmentHooks !== undefined &&
    previousAttachmentHooks !==
      (request.prospective.admissionConfiguration.attachmentHooks === true)
  ) {
    return complete("attachment-hooks");
  }
  // `execution.runtimeTracking` adds or removes observation in every client declaration.
  const previousRuntimeTracking = clientRevisionRuntimeTrackingV1(request.before.client);
  if (
    previousRuntimeTracking !== undefined &&
    previousRuntimeTracking !==
      (request.prospective.admissionConfiguration.runtimeTracking !== false)
  ) {
    return complete("runtime-tracking");
  }
  // A changed client library roster changes the link and what reads it: the complete pass.
  // A client module importing a module that entered or left the server-only set without an edit
  // of its own projects that import anew; the addressed path does not re-derive it.
  if (
    serverOnlyChanged.some((path) =>
      retainedModuleImportersV1(request.prospective, path).some(
        (importer) => !serverOnly.has(importer) && !request.affectedPaths.includes(importer),
      ),
    )
  ) {
    workCount("gate.affected.server-only-importer");
    return complete("global-rebuild");
  }
  // A roster that loses a specifier takes the complete pass. A grown one is linked by change: the
  // predecessor's roster (cold's for its facts) with the added roots is cold's. Retained chunks
  // bind each specifier's root URL, never the link, so they stay.
  const rosterChange = installedRosterChangeV1(
    options,
    request,
    serverOnly,
    priorServerOnly,
    serverOnlyChanged,
  );
  if (rosterChange.kind !== "unchanged") workCount(`gate.affected.roster.${rosterChange.kind}`);
  if (rosterChange.kind === "changed") return complete("global-rebuild");
  let grownLink: ClientRevisionEcosystemV1 | undefined;
  if (rosterChange.kind === "grown") {
    const linkStarted = workStart();
    grownLink = await clientRevisionGrownLinkV1(
      request.before.client,
      sourceOnlyRequestedEcosystemSpecifiers([
        ...retainedRequestedEcosystemSpecifiersV1(request),
        ...rosterChange.added,
      ]),
    );
    workEnd("gate.affected.roster-link", linkStarted);
    if (grownLink === undefined) return complete("global-rebuild");
    const stoppedLink = cancelled(signal);
    if (stoppedLink !== undefined) return stoppedLink;
  }
  const requestedRoster =
    grownLink?.identity.sortedRequestedSpecifiers ??
    retainedRequestedEcosystemSpecifiersV1(request);
  const grownRoster = grownLink === undefined ? undefined : new Set(requestedRoster);
  // The server attempt runs when the edit can change the server side: the shared owner criteria
  // (A), and for interpreted code its own rule (`interpretedServerAttemptReasonsV1`). An unchanged
  // importer is first tested by its server rows; only when nothing forces the attempt are partition
  // keys built, and an importer whose key changed is then tested as an edited path.
  const unchangedImporters = unchangedImportersV1(request);
  const interpretedReasons = interpreted
    ? interpretedServerAttemptReasonsV1(
        request,
        pass.session,
        serverOnlyChanged,
        unchangedImporters,
      )
    : [];
  for (const reason of interpretedReasons) workCount(`gate.affected.server-attempt.${reason}`);
  let reusableImporters: ReadonlySet<string> = new Set();
  const ownerCriteria = globalOwnerRebuildRequiredV1(request, unchangedImporters);
  if (ownerCriteria) workCount("gate.affected.server-attempt.owner-criteria");
  const unloadedStatement = editedPathsWriteServerStateV1(request, unchangedImporters);
  if (unloadedStatement) workCount("gate.affected.server-attempt.unloaded-statement");
  let globalRebuild = ownerCriteria || unloadedStatement || interpretedReasons.length > 0;
  if (!globalRebuild && unchangedImporters.size > 0) {
    reusableImporters = reusableImportersV1(request, unchangedImporters);
    const rekeyed = [...unchangedImporters].filter((path) => !reusableImporters.has(path));
    if (rekeyed.length > 0) {
      globalRebuild = globalOwnerRebuildRequiredV1(request, new Set(), rekeyed);
      if (globalRebuild) workCount("gate.affected.server-attempt.owner-criteria");
    }
  }
  const addressedServer =
    globalRebuild &&
    allowsAddressedServerRebuildV1(request, (interpreted && globalRebuild) || unloadedStatement);
  if (globalRebuild && !addressedServer) {
    return complete("global-rebuild");
  }
  // Rendering never reaches interpreted code (the cold client plan's refusal). An entry change
  // takes the complete pass above, so the retained entry carrier is current.
  if (request.prospective.admissionConfiguration.ssr && pass.session.sources.size > 0) {
    const diagnostics = ssrInterpretedReachDiagnosticsV1(
      request.prospective,
      clientRevisionEntryCarrierV1(request.before.client),
      pass.session.sources,
    );
    if (diagnostics.length > 0) throw new ApplicationClientAdmissionError(diagnostics);
  }
  const analysisStarted = workStart();
  const frame = addressedServer
    ? serverAnalysisFrameOfV1(
        options,
        request.prospective,
        request.prospective.derived.files,
        new Set(request.affectedPaths),
      )
    : undefined;
  // An interpreted attempt analyzes the full source graph: the client transport below plans every
  // interpreted module from this attempt's census and Router tree, so they must cover the complete
  // project, not an addressed subset. A skipped attempt plans from the predecessor's instead.
  const serverAttempt = addressedServer
    ? await addressedServerAnalysisV1(
        options,
        request,
        signal,
        frame,
        pass.session.sources.size > 0,
      )
    : null;
  if (serverAttempt?.kind === "prepared") {
    frame?.finish(
      serverAttempt.project.files.map((file) => file.path),
      (path) => request.observe(Object.freeze({ kind: "producer-server-analysis", path })),
    );
  }
  if (addressedServer) workEnd("gate.affected.server-analysis", analysisStarted);
  if (serverAttempt?.kind === "cancelled") return serverAttempt;
  // The roster's Router term follows the native witness, which `installedRosterChangeV1` read from
  // the predecessor: a successor that gains one gains the term, which only the complete pass adds.
  if (
    serverAttempt?.kind === "prepared" &&
    request.before.client.nativeSolidDataProjection === undefined
  ) {
    workCount("gate.affected.roster.witness");
    return complete("global-rebuild");
  }
  const serverOwnerBuild =
    serverAttempt?.kind === "prepared"
      ? serverOwnerBuildReasonV1(request, serverAttempt, interpretedReasons, unloadedStatement)
      : "absent";
  const carriesServer = serverOwnerBuild === undefined;
  if (carriesServer) workCount("gate.affected.server-owner.carried");
  else if (serverAttempt !== null)
    workCount(`gate.affected.server-owner.built.${serverOwnerBuild}`);
  const retainedNativeWitness = request.before.client.nativeSolidDataProjection;
  const retainedNativeAuthority =
    retainedNativeWitness === undefined || serverAttempt?.kind === "prepared"
      ? undefined
      : (() => {
          const admittedServerReferences = request.before.client.admittedServerReferences;
          const nativeRouterActions = request.before.client.nativeRouterActions;
          if (admittedServerReferences === undefined || nativeRouterActions === undefined) {
            throw new TypeError(
              "retained native compiler projection lacks exact producer authority",
            );
          }
          const nativeData = nativeDataAuthorityV1(
            retainedNativeWitness,
            admittedServerReferences,
            nativeRouterActions,
            () => clientRevisionEntryCarrierV1(request.before.client),
          );
          return Object.freeze({
            nativeRouterTree: nativeData.nativeRouterTree,
            nativeSolidDataOperations: nativeData.nativeSolidDataOperations,
            nativeRouterActions,
            nativeAuthority: Object.freeze({
              pins: retainedNativeWitness.pins,
              sourceAuthorities: retainedNativeWitness.sourceAuthorities,
              serverReferences: retainedNativeWitness.serverReferences,
              serverOperations: retainedNativeWitness.serverOperations,
              queryCensus: retainedNativeWitness.census,
              actionEmission: retainedNativeWitness.actionEmission,
              routing: retainedNativeWitness.routing,
              effectsAnalysis: effectsAnalysisEnabledV1(request.prospective.admissionConfiguration),
            }),
          });
        })();
  let stopped = cancelled(signal);
  if (stopped !== undefined) return stopped;

  // Exported transport scopes also change when a caller adds or retires a
  // server reference, even if the server module's source is unchanged.
  const transportScopePaths =
    serverAttempt?.kind === "prepared"
      ? changedServerTransportScopesV1(
          request.before.client.admittedServerReferences,
          serverAttempt.executable.nativeServerReferences,
        )
      : [];
  // The revision preparer derived this roster from the same prospective fact carrier.
  let siteRoster: AuthoredSiteRoster | undefined;
  const currentSiteRoster = async (): Promise<AuthoredSiteRoster> =>
    (siteRoster ??= factAuthoredSiteRosterV1(
      request.prospective.derived,
      await successorRosterHeadV1(
        options,
        request.prospective.normalized.revision.normalizedProjectRevisionId,
      ),
    ));
  let interpretedClient: PreparedAffectedOwnersV1["interpreted"] = null;
  // The interpreted client successor, from the retained served libraries and the edit's transport:
  // the native authority's admitted rows planned per module, equal to the cold image's lane input's.
  // The authority is the server attempt's, or on a skipped attempt the predecessor's: the rule above
  // skipped only an edit that changes no input of any server unit and no module the witness read,
  // so the session carries the predecessor's server basis and the served record, artifact and
  // witness stay the predecessor's.
  if (interpreted) {
    let transport: InterpretedClientTransportV1 | undefined;
    if (serverAttempt === null || carriesServer) pass.session.carryServerBasis();
    if (pass.session.sources.size > 0) {
      const authority =
        serverAttempt?.kind === "prepared"
          ? {
              witness: serverAttempt.executable.nativeSolidDataCompileWitness,
              admittedServerReferences: serverAttempt.executable.nativeServerReferences,
              nativeRouterActions: serverAttempt.executable.nativeRouterActions,
              nativeRouterTree: serverAttempt.clientAuthority.nativeRouterTree,
              nativeSolidDataOperations: serverAttempt.clientAuthority.nativeSolidDataOperations,
            }
          : retainedNativeWitness === undefined || retainedNativeAuthority === undefined
            ? undefined
            : {
                witness: retainedNativeWitness,
                admittedServerReferences: request.before.client.admittedServerReferences!,
                nativeRouterActions: retainedNativeAuthority.nativeRouterActions,
                nativeRouterTree: retainedNativeAuthority.nativeRouterTree,
                nativeSolidDataOperations: retainedNativeAuthority.nativeSolidDataOperations,
              };
      if (authority === undefined) {
        throw new TypeError(
          "an interpreted edit's client transport requires its server attempt or a retained witness",
        );
      }
      const project: NormProject = Object.freeze({
        files: Object.freeze(
          request.prospective.derived.files.map(normalizedSourceFileForDerivedV1),
        ),
        autofixCount: 0,
        rewrites: request.prospective.derived.rewrites,
        classDegrades: Object.freeze([]),
      });
      const authoredSiteRoster = await currentSiteRoster();
      const admittedEntityNames = Object.freeze(
        request.prospective.derived.files
          .flatMap((file) =>
            moduleStatements(file.module.nf).flatMap((node) => {
              const entity = entityStatementFromNorm(node);
              return entity === null ? [] : [entity.name];
            }),
          )
          .sort(canonicalBytewiseCompare),
      );
      // Admits the witness once, against the modules it read (KST_COMPILE_WITNESS_INVALID); nothing downstream does.
      transport = await interpretedClientTransportOfAttemptV1({
        project,
        serverOnlyPaths: routeClient.serverOnly,
        routing: request.prospective.admissionConfiguration.routing,
        authoredSiteRoster,
        ...authority,
        admittedEntityNames,
        ...(options.clientEcosystemBuilder?.barrels === undefined
          ? {}
          : { barrels: options.clientEcosystemBuilder.barrels }),
        contributions: interpretedTransportContributionsV1(options),
      });
      if (options.interpretedTransportCheck ?? SERVER_ANALYSIS_CUTOFF_CHECK_DEFAULT) {
        checkInterpretedTransportV1(
          transport,
          await laneInterpretedClientTransportV1({
            project,
            serverOnlyPaths: routeClient.serverOnly,
            admissionConfiguration: request.prospective.admissionConfiguration,
            authoredSourceMaps:
              request.prospective.admissionConfiguration.authoredSourceMaps === true,
            authoredSiteRoster,
            projectId: options.projectId,
            ...(options.preferredModule === undefined
              ? {}
              : { preferredModule: options.preferredModule }),
            ...(options.authenticatedModules === undefined
              ? {}
              : { authenticatedModules: options.authenticatedModules }),
            admittedServerReferences: authority.admittedServerReferences,
            nativeSolidDataProjection: authority.witness,
            nativeRouterActions: authority.nativeRouterActions,
            admittedEntityNames,
            ...(options.helmRoot === true ? { helmRoot: true } : {}),
          }),
        );
      }
    }
    stopped = cancelled(signal);
    if (stopped !== undefined) return stopped;
    clientPrepared = true;
    let client: PreparedNfRecord | undefined;
    try {
      client = interpretedClientRecordV1(
        interpretedPass,
        interpretedClientProducerV1(
          request.prospective,
          routeClient.serverOnly,
          clientRevisionInstalledLibraryIdOfV1(request.before.client, grownLink),
          transport,
        ),
      );
    } catch (error) {
      // Admission does not depend on a passing check (types are erased). A system or indeterminate
      // row holds now; a user-fault refusal waits for emission, after the check has run.
      if (
        !(error instanceof ApplicationClientAdmissionError) ||
        adaptPreparationFailureV1(error).kind !== "refused"
      )
        throw error;
      return preparedOwnerInputsV1(
        Object.freeze({
          kind: "affected" as const,
          options,
          facts: request.prospective,
          request,
          server: serverAttempt?.kind === "prepared" ? serverAttempt : null,
          changes: Object.freeze([]),
          sourceMapUpdates: Object.freeze([]),
          interpreted: null,
          ui: null,
          deferredRefusal: error,
        }),
        requestedRoster,
      );
    }
    interpretedClient = Object.freeze({
      pass: interpretedPass,
      client,
      ...(interpretedTransition === undefined ? {} : { transition: interpretedTransition }),
    });
  }
  // An interpreted owner's partition compiles its declarations except its interpreted slots
  // (`interpretedSlotsOfV1`). A module whose slots changed is compiled again.
  const beforeRecord = clientRevisionApplicationClientV1(request.before.client);
  const slotsAfter =
    interpretedClient === null ? undefined : interpretedSlotsByPathV1(interpretedClient.client);
  const slotChangedPaths: string[] = [];
  if (interpretedClient !== null && slotsAfter !== undefined) {
    const slotsBefore = interpretedSlotsByPathV1(beforeRecord);
    for (const path of new Set([
      ...(beforeRecord?.record.units.map((row) => row.path) ?? []),
      ...(interpretedClient.client?.record.units.map((row) => row.path) ?? []),
    ])) {
      const before = slotsBefore(path);
      const after = slotsAfter(path);
      if (before.size !== after.size || [...after].some((slot) => !before.has(slot)))
        slotChangedPaths.push(path);
    }
  }
  // On a skipped attempt the native authority is the predecessor's, so an unchanged importer whose
  // partition key holds keeps its retained partition.
  const keepsPartition = (path: string): boolean =>
    serverAttempt === null && reusableImporters.has(path);
  const compilePaths = [
    ...new Set([
      ...request.affectedPaths.filter((path) => !keepsPartition(path)),
      ...serverOnlyChanged,
      ...slotChangedPaths,
      ...request.currentCompilerFacts
        .map((facts) => facts.path)
        .filter((path) => !keepsPartition(path)),
      ...transportScopePaths,
      // The Router initializer inlines the page manifest: a new page structure re-emits its module.
      ...(fileRouteStructureChangedV1(request)
        ? retainedFileRouteInventoryV1(request.prospective)!.inventory.roots
        : []),
      ...(serverAttempt?.kind === "prepared"
        ? [
            serverAttempt.carrier.path,
            ...changedQueryDeliveryOwnersV1(
              serverOperationRetainedNativeSolidDataOperationsV1(request.before.server),
              serverAttempt.clientAuthority.nativeSolidDataOperations,
            ),
            ...changedCensusSourceOwnersV1(
              request.before.client.nativeSolidDataProjection?.census,
              serverAttempt.clientAuthority.nativeAuthority.queryCensus,
            ),
          ]
        : []),
    ]),
  ].sort(canonicalBytewiseCompare);
  const suppliedCompilerFacts = new Map(request.currentCompilerFacts.map((row) => [row.path, row]));
  const missingCompilerPaths = compilePaths.filter((path) => !suppliedCompilerFacts.has(path));
  const additionalCompilerFacts =
    missingCompilerPaths.length === 0
      ? Object.freeze([])
      : currentOwnerCompilerFactsV1(
          request.prospective,
          missingCompilerPaths,
          // The authored entry, as the preparer's own compiler facts name it; never a generated root.
          clientRevisionEntryCarrierV1(request.before.client),
          (path) => request.observe(Object.freeze({ kind: "producer-index-read", path })),
        );
  const compilerFacts = new Map(
    [...request.currentCompilerFacts, ...additionalCompilerFacts].map((row) => [row.path, row]),
  );
  const changes: PreparedAffectedOwnersV1["changes"][number][] = [];
  const authoredSiteRoster =
    compilePaths.length === 0 && !uiEnabled ? undefined : await currentSiteRoster();
  let ui: PreparedAffectedOwnersV1["ui"] = null;
  if (uiEnabled) {
    const placementStarted = workStart();
    const placement = prepareUiPlacementV1(
      Object.freeze({
        files: Object.freeze(
          request.prospective.derived.files.map(normalizedSourceFileForDerivedV1),
        ),
        autofixCount: 0,
        rewrites: request.prospective.derived.rewrites,
        classDegrades: Object.freeze([]),
      }),
      {
        rows: authoredSiteRoster!.rows,
        view: nativeFactsViewOfV1(request.prospective),
        previous: previousUi!,
        ...(request.prospective.admissionConfiguration.routing?.pages !== "files"
          ? {}
          : {
              filePageModules: (
                retainedFileRouteInventoryV1(request.prospective)?.inventory.pages ?? []
              ).map((page) => page.file),
            }),
        omittedPaths: serverOnly,
        observeAnalysis: (path) =>
          request.observe(Object.freeze({ kind: "producer-ui-analysis", path })),
        observeModuleWalk: (path) =>
          request.observe(Object.freeze({ kind: "producer-ui-module-walk", path })),
      },
    );
    workEnd("gate.affected.ui-placement", placementStarted);
    const nativeData =
      serverAttempt?.kind === "prepared"
        ? serverAttempt.nativeSolidDataOperations
        : serverOperationRetainedNativeSolidDataOperationsV1(request.before.server);
    // An emitted plan relinks every retained owner's SSR output; one without
    // it, a moved entry over retained native data, or absent native data
    // authority is not reusable evidence. `allowsAddressedServerRebuildV1`
    // refuses every entry change, so `serverAttempt` is null there: every
    // UI-bearing entry change takes the complete path.
    if (
      placement.declarations.length > 0 &&
      (!clientRevisionHasUiServerUnitsV1(request.before.client) ||
        nativeData === undefined ||
        // Route facts need the Router tree's component column retained with its native data.
        nativeRouteLevelFactsV1(nativeData) === undefined ||
        (request.currentEntryChanged && serverAttempt === null))
    ) {
      return complete("ui-relink");
    }
    ui = Object.freeze({ placement, sourceRoster: authoredSiteRoster!, nativeData });
  }
  const compileUiServer = (ui?.placement.declarations.length ?? 0) > 0;
  const sourceUnchanged = (path: string): boolean => {
    const observe = (visited: string): void =>
      request.observe(Object.freeze({ kind: "producer-index-read", path: visited }));
    const before = retainedCurrentOwnerFactsV1(request.beforeFacts, path, observe);
    const after = retainedCurrentOwnerFactsV1(request.prospective, path, observe);
    return (
      before?.source != null &&
      after?.source != null &&
      before.source.source === after.source.source
    );
  };
  // A file-pages Router root declares no anchored route; its initializer still emits the tree.
  const fileRouterRoots = new Set(
    request.prospective.admissionConfiguration.routing?.pages === "files"
      ? (retainedFileRouteInventoryV1(request.prospective)?.inventory.roots ?? [])
      : [],
  );
  for (const path of compilePaths) {
    const currentRow = compilerFacts.get(path);
    const current = currentRow?.client ?? null;
    if (current === null) {
      if (
        clientRevisionSourceModuleIdV1(request.before.client, path, (operation, visited) =>
          request.observe(
            Object.freeze({
              kind: `producer-index-${operation}`,
              path: visited,
            }),
          ),
        ) !== undefined
      ) {
        changes.push(Object.freeze({ path, moduleId: null }));
      }
      continue;
    }
    const file = current.ownerProject.files[0];
    if (file === undefined || file.path !== path) {
      throw new TypeError(`current client compiler facts do not name ${path}`);
    }
    // A server-only module keeps its source identity and has no partition, as cold preparation.
    if (serverOnly.has(path)) {
      changes.push(Object.freeze({ path, moduleId: file.nf.id as `b3:${string}` }));
      continue;
    }
    const generatedOwners =
      serverAttempt?.kind === "prepared" && path === serverAttempt.carrier.path
        ? ("current" as const)
        : ("unchanged" as const);
    // The carrier keeps its partition, generated owners and entry while its key holds
    // (`clientClaimPartitionCarrierKeyV1`). CSR only, as for unchanged importers: under SSR its
    // partition also carries UI server units from project-wide placement. An entry change replaces
    // the entry. A carrier whose source changed is compiled (its NF can stay equal while its
    // printed source origins move); its emission stores the key for the next edit.
    const carrier =
      generatedOwners === "current" && !uiEnabled && !request.currentEntryChanged
        ? Object.freeze({
            nativeTargetPaths: currentRow!.nativeTargetPaths,
            sourceUnchanged: sourceUnchanged(path),
          })
        : undefined;
    const evidence = current.nativeEvidence;
    const hasCurrentActions = evidence.actions;
    const hasCurrentQueries = evidence.queries;
    const clientAuthority =
      serverAttempt?.kind === "prepared" ? serverAttempt.clientAuthority : retainedNativeAuthority;
    const routerSlot = nativeRouteAuthoredRouterSlotV1(
      clientAuthority?.nativeRouterTree.emission.owner,
    );
    const routerOwner =
      fileRouterRoots.has(path) ||
      (routerSlot !== undefined && routerSlot.slice(0, routerSlot.lastIndexOf("#")) === path);
    const currentCompilerFacts =
      clientAuthority === undefined
        ? current
        : generatedOwners === "current"
          ? carrierCompilerFactsV1(current, serverAttempt!.clientAuthority)
          : Object.freeze({
              ...current,
              nativeAuthority: clientAuthority.nativeAuthority,
              ...(!evidence.routes && !fileRouterRoots.has(path)
                ? {}
                : { nativeRouterTree: clientAuthority.nativeRouterTree }),
              // The authored Router's module (a file-pages root or a `createRouter` table) carries
              // the single-flight publication table, as cold does.
              ...(hasCurrentQueries || routerOwner
                ? { nativeSolidDataOperations: clientAuthority.nativeSolidDataOperations }
                : {}),
              ...(hasCurrentActions
                ? { nativeRouterActions: clientAuthority.nativeRouterActions }
                : {}),
            });
    const currentAdmittedServerReferences =
      generatedOwners === "current" ||
      hasCurrentActions ||
      hasCurrentQueries ||
      evidence.serverFunctions
        ? serverAttempt?.kind === "prepared"
          ? serverAttempt.executable.nativeServerReferences
          : request.before.client.admittedServerReferences
        : undefined;
    const partitionStarted = workStart();
    const partition = await prepareClientRevisionClaimPartitionV1({
      before: request.before.client,
      file,
      ...(authoredSiteRoster === undefined ? {} : { authoredSiteRoster }),
      ...(currentAdmittedServerReferences === undefined ? {} : { currentAdmittedServerReferences }),
      currentCompilerFacts,
      generatedOwners,
      retainedEcosystemIncludesSpecifier: (specifier) =>
        grownRoster === undefined
          ? clientEcosystemIncludesSpecifierV1(request.before.client, specifier)
          : grownRoster.has(specifier),
      ...(grownLink === undefined ? {} : { currentEcosystem: grownLink.module }),
      entryOwner:
        request.currentEntryChanged || path === serverAttempt?.carrier.path
          ? "current"
          : "unchanged",
      compileUiServer,
      ...(carrier === undefined ? {} : { carrier }),
      ...(slotsAfter !== undefined && pass.session.sources.has(path)
        ? { interpretedSlots: slotsAfter(path) }
        : {}),
      observe: (operation, visited) =>
        request.observe(
          Object.freeze({
            kind: operation === "read" ? "producer-index-read" : `producer-${operation}`,
            path: visited,
          }),
        ),
    });
    workEnd("gate.affected.client-prepare", partitionStarted);
    stopped = cancelled(signal);
    if (stopped !== undefined) return stopped;
    if (partition.kind === "needs-ecosystem" || partition.kind === "needs-complete") {
      // No partition or artifact has been emitted: discard these addressed
      // inputs and prepare the complete owner set (grown roster or rewrapped root).
      return complete(partition.kind);
    }
    // The retained carrier's leaf, generated owners and entry stay, as `keepsPartition`'s do.
    if (partition.kind === "retained") continue;
    changes.push(
      Object.freeze(
        partition.kind === "removed"
          ? { path, moduleId: file.nf.id as `b3:${string}` }
          : {
              path,
              moduleId: file.nf.id as `b3:${string}`,
              partition: partition.partition,
            },
      ),
    );
  }
  const compiledPaths = new Set(compilePaths);
  const sourceMapUpdates =
    request.prospective.admissionConfiguration.authoredSourceMaps !== true
      ? []
      : (request.changedPaths ?? request.prospective.impact.changedPaths).flatMap((path) => {
          if (compiledPaths.has(path)) return [];
          const current = retainedCurrentOwnerFactsV1(request.prospective, path, (visited) =>
            request.observe(Object.freeze({ kind: "producer-index-read", path: visited })),
          );
          const file = current?.normalizedFile;
          if (
            file === undefined ||
            file === null ||
            clientRevisionSourceModuleIdV1(request.before.client, path) !== file.nf.id
          )
            return [];
          return [clientRevisionSourceMapUpdateV1(request.before.client, file)];
        });
  if ((rosterChange.kind === "grown" || rosterChange.edited > 0) && reuseAssertEnabled()) {
    checkRosterPartsV1(
      options,
      request.prospective,
      serverOnly,
      requestedRoster,
      new Set(retainedRequestedEcosystemSpecifiersV1(request)),
      options.helmRoot === true,
      request.before.client.nativeSolidDataProjection !== undefined,
      "the roster by change",
    );
  }
  return preparedOwnerInputsV1(
    Object.freeze({
      kind: "affected" as const,
      options,
      facts: request.prospective,
      request,
      server: serverAttempt?.kind === "prepared" ? serverAttempt : null,
      carriesServer,
      changes: Object.freeze(changes),
      sourceMapUpdates: Object.freeze(sourceMapUpdates),
      interpreted: interpretedClient,
      ui,
      ...(grownLink === undefined ? {} : { ecosystem: grownLink }),
    }),
    requestedRoster,
  );
}

/** An addressed successor keeps its predecessor's client ecosystem roster. */
function retainedRequestedEcosystemSpecifiersV1(
  request: AffectedOwnerRequestV1,
): readonly string[] {
  const requested = clientRevisionRequestedEcosystemSpecifiersV1(request.before.client);
  if (requested === undefined) {
    throw new TypeError("addressed owner preparation lacks the retained ecosystem roster");
  }
  return requested;
}

/** Emit an addressed successor from exactly its prepared compiler inputs. */
async function emitAffectedOwnersV1(
  prepared: PreparedAffectedOwnersV1,
  signal: AbortSignal,
  observe: Observe,
): Promise<ColdPreparationOwnerAttemptV1> {
  if (prepared.deferredRefusal !== undefined) throw prepared.deferredRefusal;
  const { options, request } = prepared;
  const artifactStarted = workStart();
  const currentServer =
    prepared.server === null || prepared.carriesServer === true
      ? null
      : await addressedServerArtifactV1(
          options,
          prepared.server,
          request,
          prepared.facts,
          prepared.interpreted?.pass,
          observe,
        );
  if (currentServer !== null) workEnd("gate.affected.server-artifact", artifactStarted);
  let stopped = cancelled(signal);
  if (stopped !== undefined) return stopped;
  // Artifact emission can occupy the event loop for a full control request
  // deadline. Give pending control requests a turn before client emission.
  if (currentServer !== null) await new Promise<void>((resolve) => setImmediate(resolve));
  stopped = cancelled(signal);
  if (stopped !== undefined) return stopped;
  const emittedServer: ServerOperationClaimOwnerV1 | VersionArtifact =
    currentServer ?? request.before.server;
  const changes: Array<{
    readonly path: string;
    readonly moduleId: `b3:${string}` | null;
    readonly module?: ClientCompiledOwnerV1;
    readonly generated?: ClientGeneratedOwnersEmissionV1;
  }> = [];
  for (const change of prepared.changes) {
    if (change.partition === undefined) {
      changes.push(Object.freeze({ path: change.path, moduleId: change.moduleId }));
      continue;
    }
    const emitStarted = workStart();
    const module = await emitPreparedClientRevisionClaimPartitionV1(
      change.partition,
      (operation, visited) =>
        observe(
          Object.freeze({
            kind: operation === "read" ? "producer-index-read" : `producer-${operation}`,
            path: visited,
          }),
        ),
    );
    workEnd("gate.affected.client-emit", emitStarted);
    stopped = cancelled(signal);
    if (stopped !== undefined) return stopped;
    changes.push(
      Object.freeze(
        "kind" in module
          ? { path: change.path, moduleId: change.moduleId, generated: module }
          : { path: change.path, moduleId: change.moduleId, module },
      ),
    );
  }

  const transitionStarted = workStart();
  const interpretedClient = prepared.interpreted?.client;
  const interpretedChanged =
    prepared.interpreted !== null &&
    interpretedClient?.id !== clientRevisionApplicationClientV1(request.before.client)?.id;
  // A server attempt always transitions: it carries the current native authority, also when a
  // retained carrier leaves no partition change. A candidate basis carries its own interpreted
  // transition from the accepted revision, so a successor of it with an interpreted record
  // transitions to carry this one's.
  const client =
    changes.length === 0 &&
    (request.record === undefined || prepared.interpreted === null) &&
    prepared.sourceMapUpdates.length === 0 &&
    !interpretedChanged &&
    prepared.server === null &&
    prepared.ecosystem === undefined
      ? request.before.client
      : transitionClientRevisionClaimOwnerV1({
          before: request.before.client,
          current: Object.freeze({
            server:
              currentServer === null || prepared.server === null
                ? UNCHANGED
                : Object.freeze({
                    kind: "current" as const,
                    value: Object.freeze({
                      serverPins: serverOperationArtifactDerivationV1(currentServer)!.pins,
                      admittedServerReferences: prepared.server.executable.nativeServerReferences,
                    }),
                  }),
            native:
              prepared.server === null
                ? UNCHANGED
                : Object.freeze({
                    kind: "current" as const,
                    value: Object.freeze({
                      nativeSolidDataProjection:
                        prepared.server.executable.nativeSolidDataCompileWitness,
                      nativeRouterActions: prepared.server.executable.nativeRouterActions,
                    }),
                  }),
            ecosystem:
              prepared.ecosystem === undefined
                ? UNCHANGED
                : Object.freeze({ kind: "current" as const, value: prepared.ecosystem }),
            compiler: UNCHANGED,
            sourceMaps:
              prepared.sourceMapUpdates.length === 0
                ? UNCHANGED
                : Object.freeze({ kind: "current" as const, value: prepared.sourceMapUpdates }),
            // The successor's client NF record: it enters the linked module.
            interpreted:
              prepared.interpreted === null
                ? UNCHANGED
                : Object.freeze({
                    kind: "current" as const,
                    value: Object.freeze({
                      ...(interpretedClient === undefined ? {} : { prepared: interpretedClient }),
                      ...(prepared.interpreted.transition === undefined
                        ? {}
                        : { transition: prepared.interpreted.transition }),
                    }),
                  }),
          }),
          changes: Object.freeze(changes),
          observe: (operation, path) =>
            observe(
              Object.freeze({
                kind: `producer-index-${operation}`,
                path,
              }),
            ),
        });
  workEnd("gate.affected.client-transition", transitionStarted);
  // The UI plan is resealed from the current client owner's partitions: new
  // partitions carry both current projections, retained ones their exact
  // prior compiler output. Disabled UI delivery drops any retained carrier.
  let server: ServerOperationClaimOwnerV1;
  if (prepared.ui !== null) {
    const sealStarted = workStart();
    retainUiPlacementV1(client, prepared.facts, prepared.ui.placement);
    const uiPlan =
      prepared.ui.placement.declarations.length === 0
        ? undefined
        : await sealClientUiPlanV1({
            options,
            observe,
            client,
            placement: prepared.ui.placement,
            sourceRoster: prepared.ui.sourceRoster,
            nativeData: prepared.ui.nativeData,
          });
    workEnd("gate.affected.ui-seal", sealStarted);
    stopped = cancelled(signal);
    if (stopped !== undefined) return stopped;
    const attachStarted = workStart();
    server = serverOwnerWithUiPlanV1(options, emittedServer, uiPlan);
    workEnd("gate.affected.ui-attach", attachStarted);
  } else {
    const attachStarted = workStart();
    server = serverOwnerWithUiPlanV1(options, emittedServer, undefined);
    workEnd("gate.affected.ui-attach", attachStarted);
  }
  // The rebuilt server artifact carries the successor's NF record, effects and execution;
  // a retained server keeps its predecessor's (per-unit claims follow unit ids either way).
  const selection: LinkedOwnerSelectionV1 | undefined =
    currentServer !== null
      ? partitionedArtifactLinkedOwnerSelectionV1(currentServer)
      : request.before.nf === null
        ? { nf: null, effects: null }
        : { nf: request.before.nf, effects: request.before.effects };
  if (selection === undefined)
    throw new TypeError("addressed server publisher did not retain current owner authority");
  const owners: ProjectOwnerOutputsV1 = Object.freeze({
    client,
    server,
    ...selection,
  });
  // The owner-output check follows immediately in the preparer. Keep the emitted
  // owners private while the service answers already queued control requests.
  await new Promise<void>((resolve) => setImmediate(resolve));
  return Object.freeze({ kind: "prepared", owners });
}

/** Compose the real current execution-claim producers used by the preparer join. */
export function createProjectOwnerProviderV1(
  options: ProjectOwnerProviderOptionsV1,
): ProjectOwnerProviderV1 {
  if (options.projectId.trim() === "" || options.tenantId.trim() === "") {
    throw new TypeError("project and tenant ids must be non-empty");
  }
  if (!UI_OWNER_PIECES.has(options))
    UI_OWNER_PIECES.set(options, createUiOwnerPieceStoreV1(options.analysisCache));
  const retention = SERVER_ANALYSIS_RETENTION.get(options) ?? createServerAnalysisRetentionV1();
  SERVER_ANALYSIS_RETENTION.set(options, retention);
  const emission =
    SERVER_EMISSION_RETENTION.get(options) ??
    Object.freeze({
      modules: createServerAnalysisRetentionV1("server-emission"),
      pieces: createServerAnalysisRetentionV1("server-artifact-pieces"),
      routes: createServerAnalysisRetentionV1("server-route-metadata"),
    });
  SERVER_EMISSION_RETENTION.set(options, emission);
  if (!EXECUTION_SELECTIONS.has(options))
    EXECUTION_SELECTIONS.set(options, createExecutionSelectionStoreV1(retention));
  if (!INTERPRETED_UNITS.has(options)) INTERPRETED_UNITS.set(options, interpretedUnitStoreV1());
  const provider: ProjectOwnerProviderV1 = Object.freeze({
    prepare: (facts: ColdFactSnapshot, signal: AbortSignal, observe?: Observe) =>
      prepareCompleteOwnersV1(options, facts, signal, observe, undefined, undefined, undefined, {
        reason: "opening",
      }),
    prepareAccepted: async (
      facts: ColdFactSnapshot,
      acceptedHead: FinalProjectHeadRefV2,
      signal: AbortSignal,
      observe?: Observe,
      accepted?: AcceptedProjectRevisionV3,
      restoreGuard?: ClientRestoreGuardV1,
      restoredFrame?: RestoredServerAnalysisFrameInputV1,
    ) => {
      if (acceptedHead.projectId !== facts.normalized.revision.normalizedProjectRevisionId) {
        throw new TypeError("accepted roster head differs from the normalized project revision");
      }
      if (
        accepted !== undefined &&
        (accepted.head.sessionId !== acceptedHead.sessionId ||
          accepted.head.walEpoch !== acceptedHead.walEpoch ||
          accepted.head.seq !== acceptedHead.seq ||
          accepted.head.projectId !== acceptedHead.projectId)
      ) {
        throw new TypeError("accepted record differs from its roster head");
      }
      const durable =
        accepted === undefined || options.acceptedDelivery === undefined
          ? undefined
          : await options.acceptedDelivery(accepted);
      return prepareCompleteOwnersV1(
        options,
        facts,
        signal,
        observe,
        acceptedHead,
        durable === undefined
          ? undefined
          : Object.freeze({
              uiArtifact: durable.uiArtifact,
              authoredSourceMaps: durable.authoredSourceMaps === true,
              helmRoot: durable.helmRoot,
              ...(durable.clientHash === undefined ? {} : { clientHash: durable.clientHash }),
              ...(durable.clientModuleHash === undefined
                ? {}
                : { clientModuleHash: durable.clientModuleHash }),
            }),
        undefined,
        {
          reason: "recovery",
          ...(restoreGuard === undefined ? {} : { restoreGuard }),
          ...(restoredFrame === undefined ? {} : { restoredFrame }),
        },
      );
    },
    lazyServerAnalysisModules: () => retention.lazyModules(),
    materializeServerAnalysisModule: (path: string) => retention.materializeLazyParts(path),
    async serverAnalysisFrameSnapshot(
      facts: ColdFactSnapshot,
      acceptedHead: FinalProjectHeadRefV2,
      client: ClientRevisionClaimOwnerV1,
    ): Promise<Uint8Array> {
      const current = await retainedCurrentProjectV1(facts);
      const routes = snapshotRoutesV1(options, facts);
      const pins = Object.freeze({
        programId: serverOperationProgramIdV1(current.project),
        activationId: options.activationId,
      });
      // A warm edit's projection covers only its addressed owners. The frame is the complete one,
      // over the retained contributions: only a contribution no edit has read is derived here.
      const frame = serverAnalysisFrameOfV1(
        options,
        facts,
        current.project.files,
        NO_AFFECTED_PATHS,
      );
      const projection = await completeExecutableProjectionV1(options, facts, {
        current,
        routes,
        routeClient: fileRouteClientProjectionOfV1(options, facts),
        uiSiteRows: deriveAuthenticatedAuthoredSiteRoster(current.project, acceptedHead).rows,
        enableUiPlacement: currentDeliveryShapeV1(options, facts).uiArtifact,
        previousUi: UI_PLACEMENTS.get(client)?.get(facts),
        pins,
        frame,
      });
      return encodeServerAnalysisFrameV1({
        projection,
        normalizedProject: current.normalized,
        normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
        derivedProject: current.project,
        pins,
        routing: routes.routing,
        routes: routes.routes,
        renderEdges: nativeRouterRenderEdgePartsOfWitnessV1(
          projection.nativeSolidDataCompileWitness,
          frame,
        ),
      });
    },
    prepareAffected: (request: AffectedOwnerRequestV1, signal: AbortSignal) =>
      prepareAffectedOwnersV1(options, request, signal),
    async emit(
      facts: ColdFactSnapshot,
      prepared: PreparedOwnerCompilerInputsV1,
      signal: AbortSignal,
      observe?: Observe,
      restored?: OwnerEmissionRestoreV1,
    ): Promise<ColdPreparationOwnerAttemptV1> {
      const internals = PREPARED_OWNER_INPUTS.get(prepared);
      if (
        internals === undefined ||
        internals.options !== options ||
        prepared.facts !== facts ||
        internals.facts !== facts
      ) {
        throw new TypeError(
          "owner emission requires compiler inputs prepared from the exact fact snapshot",
        );
      }
      const stopped = cancelled(signal);
      if (stopped !== undefined) return stopped;
      return internals.kind === "complete"
        ? emitCompleteOwnersV1(internals, signal, observe, restored)
        : emitAffectedOwnersV1(internals, signal, observe ?? (() => {}));
    },
  });
  registerServerAnalysisRetentionV1(
    provider,
    retention,
    emission.modules,
    emission.pieces,
    emission.routes,
  );
  return provider;
}
