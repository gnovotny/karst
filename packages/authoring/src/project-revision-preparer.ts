/**
 * Cold preparation core.
 *
 * This module is intentionally package-private. The preparer join owns the public
 * preparer; the owner and style providers complete the immutable facts produced here.
 */
import { bindCatalogSourceEvidenceV1 } from "./catalog-source-evidence.js";
import {
  catalogRecordResolverOfHistoryV1,
  type CatalogRecordReadsV1,
} from "./catalog-record-resolver.js";
import type { CatalogSourceRelationV1 } from "@karst/atlas";
import {
  projectTemplateFillNormalFormV1,
  type ProjectKeptNodesV1,
  type ProjectOperationsDerivationV1,
} from "./project-template-fill.js";
import {
  emptyCatalogInstanceMarkerInventoryV1,
  updateCatalogInstanceMarkerInventoryV1,
  type CatalogInstanceMarkerInventoryV1,
} from "./catalog-instance-marker-inventory.js";
import {
  updateFileRouteInventoryV1,
  type RetainedFileRouteInventoryV1,
} from "./file-route-inventory.js";
import { declaredRoutePathsV1 } from "./browser-host-path-admission.js";
import type { FileRouteHttpTableStructureV1 } from "@karst/nf-transform";
import { httpExecutorOfV1 } from "./application-interpreted-module.js";

import { hashCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";
import {
  reuseAssertEnabled,
  workAudit,
  workCount,
  workEnd,
  workStart,
  workTimed,
} from "@karst/crypto/work";
import { isDeepStrictEqual } from "node:util";
import { recordEffectsClaimOwnerV1, type LinkedDefinitionEffects } from "@karst/nf-effects";
import {
  projectAnalysisPartsV1,
  restoredProjectAnalysisPartsV1,
  type ProjectAnalysisPartV1,
} from "./project-analysis-parts.js";
import {
  nativeFactsViewV1,
  nativeNearestSpanOfV1,
  nativeTargetKeyV1,
  catalogAssemblyRecordRowsV1,
  catalogInstanceMarkerRowsV1,
  type CatalogInstanceMarkerDiagnosticV1,
  type NativeFactsViewV1,
  type NativeQueryKeyV1,
  type NativeTargetV1,
  fileRouteGeneratedModuleTargetIdV1,
  isFileRouteGeneratedModuleSpecifierV1,
} from "@karst/nf-transform";
import {
  buildNormalizedProjectTreeV2,
  dataClassificationSurfaceDeltaV1,
  dataClassificationSurfaceV1,
  derivedProjectManifestV2,
  normalizedProjectRevisionV2,
  normalizedProjectRootIdV2,
  normalizedProjectTreeLeafV2,
  sourceContentHash,
  updateNormalizedProjectTreeV2,
  applyProjectRewriteSourceEdits,
  printProject,
  projectRewriteSourceEdits,
  seedUnitEnvironmentReadNamesV1,
  type UnitEnvironmentReadNamesRowV1,
  type DerivedImportBindingV1,
  type DeferredProjectImportResolutionV1,
  type NormalizeProjectOptions,
  type NormalizedProjectLeafV2,
  type NormFile,
  type NormProject,
  type ProjectRewrite,
  type ProjectRewriteSourceEdit,
  type NormalizedProjectTreeBranchV2,
  type NormalizedProjectTreeLeafV2,
  type FileRouteDiagnosticV1,
  type NativeRouteProjectionV1,
  type NativeRouteRoutingInputV1,
  nativeRouteProjectionV1,
} from "@karst/nf-transform";
import { compareDerivedImportBindingsV1 } from "@karst/nf-transform/final-normalized-project-codecs";
import { encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import {
  classifyProjectSpecifier,
  closureAnalysisPartV1,
  seedClosureAnalysisPartsV1,
  type ClosureAnalysisPartV1,
  resolveSpecifier,
  routeImportBindingV1,
  importTargetOf,
  moduleStatements,
  exactImportSpecifier,
  isImportStatement,
  moduleIsServerOnlyV1,
  type ImportTargetV1,
  type ProjectPathLookup,
} from "@karst/nf-core";
import {
  admitCanonicalProjectSourceDelta,
  applyCanonicalProjectSourceDelta,
  buildCanonicalProjectSource,
  deriveDirectProjectCorrespondenceV3,
  isProjectDependencyPath,
  type AuthoredProjectSourceKind,
  authoredSiteLineageWitness,
  authoredSiteSpanFingerprint,
  observeProjectSourceViewV1,
  encodeCandidateKey,
  type AuthoredDeclarationCandidateEdge,
  type AuthoredSiteAmbiguityReport,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
  type AuthoredSourceOriginSegmentV1,
  type RetainedAuthoredSiteEvidenceVerification,
  type VerifiedAuthoredSiteEvidenceEdge,
  type AuthoredSiteLineageWitnessId,
  type DirectProjectCorrespondenceV3,
  compareAuthoredDeclarationRefs,
  encodeAuthoredDeclarationRef,
  siteContinuousDeclarationCorrespondence,
  type AcceptedProjectTransitionEndpointV2,
  type CanonicalProjectSourceDeltaV1,
  type CanonicalProjectSourceMutationV1,
  type ProjectSourceFileRefV1,
  type CompleteCanonicalProjectSourceV1,
  type DeclarationCorrespondence,
  type ProjectCorrespondenceIndexV1,
  type SourceCompleteAcceptedTransitionV3,
  type ProjectSourceTreeV1,
  type ProjectSourceOperationV1,
  type ProjectSourceViewOperationV1,
} from "@karst/atlas";
import {
  authoredSiteRefKey,
  authoredSiteRosterModuleRowsV1,
  carriedProjectSourcePathsV1,
  compareAuthoredSiteRefs,
  deriveAuthoredSiteCorrespondence,
  validateAcceptedProjectCorrespondence,
  type AuthoredSiteCorrespondenceResult,
} from "@karst/atlas";
import { encodeRetainedStylesheet } from "@karst/style-engine/stylesheet-identity";
import { normalizeStylesheetSyntax, printStylesheetNF } from "@karst/style-engine/stylesheet-nf";

import type {
  NormalizedProjectMaterialV2,
  NormalizedProjectPublicationV2,
} from "./accepted-project-history/history.js";
import {
  findSortedNormalizedMaterialV1 as findSortedMaterial,
  indexedNormalizedTreeResolverV1 as indexedNormalizedTreeResolver,
  registeredNormalizedPublicationTreeV1,
  registerNormalizedPublicationTreeV1,
  type NormalizedTreeNodeV2,
  type NormalizedTreeResolverV1 as NormalizedTreeResolver,
} from "./normalized-project-tree.js";
import {
  authoringSystemFaultDiagnostic,
  type PreparationRequest,
  type RecoveryBasis,
} from "./project-authoring-input.js";
import {
  nativeSolidResolutionOf,
  nativeSolidAuthoredBindingsInModule,
  type NativeSolidResolution,
} from "./native-solid-ownership.js";
import {
  AuthoringRepairsRequiredV1,
  bindNormalizedSourceFileForDerivedV1,
  type AuthoringReprintedFileV1,
  deriveColdSemanticProject,
  normalizedSourceFileForDerivedV1,
  retainedCallableClosuresForDerivedProjectV1,
  transferNormalizedSourceFileForDerivedV1,
  unresolvedImportLocalsV1,
  type DerivedProject,
} from "./project-derive.js";
import { retainsUnresolvedProjectImportV1 } from "./project-executable-projection.js";
import {
  restoredNormProjectV1,
  type ProjectNormalizationSnapshotV1,
} from "./project-normalization-restore.js";
import { COLD_SOLID_CATALOG, COLD_SOLID_CATALOG_MEMBERS } from "./accepted-source-membership.js";
import {
  derivedModuleSnapshotV1,
  restoreDerivedModuleV1,
  type DerivedModuleSnapshotV1,
} from "./derived-module-restore.js";
import {} from "./server-operation-derive.js";
import {
  deriveNativeRouterActionCensus,
  nativeRouterActionCensusSnapshotV1,
  restoreNativeRouterActionCensusV1,
  type NativeRouterActionCensus,
} from "./native-router-action-census.js";
import {
  canonicalProjectChange,
  type CorrespondenceHintV1,
} from "./project-authoring-contracts.js";
import {
  canonicalDeclKey,
  changedDeclarationMayGainRetainedRow,
  declarationLocalNames,
  isIssuedContentAddressedNode,
  moduleDeclRecords,
  nodeAtPath,
  resolutionCacheV1,
  type AuthoredDeclarationKind,
  type NormNode,
} from "@karst/nf-core";
import {
  Call,
  ChainCall,
  ImportDecl,
  InterfaceDecl,
  Module,
  NamespaceImportDecl,
  OptionalChain,
  TypeAliasDecl,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";

import {
  canonicalCompleteProjectAssetsV1,
  canonicalProjectContentAcknowledgement,
  canonicalSavedWorkspaceRevisionV2,
  isVerifiedSavedSourceV2,
  observeProjectAssetHashing,
  projectAssetContentIdV1,
  retainedSavedWorkspaceContentIndexesV2,
  savedProjectAssetV1,
  type CompleteCanonicalProjectAssetsV1,
  type SavedWorkspaceRevisionOperationV2,
  type SavedProjectAssetV1,
  type WorkspaceRevisionRefV2,
} from "./project-preparation-foundation.js";
import {
  immutableByteRecordSharing,
  observeByteCopies,
  ownedBytes,
} from "./project-preparation-codec-internal.js";
import {
  buildProjectAssetTreeV1,
  canonicalProjectAssetDeltaV1,
  sameAdmissionConfigurationV1,
  decodeProjectOpeningRequestV1,
  encodeProjectOpeningRequestV1,
  projectAssetManifestV1,
  projectAssetRootIdV1,
  prospectiveAcceptedOccurrenceRequestV2,
  updateProjectAssetTreeV1,
} from "./project-revision-codecs.js";
import {
  contentBytesReader,
  emptyContentIndexWork,
  lookupContentIndex,
  updateContentIndex,
  visitContentIndexChanges,
  type ContentIndex,
  type ContentIndexEntry,
  type ContentIndexObserver,
  type ContentIndexWork,
} from "./project-content-index.js";
import {
  authoredComponentScopedDeclarationsV1,
  factAuthoredSiteRosterSuccessorV1,
  factAuthoredSiteRosterV1,
  retainedFactAuthoredSiteRosterV1,
  rosterImportBindingKeysV1,
  rosterModuleDeclarationKeysV1,
} from "./authored-site-occurrences.js";
import {
  buildSemanticInventoryV1,
  emptySemanticInventoryWork,
  lookupSemanticInventoryOwnerV1,
  updateSemanticInventoryOwnerV1,
  semanticInventorySnapshotV1,
  restoreSemanticInventoryV1,
  type SemanticInventorySnapshotV1,
  type PersistentSemanticInventoryV1,
  type SemanticInventoryObserver,
  type SemanticInventoryWork,
} from "./project-semantic-inventory.js";
import {
  bindResolutionIndexV1,
  resolutionIndexSnapshotV1,
  restoreResolutionIndexV1,
  type ResolutionIndexSnapshotV1,
  edgesForResolutionQuery,
  emptyResolutionWork,
  incomingResolutionEdges,
  outgoingResolutionEdges,
  queriesForCandidate,
  queriesForSource,
  resolutionIndexMatchesAuthority,
  resolutionQueryKey,
  resolutionTargetIdentityV1,
  sameResolutionQuery,
  sumResolutionWork,
  type ResolutionIndexStateV1,
  type ResolutionQueryV1,
  type ResolutionEdgeV1,
  type ResolutionWork,
  type ResolutionWorkObserver,
} from "./project-resolution-index.js";
import {
  projectAdmissionImpactGapFactsV1,
  type ProjectAdmissionImpactGapObservationV1,
  type PreparedProjectAdmissionImpactGapFactV1,
} from "./project-admission-impact-gaps.js";
import { DERIVATION_PHASES } from "./project-revision-values.js";
import { PROJECT_ASSET_LIMITS_V2 } from "@karst/nf-transform/project-asset-roster";
import {
  findSortedPath as findEagerSortedPath,
  LAZY_GROUPED_PATH_ROWS,
  lazyGroupedPathRowsV1,
  lazyRowsAtPathV1,
  persistentArray,
  persistentMap,
  persistentSortedArray,
  persistentSplice,
  resolutionRowsAtPathV1,
} from "./project-sorted-path-internal.js";
import {
  completeResolutionInputOperation,
  exportedNames,
  exportNamesFor,
  moduleExportsValueV1,
  redriveSemanticSuccessorV1,
  resolutionOwnerInputsV1,
  resolutions,
  resolutionTargetIdentities,
  reverseDependencies,
  scheduleInvalidationV1,
  scheduleSemanticInvalidationV1,
  semanticDeclarationFactsV1,
  semanticFactDigestV1,
  semanticCallTargetsAtPath,
  semanticReferenceTargetsAtPath,
  sortedUniqueNames,
  typeDeclarationName,
  type InvalidationWorkItemV1,
  type SemanticDeclarationFactV1,
  type SemanticRedriveBatchV1,
} from "./semantic-invalidation-basis.js";
export {
  observeResolutionInputOperationsV1,
  resolutionOwnerInputsV1,
  scheduleInvalidationV1,
  type InvalidationReasonV1,
  type InvalidationWorkItemV1,
  type ResolutionInputOperationV1,
  type ResolutionOwnerInputV1,
  type SemanticDeclarationFactV1,
} from "./semantic-invalidation-basis.js";
import type {
  AcceptedProjectRevisionV3,
  CanonicalProjectAssetDeltaV1,
  ColdReason,
  DerivationPhase,
  ProjectAssetManifestV1,
  ProjectAssetTreeBranchV1,
  ProjectAssetTreeLeafV1,
  ProjectSnapshotV3,
  ProspectiveAcceptedOccurrenceRequestV2,
  ResolvedDerivationContextV1,
} from "./project-revision-values.js";
import { checkOwnerOutputsV1, type ProjectOwnerOutputsV1 } from "./project-owner-outputs.js";
import {
  createProjectAnalysisCacheOwnerV1,
  type ProjectAnalysisCacheOwnerV1,
} from "./project-analysis-cache.js";

const UTF8 = new TextEncoder();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function findSortedPath<T extends { readonly path: string }>(
  rows: readonly T[],
  path: string,
): T | undefined {
  return findEagerSortedPath(rows, path);
}

export interface ColdFactDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly node?: string;
  readonly file?: string;
  readonly line?: number;
  readonly col?: number;
  /** Absent for a code whose registry row names no repair (`repairId: null`). */
  readonly repair?: Readonly<{
    readonly id: string;
    readonly params: Readonly<Record<string, unknown>>;
  }>;
}

/** A cold diagnostic that names its repair: a checker row or a preparation fault. */
export type RepairedColdFactDiagnostic = ColdFactDiagnostic & {
  readonly repair: NonNullable<ColdFactDiagnostic["repair"]>;
};

function namesRepair(row: ColdFactDiagnostic): row is RepairedColdFactDiagnostic {
  return row.repair !== undefined;
}

type ColdResolutionFact = ResolutionQueryV1;
export type ColdDependencyEdge = ResolutionEdgeV1;

interface ColdImpactReport {
  readonly changedPaths: readonly string[];
  readonly affectedPaths: readonly string[];
  readonly unchangedPaths: readonly string[];
  /** Exact open resolution frontiers addressed by this candidate closure. */
  readonly relevantGaps: readonly PreparedProjectAdmissionImpactGapFactV1[];
}

/** Every semantic input that makes one retained unit fact reusable. */
interface SemanticUnitReuseKeyV1 {
  readonly revision: 1;
  readonly path: string;
  readonly unitKind: "module" | "stylesheet" | "asset";
  readonly contentId: string;
  readonly parserCompiler: string;
  readonly catalogContracts: string;
  readonly importResolution: string;
  readonly correspondenceImpact: string;
  readonly claimExtraction: string;
  readonly authorityInputDerivation: string;
  readonly preparationAlgorithm: string;
  readonly resolvedDependencies: readonly string[];
  readonly normalizedSchema: "normalized-project-persistent/3";
}

/**
 * Immutable per-unit semantic material retained independently of occurrence,
 * observation generation, gate outcome, and confirmation identity.
 */
export type SemanticProjectUnitFactsV1 = Readonly<{
  revision: 1;
  path: string;
  unitKind: "module" | "stylesheet" | "asset";
  contentId: string;
  byteLength: number;
  /** A defensive copy of the accepted unit bytes. */
  bytes: Uint8Array;
  reuseKey: SemanticUnitReuseKeyV1;
  normalizedLeaf: NormalizedProjectLeafV2;
  declarations: readonly SemanticDeclarationFactV1[];
  resolutionFactIds: readonly `b3:${string}`[];
  diagnosticFactIds: readonly `b3:${string}`[];
}>;

const RETAINED_DEPENDENCIES = new WeakMap<
  ColdFactSnapshot,
  {
    readonly incoming: ReadonlyMap<string, readonly ColdDependencyEdge[]>;
    readonly outgoing: ReadonlyMap<string, readonly ColdDependencyEdge[]>;
  }
>();
const RETAINED_RESOLUTION_INDEX = new WeakMap<ColdFactSnapshot, ResolutionIndexStateV1>();
const RETAINED_RESOLUTION_SUMMARY = new WeakMap<
  ColdFactSnapshot,
  Readonly<{
    resolvedStylesheetCount: number;
  }>
>();
const RETAINED_INVALIDATION_SCHEDULE = new WeakMap<
  ColdFactSnapshot,
  readonly InvalidationWorkItemV1[]
>();
const RETAINED_CURRENT_OWNER_FACTS = new WeakMap<
  ColdFactSnapshot,
  ReadonlyMap<string, CurrentOwnerIndexedFactsV1>
>();
const RETAINED_CATALOG_INSTANCE_MARKERS = new WeakMap<
  ColdFactSnapshot,
  CatalogInstanceMarkerInventoryV1
>();

/** Structural ownership diagnostics from this exact candidate's normalized modules. */
export function retainedCatalogInstanceMarkerDiagnosticsV1(
  facts: ColdFactSnapshot,
): readonly CatalogInstanceMarkerDiagnosticV1[] {
  const retained = RETAINED_CATALOG_INSTANCE_MARKERS.get(facts);
  if (retained === undefined)
    throw new TypeError("retained catalog instance marker inventory is unavailable");
  return retained.diagnostics;
}

/** `null`: the snapshot's admission configuration configures no route directory. */
const RETAINED_FILE_ROUTE_INVENTORY = new WeakMap<
  ColdFactSnapshot,
  RetainedFileRouteInventoryV1 | null
>();

/** The file-route inventory of this exact candidate; null without routing. */
export function retainedFileRouteInventoryV1(
  facts: ColdFactSnapshot,
): RetainedFileRouteInventoryV1 | null {
  const retained = RETAINED_FILE_ROUTE_INVENTORY.get(facts);
  if (retained === undefined) throw new TypeError("retained file-route inventory is unavailable");
  return retained;
}

/**
 * The routing and file-route inventory the shared route projection reads,
 * with the producer's project scope of file-route ids. Only file pages read the inventory; a
 * project without them reads no retained route state.
 */
export function retainedRouteRoutingV1(
  facts: ColdFactSnapshot,
  projectScope: string,
): NativeRouteRoutingInputV1 {
  const routing = facts.admissionConfiguration.routing;
  return Object.freeze({
    routing,
    inventory:
      routing?.pages === "files" ? retainedFileRouteInventoryV1(facts)?.inventory : undefined,
    projectScope,
  });
}

const DECLARED_ROUTE_PROJECTIONS = new WeakMap<ColdFactSnapshot, NativeRouteProjectionV1>();

/**
 * The snapshot's route projection over every module (`nativeRouteProjectionV1`) when it has no
 * file pages, built once per snapshot and shared by its readers; undefined under file pages,
 * whose projection reads the retained inventory under the producer's scope.
 */
export function retainedDeclaredRouteProjectionV1(
  facts: ColdFactSnapshot,
): NativeRouteProjectionV1 | undefined {
  const routing = facts.admissionConfiguration.routing;
  if (routing?.pages === "files") return undefined;
  let projection = DECLARED_ROUTE_PROJECTIONS.get(facts);
  if (projection === undefined) {
    projection = nativeRouteProjectionV1({
      view: nativeFactsViewOfV1(facts),
      paths: facts.derived.files.map((file) => file.path),
      routing,
      inventory: undefined,
    });
    DECLARED_ROUTE_PROJECTIONS.set(facts, projection);
  }
  return projection;
}

/** Route discovery refusals of this exact candidate; empty without routing. */
export function retainedFileRouteDiagnosticsV1(
  facts: ColdFactSnapshot,
): readonly FileRouteDiagnosticV1[] {
  return retainedFileRouteInventoryV1(facts)?.diagnostics ?? Object.freeze([]);
}

/**
 * The HTTP route files of this exact candidate and their handler functions:
 * the functions are server entry roots of its callable analysis, and the files are compiled
 * into its server code. Empty without routing.
 */
export function retainedFileRouteHttpRootsV1(facts: ColdFactSnapshot): {
  readonly files: readonly string[];
  readonly roots: readonly { readonly modulePath: string; readonly localName: string }[];
} {
  const entries = retainedFileRouteInventoryV1(facts)?.inventory.http.entries ?? [];
  return Object.freeze({
    files: Object.freeze([...new Set(entries.map((entry) => entry.file))]),
    roots: Object.freeze(entries.map((entry) => entry.declaration)),
  });
}

/**
 * The HTTP method-table structure of this exact candidate, built with its
 * inventory; undefined without routing.
 */
export function retainedFileRouteHttpTableV1(
  facts: ColdFactSnapshot,
): FileRouteHttpTableStructureV1 | undefined {
  return retainedFileRouteInventoryV1(facts)?.inventory.http;
}

/** The modules of each candidate marked `import "server-only"`, sorted. */
const RETAINED_SERVER_ONLY_MODULES = new WeakMap<ColdFactSnapshot, readonly string[]>();

/** The modules of this exact candidate marked `import "server-only"`, sorted. */
export function retainedServerOnlyModulesV1(facts: ColdFactSnapshot): readonly string[] {
  const retained = RETAINED_SERVER_ONLY_MODULES.get(facts);
  if (retained === undefined) throw new TypeError("retained server-only modules are unavailable");
  return retained;
}

/**
 * Retain `facts`' marked modules. A cold caller reads every module's marker, once per module
 * NF (`moduleIsServerOnlyV1`); a warm caller passes the predecessor and the changed module paths,
 * and only those are read again.
 */
function retainServerOnlyModulesV1(
  facts: ColdFactSnapshot,
  before?: ColdFactSnapshot,
  changedPaths?: readonly string[],
): void {
  const files = facts.derived.files;
  const prior = before === undefined ? undefined : RETAINED_SERVER_ONLY_MODULES.get(before);
  if (before !== undefined && prior === undefined)
    throw new TypeError("predecessor server-only modules are unavailable");
  if (prior === undefined || changedPaths === undefined) {
    RETAINED_SERVER_ONLY_MODULES.set(
      facts,
      Object.freeze(
        files.filter((file) => moduleIsServerOnlyV1(file.module.nf)).map((file) => file.path),
      ),
    );
    return;
  }
  const marked = new Set(prior);
  let changed = false;
  for (const path of changedPaths) {
    const file = findSortedPath(files, path);
    const now = file !== undefined && moduleIsServerOnlyV1(file.module.nf);
    if (now === marked.has(path)) continue;
    changed = true;
    if (now) marked.add(path);
    else marked.delete(path);
  }
  RETAINED_SERVER_ONLY_MODULES.set(
    facts,
    changed ? Object.freeze([...marked].sort(canonicalBytewiseCompare)) : prior,
  );
}

/**
 * Retain `facts`' file-route inventory. A project without routing does no route work. Warm
 * callers pass the predecessor and the changed and affected module paths.
 */
function retainFileRouteInventoryV1(
  facts: ColdFactSnapshot,
  before?: ColdFactSnapshot,
  changedPaths?: readonly string[],
): void {
  const routing = facts.admissionConfiguration.routing;
  if (routing === undefined) {
    RETAINED_FILE_ROUTE_INVENTORY.set(facts, null);
    return;
  }
  const prior = before === undefined ? undefined : RETAINED_FILE_ROUTE_INVENTORY.get(before);
  if (before !== undefined && prior === undefined)
    throw new TypeError("predecessor file-route inventory is unavailable");
  const files = facts.derived.files;
  RETAINED_FILE_ROUTE_INVENTORY.set(
    facts,
    updateFileRouteInventoryV1({
      routing,
      before: prior ?? undefined,
      changedPaths,
      allPaths: () => files.map((file) => file.path),
      moduleAt: (path) => {
        const file = findSortedPath(files, path);
        return file === undefined ? undefined : normalizedSourceFileForDerivedV1(file).nf;
      },
      // The shared route projection's declared rows of this module: their paths join within one
      // route call, so a warm edit re-projects only the modules it changed.
      declaredPagesAt: (path) =>
        declaredRoutePathsV1(
          nativeRouteProjectionV1({
            view: nativeFactsViewV1(facts.derived),
            paths: [path],
            routing,
            inventory: undefined,
          }),
        ).flatMap(({ row, paths }) => (row.childRoutes.length === 0 ? paths : [])),
      httpExecutorAt: (path) => {
        const file = findSortedPath(files, path);
        return file === undefined
          ? undefined
          : httpExecutorOfV1(file.module.nf, path, facts.admissionConfiguration);
      },
      assetPaths: () => facts.assets.saved.map((asset) => asset.path),
    }),
  );
}

function retainCatalogInstanceMarkersV1(
  facts: ColdFactSnapshot,
  before?: ColdFactSnapshot,
  changedPaths?: readonly string[],
  observe?: SemanticInventoryObserver,
): void {
  const prior =
    before === undefined
      ? emptyCatalogInstanceMarkerInventoryV1()
      : RETAINED_CATALOG_INSTANCE_MARKERS.get(before);
  if (prior === undefined)
    throw new TypeError("predecessor catalog instance marker inventory is unavailable");
  const rowsOf = (path: string, file: (typeof facts.derived.files)[number] | undefined) => {
    if (file === undefined) return { path, rows: [] };
    const normalized = [normalizedSourceFileForDerivedV1(file)];
    return {
      path,
      rows: catalogInstanceMarkerRowsV1(normalized),
      records: catalogAssemblyRecordRowsV1(normalized),
    };
  };
  const changes =
    changedPaths === undefined
      ? facts.derived.files.map((file) => rowsOf(file.path, file))
      : changedPaths.map((path) => rowsOf(path, findSortedPath(facts.derived.files, path)));
  RETAINED_CATALOG_INSTANCE_MARKERS.set(
    facts,
    updateCatalogInstanceMarkerInventoryV1(prior, changes, observe),
  );
}

/**
 * The NF native-fact view of a snapshot's current modules: consumers read facts from it
 * by module path.
 * `nativeFactsViewV1` memoizes per `derived.files` array, so every caller of one snapshot shares one
 * view and its resolutions.
 */
export function nativeFactsViewOfV1(facts: ColdFactSnapshot): NativeFactsViewV1 {
  return nativeFactsViewOfDerivedV1(facts.derived);
}

/** The view over a semantic project not yet published in a snapshot (`nativeFactsViewOfV1`). */
function nativeFactsViewOfDerivedV1(
  derived: Pick<FinalSemanticProjectV1, "files">,
): NativeFactsViewV1 {
  return nativeFactsViewV1(derived);
}

function importResolutionAuthorityOf(
  facts: ColdFactSnapshot,
  retained = RETAINED_RESOLUTION_INDEX.get(facts),
): string | undefined {
  return facts.semanticUnits[0]?.reuseKey.importResolution ?? retained?.bound.importResolution;
}

export function retainedInvalidationScheduleV1(
  facts: ColdFactSnapshot,
): readonly InvalidationWorkItemV1[] | undefined {
  return RETAINED_INVALIDATION_SCHEDULE.get(facts);
}

/**
 * The modules of `facts` with a resolved module import edge to `path` (the retained reverse
 * resolution edges; the interpreted successor rechecks interpreted importers through them). Sorted, unique.
 */
export function retainedModuleImportersV1(
  facts: ColdFactSnapshot,
  path: string,
): readonly string[] {
  const edges = retainedDependencies(facts).incoming.get(path) ?? [];
  return Object.freeze(
    [...new Set(edges.flatMap((edge) => (edge.kind === "module" ? [edge.from] : [])))].sort(
      canonicalBytewiseCompare,
    ),
  );
}

/**
 * The modules `path` imports (`"imports"`) or that import it (`"importers"`) in `facts`, from the
 * retained dependency index; undefined when the snapshot retains none.
 */
export function retainedModuleDependencyPathsV1(
  facts: ColdFactSnapshot,
  path: string,
  direction: "imports" | "importers",
): readonly string[] | undefined {
  const retained = RETAINED_DEPENDENCIES.get(facts);
  if (retained === undefined) return undefined;
  const edges = (direction === "imports" ? retained.outgoing : retained.incoming).get(path) ?? [];
  return edges.flatMap((edge) =>
    edge.kind !== "module" ? [] : [direction === "imports" ? edge.to : edge.from],
  );
}

function retainedDependencies(facts: ColdFactSnapshot) {
  const result = RETAINED_DEPENDENCIES.get(facts);
  if (result === undefined) throw new TypeError("retained dependency index is unavailable");
  return result;
}

function successorDependencyIndex(
  before: {
    readonly incoming: ReadonlyMap<string, readonly ColdDependencyEdge[]>;
    readonly outgoing: ReadonlyMap<string, readonly ColdDependencyEdge[]>;
  },
  index: ResolutionIndexStateV1,
  paths: Iterable<string>,
  observe: ResolutionWorkObserver,
): {
  readonly incoming: ReadonlyMap<string, readonly ColdDependencyEdge[]>;
  readonly outgoing: ReadonlyMap<string, readonly ColdDependencyEdge[]>;
} {
  const incomingMutations = new Map<string, readonly ColdDependencyEdge[] | null>();
  const outgoingMutations = new Map<string, readonly ColdDependencyEdge[] | null>();
  for (const path of paths) {
    const incoming = incomingResolutionEdges(index, path, observe);
    const outgoing = outgoingResolutionEdges(index, path, observe);
    incomingMutations.set(path, incoming.length === 0 ? null : incoming);
    outgoingMutations.set(path, outgoing.length === 0 ? null : outgoing);
  }
  return {
    incoming: persistentMap(before.incoming, incomingMutations),
    outgoing: persistentMap(before.outgoing, outgoingMutations),
  };
}

function retainResolutionIndex(
  facts: ColdFactSnapshot,
  observe: ResolutionWorkObserver = () => {},
  importResolution = facts.semanticUnits[0]?.reuseKey.importResolution,
  index?: ResolutionIndexStateV1,
): ResolutionIndexStateV1 {
  if (importResolution === undefined) {
    throw new TypeError("resolution index requires import-resolution authority");
  }
  const authority = {
    snapshotId: facts.projectFactSnapshotId,
    derivationContextId: facts.derivationContextId,
    importResolution,
  };
  if (index !== undefined) {
    if (!resolutionIndexMatchesAuthority(index, authority)) {
      throw new TypeError(
        "resolution index cannot substitute snapshot, context, or import-resolution authority",
      );
    }
    RETAINED_RESOLUTION_INDEX.set(facts, index);
    if (!RETAINED_RESOLUTION_SUMMARY.has(facts)) {
      RETAINED_RESOLUTION_SUMMARY.set(
        facts,
        Object.freeze({
          resolvedStylesheetCount: index.bound.queries.filter(
            (row) => row.domain === "stylesheet" && row.status === "resolved",
          ).length,
        }),
      );
    }
    return index;
  }
  const existing = RETAINED_RESOLUTION_INDEX.get(facts);
  if (existing !== undefined) {
    if (resolutionIndexMatchesAuthority(existing, authority)) return existing;
    throw new TypeError("retained resolution index does not match current authority");
  }
  const built = bindResolutionIndexV1(
    {
      snapshotId: facts.projectFactSnapshotId,
      derivationContextId: facts.derivationContextId,
      importResolution,
      queries: facts.resolutions,
    },
    observe,
  );
  RETAINED_RESOLUTION_INDEX.set(facts, built);
  RETAINED_RESOLUTION_SUMMARY.set(
    facts,
    Object.freeze({
      resolvedStylesheetCount: facts.resolutions.filter(
        (row) => row.domain === "stylesheet" && row.status === "resolved",
      ).length,
    }),
  );
  return built;
}

function copyRetainedResolution(from: ColdFactSnapshot, to: ColdFactSnapshot): void {
  const index = RETAINED_RESOLUTION_INDEX.get(from);
  if (index === undefined) return;
  const summary = RETAINED_RESOLUTION_SUMMARY.get(from);
  if (summary === undefined) {
    throw new TypeError("retained resolution summary is unavailable");
  }
  const predecessor = {
    snapshotId: from.projectFactSnapshotId,
    derivationContextId: from.derivationContextId,
    importResolution: importResolutionAuthorityOf(from, index) ?? index.bound.importResolution,
  };
  if (!resolutionIndexMatchesAuthority(index, predecessor)) {
    throw new TypeError("resolution index copy predecessor does not match retained fact authority");
  }
  const successor = {
    snapshotId: to.projectFactSnapshotId,
    derivationContextId: to.derivationContextId,
    importResolution: importResolutionAuthorityOf(to, index) ?? index.bound.importResolution,
  };
  RETAINED_RESOLUTION_INDEX.set(
    to,
    resolutionIndexMatchesAuthority(index, successor)
      ? index
      : bindRetainedResolutionSuccessor(index, predecessor, to),
  );
  RETAINED_RESOLUTION_SUMMARY.set(to, summary);
}

function bindRetainedResolutionSuccessor(
  index: ResolutionIndexStateV1,
  predecessor: {
    readonly snapshotId: string;
    readonly derivationContextId: string;
    readonly importResolution: string;
  },
  successorFacts: ColdFactSnapshot,
): ResolutionIndexStateV1 {
  if (!resolutionIndexMatchesAuthority(index, predecessor)) {
    throw new TypeError("resolution index predecessor authority does not match retained evidence");
  }
  if (successorFacts.resolutions !== index.bound.queries) {
    throw new TypeError(
      "resolution index successor authority requires the exact updated query roster",
    );
  }
  const importResolution =
    importResolutionAuthorityOf(successorFacts, index) ?? index.bound.importResolution;
  return Object.freeze({
    ...index,
    bound: Object.freeze({
      ...index.bound,
      snapshotId: successorFacts.projectFactSnapshotId,
      derivationContextId: successorFacts.derivationContextId,
      importResolution,
    }),
  });
}

function retainResolutionSuccessor(
  from: ColdFactSnapshot,
  to: ColdFactSnapshot,
  index: ResolutionIndexStateV1,
  mutations: readonly Readonly<{
    before?: ColdResolutionFact;
    after: ColdResolutionFact | null;
  }>[],
): void {
  const predecessor = {
    snapshotId: from.projectFactSnapshotId,
    derivationContextId: from.derivationContextId,
    importResolution: importResolutionAuthorityOf(from, index) ?? index.bound.importResolution,
  };
  const retained = RETAINED_RESOLUTION_INDEX.get(from);
  if (
    retained === undefined ||
    !resolutionIndexMatchesAuthority(retained, predecessor) ||
    !resolutionIndexMatchesAuthority(index, predecessor)
  ) {
    throw new TypeError("resolution successor does not match its retained predecessor authority");
  }
  RETAINED_RESOLUTION_INDEX.set(to, bindRetainedResolutionSuccessor(index, predecessor, to));
  const summary = RETAINED_RESOLUTION_SUMMARY.get(from);
  if (summary === undefined) throw new TypeError("retained resolution summary is unavailable");
  let resolvedStylesheetCount = summary.resolvedStylesheetCount;
  for (const mutation of mutations) {
    if (mutation.before?.domain === "stylesheet" && mutation.before.status === "resolved") {
      resolvedStylesheetCount -= 1;
    }
    if (mutation.after?.domain === "stylesheet" && mutation.after.status === "resolved") {
      resolvedStylesheetCount += 1;
    }
  }
  if (resolvedStylesheetCount < 0) {
    throw new TypeError("retained stylesheet selection count underflowed");
  }
  RETAINED_RESOLUTION_SUMMARY.set(to, Object.freeze({ resolvedStylesheetCount }));
}

/** Current style selection from the authenticated incremental resolution summary. */
export function retainedProjectSelectsStyleV1(facts: ColdFactSnapshot): boolean {
  const authority = retainedResolutionAuthorityV1(facts);
  const summary = RETAINED_RESOLUTION_SUMMARY.get(facts);
  resolutionPreparationObserver?.("resolutionSummaryReads");
  if (authority === undefined || summary === undefined) {
    throw new TypeError("retained resolution summary is unavailable");
  }
  return summary.resolvedStylesheetCount > 0;
}

function retainedResolutionAuthorityV1(facts: ColdFactSnapshot):
  | Readonly<{
      snapshotId: string;
      derivationContextId: string;
      importResolution: string;
    }>
  | undefined {
  const index = RETAINED_RESOLUTION_INDEX.get(facts);
  if (index === undefined) return undefined;
  const authority = Object.freeze({
    snapshotId: facts.projectFactSnapshotId,
    derivationContextId: facts.derivationContextId,
    importResolution: importResolutionAuthorityOf(facts, index) ?? index.bound.importResolution,
  });
  if (!resolutionIndexMatchesAuthority(index, authority)) {
    throw new TypeError("retained resolution authority does not match the fact snapshot");
  }
  return authority;
}

/** A Router `query` declaration's call and its uses. */
interface ColdQueryUseSite {
  readonly id: `b3:${string}`;
  readonly path: string;
  /** The `query(...)` call. */
  readonly occurrence: readonly number[];
  /** The declaration the call makes (its native target key). */
  readonly declaration: NativeTargetV1;
  readonly queryKey: NativeQueryKeyV1;
  readonly uses: readonly ColdInvocationUseSite[];
}

/** A Router `action(...)` call and its uses. */
interface ColdRouterUseSite {
  readonly id: `b3:${string}`;
  readonly path: string;
  readonly occurrence: readonly number[];
  readonly declaration: NativeTargetV1;
  readonly uses: readonly ColdInvocationUseSite[];
}

/** A use of a declaration: a call reaching it, or another reference to it. */
interface ColdInvocationUseSite {
  readonly id: `b3:${string}`;
  readonly kind: "invocation" | "binding";
  readonly path: string;
  /** The reference, or the call when its callee holds no reference to the declaration. */
  readonly occurrence: readonly number[];
  readonly target: NativeTargetV1;
}

/** Final semantic carrier; authored identity is the separate persistent normalized root. */
interface FinalSemanticProjectV1 {
  readonly files: DerivedProject["files"];
  readonly rewrites: DerivedProject["rewrites"];
}

export interface ColdFactSnapshot {
  readonly admissionConfiguration: import("@karst/nf-core").AdmissionConfigurationV1;
  readonly projectFactSnapshotId: `b3:${string}`;
  readonly derivationContextId: `dc1_b3:${string}`;
  readonly claimAuthorities: {
    readonly catalogContracts: readonly `b3:${string}`[];
    readonly parserCompiler: readonly `b3:${string}`[];
  };
  readonly source: Awaited<ReturnType<typeof buildCanonicalProjectSource>>;
  readonly assets: {
    readonly complete: CompleteCanonicalProjectAssetsV1;
    readonly saved: readonly SavedProjectAssetV1[];
    readonly manifest: ProjectAssetManifestV1;
    readonly root: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1 | null;
    readonly nodes: readonly (ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1)[];
  };
  /** Complete normalized carrier persisted by accepted history. */
  readonly normalized: NormalizedProjectPublicationV2;
  readonly derived: FinalSemanticProjectV1;
  readonly resolutions: readonly ColdResolutionFact[];
  readonly dependencies: readonly ColdDependencyEdge[];
  readonly queries: readonly ColdQueryUseSite[];
  readonly routerActions: readonly ColdRouterUseSite[];
  readonly diagnostics: readonly ColdFactDiagnostic[];
  readonly impact: ColdImpactReport;
  /** Content-addressed warm unit facts. They carry no freshness or gate authority. */
  readonly semanticUnits: readonly SemanticProjectUnitFactsV1[];
  readonly roots: {
    readonly changedSeedRoot: `b3:${string}`;
    readonly affectedClosureRoot: `b3:${string}`;
    readonly readSetRoot: `b3:${string}`;
    readonly impactReportId: `b3:${string}`;
    readonly diagnosticRoot: `b3:${string}`;
    readonly queryUseSiteRoot: `b3:${string}`;
    readonly routerActionUseSiteRoot: `b3:${string}`;
  };
}

/**
 * Units issued by derivation (from NF) or restored from an accepted snapshot; clones are not.
 * A unit's source facts are read from its module's NF on demand, so the marker carries nothing.
 */
const AUTHENTIC_SEMANTIC_UNITS_V1 = new WeakSet<object>();

/** Derived and restored carriers are authentic; clones are not. */
export function isAuthenticSemanticProjectUnitFactsV1(value: SemanticProjectUnitFactsV1): boolean {
  return AUTHENTIC_SEMANTIC_UNITS_V1.has(value);
}

export interface ColdAcceptedFactSnapshot {
  readonly accepted: AcceptedProjectRevisionV3;
  readonly facts: ColdFactSnapshot;
  /** Final normalized payload and nodes loaded from durable history. */
  readonly normalized: NormalizedProjectPublicationV2;
  /** Final accepted correspondence endpoints, when this occurrence has a predecessor. */
  readonly correspondence?: ProjectCorrespondenceIndexV1;
}

/** Restart restore: the accepted NF and the snapshot's normalization of one revision. */
export interface RestoredNormalizationInputV1 {
  readonly normalized: NormalizedProjectPublicationV2;
  readonly snapshot: ProjectNormalizationSnapshotV1;
}

export interface ColdAcceptedMaterial {
  readonly accepted: AcceptedProjectRevisionV3;
  readonly source: CompleteCanonicalProjectSourceV1;
  readonly assets: CompleteCanonicalProjectAssetsV1;
  readonly normalized: NormalizedProjectPublicationV2;
  readonly correspondence?: ProjectCorrespondenceIndexV1;
}

export type ColdFactLoadAttempt =
  | { readonly kind: "loaded"; readonly material: ColdAcceptedMaterial }
  | { readonly kind: "missing" }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
    };

interface ColdAcceptedTransitionAuthority {
  readonly accepted: AcceptedProjectRevisionV3;
  readonly transition: SourceCompleteAcceptedTransitionV3;
}

type ColdAcceptedTransitionAuthorityLoadAttempt =
  | { readonly kind: "loaded"; readonly authority: ColdAcceptedTransitionAuthority }
  | { readonly kind: "missing" }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
    };

/** Narrow history shell consumed by cold preparation; the preparer join adapts AcceptedProjectHistory. */
/** The project's accepted history, as preparation reads it; its record store resolves every parse. */
export interface ColdFactProvider extends CatalogRecordReadsV1 {
  accepted(): AcceptedProjectRevisionV3 | null;
  loadAccepted(
    selector:
      | {
          readonly kind: "accepted-revision";
          readonly accepted: AcceptedProjectRevisionV3;
        }
      | {
          readonly kind: "transition-endpoint";
          readonly endpoint: AcceptedProjectTransitionEndpointV2;
        },
  ): Promise<ColdFactLoadAttempt>;
  /** Point-read authority for intermediate native transitions; never loads project material. */
  loadAcceptedTransitionAuthority?(
    endpoint: AcceptedProjectTransitionEndpointV2,
  ): Promise<ColdAcceptedTransitionAuthorityLoadAttempt>;
}

interface SourceViewWork {
  readonly sourceViewReads: number;
  readonly sourceViewRowsRead: number;
  readonly sourceViewIndexReads: number;
  readonly sourceViewPathComparisons: number;
  readonly sourceViewSortComparisons: number;
}
function emptySourceViewWork(): SourceViewWork {
  return {
    sourceViewReads: 0,
    sourceViewRowsRead: 0,
    sourceViewIndexReads: 0,
    sourceViewPathComparisons: 0,
    sourceViewSortComparisons: 0,
  };
}
function sourceViewWorkKey(operation: ProjectSourceOperationV1): keyof SourceViewWork | undefined {
  switch (operation.kind) {
    case "source-view-read":
      return "sourceViewReads";
    case "source-view-row-read":
      return "sourceViewRowsRead";
    case "source-view-index-read":
      return "sourceViewIndexReads";
    case "source-view-path-compare":
      return "sourceViewPathComparisons";
    case "source-view-sort-compare":
      return "sourceViewSortComparisons";
    default:
      return undefined;
  }
}
function measureSourceView<T>(record: (counts: SourceViewWork) => void, operation: () => T): T {
  const counts = { ...emptySourceViewWork() };
  try {
    return observeProjectSourceViewV1((event) => {
      const key = sourceViewWorkKey(event);
      if (key !== undefined) counts[key] += 1;
    }, operation);
  } finally {
    record(counts);
  }
}
function sumSourceViewWork(left: SourceViewWork, right: SourceViewWork): SourceViewWork {
  return Object.fromEntries(
    Object.keys(emptySourceViewWork()).map((name) => {
      const key = name as keyof SourceViewWork;
      return [key, left[key] + right[key]];
    }),
  ) as unknown as SourceViewWork;
}

type NativeReconciliationWork = ContentIndexWork &
  Readonly<{
    sourcePathsVisited: number;
    assetPathsVisited: number;
    sourceDeltaPathsVisited: number;
    sourceLookups: number;
    assetLookups: number;
    sourceIdentityComparisons: number;
    assetIdentityComparisons: number;
    sourceBytesRead: number;
    assetBytesRead: number;
    sourceByteComparisons: number;
    sourceByteLengthComparisons: number;
    mergeInputLines: number;
    sourceMerges: number;
    mergeLineComparisons: number;
    mergeHunkVisits: number;
    mergeHunkComparisons: number;
    mergeOutputLines: number;
    sourceMutations: number;
    assetMutations: number;
    pathSortComparisons: number;
    assetViewPathComparisons: number;
  }>;

export function emptyNativeReconciliationWork(): NativeReconciliationWork {
  return {
    ...emptyContentIndexWork(),
    sourcePathsVisited: 0,
    assetPathsVisited: 0,
    sourceDeltaPathsVisited: 0,
    sourceLookups: 0,
    assetLookups: 0,
    sourceIdentityComparisons: 0,
    assetIdentityComparisons: 0,
    sourceBytesRead: 0,
    assetBytesRead: 0,
    sourceByteComparisons: 0,
    sourceByteLengthComparisons: 0,
    mergeInputLines: 0,
    sourceMerges: 0,
    mergeLineComparisons: 0,
    mergeHunkVisits: 0,
    mergeHunkComparisons: 0,
    mergeOutputLines: 0,
    sourceMutations: 0,
    assetMutations: 0,
    pathSortComparisons: 0,
    assetViewPathComparisons: 0,
  };
}

export { emptyResolutionWork };

function sumContentIndexWork(left: ContentIndexWork, right: ContentIndexWork): ContentIndexWork {
  return Object.fromEntries(
    Object.keys(emptyContentIndexWork()).map((name) => {
      const key = name as keyof ContentIndexWork;
      return [key, left[key] + right[key]];
    }),
  ) as unknown as ContentIndexWork;
}

export interface DerivationWorkCounts {
  readonly nativeReconciliation: NativeReconciliationWork;
  readonly acknowledgedInput: DerivationWorkCounts["stableCapture"];
  readonly stableCapture: Readonly<{
    readonly sourceUnitsEnumerated: number;
    readonly assetUnitsEnumerated: number;
    readonly sourceUnitsCopied: number;
    readonly assetUnitsCopied: number;
    readonly sourceUnitsCanonicalized: number;
    readonly assetUnitsCanonicalized: number;
    readonly sourceUnitsHashed: number;
    readonly assetUnitsHashed: number;
    readonly sourceSortComparisons: number;
    readonly assetSortComparisons: number;
    readonly rootSourceUnitsRead: number;
    readonly rootAssetUnitsRead: number;
    readonly rootHashes: number;
    readonly rootAuthorityTransitionsRead: number;
  }> &
    ContentIndexWork;
  readonly acknowledgedBasisAudit: Readonly<{
    readonly identityComparisons: number;
    readonly sourceUnitsEnumerated: number;
    readonly assetUnitsEnumerated: number;
    readonly sourceUnitsCompared: number;
    readonly assetUnitsCompared: number;
    readonly sourceUnitsHashed: number;
  }> &
    SourceViewWork;
  readonly contentProjection: Readonly<{
    readonly sourceUnitsEnumerated: number;
    readonly sourceDeltaPathsVisited: number;
    readonly assetUnitsEnumerated: number;
    readonly sourceUnitsCompared: number;
    readonly assetUnitsCompared: number;
    readonly assetUnitsCanonicalized: number;
    readonly assetSavedUnitsCopied: number;
    readonly sourceUnitsHashed: number;
    readonly assetUnitsHashed: number;
    readonly sourceTreeNodesRead: number;
    readonly sourceTreeNodesWritten: number;
    readonly assetTreeNodesRead: number;
    readonly assetTreeNodesWritten: number;
  }> &
    ContentIndexWork &
    SourceViewWork;
  readonly resolution: ResolutionWork;
  readonly changedSourceUnits: number;
  readonly changedAssetUnits: number;
  readonly parsedSourceUnits: number;
  /** Persisted analysis snapshots that loaded but failed restore, so recovery rebuilt the facts. */
  readonly analysisSnapshotsRejected: number;
  readonly affectedSourceUnits: number;
  readonly normalizedLeavesRead: number;
  readonly normalizedLeavesWritten: number;
  readonly normalizedTreeNodesRead: number;
  readonly normalizedTreeNodesWritten: number;
  readonly queryUseSiteRowsHashed: number;
  readonly routerActionUseSiteRowsHashed: number;
  readonly readSetTreeNodesRead: number;
  readonly readSetTreeNodesWritten: number;
  readonly declarationSummaryUnits: number;
  readonly legacyDerivedUnitsProjected: number;
  readonly correspondenceInventoryUnitsScanned: number;
  readonly correspondenceCanonicalRowsEncoded: number;
  /** Exact addressed lookup/hash/tree work performed by addressed inventories. */
  readonly semanticInventories: SemanticInventoryWork;
  readonly affectedSubjects: number;
  readonly reusedFactCount: number;
  readonly candidateSourceUnitsScanned: number;
  readonly candidateAdditions: number;
  readonly styleAccumulatorReset: boolean;
  readonly tailwindBuilds: number;
  readonly tailwindCandidatesSubmitted: number;
  readonly tailwindCompilerRebuilds: number;
  readonly lightningPasses: number;
  readonly styleEvidenceUnitsRecomputed: number;
  readonly wholeProjectAffected: boolean;
  readonly phaseDurationsMs: Readonly<Record<DerivationPhase, number>>;
}

export type DerivationWorkReport =
  | (DerivationWorkCounts & { readonly mode: "warm" })
  | (DerivationWorkCounts & {
      readonly mode: "cold";
      readonly coldReason: ColdReason;
    });

/**
 * A catalog relation with the normalized revisions it was bound against. The affected-owner
 * producer applies it only to before/prospective facts naming the same revisions.
 */
type PreparedCatalogEvidenceV1 = Readonly<{
  relation: CatalogSourceRelationV1;
  previousRevisionId: string;
  nextRevisionId: string;
}>;

export interface ColdPreparedRevision {
  readonly admissionConfiguration: import("@karst/nf-core").AdmissionConfigurationV1;
  readonly input:
    | { readonly kind: "opening" }
    | {
        readonly kind: "project-change";
        readonly changeKind: "source-change" | "dependency" | "asset-change";
        readonly changeId: `b3:${string}`;
      }
    | {
        readonly kind: "native-reconciliation";
        readonly candidateKeyId: `b3:${string}`;
        readonly evidenceId: `b3:${string}`;
      };
  readonly derivationContextId: `dc1_b3:${string}`;
  readonly occurrenceRequest: ProspectiveAcceptedOccurrenceRequestV2;
  readonly facts: ColdFactSnapshot;
  readonly nativeContent?: Readonly<{
    workspace: WorkspaceRevisionRefV2;
    disposition: "exact-captured" | "install-required";
  }>;
  readonly correspondence:
    | { readonly kind: "opening" }
    | {
        readonly kind: "successor";
        readonly value: DirectProjectCorrespondenceV3;
      };
  /**
   * The sole complete authored-site authority for a successor. The V1 field
   * above is declaration-only migration input and must not be selected
   * by accepted history or a runtime consumer.
   */
  readonly authoredSites?: PreparedAuthoredSiteTransitionV2;
  readonly catalogEvidence?: PreparedCatalogEvidenceV1;
  /**
   * Sorted paths whose candidate bytes differ from the bytes the change
   * itself produced, by repair or reprint. Absent when there is none; never empty.
   */
  readonly rewrittenPaths?: readonly string[];
  /**
   * A complete-snapshot successor (upgrade, restore) whose source delta changes a
   * non-dependency path. Policy reads it when the session holds no facts of the head.
   */
  readonly changesAuthoredSource?: true;
}

/** Owner-produced, origin-neutral input and verified result retained by the prepared attempt. */
export interface PreparedAuthoredSiteTransitionV2 {
  readonly previousRoster: AuthoredSiteRoster;
  readonly nextRoster: AuthoredSiteRoster;
  readonly declarations: readonly DeclarationCorrespondence[];
  readonly declarationCandidates: readonly AuthoredDeclarationCandidateEdge[];
  readonly retainedEvidence: readonly RetainedAuthoredSiteEvidenceVerification[];
  readonly ambiguity: AuthoredSiteAmbiguityReport;
  /** Bounded non-blocking success metadata, projected into the durable diagnostic view. */
  readonly diagnostics: readonly [] | readonly [PreparedAuthoredSiteAmbiguityDiagnosticV1];
  readonly correspondence: DirectProjectCorrespondenceV3;
  /**
   * The nodes the change's NF operations kept (`savedKeptNodesV1`), from the fill's executor
   * result; absent for any other change. Accepted correspondence takes them, and an interpreted
   * successor pairs them with this transition's rosters (`authoredSiteOperationPairsV1`).
   */
  readonly keptNodes?: readonly ProjectKeptNodesV1[];
}

/**
 * The kept nodes of each module the batch observed as the predecessor's module and saved as the
 * successor's: the batch's observed root (its kept node at the empty path) has the predecessor
 * module's NF id, and its final root the successor module's. A batch run on other sources (another
 * basis), or a module saved with another NF (an auto-repair, reprint or normalizer divergence),
 * keeps none. Undefined when no module keeps any.
 */
export function savedKeptNodesV1(
  modules: readonly ProjectKeptNodesV1[] | undefined,
  previousNfId: (path: string) => string | undefined,
  nextNfId: (path: string) => string | undefined,
): readonly ProjectKeptNodesV1[] | undefined {
  const saved = modules?.filter((module) => {
    const root = module.kept.find((node) => node.observed.length === 0);
    return (
      root !== undefined &&
      root.observedId === previousNfId(module.path) &&
      module.root === nextNfId(module.path)
    );
  });
  return saved === undefined || saved.length === 0 ? undefined : Object.freeze(saved);
}

/** KST_AUTHORED_SITE_MATCH_AMBIGUOUS is informational success metadata; it is never an error/hold diagnostic. */
interface PreparedAuthoredSiteAmbiguityDiagnosticV1 {
  readonly code: "KST_AUTHORED_SITE_MATCH_AMBIGUOUS";
  readonly fault: "user";
  readonly report: AuthoredSiteAmbiguityReport;
}

export interface ColdReconciliationRepair {
  readonly kind: "resolve-native-overlap";
  readonly choices: readonly ["keep-workspace", "accept-session", "manual-combination"];
}

export type ColdPreparationAttempt =
  | {
      readonly kind: "prepared";
      readonly mode: "cold" | "warm";
      readonly prepared: ColdPreparedRevision;
      readonly work: DerivationWorkReport;
      /**
       * Present when the facts were derived from `prepare`'s derivation basis: the invalidation
       * schedule and the changed paths from it. The facts' own are the accepted revision's.
       */
      readonly derivation?: ChainedDerivationV1;
    }
  | {
      readonly kind: "normalized-source-noop";
      readonly snapshot: ProjectSnapshotV3;
      readonly rewrittenPaths?: ColdPreparedRevision["rewrittenPaths"];
      readonly work: DerivationWorkReport;
    }
  | {
      readonly kind: "cold-required";
      readonly reason: ColdReason;
      readonly work: DerivationWorkReport;
    }
  | {
      readonly kind: "stale" | "cancelled";
      readonly work: DerivationWorkReport;
    }
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
      readonly work: DerivationWorkReport;
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
      readonly repairs: readonly [ColdReconciliationRepair, ...ColdReconciliationRepair[]];
      readonly work: DerivationWorkReport;
    };

type ColdRecoveryAttempt =
  | {
      readonly kind: "recovered";
      readonly recovered: readonly [ColdAcceptedFactSnapshot, ...ColdAcceptedFactSnapshot[]];
      readonly work: DerivationWorkReport;
    }
  | { readonly kind: "stale" | "cancelled"; readonly work: DerivationWorkReport }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
      readonly work: DerivationWorkReport;
    };

/**
 * Restart restore: the snapshot's stored normalization of an
 * accepted revision. `rejected` means the snapshot is present but unusable;
 * the loader's owner counts it.
 */
export type NormalizationRestoreLoaderV1 = (
  accepted: AcceptedProjectRevisionV3,
) => Promise<
  | Readonly<{ kind: "loaded"; snapshot: ProjectNormalizationSnapshotV1 }>
  | Readonly<{ kind: "missing" }>
  | Readonly<{ kind: "rejected" }>
>;

export interface ColdRecoveryOptionsV1 {
  readonly restoreNormalization?: NormalizationRestoreLoaderV1;
  /** Derive every recovered revision again, even one whose facts this preparer holds. */
  readonly rebuildFacts?: boolean;
}

/** Facts whose normal form recovery restored from the analysis snapshot. */
const RESTORED_NORMALIZATION_FACTS = new WeakSet<ColdFactSnapshot>();

/** Whether recovery restored these facts' normal form instead of normalizing. */
export function isRestoredNormalizationFactsV1(facts: ColdFactSnapshot): boolean {
  return RESTORED_NORMALIZATION_FACTS.has(facts);
}

/**
 * `retainAccepted`'s guards refused the committed revision. Thrown before the core changes any
 * state, so the core stays as it was; any other throw from `retainAccepted` may follow a change.
 */
export class AcceptedFactRetentionRefusal extends TypeError {
  constructor() {
    super("committed revision does not match the prepared fact frontier");
  }
}

/** Package-private cold preparation core. The preparer join wraps this with the final public result contract. */
export interface ColdProjectRevisionPreparer {
  prepare(
    request: PreparationRequest,
    signal: AbortSignal,
    templateFill?: ProjectOperationsDerivationV1,
    /**
     * @internal A project-source change's derivation basis: a clean candidate this core prepared
     * at the same accepted revision and context. Its facts are the predecessor of fact derivation
     * (the attempt's `derivation`); every transition output is still the accepted revision's.
     * `observe` hears once whether the preparation derived from it.
     */
    basis?: DerivationBasisV1,
  ): Promise<ColdPreparationAttempt>;
  recover(
    basis: RecoveryBasis,
    reason: ColdReason,
    signal: AbortSignal,
    options?: ColdRecoveryOptionsV1,
  ): Promise<ColdRecoveryAttempt>;
  /**
   * @internal Lease a prepared revision this core did not derive (a restore's, from the
   * release-upgrade core), so `retainAccepted` can keep its facts; `releasePrepared` ends the lease.
   */
  acquirePrepared(prepared: ColdPreparedRevision): void;
  /**
   * @internal Retain already-derived facts only after the exact WAL result is current. The facts
   * are current on return; forgetting what they displaced is left to `settleRetention`.
   */
  retainAccepted(prepared: ColdPreparedRevision, accepted: AcceptedProjectRevisionV3): void;
  /**
   * @internal Finish the last `retainAccepted`: unpin the head it displaced and forget facts nothing
   * retains. Every other entry runs it first; the host runs it once the revision is served. A throw
   * may leave the core partly changed.
   */
  settleRetention(): void;
  /**
   * @internal Release the exact fact lease when a prepared carrier is not committed; its facts are
   * forgotten unless a retained head or another lease uses them.
   */
  releasePrepared(prepared: ColdPreparedRevision): void;
  /**
   * @internal The derived files of a draft outside a commit, or null when preparation does not yield
   * what whole normalization would for exactly the draft's bytes. The candidate leaves the decoded
   * facts: this recurs per catalog call and no commit follows it. `reportSystemFaults` receives the
   * system-fault rows of a preparation that ended on them: the null still leaves the read to whole
   * normalization, so these rows are the only evidence of the Karst bug.
   */
  draftDerivedFiles(
    request: Extract<PreparationRequest, { readonly kind: "project-source" }>,
    signal: AbortSignal,
    reportSystemFaults: (faults: readonly ColdFactDiagnostic[]) => void,
  ): Promise<ColdFactSnapshot["derived"]["files"] | null>;
}

export interface DecodedAnalysisCacheStatusV1 {
  readonly budgetBytes: number;
  readonly retainedBytes: number;
  readonly rawBytes: number;
  readonly decodedBytes: number;
  readonly pinnedEntries: number;
  readonly entries: number;
  readonly evictions: number;
}

const DECODED_ANALYSIS_CACHE_STATUS = new WeakMap<
  ColdProjectRevisionPreparer,
  () => DecodedAnalysisCacheStatusV1
>();
const PREPARER_ANALYSIS_CACHE = new WeakMap<
  ColdProjectRevisionPreparer,
  ProjectAnalysisCacheOwnerV1
>();

/** The preparer's decoded analysis cache, the budget other retained analysis counts against. */
export function projectAnalysisCacheOfV1(
  preparer: ColdProjectRevisionPreparer,
): ProjectAnalysisCacheOwnerV1 | undefined {
  return PREPARER_ANALYSIS_CACHE.get(preparer);
}

/** Package-private observability for the selected decoded-analysis cache budget. */
export function decodedAnalysisCacheStatusV1(
  preparer: ColdProjectRevisionPreparer,
): DecodedAnalysisCacheStatusV1 {
  const status = DECODED_ANALYSIS_CACHE_STATUS.get(preparer);
  if (status === undefined)
    throw new TypeError("preparer does not expose decoded analysis cache status");
  return status();
}

type WorkMode =
  | { readonly mode: "warm" }
  | { readonly mode: "cold"; readonly coldReason: ColdReason };

function work(
  mode: WorkMode,
  input: Partial<Omit<DerivationWorkCounts, "phaseDurationsMs">> = {},
  phaseDurationsMs?: Readonly<Partial<Record<DerivationPhase, number>>>,
): DerivationWorkReport {
  return Object.freeze({
    ...mode,
    nativeReconciliation: Object.freeze({
      ...emptyNativeReconciliationWork(),
      ...input.nativeReconciliation,
    }),
    acknowledgedInput: Object.freeze({
      ...emptyStableCaptureWork(),
      ...input.acknowledgedInput,
    }),
    stableCapture: Object.freeze({
      ...emptyContentIndexWork(),
      ...input.stableCapture,
      sourceUnitsEnumerated: input.stableCapture?.sourceUnitsEnumerated ?? 0,
      assetUnitsEnumerated: input.stableCapture?.assetUnitsEnumerated ?? 0,
      sourceUnitsCopied: input.stableCapture?.sourceUnitsCopied ?? 0,
      assetUnitsCopied: input.stableCapture?.assetUnitsCopied ?? 0,
      sourceUnitsCanonicalized: input.stableCapture?.sourceUnitsCanonicalized ?? 0,
      assetUnitsCanonicalized: input.stableCapture?.assetUnitsCanonicalized ?? 0,
      sourceUnitsHashed: input.stableCapture?.sourceUnitsHashed ?? 0,
      assetUnitsHashed: input.stableCapture?.assetUnitsHashed ?? 0,
      sourceSortComparisons: input.stableCapture?.sourceSortComparisons ?? 0,
      assetSortComparisons: input.stableCapture?.assetSortComparisons ?? 0,
      rootSourceUnitsRead: input.stableCapture?.rootSourceUnitsRead ?? 0,
      rootAssetUnitsRead: input.stableCapture?.rootAssetUnitsRead ?? 0,
      rootHashes: input.stableCapture?.rootHashes ?? 0,
      rootAuthorityTransitionsRead: input.stableCapture?.rootAuthorityTransitionsRead ?? 0,
    }),
    acknowledgedBasisAudit: Object.freeze({
      ...emptySourceViewWork(),
      ...input.acknowledgedBasisAudit,
      identityComparisons: input.acknowledgedBasisAudit?.identityComparisons ?? 0,
      sourceUnitsEnumerated: input.acknowledgedBasisAudit?.sourceUnitsEnumerated ?? 0,
      assetUnitsEnumerated: input.acknowledgedBasisAudit?.assetUnitsEnumerated ?? 0,
      sourceUnitsCompared: input.acknowledgedBasisAudit?.sourceUnitsCompared ?? 0,
      assetUnitsCompared: input.acknowledgedBasisAudit?.assetUnitsCompared ?? 0,
      sourceUnitsHashed: input.acknowledgedBasisAudit?.sourceUnitsHashed ?? 0,
    }),
    contentProjection: Object.freeze({
      ...emptySourceViewWork(),
      ...emptyContentIndexWork(),
      ...input.contentProjection,
      sourceUnitsEnumerated: input.contentProjection?.sourceUnitsEnumerated ?? 0,
      sourceDeltaPathsVisited: input.contentProjection?.sourceDeltaPathsVisited ?? 0,
      assetUnitsEnumerated: input.contentProjection?.assetUnitsEnumerated ?? 0,
      sourceUnitsCompared: input.contentProjection?.sourceUnitsCompared ?? 0,
      assetUnitsCompared: input.contentProjection?.assetUnitsCompared ?? 0,
      assetUnitsCanonicalized: input.contentProjection?.assetUnitsCanonicalized ?? 0,
      assetSavedUnitsCopied: input.contentProjection?.assetSavedUnitsCopied ?? 0,
      sourceUnitsHashed: input.contentProjection?.sourceUnitsHashed ?? 0,
      assetUnitsHashed: input.contentProjection?.assetUnitsHashed ?? 0,
      sourceTreeNodesRead: input.contentProjection?.sourceTreeNodesRead ?? 0,
      sourceTreeNodesWritten: input.contentProjection?.sourceTreeNodesWritten ?? 0,
      assetTreeNodesRead: input.contentProjection?.assetTreeNodesRead ?? 0,
      assetTreeNodesWritten: input.contentProjection?.assetTreeNodesWritten ?? 0,
    }),
    resolution: Object.freeze({ ...emptyResolutionWork(), ...input.resolution }),
    changedSourceUnits: input.changedSourceUnits ?? 0,
    changedAssetUnits: input.changedAssetUnits ?? 0,
    parsedSourceUnits: input.parsedSourceUnits ?? 0,
    analysisSnapshotsRejected: input.analysisSnapshotsRejected ?? 0,
    affectedSourceUnits: input.affectedSourceUnits ?? 0,
    normalizedLeavesRead: input.normalizedLeavesRead ?? 0,
    normalizedLeavesWritten: input.normalizedLeavesWritten ?? 0,
    normalizedTreeNodesRead: input.normalizedTreeNodesRead ?? 0,
    normalizedTreeNodesWritten: input.normalizedTreeNodesWritten ?? 0,
    queryUseSiteRowsHashed: input.queryUseSiteRowsHashed ?? 0,
    routerActionUseSiteRowsHashed: input.routerActionUseSiteRowsHashed ?? 0,
    readSetTreeNodesRead: input.readSetTreeNodesRead ?? 0,
    readSetTreeNodesWritten: input.readSetTreeNodesWritten ?? 0,
    declarationSummaryUnits: input.declarationSummaryUnits ?? 0,
    legacyDerivedUnitsProjected: input.legacyDerivedUnitsProjected ?? 0,
    correspondenceInventoryUnitsScanned: input.correspondenceInventoryUnitsScanned ?? 0,
    correspondenceCanonicalRowsEncoded: input.correspondenceCanonicalRowsEncoded ?? 0,
    semanticInventories: Object.freeze({
      ...emptySemanticInventoryWork(),
      ...input.semanticInventories,
    }),
    affectedSubjects: input.affectedSubjects ?? 0,
    reusedFactCount: input.reusedFactCount ?? 0,
    candidateSourceUnitsScanned: input.candidateSourceUnitsScanned ?? 0,
    candidateAdditions: input.candidateAdditions ?? 0,
    styleAccumulatorReset: input.styleAccumulatorReset ?? false,
    tailwindBuilds: input.tailwindBuilds ?? 0,
    tailwindCandidatesSubmitted: input.tailwindCandidatesSubmitted ?? 0,
    tailwindCompilerRebuilds: input.tailwindCompilerRebuilds ?? 0,
    lightningPasses: input.lightningPasses ?? 0,
    styleEvidenceUnitsRecomputed: input.styleEvidenceUnitsRecomputed ?? 0,
    wholeProjectAffected: input.wholeProjectAffected ?? false,
    phaseDurationsMs: Object.freeze(
      Object.fromEntries(
        DERIVATION_PHASES.map((phase) => [phase, phaseDurationsMs?.[phase] ?? 0]),
      ) as Record<DerivationPhase, number>,
    ),
  });
}

export function mergeColdDerivationWork(
  left: DerivationWorkReport,
  right: DerivationWorkReport,
): DerivationWorkReport {
  if (
    left.mode !== right.mode ||
    (left.mode === "cold" && right.mode === "cold" && left.coldReason !== right.coldReason)
  ) {
    throw new TypeError("cannot merge derivation work from different modes");
  }
  const mode: WorkMode =
    left.mode === "cold" ? { mode: "cold", coldReason: left.coldReason } : { mode: "warm" };
  return work(
    mode,
    {
      acknowledgedInput: Object.fromEntries(
        Object.keys(emptyStableCaptureWork()).map((name) => {
          const key = name as keyof StableCaptureWork;
          return [key, left.acknowledgedInput[key] + right.acknowledgedInput[key]];
        }),
      ) as StableCaptureWork,
      nativeReconciliation: Object.fromEntries(
        Object.keys(emptyNativeReconciliationWork()).map((name) => {
          const key = name as keyof NativeReconciliationWork;
          return [key, left.nativeReconciliation[key] + right.nativeReconciliation[key]];
        }),
      ) as unknown as NativeReconciliationWork,
      stableCapture: {
        ...sumContentIndexWork(left.stableCapture, right.stableCapture),
        sourceUnitsEnumerated:
          left.stableCapture.sourceUnitsEnumerated + right.stableCapture.sourceUnitsEnumerated,
        assetUnitsEnumerated:
          left.stableCapture.assetUnitsEnumerated + right.stableCapture.assetUnitsEnumerated,
        sourceUnitsCopied:
          left.stableCapture.sourceUnitsCopied + right.stableCapture.sourceUnitsCopied,
        assetUnitsCopied:
          left.stableCapture.assetUnitsCopied + right.stableCapture.assetUnitsCopied,
        sourceUnitsCanonicalized:
          left.stableCapture.sourceUnitsCanonicalized +
          right.stableCapture.sourceUnitsCanonicalized,
        assetUnitsCanonicalized:
          left.stableCapture.assetUnitsCanonicalized + right.stableCapture.assetUnitsCanonicalized,
        sourceUnitsHashed:
          left.stableCapture.sourceUnitsHashed + right.stableCapture.sourceUnitsHashed,
        assetUnitsHashed:
          left.stableCapture.assetUnitsHashed + right.stableCapture.assetUnitsHashed,
        sourceSortComparisons:
          left.stableCapture.sourceSortComparisons + right.stableCapture.sourceSortComparisons,
        assetSortComparisons:
          left.stableCapture.assetSortComparisons + right.stableCapture.assetSortComparisons,
        rootSourceUnitsRead:
          left.stableCapture.rootSourceUnitsRead + right.stableCapture.rootSourceUnitsRead,
        rootAssetUnitsRead:
          left.stableCapture.rootAssetUnitsRead + right.stableCapture.rootAssetUnitsRead,
        rootHashes: left.stableCapture.rootHashes + right.stableCapture.rootHashes,
        rootAuthorityTransitionsRead:
          left.stableCapture.rootAuthorityTransitionsRead +
          right.stableCapture.rootAuthorityTransitionsRead,
      },
      acknowledgedBasisAudit: {
        ...sumSourceViewWork(left.acknowledgedBasisAudit, right.acknowledgedBasisAudit),
        identityComparisons:
          left.acknowledgedBasisAudit.identityComparisons +
          right.acknowledgedBasisAudit.identityComparisons,
        sourceUnitsEnumerated:
          left.acknowledgedBasisAudit.sourceUnitsEnumerated +
          right.acknowledgedBasisAudit.sourceUnitsEnumerated,
        assetUnitsEnumerated:
          left.acknowledgedBasisAudit.assetUnitsEnumerated +
          right.acknowledgedBasisAudit.assetUnitsEnumerated,
        sourceUnitsCompared:
          left.acknowledgedBasisAudit.sourceUnitsCompared +
          right.acknowledgedBasisAudit.sourceUnitsCompared,
        assetUnitsCompared:
          left.acknowledgedBasisAudit.assetUnitsCompared +
          right.acknowledgedBasisAudit.assetUnitsCompared,
        sourceUnitsHashed:
          left.acknowledgedBasisAudit.sourceUnitsHashed +
          right.acknowledgedBasisAudit.sourceUnitsHashed,
      },
      contentProjection: {
        ...sumSourceViewWork(left.contentProjection, right.contentProjection),
        ...sumContentIndexWork(left.contentProjection, right.contentProjection),
        sourceUnitsEnumerated:
          left.contentProjection.sourceUnitsEnumerated +
          right.contentProjection.sourceUnitsEnumerated,
        sourceDeltaPathsVisited:
          left.contentProjection.sourceDeltaPathsVisited +
          right.contentProjection.sourceDeltaPathsVisited,
        assetUnitsEnumerated:
          left.contentProjection.assetUnitsEnumerated +
          right.contentProjection.assetUnitsEnumerated,
        sourceUnitsCompared:
          left.contentProjection.sourceUnitsCompared + right.contentProjection.sourceUnitsCompared,
        assetUnitsCompared:
          left.contentProjection.assetUnitsCompared + right.contentProjection.assetUnitsCompared,
        assetUnitsCanonicalized:
          left.contentProjection.assetUnitsCanonicalized +
          right.contentProjection.assetUnitsCanonicalized,
        assetSavedUnitsCopied:
          left.contentProjection.assetSavedUnitsCopied +
          right.contentProjection.assetSavedUnitsCopied,
        sourceUnitsHashed:
          left.contentProjection.sourceUnitsHashed + right.contentProjection.sourceUnitsHashed,
        assetUnitsHashed:
          left.contentProjection.assetUnitsHashed + right.contentProjection.assetUnitsHashed,
        sourceTreeNodesRead:
          left.contentProjection.sourceTreeNodesRead + right.contentProjection.sourceTreeNodesRead,
        sourceTreeNodesWritten:
          left.contentProjection.sourceTreeNodesWritten +
          right.contentProjection.sourceTreeNodesWritten,
        assetTreeNodesRead:
          left.contentProjection.assetTreeNodesRead + right.contentProjection.assetTreeNodesRead,
        assetTreeNodesWritten:
          left.contentProjection.assetTreeNodesWritten +
          right.contentProjection.assetTreeNodesWritten,
      },
      resolution: sumResolutionWork(left.resolution, right.resolution),
      changedSourceUnits: left.changedSourceUnits + right.changedSourceUnits,
      changedAssetUnits: left.changedAssetUnits + right.changedAssetUnits,
      parsedSourceUnits: left.parsedSourceUnits + right.parsedSourceUnits,
      analysisSnapshotsRejected: left.analysisSnapshotsRejected + right.analysisSnapshotsRejected,
      affectedSourceUnits: left.affectedSourceUnits + right.affectedSourceUnits,
      normalizedLeavesRead: left.normalizedLeavesRead + right.normalizedLeavesRead,
      normalizedLeavesWritten: left.normalizedLeavesWritten + right.normalizedLeavesWritten,
      normalizedTreeNodesRead: left.normalizedTreeNodesRead + right.normalizedTreeNodesRead,
      normalizedTreeNodesWritten:
        left.normalizedTreeNodesWritten + right.normalizedTreeNodesWritten,
      queryUseSiteRowsHashed: left.queryUseSiteRowsHashed + right.queryUseSiteRowsHashed,
      routerActionUseSiteRowsHashed:
        left.routerActionUseSiteRowsHashed + right.routerActionUseSiteRowsHashed,
      readSetTreeNodesRead: left.readSetTreeNodesRead + right.readSetTreeNodesRead,
      readSetTreeNodesWritten: left.readSetTreeNodesWritten + right.readSetTreeNodesWritten,
      declarationSummaryUnits: left.declarationSummaryUnits + right.declarationSummaryUnits,
      legacyDerivedUnitsProjected:
        left.legacyDerivedUnitsProjected + right.legacyDerivedUnitsProjected,
      correspondenceInventoryUnitsScanned:
        left.correspondenceInventoryUnitsScanned + right.correspondenceInventoryUnitsScanned,
      correspondenceCanonicalRowsEncoded:
        left.correspondenceCanonicalRowsEncoded + right.correspondenceCanonicalRowsEncoded,
      semanticInventories: Object.fromEntries(
        Object.keys(emptySemanticInventoryWork()).map((name) => {
          const key = name as keyof SemanticInventoryWork;
          return [key, left.semanticInventories[key] + right.semanticInventories[key]];
        }),
      ) as unknown as SemanticInventoryWork,
      affectedSubjects: left.affectedSubjects + right.affectedSubjects,
      reusedFactCount: left.reusedFactCount + right.reusedFactCount,
      candidateSourceUnitsScanned:
        left.candidateSourceUnitsScanned + right.candidateSourceUnitsScanned,
      candidateAdditions: left.candidateAdditions + right.candidateAdditions,
      styleAccumulatorReset: left.styleAccumulatorReset || right.styleAccumulatorReset,
      tailwindBuilds: left.tailwindBuilds + right.tailwindBuilds,
      tailwindCandidatesSubmitted:
        left.tailwindCandidatesSubmitted + right.tailwindCandidatesSubmitted,
      tailwindCompilerRebuilds: left.tailwindCompilerRebuilds + right.tailwindCompilerRebuilds,
      lightningPasses: left.lightningPasses + right.lightningPasses,
      styleEvidenceUnitsRecomputed:
        left.styleEvidenceUnitsRecomputed + right.styleEvidenceUnitsRecomputed,
      wholeProjectAffected: left.wholeProjectAffected || right.wholeProjectAffected,
    },
    Object.fromEntries(
      DERIVATION_PHASES.map((phase) => [
        phase,
        left.phaseDurationsMs[phase] + right.phaseDurationsMs[phase],
      ]),
    ),
  );
}

/** Add the style provider's executed work to the enclosing preparation/recovery report. */
export function mergeColdStyleWork(
  report: DerivationWorkReport,
  style: Readonly<
    Pick<
      DerivationWorkCounts,
      | "candidateSourceUnitsScanned"
      | "candidateAdditions"
      | "styleAccumulatorReset"
      | "tailwindBuilds"
      | "tailwindCandidatesSubmitted"
      | "tailwindCompilerRebuilds"
      | "lightningPasses"
      | "styleEvidenceUnitsRecomputed"
    >
  >,
): DerivationWorkReport {
  const increment = report.mode === "cold" ? coldWork(report.coldReason, style) : warmWork(style);
  return mergeColdDerivationWork(report, increment);
}

function asWarm(cold: DerivationWorkReport): DerivationWorkReport {
  const { mode: _mode, ...rest } = cold;
  const { coldReason: _coldReason, ...counts } = rest as typeof rest & {
    readonly coldReason?: ColdReason;
  };
  return Object.freeze({ ...counts, mode: "warm" });
}

function coldWork(
  reason: ColdReason,
  input?: Partial<Omit<DerivationWorkCounts, "phaseDurationsMs">>,
): DerivationWorkReport {
  return work({ mode: "cold", coldReason: reason }, input);
}

function warmWork(
  input?: Partial<Omit<DerivationWorkCounts, "phaseDurationsMs">>,
): DerivationWorkReport {
  return work({ mode: "warm" }, input);
}

function addSupplementalWork(
  report: DerivationWorkReport,
  counts: Partial<Omit<DerivationWorkCounts, "phaseDurationsMs">>,
): DerivationWorkReport {
  const increment = report.mode === "cold" ? coldWork(report.coldReason, counts) : warmWork(counts);
  return mergeColdDerivationWork(report, increment);
}

export type StableCaptureWork = {
  -readonly [Key in keyof DerivationWorkCounts["stableCapture"]]: number;
};

/** @internal Exact operation counters for canonical saved-workspace input. */
export function emptyStableCaptureWork(): StableCaptureWork {
  return {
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
  };
}

/** @internal Apply one canonical saved-workspace operation to its owning counters. */
export function observeStableCapture(
  counts: StableCaptureWork,
  operation: SavedWorkspaceRevisionOperationV2,
): void {
  if (operation.kind === "capture-index-operation") {
    counts[operation.operation] += 1;
    return;
  }
  const key = (
    {
      "capture-source-enumerated": "sourceUnitsEnumerated",
      "capture-asset-enumerated": "assetUnitsEnumerated",
      "capture-source-copied": "sourceUnitsCopied",
      "capture-asset-copied": "assetUnitsCopied",
      "capture-source-canonicalized": "sourceUnitsCanonicalized",
      "capture-asset-canonicalized": "assetUnitsCanonicalized",
      "capture-source-hashed": "sourceUnitsHashed",
      "capture-asset-hashed": "assetUnitsHashed",
      "capture-source-sort-compared": "sourceSortComparisons",
      "capture-asset-sort-compared": "assetSortComparisons",
      "capture-root-source-read": "rootSourceUnitsRead",
      "capture-root-asset-read": "rootAssetUnitsRead",
      "capture-root-hashed": "rootHashes",
      "capture-root-authority-transition-read": "rootAuthorityTransitionsRead",
    } as const
  )[operation.kind];
  counts[key] += 1;
}

type AcknowledgedAuditWork = {
  -readonly [Key in keyof DerivationWorkCounts["acknowledgedBasisAudit"]]: number;
};

function emptyAcknowledgedAuditWork(): AcknowledgedAuditWork {
  return {
    ...emptySourceViewWork(),
    identityComparisons: 0,
    sourceUnitsEnumerated: 0,
    assetUnitsEnumerated: 0,
    sourceUnitsCompared: 0,
    assetUnitsCompared: 0,
    sourceUnitsHashed: 0,
  };
}

function observeAcknowledgedAudit(
  counts: AcknowledgedAuditWork,
  operation: Parameters<typeof acknowledgedFactsAgree>[2] extends
    | ((operation: infer Operation) => void)
    | undefined
    ? Operation
    : never,
): void {
  const key = (
    {
      "identity-compared": "identityComparisons",
      "source-enumerated": "sourceUnitsEnumerated",
      "asset-enumerated": "assetUnitsEnumerated",
      "source-compared": "sourceUnitsCompared",
      "asset-compared": "assetUnitsCompared",
      "source-hashed": "sourceUnitsHashed",
      "source-view-read": "sourceViewReads",
      "source-view-row-read": "sourceViewRowsRead",
      "source-view-index-read": "sourceViewIndexReads",
      "source-view-path-compare": "sourceViewPathComparisons",
      "source-view-sort-compare": "sourceViewSortComparisons",
    } as const
  )[operation.kind];
  counts[key] += 1;
}

interface DerivationProgress {
  contentProjection: DerivationWorkCounts["contentProjection"];
  resolution: ResolutionWork;
  changedSourceUnits: number;
  changedAssetUnits: number;
  parsedSourceUnits: number;
  affectedSourceUnits: number;
  normalizedLeavesWritten: number;
  normalizedTreeNodesWritten: number;
  queryUseSiteRowsHashed?: number;
  routerActionUseSiteRowsHashed?: number;
  readSetTreeNodesRead?: number;
  readSetTreeNodesWritten?: number;
  declarationSummaryUnits: number;
  legacyDerivedUnitsProjected: number;
  correspondenceInventoryUnitsScanned: number;
  semanticInventories?: SemanticInventoryWork;
  affectedSubjects: number;
  wholeProjectAffected: boolean;
  readonly phaseDurationsMs: Record<DerivationPhase, number>;
}

class ColdDerivationFailure extends Error {
  constructor(
    readonly cause: unknown,
    readonly work: DerivationWorkReport,
  ) {
    super(cause instanceof Error ? cause.message : "cold derivation failed");
    this.name = "ColdDerivationFailure";
  }
}

class ColdInputFailure extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : "malformed preparation input");
    this.name = "ColdInputFailure";
  }
}

function derivationReport(mode: WorkMode, progress: DerivationProgress) {
  return work(
    mode,
    {
      contentProjection: progress.contentProjection,
      resolution: progress.resolution,
      changedSourceUnits: progress.changedSourceUnits,
      changedAssetUnits: progress.changedAssetUnits,
      parsedSourceUnits: progress.parsedSourceUnits,
      affectedSourceUnits: progress.affectedSourceUnits,
      normalizedLeavesWritten: progress.normalizedLeavesWritten,
      normalizedTreeNodesWritten: progress.normalizedTreeNodesWritten,
      queryUseSiteRowsHashed: progress.queryUseSiteRowsHashed ?? 0,
      routerActionUseSiteRowsHashed: progress.routerActionUseSiteRowsHashed ?? 0,
      readSetTreeNodesRead: progress.readSetTreeNodesRead ?? 0,
      readSetTreeNodesWritten: progress.readSetTreeNodesWritten ?? 0,
      declarationSummaryUnits: progress.declarationSummaryUnits,
      legacyDerivedUnitsProjected: progress.legacyDerivedUnitsProjected,
      correspondenceInventoryUnitsScanned: progress.correspondenceInventoryUnitsScanned,
      semanticInventories: progress.semanticInventories,
      affectedSubjects: progress.affectedSubjects,
      candidateSourceUnitsScanned: 0,
      wholeProjectAffected: progress.wholeProjectAffected,
    },
    progress.phaseDurationsMs,
  );
}

/** A warm successor's bounded parse hit an invariant failure; the successor derives cold instead. */
class WarmDerivationDecline extends Error {
  constructor(cause: unknown) {
    super("warm derivation declines to cold derivation", { cause });
    this.name = "WarmDerivationDecline";
  }
}

/**
 * An uncoded invariant failure (KST_INTERNAL_FAULT when reported): a plain `Error` or `TypeError`, not a coded
 * refusal and not a control signal such as `AuthoringRepairsRequiredV1`.
 */
function invariantFailureV1(error: unknown): boolean {
  const cause = failureCause(error);
  return (
    cause instanceof Error &&
    (cause.constructor === Error || cause.constructor === TypeError) &&
    errorDiagnostic(error).fault === "system"
  );
}

export function failureCause(error: unknown): unknown {
  return error instanceof ColdDerivationFailure || error instanceof ColdInputFailure
    ? error.cause
    : error;
}

function failureWork(error: unknown, fallback: DerivationWorkReport): DerivationWorkReport {
  return error instanceof ColdDerivationFailure ? error.work : fallback;
}

function digest(domain: string, value: unknown): `b3:${string}` {
  return semanticFactDigestV1(domain, value);
}

/**
 * Package-private canonical identity shared by production preparation and its cold oracle. An asset
 * change commits to its asset by content id, not by its bytes.
 */
function coldProjectChangeIdV1(change: ReturnType<typeof canonicalProjectChange>): `b3:${string}` {
  if (change.kind !== "asset-change") return digest("project-change", change);
  return digest("project-change", {
    basis: change.basis,
    kind: change.kind,
    version: change.version,
    path: change.path,
    contentId: projectAssetContentIdV1(change.bytes),
  });
}

interface ReadSetPathNodeV1 {
  readonly id: `b3:${string}`;
  readonly value: `b3:${string}` | null;
  readonly children: ReadonlyMap<string, ReadSetPathNodeV1>;
}

function updateReadSetPath(
  before: ReadSetPathNodeV1 | undefined,
  segments: readonly string[],
  value: `b3:${string}` | null,
  work: { read: number; written: number },
  offset = 0,
): ReadSetPathNodeV1 | undefined {
  if (before !== undefined) work.read += 1;
  const children = new Map(before?.children);
  let own = before?.value ?? null;
  if (offset === segments.length) own = value;
  else {
    const segment = segments[offset]!;
    const child = updateReadSetPath(children.get(segment), segments, value, work, offset + 1);
    if (child === undefined) children.delete(segment);
    else children.set(segment, child);
  }
  if (own === null && children.size === 0) return undefined;
  const ordered = [...children].sort(([left], [right]) => canonicalBytewiseCompare(left, right));
  work.written += 1;
  return Object.freeze({
    id: digest("read-set-path-v1", {
      value: own,
      children: ordered.map(([segment, child]) => [segment, child.id]),
    }),
    value: own,
    children: new Map(ordered),
  });
}

// Two hashed nibbles spread paths over 256 buckets, so sibling work stays near
// paths/256 even for a source directory with arbitrarily many unrelated modules; the path
// itself is the leaf key. A full-width nibble key would hold one single-child chain of
// thirty nodes per path.
function readSetPath(path: string): readonly string[] {
  const hash = hashCanonicalId("b3:", UTF8.encode(path));
  return [hash[3]!, hash[4]!, path];
}

const RETAINED_READ_SET = new WeakMap<ColdFactSnapshot, ReadSetPathNodeV1 | undefined>();

function readSetTree(
  files: readonly { readonly path: string }[],
  resolutionsValue: readonly ColdResolutionFact[],
  dependenciesValue: readonly ColdDependencyEdge[],
  work: { read: number; written: number },
): ReadSetPathNodeV1 | undefined {
  let tree: ReadSetPathNodeV1 | undefined;
  for (const file of files) {
    tree = updateReadSetPath(
      tree,
      readSetPath(file.path),
      digest("read-set-owner-v1", {
        path: file.path,
        resolutions: resolutionsValue.filter((row) => row.sourcePath === file.path),
        dependencies: dependenciesValue.filter((row) => row.from === file.path),
      }),
      work,
    );
  }
  return tree;
}

function readSetRoot(tree: ReadSetPathNodeV1 | undefined): `b3:${string}` {
  return digest("read-set-radix-v1", tree?.id ?? null);
}

function impactReportRoot(
  normalizedProjectRevisionId: string,
  changedSeedRoot: string,
  affectedClosureRoot: string,
  relevantGaps: readonly PreparedProjectAdmissionImpactGapFactV1[],
): `b3:${string}` {
  return digest("impact-report-v2", {
    normalizedProjectRevisionId,
    changedSeedRoot,
    affectedClosureRoot,
    relevantGaps,
  });
}

function observeImpactGapAsResolution(
  observe: ResolutionWorkObserver,
): ProjectAdmissionImpactGapObservationV1 {
  return (operation) =>
    observe(
      operation === "path-index-read"
        ? "resolutionQueryRosterReads"
        : operation === "resolution-row-read"
          ? "resolutionQueriesRead"
          : "resolutionFactHashes",
    );
}

function projectFactId(
  derivationContextId: string,
  sourceManifestId: string,
  assetManifestId: string,
  normalizedProjectRevisionId: string,
  roots: ColdFactSnapshot["roots"],
): `b3:${string}` {
  return digest("cold-project-facts-v2", {
    derivationContextId,
    sourceManifestId,
    assetManifestId,
    normalizedProjectRevisionId,
    roots,
  });
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  // An indexed loop: `every` calls its callback once per byte.
  for (let index = 0; index < left.byteLength; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}

function ownedObservationProof(
  value: Readonly<{ readonly adapter: string; readonly cursor: string }>,
) {
  if (
    typeof value.adapter !== "string" ||
    value.adapter.length === 0 ||
    typeof value.cursor !== "string" ||
    value.cursor.length === 0 ||
    Reflect.ownKeys(value).length !== 2
  )
    throw new ColdInputFailure(new TypeError("source observation proof is malformed"));
  return Object.freeze({ adapter: value.adapter, cursor: value.cursor });
}

// Values that are deeply frozen and so shared as they are: parsed JSON this process owns, and the
// frozen copies `deeplyImmutable` returns.
const IMMUTABLE_ANALYSIS_JSON = new WeakSet<object>();

/**
 * Freeze `value` and every nested value in place and mark them shareable. `value` must be freshly
 * parsed JSON this process owns, with no other holder.
 */
function freezeParsedAnalysisJson<T>(value: T): T {
  const freeze = (entry: unknown): void => {
    // A marked value is already deeply frozen; parsed parts share repeated values.
    if (entry === null || typeof entry !== "object" || IMMUTABLE_ANALYSIS_JSON.has(entry)) return;
    for (const child of Object.values(entry)) freeze(child);
    Object.freeze(entry);
    IMMUTABLE_ANALYSIS_JSON.add(entry);
  };
  freeze(value);
  return value;
}

function parseImmutableAnalysisJson<T>(text: string): T {
  return freezeParsedAnalysisJson(JSON.parse(text) as T);
}

/**
 * Copies of mutable bytes, and shared copies still being built, that `deeplyImmutable` has made. A
 * returned node is marked shareable only if none was made inside it: a copy of bytes cannot be
 * frozen, and a node reaching an unfinished copy is not yet complete.
 */
let unshareableCopies = 0;

function deeplyImmutable<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== "object") return value;
  const prior = seen.get(value as object);
  if (prior !== undefined) {
    if (!IMMUTABLE_ANALYSIS_JSON.has(prior as object)) unshareableCopies += 1;
    return prior as T;
  }
  // Issued NF nodes are frozen throughout; sharing them keeps identity and verified encodings.
  if (IMMUTABLE_ANALYSIS_JSON.has(value) || isIssuedContentAddressedNode(value)) return value;
  if (value instanceof Uint8Array) {
    workCount("authoring.deeply-immutable.copied.bytes");
    unshareableCopies += 1;
    return Uint8Array.from(value) as T;
  }
  const before = unshareableCopies;
  const share = <R extends object>(result: R): R => {
    if (unshareableCopies === before) IMMUTABLE_ANALYSIS_JSON.add(result);
    return result;
  };
  if (value instanceof Map) {
    workCount("authoring.deeply-immutable.copied.map");
    const retained = new Map<unknown, unknown>();
    const view: ReadonlyMap<unknown, unknown> = Object.freeze({
      get size() {
        return retained.size;
      },
      get: (key: unknown) => retained.get(key),
      has: (key: unknown) => retained.has(key),
      entries: () => retained.entries(),
      keys: () => retained.keys(),
      values: () => retained.values(),
      forEach: (
        callback: (entry: unknown, key: unknown, map: ReadonlyMap<unknown, unknown>) => void,
        thisArg?: unknown,
      ) => {
        retained.forEach((entry, key) => callback.call(thisArg, entry, key, view));
      },
      [Symbol.iterator]: () => retained[Symbol.iterator](),
    });
    seen.set(value, view);
    for (const [key, entry] of value) {
      retained.set(deeplyImmutable(key, seen), deeplyImmutable(entry, seen));
    }
    return share(view) as T;
  }
  if (value instanceof Set) {
    workCount("authoring.deeply-immutable.copied.set");
    const retained = new Set<unknown>();
    const view: ReadonlySet<unknown> = Object.freeze({
      get size() {
        return retained.size;
      },
      has: (entry: unknown) => retained.has(entry),
      entries: () => retained.entries(),
      keys: () => retained.keys(),
      values: () => retained.values(),
      forEach: (
        callback: (entry: unknown, key: unknown, set: ReadonlySet<unknown>) => void,
        thisArg?: unknown,
      ) => {
        retained.forEach((entry) => callback.call(thisArg, entry, entry, view));
      },
      [Symbol.iterator]: () => retained[Symbol.iterator](),
    });
    seen.set(value, view);
    for (const entry of value) retained.add(deeplyImmutable(entry, seen));
    return share(view) as T;
  }
  if (Array.isArray(value)) {
    workCount("authoring.deeply-immutable.copied.array");
    const output: unknown[] = [];
    seen.set(value, output);
    for (const entry of value) output.push(deeplyImmutable(entry, seen));
    return share(Object.freeze(output)) as T;
  }
  workCount("authoring.deeply-immutable.copied.object");
  const output = Object.create(Object.getPrototypeOf(value)) as Record<PropertyKey, unknown>;
  seen.set(value as object, output);
  for (const key of Reflect.ownKeys(value as object)) {
    const descriptor = Object.getOwnPropertyDescriptor(value as object, key)!;
    if ("value" in descriptor) descriptor.value = deeplyImmutable(descriptor.value, seen);
    Object.defineProperty(output, key, descriptor);
  }
  return share(Object.freeze(output)) as T;
}

function textSource(
  source: CompleteCanonicalProjectSourceV1,
  observeSourceUnit?: () => void,
): readonly {
  readonly path: string;
  readonly kind: "module" | "stylesheet";
  readonly text: string;
  readonly bytes: Uint8Array;
}[] {
  return Object.freeze(
    source.files.map((file) => {
      observeSourceUnit?.();
      return Object.freeze({
        path: file.path,
        kind: file.kind,
        text: UTF8_FATAL.decode(file.bytes),
        bytes: file.bytes,
      });
    }),
  );
}

function immutableDerivedProjectV1(
  project: DerivedProject,
): Pick<DerivedProject, "files" | "rewrites"> {
  const retained = deeplyImmutable({
    files: project.files,
    rewrites: project.rewrites,
  });
  for (let index = 0; index < project.files.length; index += 1) {
    transferNormalizedSourceFileForDerivedV1(project.files[index]!, retained.files[index]!);
  }
  return retained;
}

function mergeProjectRewrites(
  before: readonly ProjectRewrite[],
  replacement: readonly ProjectRewrite[],
  changedPaths: readonly string[],
): readonly ProjectRewrite[] {
  const changed = new Set(changedPaths);
  const key = (row: ProjectRewrite): string =>
    row.kind === "attribute-alias"
      ? `${row.path}\0${row.rule}`
      : `${row.path}\0${row.rule}\0${row.binding.specifier}\0${row.binding.imported}\0${row.binding.local}`;
  return Object.freeze(
    [
      ...before.filter((row) => !changed.has(row.path)),
      ...replacement.filter((row) => changed.has(row.path)),
    ].sort((left, right) => canonicalBytewiseCompare(key(left), key(right))),
  );
}

function sourceMap(
  source: CompleteCanonicalProjectSourceV1,
): Map<string, CompleteCanonicalProjectSourceV1["files"][number]> {
  return new Map(source.files.map((file) => [file.path, file]));
}

function diagnostic(reason: string, fault: "user" | "system" = "system"): ColdFactDiagnostic {
  const base = authoringSystemFaultDiagnostic(reason);
  if (fault === "system")
    return Object.freeze({
      code: base.code,
      fault: base.fault,
      message: base.message,
      repair: Object.freeze({
        id: base.repair?.id ?? "report-system-fault",
        params: Object.freeze(base.repair?.params ?? { reason }),
      }),
    });
  return Object.freeze({
    code: "KST_PROJECT_CHANGE_INVALID",
    fault: "user",
    message: `project change cannot be prepared: ${reason}`,
    repair: Object.freeze({
      id: "fix-project-change",
      params: Object.freeze({ reason }),
    }),
  });
}

function rootMismatch(label: string): ColdFactDiagnostic {
  return diagnostic(`${label} does not match durable accepted history`);
}

function errorDiagnostic(error: unknown): ColdFactDiagnostic {
  if (error instanceof ColdInputFailure) return diagnostic(error.message, "user");
  const cause = failureCause(error);
  if (cause !== null && typeof cause === "object") {
    const row = cause as Partial<ColdFactDiagnostic>;
    if (
      typeof row.code === "string" &&
      (row.fault === "user" || row.fault === "system") &&
      typeof row.message === "string" &&
      row.repair !== undefined &&
      typeof row.repair.id === "string"
    ) {
      return Object.freeze({
        code: row.code,
        fault: row.fault,
        message: row.message,
        repair: Object.freeze({
          id: row.repair.id,
          params: Object.freeze({ ...row.repair.params }),
        }),
      });
    }
  }
  return diagnostic(cause instanceof Error ? cause.message : "unknown preparation failure");
}

function assetPopulation(
  completeValue: CompleteCanonicalProjectAssetsV1,
  sourcePaths: readonly string[],
  observe: (key: keyof DerivationWorkCounts["contentProjection"]) => void = () => {},
) {
  const complete = observeByteCopies(
    () => observe("assetSavedUnitsCopied"),
    () => canonicalCompleteProjectAssetsV1(completeValue, sourcePaths, observe),
  );
  const saved = observeByteCopies(
    () => observe("assetSavedUnitsCopied"),
    () =>
      observeProjectAssetHashing(
        () => observe("assetUnitsHashed"),
        () =>
          Object.freeze(
            complete.assets.map((asset) => {
              observe("assetUnitsEnumerated");
              const result = savedProjectAssetV1(asset.path, asset.bytes);
              observe("assetUnitsCanonicalized");
              return result;
            }),
          ),
      ),
  );
  const tree = buildProjectAssetTreeV1(saved, () => observe("assetTreeNodesWritten"));
  const manifest = projectAssetManifestV1({
    revision: 1,
    assetCount: saved.length,
    totalByteLength:
      tree.root === null
        ? 0
        : tree.root.kind === "leaf"
          ? tree.root.byteLength
          : tree.root.totalByteLength,
    root: tree.root === null ? null : projectAssetRootIdV1(tree.root),
  });
  const result = Object.freeze({
    complete,
    saved,
    manifest,
    root: tree.root,
    nodes: tree.nodes,
  });
  ASSET_TREE_STATE.set(result, {
    resolve: assetTreeResolver(new Map(tree.nodes.map((node) => [node.id, node])), undefined),
  });
  return result;
}

/**
 * Built outside the derivation so the resolver retained with the accepted assets closes over its
 * node index only, not the derivation's observer and inputs.
 */
function assetTreeResolver(
  index: ReadonlyMap<AssetTreeNodeV1["id"], AssetTreeNodeV1>,
  prior: ((id: AssetTreeNodeV1["id"]) => AssetTreeNodeV1) | undefined,
): (id: AssetTreeNodeV1["id"]) => AssetTreeNodeV1 {
  return (id) => {
    const node = index.get(id) ?? prior?.(id);
    if (node === undefined) throw new TypeError(`asset tree node missing ${id}`);
    return node;
  };
}

function retainedAssetPopulation(
  value: Omit<ColdFactSnapshot["assets"], "nodes">,
  resolve: (id: AssetTreeNodeV1["id"]) => AssetTreeNodeV1,
): ColdFactSnapshot["assets"] {
  let nodes: readonly AssetTreeNodeV1[] | undefined;
  const result = {
    ...value,
    get nodes() {
      return (nodes ??= assetTreeClosure(value.root, resolve));
    },
  };
  ASSET_TREE_STATE.set(result, { resolve });
  return Object.freeze(result);
}

type AssetTreeNodeV1 = ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1;
const ASSET_TREE_STATE = new WeakMap<
  object,
  {
    readonly resolve: (id: AssetTreeNodeV1["id"]) => AssetTreeNodeV1;
  }
>();

function assetTreeClosure(
  root: AssetTreeNodeV1 | null,
  resolve: (id: AssetTreeNodeV1["id"]) => AssetTreeNodeV1,
): readonly AssetTreeNodeV1[] {
  if (root === null) return Object.freeze([]);
  const found = new Map<string, AssetTreeNodeV1>();
  const visit = (node: AssetTreeNodeV1): void => {
    if (found.has(node.id)) return;
    found.set(node.id, node);
    if (node.kind === "branch") {
      for (const child of node.children) visit(resolve(child.nodeId));
    }
  };
  visit(root);
  return Object.freeze(
    [...found.values()].sort((left, right) => canonicalBytewiseCompare(left.id, right.id)),
  );
}

function incrementalAssetPopulation(
  before: ColdFactSnapshot["assets"],
  completeValue: CompleteCanonicalProjectAssetsV1,
  changedPaths: readonly string[],
  observe: (key: keyof DerivationWorkCounts["contentProjection"]) => void = () => {},
) {
  let assetsHashed = 0;
  let treeNodesWritten = 0;
  const savedMutations = changedPaths.map((path) => {
    const asset = findSortedPath(completeValue.assets, path);
    const after =
      asset === undefined
        ? null
        : observeByteCopies(
            () => observe("assetSavedUnitsCopied"),
            () =>
              observeProjectAssetHashing(
                () => {
                  assetsHashed += 1;
                  observe("assetUnitsHashed");
                },
                () => {
                  const result = savedProjectAssetV1(asset.path, asset.bytes);
                  observe("assetUnitsCanonicalized");
                  return result;
                },
              ),
          );
    return Object.freeze({ key: path, after });
  });
  const saved = persistentSortedArray(before.saved, savedMutations, (asset) => asset.path);
  const priorState = ASSET_TREE_STATE.get(before);
  if (priorState === undefined) throw new TypeError("retained asset tree index is unavailable");
  const updated = updateProjectAssetTreeV1(
    before.root,
    priorState.resolve,
    savedMutations.map(({ key: path, after: asset }) => {
      return Object.freeze({
        path,
        after:
          asset === null
            ? null
            : Object.freeze({
                path: asset.path,
                contentId: asset.contentId,
                byteLength: asset.byteLength,
                mimeType: asset.mimeType,
              }),
      });
    }),
    () => observe("assetTreeNodesRead"),
    () => {
      treeNodesWritten += 1;
      observe("assetTreeNodesWritten");
    },
  );
  const manifest = projectAssetManifestV1({
    revision: 1,
    assetCount:
      updated.root === null ? 0 : updated.root.kind === "leaf" ? 1 : updated.root.assetCount,
    totalByteLength:
      updated.root === null
        ? 0
        : updated.root.kind === "leaf"
          ? updated.root.byteLength
          : updated.root.totalByteLength,
    root: updated.root === null ? null : projectAssetRootIdV1(updated.root),
  });
  const resolve = assetTreeResolver(
    new Map(updated.changedNodes.map((node) => [node.id, node])),
    priorState.resolve,
  );
  return Object.freeze({
    assets: retainedAssetPopulation(
      { complete: completeValue, saved, manifest, root: updated.root },
      resolve,
    ),
    assetsHashed,
    treeNodesRead: updated.nodesRead,
    treeNodesWritten,
  });
}

/**
 * Every name module `module` exports, from its NF statements: exported declarations (types
 * included), `default`, and re-exported bindings of either mode (`export { type T, x } from`).
 */
function semanticUnitExportNames(unit: SemanticProjectUnitFactsV1 | undefined): readonly string[] {
  return unit === undefined
    ? Object.freeze([])
    : sortedUniqueNames(unit.declarations.flatMap((row) => (row.exported ? [row.name] : [])));
}

function exportNamesForOwner(
  module: NormNode | undefined,
  unit: SemanticProjectUnitFactsV1 | undefined,
): readonly string[] {
  return sortedUniqueNames([
    ...exportNamesFor(module),
    ...(unit?.normalizedLeaf.kind === "module" ? unit.normalizedLeaf.exports : []),
    ...semanticUnitExportNames(unit),
  ]);
}

/**
 * Each unit's public contract id, issued with the unit from its module's NF
 * (`publicContractIdForModuleV1`) and carried by every copy of it.
 */
const PUBLIC_CONTRACT_IDS = new WeakMap<SemanticProjectUnitFactsV1, string>();

/** A unit copy with other derived fields keeps its source's authenticity and contract id. */
/**
 * `unit` with `fields` replaced; its lazily encoded `bytes` are still read from `unit`. The getter
 * is written here and not at the call site: a getter written inside a successor derivation shares
 * that function's closure scope, so every unit it produced kept the previous revision's facts,
 * whose units kept the revision before.
 */
function semanticUnitWithV1<U extends { readonly bytes: Uint8Array }>(
  unit: U,
  fields: Partial<U>,
): U {
  return Object.freeze({
    ...unit,
    get bytes() {
      return unit.bytes;
    },
    ...fields,
  });
}

function carrySemanticUnitIdentityV1(
  from: SemanticProjectUnitFactsV1,
  to: SemanticProjectUnitFactsV1,
): void {
  if (AUTHENTIC_SEMANTIC_UNITS_V1.has(from)) AUTHENTIC_SEMANTIC_UNITS_V1.add(to);
  const id = PUBLIC_CONTRACT_IDS.get(from);
  if (id !== undefined) PUBLIC_CONTRACT_IDS.set(to, id);
}

function publicContractIdForUnit(
  unit: SemanticProjectUnitFactsV1,
  observe: ResolutionWorkObserver = () => {},
): string {
  const cached = PUBLIC_CONTRACT_IDS.get(unit);
  if (cached !== undefined) return cached;
  if (unit.unitKind !== "stylesheet") {
    throw new TypeError(`semantic unit ${JSON.stringify(unit.path)} carries no public contract id`);
  }
  const id = resolutionTargetIdentityV1(
    {
      path: unit.path,
      kind: "stylesheet",
      exports: Object.freeze([]),
      publicSummaries: Object.freeze([]),
      moduleAtoms: Object.freeze([]),
    },
    observe,
  );
  PUBLIC_CONTRACT_IDS.set(unit, id);
  return id;
}

/** Complete cold closure oracle, intentionally independent from the warm scheduler. */
export function coldAffectedClosureOracleV1(
  changed: readonly string[],
  edges: readonly ColdDependencyEdge[],
): readonly string[] {
  const affected = new Set(changed);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const edge of edges) {
      if (affected.has(edge.to) && !affected.has(edge.from)) {
        affected.add(edge.from);
        expanded = true;
      }
    }
  }
  return Object.freeze([...affected].sort(canonicalBytewiseCompare));
}

/** The binding locals of an `export { … } from` re-export; empty for any other node. */
function reExportBindings(
  node: NormNode,
  member: (node: SplitNodeOf<"ImportDecl">, index: number) => string,
): readonly string[] {
  // NamespaceImportDecl cannot reach here (a namespace import is never re-exported).
  if (!ImportDecl.is(node) || node.exported !== true) return [];
  return Array.from({ length: ImportDecl.bindingCount(node) }, (_, index) => member(node, index));
}

/**
 * The leaf rows of a module's imports: each value binding of a non-exported import statement with
 * its target as the statement names it (`exactImportSpecifier`) and that target's identity. Rows
 * read the module's own nodes only: routing through re-exports is derived from the re-exporting
 * modules' own leaves, and no row depends on which `.ts`/`.tsx` twins exist. A binding cold
 * derivation retained unresolved names no identity.
 */
function moduleImports(
  file: DerivedProject["files"][number],
  targetIdOf: (path: string) => string,
  /** The admission configuration selects file pages: the generated-module domain answers. */
  generatedModules: boolean,
): readonly DerivedImportBindingV1[] {
  const unresolved = unresolvedImportLocalsV1(normalizedSourceFileForDerivedV1(file));
  const rows: DerivedImportBindingV1[] = [];
  const add = (target: ImportTargetV1, local: string, imported: string): void => {
    const specifier = exactImportSpecifier(target, file.path);
    const generated =
      target.kind === "package" &&
      generatedModules &&
      isFileRouteGeneratedModuleSpecifierV1(specifier);
    const kind: DerivedImportBindingV1["resolution"]["kind"] =
      target.kind !== "package"
        ? "project-module"
        : generated
          ? "generated-module"
          : specifier.startsWith("@karst/")
            ? "reserved-capability"
            : "installed-module";
    const targetId = generated
      ? fileRouteGeneratedModuleTargetIdV1(specifier)
      : target.kind === "package"
        ? specifier
        : target.kind === "unresolved" || unresolved.has(local)
          ? `unresolved:${specifier}`
          : targetIdOf(target.target);
    rows.push(
      Object.freeze({ local, imported, specifier, resolution: Object.freeze({ kind, targetId }) }),
    );
  };
  for (const statement of moduleStatements(file.module.nf)) {
    if (statement.exported === true) continue;
    if (ImportDecl.is(statement)) {
      const target = importTargetOf(statement)!;
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (ImportDecl.bindingMode(statement, index) !== "value") continue;
        add(
          target,
          ImportDecl.bindingLocal(statement, index),
          ImportDecl.bindingImported(statement, index),
        );
      }
    } else if (
      NamespaceImportDecl.is(statement) &&
      NamespaceImportDecl.mode(statement) === "value"
    ) {
      add(importTargetOf(statement)!, NamespaceImportDecl.local(statement), "*");
    }
  }
  return Object.freeze(rows.sort(compareDerivedImportBindingsV1));
}

interface NormalizedTreeState {
  readonly root: NormalizedTreeNodeV2 | null;
  readonly resolve: NormalizedTreeResolver;
  /** Successor layers `resolve` stacks over its nearest plain index. */
  readonly layers: number;
}
/** The layers of each publication `updateNormalizedPublication` registered; others have none. */
const NORMALIZED_TREE_LAYERS = new WeakMap<object, number>();
/**
 * A successor's resolver answers its changed nodes and defers the rest to its predecessor's, so
 * a lineage is copied into one index every `NORMALIZED_TREE_LAYER_LIMIT` successors: lookups stay
 * shallow and the nodes older revisions replaced are released.
 */
const NORMALIZED_TREE_LAYER_LIMIT = 16;

/**
 * The tree state of `prior`'s successor with root `root`. Its resolver closes over `prior` only
 * while the lineage is below the layer limit; at the limit `nodes` is the successor's closure and
 * the resolver indexes it.
 */
function successorNormalizedTreeState(
  prior: NormalizedTreeState,
  root: NormalizedTreeNodeV2 | null,
  changedNodes: readonly NormalizedTreeNodeV2[],
): NormalizedTreeState & { readonly nodes?: readonly NormalizedTreeNodeV2[] } {
  const installed = new Map(changedNodes.map((node) => [node.id, node]));
  const resolve: NormalizedTreeResolver = (id) => installed.get(id) ?? prior.resolve(id);
  if (prior.layers + 1 < NORMALIZED_TREE_LAYER_LIMIT)
    return { root, resolve, layers: prior.layers + 1 };
  const nodes = normalizedTreeClosure(root, resolve);
  return { root, resolve: indexedNormalizedTreeResolver(nodes), layers: 0, nodes };
}

function retainNormalizedTreeState<T extends NormalizedProjectPublicationV2>(
  publication: T,
  root: NormalizedTreeNodeV2 | null,
  nodes: readonly NormalizedTreeNodeV2[],
): T {
  return registerNormalizedPublicationTreeV1(publication, {
    root,
    resolve: indexedNormalizedTreeResolver(nodes),
  });
}

function normalizedTreeClosure(
  root: NormalizedTreeNodeV2 | null,
  resolve: (id: NormalizedTreeNodeV2["id"]) => NormalizedTreeNodeV2,
): readonly NormalizedTreeNodeV2[] {
  if (root === null) return Object.freeze([]);
  const found = new Map<string, NormalizedTreeNodeV2>();
  const visit = (node: NormalizedTreeNodeV2): void => {
    if (found.has(node.id)) return;
    found.set(node.id, node);
    if (node.kind === "branch") {
      for (const child of node.children) visit(resolve(child.nodeId));
    }
  };
  visit(root);
  return Object.freeze(
    [...found.values()].sort((left, right) => canonicalBytewiseCompare(left.id, right.id)),
  );
}

async function normalizedPublication(
  files: ReturnType<typeof textSource>,
  savedAssets: readonly SavedProjectAssetV1[],
  project: DerivedProject,
  context: ResolvedDerivationContextV1,
  parsedStylesheets: ReadonlyMap<string, ReturnType<typeof normalizeStylesheetSyntax>>,
  resolutionTargets: ReadonlyMap<string, string>,
): Promise<NormalizedProjectPublicationV2> {
  const leaves: NormalizedProjectLeafV2[] = [];
  // Material is keyed by id: files with equal normalized content share one row,
  // as accepted history stores and reloads it.
  const material = new Map<string, NormalizedProjectMaterialV2>();
  const projectFile = new Map(project.files.map((file) => [file.path, file]));
  const targetIds = new Map(resolutionTargets);
  const targetIdOf = (path: string): string => targetIds.get(path) ?? path;
  const stylesheetMaterial = new Map<
    string,
    { readonly id: `b3:${string}`; readonly bytes: Uint8Array }
  >();
  for (const file of files.filter((row) => row.kind === "stylesheet")) {
    const normalized = parsedStylesheets.get(file.path);
    if (normalized === undefined)
      throw new Error(`parsed stylesheet missing ${JSON.stringify(file.path)}`);
    if (!normalized.ok)
      throw new TypeError(normalized.diagnostics.map((row) => row.message).join("; "));
    const bytes = encodeRetainedStylesheet({
      canonicalCss: printStylesheetNF(normalized.value.nf),
      imports: Object.freeze([]),
    });
    const id = hashCanonicalId("b3:", bytes) as `b3:${string}`;
    stylesheetMaterial.set(file.path, { id, bytes });
    if (!targetIds.has(file.path)) targetIds.set(file.path, id);
  }
  for (const file of files) {
    if (file.kind === "module") {
      const derived = projectFile.get(file.path);
      if (derived === undefined)
        throw new Error(`derived module missing ${JSON.stringify(file.path)}`);
      leaves.push(
        Object.freeze({
          kind: "module",
          path: file.path,
          nfId: derived.module.nf.id as `b3:${string}`,
          imports: moduleImports(
            derived,
            targetIdOf,
            context.admissionConfiguration.routing?.pages === "files",
          ),
          exports: exportedNames(derived.module.nf),
        }),
      );
      if (!material.has(derived.module.nf.id)) {
        material.set(
          derived.module.nf.id,
          immutableMaterial(
            "module",
            derived.module.nf.id as `b3:${string}`,
            encodeRetainedNfModule(derived.module.nf),
          ),
        );
      }
    } else {
      const { id, bytes } = stylesheetMaterial.get(file.path)!;
      leaves.push(
        Object.freeze({
          kind: "stylesheet",
          path: file.path,
          normalizedId: id,
        }),
      );
      if (!material.has(id)) material.set(id, immutableMaterial("stylesheet", id, bytes));
    }
  }
  for (const asset of savedAssets) {
    leaves.push(
      Object.freeze({
        kind: "asset",
        path: asset.path,
        contentId: asset.contentId,
        byteLength: asset.byteLength,
        mimeType: asset.mimeType,
      }),
    );
  }
  const tree = buildNormalizedProjectTreeV2(leaves);
  const revision = normalizedProjectRevisionV2({
    revision: 2,
    normalizationRevision: context.parserCompiler.authorityId,
    identityCodecRevision: "normalized-project-persistent/3",
    leafCount: leaves.length,
    root: tree.root === null ? null : normalizedProjectRootIdV2(tree.root),
  });
  const publication = Object.freeze({
    revision,
    manifest: derivedProjectManifestV2(revision),
    material: Object.freeze(
      [...material.values()].sort((a, b) => canonicalBytewiseCompare(a.id, b.id)),
    ),
    nodes: Object.freeze(
      tree.nodes as readonly (NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2)[],
    ),
  });
  return retainNormalizedTreeState(publication, tree.root, publication.nodes);
}

function immutableMaterial(
  kind: NormalizedProjectMaterialV2["kind"],
  id: `b3:${string}`,
  input: Uint8Array,
): NormalizedProjectMaterialV2 {
  const owned = Uint8Array.from(input);
  return Object.freeze({
    kind,
    id,
    get bytes() {
      return Uint8Array.from(owned);
    },
  });
}

function semanticReuseKey(
  path: string,
  unitKind: SemanticUnitReuseKeyV1["unitKind"],
  contentId: string,
  context: ResolvedDerivationContextV1,
  resolvedDependencies: readonly string[] = Object.freeze([]),
): SemanticUnitReuseKeyV1 {
  return Object.freeze({
    revision: 1,
    path,
    unitKind,
    contentId,
    parserCompiler: context.parserCompiler.authorityId,
    catalogContracts: context.catalogContracts.authorityId,
    importResolution: context.importResolution.authorityId,
    correspondenceImpact: context.correspondenceImpact.authorityId,
    claimExtraction: context.claimExtraction.authorityId,
    authorityInputDerivation: context.authorityInputDerivation.authorityId,
    preparationAlgorithm: context.preparationAlgorithm.authorityId,
    resolvedDependencies: Object.freeze([...resolvedDependencies].sort(canonicalBytewiseCompare)),
    normalizedSchema: "normalized-project-persistent/3",
  });
}

function semanticReuseKeyId(key: SemanticUnitReuseKeyV1): string {
  return JSON.stringify(key);
}

function normalizedLeaves(
  normalized: NormalizedProjectPublicationV2,
): ReadonlyMap<string, NormalizedProjectLeafV2> {
  return new Map(
    normalized.nodes.flatMap((node) =>
      node.kind === "leaf" ? [[node.value.path, node.value] as const] : [],
    ),
  );
}

/**
 * One semantic unit over a private reference to its accepted bytes. Built in its own function so
 * the lazy `bytes` getter keeps `retainedBytes` alone. Written inside the derivation that makes
 * the unit, the getter shared that function's scope: each unit then kept the derivation's
 * intermediates and, through its observer, the previous revision's facts.
 */
function lazySemanticUnitV1(
  fields: Omit<SemanticProjectUnitFactsV1, "revision" | "bytes">,
  retainedBytes: Uint8Array,
): SemanticProjectUnitFactsV1 {
  return Object.freeze({
    revision: 1 as const,
    path: fields.path,
    unitKind: fields.unitKind,
    contentId: fields.contentId,
    byteLength: fields.byteLength,
    get bytes() {
      return Uint8Array.from(retainedBytes);
    },
    reuseKey: fields.reuseKey,
    normalizedLeaf: fields.normalizedLeaf,
    declarations: fields.declarations,
    resolutionFactIds: fields.resolutionFactIds,
    diagnosticFactIds: fields.diagnosticFactIds,
  });
}

function semanticProjectUnits(
  source: Awaited<ReturnType<typeof buildCanonicalProjectSource>>,
  assets: ReturnType<typeof assetPopulation>,
  project: FinalSemanticProjectV1,
  normalized: NormalizedProjectPublicationV2,
  resolutions: readonly ColdResolutionFact[],
  diagnostics: readonly ColdFactDiagnostic[],
  context: ResolvedDerivationContextV1,
  resolutionTargets: ReadonlyMap<string, string>,
  observeResolution: ResolutionWorkObserver,
  observeDeclarationSummary?: (path: string) => void,
): readonly SemanticProjectUnitFactsV1[] {
  const leaves = normalizedLeaves(normalized);
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const sourceLeaves = new Map(
    source.nodes.flatMap((node) => (node.nodeKind === "leaf" ? [[node.path, node] as const] : [])),
  );
  const units: SemanticProjectUnitFactsV1[] = [];
  for (const file of source.source.files) {
    const leaf = leaves.get(file.path);
    const sourceLeaf = sourceLeaves.get(file.path);
    const module = modules.get(file.path);
    if (
      leaf === undefined ||
      sourceLeaf === undefined ||
      (file.kind === "module" && module === undefined)
    ) {
      throw new TypeError(`semantic unit material missing ${JSON.stringify(file.path)}`);
    }
    const reuseKey = semanticReuseKey(
      file.path,
      file.kind,
      sourceLeaf.contentId,
      context,
      resolutions
        .filter((row) => row.sourcePath === file.path)
        .map(
          (row) =>
            `${row.specifier}\0${row.status}\0${row.targetId ?? ""}\0${row.candidates.join("\0")}`,
        ),
    );
    if (file.kind === "module") observeDeclarationSummary?.(file.path);
    const unit = lazySemanticUnitV1(
      {
        path: file.path,
        unitKind: file.kind,
        contentId: sourceLeaf.contentId,
        byteLength: sourceLeaf.byteLength,
        reuseKey,
        normalizedLeaf: leaf,
        declarations: module === undefined ? Object.freeze([]) : semanticDeclarationFactsV1(module),
        resolutionFactIds: Object.freeze(
          resolutions
            .filter((row) => row.sourcePath === file.path)
            .map((row) => {
              const id = digest("semantic-resolution-fact", row);
              observeResolution("resolutionFactHashes");
              return id;
            }),
        ),
        diagnosticFactIds: Object.freeze(
          diagnostics
            .filter((row) => row.message.includes(file.path))
            .map((row) => digest("semantic-diagnostic-fact", row)),
        ),
      },
      file.bytes,
    );
    AUTHENTIC_SEMANTIC_UNITS_V1.add(unit);
    const targetId = resolutionTargets.get(file.path);
    if (targetId === undefined)
      throw new TypeError(`semantic unit ${JSON.stringify(file.path)} has no public contract id`);
    PUBLIC_CONTRACT_IDS.set(unit, targetId);
    units.push(unit);
  }
  for (const asset of assets.saved) {
    const leaf = leaves.get(asset.path);
    if (leaf === undefined) {
      throw new TypeError(`semantic asset leaf missing ${JSON.stringify(asset.path)}`);
    }
    units.push(semanticAssetUnit(asset, leaf, context));
  }
  return Object.freeze(
    units.sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
  );
}

function semanticAssetUnit(
  asset: SavedProjectAssetV1,
  leaf: NormalizedProjectLeafV2,
  context: ResolvedDerivationContextV1,
): SemanticProjectUnitFactsV1 {
  if (leaf.kind !== "asset" || leaf.path !== asset.path) {
    throw new TypeError(`semantic asset leaf mismatch ${JSON.stringify(asset.path)}`);
  }
  const reuseKey = semanticReuseKey(asset.path, "asset", asset.contentId, context);
  const unit = lazySemanticUnitV1(
    {
      path: asset.path,
      unitKind: "asset",
      contentId: asset.contentId,
      byteLength: asset.byteLength,
      reuseKey,
      normalizedLeaf: leaf,
      declarations: Object.freeze([]),
      resolutionFactIds: Object.freeze([]),
      diagnosticFactIds: Object.freeze([]),
    },
    asset.bytes,
  );
  AUTHENTIC_SEMANTIC_UNITS_V1.add(unit);
  return unit;
}

function projectContentFactKey(
  sourceManifestId: string,
  assetManifestId: string,
  derivationContextId: string,
): string {
  return `${derivationContextId}\0${sourceManifestId}\0${assetManifestId}`;
}

function factContentKey(facts: ColdFactSnapshot): string {
  return projectContentFactKey(
    facts.source.manifest.manifestId,
    facts.assets.manifest.manifestId,
    facts.derivationContextId,
  );
}

function shareNormalizedPublication(
  before: NormalizedProjectPublicationV2,
  after: NormalizedProjectPublicationV2,
): NormalizedProjectPublicationV2 {
  const beforeNodes = new Map(before.nodes.map((node) => [node.id, node]));
  const beforeMaterial = new Map(before.material.map((row) => [`${row.kind}\0${row.id}`, row]));
  const nodes = Object.freeze(after.nodes.map((node) => beforeNodes.get(node.id) ?? node));
  const result = Object.freeze({
    revision: after.revision,
    manifest: after.manifest,
    nodes,
    material: Object.freeze(
      after.material.map((row) => beforeMaterial.get(`${row.kind}\0${row.id}`) ?? row),
    ),
  });
  const afterState = registeredNormalizedPublicationTreeV1(after);
  if (afterState === undefined) throw new TypeError("normalized tree index is unavailable");
  const nodeIndex = new Map(nodes.map((node) => [node.id, node]));
  const root =
    afterState.root === null ? null : (nodeIndex.get(afterState.root.id) ?? afterState.root);
  return retainNormalizedTreeState(result, root, nodes);
}

/**
 * Each unit equal to the predecessor's unit at its path is that unit. An equal reuse key does not
 * make the derived fields equal: an importer's key holds the public contract id of the module it
 * names, which a re-export keeps when the source behind it gains "use server", while the
 * importer's NF changes. So its NF leaf and fact rows are compared too; its declarations and
 * public contract id follow from its NF.
 */
function shareSemanticUnits(
  units: readonly SemanticProjectUnitFactsV1[],
  before: readonly SemanticProjectUnitFactsV1[],
): readonly SemanticProjectUnitFactsV1[] {
  const derivedId = (unit: SemanticProjectUnitFactsV1): string =>
    JSON.stringify([
      semanticReuseKeyId(unit.reuseKey),
      normalizedProjectTreeLeafV2(unit.normalizedLeaf).id,
      unit.resolutionFactIds,
      unit.diagnosticFactIds,
    ]);
  return Object.freeze(
    units.map((unit) => {
      const prior = findSortedPath(before, unit.path);
      return prior !== undefined &&
        isAuthenticSemanticProjectUnitFactsV1(prior) &&
        derivedId(prior) === derivedId(unit)
        ? prior
        : unit;
    }),
  );
}

function withSharedIncrementalFacts(
  facts: ColdFactSnapshot,
  before: ColdFactSnapshot,
): ColdFactSnapshot {
  const normalized = shareNormalizedPublication(before.normalized, facts.normalized);
  const semanticUnits = shareSemanticUnits(facts.semanticUnits, before.semanticUnits);
  const shared = Object.freeze({ ...facts, normalized, semanticUnits });
  const indexes = RETAINED_CONTENT_INDEXES.get(facts.semanticUnits);
  if (indexes !== undefined) RETAINED_CONTENT_INDEXES.set(semanticUnits, indexes);
  FACT_PATH_ROSTER.set(shared, FACT_PATH_ROSTER.get(facts)!);
  RETAINED_DEPENDENCIES.set(shared, retainedDependencies(facts));
  const invalidations = RETAINED_INVALIDATION_SCHEDULE.get(facts);
  if (invalidations !== undefined) RETAINED_INVALIDATION_SCHEDULE.set(shared, invalidations);
  copyRetainedResolution(facts, shared);
  copyRetainedCurrentOwnerFacts(facts, shared);
  RETAINED_READ_SET.set(shared, RETAINED_READ_SET.get(facts));
  const semanticInventories = RETAINED_SEMANTIC_INVENTORIES.get(facts);
  if (semanticInventories !== undefined) {
    RETAINED_SEMANTIC_INVENTORIES.set(shared, semanticInventories);
  }
  SELF_CORRESPONDENCE.set(shared, SELF_CORRESPONDENCE.get(facts)!);
  return shared;
}

function sortedPathIndex<T extends { readonly path: string }>(
  rows: readonly T[],
  path: string,
): { readonly index: number; readonly found: boolean } {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (canonicalBytewiseCompare(rows[middle]!.path, path) < 0) low = middle + 1;
    else high = middle;
  }
  return Object.freeze({ index: low, found: rows[low]?.path === path });
}

function pathRows<T extends { readonly path: string }>(
  rows: readonly T[],
  path: string,
): readonly T[] {
  const lazy = lazyRowsAtPathV1<T>(rows, path);
  if (lazy !== undefined) return lazy;
  const { index, found } = sortedPathIndex(rows, path);
  if (!found) return Object.freeze([]);
  let end = index + 1;
  while (rows[end]?.path === path) end += 1;
  return rows.slice(index, end);
}

export interface CurrentOwnerIndexedFactsV1 {
  readonly path: string;
  readonly source: Readonly<{ readonly path: string; readonly source: string }> | null;
  readonly file: FinalSemanticProjectV1["files"][number] | null;
  /** Exact producer-issued normalized file behind `file`. */
  readonly normalizedFile: NormFile | null;
  readonly exportedNames: readonly string[];
  /** Current exported name to its exact normalized declaration. */
  readonly exportDeclarations: ReadonlyMap<string, NormNode>;
  readonly resolutions: readonly ColdResolutionFact[];
  readonly queries: readonly ColdQueryUseSite[];
  readonly routerActions: readonly ColdRouterUseSite[];
  readonly diagnostics: readonly ColdFactDiagnostic[];
  /** The module's `/// <reference lib>` names, lowercase and sorted, from its `Module` atoms. */
  readonly libReferenceDirectives: readonly string[];
}

/** The `/// <reference lib>` names of a module, from its `Module` atoms (sorted, lowercase). */
function libReferencesOfModuleV1(module: NormNode): readonly string[] {
  if (!Module.is(module)) return Object.freeze([]);
  const names: string[] = [];
  for (let index = 0; index < Module.referenceCount(module); index += 1) {
    if (Module.referenceKind(module, index) === "lib")
      names.push(Module.referenceTarget(module, index));
  }
  return Object.freeze(names);
}

/**
 * Names a module re-exports with `export { name } from`. They have no
 * declaration in the module; an import of one is routed to the declaring module.
 */
function reExportedNamesV1(module: NormNode): ReadonlySet<string> {
  return new Set(
    moduleStatements(module).flatMap((node) => reExportBindings(node, ImportDecl.bindingImported)),
  );
}

function currentOwnerIndexedFacts(
  facts: ColdFactSnapshot,
  path: string,
): CurrentOwnerIndexedFactsV1 | undefined {
  const unit = findSortedPath(facts.semanticUnits, path);
  if (unit === undefined || unit.unitKind === "asset") return undefined;
  const file = findSortedPath(facts.derived.files, path) ?? null;
  const normalizedFile = file === null ? null : normalizedSourceFileForDerivedV1(file);
  const exportDeclarations = new Map<string, NormNode>();
  const currentExportedNames = sortedUniqueNames([
    ...exportNamesFor(normalizedFile?.nf),
    ...(unit.normalizedLeaf.kind === "module" ? unit.normalizedLeaf.exports : []),
    ...(normalizedFile === null
      ? []
      : moduleStatements(normalizedFile.nf).flatMap((node) => {
          const name = node.exported === true ? typeDeclarationName(node) : undefined;
          return name === undefined ? [] : [name];
        })),
  ]);
  if (normalizedFile !== null && unit.normalizedLeaf.kind === "module") {
    const reExported = reExportedNamesV1(normalizedFile.nf);
    for (const authored of currentExportedNames) {
      if (reExported.has(authored)) continue;
      const declaration = moduleStatements(normalizedFile.nf).find((node) =>
        authored === "default"
          ? node.defaultExport === true
          : node.exported === true &&
            (declarationLocalNames(node).includes(authored) ||
              typeDeclarationName(node) === authored),
      );
      if (declaration === undefined) {
        throw new TypeError(
          `current normalized export ${JSON.stringify(path)}#${JSON.stringify(authored)} has no declaration`,
        );
      }
      exportDeclarations.set(authored, declaration);
    }
  }
  return Object.freeze({
    path,
    source:
      unit.unitKind === "module"
        ? Object.freeze({ path, source: UTF8_FATAL.decode(unit.bytes) })
        : null,
    file,
    normalizedFile,
    exportedNames: unit.normalizedLeaf.kind === "module" ? currentExportedNames : Object.freeze([]),
    exportDeclarations,
    resolutions: resolutionRowsAtPathV1(facts.resolutions, path),
    queries: pathRows(facts.queries, path),
    routerActions: pathRows(facts.routerActions, path),
    diagnostics: diagnosticRowsAtPath(facts.diagnostics, path),
    libReferenceDirectives:
      normalizedFile === null ? Object.freeze([]) : libReferencesOfModuleV1(normalizedFile.nf),
  });
}

function buildCurrentOwnerFactIndex(
  facts: ColdFactSnapshot,
  paths: readonly string[],
): ReadonlyMap<string, CurrentOwnerIndexedFactsV1> {
  return new Map(
    paths.flatMap((path) => {
      const value = currentOwnerIndexedFacts(facts, path);
      return value === undefined ? [] : [[path, value] as const];
    }),
  );
}

function updateCurrentOwnerFactIndex(
  before: ReadonlyMap<string, CurrentOwnerIndexedFactsV1>,
  facts: ColdFactSnapshot,
  paths: readonly string[],
): ReadonlyMap<string, CurrentOwnerIndexedFactsV1> {
  return persistentMap(
    before,
    new Map(paths.map((path) => [path, currentOwnerIndexedFacts(facts, path) ?? null])),
  );
}

function copyRetainedCurrentOwnerFacts(from: ColdFactSnapshot, to: ColdFactSnapshot): void {
  const retained = RETAINED_CURRENT_OWNER_FACTS.get(from);
  if (retained !== undefined) RETAINED_CURRENT_OWNER_FACTS.set(to, retained);
  const markers = RETAINED_CATALOG_INSTANCE_MARKERS.get(from);
  if (markers !== undefined) RETAINED_CATALOG_INSTANCE_MARKERS.set(to, markers);
  const routes = RETAINED_FILE_ROUTE_INVENTORY.get(from);
  if (routes !== undefined) RETAINED_FILE_ROUTE_INVENTORY.set(to, routes);
  const serverOnly = RETAINED_SERVER_ONLY_MODULES.get(from);
  if (serverOnly !== undefined) RETAINED_SERVER_ONLY_MODULES.set(to, serverOnly);
}

/** Exact current semantic producer facts from the retained owner-addressed view. */
export function retainedCurrentOwnerFactsV1(
  facts: ColdFactSnapshot,
  path: string,
  observe: (path: string) => void = () => {},
): CurrentOwnerIndexedFactsV1 | undefined {
  const retained = RETAINED_CURRENT_OWNER_FACTS.get(facts);
  if (retained === undefined)
    throw new TypeError("retained current-owner fact index is unavailable");
  observe(path);
  return retained.get(path);
}

function changedResolutionOwners(
  before: readonly ColdResolutionFact[],
  after: readonly ColdResolutionFact[],
): readonly string[] {
  const beforeByKey = new Map(before.map((row) => [resolutionQueryKey(row), row]));
  const afterByKey = new Map(after.map((row) => [resolutionQueryKey(row), row]));
  const owners = new Set<string>();
  for (const key of new Set([...beforeByKey.keys(), ...afterByKey.keys()])) {
    const prior = beforeByKey.get(key);
    const next = afterByKey.get(key);
    if (prior === undefined || next === undefined || !sameResolutionQuery(prior, next)) {
      if (prior !== undefined) owners.add(prior.sourcePath);
      if (next !== undefined) owners.add(next.sourcePath);
    }
  }
  return Object.freeze([...owners].sort(canonicalBytewiseCompare));
}

function coldSuccessorInvalidationScheduleV1(
  before: ColdFactSnapshot,
  changedSourcePaths: readonly string[],
  changedAssetPaths: readonly string[],
  afterResolutions: readonly ColdResolutionFact[],
  afterDependencies: readonly ColdDependencyEdge[],
  afterView: NativeFactsViewV1,
): readonly InvalidationWorkItemV1[] {
  const beforeView = nativeFactsViewOfV1(before);
  const resolutionOwners = changedResolutionOwners(before.resolutions, afterResolutions);
  return scheduleInvalidationV1(
    changedSourcePaths,
    changedAssetPaths,
    [...before.dependencies, ...afterDependencies],
    {
      seeds: resolutionOwners.map((owner) =>
        Object.freeze({ kind: "resolution-change" as const, owner }),
      ),
      semanticTargetsBefore: (owner) =>
        semanticReferenceTargetsAtPath(beforeView, before.resolutions, owner),
      semanticTargetsAfter: (owner) =>
        semanticReferenceTargetsAtPath(afterView, afterResolutions, owner),
      semanticCallTargetsBefore: (owner) => semanticCallTargetsAtPath(beforeView, owner),
      semanticCallTargetsAfter: (owner) => semanticCallTargetsAtPath(afterView, owner),
    },
  );
}

/**
 * Whether the successor file of `path` lacks or changed a callable row the prior file owned. A
 * module derivation roots only its own closures, so a row another module's closure reached is
 * absent after any edit of its module (a removed callable is absent too). A row its own closures
 * also reach is present but re-analyzed, and the closures of other modules that reach the callable
 * hold its body's references in their own rows, so a changed row counts too, unless a component
 * owns it: closure analysis never enters a component from another module. Either way the import
 * component's reachability is recomputed.
 */
function lostCrossModuleCallableV1(
  before: FinalSemanticProjectV1,
  derived: FinalSemanticProjectV1,
  path: string,
): boolean {
  const prior = findSortedPath(before.files, path);
  const next = findSortedPath(derived.files, path);
  if (prior === undefined || prior === next) return false;
  for (const [key, closure] of prior.module.admittedClosures) {
    if (closure.occurrence.owner.modulePath !== path) continue;
    const successor = next?.module.admittedClosures.get(key);
    if (successor === undefined) return true;
    if (
      !isDeepStrictEqual(successor, closure) &&
      moduleDeclRecords(path, prior.module.nf).byName.get(closure.occurrence.owner.localName)
        ?.declKind !== "ComponentDecl"
    )
      return true;
  }
  return false;
}

/**
 * Whether the successor file of `path` changed a declaration so that another module's closure,
 * unchanged itself, can reach a callable it had no row for. A declaration that had a row is
 * `lostCrossModuleCallableV1`'s; the accepted predecessor has no reader of one its file lacked.
 */
function gainedCrossModuleCallableV1(
  before: FinalSemanticProjectV1,
  derived: FinalSemanticProjectV1,
  path: string,
): boolean {
  const prior = findSortedPath(before.files, path);
  const next = findSortedPath(derived.files, path);
  if (prior === undefined || next === undefined || prior === next) return false;
  const priorDeclarations = new Map(
    moduleStatements(prior.module.nf).map(
      (statement) => [declarationLocalNames(statement)[0], statement] as const,
    ),
  );
  return moduleStatements(next.module.nf).some((statement) => {
    const name = declarationLocalNames(statement)[0];
    const priorDeclaration = name === undefined ? undefined : priorDeclarations.get(name);
    return (
      priorDeclaration !== undefined &&
      changedDeclarationMayGainRetainedRow(priorDeclaration, statement) &&
      !isDeepStrictEqual(priorDeclaration, statement)
    );
  });
}

type AdmittedClosureV1 =
  FinalSemanticProjectV1["files"][number]["module"]["admittedClosures"] extends ReadonlyMap<
    string,
    infer Closure
  >
    ? Closure
    : never;

/**
 * Analyze the closures `roots` root (reading `support` without rooting it) and write back, in the
 * files at `writtenPaths`, the rows `written` selects: an analyzed row replaces an unequal one, and
 * a selected row the analysis did not produce is removed.
 */
function writeBackRetainedCallableRowsV1(
  derived: FinalSemanticProjectV1,
  roots: readonly FinalSemanticProjectV1["files"][number][],
  support: readonly FinalSemanticProjectV1["files"][number][],
  writtenPaths: ReadonlySet<string>,
  written: (closure: AdmittedClosureV1) => boolean,
): FinalSemanticProjectV1 {
  const retainedClosures = retainedCallableClosuresForDerivedProjectV1(
    { files: roots },
    nativeFactsViewOfDerivedV1(derived),
    support,
  );
  const closuresByPath = new Map<string, Map<string, AdmittedClosureV1>>();
  for (const [key, closure] of retainedClosures) {
    const path = closure.occurrence.owner.modulePath;
    if (!writtenPaths.has(path) || !written(closure)) continue;
    let rows = closuresByPath.get(path);
    if (rows === undefined) closuresByPath.set(path, (rows = new Map()));
    rows.set(key, closure);
  }
  let reboundFiles = derived.files;
  for (const file of derived.files) {
    if (!writtenPaths.has(file.path)) continue;
    const closureMutations = new Map<string, AdmittedClosureV1 | null>();
    for (const [key, closure] of file.module.admittedClosures) {
      if (closure.occurrence.owner.modulePath !== file.path || !written(closure)) continue;
      if (!retainedClosures.has(key)) closureMutations.set(key, null);
    }
    for (const [key, closure] of closuresByPath.get(file.path) ?? []) {
      // The closure's complete result is its key: occurrence, authority, exact dependencies and
      // reached callables. Preserve equal objects so the import component remains unchanged.
      if (isDeepStrictEqual(file.module.admittedClosures.get(key), closure)) continue;
      closureMutations.set(key, closure);
    }
    if (closureMutations.size === 0) continue;
    const module = Object.freeze({
      ...file.module,
      admittedClosures: persistentMap(file.module.admittedClosures, closureMutations),
    });
    const rebound = Object.freeze({ ...file, module });
    transferNormalizedSourceFileForDerivedV1(file, rebound);
    reboundFiles = persistentSortedArray(
      reboundFiles,
      [{ key: file.path, after: rebound }],
      (row) => row.path,
    );
  }
  return reboundFiles === derived.files
    ? derived
    : Object.freeze({ ...derived, files: reboundFiles });
}

/**
 * The rebind of an isolated module `path` (it imports no project module; its contract,
 * classification surface and semantic references are unchanged), scoped to the rows that read
 * its bodies: its own rows and the rows that list one of its callables. Those sit in its
 * transitive importers, since `reachedCallables` lists a callable reached through another
 * callable too. Every other row reads only the module's unchanged contract.
 *
 * A row's existence and analysis options also come from the rows that reach it, through
 * `reachedCallables` or a traced value (a `const` initializer or object literal member that a
 * dependency binds), so the re-analyzed declarations are closed under the rows that reach them.
 * The modules that own a row listing one of the module's callables root the analysis. When the
 * closure needs a row of another module, this returns `undefined` and the caller takes the
 * component rebind.
 */
function scopedRetainedCallableRebindV1(
  before: FinalSemanticProjectV1,
  derived: FinalSemanticProjectV1,
  resolution: ResolutionIndexStateV1,
  path: string,
  observe: ResolutionWorkObserver,
  analysisFileOf: (
    file: FinalSemanticProjectV1["files"][number],
  ) => FinalSemanticProjectV1["files"][number],
): FinalSemanticProjectV1 | undefined {
  if (
    findSortedPath(before.files, path) === undefined ||
    findSortedPath(derived.files, path) === undefined ||
    outgoingResolutionEdges(resolution, path, observe).some(
      (edge) => findSortedPath(derived.files, edge.to) !== undefined,
    )
  )
    return undefined;
  const importers = new Set([path]);
  const importerQueue = [path];
  for (let cursor = 0; cursor < importerQueue.length; cursor += 1) {
    for (const edge of incomingResolutionEdges(resolution, importerQueue[cursor]!, observe)) {
      if (importers.has(edge.from)) continue;
      importers.add(edge.from);
      importerQueue.push(edge.from);
    }
  }
  // The importers' own predecessor rows; their files are unchanged.
  const importerRows = [...importers].flatMap((importer) => {
    const file = importer === path ? undefined : findSortedPath(before.files, importer);
    return file === undefined
      ? []
      : [...file.module.admittedClosures.values()].filter(
          (closure) => closure.occurrence.owner.modulePath === importer,
        );
  });
  const rootPaths = new Set([path]);
  for (const closure of importerRows) {
    if (closure.reachedCallables.some((reached) => reached.owner.modulePath === path))
      rootPaths.add(closure.occurrence.owner.modulePath);
  }
  // The declarations whose rows read the module's bodies or reach a row that does.
  const reaching = new Set<string>();
  const reaches = (owner: { readonly modulePath: string; readonly localName: string }) =>
    owner.modulePath === path || reaching.has(canonicalDeclKey(owner));
  const tracedOwner = (
    dependency: AdmittedClosureV1["dependencies"][number],
  ): { readonly modulePath: string; readonly localName: string } | undefined => {
    const target = dependency.resolution.target;
    // Every target but a declaration key is kinded; only a lexical one traces an initializer.
    if ("kind" in target) return target.kind === "lexical" ? target.owner : undefined;
    const file = findSortedPath(before.files, target.modulePath);
    const record =
      file === undefined
        ? undefined
        : moduleDeclRecords(target.modulePath, file.module.nf).byName.get(target.localName);
    // A traced initializer is owned by its declaration's first name (`const [a, b] = …` by `a`).
    return record?.declKind === "VarDecl"
      ? { modulePath: target.modulePath, localName: declarationLocalNames(record.declaration)[0]! }
      : target;
  };
  for (let grown = true; grown;) {
    grown = false;
    for (const closure of importerRows) {
      const owner = canonicalDeclKey(closure.occurrence.owner);
      if (reaching.has(owner)) continue;
      if (
        closure.reachedCallables.some((reached) => reaches(reached.owner)) ||
        closure.dependencies.some((dependency) => {
          const traced = tracedOwner(dependency);
          return traced !== undefined && reaches(traced);
        })
      ) {
        reaching.add(owner);
        grown = true;
      }
    }
  }
  const reachingRow = (closure: AdmittedClosureV1) => reaches(closure.occurrence.owner);
  if (
    importerRows.some(
      (closure) => reachingRow(closure) && !rootPaths.has(closure.occurrence.owner.modulePath),
    )
  )
    return undefined;
  // The roots' outgoing import closure: every module their closures can read.
  const supportPaths = new Set<string>();
  const supportQueue = [...rootPaths];
  for (let cursor = 0; cursor < supportQueue.length; cursor += 1) {
    for (const edge of outgoingResolutionEdges(resolution, supportQueue[cursor]!, observe)) {
      if (rootPaths.has(edge.to) || supportPaths.has(edge.to)) continue;
      supportPaths.add(edge.to);
      supportQueue.push(edge.to);
    }
  }
  const roots = derived.files.filter((file) => rootPaths.has(file.path)).map(analysisFileOf);
  const support = derived.files.filter((file) => supportPaths.has(file.path)).map(analysisFileOf);
  workCount("authoring.callable-rebind.scoped");
  workCount("authoring.callable-rebind.modules", roots.length + support.length);
  // The analysis lacks the other roots of a row outside the reaching declarations, which read
  // nothing the edit changed, so only reaching rows are written back.
  return writeBackRetainedCallableRowsV1(derived, roots, support, rootPaths, reachingRow);
}

function rebindRetainedCallableReachabilityV1(
  before: FinalSemanticProjectV1,
  derived: FinalSemanticProjectV1,
  beforeResolution: ResolutionIndexStateV1,
  afterResolution: ResolutionIndexStateV1,
  schedule: readonly InvalidationWorkItemV1[],
  observe: ResolutionWorkObserver,
  /** The isolated path's changed module (`deriveIsolatedSourceSuccessor`). */
  isolatedPath?: string,
): FinalSemanticProjectV1 {
  // A changed call or reference target moves reachability; a re-derived callee whose callables
  // other modules reached (its body, or any other part of its module, changed) must be rejoined
  // with those callers, and so must a re-derived module other modules can newly reach.
  const semanticSeeds = schedule.flatMap((item) =>
    item.reasons.flatMap((reason) =>
      reason.kind === "semantic-reference" ? [reason.owner, reason.source] : [],
    ),
  );
  const callableReachabilitySeeds = new Set([
    ...semanticSeeds,
    ...schedule.flatMap((item) =>
      lostCrossModuleCallableV1(before, derived, item.owner) ||
      gainedCrossModuleCallableV1(before, derived, item.owner)
        ? [item.owner]
        : [],
    ),
  ]);
  if (callableReachabilitySeeds.size === 0) return derived;
  const derivedPaths = {
    has: (path: string): boolean => findSortedPath(derived.files, path) !== undefined,
  };
  const importedModuleOf = (path: string, binding: { readonly specifier: string }) => {
    const target = resolveSpecifier(path, binding.specifier, derivedPaths);
    return target === null ? undefined : findSortedPath(derived.files, target);
  };
  const analysisFileOf = (file: FinalSemanticProjectV1["files"][number]) => {
    const resolutions = queriesForSource(afterResolution, file.path, observe);
    const imports = Object.freeze(
      file.imports.map((binding) => {
        // The manifest spells the routed declaring module and the query the module the statement
        // names; import locals are unique per module and a re-export row binds no local, so the
        // local and export name select the import's row.
        const resolution = resolutions.find(
          (row) => row.imported === binding.imported && row.local === binding.local,
        );
        // A query through a re-exporting module resolves while the module lists
        // the name; the binding resolves only if the module its row names still declares it.
        return resolution === undefined
          ? binding
          : Object.freeze({
              ...binding,
              resolved:
                resolution.status === "resolved" &&
                (resolution.domain !== "project-module" ||
                  binding.imported === "*" ||
                  moduleExportsValueV1(
                    importedModuleOf(file.path, binding)?.module.nf,
                    binding.imported,
                  )),
            });
      }),
    );
    const analyzed = Object.freeze({ ...file, imports });
    transferNormalizedSourceFileForDerivedV1(file, analyzed);
    return analyzed;
  };
  // Only the isolated module lost a row another module reached. No moved semantic reference or
  // gained row can move reach between other modules, so the rebind is scoped.
  if (
    isolatedPath !== undefined &&
    semanticSeeds.length === 0 &&
    callableReachabilitySeeds.size === 1 &&
    callableReachabilitySeeds.has(isolatedPath) &&
    beforeResolution === afterResolution &&
    !gainedCrossModuleCallableV1(before, derived, isolatedPath)
  ) {
    const scoped = scopedRetainedCallableRebindV1(
      before,
      derived,
      afterResolution,
      isolatedPath,
      observe,
      analysisFileOf,
    );
    if (scoped !== undefined) return scoped;
  }
  const componentPaths = new Set(callableReachabilitySeeds);
  const pending = [...callableReachabilitySeeds];
  for (let cursor = 0; cursor < pending.length; cursor += 1) {
    const path = pending[cursor]!;
    for (const resolutionState of [beforeResolution, afterResolution]) {
      for (const edge of [
        ...incomingResolutionEdges(resolutionState, path, observe),
        ...outgoingResolutionEdges(resolutionState, path, observe),
      ]) {
        for (const endpoint of [edge.from, edge.to]) {
          if (componentPaths.has(endpoint)) continue;
          componentPaths.add(endpoint);
          pending.push(endpoint);
        }
      }
    }
  }
  const componentFiles = derived.files.filter((file) => componentPaths.has(file.path));
  workCount("authoring.callable-rebind.component");
  workCount("authoring.callable-rebind.modules", componentFiles.length);
  return writeBackRetainedCallableRowsV1(
    derived,
    componentFiles.map(analysisFileOf),
    [],
    componentPaths,
    () => true,
  );
}

function changedDerivedFileIdentityPathsV1(
  before: FinalSemanticProjectV1,
  after: FinalSemanticProjectV1,
): readonly string[] {
  return after.files
    .filter((file) => findSortedPath(before.files, file.path) !== file)
    .map((file) => file.path);
}

const RETAINED_CONTENT_INDEXES = new WeakMap<
  readonly SemanticProjectUnitFactsV1[],
  Readonly<{ source: ContentIndex; assets: ContentIndex }>
>();

function retainContentIndexes(
  facts: ColdFactSnapshot,
  before: ColdFactSnapshot | undefined,
  paths: readonly string[] | undefined,
  observe: ContentIndexObserver,
): void {
  if (RETAINED_CONTENT_INDEXES.has(facts.semanticUnits)) return;
  const prior =
    before === undefined ? undefined : RETAINED_CONTENT_INDEXES.get(before.semanticUnits);
  if (before !== undefined && prior === undefined)
    throw new TypeError("retained content index missing");
  let source = prior?.source;
  let assets = prior?.assets;
  const units =
    paths === undefined
      ? facts.semanticUnits
      : paths.map((path) => {
          // The retained array is sorted; this reads a search path, never its roster.
          let low = 0;
          let high = facts.semanticUnits.length;
          while (low < high) {
            const middle = (low + high) >>> 1;
            observe("contentIndexUnitsRead");
            observe("contentIndexComparisons");
            if (canonicalBytewiseCompare(facts.semanticUnits[middle]!.path, path) < 0)
              low = middle + 1;
            else high = middle;
          }
          observe("contentIndexUnitsRead");
          observe("contentIndexComparisons");
          const unit = facts.semanticUnits[low];
          return unit?.path === path ? unit : path;
        });
  for (const unit of units) {
    observe("contentIndexUnitsRead");
    const path = typeof unit === "string" ? unit : unit.path;
    const entry: ContentIndexEntry | undefined =
      typeof unit === "string"
        ? undefined
        : {
            path,
            kind: unit.unitKind,
            contentId: unit.contentId,
            byteLength: unit.byteLength,
            readBytes: contentBytesReader(unit),
          };
    assets = updateContentIndex(assets, path, entry?.kind === "asset" ? entry : undefined, observe);
    source = updateContentIndex(source, path, entry?.kind === "asset" ? undefined : entry, observe);
  }
  RETAINED_CONTENT_INDEXES.set(facts.semanticUnits, Object.freeze({ source, assets }));
}

const FACT_PATH_ROSTER = new WeakMap<ColdFactSnapshot, readonly string[]>();

function updateAssetSemanticUnits(
  before: readonly SemanticProjectUnitFactsV1[],
  assets: ReturnType<typeof assetPopulation>,
  leaves: ReadonlyMap<string, Extract<NormalizedProjectLeafV2, { kind: "asset" }>>,
  changedPaths: readonly string[],
  context: ResolvedDerivationContextV1,
): {
  readonly units: readonly SemanticProjectUnitFactsV1[];
  readonly reusedFactCount: number;
} {
  let replacedPrior = 0;
  const mutations: Array<{
    readonly key: string;
    readonly after: SemanticProjectUnitFactsV1 | null;
  }> = [];
  for (const path of changedPaths) {
    const prior = findSortedPath(before, path);
    if (prior !== undefined) replacedPrior += 1;
    const asset = findSortedPath(assets.saved, path);
    const leaf = leaves.get(path);
    if (asset === undefined || leaf === undefined) {
      if (prior !== undefined) mutations.push(Object.freeze({ key: path, after: null }));
      continue;
    }
    mutations.push(Object.freeze({ key: path, after: semanticAssetUnit(asset, leaf, context) }));
  }
  return Object.freeze({
    units: persistentSortedArray(before, mutations, (unit) => unit.path),
    reusedFactCount: before.length - replacedPrior,
  });
}

function updateNormalizedPublication(
  before: NormalizedProjectPublicationV2,
  mutations: readonly {
    readonly path: string;
    readonly after: NormalizedProjectTreeLeafV2 | null;
  }[],
  material: readonly NormalizedProjectMaterialV2[],
  context: ResolvedDerivationContextV1,
): {
  readonly normalized: NormalizedProjectPublicationV2;
  readonly leavesRead: number;
  readonly leavesWritten: number;
  readonly treeNodesRead: number;
  readonly treeNodesWritten: number;
} {
  const prior = registeredNormalizedPublicationTreeV1(before);
  if (prior === undefined) throw new TypeError("retained normalized tree index is unavailable");
  const priorState = { ...prior, layers: NORMALIZED_TREE_LAYERS.get(before) ?? 0 };
  const updated = updateNormalizedProjectTreeV2(priorState.root, priorState.resolve, mutations);
  const revision = normalizedProjectRevisionV2({
    revision: 2,
    normalizationRevision: context.parserCompiler.authorityId,
    identityCodecRevision: "normalized-project-persistent/3",
    leafCount:
      updated.root === null ? 0 : updated.root.kind === "leaf" ? 1 : updated.root.leafCount,
    root: updated.root === null ? null : normalizedProjectRootIdV2(updated.root),
  });
  const state = successorNormalizedTreeState(priorState, updated.root, updated.changedNodes);
  let nodes = state.nodes;
  const normalized = {
    revision,
    manifest: derivedProjectManifestV2(revision),
    material,
    get nodes() {
      return (nodes ??= normalizedTreeClosure(state.root, state.resolve));
    },
  };
  registerNormalizedPublicationTreeV1(normalized, { root: state.root, resolve: state.resolve });
  NORMALIZED_TREE_LAYERS.set(normalized, state.layers);
  return Object.freeze({
    normalized: Object.freeze(normalized),
    leavesRead: updated.leavesRead,
    leavesWritten: updated.changedNodes.filter((node) => node.kind === "leaf").length,
    treeNodesRead: updated.nodesRead,
    treeNodesWritten: updated.changedNodes.length,
  });
}

function normalizedAssetSuccessor(
  before: ColdFactSnapshot,
  assets: ReturnType<typeof assetPopulation>,
  changedPaths: readonly string[],
  context: ResolvedDerivationContextV1,
) {
  const leaves = new Map<string, Extract<NormalizedProjectLeafV2, { kind: "asset" }>>();
  const mutations = changedPaths.map((path) => {
    const asset = findSortedPath(assets.saved, path);
    const leaf =
      asset === undefined
        ? undefined
        : Object.freeze({
            kind: "asset" as const,
            path: asset.path,
            contentId: asset.contentId,
            byteLength: asset.byteLength,
            mimeType: asset.mimeType,
          });
    if (leaf !== undefined) leaves.set(path, leaf);
    return Object.freeze({
      path,
      after: leaf === undefined ? null : normalizedProjectTreeLeafV2(leaf),
    });
  });
  const updated = updateNormalizedPublication(
    before.normalized,
    mutations,
    before.normalized.material,
    context,
  );
  return Object.freeze({ ...updated, leaves });
}

function normalizedMaterialId(unit: SemanticProjectUnitFactsV1 | undefined): string | undefined {
  return unit?.normalizedLeaf.kind === "module"
    ? unit.normalizedLeaf.nfId
    : unit?.normalizedLeaf.kind === "stylesheet"
      ? unit.normalizedLeaf.normalizedId
      : undefined;
}

/** Material is keyed by id, so a row stays while another file still has that content. */
function normalizedMaterialShared(
  units: readonly SemanticProjectUnitFactsV1[],
  path: string,
  id: string,
): boolean {
  return units.some((unit) => unit.path !== path && normalizedMaterialId(unit) === id);
}

function normalizedUnitSuccessor(
  before: ColdFactSnapshot,
  nextUnit: SemanticProjectUnitFactsV1 | undefined,
  nextPublication: NormalizedProjectPublicationV2,
  path: string,
  context: ResolvedDerivationContextV1,
) {
  const priorUnit = findSortedPath(before.semanticUnits, path);
  const priorId = normalizedMaterialId(priorUnit);
  const nextId = normalizedMaterialId(nextUnit);
  let material = before.normalized.material;
  if (priorId !== nextId) {
    if (priorId !== undefined && !normalizedMaterialShared(before.semanticUnits, path, priorId)) {
      const priorAt = findSortedMaterial(
        material,
        priorUnit!.unitKind as "module" | "stylesheet",
        priorId,
      );
      if (priorAt < 0) throw new TypeError("prior normalized material is unavailable");
      material = persistentSplice(material, priorAt, 1, []);
    }
    if (
      nextId !== undefined &&
      findSortedMaterial(material, nextUnit!.unitKind as "module" | "stylesheet", nextId) < 0
    ) {
      const nextAt = findSortedMaterial(
        nextPublication.material,
        nextUnit!.unitKind as "module" | "stylesheet",
        nextId,
      );
      const nextMaterial = nextPublication.material[nextAt];
      if (nextMaterial === undefined)
        throw new TypeError("next normalized material is unavailable");
      let low = 0;
      let high = material.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (material[middle]!.id <= nextMaterial.id) low = middle + 1;
        else high = middle;
      }
      material = persistentSplice(material, low, 0, [nextMaterial]);
    }
  }
  return updateNormalizedPublication(
    before.normalized,
    [
      {
        path,
        after: nextUnit === undefined ? null : normalizedProjectTreeLeafV2(nextUnit.normalizedLeaf),
      },
    ],
    material,
    context,
  );
}

function retargetProjectFacts(
  base: ColdFactSnapshot,
  input: {
    readonly source?: ProjectSourceTreeV1;
    readonly assets?: ReturnType<typeof assetPopulation>;
    readonly normalized?: NormalizedProjectPublicationV2;
    readonly semanticUnits?: readonly SemanticProjectUnitFactsV1[];
    readonly queries?: readonly ColdQueryUseSite[];
    readonly routerActions?: readonly ColdRouterUseSite[];
    readonly changedSourcePaths: readonly string[];
    readonly changedAssetPaths: readonly string[];
    readonly semanticInventoriesCurrent?: boolean;
    readonly semanticInventoryBase?: ColdFactSnapshot;
    readonly semanticInventoryPaths?: readonly string[];
    readonly currentOwnerPaths?: readonly string[];
    readonly invalidationSchedule?: readonly InvalidationWorkItemV1[];
    readonly observeSemanticInventory?: SemanticInventoryObserver;
    readonly observeImpactGaps?: ProjectAdmissionImpactGapObservationV1;
  },
): ColdFactSnapshot {
  const source = input.source ?? base.source;
  const assets = input.assets ?? base.assets;
  const normalized = input.normalized ?? base.normalized;
  const schedule =
    input.invalidationSchedule ??
    scheduleInvalidationV1(
      input.changedSourcePaths,
      input.changedAssetPaths,
      retainedDependencies(base).incoming,
    );
  const affectedPaths = Object.freeze(schedule.map((item) => item.owner));
  const changedPaths = Object.freeze(
    [...input.changedSourcePaths, ...input.changedAssetPaths].sort(canonicalBytewiseCompare),
  );
  const priorPaths = FACT_PATH_ROSTER.get(base);
  if (priorPaths === undefined) throw new TypeError("retained fact path index is unavailable");
  const rosterMutations = changedPaths.flatMap((path) => {
    const beforeExists = findSortedPath(base.semanticUnits, path) !== undefined;
    const afterExists =
      findSortedPath(input.semanticUnits ?? base.semanticUnits, path) !== undefined;
    return beforeExists === afterExists
      ? []
      : [Object.freeze({ key: path, after: afterExists ? path : null })];
  });
  const allPaths = persistentSortedArray(priorPaths, rosterMutations, (path) => path);
  const unchangedPaths = persistentSortedArray(
    allPaths,
    affectedPaths.map((path) => Object.freeze({ key: path, after: null })),
    (path) => path,
  );
  const relevantGaps = projectAdmissionImpactGapFactsV1(
    base.resolutions,
    affectedPaths,
    input.observeImpactGaps,
  );
  const impact = Object.freeze({
    changedPaths,
    affectedPaths,
    unchangedPaths,
    relevantGaps,
  });
  const changedSeedRoot = digest("changed-seed", changedPaths);
  const affectedClosureRoot = digest("affected-closure", affectedPaths);
  const roots = Object.freeze({
    changedSeedRoot,
    affectedClosureRoot,
    readSetRoot: base.roots.readSetRoot,
    impactReportId: impactReportRoot(
      normalized.revision.normalizedProjectRevisionId,
      changedSeedRoot,
      affectedClosureRoot,
      relevantGaps,
    ),
    diagnosticRoot: base.roots.diagnosticRoot,
    queryUseSiteRoot: base.roots.queryUseSiteRoot,
    routerActionUseSiteRoot: base.roots.routerActionUseSiteRoot,
  });
  let facts: ColdFactSnapshot = Object.freeze({
    ...base,
    source,
    assets,
    normalized,
    semanticUnits: input.semanticUnits ?? base.semanticUnits,
    queries: input.queries ?? base.queries,
    routerActions: input.routerActions ?? base.routerActions,
    impact,
    roots,
    projectFactSnapshotId: projectFactId(
      base.derivationContextId,
      source.manifest.manifestId,
      assets.manifest.manifestId,
      normalized.revision.normalizedProjectRevisionId,
      roots,
    ),
  });
  FACT_PATH_ROSTER.set(facts, allPaths);
  RETAINED_INVALIDATION_SCHEDULE.set(facts, schedule);
  RETAINED_DEPENDENCIES.set(facts, retainedDependencies(base));
  if (facts.resolutions === base.resolutions && facts.dependencies === base.dependencies) {
    copyRetainedResolution(base, facts);
  }
  RETAINED_READ_SET.set(facts, RETAINED_READ_SET.get(base));
  const semanticInventories = RETAINED_SEMANTIC_INVENTORIES.get(
    input.semanticInventoryBase ?? base,
  );
  if (semanticInventories === undefined) {
    throw new TypeError("retained semantic inventories are unavailable");
  } else {
    const retained = input.semanticInventoriesCurrent
      ? semanticInventories
      : updateRetainedSemanticInventories(
          semanticInventories,
          facts,
          input.semanticInventoryPaths ?? affectedPaths,
          input.observeSemanticInventory ?? (() => {}),
          schedule,
        );
    const indexedRoots = Object.freeze({
      ...facts.roots,
      diagnosticRoot: retained.diagnostics.rootId,
      queryUseSiteRoot: retained.queries.rootId,
      routerActionUseSiteRoot: retained.routerActions.rootId,
    });
    if (
      indexedRoots.diagnosticRoot !== facts.roots.diagnosticRoot ||
      indexedRoots.queryUseSiteRoot !== facts.roots.queryUseSiteRoot ||
      indexedRoots.routerActionUseSiteRoot !== facts.roots.routerActionUseSiteRoot
    ) {
      const priorFacts = facts;
      facts = Object.freeze({
        ...facts,
        roots: indexedRoots,
        projectFactSnapshotId: projectFactId(
          facts.derivationContextId,
          source.manifest.manifestId,
          assets.manifest.manifestId,
          normalized.revision.normalizedProjectRevisionId,
          indexedRoots,
        ),
      });
      FACT_PATH_ROSTER.set(facts, allPaths);
      RETAINED_INVALIDATION_SCHEDULE.set(facts, schedule);
      RETAINED_DEPENDENCIES.set(facts, retainedDependencies(base));
      copyRetainedResolution(priorFacts, facts);
      RETAINED_READ_SET.set(facts, RETAINED_READ_SET.get(base));
    }
    RETAINED_SEMANTIC_INVENTORIES.set(facts, retained);
  }
  const currentOwnerBase = RETAINED_CURRENT_OWNER_FACTS.get(input.semanticInventoryBase ?? base);
  if (currentOwnerBase === undefined) {
    throw new TypeError("retained current-owner fact index is unavailable");
  }
  RETAINED_CURRENT_OWNER_FACTS.set(
    facts,
    input.semanticInventoriesCurrent
      ? currentOwnerBase
      : updateCurrentOwnerFactIndex(
          currentOwnerBase,
          facts,
          input.currentOwnerPaths ?? input.semanticInventoryPaths ?? affectedPaths,
        ),
  );
  if (input.changedSourcePaths.length === 0) {
    const retained = SELF_CORRESPONDENCE.get(base);
    if (retained !== undefined) SELF_CORRESPONDENCE.set(facts, retained);
  }
  return facts;
}

/**
 * The change from a derivation basis `tip` (a clean candidate at `accepted`) to the candidate
 * `change` describes, which is relative to `accepted`: every path either side changed whose
 * candidate content differs from the tip's.
 */
function tipSourceDeltaV1(
  change: CanonicalProjectSourceDeltaV1,
  accepted: ColdFactSnapshot,
  tip: ColdFactSnapshot,
): CanonicalProjectSourceDeltaV1 {
  const acceptedIndex = RETAINED_CONTENT_INDEXES.get(accepted.semanticUnits)?.source;
  const tipIndex = RETAINED_CONTENT_INDEXES.get(tip.semanticUnits)?.source;
  if (acceptedIndex === undefined || tipIndex === undefined)
    throw new TypeError("retained source content index missing");
  const after = new Map(change.mutations.map((row) => [row.path, row.after] as const));
  const paths = new Set([...after.keys(), ...tip.impact.changedPaths]);
  const mutations: CanonicalProjectSourceMutationV1[] = [];
  for (const path of [...paths].sort(canonicalBytewiseCompare)) {
    const prior = lookupContentIndex(tipIndex, path, () => {});
    let next: CanonicalProjectSourceMutationV1["after"];
    if (after.has(path)) next = after.get(path)!;
    else {
      const accepted = lookupContentIndex(acceptedIndex, path, () => {});
      next =
        accepted === undefined || accepted.kind === "asset"
          ? null
          : { kind: accepted.kind, bytes: accepted.readBytes() };
    }
    if (prior?.kind === "asset") continue;
    if (
      next === null
        ? prior === undefined
        : prior !== undefined &&
          prior.kind === next.kind &&
          sameBytes(prior.readBytes(), next.bytes)
    )
      continue;
    mutations.push(
      Object.freeze({
        path,
        before:
          prior === undefined
            ? null
            : Object.freeze({
                kind: prior.kind,
                contentId: prior.contentId as ProjectSourceFileRefV1["contentId"],
                byteLength: prior.byteLength,
              }),
        after: next,
      }),
    );
  }
  return admitCanonicalProjectSourceDelta({
    revision: 1,
    fromSourceManifestId: tip.source.manifest.manifestId,
    mutations,
  });
}

/**
 * `derived` made relative to `before`: its state, with the impact report, its roots and the
 * invalidation schedule computed from the two endpoints by the resolution route's rule
 * (`scheduleSemanticInvalidationV1` seeded with the owners whose resolution rows differ). The
 * record pass of a derivation from a tip, and the whole-project route, so that every route
 * records the same schedule for the same endpoints.
 */
function endpointSuccessorFactsV1(
  before: ColdFactSnapshot,
  derived: ColdFactSnapshot,
  changedSourcePaths: readonly string[],
  changedAssetPaths: readonly string[],
  derivationContext: ResolvedDerivationContextV1,
  observe: ResolutionWorkObserver,
): ColdFactSnapshot {
  let schedule: readonly InvalidationWorkItemV1[];
  const existing = RETAINED_RESOLUTION_INDEX.get(before);
  if (existing === undefined) throw new TypeError("retained resolution index is unavailable");
  if (changedSourcePaths.length === 0) {
    schedule = scheduleInvalidationV1([], changedAssetPaths, retainedDependencies(before).incoming);
  } else {
    const index = retainResolutionIndex(derived, observe);
    schedule = scheduleSemanticInvalidationV1(
      changedSourcePaths,
      changedAssetPaths,
      changedResolutionOwners(before.resolutions, derived.resolutions),
      existing,
      index,
      nativeFactsViewOfV1(before),
      nativeFactsViewOfV1(derived),
      observe,
    );
  }
  const facts = retargetProjectFacts(derived, {
    changedSourcePaths,
    changedAssetPaths,
    invalidationSchedule: schedule,
    semanticInventoriesCurrent: true,
    observeImpactGaps: observeImpactGapAsResolution(observe),
  });
  // The same state: what is retained per snapshot carries over.
  const selfCorrespondence = SELF_CORRESPONDENCE.get(derived);
  if (selfCorrespondence !== undefined) SELF_CORRESPONDENCE.set(facts, selfCorrespondence);
  return facts;
}

/**
 * Test lane (`KARST_REUSE_ASSERT`): a unit of `after` whose material (content, reuse key,
 * resolution and diagnostic rows) differs from `before`'s at its path, or that one of them lacks,
 * is in `after`'s invalidation schedule or impact, whichever route derived it.
 */
function assertScheduledUnitsV1(before: ColdFactSnapshot, after: ColdFactSnapshot): void {
  const material = (unit: SemanticProjectUnitFactsV1 | undefined) =>
    unit === undefined
      ? ""
      : JSON.stringify([
          unit.contentId,
          semanticReuseKeyId(unit.reuseKey),
          unit.resolutionFactIds,
          unit.diagnosticFactIds,
        ]);
  const scheduled = new Set([
    ...(retainedInvalidationScheduleV1(after) ?? []).map((item) => item.owner),
    ...after.impact.changedPaths,
    ...after.impact.affectedPaths,
  ]);
  for (const path of new Set(
    [...before.semanticUnits, ...after.semanticUnits].map((u) => u.path),
  )) {
    const prior = findSortedPath(before.semanticUnits, path);
    const next = findSortedPath(after.semanticUnits, path);
    if (prior !== next && material(prior) !== material(next) && !scheduled.has(path))
      throw new TypeError(
        `unit ${JSON.stringify(path)} changed outside its invalidation schedule (KARST_REUSE_ASSERT)`,
      );
  }
}

/** A derivation from a derivation basis: its invalidation schedule, changed and affected paths. */
export interface ChainedDerivationV1 {
  readonly workItems: readonly InvalidationWorkItemV1[];
  readonly changedPaths: readonly string[];
  readonly affectedPaths: readonly string[];
}

/**
 * What became of a derivation basis: `extended`, derived from it; `moved`, unusable (another
 * revision, context, assets or request kind); `cold-required`, its derivation needed a cold
 * derivation, so the preparation derived from the accepted revision.
 */
export type DerivationBasisOutcomeV1 = "extended" | "moved" | "cold-required";

export interface DerivationBasisV1 {
  readonly prepared: ColdPreparedRevision;
  readonly observe: (outcome: DerivationBasisOutcomeV1) => void;
}

function mergeParsedOwnerFacts(base: ColdFactSnapshot, extra: ColdFactSnapshot): ColdFactSnapshot {
  // One successor of each sorted roster; each extra unit's path appears once.
  const semanticUnits = persistentSortedArray(
    base.semanticUnits,
    extra.semanticUnits.map((unit) => ({ key: unit.path, after: unit })),
    (row) => row.path,
  );
  const derivedFiles = persistentSortedArray(
    base.derived.files,
    extra.semanticUnits.map((unit) => ({
      key: unit.path,
      after: findSortedPath(extra.derived.files, unit.path) ?? null,
    })),
    (file) => file.path,
  );
  let queries = base.queries;
  let routerActions = base.routerActions;
  for (const unit of extra.semanticUnits) {
    queries = replaceOwnedPathRows(queries, pathRows(extra.queries, unit.path), unit.path);
    routerActions = replaceOwnedPathRows(
      routerActions,
      pathRows(extra.routerActions, unit.path),
      unit.path,
    );
  }
  return Object.freeze({
    ...base,
    semanticUnits,
    derived: Object.freeze({
      files: derivedFiles,
      rewrites: mergeProjectRewrites(
        base.derived.rewrites,
        extra.derived.rewrites,
        extra.semanticUnits.map((unit) => unit.path),
      ),
    }),
    queries,
    routerActions,
  });
}

function replaceOwnedPathRows<T extends { readonly path: string }>(
  before: readonly T[],
  after: readonly T[],
  path: string,
): readonly T[] {
  const retained = LAZY_GROUPED_PATH_ROWS.get(before as object);
  if (retained !== undefined) {
    const prior = pathRows(before, path);
    let low = 0;
    let high = retained.paths.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (canonicalBytewiseCompare(retained.paths[middle]!, path) < 0) low = middle + 1;
      else high = middle;
    }
    const ownerPaths =
      retained.paths[low] === path
        ? retained.paths
        : persistentSplice(retained.paths, low, 0, [path]);
    const directIndex = retained.atIndex;
    if (directIndex !== undefined) {
      const start = sortedPathIndex(before, path).index;
      return lazyGroupedPathRowsV1(
        ownerPaths,
        before.length - prior.length + after.length,
        (owner) => (owner === path ? after : (retained.atPath(owner) as readonly T[])),
        (index) =>
          index < start
            ? (directIndex(index) as T | undefined)
            : index < start + after.length
              ? after[index - start]
              : (directIndex(index + prior.length - after.length) as T | undefined),
      );
    }
    return lazyGroupedPathRowsV1(ownerPaths, before.length - prior.length + after.length, (owner) =>
      owner === path ? after : (retained.atPath(owner) as readonly T[]),
    );
  }
  const lowerBound = (rows: readonly T[], sought: string): number => {
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (canonicalBytewiseCompare(rows[middle]!.path, sought) < 0) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const start = lowerBound(before, path);
  let end = start;
  while (before[end]?.path === path) end += 1;
  if (start === end && after.length === 0) return before;
  return persistentSplice(before, start, end - start, after);
}

/**
 * One bounded derivation of `files` against the accepted facts outside them: the isolated
 * attempt's and each resolution-successor parse. Equal inputs give equal results, so a resolution
 * successor reuses the isolated attempt's derivation of the same module (`seedParsed`).
 * Imports of unparsed modules are answered from `ownerFactsAt`'s accepted NF
 * (`resolveOutsideImports`).
 */
async function deriveBoundedOwnersV1(
  input: {
    readonly files: readonly {
      readonly path: string;
      readonly kind: "module" | "stylesheet";
      readonly bytes: Uint8Array;
    }[];
    readonly derivationContext: ResolvedDerivationContextV1;
    readonly autoRepair?: boolean;
    readonly urlImports?: NormalizeProjectOptions["urlImports"];
    /** The project's record store: a parse reads the records its texts name. */
    readonly recordStore: CatalogRecordReadsV1;
    readonly authoringReprint?: AuthoringReprintV1;
    readonly templateFill?: ProjectOperationsDerivationV1;
    /** The complete prospective path set. */
    readonly knownPaths: ProjectPathLookup;
    /** A module's current facts, when it exists after the change. */
    readonly ownerFactsAt: (path: string) => CurrentOwnerIndexedFactsV1 | undefined;
    /** Every path `ownerFactsAt` may answer. */
    readonly ownerPaths: () => Iterable<string>;
    /** Rows standing in for the bound resolutions of a module parsed earlier in the same successor. */
    readonly preflightAt: (path: string) =>
      | {
          readonly rows: readonly ColdResolutionFact[];
          readonly localTargetPaths: readonly string[];
        }
      | undefined;
  },
  signal: AbortSignal,
): Promise<{ readonly facts: ColdFactSnapshot; readonly work: DerivationWorkReport }> {
  const { knownPaths, ownerFactsAt } = input;
  const parsedPaths = new Set(input.files.map((file) => file.path));
  const supportVisited = new Set<string>();
  // The unparsed modules, read once normalization meets a name that no import binds.
  let unparsedModules: readonly (readonly [string, NormNode])[] | undefined;
  return deriveWarmProjectFacts(
    {
      source: Object.freeze({ revision: 1 as const, files: Object.freeze(input.files) }),
      assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
      derivationContext: input.derivationContext,
      changedSourcePaths: input.files.map((file) => file.path),
      changedAssetPaths: [],
      contentProjection: warmWork().contentProjection,
      deferResolution: true,
      autoRepair: input.autoRepair,
      urlImports: input.urlImports,
      recordStore: input.recordStore,
      authoringReprint: input.authoringReprint,
      templateFill: input.templateFill,
      knownPaths,
      outsideExportOwners(name) {
        unparsedModules ??= [...input.ownerPaths()].flatMap((path) => {
          const module = parsedPaths.has(path) ? undefined : ownerFactsAt(path)?.normalizedFile?.nf;
          return module === undefined ? [] : [[path, module] as const];
        });
        return unparsedModules.flatMap(([path, module]) =>
          moduleExportsValueV1(module, name) ? [path] : [],
        );
      },
      *outsideModules() {
        for (const path of input.ownerPaths()) {
          const file = parsedPaths.has(path) ? undefined : ownerFactsAt(path)?.normalizedFile;
          if (file !== undefined && file !== null) yield file;
        }
      },
      resolveOutsideImports(path, imports) {
        const acceptedModuleAt = (target: string): NormNode | undefined =>
          parsedPaths.has(target) ? undefined : ownerFactsAt(target)?.normalizedFile?.nf;
        const rows = new Map<string, DeferredProjectImportResolutionV1>();
        for (const { target: imported, imported: name } of imports) {
          // A named import is answered by its declaring module, routed through unparsed re-exports.
          const declaring =
            name === null ? imported : routeImportBindingV1(imported, name, acceptedModuleAt);
          if (
            declaring === null ||
            parsedPaths.has(declaring) ||
            rows.has(`${declaring}\0${name ?? ""}`)
          )
            continue;
          const target = ownerFactsAt(declaring);
          if (target?.normalizedFile === null || target?.normalizedFile === undefined) continue;
          const declaration = name === null ? null : target.exportDeclarations.get(name);
          if (declaration === undefined) continue;
          const targetLocalNames =
            declaration === null
              ? []
              : declaration.kind === "TypeAliasDecl" || declaration.kind === "InterfaceDecl"
                ? [typeDeclarationName(declaration)].flatMap((local) =>
                    local === undefined ? [] : [local],
                  )
                : declarationLocalNames(declaration);
          const targetLocalName =
            name === "default"
              ? targetLocalNames.length === 1
                ? targetLocalNames[0]
                : undefined
              : targetLocalNames.find((local) => local === name);
          if (declaration !== null && targetLocalName === undefined) continue;
          rows.set(
            `${declaring}\0${name ?? ""}`,
            Object.freeze({
              path,
              imported: name,
              target: target.normalizedFile,
              targetLocalName: declaration === null ? null : targetLocalName!,
              declaration,
            }),
          );
        }
        // The imported modules and everything they resolve to, each supplied once per derivation.
        const files: NormFile[] = [];
        const pending = imports.map((row) => row.target);
        while (pending.length > 0) {
          const targetPath = pending.shift()!;
          if (supportVisited.has(targetPath)) continue;
          supportVisited.add(targetPath);
          const target = ownerFactsAt(targetPath);
          if (target?.normalizedFile === null || target?.normalizedFile === undefined) continue;
          if (!parsedPaths.has(targetPath)) files.push(target.normalizedFile);
          // A module parsed earlier in the same successor has no bound resolution rows yet; its
          // preflight rows and complete local edges stand in for them.
          const preflight = input.preflightAt(targetPath);
          const targetDependencies = new Set(preflight?.localTargetPaths ?? []);
          for (const resolution of preflight?.rows ?? target.resolutions) {
            if (resolution.status === "resolved" && resolution.targetPath !== null) {
              targetDependencies.add(resolution.targetPath);
            }
          }
          pending.push(...[...targetDependencies].sort(canonicalBytewiseCompare));
        }
        return Object.freeze({
          rows: Object.freeze([...rows.values()]),
          support: Object.freeze(files),
        });
      },
    },
    signal,
  );
}

type AuthoredChangedSourceFile = Awaited<
  ReturnType<typeof applyCanonicalProjectSourceDelta>
>["changedSourceFiles"][number] & { readonly kind: AuthoredProjectSourceKind };

/**
 * The changed authored files of a successor. Dependency files change only through a dependency
 * revision, which never takes the incremental source path.
 */
function authoredChangedSourceFiles(
  update: Awaited<ReturnType<typeof applyCanonicalProjectSourceDelta>>,
): readonly AuthoredChangedSourceFile[] {
  return update.changedSourceFiles.map((file) => {
    if (file.kind === "dependency")
      throw new TypeError("an incremental source change cannot change dependency files");
    return file as AuthoredChangedSourceFile;
  });
}

async function deriveIsolatedSourceSuccessor(
  before: ColdFactSnapshot,
  input: {
    readonly sourceTree: ProjectSourceTreeV1;
    readonly derivationContext: ResolvedDerivationContextV1;
    readonly changedPath: string;
    readonly changedAssetPaths: readonly string[];
    readonly nextFile: AuthoredChangedSourceFile | undefined;
    readonly contentProjection: DerivationWorkCounts["contentProjection"];
    /** Effective auto-repair; absent is off. */
    readonly autoRepair?: boolean;
    readonly urlImports?: NormalizeProjectOptions["urlImports"];
    /** The project's record store: a parse reads the records its texts name. */
    readonly recordStore: CatalogRecordReadsV1;
    /** Auto-reprint of the changed files; absent is off. */
    readonly authoringReprint?: AuthoringReprintV1;
    readonly templateFill?: ProjectOperationsDerivationV1;
  },
  signal: AbortSignal,
): Promise<
  | {
      readonly kind: "prepared";
      readonly facts: ColdFactSnapshot;
      readonly work: DerivationWorkReport;
    }
  | {
      readonly kind: "cold-required";
      readonly work: DerivationWorkReport;
    }
  | {
      readonly kind: "not-isolated";
      readonly work: DerivationWorkReport;
      /** The changed module's fresh derivation, which a resolution successor parses first (`seedParsed`). */
      readonly parsed?: ColdFactSnapshot;
    }
> {
  const path = input.changedPath;
  const dependencyIndex = retainedDependencies(before);
  const resolutionWork = { ...emptyResolutionWork() };
  const observeResolution = observeResolutionWork(resolutionWork);
  const resolutionIndex = RETAINED_RESOLUTION_INDEX.get(before);
  const predecessorImportResolution = importResolutionAuthorityOf(before, resolutionIndex);
  if (
    resolutionIndex === undefined ||
    predecessorImportResolution === undefined ||
    !resolutionIndexMatchesAuthority(resolutionIndex, {
      snapshotId: before.projectFactSnapshotId,
      derivationContextId: before.derivationContextId,
      importResolution: predecessorImportResolution,
    }) ||
    input.derivationContext.id !== before.derivationContextId
  ) {
    return { kind: "not-isolated", work: warmWork({ resolution: resolutionWork }) };
  }
  const candidateHits =
    resolutionIndex === undefined
      ? []
      : queriesForCandidate(resolutionIndex, path, observeResolution);
  const priorUnit = findSortedPath(before.semanticUnits, path);
  const existenceChanged = (priorUnit === undefined) !== (input.nextFile === undefined);
  if (
    existenceChanged &&
    (candidateHits.length > 0 || (dependencyIndex.incoming.get(path)?.length ?? 0) > 0)
  )
    return { kind: "not-isolated", work: warmWork({ resolution: resolutionWork }) };
  if (dependencyIndex.outgoing.get(path)?.some((edge) => edge.kind === "module")) {
    return { kind: "not-isolated", work: warmWork({ resolution: resolutionWork }) };
  }
  const nextFile = input.nextFile;
  if (nextFile !== undefined && nextFile.path !== path)
    throw new TypeError("changed source entry names another path");
  // Only the changed module's existence differs from the predecessor's path set.
  const knownPathsAfter: ProjectPathLookup = {
    has: (candidate) => {
      if (candidate === path) return nextFile !== undefined;
      const unit = findSortedPath(before.semanticUnits, candidate);
      return unit !== undefined && unit.unitKind !== "asset";
    },
  };
  let isolated: { readonly facts: ColdFactSnapshot; readonly work: DerivationWorkReport };
  // Derived as a resolution successor's first parse of this module would be, so a successor
  // reuses it (`parsed`). The predecessor's facts are current for every other module.
  try {
    isolated = await deriveBoundedOwnersV1(
      {
        files:
          nextFile === undefined
            ? []
            : [Object.freeze({ path, kind: nextFile.kind, bytes: nextFile.bytes })],
        derivationContext: input.derivationContext,
        autoRepair: input.autoRepair,
        urlImports: input.urlImports,
        recordStore: input.recordStore,
        authoringReprint: input.authoringReprint,
        templateFill: input.templateFill,
        knownPaths: knownPathsAfter,
        ownerFactsAt: (owner) =>
          knownPathsAfter.has(owner)
            ? RETAINED_CURRENT_OWNER_FACTS.get(before)?.get(owner)
            : undefined,
        ownerPaths: () => RETAINED_CURRENT_OWNER_FACTS.get(before)?.keys() ?? [],
        preflightAt: () => undefined,
      },
      signal,
    );
  } catch (error) {
    // An invariant failure of the bounded parse is not this edit's verdict: the successor
    // declines it to cold derivation, as for any bounded parse (`parseOwners`).
    if (signal.aborted || !invariantFailureV1(error)) throw error;
    return {
      kind: "not-isolated",
      work: mergeColdDerivationWork(
        error instanceof ColdDerivationFailure ? error.work : warmWork(),
        warmWork({ resolution: resolutionWork }),
      ),
    };
  }
  // The bounded derivation's diagnostics name no owner, so a row whose message names the changed
  // path (outside the stylesheet domain) refuses the isolated attempt.
  const namesChangedPath = (row: ColdFactDiagnostic) =>
    row.message.includes(path) && row.repair?.params.domain !== "stylesheet";
  const seed = nextFile !== undefined ? isolated.facts : undefined;
  // The one-unit derivation cannot determine the enclosing project's closure.
  // Its `true` value only means that the changed path was its whole temporary
  // input, so discard it and report closure from the final integrated facts.
  const withoutProvisionalWholeProject = (work: DerivationWorkReport): DerivationWorkReport =>
    work.wholeProjectAffected ? Object.freeze({ ...work, wholeProjectAffected: false }) : work;
  const withResolution = (work: DerivationWorkReport) =>
    mergeColdDerivationWork(
      withoutProvisionalWholeProject(work),
      warmWork({ resolution: resolutionWork }),
    );
  const notIsolated = () => ({
    kind: "not-isolated" as const,
    work: withResolution(isolated.work),
    ...(seed === undefined ? {} : { parsed: seed }),
  });
  try {
    const failure = isolated.facts.diagnostics.find(namesChangedPath);
    if (failure !== undefined) throw new ColdDerivationFailure(failure, isolated.work);
    const rawNextUnit =
      nextFile === undefined ? undefined : findSortedPath(isolated.facts.semanticUnits, path);
    if (nextFile !== undefined && rawNextUnit === undefined)
      throw new TypeError("changed semantic unit is unavailable");
    const priorDerivedFile = findSortedPath(before.derived.files, path);
    const nextDerivedFile =
      nextFile?.kind !== "module" ? undefined : findSortedPath(isolated.facts.derived.files, path);
    // The prior module names no project module (checked above) and its resolution facts are kept, so
    // a module that now names one (an import, `import()`, an `import("…")` type or a path reference)
    // is resolved by the successor.
    if (
      resolutionOwnerInputsV1(path, nextDerivedFile).some(
        ({ specifier }) =>
          !specifier.endsWith(".css") && classifyProjectSpecifier(path, specifier) !== "external",
      )
    ) {
      return notIsolated();
    }
    // Import nodes carry every import statement's target and bindings; the derived manifest adds
    // their routing.
    const importSignature = (file: DerivedProject["files"][number] | undefined) =>
      JSON.stringify({
        imports: file?.imports ?? [],
        statements:
          file === undefined
            ? []
            : moduleStatements(file.module.nf).flatMap((statement) =>
                isImportStatement(statement) ? [statement.id] : [],
              ),
      });
    if (importSignature(priorDerivedFile) !== importSignature(nextDerivedFile)) {
      return notIsolated();
    }
    // A changed classification surface (an export's server status or declaration kind class) can
    // change its importers' kinds and NF even when its public contract id does not (an `export const
    // getTodos = impl` gaining "use server"); the resolution successor re-derives them.
    const surfaceDelta = dataClassificationSurfaceDeltaV1(
      priorDerivedFile === undefined
        ? undefined
        : dataClassificationSurfaceV1(priorDerivedFile.module.nf),
      nextDerivedFile === undefined
        ? undefined
        : dataClassificationSurfaceV1(nextDerivedFile.module.nf),
    );
    if (
      (surfaceDelta.traces.size > 0 || surfaceDelta.kindClasses.size > 0) &&
      ((dependencyIndex.incoming.get(path)?.length ?? 0) > 0 || candidateHits.length > 0)
    ) {
      return notIsolated();
    }
    const successorFiles = persistentSortedArray(
      before.derived.files,
      [{ key: path, after: nextDerivedFile ?? null }],
      (file) => file.path,
    );
    const beforeView = nativeFactsViewOfV1(before);
    const successorView = nativeFactsViewOfDerivedV1({ files: successorFiles });
    if (
      JSON.stringify(semanticReferenceTargetsAtPath(beforeView, before.resolutions, path)) !==
      JSON.stringify(semanticReferenceTargetsAtPath(successorView, before.resolutions, path))
    ) {
      return notIsolated();
    }
    if (
      priorUnit !== undefined &&
      rawNextUnit !== undefined &&
      (publicContractIdForUnit(priorUnit, observeResolution) !==
        publicContractIdForUnit(rawNextUnit, observeResolution) ||
        pathRows(before.queries, path).length > 0 ||
        pathRows(before.routerActions, path).length > 0 ||
        pathRows(isolated.facts.queries, path).length > 0 ||
        pathRows(isolated.facts.routerActions, path).length > 0) &&
      ((dependencyIndex.incoming.get(path)?.length ?? 0) > 0 || candidateHits.length > 0)
    ) {
      return notIsolated();
    }
    let nextUnit = rawNextUnit;
    if (rawNextUnit !== undefined && priorUnit !== undefined) {
      nextUnit = semanticUnitWithV1(rawNextUnit, {
        resolutionFactIds: priorUnit.resolutionFactIds,
        diagnosticFactIds: priorUnit.diagnosticFactIds,
      });
      carrySemanticUnitIdentityV1(rawNextUnit, nextUnit);
    }
    // The one-unit derivation cannot resolve the module's stylesheet imports (equal import nodes
    // are checked above); its resolution-derived facts are the prior unit's.
    if (
      nextUnit !== undefined &&
      priorUnit?.normalizedLeaf.kind === "module" &&
      (nextDerivedFile === undefined
        ? undefined
        : moduleStatements(nextDerivedFile.module.nf).some((statement) => {
            if (!isImportStatement(statement)) return false;
            const target = importTargetOf(statement)!;
            return target.kind === "project" && target.target.endsWith(".css");
          })) === true
    ) {
      const retainedNext = nextUnit;
      nextUnit = semanticUnitWithV1(retainedNext, {
        reuseKey: semanticReuseKey(
          path,
          retainedNext.unitKind,
          retainedNext.contentId,
          input.derivationContext,
          priorUnit.reuseKey.resolvedDependencies,
        ),
        resolutionFactIds: priorUnit.resolutionFactIds,
        diagnosticFactIds: Object.freeze([]),
      });
      carrySemanticUnitIdentityV1(retainedNext, nextUnit);
    }
    let derived: FinalSemanticProjectV1 = Object.freeze({
      files: successorFiles,
      rewrites: mergeProjectRewrites(before.derived.rewrites, isolated.facts.derived.rewrites, [
        path,
      ]),
    });
    const normalizedUpdate = normalizedUnitSuccessor(
      before,
      nextUnit,
      isolated.facts.normalized,
      path,
      input.derivationContext,
    );
    const ownRows = <T extends { readonly path: string }>(rows: readonly T[]): readonly T[] => {
      const start = sortedPathIndex(rows, path).index;
      let end = start;
      while (rows[end]?.path === path) end += 1;
      return rows.slice(start, end);
    };
    const invalidationSchedule = scheduleSemanticInvalidationV1(
      [path],
      input.changedAssetPaths,
      [],
      resolutionIndex,
      resolutionIndex,
      beforeView,
      successorView,
      observeResolution,
    );
    derived = rebindRetainedCallableReachabilityV1(
      before.derived,
      derived,
      resolutionIndex,
      resolutionIndex,
      invalidationSchedule,
      observeResolution,
      path,
    );
    const semanticInventoryPaths = [
      ...new Set(invalidationSchedule.map((item) => item.owner)),
    ].sort(canonicalBytewiseCompare);
    const currentOwnerPaths = [
      ...new Set([
        ...semanticInventoryPaths,
        ...changedDerivedFileIdentityPathsV1(before.derived, derived),
      ]),
    ].sort(canonicalBytewiseCompare);
    const queries = replaceOwnedPathRows(
      before.queries,
      nextFile === undefined ? [] : ownRows(isolated.facts.queries),
      path,
    );
    const routerActions = replaceOwnedPathRows(
      before.routerActions,
      nextFile === undefined ? [] : ownRows(isolated.facts.routerActions),
      path,
    );
    const semanticUnits = persistentSortedArray(
      before.semanticUnits,
      [{ key: path, after: nextUnit ?? null }],
      (unit) => unit.path,
    );
    let readSet = RETAINED_READ_SET.get(before);
    const readSetWork = { read: 0, written: 0 };
    if (priorUnit === undefined || nextUnit === undefined) {
      readSet = updateReadSetPath(
        readSet,
        readSetPath(path),
        nextUnit === undefined
          ? null
          : digest("read-set-owner-v1", { path, resolutions: [], dependencies: [] }),
        readSetWork,
      );
    }
    let provisional: ColdFactSnapshot = Object.freeze({
      ...before,
      source: input.sourceTree,
      normalized: normalizedUpdate.normalized,
      derived,
      queries,
      routerActions,
      semanticUnits,
      roots: Object.freeze({
        ...before.roots,
        readSetRoot:
          priorUnit !== undefined && nextUnit !== undefined
            ? before.roots.readSetRoot
            : readSetRoot(readSet),
        queryUseSiteRoot: before.roots.queryUseSiteRoot,
        routerActionUseSiteRoot: before.roots.routerActionUseSiteRoot,
      }),
    });
    FACT_PATH_ROSTER.set(
      provisional,
      persistentSortedArray(
        FACT_PATH_ROSTER.get(before)!,
        [{ key: path, after: nextUnit === undefined ? null : path }],
        (value) => value,
      ),
    );
    RETAINED_DEPENDENCIES.set(provisional, dependencyIndex);
    copyRetainedResolution(before, provisional);
    copyRetainedCurrentOwnerFacts(before, provisional);
    RETAINED_READ_SET.set(provisional, readSet);
    const priorInventories = RETAINED_SEMANTIC_INVENTORIES.get(before);
    if (priorInventories === undefined) {
      throw new TypeError("retained semantic inventories are unavailable");
    }
    const inventoryWork = { ...emptySemanticInventoryWork() };
    const nextInventories = updateRetainedSemanticInventories(
      priorInventories,
      provisional,
      semanticInventoryPaths,
      (operation) => {
        inventoryWork[operation] += 1;
      },
      invalidationSchedule,
    );
    const indexedRoots = Object.freeze({
      ...provisional.roots,
      diagnosticRoot: nextInventories.diagnostics.rootId,
      queryUseSiteRoot: nextInventories.queries.rootId,
      routerActionUseSiteRoot: nextInventories.routerActions.rootId,
    });
    const priorProvisional = provisional;
    provisional = Object.freeze({
      ...provisional,
      roots: indexedRoots,
      projectFactSnapshotId: projectFactId(
        provisional.derivationContextId,
        provisional.source.manifest.manifestId,
        provisional.assets.manifest.manifestId,
        provisional.normalized.revision.normalizedProjectRevisionId,
        indexedRoots,
      ),
    });
    FACT_PATH_ROSTER.set(
      provisional,
      persistentSortedArray(
        FACT_PATH_ROSTER.get(before)!,
        [{ key: path, after: nextUnit === undefined ? null : path }],
        (value) => value,
      ),
    );
    RETAINED_DEPENDENCIES.set(provisional, dependencyIndex);
    copyRetainedResolution(priorProvisional, provisional);
    copyRetainedCurrentOwnerFacts(priorProvisional, provisional);
    RETAINED_READ_SET.set(provisional, readSet);
    RETAINED_SEMANTIC_INVENTORIES.set(provisional, nextInventories);
    RETAINED_CURRENT_OWNER_FACTS.set(
      provisional,
      updateCurrentOwnerFactIndex(
        RETAINED_CURRENT_OWNER_FACTS.get(before) ??
          (() => {
            throw new TypeError("retained current-owner fact index is unavailable");
          })(),
        provisional,
        currentOwnerPaths,
      ),
    );
    const facts = retargetProjectFacts(provisional, {
      source: input.sourceTree,
      semanticUnits,
      changedSourcePaths: [path],
      changedAssetPaths: input.changedAssetPaths,
      semanticInventoriesCurrent: true,
      invalidationSchedule,
      observeImpactGaps: observeImpactGapAsResolution(observeResolution),
    });
    return Object.freeze({
      kind: "prepared",
      facts,
      work: mergeColdDerivationWork(
        {
          ...withoutProvisionalWholeProject(isolated.work),
          affectedSourceUnits: 0,
          affectedSubjects: 0,
        },
        warmWork({
          contentProjection: input.contentProjection,
          resolution: resolutionWork,
          affectedSourceUnits: facts.impact.affectedPaths.filter(
            (owner) => findSortedPath(facts.semanticUnits, owner)?.unitKind !== "asset",
          ).length,
          affectedSubjects: facts.impact.affectedPaths.length,
          normalizedLeavesRead: normalizedUpdate.leavesRead,
          normalizedLeavesWritten: normalizedUpdate.leavesWritten,
          normalizedTreeNodesRead: normalizedUpdate.treeNodesRead,
          normalizedTreeNodesWritten: normalizedUpdate.treeNodesWritten,
          queryUseSiteRowsHashed: 0,
          routerActionUseSiteRowsHashed: 0,
          semanticInventories: inventoryWork,
          readSetTreeNodesRead: readSetWork.read,
          readSetTreeNodesWritten: readSetWork.written,
          wholeProjectAffected: facts.impact.unchangedPaths.length === 0,
        }),
      ),
    });
  } catch (error) {
    if (error instanceof ColdDerivationFailure) {
      throw new ColdDerivationFailure(error.cause, withResolution(error.work));
    }
    throw new ColdDerivationFailure(error, withResolution(isolated.work));
  }
}

function observeResolutionWork(work: {
  -readonly [K in keyof ResolutionWork]: number;
}): ResolutionWorkObserver {
  return (operation) => {
    work[operation] += 1;
    resolutionPreparationObserver?.(operation);
  };
}

let resolutionPreparationObserver: ResolutionWorkObserver | undefined;

export async function observeResolutionPreparationV1<T>(
  observe: ResolutionWorkObserver,
  operation: () => Promise<T>,
): Promise<T> {
  if (resolutionPreparationObserver !== undefined) {
    throw new TypeError("resolution preparation observation cannot be nested");
  }
  resolutionPreparationObserver = observe;
  try {
    return await operation();
  } finally {
    resolutionPreparationObserver = undefined;
  }
}

function resolutionDiagnostics(rows: readonly ColdResolutionFact[]): readonly ColdFactDiagnostic[] {
  return Object.freeze(
    rows.flatMap((row) =>
      row.status === "resolved"
        ? []
        : [
            Object.freeze({
              code: "KST_UNRESOLVED_IMPORT",
              fault: "user" as const,
              message: `import ${JSON.stringify(row.specifier)} from ${row.sourcePath} is ${row.status}`,
              repair: Object.freeze({
                id: "fix-import",
                params: Object.freeze({
                  name: row.specifier,
                  candidates: row.candidates,
                  domain: row.domain,
                }),
              }),
            }),
          ],
    ),
  );
}

async function deriveResolutionSuccessor(
  before: ColdFactSnapshot,
  input: {
    readonly sourceTree: ProjectSourceTreeV1;
    readonly derivationContext: ResolvedDerivationContextV1;
    readonly changedSourcePaths: readonly string[];
    readonly changedAssetPaths: readonly string[];
    readonly mutations: ReadonlyMap<
      string,
      {
        readonly after: {
          readonly kind: "module" | "stylesheet";
          readonly bytes: Uint8Array;
        } | null;
      }
    >;
    readonly nextFiles: ReadonlyMap<
      string,
      { readonly path: string; readonly kind: "module" | "stylesheet"; readonly bytes: Uint8Array }
    >;
    readonly contentProjection: DerivationWorkCounts["contentProjection"];
    /** Effective auto-repair; absent is off. */
    readonly autoRepair?: boolean;
    readonly urlImports?: NormalizeProjectOptions["urlImports"];
    /** The project's record store: a parse reads the records its texts name. */
    readonly recordStore: CatalogRecordReadsV1;
    /** Auto-reprint of the changed files; absent is off. */
    readonly authoringReprint?: AuthoringReprintV1;
    readonly templateFill?: ProjectOperationsDerivationV1;
    /** The isolated attempt's derivation of the one changed module (`deriveIsolatedSourceSuccessor`). */
    readonly seedParsed?: { readonly path: string; readonly facts: ColdFactSnapshot };
  },
  signal: AbortSignal,
): Promise<
  | {
      readonly kind: "prepared";
      readonly facts: ColdFactSnapshot;
      readonly work: DerivationWorkReport;
    }
  | {
      readonly kind: "cold-required";
      readonly work: DerivationWorkReport;
    }
> {
  const resolutionWork = { ...emptyResolutionWork() };
  const observe = observeResolutionWork(resolutionWork);
  const semanticInventoryWork = { ...emptySemanticInventoryWork() };
  const observeSemanticInventory: SemanticInventoryObserver = (operation) => {
    semanticInventoryWork[operation] += 1;
  };
  let parseWork = warmWork();
  const failed = (error: unknown): never => {
    throw new ColdDerivationFailure(
      failureCause(error),
      mergeColdDerivationWork(
        mergeColdDerivationWork(parseWork, failureWork(error, warmWork())),
        warmWork({
          contentProjection: input.contentProjection,
          resolution: resolutionWork,
          semanticInventories: semanticInventoryWork,
        }),
      ),
    );
  };
  const fallback = (): {
    readonly kind: "cold-required";
    readonly work: DerivationWorkReport;
  } => {
    resolutionWork.resolutionFallbacks += 1;
    return {
      kind: "cold-required",
      work: mergeColdDerivationWork(
        parseWork,
        warmWork({
          contentProjection: input.contentProjection,
          resolution: resolutionWork,
          semanticInventories: semanticInventoryWork,
        }),
      ),
    };
  };
  try {
    const sourceIndex = RETAINED_CONTENT_INDEXES.get(before.semanticUnits)?.source;
    if (sourceIndex === undefined) return fallback();
    const existing = RETAINED_RESOLUTION_INDEX.get(before);
    if (existing === undefined) return fallback();
    const predecessorImportResolution = importResolutionAuthorityOf(before, existing);
    // A warm derivation keeps its predecessor's context.
    if (
      input.derivationContext.id !== before.derivationContextId ||
      predecessorImportResolution === undefined ||
      !resolutionIndexMatchesAuthority(existing, {
        snapshotId: before.projectFactSnapshotId,
        derivationContextId: before.derivationContextId,
        importResolution: predecessorImportResolution,
      })
    )
      return fallback();
    const sourcePathAfter = (path: string): boolean => {
      if (input.nextFiles.has(path)) return true;
      const mutation = input.mutations.get(path);
      if (mutation !== undefined) return mutation.after !== null;
      const entry = lookupContentIndex(sourceIndex, path, () => {});
      return entry !== undefined && entry.kind !== "asset";
    };
    const existsAfter = (path: string): boolean => {
      const exists = sourcePathAfter(path);
      if (!input.nextFiles.has(path) && !input.mutations.has(path)) observe("candidateDomainReads");
      return exists;
    };
    // Authored-source resolution reads the path set, not a resolution candidate domain.
    const knownPathsAfter = { has: sourcePathAfter };
    const contentChanged = new Set(input.changedSourcePaths);
    const bytesFor = (
      path: string,
    ): { readonly kind: "module" | "stylesheet"; readonly bytes: Uint8Array } | undefined => {
      const next = input.nextFiles.get(path);
      if (next !== undefined) return next;
      const mutation = input.mutations.get(path);
      // A removed module has no bytes in the successor, so a bounded parse leaves it out.
      if (mutation !== undefined) return mutation.after ?? undefined;
      const unit = findSortedPath(before.semanticUnits, path);
      if (unit !== undefined && unit.unitKind !== "asset") {
        return { kind: unit.unitKind, bytes: unit.bytes };
      }
      const entry = lookupContentIndex(sourceIndex, path, () => {});
      if (entry === undefined || entry.kind === "asset") return undefined;
      return { kind: entry.kind, bytes: entry.readBytes() };
    };
    const parsedOwners = new Map<string, ColdFactSnapshot>();
    let seedParsed = input.seedParsed;
    let isolated: ColdFactSnapshot | undefined;
    const currentOwnerFactsAt = (path: string): CurrentOwnerIndexedFactsV1 | undefined => {
      // A module absent from the successor has no facts, even where the predecessor had some.
      if (!sourcePathAfter(path)) return undefined;
      const parsed = parsedOwners.get(path);
      return (
        (parsed === undefined ? undefined : RETAINED_CURRENT_OWNER_FACTS.get(parsed)?.get(path)) ??
        RETAINED_CURRENT_OWNER_FACTS.get(before)?.get(path)
      );
    };
    const unitAt = (path: string): SemanticProjectUnitFactsV1 | undefined => {
      const parsed = parsedOwners.get(path);
      return findSortedPath((parsed ?? before).semanticUnits, path);
    };
    const identityFor = (path: string): string | null => {
      const unit = unitAt(path);
      if (unit === undefined || unit.unitKind === "asset") return null;
      return publicContractIdForUnit(unit, observe);
    };
    type ParsedOwnersBatch = SemanticRedriveBatchV1<DerivedProject["files"][number]> & {
      readonly facts: ColdFactSnapshot | undefined;
      readonly work: DerivationWorkReport;
    };
    const outcome = await redriveSemanticSuccessorV1<ParsedOwnersBatch>({
      index: existing,
      changed: input.changedSourcePaths,
      removed: (path) => input.mutations.get(path)?.after === null,
      generatedModules: input.derivationContext.admissionConfiguration.routing?.pages === "files",
      sourcePathAfter,
      existsAfter,
      existsBefore: (path) => findSortedPath(before.semanticUnits, path) !== undefined,
      fileBefore: (path) => findSortedPath(before.derived.files, path),
      contractBefore: (path) => {
        const unit = findSortedPath(before.semanticUnits, path);
        return unit === undefined || unit.unitKind === "asset"
          ? null
          : publicContractIdForUnit(unit, observe);
      },
      parsedFile: (path) => {
        const parsed = parsedOwners.get(path);
        return parsed === undefined ? undefined : findSortedPath(parsed.derived.files, path);
      },
      parsedContract: identityFor,
      exportNamesAfter: (path) =>
        exportNamesForOwner(
          findSortedPath((parsedOwners.get(path) ?? before).derived.files, path)?.module.nf,
          unitAt(path),
        ),
      currentExportNames: (path) => currentOwnerFactsAt(path)?.exportedNames ?? [],
      /**
       * One bounded derivation against the current successor. Imports of unparsed modules are
       * answered from their accepted NF (`resolveOutsideImports`).
       */
      async parse(paths, preflightAt) {
        const files = paths.flatMap((path) => {
          const file = bytesFor(path);
          return file === undefined
            ? []
            : [Object.freeze({ path, kind: file.kind, bytes: file.bytes })];
        });
        // The isolated attempt derived exactly this first parse (`deriveBoundedOwnersV1`); its work is
        // already reported with the attempt's. Only the first parse may use it.
        const seed = seedParsed;
        seedParsed = undefined;
        if (files.length === 0) {
          return {
            files: [],
            inputPaths: new Set<string>(),
            ownerPaths: [],
            facts: undefined,
            work: warmWork(),
          };
        }
        const parsedPaths = new Set(files.map((file) => file.path));
        const seeded = seed !== undefined && files.length === 1 && files[0]!.path === seed.path;
        const derived = seeded
          ? { facts: seed.facts, work: warmWork() }
          : await deriveBoundedOwnersV1(
              {
                files,
                derivationContext: input.derivationContext,
                autoRepair: input.autoRepair,
                urlImports: input.urlImports,
                recordStore: input.recordStore,
                authoringReprint: input.authoringReprint,
                templateFill: input.templateFill,
                knownPaths: knownPathsAfter,
                ownerFactsAt: currentOwnerFactsAt,
                // A module parsed earlier in this successor may not exist in the predecessor.
                ownerPaths: () =>
                  new Set([
                    ...(RETAINED_CURRENT_OWNER_FACTS.get(before)?.keys() ?? []),
                    ...parsedOwners.keys(),
                  ]),
                preflightAt,
              },
              signal,
            );
        const innerResolution = sumResolutionWork(resolutionWork, derived.work.resolution);
        for (const key of Object.keys(emptyResolutionWork()) as (keyof ResolutionWork)[]) {
          resolutionWork[key] = innerResolution[key];
        }
        return Object.freeze({
          files: derived.facts.derived.files,
          inputPaths: parsedPaths,
          ownerPaths: derived.facts.semanticUnits.map((unit) => unit.path),
          facts: derived.facts,
          work: warmWork({
            contentProjection: derived.work.contentProjection,
            parsedSourceUnits: derived.work.parsedSourceUnits,
            declarationSummaryUnits: derived.work.declarationSummaryUnits,
            normalizedLeavesWritten: derived.work.normalizedLeavesWritten,
            normalizedTreeNodesWritten: derived.work.normalizedTreeNodesWritten,
            queryUseSiteRowsHashed: derived.work.queryUseSiteRowsHashed,
            routerActionUseSiteRowsHashed: derived.work.routerActionUseSiteRowsHashed,
            readSetTreeNodesRead: derived.work.readSetTreeNodesRead,
            readSetTreeNodesWritten: derived.work.readSetTreeNodesWritten,
          }),
        });
      },
      absorb(batch) {
        if (batch === undefined) return;
        parseWork = mergeColdDerivationWork(parseWork, batch.work);
        if (batch.facts === undefined) return;
        isolated =
          isolated === undefined ? batch.facts : mergeParsedOwnerFacts(isolated, batch.facts);
        for (const unit of batch.facts.semanticUnits) parsedOwners.set(unit.path, batch.facts);
      },
      // An invariant failure of a bounded parse, such as support modules that disagree, declines to
      // cold derivation, which reports a genuine fault itself.
      parseFailure(failure) {
        if (!signal.aborted && invariantFailureV1(failure)) {
          if (failure instanceof ColdDerivationFailure)
            parseWork = mergeColdDerivationWork(parseWork, failure.work);
          return new WarmDerivationDecline(failure);
        }
        return failure;
      },
      refuse(diagnostic) {
        throw new ColdDerivationFailure(diagnostic, warmWork());
      },
      observe,
    });
    if (outcome.kind === "declined") return fallback();
    const {
      index,
      queryMutations,
      resolutionChangedOwners,
      scheduledResolutionOwners,
      redriven,
      rederived,
    } = outcome;
    const resolutionRows = index.bound.queries;
    const dependencyRows = index.bound.edges;
    // One successor of the derived file roster: the last mutation of a path decides it.
    const derivedFileMutations = new Map<string, (typeof before.derived.files)[number] | null>();
    let derivedRewrites = before.derived.rewrites;
    for (const path of [...contentChanged].sort(canonicalBytewiseCompare)) {
      if (input.mutations.get(path)?.after !== null) continue;
      derivedFileMutations.set(path, null);
      derivedRewrites = mergeProjectRewrites(derivedRewrites, [], [path]);
    }
    for (const path of redriven) {
      if (!rederived(path)) continue;
      const nextFile =
        input.nextFiles.get(path) ??
        (input.mutations.get(path)?.after === null ? undefined : bytesFor(path));
      const nextDerived =
        isolated === undefined || nextFile === undefined || nextFile.kind !== "module"
          ? undefined
          : findSortedPath(isolated.derived.files, path);
      derivedFileMutations.set(path, nextDerived ?? null);
      derivedRewrites = mergeProjectRewrites(derivedRewrites, isolated?.derived.rewrites ?? [], [
        path,
      ]);
    }
    const derivedFiles = persistentSortedArray(
      before.derived.files,
      [...derivedFileMutations].map(([key, after]) => ({ key, after })),
      (file) => file.path,
    );
    let derived: FinalSemanticProjectV1 = Object.freeze({
      files: derivedFiles,
      rewrites: derivedRewrites,
    });
    const targetIds = new Map<string, string>();
    const rememberIdentity = (path: string): void => {
      if (targetIds.has(path)) return;
      const id = identityFor(path);
      if (id !== null) targetIds.set(path, id);
    };
    for (const path of [...contentChanged, ...redriven]) rememberIdentity(path);
    for (const owner of redriven) {
      for (const row of queriesForSource(index, owner, observe)) {
        if (row.targetPath !== null) rememberIdentity(row.targetPath);
      }
    }
    // A patched leaf names its import targets' identities, as cold derivation does for every module.
    const targetIdOf = (path: string): string => {
      rememberIdentity(path);
      return targetIds.get(path) ?? path;
    };
    let semanticUnits = before.semanticUnits;
    const normalizedMutations: { path: string; after: NormalizedProjectTreeLeafV2 | null }[] = [];
    let material = before.normalized.material;
    for (const path of [
      ...new Set([...contentChanged, ...redriven, ...resolutionChangedOwners]),
    ].sort(canonicalBytewiseCompare)) {
      let nextFile =
        input.mutations.get(path)?.after === null
          ? undefined
          : contentChanged.has(path) || (redriven.includes(path) && rederived(path))
            ? isolated === undefined
              ? undefined
              : findSortedPath(isolated.semanticUnits, path)
            : findSortedPath(before.semanticUnits, path);
      if (nextFile?.normalizedLeaf.kind === "module") {
        const derivedFile = findSortedPath(derived.files, path);
        if (
          derivedFile !== undefined &&
          derivedFile.module.nf.id !== nextFile.normalizedLeaf.nfId
        ) {
          throw new TypeError(
            `warm normalized leaf of ${JSON.stringify(path)} disagrees with its derived module`,
          );
        }
        if (derivedFile !== undefined) {
          const rawNext = nextFile;
          const patchedLeaf = Object.freeze({
            ...rawNext.normalizedLeaf,
            imports: moduleImports(
              derivedFile,
              targetIdOf,
              input.derivationContext.admissionConfiguration.routing?.pages === "files",
            ),
          });
          const rows = queriesForSource(index, path, observe);
          const patched = semanticUnitWithV1(rawNext, {
            normalizedLeaf: patchedLeaf,
            reuseKey: semanticReuseKey(
              rawNext.path,
              rawNext.unitKind,
              rawNext.contentId,
              input.derivationContext,
              rows.map(
                (row) =>
                  `${row.specifier}\0${row.status}\0${row.targetId ?? ""}\0${row.candidates.join("\0")}`,
              ),
            ),
            resolutionFactIds: Object.freeze(
              rows.map((row) => {
                const id = digest("semantic-resolution-fact", row);
                observe("resolutionFactHashes");
                return id;
              }),
            ),
          });
          carrySemanticUnitIdentityV1(rawNext, patched);
          nextFile = patched;
        }
      }
      const prior = findSortedPath(before.semanticUnits, path);
      const priorId = normalizedMaterialId(prior);
      const nextId = normalizedMaterialId(nextFile);
      if (priorId !== nextId) {
        // Earlier paths of this change are already current in `semanticUnits`;
        // later ones remove their own prior material when they are applied.
        if (priorId !== undefined && !normalizedMaterialShared(semanticUnits, path, priorId)) {
          const priorAt = findSortedMaterial(
            material,
            prior!.unitKind as "module" | "stylesheet",
            priorId,
          );
          if (priorAt >= 0) material = persistentSplice(material, priorAt, 1, []);
        }
        if (
          nextId !== undefined &&
          findSortedMaterial(material, nextFile!.unitKind as "module" | "stylesheet", nextId) < 0
        ) {
          const sourceFacts = parsedOwners.get(path) ?? isolated;
          const nextAt =
            sourceFacts === undefined
              ? -1
              : findSortedMaterial(
                  sourceFacts.normalized.material,
                  nextFile!.unitKind as "module" | "stylesheet",
                  nextId,
                );
          const nextMaterial = sourceFacts?.normalized.material[nextAt];
          if (nextMaterial !== undefined) {
            let low = 0;
            let high = material.length;
            while (low < high) {
              const middle = (low + high) >>> 1;
              if (material[middle]!.id <= nextMaterial.id) low = middle + 1;
              else high = middle;
            }
            material = persistentSplice(material, low, 0, [nextMaterial]);
          }
        }
      }
      semanticUnits = persistentSortedArray(
        semanticUnits,
        [{ key: path, after: nextFile ?? null }],
        (unit) => unit.path,
      );
      normalizedMutations.push({
        path,
        after: nextFile === undefined ? null : normalizedProjectTreeLeafV2(nextFile.normalizedLeaf),
      });
    }
    const normalizedUpdate = updateNormalizedPublication(
      before.normalized,
      normalizedMutations,
      material,
      input.derivationContext,
    );
    const invalidationSchedule = scheduleSemanticInvalidationV1(
      input.changedSourcePaths,
      input.changedAssetPaths,
      scheduledResolutionOwners,
      existing,
      index,
      nativeFactsViewOfV1(before),
      nativeFactsViewOfDerivedV1(derived),
      observe,
    );
    derived = rebindRetainedCallableReachabilityV1(
      before.derived,
      derived,
      existing,
      index,
      invalidationSchedule,
      observe,
    );
    const affectedSourcePaths = Object.freeze(
      invalidationSchedule
        .map((item) => item.owner)
        .filter((path) => {
          const unit = findSortedPath(semanticUnits, path);
          return unit !== undefined && unit.unitKind !== "asset";
        }),
    );
    const successorView = nativeFactsViewOfDerivedV1(derived);
    const { queries: recomputedQueries, routerActions: recomputedRouterActions } =
      nativeUseSiteInventoriesV1(successorView, affectedSourcePaths, affectedSourcePaths);
    let queries = before.queries;
    let routerActions = before.routerActions;
    for (const path of affectedSourcePaths) {
      queries = replaceOwnedPathRows(queries, pathRows(recomputedQueries, path), path);
      routerActions = replaceOwnedPathRows(
        routerActions,
        pathRows(recomputedRouterActions, path),
        path,
      );
    }
    let diagnostics = before.diagnostics;
    for (const path of affectedSourcePaths) {
      // As in cold facts: one KST_UNRESOLVED_IMPORT per unresolved query of the path, then its router violations.
      const next = Object.freeze([
        ...resolutionDiagnostics(queriesForSource(index, path, observe)),
        ...routerQueryAuthorityDiagnosticsV1(
          successorView,
          findSortedPath(derived.files, path),
          path,
        ),
      ]);
      diagnostics = replaceOwnedDiagnosticRows(diagnostics, next, path, observeSemanticInventory);
    }
    let readSet = RETAINED_READ_SET.get(before);
    const readSetWork = { read: 0, written: 0 };
    for (const path of [
      ...new Set([...contentChanged, ...redriven, ...resolutionChangedOwners]),
    ].sort(canonicalBytewiseCompare)) {
      const nextUnit = findSortedPath(semanticUnits, path);
      readSet = updateReadSetPath(
        readSet,
        readSetPath(path),
        nextUnit === undefined
          ? null
          : digest("read-set-owner-v1", {
              path,
              resolutions: queriesForSource(index, path, observe),
              dependencies: outgoingResolutionEdges(index, path, observe),
            }),
        readSetWork,
      );
    }
    const dependencyPaths = new Set<string>([...contentChanged, ...redriven]);
    for (const mutation of queryMutations) {
      const rows = [
        ...(mutation.before === undefined ? [] : edgesForResolutionQuery(mutation.before)),
        ...(mutation.after === null ? [] : edgesForResolutionQuery(mutation.after)),
      ];
      for (const edge of rows) {
        dependencyPaths.add(edge.from);
        dependencyPaths.add(edge.to);
      }
    }
    const provisional: ColdFactSnapshot = Object.freeze({
      ...before,
      derivationContextId: input.derivationContext.id,
      admissionConfiguration: input.derivationContext.admissionConfiguration,
      source: input.sourceTree,
      normalized: normalizedUpdate.normalized,
      derived,
      resolutions: resolutionRows,
      dependencies: dependencyRows,
      queries,
      routerActions,
      diagnostics,
      semanticUnits,
      roots: Object.freeze({
        ...before.roots,
        readSetRoot: readSetRoot(readSet),
        diagnosticRoot: before.roots.diagnosticRoot,
        queryUseSiteRoot: before.roots.queryUseSiteRoot,
        routerActionUseSiteRoot: before.roots.routerActionUseSiteRoot,
      }),
    });
    const rosterMutations = [...contentChanged].map((path) =>
      Object.freeze({
        key: path,
        after: findSortedPath(semanticUnits, path) === undefined ? null : path,
      }),
    );
    FACT_PATH_ROSTER.set(
      provisional,
      persistentSortedArray(FACT_PATH_ROSTER.get(before)!, rosterMutations, (value) => value),
    );
    RETAINED_DEPENDENCIES.set(
      provisional,
      successorDependencyIndex(retainedDependencies(before), index, dependencyPaths, observe),
    );
    RETAINED_READ_SET.set(provisional, readSet);
    retainResolutionSuccessor(before, provisional, index, queryMutations);
    const facts = retargetProjectFacts(provisional, {
      source: input.sourceTree,
      semanticUnits,
      normalized: normalizedUpdate.normalized,
      changedSourcePaths: input.changedSourcePaths,
      changedAssetPaths: input.changedAssetPaths,
      semanticInventoryBase: before,
      semanticInventoryPaths: [...new Set(invalidationSchedule.map((item) => item.owner))].sort(
        canonicalBytewiseCompare,
      ),
      currentOwnerPaths: [
        ...new Set([
          ...invalidationSchedule.map((item) => item.owner),
          ...changedDerivedFileIdentityPathsV1(before.derived, derived),
        ]),
      ].sort(canonicalBytewiseCompare),
      invalidationSchedule,
      observeSemanticInventory,
      observeImpactGaps: observeImpactGapAsResolution(observe),
    });
    retainResolutionIndex(facts, observe, input.derivationContext.importResolution.authorityId);
    const createdSourceUnits = input.changedSourcePaths.filter(
      (path) =>
        findSortedPath(before.semanticUnits, path) === undefined &&
        findSortedPath(facts.semanticUnits, path)?.unitKind !== "asset",
    ).length;
    const sourceUnionCount = before.source.manifest.fileCount + createdSourceUnits;
    const invalidatedSourceCount = new Set(
      invalidationSchedule.flatMap((item) => {
        const beforeUnit = findSortedPath(before.semanticUnits, item.owner);
        const afterUnit = findSortedPath(facts.semanticUnits, item.owner);
        return (beforeUnit !== undefined && beforeUnit.unitKind !== "asset") ||
          (afterUnit !== undefined && afterUnit.unitKind !== "asset")
          ? [item.owner]
          : [];
      }),
    ).size;
    return Object.freeze({
      kind: "prepared",
      facts,
      work: mergeColdDerivationWork(
        parseWork,
        warmWork({
          contentProjection: input.contentProjection,
          resolution: resolutionWork,
          semanticInventories: semanticInventoryWork,
          affectedSourceUnits: facts.impact.affectedPaths.filter(
            (path) => findSortedPath(facts.semanticUnits, path)?.unitKind !== "asset",
          ).length,
          affectedSubjects: facts.impact.affectedPaths.length,
          wholeProjectAffected: invalidatedSourceCount === sourceUnionCount,
          normalizedLeavesRead: normalizedUpdate.leavesRead,
          normalizedLeavesWritten: normalizedUpdate.leavesWritten,
          normalizedTreeNodesRead: normalizedUpdate.treeNodesRead,
          normalizedTreeNodesWritten: normalizedUpdate.treeNodesWritten,
          queryUseSiteRowsHashed: 0,
          routerActionUseSiteRowsHashed: 0,
          readSetTreeNodesRead: readSetWork.read,
          readSetTreeNodesWritten: readSetWork.written,
        }),
      ),
    });
  } catch (error) {
    if (error instanceof WarmDerivationDecline) return fallback();
    if (error instanceof ColdDerivationFailure) {
      throw new ColdDerivationFailure(
        error.cause,
        mergeColdDerivationWork(
          mergeColdDerivationWork(parseWork, error.work),
          warmWork({
            contentProjection: input.contentProjection,
            resolution: resolutionWork,
            semanticInventories: semanticInventoryWork,
          }),
        ),
      );
    }
    return failed(error);
  }
}

/** The callee subtree of the call at `occurrence` (a `Call`, an `OptionalChain` or its `ChainCall`). */
function calleeRootV1(
  module: NormNode,
  occurrence: readonly number[],
): readonly number[] | undefined {
  const node = nodeAtPath(module, occurrence);
  if (node === undefined) return undefined;
  if (Call.is(node)) return [...occurrence, Call.slots.callee];
  if (OptionalChain.is(node)) return [...occurrence, OptionalChain.slots.base];
  if (ChainCall.is(node)) return [...occurrence.slice(0, -1), OptionalChain.slots.base];
  return undefined;
}

function hasPrefix(occurrence: readonly number[], prefix: readonly number[]): boolean {
  return (
    prefix.length <= occurrence.length &&
    prefix.every((value, index) => occurrence[index] === value)
  );
}

/**
 * Uses of each declaration in `targets` (by `nativeTargetKeyV1`) in modules `sourcePaths`: a call
 * whose edge reaches it (`invocation`), anchored at the reference in its callee when there is one,
 * and every other reference whose value it is (`binding`). Rows name occurrences and keys.
 */
function nativeUseSitesV1(
  view: NativeFactsViewV1,
  targets: ReadonlySet<string>,
  sourcePaths: readonly string[],
): ReadonlyMap<string, readonly ColdInvocationUseSite[]> {
  const byTarget = new Map<string, ColdInvocationUseSite[]>();
  if (targets.size === 0) return byTarget;
  const add = (
    key: string,
    kind: ColdInvocationUseSite["kind"],
    path: string,
    occurrence: readonly number[],
    target: NativeTargetV1,
  ) => {
    const value = { kind, path, occurrence, target };
    const row = Object.freeze({ ...value, id: digest("native-use-site", value) });
    const rows = byTarget.get(key);
    if (rows === undefined) byTarget.set(key, [row]);
    else rows.push(row);
  };
  for (const path of sourcePaths) {
    const module = view.moduleAt(path);
    if (module === undefined) continue;
    const callees: {
      readonly key: string;
      readonly call: readonly number[];
      readonly callee: readonly number[] | undefined;
      used: boolean;
    }[] = [];
    for (const call of view.calls(path)) {
      if (call.edge === null) continue;
      const key = nativeTargetKeyV1(call.edge.target);
      if (targets.has(key))
        callees.push({
          key,
          call: call.occurrence,
          callee: calleeRootV1(module, call.occurrence),
          used: false,
        });
    }
    for (const reference of view.references(path)) {
      const key = nativeTargetKeyV1(reference.value);
      if (!targets.has(key)) continue;
      const invoking = callees.find(
        (row) =>
          row.key === key &&
          row.callee !== undefined &&
          hasPrefix(reference.occurrence, row.callee),
      );
      if (invoking !== undefined) invoking.used = true;
      add(
        key,
        invoking === undefined ? "binding" : "invocation",
        path,
        reference.occurrence,
        reference.value,
      );
    }
    for (const row of callees) {
      if (!row.used) add(row.key, "invocation", path, row.call, view.targetAt(path, row.call));
    }
  }
  return byTarget;
}

/**
 * Router `query` declarations and Router `action` calls of `ownerPaths`, each with its uses in
 * `sourcePaths`. A row names its call by occurrence and the declaration it makes by native target key, so
 * an edit to another module leaves its id unchanged unless a use changes.
 */
function nativeUseSiteInventoriesV1(
  view: NativeFactsViewV1,
  ownerPaths: readonly string[],
  sourcePaths: readonly string[],
): Readonly<{ queries: readonly ColdQueryUseSite[]; routerActions: readonly ColdRouterUseSite[] }> {
  const calls = ownerPaths.flatMap((path) =>
    view.calls(path).flatMap((call) => {
      const native = call.native;
      if (native === null) return [];
      if (
        native.kind !== "query" &&
        !(
          native.kind === "native" &&
          native.package === "@solidjs/router" &&
          native.export === "action"
        )
      )
        return [];
      const declaration = view.targetAt(path, call.occurrence);
      return [
        {
          path,
          occurrence: call.occurrence,
          native,
          declaration,
          key: nativeTargetKeyV1(declaration),
        },
      ];
    }),
  );
  const uses = nativeUseSitesV1(view, new Set(calls.map((row) => row.key)), sourcePaths);
  const queries: ColdQueryUseSite[] = [];
  const routerActions: ColdRouterUseSite[] = [];
  for (const row of calls) {
    const rowUses = Object.freeze([...(uses.get(row.key) ?? [])]);
    if (row.native.kind === "query") {
      const value = {
        path: row.path,
        occurrence: row.occurrence,
        declaration: row.declaration,
        queryKey: row.native.queryKey,
        uses: rowUses,
      };
      queries.push(Object.freeze({ ...value, id: digest("query-use-site", value) }));
    } else {
      const value = {
        path: row.path,
        occurrence: row.occurrence,
        declaration: row.declaration,
        uses: rowUses,
      };
      routerActions.push(Object.freeze({ ...value, id: digest("router-action-use-site", value) }));
    }
  }
  return Object.freeze({
    queries: Object.freeze(queries),
    routerActions: Object.freeze(routerActions),
  });
}

/**
 * KST_INTERNAL_FAULT for `path`'s Router query authority violations (a system fault: the classification pass
 * admits no such use). Located at the recorded span of the violation or its nearest ancestor.
 */
function routerQueryAuthorityDiagnosticsV1(
  view: NativeFactsViewV1,
  file: DerivedProject["files"][number] | undefined,
  path: string,
): readonly ColdFactDiagnostic[] {
  const violations = view.violations(path);
  if (violations.length === 0) return Object.freeze([]);
  const normalized = file === undefined ? undefined : normalizedSourceFileForDerivedV1(file);
  return Object.freeze(
    violations.map((row) => {
      const start =
        (normalized === undefined ? undefined : nativeNearestSpanOfV1(normalized, row.occurrence))
          ?.start ?? 0;
      return Object.freeze({
        code: "KST_INTERNAL_FAULT",
        fault: "system" as const,
        message: `native Router query authority violation ${row.reason} at ${path}:${start}`,
        repair: Object.freeze({
          id: "report-system-fault",
          params: Object.freeze({ reason: row.reason, path, start }),
        }),
      });
    }),
  );
}

/** Independent cold oracle. Its complete immutable input determines all work. */
export async function deriveColdProjectFacts(
  input: {
    readonly source: CompleteCanonicalProjectSourceV1;
    readonly assets: CompleteCanonicalProjectAssetsV1;
    readonly derivationContext: ResolvedDerivationContextV1;
    readonly changedSourcePaths?: readonly string[];
    readonly changedAssetPaths?: readonly string[];
    /** Independent accepted facts used only to derive cold successor closure truth. */
    readonly predecessorFacts?: ColdFactSnapshot;
    readonly coldReason?: ColdReason;
    /** Effective auto-repair; absent is off. Cold paths never reprint. */
    readonly autoRepair?: boolean;
    readonly urlImports?: NormalizeProjectOptions["urlImports"];
    /** The project's record store: a parse reads the records its texts name. */
    readonly recordStore: CatalogRecordReadsV1;
    /** Restart restore; a mismatch throws instead of normalizing. */
    readonly restoredNormalization?: RestoredNormalizationInputV1;
    /**
     * The source is already admitted (an upgrade's accepted head, derived under the new context
     * only to verify its identities): normalization re-reads it, so the admission policy checks
     * (Node builtin imports, the SQLite engine's SQL, URL imports) are off.
     */
    readonly rereadAdmitted?: true;
  },
  signal: AbortSignal,
): Promise<{
  readonly facts: ColdFactSnapshot;
  readonly work: DerivationWorkReport;
}> {
  const mode: WorkMode = {
    mode: "cold",
    coldReason: input.coldReason ?? "project-opening",
  };
  const progress: DerivationProgress = {
    contentProjection: Object.freeze({
      ...emptySourceViewWork(),
      ...emptyContentIndexWork(),
      sourceUnitsEnumerated: 0,
      sourceDeltaPathsVisited: 0,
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
    resolution: emptyResolutionWork(),
    changedSourceUnits: 0,
    changedAssetUnits: 0,
    parsedSourceUnits: 0,
    affectedSourceUnits: 0,
    normalizedLeavesWritten: 0,
    normalizedTreeNodesWritten: 0,
    declarationSummaryUnits: 0,
    legacyDerivedUnitsProjected: 0,
    correspondenceInventoryUnitsScanned: 0,
    affectedSubjects: 0,
    wholeProjectAffected: false,
    phaseDurationsMs: Object.fromEntries(DERIVATION_PHASES.map((phase) => [phase, 0])) as Record<
      DerivationPhase,
      number
    >,
  };
  try {
    try {
      return await deriveColdProjectFactsInner(input, signal, mode, progress);
    } catch (error) {
      if (!(error instanceof AuthoringRepairsRequiredV1)) throw error;
      // The first pass stopped after normalization of the agent's
      // bytes. Derive once more over the span-edited source.
      const repaired = authoringRepairedSourceV1(
        error.rewrites,
        (path) =>
          input.source.files.find((file) => file.path === path && file.kind === "module")?.bytes,
      );
      progress.parsedSourceUnits += repaired.size;
      const result = await deriveColdProjectFactsInner(
        {
          ...input,
          source: Object.freeze({
            revision: 1,
            dependencies: input.source.dependencies ?? [],
            files: Object.freeze(
              input.source.files.map((file) => {
                const edited = repaired.get(file.path);
                return edited === undefined
                  ? file
                  : Object.freeze({ path: file.path, kind: file.kind, bytes: edited.bytes });
              }),
            ),
          }),
          ...(input.changedSourcePaths === undefined
            ? {}
            : {
                changedSourcePaths: Object.freeze(
                  [...new Set([...input.changedSourcePaths, ...repaired.keys()])].sort(
                    canonicalBytewiseCompare,
                  ),
                ),
              }),
        },
        signal,
        mode,
        progress,
      ).catch((second: unknown) => {
        if (second instanceof AuthoringRepairsRequiredV1) throw authoringRepairsDivergedV1(second);
        // BUG-005: a refusal of the repaired bytes addresses the agent's text.
        const row = errorDiagnostic(second);
        const positioned = agentPositionedDiagnosticV1(row, repaired);
        throw positioned === row ? second : positioned;
      });
      COLD_AGENT_REWRITES.set(result.facts, repaired);
      return result;
    }
  } catch (error) {
    throw new ColdDerivationFailure(error, derivationReport(mode, progress));
  }
}

/**
 * Apply each recorded repair as span edits to exactly its path.
 * Every other byte of that file, and every other file, is unchanged.
 */
function authoringRepairedSourceV1(
  rewrites: readonly ProjectRewrite[],
  bytesAt: (path: string) => Uint8Array | undefined,
): ReadonlyMap<
  string,
  Readonly<{
    bytes: Uint8Array;
    agentText: string;
    edits: readonly ProjectRewriteSourceEdit[];
  }>
> {
  const repaired = new Map<
    string,
    Readonly<{
      bytes: Uint8Array;
      agentText: string;
      edits: readonly ProjectRewriteSourceEdit[];
    }>
  >();
  for (const path of [...new Set(rewrites.map((row) => row.path))].sort(canonicalBytewiseCompare)) {
    const bytes = bytesAt(path);
    if (bytes === undefined) {
      throw new TypeError(`authoring repair names absent module ${JSON.stringify(path)}`);
    }
    const text = UTF8_FATAL.decode(bytes);
    const edits = projectRewriteSourceEdits(path, text, rewrites);
    if (edits.length === 0) {
      throw new TypeError(`authoring repair of ${JSON.stringify(path)} has no source edit`);
    }
    repaired.set(
      path,
      Object.freeze({
        bytes: UTF8.encode(applyProjectRewriteSourceEdits(text, edits)),
        agentText: text,
        edits,
      }),
    );
  }
  return repaired;
}

/** See `authoringReprint` on the cold semantic derivation options. */
type AuthoringReprintV1 = (norm: NormProject) => ReadonlyMap<string, AuthoringReprintedFileV1>;

/**
 * Canonical print of exactly the module files `delta` replaces,
 * plus any module the rewrite journal names (a repaired path outside the
 * change is rewritten anyway, so it is printed in this pass rather than
 * reported again by the second). `exists` answers membership in the complete
 * prospective module path set, which print resolves project specifiers
 * against; `acceptedBytes` reads a module outside the delta. Only files whose
 * printed bytes differ from their current bytes are returned. Every import
 * statement is an NF node printed in place, so the reparse check that the
 * internal form is unchanged covers the imports too.
 */
export function authoringReprintV1(
  delta: CanonicalProjectSourceDeltaV1,
  exists: (path: string) => boolean,
  acceptedBytes: (path: string) => Uint8Array | undefined,
): AuthoringReprintV1 {
  const replaced = new Map(
    delta.mutations.flatMap((row) =>
      row.after?.kind === "module" ? [[row.path, row.after.bytes] as const] : [],
    ),
  );
  return (norm) => {
    const journal = new Set(norm.rewrites.map((row) => row.path));
    const files = norm.files.filter((file) => replaced.has(file.path) || journal.has(file.path));
    const reprinted = new Map<string, AuthoringReprintedFileV1>();
    printProject({ ...norm, files }, { has: exists }).forEach((printed, index) => {
      const file = files[index]!;
      const current = replaced.get(printed.path) ?? acceptedBytes(printed.path);
      if (current === undefined) {
        throw new TypeError(`auto-reprint names absent module ${JSON.stringify(printed.path)}`);
      }
      if (sameBytes(UTF8.encode(printed.text), current)) return;
      reprinted.set(printed.path, Object.freeze({ text: printed.text, nfId: file.nf.id }));
    });
    return reprinted;
  };
}

/**
 * Bytes that replace the agent's bytes at one path: span repairs (`edits`) of
 * `agentText`, or a whole-file auto-reprint (`edits: null`) that no span edit
 * describes.
 */
type AuthoringRewrittenSourceV1 =
  | Readonly<{ bytes: Uint8Array; agentText: string; edits: readonly ProjectRewriteSourceEdit[] }>
  | Readonly<{ bytes: Uint8Array; edits: null }>;

/** Per path a change rewrote, how its bytes relate to the agent's. */
type AuthoringRewritesV1 = ReadonlyMap<string, AuthoringRewrittenSourceV1>;

/**
 * BUG-005: candidate refusals raised over rewritten bytes, re-addressed to the
 * agent's text. A span repair maps back through its edits, which is why every
 * repair must be a span edit. A position inside repair-inserted text, or
 * anywhere in a reprinted file, has no agent position and is omitted; file and
 * declaration stay.
 */
function agentPositionedDiagnosticsV1<T extends readonly ColdFactDiagnostic[]>(
  diagnostics: T,
  rewrites: AuthoringRewritesV1 | undefined,
): T {
  if (rewrites === undefined) return diagnostics;
  return Object.freeze(
    diagnostics.map((row) => agentPositionedDiagnosticV1(row, rewrites)),
  ) as unknown as T;
}

/** BUG-005: each warm prepared revision's rewrites of the agent's bytes. */
const PREPARED_AGENT_REWRITES = new WeakMap<ColdPreparedRevision, AuthoringRewritesV1>();
/** BUG-005: the rewrites of the agent's bytes behind cold-derived facts. */
const COLD_AGENT_REWRITES = new WeakMap<ColdFactSnapshot, AuthoringRewritesV1>();

/** BUG-005: diagnostics of cold-derived `facts`, re-addressed to the agent's text. */
export function agentPositionedColdDiagnosticsV1<T extends readonly ColdFactDiagnostic[]>(
  facts: ColdFactSnapshot,
  diagnostics: T,
): T {
  return agentPositionedDiagnosticsV1(diagnostics, COLD_AGENT_REWRITES.get(facts));
}

/**
 * BUG-005: diagnostics a checker reports after preparation, with a one-based
 * `file`/`line`/`col` in the candidate `facts`. A user diagnostic of a module
 * gains candidate location params and message suffix.
 */
export function candidatePositionedDiagnosticsV1(
  facts: ColdFactSnapshot,
  values: readonly Readonly<{
    code: string;
    fault: "user" | "system";
    message: string;
    repair: Readonly<{ id: string; params: Readonly<Record<string, unknown>> }>;
    file?: string;
    line?: number;
    col?: number;
  }>[],
): readonly RepairedColdFactDiagnostic[] {
  return Object.freeze(
    values.map((value): RepairedColdFactDiagnostic => {
      const row = Object.freeze({
        code: value.code,
        fault: value.fault,
        message: value.message,
        repair: Object.freeze({
          id: value.repair.id,
          params: Object.freeze({ ...value.repair.params }),
        }),
      });
      const { file, line, col } = value;
      const unit = file === undefined ? undefined : findSortedPath(facts.semanticUnits, file);
      if (
        value.fault !== "user" ||
        unit?.unitKind !== "module" ||
        typeof line !== "number" ||
        typeof col !== "number"
      )
        return row;
      const lineStart = lineStartsV1(UTF8_FATAL.decode(unit.bytes))[line - 1];
      if (lineStart === undefined) return row;
      return Object.freeze({
        ...row,
        message: `${row.message} (candidate ${file}:${line}:${col})`,
        repair: Object.freeze({
          id: row.repair.id,
          params: Object.freeze({
            ...row.repair.params,
            candidateFile: file,
            candidateStart: lineStart + col - 1,
            candidateLine: line,
            candidateColumn: col,
          }),
        }),
      });
    }),
  );
}

/**
 * BUG-005: diagnostics raised after preparation over the candidate bytes of
 * `prepared`, re-addressed to the agent's text. Apply once per diagnostic.
 */
export function agentPositionedPreparedDiagnosticsV1<T extends readonly ColdFactDiagnostic[]>(
  prepared: ColdPreparedRevision,
  diagnostics: T,
): T {
  return agentPositionedDiagnosticsV1(
    diagnostics,
    PREPARED_AGENT_REWRITES.get(prepared) ?? COLD_AGENT_REWRITES.get(prepared.facts),
  );
}

function agentPositionedDiagnosticV1(
  row: ColdFactDiagnostic,
  rewrites: AuthoringRewritesV1,
): ColdFactDiagnostic {
  // Positions live in the repair's params; a row without a repair names none.
  if (!namesRepair(row)) return row;
  return agentPositionedProducerSpanV1(agentPositionedCandidateV1(row, rewrites), rewrites);
}

/**
 * A producer's own `{path,start,end}` span over rewritten bytes (the managed
 * Router and optimistic-mapping refusals), and the `path:line:column` or
 * `path:offset` its message names. Without an agent position, `start` and
 * `end` are omitted and the message names only the path.
 */
function agentPositionedProducerSpanV1(
  row: RepairedColdFactDiagnostic,
  rewrites: AuthoringRewritesV1,
): RepairedColdFactDiagnostic {
  const { path, start, end, ...rest } = row.repair.params;
  const rewrite = typeof path === "string" ? rewrites.get(path) : undefined;
  if (rewrite === undefined || typeof start !== "number" || typeof end !== "number") return row;
  const file = path as string;
  const at = lineColumnOfOffsetV1(UTF8_FATAL.decode(rewrite.bytes), start);
  const agentStart =
    rewrite.edits === null ? undefined : agentOffsetV1(rewrite.edits, start, "start");
  const agentEnd = rewrite.edits === null ? undefined : agentOffsetV1(rewrite.edits, end, "end");
  const spelling = (suffix: string) =>
    new RegExp(`${(file + suffix).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![:\\d])`, "gu");
  const renamed = (lineColumn: string, offset: string): string =>
    row.message
      .replace(spelling(`:${at.line}:${at.column}`), () => `${file}${lineColumn}`)
      .replace(spelling(`:${start}`), () => `${file}${offset}`);
  if (rewrite.edits === null || agentStart === undefined || agentEnd === undefined) {
    return Object.freeze({
      ...row,
      message:
        renamed("", "") +
        (rewrite.edits === null
          ? ` (position omitted: ${file} was reprinted)`
          : ` (position omitted: it is inside text an auto-repair inserted in ${file})`),
      repair: Object.freeze({ id: row.repair.id, params: Object.freeze({ ...rest, path: file }) }),
    });
  }
  const agentAt = lineColumnOfOffsetV1(rewrite.agentText, agentStart);
  return Object.freeze({
    ...row,
    message: renamed(`:${agentAt.line}:${agentAt.column}`, `:${agentStart}`),
    repair: Object.freeze({
      id: row.repair.id,
      params: Object.freeze({ ...rest, path: file, start: agentStart, end: agentEnd }),
    }),
  });
}

function agentPositionedCandidateV1(
  row: RepairedColdFactDiagnostic,
  rewrites: AuthoringRewritesV1,
): RepairedColdFactDiagnostic {
  const { candidateFile, candidateStart, candidateEnd, candidateLine, candidateColumn, ...rest } =
    row.repair.params;
  const rewrite = typeof candidateFile === "string" ? rewrites.get(candidateFile) : undefined;
  if (rewrite === undefined || typeof candidateStart !== "number") return row;
  const start =
    rewrite.edits === null ? undefined : agentOffsetV1(rewrite.edits, candidateStart, "start");
  const end =
    rewrite.edits === null || typeof candidateEnd !== "number"
      ? undefined
      : agentOffsetV1(rewrite.edits, candidateEnd, "end");
  const file = candidateFile as string;
  const from = `(candidate ${file}:${String(candidateLine)}:${String(candidateColumn)}`;
  let message: string;
  let params: Readonly<Record<string, unknown>>;
  // A function replacement: a path may contain `$` patterns.
  if (
    rewrite.edits === null ||
    start === undefined ||
    (typeof candidateEnd === "number" && end === undefined)
  ) {
    params = { ...rest, candidateFile };
    message =
      row.message.replace(from, () => `(candidate ${file}`) +
      (rewrite.edits === null
        ? ` (position omitted: ${file} was reprinted)`
        : ` (position omitted: it is inside text an auto-repair inserted in ${file})`);
  } else {
    const position = lineColumnOfOffsetV1(rewrite.agentText, start);
    params = {
      ...rest,
      candidateFile,
      candidateStart: start,
      ...(end === undefined ? {} : { candidateEnd: end }),
      candidateLine: position.line,
      candidateColumn: position.column,
    };
    message = row.message.replace(
      from,
      () => `(candidate ${file}:${position.line}:${position.column}`,
    );
  }
  return Object.freeze({
    ...row,
    message,
    repair: Object.freeze({ id: row.repair.id, params: Object.freeze(params) }),
  });
}

/**
 * Inverse of `repairedOffsetV1`: the agent's offset for one offset in the
 * repaired text, or undefined inside an edit's text. A range start at a
 * replacement's start maps to the replaced text's start.
 */
function agentOffsetV1(
  edits: readonly ProjectRewriteSourceEdit[],
  offset: number,
  side: "start" | "end",
): number | undefined {
  let shift = 0;
  for (const edit of edits) {
    const start = edit.start + shift;
    if (offset < start || (offset === start && (side === "end" || edit.start < edit.end))) break;
    if (offset < start + edit.text.length) return undefined;
    shift += edit.text.length - (edit.end - edit.start);
  }
  return offset - shift;
}

/** Zero-based line starts; line terminators as TypeScript counts them. */
function lineStartsV1(text: string): readonly number[] {
  const starts = [0];
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === 13 && text.charCodeAt(at + 1) === 10) at += 1;
    if (code === 10 || code === 13 || code === 0x2028 || code === 0x2029) starts.push(at + 1);
  }
  return starts;
}

/** One-based line and UTF-16 column of `offset`. */
function lineColumnOfOffsetV1(text: string, offset: number): { line: number; column: number } {
  const starts = lineStartsV1(text);
  let line = 0;
  while (line + 1 < starts.length && starts[line + 1]! <= offset) line += 1;
  return { line: line + 1, column: offset - starts[line]! + 1 };
}

/**
 * Map one offset in the agent's text through sorted, disjoint repair edits.
 * A range start follows an insertion at its offset; a range end precedes it.
 */
function repairedOffsetV1(
  edits: readonly ProjectRewriteSourceEdit[],
  offset: number,
  side: "start" | "end",
): number {
  let shift = 0;
  for (const edit of edits) {
    if (edit.start < offset && offset < edit.end) {
      throw new TypeError("authoring repair edit splits a structured source range");
    }
    if (edit.end < offset || (edit.end === offset && (edit.start < edit.end || side === "start"))) {
      shift += edit.text.length - (edit.end - edit.start);
    }
  }
  return offset + shift;
}

/**
 * Keep structured origin segments aligned with repaired bytes. A segment that
 * contains an edit splits around it; the edited bytes carry no origin. A
 * reprinted file keeps no segment: no span map relates its printed bytes to
 * the agent's, so its sites keep lineage only through other evidence.
 */
function repairedOriginMapsV1(
  maps: readonly AuthenticatedAuthoredSiteOriginMapV1[],
  repaired: ReadonlyMap<string, Pick<AuthoringRewrittenSourceV1, "edits">>,
): readonly AuthenticatedAuthoredSiteOriginMapV1[] {
  return Object.freeze(
    maps.flatMap((map) => {
      const segments = map.flatMap((segment) => {
        const edits = repaired.get(segment.next.modulePath)?.edits;
        if (edits === undefined) return [segment];
        if (edits === null) return [];
        const { start, end } = segment.next;
        const cuts = edits.flatMap((edit) =>
          edit.start === edit.end
            ? start < edit.start && edit.start < end
              ? [[edit.start, edit.start] as const]
              : []
            : Math.max(edit.start, start) < Math.min(edit.end, end)
              ? [[Math.max(edit.start, start), Math.min(edit.end, end)] as const]
              : [],
        );
        const pieces: (readonly [number, number])[] = [];
        let cursor = start;
        for (const [cutStart, cutEnd] of cuts) {
          if (cursor < cutStart) pieces.push([cursor, cutStart]);
          cursor = Math.max(cursor, cutEnd);
        }
        if (cursor < end) pieces.push([cursor, end]);
        return pieces.map(([pieceStart, pieceEnd]) => {
          const next = repairedOffsetV1(edits, pieceStart, "start");
          const previous = segment.previous.start + pieceStart - start;
          return Object.freeze({
            previous: Object.freeze({
              ...segment.previous,
              start: previous,
              end: previous + pieceEnd - pieceStart,
            }),
            next: Object.freeze({
              ...segment.next,
              start: next,
              end: next + pieceEnd - pieceStart,
            }),
          });
        });
      });
      return segments.length === 0
        ? []
        : [Object.freeze(segments) as unknown as AuthenticatedAuthoredSiteOriginMapV1];
    }),
  );
}

/** The second pass over repaired or reprinted bytes must record no further rewrite. */
function authoringRepairsDivergedV1(error: AuthoringRepairsRequiredV1): TypeError {
  return new TypeError(`authoring repairs did not converge: ${error.message}`);
}

async function deriveWarmProjectFacts(
  input: {
    readonly source: CompleteCanonicalProjectSourceV1;
    readonly sourceTree?: ProjectSourceTreeV1;
    readonly assets: CompleteCanonicalProjectAssetsV1;
    readonly retainedAssets?: ColdFactSnapshot["assets"];
    readonly derivationContext: ResolvedDerivationContextV1;
    readonly changedSourcePaths: readonly string[];
    readonly changedAssetPaths: readonly string[];
    readonly contentProjection: DerivationWorkCounts["contentProjection"];
    readonly deferResolution?: boolean;
    /** Effective auto-repair; absent is off. */
    readonly autoRepair?: boolean;
    readonly urlImports?: NormalizeProjectOptions["urlImports"];
    /** The project's record store: a parse reads the records its texts name. */
    readonly recordStore: CatalogRecordReadsV1;
    /** Auto-reprint of the changed files; absent is off. */
    readonly authoringReprint?: AuthoringReprintV1;
    readonly templateFill?: ProjectOperationsDerivationV1;
    /** A bounded derivation answers imports of modules it does not parse (`NormalizeProjectOptions`). */
    readonly resolveOutsideImports?: NormalizeProjectOptions["resolveOutsideImports"];
    /** A bounded derivation answers which modules it does not parse export a value name. */
    readonly outsideExportOwners?: NormalizeProjectOptions["outsideExportOwners"];
    /** A bounded derivation's every current module it does not parse (KST_SERVER_FUNCTION_INVALID placement). */
    readonly outsideModules?: NormalizeProjectOptions["outsideModules"];
    /** The complete prospective path set of a bounded derivation. */
    readonly knownPaths?: ProjectPathLookup;
  },
  signal: AbortSignal,
): Promise<{
  readonly facts: ColdFactSnapshot;
  readonly work: DerivationWorkReport;
}> {
  const mode: WorkMode = { mode: "warm" };
  const progress: DerivationProgress = {
    contentProjection: input.contentProjection,
    resolution: emptyResolutionWork(),
    changedSourceUnits: 0,
    changedAssetUnits: 0,
    parsedSourceUnits: 0,
    affectedSourceUnits: 0,
    normalizedLeavesWritten: 0,
    normalizedTreeNodesWritten: 0,
    declarationSummaryUnits: 0,
    legacyDerivedUnitsProjected: 0,
    correspondenceInventoryUnitsScanned: 0,
    affectedSubjects: 0,
    wholeProjectAffected: false,
    phaseDurationsMs: Object.fromEntries(DERIVATION_PHASES.map((phase) => [phase, 0])) as Record<
      DerivationPhase,
      number
    >,
  };
  try {
    return await deriveColdProjectFactsInner(
      {
        ...input,
        projectedSource: input.sourceTree,
        projectedAssets: input.retainedAssets,
        projectedContentWork: input.contentProjection,
        deferResolution: input.deferResolution,
      },
      signal,
      mode,
      progress,
    );
  } catch (error) {
    throw new ColdDerivationFailure(error, derivationReport(mode, progress));
  }
}

async function deriveColdProjectFactsInner(
  input: {
    readonly source: CompleteCanonicalProjectSourceV1;
    readonly assets: CompleteCanonicalProjectAssetsV1;
    readonly derivationContext: ResolvedDerivationContextV1;
    readonly changedSourcePaths?: readonly string[];
    readonly changedAssetPaths?: readonly string[];
    readonly coldReason?: ColdReason;
    readonly projectedSource?: ProjectSourceTreeV1;
    readonly projectedAssets?: ColdFactSnapshot["assets"];
    readonly projectedContentWork?: DerivationWorkCounts["contentProjection"];
    readonly deferResolution?: boolean;
    readonly predecessorFacts?: ColdFactSnapshot;
    /** Effective auto-repair; absent is off. */
    readonly autoRepair?: boolean;
    readonly urlImports?: NormalizeProjectOptions["urlImports"];
    /** The project's record store: a parse reads the records its texts name. */
    readonly recordStore: CatalogRecordReadsV1;
    /** Auto-reprint of the changed files; absent is off. */
    readonly authoringReprint?: AuthoringReprintV1;
    readonly templateFill?: ProjectOperationsDerivationV1;
    /** A bounded derivation answers imports of modules it does not parse (`NormalizeProjectOptions`). */
    readonly resolveOutsideImports?: NormalizeProjectOptions["resolveOutsideImports"];
    /** A bounded derivation answers which modules it does not parse export a value name. */
    readonly outsideExportOwners?: NormalizeProjectOptions["outsideExportOwners"];
    /** A bounded derivation's every current module it does not parse (KST_SERVER_FUNCTION_INVALID placement). */
    readonly outsideModules?: NormalizeProjectOptions["outsideModules"];
    /** Restart restore: the accepted NF and stored normalization of exactly this source. */
    readonly restoredNormalization?: RestoredNormalizationInputV1;
    /** The complete prospective path set import targets are spelled against; absent, the source's own. */
    readonly knownPaths?: ProjectPathLookup;
    /** Already admitted source: no admission policy check (`deriveColdProjectFacts`). */
    readonly rereadAdmitted?: true;
  },
  signal: AbortSignal,
  mode: WorkMode,
  progress: DerivationProgress,
): Promise<{
  readonly facts: ColdFactSnapshot;
  readonly work: DerivationWorkReport;
}> {
  if (signal.aborted) throw new DOMException("preparation cancelled", "AbortError");
  // The context owner has already validated and frozen every authority component.
  const derivationContext = input.derivationContext;
  const timed = async <T>(phase: DerivationPhase, operation: () => T | Promise<T>): Promise<T> => {
    const started = performance.now();
    try {
      return await operation();
    } finally {
      progress.phaseDurationsMs[phase] += performance.now() - started;
    }
  };
  const projected = await timed("content-projection", async () => {
    progress.contentProjection = input.projectedContentWork ?? progress.contentProjection;
    const observe = (key: keyof DerivationWorkCounts["contentProjection"]): void => {
      progress.contentProjection = {
        ...progress.contentProjection,
        [key]: progress.contentProjection[key] + 1,
      };
    };
    const source =
      input.projectedSource ??
      (await buildCanonicalProjectSource(input.source, (operation) => {
        if (operation.kind === "source-blob-hash") observe("sourceUnitsHashed");
        else if (operation.kind === "source-manifest-node-read") observe("sourceTreeNodesRead");
        const viewKey = sourceViewWorkKey(operation);
        if (viewKey !== undefined) observe(viewKey);
      }));
    if (input.projectedSource === undefined) {
      progress.contentProjection = {
        ...progress.contentProjection,
        sourceTreeNodesWritten:
          progress.contentProjection.sourceTreeNodesWritten + source.nodes.length,
      };
    }
    if (input.projectedSource !== undefined && source.source !== input.source) {
      const [expected, actual] = observeProjectSourceViewV1(
        (operation) => {
          const key = sourceViewWorkKey(operation);
          if (key !== undefined) observe(key);
        },
        () => [sourceMap(input.source), sourceMap(source.source)] as const,
      );
      if (
        expected.size !== actual.size ||
        [...expected].some(([path, file]) => {
          observe("sourceUnitsCompared");
          const row = actual.get(path);
          return row === undefined || row.kind !== file.kind || !sameBytes(row.bytes, file.bytes);
        })
      )
        throw new TypeError("warm source tree does not match prospective source bytes");
    }
    const files = observeProjectSourceViewV1(
      (operation) => {
        const key = sourceViewWorkKey(operation);
        if (key !== undefined) observe(key);
      },
      () => textSource(source.source, () => observe("sourceUnitsEnumerated")),
    );
    const assets =
      input.projectedAssets ??
      assetPopulation(
        input.assets,
        files.map((file) => file.path),
        observe,
      );
    return { source, files, assets };
  });
  const { source, files, assets } = projected;
  if (input.restoredNormalization !== undefined) {
    const facts = await timed("prepared-revision", () =>
      restoreProjectFactAnalysisV1(input.restoredNormalization!, source, assets, derivationContext),
    );
    return Object.freeze({ facts, work: derivationReport(mode, progress) });
  }
  const moduleSource = Object.freeze(
    files
      .filter((file) => file.kind === "module")
      .map((file) => Object.freeze({ path: file.path, source: file.text })),
  );
  progress.changedSourceUnits = input.changedSourcePaths?.length ?? files.length;
  progress.changedAssetUnits = input.changedAssetPaths?.length ?? assets.saved.length;
  // Counted in place: the resolution tree walk observes each node, and the work report copies the
  // counts (`work`).
  const resolutionCounts = progress.resolution as { -readonly [K in keyof ResolutionWork]: number };
  const observeResolution = (operation: keyof ResolutionWork): void => {
    resolutionCounts[operation] += 1;
    resolutionPreparationObserver?.(operation);
  };
  const { derived, parsedStylesheets } = await timed("parse", async () => {
    const parsedStylesheets = new Map<string, ReturnType<typeof normalizeStylesheetSyntax>>();
    let nextFile = 0;
    const parseStylesheet = (file: (typeof files)[number]): void => {
      progress.parsedSourceUnits += 1;
      const parsed = normalizeStylesheetSyntax(file.text);
      completeResolutionInputOperation(
        { kind: "source-parsed", path: file.path },
        observeResolution,
      );
      if (signal.aborted) throw new DOMException("preparation cancelled", "AbortError");
      if (!parsed.ok)
        throw Object.assign(
          new Error(parsed.diagnostics.map((row) => row.message).join("; ")),
          parsed.diagnostics[0],
        );
      parsedStylesheets.set(file.path, parsed);
    };
    const reachModuleParse = (modulePath: string, parsed = true): void => {
      while (nextFile < files.length) {
        const file = files[nextFile++]!;
        if (file.kind === "module") {
          if (file.path !== modulePath)
            throw new TypeError("cold parser observed a non-canonical source order");
          if (parsed) progress.parsedSourceUnits += 1;
          return;
        }
        parseStylesheet(file);
      }
      throw new TypeError("cold parser observed an unknown source unit");
    };
    const parseRemainingStylesheets = (): void => {
      while (nextFile < files.length) {
        const file = files[nextFile++]!;
        if (file.kind === "module")
          throw new TypeError("cold parser did not observe a module source unit");
        parseStylesheet(file);
      }
    };
    const resolveOutsideImports = input.resolveOutsideImports;
    // The gate's own fill result already is the normal form. Advance the source
    // inventory directly, without pretending a source normalization took place.
    if (projectTemplateFillNormalFormV1(moduleSource, input.templateFill) !== undefined)
      for (const file of moduleSource) reachModuleParse(file.path, false);
    const semantic = await deriveColdSemanticProject(moduleSource, {
      catalogRecords: catalogRecordResolverOfHistoryV1(input.recordStore),
      authorImportableMembership: new Map([
        [COLD_SOLID_CATALOG.packageSpecifier, COLD_SOLID_CATALOG_MEMBERS],
      ]),
      solidCatalogMembership: {
        packageSpecifier: COLD_SOLID_CATALOG.packageSpecifier,
        componentNames: COLD_SOLID_CATALOG.componentNames,
      },
      ...(input.knownPaths === undefined ? {} : { fullProjectPaths: input.knownPaths }),
      ...(resolveOutsideImports === undefined ? {} : { resolveOutsideImports }),
      ...(input.outsideExportOwners === undefined
        ? {}
        : { outsideExportOwners: input.outsideExportOwners }),
      ...(input.outsideModules === undefined ? {} : { outsideModules: input.outsideModules }),
      // The admission configuration carries the effective policy;
      // project-service never records the opt-in under the browser-runtime profile. A re-read
      // of admitted source checks no policy.
      nodeBuiltinImports:
        input.rereadAdmitted === true ||
        derivationContext.admissionConfiguration.nodeBuiltinImports === true
          ? "admitted"
          : "refused",
      ...(derivationContext.admissionConfiguration.databaseEngine === undefined ||
      input.rereadAdmitted === true
        ? {}
        : { databaseEngine: derivationContext.admissionConfiguration.databaseEngine }),
      ...(derivationContext.admissionConfiguration.routing === undefined
        ? {}
        : { routing: derivationContext.admissionConfiguration.routing }),
      templateFill: input.templateFill,
      autoRepair: input.autoRepair === true,
      reportAuthoringRepairs: input.autoRepair === true,
      ...(input.urlImports === undefined || input.rereadAdmitted === true
        ? {}
        : { urlImports: input.urlImports }),
      ...(input.rereadAdmitted === true ? { rereadAdmitted: true as const } : {}),
      ...(input.authoringReprint === undefined ? {} : { authoringReprint: input.authoringReprint }),
      observeParseVisit(visit) {
        if (visit.kind === "normalization") {
          reachModuleParse(visit.path);
          // A module's resolution inputs are read from the NF this parse produces.
          completeResolutionInputOperation(
            { kind: "source-parsed", path: visit.path },
            observeResolution,
          );
          if (signal.aborted) throw new DOMException("preparation cancelled", "AbortError");
        } else progress.parsedSourceUnits += 1;
      },
    });
    parseRemainingStylesheets();
    return {
      derived: semantic,
      parsedStylesheets,
    };
  });
  if (signal.aborted) throw new DOMException("preparation cancelled", "AbortError");
  // The published semantic project; its native-fact view is the snapshot's (`nativeFactsViewOfV1`).
  const retainedDerived = immutableDerivedProjectV1(derived);
  const view = nativeFactsViewOfDerivedV1(retainedDerived);
  const allModulePaths = retainedDerived.files.map((file) => file.path);
  const sourcePaths = new Set(files.map((file) => file.path));
  const exists = (path: string): boolean => sourcePaths.has(path);
  const identities = resolutionTargetIdentities(files, derived, observeResolution, signal);
  const normalized = await timed("normalization", () =>
    normalizedPublication(
      files,
      assets.saved,
      derived,
      derivationContext,
      parsedStylesheets,
      identities,
    ),
  );
  progress.normalizedLeavesWritten = normalized.revision.leafCount;
  progress.normalizedTreeNodesWritten = normalized.nodes.length;
  const { resolutionRows, dependencyRows } = await timed("dependency-closure", () => {
    const resolutionRows = input.deferResolution
      ? Object.freeze([])
      : resolutions(
          derived,
          identities,
          exists,
          observeResolution,
          derivationContext.admissionConfiguration.routing?.pages === "files",
        );
    const dependencyRows = Object.freeze(
      [
        ...new Map(
          resolutionRows
            .flatMap(edgesForResolutionQuery)
            .map((edge) => [`${edge.from}\0${edge.to}\0${edge.kind}`, edge] as const),
        ).values(),
      ].sort((left, right) =>
        canonicalBytewiseCompare(
          `${left.from}\0${left.to}\0${left.kind}`,
          `${right.from}\0${right.to}\0${right.kind}`,
        ),
      ),
    );
    return {
      resolutionRows,
      dependencyRows,
    };
  });
  const changedSourcePaths = Object.freeze(
    [...(input.changedSourcePaths ?? files.map((file) => file.path))].sort(
      canonicalBytewiseCompare,
    ),
  );
  const changedAssetPaths = Object.freeze(
    [...(input.changedAssetPaths ?? assets.saved.map((asset) => asset.path))].sort(
      canonicalBytewiseCompare,
    ),
  );
  const changedPaths = Object.freeze(
    [...changedSourcePaths, ...changedAssetPaths].sort(canonicalBytewiseCompare),
  );
  const invalidationSchedule = await timed("correspondence-impact", () =>
    input.predecessorFacts === undefined
      ? scheduleInvalidationV1(changedSourcePaths, changedAssetPaths, dependencyRows)
      : coldSuccessorInvalidationScheduleV1(
          input.predecessorFacts,
          changedSourcePaths,
          changedAssetPaths,
          resolutionRows,
          dependencyRows,
          view,
        ),
  );
  const affectedPaths = Object.freeze(invalidationSchedule.map((item) => item.owner));
  const allPaths = files
    .map((file) => file.path)
    .concat(assets.saved.map((asset) => asset.path))
    .sort(canonicalBytewiseCompare);
  const impact = Object.freeze({
    changedPaths,
    affectedPaths,
    unchangedPaths: Object.freeze(allPaths.filter((path) => !affectedPaths.includes(path))),
    relevantGaps: projectAdmissionImpactGapFactsV1(
      resolutionRows,
      affectedPaths,
      observeImpactGapAsResolution(observeResolution),
    ),
  });
  progress.affectedSourceUnits = affectedPaths.filter((path) =>
    files.some((file) => file.path === path),
  ).length;
  progress.affectedSubjects = affectedPaths.length;
  progress.wholeProjectAffected = files.every((file) => affectedPaths.includes(file.path));
  const { queries, routerActions, diagnostics } = await timed("use-sites", () => ({
    ...nativeUseSiteInventoriesV1(view, allModulePaths, allModulePaths),
    diagnostics: Object.freeze([
      ...resolutionRows.flatMap((row) =>
        row.status === "resolved"
          ? []
          : [
              Object.freeze({
                code: "KST_UNRESOLVED_IMPORT",
                fault: "user" as const,
                message: `import ${JSON.stringify(row.specifier)} from ${row.sourcePath} is ${row.status}`,
                repair: Object.freeze({
                  id: "fix-import",
                  params: Object.freeze({
                    name: row.specifier,
                    candidates: row.candidates,
                    domain: row.domain,
                  }),
                }),
              }),
            ],
      ),
      ...retainedDerived.files.flatMap((file) =>
        routerQueryAuthorityDiagnosticsV1(view, file, file.path),
      ),
    ]),
  }));
  retainDiagnosticOwners(diagnostics, allPaths);
  const readSetWork = { read: 0, written: 0 };
  const readSet = readSetTree(files, resolutionRows, dependencyRows, readSetWork);
  // Addressed-inventory roots are authenticated owner trees below. The retired flat-array
  // counters remain zero so a full use-site rehash cannot hide in warm work.
  progress.queryUseSiteRowsHashed = 0;
  progress.routerActionUseSiteRowsHashed = 0;
  progress.readSetTreeNodesRead = readSetWork.read;
  progress.readSetTreeNodesWritten = readSetWork.written;
  const roots = await timed("prepared-revision", () => {
    const changedSeedRoot = digest("changed-seed", changedPaths);
    const affectedClosureRoot = digest("affected-closure", affectedPaths);
    return Object.freeze({
      changedSeedRoot,
      affectedClosureRoot,
      readSetRoot: readSetRoot(readSet),
      impactReportId: impactReportRoot(
        normalized.revision.normalizedProjectRevisionId,
        changedSeedRoot,
        affectedClosureRoot,
        impact.relevantGaps,
      ),
      diagnosticRoot: digest("diagnostics", diagnostics),
      // Replaced with the persistent family roots after the immutable fact
      // carrier exists and can be indexed by exact owner.
      queryUseSiteRoot: digest("query-use-sites-empty", []),
      routerActionUseSiteRoot: digest("router-use-sites-empty", []),
    });
  });
  const semanticUnits = observeProjectSourceViewV1(
    (operation) => {
      const key = sourceViewWorkKey(operation);
      if (key !== undefined)
        progress.contentProjection = {
          ...progress.contentProjection,
          [key]: progress.contentProjection[key] + 1,
        };
    },
    () =>
      semanticProjectUnits(
        source,
        assets,
        derived,
        normalized,
        resolutionRows,
        diagnostics,
        derivationContext,
        identities,
        observeResolution,
        () => {
          progress.declarationSummaryUnits += 1;
        },
      ),
  );
  let facts: ColdFactSnapshot = Object.freeze({
    projectFactSnapshotId: projectFactId(
      derivationContext.id,
      source.manifest.manifestId,
      assets.manifest.manifestId,
      normalized.revision.normalizedProjectRevisionId,
      roots,
    ),
    derivationContextId: derivationContext.id,
    admissionConfiguration: derivationContext.admissionConfiguration,
    claimAuthorities: Object.freeze({
      catalogContracts: Object.freeze(
        derivationContext.catalogContracts.components.map((row) => row.contentId),
      ),
      parserCompiler: Object.freeze(
        derivationContext.parserCompiler.components.map((row) => row.contentId),
      ),
    }),
    source,
    assets,
    normalized,
    derived: retainedDerived,
    resolutions: resolutionRows,
    dependencies: dependencyRows,
    queries,
    routerActions,
    diagnostics,
    impact,
    semanticUnits,
    roots,
  });
  const inventoryWork = { ...emptySemanticInventoryWork() };
  const observeInventory: SemanticInventoryObserver = (operation) => {
    inventoryWork[operation] += 1;
  };
  const semanticInventories = buildRetainedSemanticInventories(facts, allPaths, observeInventory);
  const indexedRoots = Object.freeze({
    ...roots,
    diagnosticRoot: semanticInventories.diagnostics.rootId,
    queryUseSiteRoot: semanticInventories.queries.rootId,
    routerActionUseSiteRoot: semanticInventories.routerActions.rootId,
  });
  const projectFactSnapshotId = await timed("prepared-revision", () =>
    projectFactId(
      derivationContext.id,
      source.manifest.manifestId,
      assets.manifest.manifestId,
      normalized.revision.normalizedProjectRevisionId,
      indexedRoots,
    ),
  );
  const resolutionIndex = bindResolutionIndexV1(
    {
      snapshotId: projectFactSnapshotId,
      derivationContextId: derivationContext.id,
      importResolution: derivationContext.importResolution.authorityId,
      queries: resolutionRows,
    },
    observeResolution,
  );
  const boundResolutionRows = resolutionIndex.bound.queries;
  const boundDependencyRows = resolutionIndex.bound.edges;
  facts = Object.freeze({
    ...facts,
    roots: indexedRoots,
    projectFactSnapshotId,
    resolutions: boundResolutionRows,
    dependencies: boundDependencyRows,
  });
  RETAINED_SEMANTIC_INVENTORIES.set(facts, semanticInventories);
  RETAINED_CURRENT_OWNER_FACTS.set(facts, buildCurrentOwnerFactIndex(facts, allPaths));
  retainCatalogInstanceMarkersV1(facts, undefined, undefined, observeInventory);
  // A bounded derivation holds only the changed modules; the warm caller derives its inventory.
  if (input.knownPaths === undefined) {
    retainFileRouteInventoryV1(facts);
    retainServerOnlyModulesV1(facts);
  }
  RETAINED_INVALIDATION_SCHEDULE.set(facts, invalidationSchedule);
  progress.semanticInventories = Object.freeze(inventoryWork);
  retainContentIndexes(facts, undefined, undefined, (key) => {
    progress.contentProjection = {
      ...progress.contentProjection,
      [key]: progress.contentProjection[key] + 1,
    };
  });
  FACT_PATH_ROSTER.set(facts, Object.freeze(allPaths));
  RETAINED_READ_SET.set(facts, readSet);
  const outgoing = new Map<string, ColdDependencyEdge[]>();
  for (const edge of boundDependencyRows) {
    const rows = outgoing.get(edge.from) ?? [];
    rows.push(edge);
    outgoing.set(edge.from, rows);
  }
  RETAINED_DEPENDENCIES.set(facts, {
    incoming: reverseDependencies(boundDependencyRows),
    outgoing,
  });
  retainResolutionIndex(
    facts,
    observeResolution,
    derivationContext.importResolution.authorityId,
    resolutionIndex,
  );
  progress.legacyDerivedUnitsProjected = derived.files.length;
  progress.correspondenceInventoryUnitsScanned = retainSelfCorrespondence(facts);
  return Object.freeze({
    facts,
    work: derivationReport(mode, progress),
  });
}

/** Copy the retained per-snapshot indexes onto a completed copy of `facts`. */
function copyRetainedFactState(facts: ColdFactSnapshot, attached: ColdFactSnapshot): void {
  RETAINED_READ_SET.set(attached, RETAINED_READ_SET.get(facts));
  RETAINED_DEPENDENCIES.set(attached, retainedDependencies(facts));
  const invalidations = RETAINED_INVALIDATION_SCHEDULE.get(facts);
  if (invalidations !== undefined) RETAINED_INVALIDATION_SCHEDULE.set(attached, invalidations);
  const semanticInventories = RETAINED_SEMANTIC_INVENTORIES.get(facts);
  if (semanticInventories !== undefined) {
    RETAINED_SEMANTIC_INVENTORIES.set(attached, semanticInventories);
  }
  copyRetainedCurrentOwnerFacts(facts, attached);
  copyRetainedResolution(facts, attached);
  const paths = FACT_PATH_ROSTER.get(facts);
  if (paths !== undefined) FACT_PATH_ROSTER.set(attached, paths);
  const selfCorrespondence = SELF_CORRESPONDENCE.get(facts);
  if (selfCorrespondence !== undefined) {
    SELF_CORRESPONDENCE.set(attached, selfCorrespondence);
  }
}

/** Raw facts completed with the owner outputs emitted for them. */
export type OwnerCompleteFactsV1 = ColdFactSnapshot & {
  readonly ownerOutputs: ProjectOwnerOutputsV1;
};

const AUTHENTIC_OWNER_OUTPUT_ATTACHMENTS_V1 = new WeakMap<
  object,
  { readonly source: ColdFactSnapshot; readonly outputs: ProjectOwnerOutputsV1 }
>();

/**
 * The one completion constructor: checks the owner outputs emitted for `facts`
 * (`checkOwnerOutputsV1`, scoped to `affectedPaths` for a successor, whole for null) and binds
 * them without mutating `facts`. Delivery, previews, policy facts and warm reuse read
 * `ownerOutputs`.
 */
export function withOwnerOutputsV1(
  facts: ColdFactSnapshot,
  outputs: ProjectOwnerOutputsV1,
  affectedPaths: readonly string[] | null,
): OwnerCompleteFactsV1 {
  if (AUTHENTIC_OWNER_OUTPUT_ATTACHMENTS_V1.has(facts)) {
    throw new TypeError("owner outputs attach to raw facts only");
  }
  checkOwnerOutputsV1(facts, outputs, affectedPaths);
  const attached = Object.freeze({ ...facts, ownerOutputs: outputs });
  copyRetainedFactState(facts, attached);
  AUTHENTIC_OWNER_OUTPUT_ATTACHMENTS_V1.set(attached, { source: facts, outputs });
  return attached;
}

/** Read-only proof that `withOwnerOutputsV1` created `facts`. */
export function isAuthenticOwnerOutputsV1(
  facts: ColdFactSnapshot,
  source?: ColdFactSnapshot,
): facts is OwnerCompleteFactsV1 {
  const slot = AUTHENTIC_OWNER_OUTPUT_ATTACHMENTS_V1.get(facts);
  return (
    slot !== undefined &&
    (source === undefined || slot.source === source) &&
    (facts as Partial<OwnerCompleteFactsV1>).ownerOutputs === slot.outputs
  );
}

/** The raw fact snapshot the owner outputs were emitted for. */
export function ownerFactSnapshotV1(facts: OwnerCompleteFactsV1): ColdFactSnapshot {
  const slot = AUTHENTIC_OWNER_OUTPUT_ATTACHMENTS_V1.get(facts);
  if (slot === undefined || facts.ownerOutputs !== slot.outputs) {
    throw new TypeError("owner fact snapshot requires authentic owner outputs");
  }
  return slot.source;
}

/** The linked effect definitions of the module at `path` in the completed facts' owner outputs. */
export function linkedEffectDefinitionsAtPathV1(
  facts: OwnerCompleteFactsV1,
  path: string,
): readonly LinkedDefinitionEffects[] {
  const effects = facts.ownerOutputs.effects;
  if (effects === null) return EMPTY_LINKED_DEFINITIONS;
  const owner = recordEffectsClaimOwnerV1(effects);
  if (owner === undefined) {
    throw new TypeError("linked effect lookup requires the NF record effects owner");
  }
  return owner.units.get(path)?.definitions ?? EMPTY_LINKED_DEFINITIONS;
}

const EMPTY_LINKED_DEFINITIONS: readonly LinkedDefinitionEffects[] = Object.freeze([]);

function assetDelta(
  before: ColdFactSnapshot,
  after: ColdFactSnapshot,
  changedPaths: readonly string[],
): CanonicalProjectAssetDeltaV1 {
  return canonicalProjectAssetDeltaV1({
    revision: 1,
    fromAssetManifestId: before.assets.manifest.manifestId,
    mutations: changedPaths.map((path) => {
      const prior = findSortedPath(before.assets.saved, path);
      const next = findSortedPath(after.assets.saved, path);
      return Object.freeze({
        path,
        before:
          prior === undefined
            ? null
            : {
                contentId: prior.contentId,
                byteLength: prior.byteLength,
                mimeType: prior.mimeType,
              },
        after: next === undefined ? null : { bytes: next.bytes },
      });
    }),
  });
}

/** Cold/opening oracle seam: derive the exact asset delta from two complete fact sets. */
export function deriveColdProjectAssetDeltaV1(
  before: ColdFactSnapshot,
  after: ColdFactSnapshot,
  changedPaths: readonly string[],
): CanonicalProjectAssetDeltaV1 {
  return assetDelta(before, after, changedPaths);
}

/**
 * The inventory kind of a package import binding. It is internal: no hint or authoring contract
 * names it, so it is not an {@link AuthoredDeclarationKind}.
 */
const IMPORT_BINDING_KIND = "import";
/**
 * The internal inventory kind of a module declaration no authored kind classifies: a plain `const`
 * or `let` (destructuring included), a type alias, an interface, a Router action.
 */
const OTHER_DECLARATION_KIND = "other";
type DeclarationIdentityKind =
  | AuthoredDeclarationKind
  | typeof IMPORT_BINDING_KIND
  | typeof OTHER_DECLARATION_KIND;

/**
 * Whether a row is an authored declaration. Only those take file hints and self correspondence;
 * the internal kinds serve edit pairing alone.
 */
function isAuthoredDeclarationRow(row: DeclarationIdentityRow): boolean {
  return (
    row.declarationKind !== IMPORT_BINDING_KIND && row.declarationKind !== OTHER_DECLARATION_KIND
  );
}

interface DeclarationIdentityRow {
  readonly ref: DeclarationCorrespondence["previous"];
  readonly id: string;
  readonly declarationKind: DeclarationIdentityKind;
  /**
   * Every local name the declaring module statement binds, in source order:
   * `["count", "setCount"]` for `const [count, setCount] = createSignal(0)`,
   * and one name for an ordinary declaration. Only the getter owns that
   * statement, so only it appears as a row here; the roster row binds both
   * names, and {@link completeModuleStatementPairsV1} needs the whole list.
   */
  readonly bindings: readonly string[];
}

/**
 * Local names per module statement, for the statements that bind more than
 * one. The roster binds a module-level declaration row to every name
 * `declarationLocalNames` reports at path length one, so this reads the same
 * statements the same way.
 */
function multiBinderModuleStatements(
  project: Pick<DerivedProject, "files">,
): ReadonlyMap<string, readonly string[]> {
  const rows = new Map<string, readonly string[]>();
  for (const file of project.files) {
    for (const child of moduleStatements(file.module.nf)) {
      const names = declarationLocalNames(child);
      if (names.length < 2) continue;
      const bindings = Object.freeze([...names]);
      for (const name of names) rows.set(`${file.path}\0${name}`, bindings);
    }
  }
  return rows;
}

function declarationInventory(
  project: Pick<DerivedProject, "files">,
  resolution: NativeSolidResolution = nativeSolidResolutionOf(project.files),
): ReadonlyMap<string, DeclarationIdentityRow> {
  const rows = new Map<string, DeclarationIdentityRow>();
  const multiBinder = multiBinderModuleStatements(project);
  const add = (
    path: string,
    name: string,
    id: string,
    declarationKind: DeclarationIdentityKind,
  ) => {
    const key = `${path}\0${name}`;
    rows.set(
      key,
      Object.freeze({
        ref: Object.freeze({
          scope: "module",
          modulePath: path,
          localName: name,
        }),
        id,
        declarationKind,
        bindings: multiBinder.get(key) ?? Object.freeze([name]),
      }),
    );
  };
  for (const file of project.files) {
    for (const [name, node] of file.module.fnNodes) add(file.path, name, node.id, "fn");
    for (const [name, node] of file.module.entityNodes) add(file.path, name, node.id, "entity");
    for (const [name, node] of file.module.serverFunctionNodes)
      add(file.path, name, node.id, "server-operation");
    for (const [name, node] of file.module.queryNodes)
      add(file.path, name, node.id, "server-query");
    for (const [name, node] of file.module.classNodes) add(file.path, name, node.id, "class");
    for (const [name, node] of file.module.componentNodes)
      add(file.path, name, node.nf.id, "component");
  }
  for (const file of project.files) {
    for (const binding of nativeSolidAuthoredBindingsInModule(
      resolution,
      file.path,
      file.module.nf,
    )) {
      add(file.path, binding.name, binding.nf.id, binding.kind);
    }
  }
  // Every other module declaration statement is one row, owned by its first binding as a
  // native-Solid statement is, and identified by the statement's content id. A type alias or
  // interface that shares a value's name binds no roster ref, so it waits for the value names.
  //
  // Each value binding of a package import is its own row, identified by the package and the name
  // it imports: adding a binding to the statement leaves its siblings unchanged, and a re-pointed
  // binding has a new id. A project import needs none, since its heads name the target declaration;
  // a type-only binding heads nothing. A local declaration keeps its own row under a shared name,
  // so import rows come last.
  for (const file of project.files) {
    const values = new Set<string>();
    // Interfaces of one name merge; their row's identity covers every merged declaration.
    const types = new Map<string, string[]>();
    const imports: (readonly [string, string])[] = [];
    for (const statement of moduleStatements(file.module.nf)) {
      if (TypeAliasDecl.is(statement) || InterfaceDecl.is(statement)) {
        const name = TypeAliasDecl.is(statement)
          ? TypeAliasDecl.name(statement)
          : InterfaceDecl.name(statement);
        const ids = types.get(name);
        if (ids === undefined) types.set(name, [statement.id]);
        else ids.push(statement.id);
      } else if (ImportDecl.is(statement)) {
        // A re-export binds no local name.
        if (statement.exported === true) continue;
        const target = ImportDecl.target(statement);
        const counted =
          ImportDecl.targetKind(statement) === "package" && !ImportDecl.typeOnly(statement);
        for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
          // `import type { … }` gives every binding mode `type`.
          if (ImportDecl.bindingMode(statement, index) === "type") continue;
          const local = ImportDecl.bindingLocal(statement, index);
          values.add(local);
          if (counted)
            imports.push([local, `${target}\0${ImportDecl.bindingImported(statement, index)}`]);
        }
      } else if (NamespaceImportDecl.is(statement)) {
        if (statement.exported === true || NamespaceImportDecl.mode(statement) === "type") continue;
        const local = NamespaceImportDecl.local(statement);
        values.add(local);
        if (NamespaceImportDecl.targetKind(statement) === "package")
          imports.push([local, `${NamespaceImportDecl.target(statement)}\0*`]);
      } else {
        const names = declarationLocalNames(statement);
        for (const name of names) values.add(name);
        if (names.length > 0 && !names.some((name) => rows.has(`${file.path}\0${name}`)))
          add(file.path, names[0]!, statement.id, OTHER_DECLARATION_KIND);
      }
    }
    for (const [name, ids] of types) {
      if (!values.has(name) && !rows.has(`${file.path}\0${name}`))
        add(file.path, name, ids.join("+"), OTHER_DECLARATION_KIND);
    }
    for (const [name, imported] of imports) {
      if (!rows.has(`${file.path}\0${name}`))
        add(file.path, name, `import\0${imported}`, IMPORT_BINDING_KIND);
    }
  }
  return rows;
}

/**
 * One file's rows of {@link declarationInventory} over a whole project. Every row key names its
 * own module, so a file's rows read only its own module, except the native-Solid kind of a
 * binding, whose initializer may resolve through other modules: `visited` holds each module the
 * resolution read, with the NF it read.
 */
interface FileDeclarationInventoryV1 {
  readonly rows: readonly (readonly [string, DeclarationIdentityRow])[];
  readonly visited: ReadonlyMap<string, NormNode | undefined>;
}
const FILE_DECLARATION_INVENTORIES = new WeakMap<object, FileDeclarationInventoryV1>();

/**
 * `declarationInventory(project)`, from each frozen file's retained rows while every module its
 * native-Solid resolution read still has the NF it read; other files derive again.
 */
export function successorDeclarationInventoryV1(
  project: Pick<DerivedProject, "files">,
): ReadonlyMap<string, DeclarationIdentityRow> {
  let modules: ReadonlyMap<string, NormNode> | undefined;
  const moduleAt = (path: string): NormNode | undefined =>
    (modules ??= new Map(project.files.map((file) => [file.path, file.module.nf]))).get(path);
  const rows = new Map<string, DeclarationIdentityRow>();
  let reused = false;
  for (const file of project.files) {
    const inventory = successorFileDeclarationInventoryV1(file, moduleAt);
    if (inventory.reused) reused = true;
    for (const [key, row] of inventory.value.rows) rows.set(key, row);
  }
  if (reused)
    workAudit("correspondence.declaration-inventory", rows, () => declarationInventory(project));
  return rows;
}

/**
 * One file's rows of {@link successorDeclarationInventoryV1}: its retained rows while every module
 * its native-Solid resolution read still has the NF it read (`moduleAt`), else derived again.
 */
function successorFileDeclarationInventoryV1(
  file: DerivedProject["files"][number],
  moduleAt: (path: string) => NormNode | undefined,
): { readonly value: FileDeclarationInventoryV1; readonly reused: boolean } {
  const inventory = FILE_DECLARATION_INVENTORIES.get(file);
  if (inventory !== undefined) {
    let stands = true;
    for (const [path, nf] of inventory.visited)
      if (moduleAt(path) !== nf) {
        stands = false;
        break;
      }
    if (stands) return { value: inventory, reused: true };
  }
  const visited = new Map<string, NormNode | undefined>();
  const own = declarationInventory(
    { files: [file] },
    {
      project: {
        moduleAt: (path) => {
          const nf = moduleAt(path);
          visited.set(path, nf);
          return nf;
        },
      },
      cache: resolutionCacheV1(),
    },
  );
  const value: FileDeclarationInventoryV1 = Object.freeze({
    rows: Object.freeze([...own]),
    visited,
  });
  if (Object.isFrozen(file)) FILE_DECLARATION_INVENTORIES.set(file, value);
  return { value, reused: false };
}

/** Focused conformance evidence; this package-private seam grants no authority. */
export function declarationInventoryEvidenceV1(project: Pick<DerivedProject, "files">): readonly {
  readonly modulePath: string;
  readonly localName: string;
  readonly id: string;
  readonly declarationKind: DeclarationIdentityKind;
  readonly bindings: readonly string[];
}[] {
  return Object.freeze(
    [...declarationInventory(project).values()].map((row) =>
      Object.freeze({
        modulePath: row.ref.modulePath,
        localName: row.ref.localName,
        id: row.id,
        declarationKind: row.declarationKind,
        bindings: row.bindings,
      }),
    ),
  );
}

interface ComponentDeclarationIdentityRow {
  readonly ref: DeclarationCorrespondence["previous"];
  /** NF content id of the declaring statement. */
  readonly id: string;
  /** Every local name that statement binds, in source order. */
  readonly bindings: readonly string[];
}

function componentDeclarationKey(ref: DeclarationCorrespondence["previous"]): string {
  if (ref.scope !== "component") {
    throw new TypeError("component declaration key requires a component-scoped ref");
  }
  return `${ref.modulePath}\0${ref.componentName}\0${ref.localName}`;
}

/**
 * Component-body declarations, addressed by component and binder name. These
 * are the rows a `const [draft, setDraft] = createSignal("")` inside a
 * component occupies; without them the certifier has no pair for that
 * statement and emits `remove` plus `add`.
 */
function componentDeclarationInventory(
  project: Pick<DerivedProject, "files">,
): ReadonlyMap<string, ComponentDeclarationIdentityRow> {
  const rows = new Map<string, ComponentDeclarationIdentityRow>();
  for (const row of authoredComponentScopedDeclarationsV1(project)) {
    rows.set(
      componentDeclarationKey(row.ref),
      Object.freeze({
        ref: row.ref,
        id: row.contentId,
        bindings: row.bindings,
      }),
    );
  }
  return rows;
}

/** Each frozen file's component-scoped declaration rows: they read that file alone. */
const FILE_COMPONENT_DECLARATIONS = new WeakMap<
  object,
  readonly (readonly [string, ComponentDeclarationIdentityRow])[]
>();

/** `componentDeclarationInventory(project)`, from each frozen file's retained rows. */
function retainedComponentDeclarationInventoryV1(
  project: Pick<DerivedProject, "files">,
): ReadonlyMap<string, ComponentDeclarationIdentityRow> {
  const rows = new Map<string, ComponentDeclarationIdentityRow>();
  let reused = false;
  for (const file of project.files) {
    let own = FILE_COMPONENT_DECLARATIONS.get(file);
    if (own === undefined) {
      own = Object.freeze([...componentDeclarationInventory({ files: [file] })]);
      if (Object.isFrozen(file)) FILE_COMPONENT_DECLARATIONS.set(file, own);
    } else {
      reused = true;
    }
    for (const [key, row] of own) rows.set(key, row);
  }
  if (reused)
    workAudit("correspondence.component-inventory", rows, () =>
      componentDeclarationInventory(project),
    );
  return rows;
}

/**
 * Pair component-scoped declarations by module, component and binder name.
 * There is no structural or candidate matching for them: a renamed or moved
 * component-scoped declaration is a remove plus an add.
 *
 * A statement pairs only when the successor's same-named component binds
 * exactly the same names in the same order. The certifier refuses a source row
 * whose bindings are only partially paired, so `const [draft, setDraft]`
 * becoming `const [draft, setDraftValue]` must pair neither name.
 */
function componentDeclarationCorrespondence(
  previous: ReadonlyMap<string, ComponentDeclarationIdentityRow>,
  next: ReadonlyMap<string, ComponentDeclarationIdentityRow>,
): readonly DeclarationCorrespondence[] {
  const rows: DeclarationCorrespondence[] = [];
  for (const [key, row] of previous) {
    const candidate = next.get(key);
    if (candidate === undefined) continue;
    if (
      row.bindings.length !== candidate.bindings.length ||
      row.bindings.some((name, index) => name !== candidate.bindings[index])
    )
      continue;
    const equal = row.id === candidate.id;
    rows.push(
      Object.freeze({
        previous: row.ref,
        next: candidate.ref,
        identity: equal ? ("equal" as const) : ("break" as const),
        evidence: equal ? ("exact-content" as const) : ("name-contract" as const),
      }),
    );
  }
  return rows;
}

interface SelfCorrespondenceRowsV1 {
  readonly declarations: readonly DeclarationCorrespondence[];
}

interface PathCorrespondenceInventoryV1 extends SelfCorrespondenceRowsV1 {
  readonly declarationIndex: ReadonlyMap<string, DeclarationIdentityRow>;
}

interface RetainedSelfCorrespondenceV1 extends SelfCorrespondenceRowsV1 {
  readonly byPath: ReadonlyMap<string, PathCorrespondenceInventoryV1>;
  readonly declarationIndex: ReadonlyMap<string, DeclarationIdentityRow>;
}

interface RetainedSemanticInventoriesV1 {
  readonly correspondenceDeclarations: PersistentSemanticInventoryV1<DeclarationCorrespondence>;
  readonly uniqueness: PersistentSemanticInventoryV1<unknown>;
  readonly references: PersistentSemanticInventoryV1<unknown>;
  readonly impact: PersistentSemanticInventoryV1<unknown>;
  readonly queries: PersistentSemanticInventoryV1<ColdQueryUseSite>;
  readonly routerActions: PersistentSemanticInventoryV1<ColdRouterUseSite>;
  readonly diagnostics: PersistentSemanticInventoryV1<ColdFactDiagnostic>;
}

/** Opaque fixed producer records. The snapshot root binds the accepted selector/context. */
export interface ProjectFactAnalysisSnapshotV1 {
  readonly projectUnit: Uint8Array;
  readonly units: readonly Uint8Array[];
  readonly projectParts: readonly ProjectAnalysisPartV1[];
  /**
   * The closure analyses of each module that has any (`@karst/nf-core`, `closureAnalysisPartV1`).
   * Restore seeds them; each is read on the first lookup of one of its owners, not at the start.
   */
  readonly closureParts: readonly ClosureAnalysisPartV1[];
}

interface SemanticAnalysisUnitJsonV1 {
  readonly unit: Omit<SemanticProjectUnitFactsV1, "bytes" | "normalizedLeaf">;
  readonly publicContractId: string | null;
  /** The module's import manifest is not stored: restore derives it from the import nodes. */
  readonly derived: {
    readonly path: string;
    readonly module: DerivedModuleSnapshotV1;
  } | null;
}

interface ReadSetSnapshotNodeV1 {
  readonly id: ReadSetPathNodeV1["id"];
  readonly value: ReadSetPathNodeV1["value"];
  readonly children: readonly (readonly [string, ReadSetSnapshotNodeV1])[];
}

type InventorySnapshotsV1 = {
  readonly [
    K in keyof RetainedSemanticInventoriesV1
  ]: RetainedSemanticInventoriesV1[K] extends PersistentSemanticInventoryV1<infer Row>
    ? SemanticInventorySnapshotV1<Row>
    : never;
};

interface ProjectAnalysisUnitJsonV1 {
  readonly admissionConfiguration: ColdFactSnapshot["admissionConfiguration"];
  readonly nativeActionCensus: NativeRouterActionCensus;
  readonly sourceManifestId: string;
  readonly assetManifestId: string;
  readonly normalizedProjectRevisionId: string;
  readonly projectFactSnapshotId: ColdFactSnapshot["projectFactSnapshotId"];
  readonly derivationContextId: ColdFactSnapshot["derivationContextId"];
  readonly claimAuthorities: ColdFactSnapshot["claimAuthorities"];
  /** Normalization's rewrite journal; the NF in history is of the rewritten form. */
  readonly rewrites: FinalSemanticProjectV1["rewrites"];
  readonly queries: ColdFactSnapshot["queries"];
  readonly routerActions: ColdFactSnapshot["routerActions"];
  readonly diagnostics: ColdFactSnapshot["diagnostics"];
  readonly diagnosticOwners: readonly (readonly [string, readonly number[]])[];
  readonly impact: ColdFactSnapshot["impact"];
  readonly roots: ColdFactSnapshot["roots"];
  readonly resolution: ResolutionIndexSnapshotV1;
  readonly resolutionSummary: { readonly resolvedStylesheetCount: number };
  readonly invalidations: readonly InvalidationWorkItemV1[];
  readonly inventories: InventorySnapshotsV1;
  readonly readSet: ReadSetSnapshotNodeV1 | null;
  readonly incoming: readonly (readonly [string, readonly number[]])[];
  readonly outgoing: readonly (readonly [string, readonly number[]])[];
  readonly correspondence: readonly (readonly [
    string,
    {
      readonly declarations: readonly DeclarationCorrespondence[];
      readonly declarationIndex: readonly (readonly [string, DeclarationIdentityRow])[];
    },
  ])[];
  /**
   * The environment names of the interpreted client and server units the process last published,
   * by unit id (`unitEnvironmentReadNamesRowsV1`). Restart prepares the units again with the same
   * ids; restore seeds these, so the first publication walks only the units an edit changed.
   */
  readonly unitEnvironmentNames: readonly UnitEnvironmentReadNamesRowV1[];
}

const ANALYSIS_UNIT_BYTES = new WeakMap<
  SemanticProjectUnitFactsV1,
  {
    readonly file: FinalSemanticProjectV1["files"][number] | null;
    readonly bytes: Uint8Array;
  }
>();
const ANALYSIS_READ_SET_NODES = new WeakMap<ReadSetPathNodeV1, ReadSetSnapshotNodeV1>();
const ANALYSIS_CORRESPONDENCE_ROWS = new WeakMap<
  PathCorrespondenceInventoryV1,
  readonly [
    string,
    {
      readonly declarations: readonly DeclarationCorrespondence[];
      readonly declarationIndex: readonly (readonly [string, DeclarationIdentityRow])[];
    },
  ]
>();
const ANALYSIS_DEPENDENCY_ROWS = new WeakMap<
  readonly ColdDependencyEdge[],
  readonly [string, readonly number[]]
>();
const ANALYSIS_DIAGNOSTIC_OWNER_ROWS = new WeakMap<
  readonly unknown[],
  readonly [string, readonly number[]]
>();

function actionCensusInputV1(facts: ColdFactSnapshot) {
  return {
    sources: Object.freeze(
      facts.derived.files.map((file) =>
        Object.freeze({ path: file.path, source: file.module.source }),
      ),
    ),
    view: nativeFactsViewOfV1(facts),
    project: {
      files: facts.derived.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: 0,
      rewrites: [],
      classDegrades: [],
    } satisfies NormProject,
  };
}

/** Idle snapshot preparation covers producer inputs omitted by a selected warm owner. */
export async function prepareProjectFactAnalysisSnapshotV1(facts: ColdFactSnapshot): Promise<void> {
  await deriveNativeRouterActionCensus(actionCensusInputV1(facts));
}

/** Called only by idle/shutdown snapshot construction, never acceptance. */
export function projectFactAnalysisSnapshotV1(
  facts: ColdFactSnapshot,
  unitEnvironmentNames: readonly UnitEnvironmentReadNamesRowV1[] = [],
): ProjectFactAnalysisSnapshotV1 {
  const inventories = RETAINED_SEMANTIC_INVENTORIES.get(facts);
  const resolution = RETAINED_RESOLUTION_INDEX.get(facts);
  const resolutionSummary = RETAINED_RESOLUTION_SUMMARY.get(facts);
  const correspondence = retainedCorrespondence(facts);
  const invalidations = RETAINED_INVALIDATION_SCHEDULE.get(facts);
  if (
    inventories === undefined ||
    resolution === undefined ||
    resolutionSummary === undefined ||
    correspondence === undefined ||
    invalidations === undefined
  ) {
    throw new TypeError("project analysis is missing producer-owned retained state");
  }
  const units = facts.semanticUnits.map((unit) => {
    const file = findSortedPath(facts.derived.files, unit.path) ?? null;
    const prior = ANALYSIS_UNIT_BYTES.get(unit);
    if (prior?.file === file) return prior.bytes;
    const { bytes: _bytes, normalizedLeaf: _leaf, ...fields } = unit;
    if (!AUTHENTIC_SEMANTIC_UNITS_V1.has(unit))
      throw new TypeError("semantic unit is not authentic");
    const json: SemanticAnalysisUnitJsonV1 = {
      unit: fields,
      publicContractId: PUBLIC_CONTRACT_IDS.get(unit) ?? null,
      derived:
        file === null ? null : { path: file.path, module: derivedModuleSnapshotV1(file.module) },
    };
    const bytes = UTF8.encode(JSON.stringify(json));
    ANALYSIS_UNIT_BYTES.set(unit, { file, bytes });
    return bytes;
  });
  const readSet = (node: ReadSetPathNodeV1 | undefined): ReadSetSnapshotNodeV1 | null => {
    if (node === undefined) return null;
    const prior = ANALYSIS_READ_SET_NODES.get(node);
    if (prior !== undefined) return prior;
    const result: ReadSetSnapshotNodeV1 = Object.freeze({
      id: node.id,
      value: node.value,
      children: Object.freeze(
        [...node.children].map(([key, child]) => Object.freeze([key, readSet(child)!] as const)),
      ),
    });
    ANALYSIS_READ_SET_NODES.set(node, result);
    return result;
  };
  const dependencyIndex = retainedDependencies(facts);
  const edgeIndex = new Map(resolution.bound.edges.map((row, at) => [row, at]));
  // forEach: the rows are a stacked persistent map, whose iterators first collect a snapshot.
  const dependencyRows = (rows: ReadonlyMap<string, readonly ColdDependencyEdge[]>) => {
    const out: (readonly [string, readonly number[]])[] = [];
    rows.forEach((edges, path) => {
      const indexes = edges.map((edge) => {
        const at = edgeIndex.get(edge);
        if (at === undefined)
          throw new TypeError("dependency index names a row outside the resolution roster");
        return at;
      });
      const prior = ANALYSIS_DEPENDENCY_ROWS.get(edges);
      if (prior?.[0] === path && isDeepStrictEqual(prior[1], indexes)) {
        out.push(prior);
        return;
      }
      const result = Object.freeze([path, Object.freeze(indexes)] as const);
      ANALYSIS_DEPENDENCY_ROWS.set(edges, result);
      out.push(result);
    });
    return out;
  };
  const json: ProjectAnalysisUnitJsonV1 = {
    admissionConfiguration: facts.admissionConfiguration,
    nativeActionCensus: nativeRouterActionCensusSnapshotV1(actionCensusInputV1(facts)),
    sourceManifestId: facts.source.manifest.manifestId,
    assetManifestId: facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
    projectFactSnapshotId: facts.projectFactSnapshotId,
    derivationContextId: facts.derivationContextId,
    claimAuthorities: facts.claimAuthorities,
    rewrites: facts.derived.rewrites,
    queries: facts.queries,
    routerActions: facts.routerActions,
    diagnostics: facts.diagnostics,
    impact: facts.impact,
    roots: facts.roots,
    diagnosticOwners: (() => {
      const retained = LAZY_GROUPED_PATH_ROWS.get(facts.diagnostics);
      if (retained === undefined) throw new TypeError("diagnostic owner index is missing");
      const indexes = new Map(facts.diagnostics.map((row, at) => [row, at]));
      // The current content roster owns membership; the retained grouping may still carry empty
      // paths from a removed module, or omit a newly added owner without diagnostics.
      return facts.semanticUnits.map(({ path }) => {
        const rows = retained.atPath(path);
        const current = rows.map((row) => {
          const at = indexes.get(row as ColdFactDiagnostic);
          if (at === undefined) throw new TypeError("diagnostic owner names a missing row");
          return at;
        });
        const prior = ANALYSIS_DIAGNOSTIC_OWNER_ROWS.get(rows);
        if (prior?.[0] === path && isDeepStrictEqual(prior[1], current)) return prior;
        const result = Object.freeze([path, Object.freeze(current)] as const);
        ANALYSIS_DIAGNOSTIC_OWNER_ROWS.set(rows, result);
        return result;
      });
    })(),
    resolution: resolutionIndexSnapshotV1(resolution),
    resolutionSummary,
    invalidations,
    inventories: Object.fromEntries(
      Object.entries(inventories).map(([key, inventory]) => [
        key,
        semanticInventorySnapshotV1(inventory),
      ]),
    ) as InventorySnapshotsV1,
    readSet: readSet(RETAINED_READ_SET.get(facts)),
    incoming: dependencyRows(dependencyIndex.incoming),
    outgoing: dependencyRows(dependencyIndex.outgoing),
    correspondence: [...correspondence.byPath].map(([path, row]) => {
      const prior = ANALYSIS_CORRESPONDENCE_ROWS.get(row);
      if (prior?.[0] === path) return prior;
      const result = Object.freeze([
        path,
        Object.freeze({
          declarations: row.declarations,
          declarationIndex: Object.freeze([...row.declarationIndex]),
        }),
      ] as const);
      ANALYSIS_CORRESPONDENCE_ROWS.set(row, result);
      return result;
    }),
    unitEnvironmentNames,
  };
  const closureParts = facts.derived.files.flatMap(
    (file) => closureAnalysisPartV1(file.path, file.module.nf) ?? [],
  );
  return Object.freeze({
    units: Object.freeze(units),
    ...projectAnalysisPartsV1(json),
    closureParts: Object.freeze(closureParts),
  });
}

function restoreProjectFactAnalysisV1(
  input: RestoredNormalizationInputV1,
  source: ColdFactSnapshot["source"],
  assets: ColdFactSnapshot["assets"],
  context: ResolvedDerivationContextV1,
): ColdFactSnapshot {
  const saved = input.snapshot.analysis;
  if (saved === undefined) throw new TypeError("project analysis snapshot is missing");
  // Every value of the restored parts was parsed by this call and has no other holder.
  const project = freezeParsedAnalysisJson(
    restoredProjectAnalysisPartsV1(saved.projectUnit, saved.projectParts),
  ) as ProjectAnalysisUnitJsonV1;
  if (
    !sameAdmissionConfigurationV1(project.admissionConfiguration, context.admissionConfiguration) ||
    project.derivationContextId !== context.id ||
    project.sourceManifestId !== source.manifest.manifestId ||
    project.assetManifestId !== assets.manifest.manifestId ||
    project.normalizedProjectRevisionId !== input.normalized.revision.normalizedProjectRevisionId
  ) {
    throw new TypeError(
      "project analysis does not bind the accepted content and derivation context",
    );
  }
  seedUnitEnvironmentReadNamesV1(project.unitEnvironmentNames);
  const modules = source.source.files
    .filter((file) => file.kind === "module")
    .map((file) => ({ path: file.path, source: UTF8_FATAL.decode(file.bytes) }));
  const norm = restoredNormProjectV1(modules, input.normalized, input.snapshot, project.rewrites);
  const normByPath = new Map(norm.files.map((file) => [file.path, file]));
  const leafByPath = normalizedLeaves(input.normalized);
  const sourceByPath = new Map(source.source.files.map((file) => [file.path, file]));
  const assetByPath = new Map(assets.saved.map((file) => [file.path, file]));
  const derivedFiles: FinalSemanticProjectV1["files"][number][] = [];
  const seen = new Set<string>();
  const semanticUnits = saved.units.map((bytes) => {
    const json = parseImmutableAnalysisJson<SemanticAnalysisUnitJsonV1>(UTF8_FATAL.decode(bytes));
    const { path } = json.unit;
    const leaf = leafByPath.get(path);
    const content = sourceByPath.get(path) ?? assetByPath.get(path);
    if (seen.has(path) || leaf === undefined || content === undefined)
      throw new TypeError("semantic analysis unit names missing or duplicate accepted content");
    seen.add(path);
    const unit = Object.freeze({
      ...json.unit,
      normalizedLeaf: leaf,
      get bytes() {
        return Uint8Array.from(content.bytes);
      },
    });
    AUTHENTIC_SEMANTIC_UNITS_V1.add(unit);
    if (json.publicContractId !== null) PUBLIC_CONTRACT_IDS.set(unit, json.publicContractId);
    let file: FinalSemanticProjectV1["files"][number] | null = null;
    if (json.derived !== null) {
      const normalized = normByPath.get(path);
      const authored = modules.find((row) => row.path === path);
      if (normalized === undefined || authored === undefined || json.derived.path !== path)
        throw new TypeError("derived analysis unit names another module");
      file = deeplyImmutable({
        path,
        module: restoreDerivedModuleV1(authored.source, normalized.nf, json.derived.module),
        imports: normalized.imports,
      });
      bindNormalizedSourceFileForDerivedV1(normalized, file);
      derivedFiles.push(file);
    } else if (json.unit.unitKind === "module")
      throw new TypeError("module analysis result is missing");
    ANALYSIS_UNIT_BYTES.set(unit, { file, bytes });
    return unit;
  });
  if (seen.size !== sourceByPath.size + assetByPath.size)
    throw new TypeError("semantic analysis units do not cover accepted content");
  const resolution = restoreResolutionIndexV1(project.resolution);
  if (
    !resolutionIndexMatchesAuthority(resolution, {
      snapshotId: project.projectFactSnapshotId,
      derivationContextId: context.id,
      importResolution: context.importResolution.authorityId,
    })
  )
    throw new TypeError("restored resolution index names another fact authority");
  const childIds = new Set(
    input.normalized.nodes.flatMap((node) =>
      node.kind === "branch" ? node.children.map((child) => child.nodeId) : [],
    ),
  );
  const normalizedRoot = input.normalized.nodes.find((node) => !childIds.has(node.id));
  if (input.normalized.revision.root !== null && normalizedRoot === undefined)
    throw new TypeError("accepted normalized root is missing");
  // History visits material in tree order; the incremental material roster is indexed by id.
  const normalized = retainNormalizedTreeState(
    Object.freeze({
      ...input.normalized,
      material: Object.freeze(
        [...input.normalized.material].sort((left, right) =>
          canonicalBytewiseCompare(left.id, right.id),
        ),
      ),
    }),
    normalizedRoot ?? null,
    input.normalized.nodes,
  );
  const facts: ColdFactSnapshot = Object.freeze({
    projectFactSnapshotId: project.projectFactSnapshotId,
    derivationContextId: project.derivationContextId,
    admissionConfiguration: context.admissionConfiguration,
    claimAuthorities: project.claimAuthorities,
    source,
    assets,
    normalized,
    derived: Object.freeze({ files: Object.freeze(derivedFiles), rewrites: norm.rewrites }),
    resolutions: resolution.bound.queries,
    dependencies: resolution.bound.edges,
    queries: project.queries,
    routerActions: project.routerActions,
    diagnostics: project.diagnostics,
    impact: project.impact,
    roots: project.roots,
    semanticUnits: Object.freeze(semanticUnits),
  });
  const paths = Object.freeze(semanticUnits.map((unit) => unit.path));
  RETAINED_RESOLUTION_INDEX.set(facts, resolution);
  RETAINED_RESOLUTION_SUMMARY.set(facts, project.resolutionSummary);
  RETAINED_INVALIDATION_SCHEDULE.set(facts, project.invalidations);
  RETAINED_SEMANTIC_INVENTORIES.set(
    facts,
    Object.fromEntries(
      Object.entries(project.inventories).map(([key, inventory]) => [
        key,
        restoreSemanticInventoryV1(inventory),
      ]),
    ) as unknown as RetainedSemanticInventoriesV1,
  );
  const readSet = (node: ReadSetSnapshotNodeV1 | null): ReadSetPathNodeV1 | undefined =>
    node === null
      ? undefined
      : Object.freeze({
          id: node.id,
          value: node.value,
          children: persistentMap(
            new Map(node.children.map(([key, child]) => [key, readSet(child)!])),
            new Map(),
          ),
        });
  RETAINED_READ_SET.set(facts, readSet(project.readSet));
  const dependencies = (rows: ProjectAnalysisUnitJsonV1["incoming"]) =>
    persistentMap(
      new Map(
        rows.map(([path, indexes]) => [
          path,
          Object.freeze(
            indexes.map((at) => {
              const edge = facts.dependencies[at];
              if (!Number.isSafeInteger(at) || at < 0 || edge === undefined)
                throw new TypeError("dependency index names a missing resolution row");
              return edge;
            }),
          ),
        ]),
      ),
      new Map(),
    );
  RETAINED_DEPENDENCIES.set(facts, {
    incoming: dependencies(project.incoming),
    outgoing: dependencies(project.outgoing),
  });
  const byPath = new Map(
    project.correspondence.map(([path, row]) => [
      path,
      deeplyImmutable({
        ...row,
        declarationIndex: new Map(row.declarationIndex),
      }),
    ]),
  );
  for (const file of derivedFiles) {
    const row = byPath.get(file.path);
    if (row === undefined) throw new TypeError("module correspondence inventory is missing");
    FILE_CORRESPONDENCE_INVENTORIES.set(file, row);
  }
  retainDeclarationIndexes(
    facts,
    deeplyImmutable({
      byPath,
      declarations: [...byPath.values()].flatMap((row) => row.declarations),
      declarationIndex: new Map([...byPath.values()].flatMap((row) => [...row.declarationIndex])),
    }),
  );
  FACT_PATH_ROSTER.set(facts, paths);
  const diagnosticOwners = new Map(
    project.diagnosticOwners.map(([path, indexes]) => [
      path,
      Object.freeze(
        indexes.map((at) => {
          const row = facts.diagnostics[at];
          if (!Number.isSafeInteger(at) || at < 0 || row === undefined)
            throw new TypeError("diagnostic owner names a missing row");
          return row;
        }),
      ),
    ]),
  );
  LAZY_GROUPED_PATH_ROWS.set(
    facts.diagnostics,
    Object.freeze({
      paths: Object.freeze(project.diagnosticOwners.map(([path]) => path)),
      atPath: (path: string) => {
        let rows = diagnosticOwners.get(path);
        if (rows === undefined) diagnosticOwners.set(path, (rows = Object.freeze([])));
        return rows;
      },
    }),
  );
  RETAINED_CURRENT_OWNER_FACTS.set(facts, buildCurrentOwnerFactIndex(facts, paths));
  retainCatalogInstanceMarkersV1(facts);
  retainFileRouteInventoryV1(facts);
  retainServerOnlyModulesV1(facts);
  retainContentIndexes(facts, undefined, undefined, () => {});
  restoreNativeRouterActionCensusV1(actionCensusInputV1(facts), project.nativeActionCensus);
  return facts;
}

const RETAINED_SEMANTIC_INVENTORIES = new WeakMap<
  ColdFactSnapshot,
  RetainedSemanticInventoriesV1
>();

/** Focused conformance evidence; this package-private seam grants no authority. */
export function retainedSemanticInventoryEvidenceV1(facts: ColdFactSnapshot) {
  const value = RETAINED_SEMANTIC_INVENTORIES.get(facts);
  if (value === undefined) return undefined;
  return Object.freeze(
    Object.fromEntries(
      Object.entries(value).map(([family, inventory]) => [
        family,
        Object.freeze({
          rootId: inventory.rootId,
          ownerCount: inventory.ownerCount,
          rowCount: inventory.rowCount,
          root: inventory.root,
        }),
      ]),
    ) as Readonly<
      Record<
        keyof RetainedSemanticInventoriesV1,
        Readonly<{
          rootId: `b3:${string}`;
          ownerCount: number;
          rowCount: number;
          root: PersistentSemanticInventoryV1<unknown>["root"];
        }>
      >
    >,
  );
}

function rowsAtPath<T extends { readonly path: string }>(
  rows: readonly T[],
  path: string,
): readonly T[] {
  const start = sortedPathIndex(rows, path).index;
  let end = start;
  while (rows[end]?.path === path) end += 1;
  return start === end ? Object.freeze([]) : Object.freeze(rows.slice(start, end));
}

function diagnosticRowsAtPath(
  rows: readonly ColdFactDiagnostic[],
  path: string,
): readonly ColdFactDiagnostic[] {
  const lazy = lazyRowsAtPathV1<ColdFactDiagnostic>(rows, path);
  if (lazy !== undefined) return lazy;
  return Object.freeze(rows.filter((row) => row.file === path || row.message.includes(path)));
}

function retainDiagnosticOwners(
  rows: readonly ColdFactDiagnostic[],
  paths: readonly string[],
): void {
  if (LAZY_GROUPED_PATH_ROWS.has(rows as object)) return;
  const byPath = new Map(paths.map((path) => [path, [] as ColdFactDiagnostic[]]));
  for (const row of rows) {
    const owner =
      row.file !== undefined && byPath.has(row.file)
        ? row.file
        : (paths.find((path) => row.message.includes(path)) ?? paths[0]);
    if (owner !== undefined) byPath.get(owner)!.push(row);
  }
  LAZY_GROUPED_PATH_ROWS.set(
    rows as object,
    Object.freeze({
      paths,
      atPath: (path: string) => {
        let rows = byPath.get(path);
        if (rows === undefined) byPath.set(path, (rows = []));
        return Object.freeze(rows);
      },
    }),
  );
}

function replaceOwnedDiagnosticRows(
  before: readonly ColdFactDiagnostic[],
  after: readonly ColdFactDiagnostic[],
  path: string,
  observe: SemanticInventoryObserver = () => {},
): readonly ColdFactDiagnostic[] {
  const retained = LAZY_GROUPED_PATH_ROWS.get(before as object);
  if (retained === undefined) {
    throw new TypeError("retained diagnostic owner index is unavailable");
  }
  const prior = lazyRowsAtPathV1<ColdFactDiagnostic>(before, path)!;
  if (isDeepStrictEqual(prior, after)) return before;
  let low = 0;
  let high = retained.paths.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    observe("inventoryComparisons");
    if (canonicalBytewiseCompare(retained.paths[middle]!, path) < 0) low = middle + 1;
    else high = middle;
  }
  observe("inventoryOwnerLookups");
  const paths =
    prior.length === 0 && after.length > 0 && retained.paths[low] !== path
      ? persistentSplice(retained.paths, low, 0, [path])
      : retained.paths;
  return lazyGroupedPathRowsV1(paths, before.length - prior.length + after.length, (owner) =>
    owner === path ? after : (retained.atPath(owner) as readonly ColdFactDiagnostic[]),
  );
}

function inventoryPathRows(
  facts: Pick<
    ColdFactSnapshot,
    | "derived"
    | "resolutions"
    | "queries"
    | "routerActions"
    | "diagnostics"
    | "semanticUnits"
    | "claimAuthorities"
  >,
  path: string,
): Readonly<{
  provenanceId: string;
  correspondenceDeclarations: readonly DeclarationCorrespondence[];
  uniqueness: readonly unknown[];
  references: readonly unknown[];
  impact: readonly unknown[];
  queries: readonly ColdQueryUseSite[];
  routerActions: readonly ColdRouterUseSite[];
  diagnostics: readonly ColdFactDiagnostic[];
}> {
  const unit = findSortedPath(facts.semanticUnits, path);
  const file = findSortedPath(facts.derived.files, path);
  const correspondenceRows = file === undefined ? undefined : pathCorrespondenceInventory(file);
  const provenanceId =
    unit === undefined
      ? "absent"
      : [
          unit.contentId,
          unit.reuseKey.catalogContracts,
          unit.reuseKey.parserCompiler,
          unit.reuseKey.importResolution,
          unit.reuseKey.correspondenceImpact,
        ].join("\0");
  const uniqueness =
    unit === undefined
      ? Object.freeze([])
      : Object.freeze(
          unit.declarations.map((row) =>
            Object.freeze({
              path,
              name: row.name,
              kind: row.kind,
              exported: row.exported,
              publicSummaryId: row.publicSummaryId,
            }),
          ),
        );
  // Import statements are the derived imports above; references and call edges are the view's
  // resolved rows, which name targets by key.
  const view = file === undefined ? undefined : nativeFactsViewOfDerivedV1(facts.derived);
  const nativeReferences = [
    ...(view?.references(path) ?? []).map((row) => Object.freeze({ kind: "reference", row })),
    ...(view?.calls(path) ?? []).flatMap((row) =>
      row.edge === null ? [] : [Object.freeze({ kind: "call", row })],
    ),
    ...resolutionRowsAtPathV1(facts.resolutions, path).map((row) =>
      Object.freeze({ kind: "resolution", row }),
    ),
  ];
  const references =
    unit === undefined || file === undefined
      ? Object.freeze([])
      : Object.freeze([
          Object.freeze({
            kind: "authority-evidence",
            catalogContracts: facts.claimAuthorities.catalogContracts,
            parserCompiler: facts.claimAuthorities.parserCompiler,
          }),
          Object.freeze({ kind: "derived-imports", imports: file.imports }),
          ...nativeReferences,
        ]);
  return Object.freeze({
    provenanceId,
    correspondenceDeclarations: correspondenceRows?.declarations ?? Object.freeze([]),
    uniqueness,
    references,
    impact:
      unit === undefined
        ? Object.freeze([])
        : Object.freeze([
            Object.freeze({
              path,
              unitKind: unit.unitKind,
              contentId: unit.contentId,
              normalizedLeaf: unit.normalizedLeaf,
            }),
          ]),
    queries: rowsAtPath(facts.queries, path),
    routerActions: rowsAtPath(facts.routerActions, path),
    diagnostics: diagnosticRowsAtPath(facts.diagnostics, path),
  });
}

const INVENTORY_DOMAINS = Object.freeze({
  correspondenceDeclarations: "correspondence-declarations-v1",
  uniqueness: "declaration-uniqueness-v1",
  references: "semantic-references-v1",
  impact: "impact-path-census-v1",
  queries: "query-use-sites-v1",
  routerActions: "router-action-use-sites-v1",
  diagnostics: "diagnostics-v1",
});

function buildRetainedSemanticInventories(
  facts: ColdFactSnapshot,
  paths: readonly string[],
  observe: SemanticInventoryObserver,
): RetainedSemanticInventoriesV1 {
  const rows = paths.map((path) => Object.freeze({ path, ...inventoryPathRows(facts, path) }));
  const build = <K extends keyof RetainedSemanticInventoriesV1>(family: K) =>
    buildSemanticInventoryV1(
      INVENTORY_DOMAINS[family],
      rows.map((row) =>
        Object.freeze({
          owner: row.path,
          provenanceId: row.provenanceId,
          rows: row[family],
          reasons: Object.freeze([{ kind: "cold-construction" as const }]),
        }),
      ),
      observe,
    ) as RetainedSemanticInventoriesV1[K];
  return Object.freeze({
    correspondenceDeclarations: build("correspondenceDeclarations"),
    uniqueness: build("uniqueness"),
    references: build("references"),
    impact: build("impact"),
    queries: build("queries"),
    routerActions: build("routerActions"),
    diagnostics: build("diagnostics"),
  });
}

function updateRetainedSemanticInventories(
  before: RetainedSemanticInventoriesV1,
  facts: ColdFactSnapshot,
  paths: readonly string[],
  observe: SemanticInventoryObserver,
  invalidations: readonly InvalidationWorkItemV1[] = paths.map((owner) =>
    Object.freeze({
      owner,
      reasons: Object.freeze([{ kind: "source-content" as const, owner }]),
    }),
  ),
): RetainedSemanticInventoriesV1 {
  let result = before;
  const byOwner = new Map(invalidations.map((item) => [item.owner, item.reasons]));
  for (const path of paths) {
    const rows = inventoryPathRows(facts, path);
    const reasons = byOwner.get(path);
    if (reasons === undefined || reasons.length === 0) {
      throw new TypeError("semantic inventory path has no typed invalidation reason");
    }
    const update = <K extends keyof RetainedSemanticInventoriesV1>(family: K) =>
      updateSemanticInventoryOwnerV1(
        result[family],
        {
          owner: path,
          provenanceId: rows.provenanceId,
          rows: rows[family],
          reasons,
        },
        observe,
      ) as RetainedSemanticInventoriesV1[K];
    result = Object.freeze({
      correspondenceDeclarations: update("correspondenceDeclarations"),
      uniqueness: update("uniqueness"),
      references: update("references"),
      impact: update("impact"),
      queries: update("queries"),
      routerActions: update("routerActions"),
      diagnostics: update("diagnostics"),
    });
  }
  return result;
}

const SELF_CORRESPONDENCE = new WeakMap<ColdFactSnapshot, RetainedSelfCorrespondenceV1>();
const PROJECT_CORRESPONDENCE_INVENTORIES = new WeakMap<
  FinalSemanticProjectV1,
  RetainedSelfCorrespondenceV1
>();
const FILE_CORRESPONDENCE_INVENTORIES = new WeakMap<
  DerivedProject["files"][number],
  PathCorrespondenceInventoryV1
>();

function retainDeclarationIndexes(
  facts: ColdFactSnapshot,
  retained: RetainedSelfCorrespondenceV1,
): void {
  SELF_CORRESPONDENCE.set(facts, retained);
  PROJECT_CORRESPONDENCE_INVENTORIES.set(facts.derived, retained);
}

function selfCorrespondence(
  declarations: ReadonlyMap<string, DeclarationIdentityRow>,
): SelfCorrespondenceRowsV1 {
  return Object.freeze({
    declarations: Object.freeze(
      [...declarations.values()].flatMap((row) =>
        !isAuthoredDeclarationRow(row)
          ? []
          : [
              Object.freeze({
                previous: row.ref,
                next: row.ref,
                identity: "equal" as const,
                evidence: "exact-content" as const,
              }),
            ],
      ),
    ),
  });
}

function pathCorrespondenceInventory(
  file: DerivedProject["files"][number],
): PathCorrespondenceInventoryV1 {
  const cached = FILE_CORRESPONDENCE_INVENTORIES.get(file);
  if (cached !== undefined) return cached;
  const declarationIndex = declarationInventory({ files: [file] });
  const retained = Object.freeze({
    ...selfCorrespondence(declarationIndex),
    declarationIndex,
  });
  FILE_CORRESPONDENCE_INVENTORIES.set(file, retained);
  return retained;
}

function retainSelfCorrespondence(facts: ColdFactSnapshot): number {
  const byPath = new Map<string, PathCorrespondenceInventoryV1>();
  const declarationIndex = new Map<string, DeclarationIdentityRow>();
  const declarations: DeclarationCorrespondence[] = [];
  for (const file of facts.derived.files) {
    const inventory = pathCorrespondenceInventory(file);
    byPath.set(file.path, inventory);
    for (const [key, row] of inventory.declarationIndex) declarationIndex.set(key, row);
    declarations.push(...inventory.declarations);
  }
  retainDeclarationIndexes(
    facts,
    Object.freeze({
      byPath,
      declarationIndex,
      declarations: Object.freeze(declarations),
    }),
  );
  return declarations.length;
}

function retainedCorrespondence(facts: ColdFactSnapshot): RetainedSelfCorrespondenceV1 | undefined {
  const retained =
    SELF_CORRESPONDENCE.get(facts) ?? PROJECT_CORRESPONDENCE_INVENTORIES.get(facts.derived);
  if (retained !== undefined) retainDeclarationIndexes(facts, retained);
  return retained;
}

function replaceCorrespondencePathRows<T>(
  before: readonly T[],
  after: readonly T[],
  path: string,
  pathOf: (row: T) => string,
): readonly T[] {
  const retained = LAZY_GROUPED_PATH_ROWS.get(before as object);
  if (retained !== undefined) {
    const previous = lazyRowsAtPathV1<T>(before as readonly unknown[], path)!;
    const paths =
      previous.length === 0 && after.length > 0
        ? Object.freeze([...new Set([...retained.paths, path])].sort(canonicalBytewiseCompare))
        : retained.paths;
    return lazyGroupedPathRowsV1(paths, before.length - previous.length + after.length, (owner) =>
      owner === path ? after : (retained.atPath(owner) as readonly T[]),
    );
  }
  let low = 0;
  let high = before.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (canonicalBytewiseCompare(pathOf(before[middle]!), path) < 0) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (end < before.length && pathOf(before[end]!) === path) end += 1;
  return persistentSplice(before, low, end - low, after);
}

function retainSuccessorCorrespondence(
  before: RetainedSelfCorrespondenceV1,
  after: ColdFactSnapshot,
  changedPaths: readonly string[],
): RetainedSelfCorrespondenceV1 {
  const cached = retainedCorrespondence(after);
  if (cached !== undefined) return cached;
  const pathChanges = new Map<string, PathCorrespondenceInventoryV1 | null>();
  const declarationChanges = new Map<string, DeclarationIdentityRow | null>();
  let declarations = before.declarations;
  for (const path of changedPaths) {
    const previous = before.byPath.get(path);
    const file = findSortedPath(after.derived.files, path);
    const next = file === undefined ? undefined : pathCorrespondenceInventory(file);
    if (previous === next) continue;
    pathChanges.set(path, next ?? null);
    for (const key of previous?.declarationIndex.keys() ?? []) declarationChanges.set(key, null);
    for (const [key, row] of next?.declarationIndex ?? []) declarationChanges.set(key, row);
    declarations = replaceCorrespondencePathRows(
      declarations,
      next?.declarations ?? [],
      path,
      (row) => row.previous.modulePath,
    );
  }
  const retained = Object.freeze({
    byPath: persistentMap(before.byPath, pathChanges),
    declarationIndex: persistentMap(before.declarationIndex, declarationChanges),
    declarations,
  });
  retainDeclarationIndexes(after, retained);
  return retained;
}

interface PreparedDeclarationTransitionV2 {
  readonly rows: readonly DeclarationCorrespondence[];
  readonly candidates: readonly AuthoredDeclarationCandidateEdge[];
  readonly inventoryUnitsScanned: number;
}

function compareDeclarationCandidateEdges(
  left: AuthoredDeclarationCandidateEdge,
  right: AuthoredDeclarationCandidateEdge,
): number {
  const previous = compareAuthoredDeclarationRefs(left.previous, right.previous);
  return previous === 0 ? compareAuthoredDeclarationRefs(left.next, right.next) : previous;
}

/**
 * A module statement pairs all of its binders or none of them.
 *
 * `const [count, setCount] = createSignal(0)` at module scope binds two names,
 * but only the getter owns the declaration, so only `count` reaches the
 * inventory above. The roster row for that statement binds BOTH names and the
 * certifier refuses a source row that is only partially paired, so pairing
 * `count` alone makes the next revision fail to prepare with
 * `a multi-binding source row is only partially paired`.
 *
 * So, for every module statement that binds more than one name: when the paired
 * successor statement binds exactly the same names in the same order, each
 * binder the inventory does not name gets a sibling row carrying the owner's
 * identity; otherwise the owner's own pair is withdrawn and the statement
 * becomes a remove plus an add. The withdrawn keys stay marked used by the
 * caller, so no later loop re-pairs them.
 *
 * Live preparation and retained-basis rederivation both call this with the rows
 * they have just derived, so the two cannot disagree — recovery refuses a
 * persisted basis that differs from its own rederivation.
 *
 * A sibling carries the owner's evidence.
 *
 * An asserted pair — a module-declaration hint — that
 * the successor statement cannot honour throws, rather than silently dropping
 * authenticated evidence. A bulk file hint is best-effort (it already skips a
 * declaration the successor file does not name), so it is withdrawn instead.
 */
function completeModuleStatementPairsV1(
  rows: readonly DeclarationCorrespondence[],
  previous: ReadonlyMap<string, DeclarationIdentityRow>,
  next: ReadonlyMap<string, DeclarationIdentityRow>,
  asserted: ReadonlySet<string>,
): readonly DeclarationCorrespondence[] {
  const key = (ref: DeclarationCorrespondence["previous"]): string =>
    `${ref.modulePath}\0${ref.localName}`;
  const sameStatement = (left: DeclarationIdentityRow, right: DeclarationIdentityRow): boolean =>
    left.ref.modulePath === right.ref.modulePath && left.bindings[0] === right.bindings[0];
  interface StatementGroup {
    readonly previousRow: DeclarationIdentityRow;
    readonly nextRow: DeclarationIdentityRow;
    readonly rows: DeclarationCorrespondence[];
  }
  const kept: DeclarationCorrespondence[] = [];
  const groups = new Map<string, StatementGroup>();
  for (const row of rows) {
    const previousRow =
      row.previous.scope === "module" ? previous.get(key(row.previous)) : undefined;
    const nextRow = row.next.scope === "module" ? next.get(key(row.next)) : undefined;
    if (
      previousRow === undefined ||
      nextRow === undefined ||
      (previousRow.bindings.length < 2 && nextRow.bindings.length < 2)
    ) {
      kept.push(row);
      continue;
    }
    const groupKey = `${previousRow.ref.modulePath}\0${previousRow.bindings[0]}`;
    const group = groups.get(groupKey) ?? { previousRow, nextRow, rows: [] };
    group.rows.push(row);
    groups.set(groupKey, group);
  }
  for (const group of groups.values()) {
    const previousBindings = group.previousRow.bindings;
    const nextBindings = group.nextRow.bindings;
    const paired = new Set(group.rows.map((row) => row.previous.localName));
    const honoured =
      previousBindings.length === nextBindings.length &&
      previousBindings.every((name, index) => name === nextBindings[index]) &&
      group.rows.every(
        (row) =>
          row.previous.localName === row.next.localName &&
          sameStatement(previous.get(key(row.previous))!, group.previousRow) &&
          sameStatement(next.get(key(row.next))!, group.nextRow),
      ) &&
      previousBindings.every(
        (name) =>
          paired.has(name) ||
          (!previous.has(`${group.previousRow.ref.modulePath}\0${name}`) &&
            !next.has(`${group.nextRow.ref.modulePath}\0${name}`)),
      );
    if (!honoured) {
      const assertedRow = group.rows.find((row) => asserted.has(key(row.previous)));
      if (assertedRow !== undefined) {
        throw new TypeError(
          `asserted declaration pair ${assertedRow.previous.modulePath}#${assertedRow.previous.localName}` +
            " does not bind the successor statement's exact names",
        );
      }
      continue;
    }
    kept.push(...group.rows);
    const owner = group.rows[0]!;
    for (const name of previousBindings) {
      if (paired.has(name)) continue;
      kept.push(
        Object.freeze({
          previous: Object.freeze({
            scope: "module" as const,
            modulePath: group.previousRow.ref.modulePath,
            localName: name,
          }),
          next: Object.freeze({
            scope: "module" as const,
            modulePath: group.nextRow.ref.modulePath,
            localName: name,
          }),
          identity: owner.identity,
          evidence: owner.evidence,
        }),
      );
    }
  }
  return kept;
}

/**
 * Preserve the existing declaration rules while making unresolved exact-content
 * competition explicit and non-blocking. Site matching is deliberately absent.
 */
function declarationTransitionV2(
  before: ColdAcceptedFactSnapshot,
  after: ColdFactSnapshot,
  changedPaths: readonly string[],
  rosters: DeclarationTransitionRostersV1,
  hints: readonly CorrespondenceHintV1[] = [],
): PreparedDeclarationTransitionV2 {
  const retained = retainedCorrespondence(before.facts);
  if (retained === undefined) {
    throw new TypeError("retained correspondence index is unavailable");
  }
  const whole = (): PreparedDeclarationTransitionV2 => {
    // The retained index is a persistent overlay; pairing walks it several times, so walk it once.
    const left = new Map(retained.declarationIndex);
    const right = successorDeclarationInventoryV1(after.derived);
    const { rows, candidates } = pairDeclarationInventories(
      left,
      right,
      before.facts.derived,
      after.derived,
      rosters,
      hints,
    );
    return Object.freeze({ rows, candidates, inventoryUnitsScanned: left.size + right.size });
  };
  // A hint pairs across modules before the name pass: the whole pairing takes it.
  let transition =
    hints.length === 0
      ? declarationTransitionByModuleV1(retained, before.facts, after, rosters)
      : undefined;
  if (transition === undefined) {
    workCount("authoring.declaration-transition.by-change.fallbacks", 1);
    transition = whole();
  } else if (reuseAssertEnabled()) {
    const cold = whole();
    if (
      JSON.stringify([cold.rows, cold.candidates]) !==
      JSON.stringify([transition.rows, transition.candidates])
    )
      throw new Error(
        "the declaration transition paired by module differs from the whole pairing (KARST_REUSE_ASSERT)",
      );
  }
  retainSuccessorCorrespondence(
    retained,
    after,
    nfChangedPathsV1(before.facts.derived.files, after.derived.files, changedPaths),
  );
  return transition;
}

/**
 * `changedPaths` and every other path whose file's NF or imports differ between `before` and
 * `after`: a module's NF can change without its source (a classification behind a re-export), and
 * its retained inventory is derived from its NF. Both arrays are in canonical path order.
 */
function nfChangedPathsV1(
  before: DerivedProject["files"],
  after: DerivedProject["files"],
  changedPaths: readonly string[],
): readonly string[] {
  const paths = new Set(changedPaths);
  let at = 0;
  for (const file of after) {
    while (
      at < before.length &&
      before[at]!.path !== file.path &&
      canonicalBytewiseCompare(before[at]!.path, file.path) < 0
    )
      at += 1;
    const prior = before[at];
    if (
      prior !== undefined &&
      prior !== file &&
      prior.path === file.path &&
      (prior.module.nf.id !== file.module.nf.id ||
        (prior.imports !== file.imports &&
          JSON.stringify(prior.imports) !== JSON.stringify(file.imports)))
    )
      paths.add(file.path);
  }
  return paths.size === changedPaths.length ? changedPaths : [...paths];
}

/**
 * Everything one module's pairing alone reads (`pairModuleDeclarationsV1`): its retained and
 * successor inventories, roster parts and files, each an immutable object or absent. Its outcome is
 * memoized on every field by identity (`MODULE_PAIRING_FIELDS`), so a read added to the pairing is
 * a field here and so part of the key.
 */
interface ModulePairingInputsV1 {
  readonly left: PathCorrespondenceInventoryV1 | undefined;
  readonly right: FileDeclarationInventoryV1 | undefined;
  readonly previousRows: readonly AuthoredSiteRosterRow[] | undefined;
  readonly nextRows: readonly AuthoredSiteRosterRow[] | undefined;
  readonly previousFile: DerivedProject["files"][number] | undefined;
  readonly nextFile: DerivedProject["files"][number] | undefined;
}
/** The memo key of a module's pairing: every field of its inputs, in this order. */
const MODULE_PAIRING_FIELDS = [
  "right",
  "nextFile",
  "nextRows",
  "left",
  "previousFile",
  "previousRows",
] as const satisfies readonly (keyof ModulePairingInputsV1)[];
// A field left out of the key does not compile.
const MODULE_PAIRING_KEY_COMPLETE: Exclude<
  keyof ModulePairingInputsV1,
  (typeof MODULE_PAIRING_FIELDS)[number]
> extends never
  ? true
  : never = true;
void MODULE_PAIRING_KEY_COMPLETE;
/** An absent input's key. */
const ABSENT_PAIRING_INPUT = Object.freeze({});
/** A module left with a key for the move and candidate passes. */
const OPEN_PAIRING = Object.freeze({ open: true as const });
type ModulePairingV1 = readonly DeclarationRowRunV1[] | typeof OPEN_PAIRING;
/**
 * One WeakMap per field, each keyed on that input, the last holding the outcome. An entry lives
 * while all its inputs do, and the outcome holds only its rows: no input of one edit keeps the
 * inputs of an earlier one alive.
 */
const MODULE_DECLARATION_PAIRINGS = new WeakMap<object, unknown>();

/** The memoized pairing of `inputs`, derived on a miss; `derived` says which. */
function moduleDeclarationPairingV1(inputs: ModulePairingInputsV1): {
  readonly pairing: ModulePairingV1;
  readonly derived: number;
} {
  let level = MODULE_DECLARATION_PAIRINGS;
  const last = MODULE_PAIRING_FIELDS.length - 1;
  for (let at = 0; at < last; at += 1) {
    const key = inputs[MODULE_PAIRING_FIELDS[at]!] ?? ABSENT_PAIRING_INPUT;
    let next = level.get(key) as WeakMap<object, unknown> | undefined;
    if (next === undefined) {
      next = new WeakMap();
      level.set(key, next);
    }
    level = next;
  }
  const key = inputs[MODULE_PAIRING_FIELDS[last]!] ?? ABSENT_PAIRING_INPUT;
  const known = level.get(key) as ModulePairingV1 | undefined;
  if (known !== undefined) return { pairing: known, derived: 0 };
  const pairing = pairModuleDeclarationsV1(inputs);
  level.set(key, pairing);
  return { pairing, derived: 1 };
}

/** One module paired alone, reading `inputs` only: its rows split into runs, or open. */
function pairModuleDeclarationsV1(inputs: ModulePairingInputsV1): ModulePairingV1 {
  const paired = pairDeclarationInventories(
    inputs.left?.declarationIndex ?? new Map<string, DeclarationIdentityRow>(),
    new Map(inputs.right?.rows ?? []),
    { files: inputs.previousFile === undefined ? [] : [inputs.previousFile] },
    { files: inputs.nextFile === undefined ? [] : [inputs.nextFile] },
    {
      previous: { rows: inputs.previousRows ?? NO_ROSTER_ROWS },
      next: { rows: inputs.nextRows ?? NO_ROSTER_ROWS },
    },
    [],
  );
  return paired.open ? OPEN_PAIRING : declarationRowRunsV1(paired.rows);
}

/**
 * Rows of one scope and one module, in order, under a key that orders runs as their refs do: the
 * bytes of the first row's previous ref as a string of byte-valued code units. No two runs of one
 * pairing share a scope and module, and a ref's encoding starts with its scope and
 * length-prefixed module path, so comparing first refs orders whole runs.
 */
interface DeclarationRowRunV1 {
  readonly key: string;
  readonly rows: readonly DeclarationCorrespondence[];
}

function declarationRowRunsV1(
  rows: readonly DeclarationCorrespondence[],
): readonly DeclarationRowRunV1[] {
  const runs: DeclarationRowRunV1[] = [];
  let start = 0;
  for (let index = 1; index <= rows.length; index += 1) {
    const row = rows[index];
    const first = rows[start]!.previous;
    if (
      row === undefined ||
      row.previous.scope !== first.scope ||
      row.previous.modulePath !== first.modulePath
    ) {
      runs.push(
        Object.freeze({
          key: String.fromCharCode(...encodeAuthoredDeclarationRef(first)),
          rows: start === 0 && index === rows.length ? rows : rows.slice(start, index),
        }),
      );
      start = index;
    }
  }
  return Object.freeze(runs);
}

/** Each files array's module NF by path, for the inventory validity checks of one walk. */
const MODULES_BY_PATH = new WeakMap<object, ReadonlyMap<string, NormNode>>();
const NO_ROSTER_ROWS: readonly AuthoredSiteRosterRow[] = Object.freeze([]);

/**
 * `pairDeclarationInventories` of the whole retained and successor inventories without hints,
 * built by module. A declaration key names its module, and a module's import and statement rows
 * are held only by its own roster rows, so the name pass pairs each module alone, as does the
 * component-scope pass. A closed module leaves no key to the move and candidate passes, which read
 * only unpaired keys: its rows are its pairing alone (`pairModuleDeclarationsV1`), memoized on its
 * inputs (`ModulePairingInputsV1`), and the open modules pair together. `undefined` when a roster
 * has no module parts.
 */
function declarationTransitionByModuleV1(
  retained: RetainedSelfCorrespondenceV1,
  before: ColdFactSnapshot,
  after: ColdFactSnapshot,
  rosters: DeclarationTransitionRostersV1,
): PreparedDeclarationTransitionV2 | undefined {
  const previousParts = authoredSiteRosterModuleRowsV1(rosters.previous);
  const nextParts = authoredSiteRosterModuleRowsV1(rosters.next);
  if (previousParts === undefined || nextParts === undefined) return undefined;
  const previousFiles = before.derived.files;
  const nextFiles = after.derived.files;
  let modules = MODULES_BY_PATH.get(nextFiles);
  if (modules === undefined) {
    modules = new Map(nextFiles.map((file) => [file.path, file.module.nf]));
    MODULES_BY_PATH.set(nextFiles, modules);
  }
  const moduleAt = (path: string): NormNode | undefined => modules.get(path);
  const runs: DeclarationRowRunV1[] = [];
  const open: ModulePairingInputsV1[] = [];
  let scanned = 0;
  let derived = 0;
  const visit = (
    previousFile: DerivedProject["files"][number] | undefined,
    nextFile: DerivedProject["files"][number] | undefined,
  ): void => {
    const path = (nextFile ?? previousFile)!.path;
    // The file's own inventory when kept (the one `byPath` holds for it), else the stacked view.
    const left =
      previousFile === undefined
        ? undefined
        : (FILE_CORRESPONDENCE_INVENTORIES.get(previousFile) ?? retained.byPath.get(path));
    if (previousFile !== undefined && left === undefined)
      throw new TypeError("retained correspondence index lacks a module");
    const right =
      nextFile === undefined
        ? undefined
        : successorFileDeclarationInventoryV1(nextFile, moduleAt).value;
    const inputs: ModulePairingInputsV1 = {
      left,
      right,
      previousRows: previousParts.get(path),
      nextRows: nextParts.get(path),
      previousFile,
      nextFile,
    };
    const { pairing, derived: miss } = moduleDeclarationPairingV1(inputs);
    if (miss !== 0) {
      derived += 1;
      scanned += (left?.declarationIndex.size ?? 0) + (right?.rows.length ?? 0);
    }
    if (pairing === OPEN_PAIRING) open.push(inputs);
    else for (const run of pairing as readonly DeclarationRowRunV1[]) runs.push(run);
  };
  // Both file arrays are in canonical path order: walk them together.
  let at = 0;
  for (const nextFile of nextFiles) {
    while (
      at < previousFiles.length &&
      previousFiles[at]!.path !== nextFile.path &&
      canonicalBytewiseCompare(previousFiles[at]!.path, nextFile.path) < 0
    )
      visit(previousFiles[at++], undefined);
    if (at < previousFiles.length && previousFiles[at]!.path === nextFile.path)
      visit(previousFiles[at++], nextFile);
    else visit(undefined, nextFile);
  }
  while (at < previousFiles.length) visit(previousFiles[at++], undefined);
  let candidates: readonly AuthoredDeclarationCandidateEdge[] = Object.freeze([]);
  if (open.length > 0) {
    const leftRows = new Map<string, DeclarationIdentityRow>();
    const rightRows = new Map<string, DeclarationIdentityRow>();
    for (const inputs of open) {
      inputs.left?.declarationIndex.forEach((row, rowKey) => leftRows.set(rowKey, row));
      for (const [rowKey, row] of inputs.right?.rows ?? []) rightRows.set(rowKey, row);
    }
    scanned += leftRows.size + rightRows.size;
    const paired = pairDeclarationInventories(
      leftRows,
      rightRows,
      { files: open.flatMap((inputs) => inputs.previousFile ?? []) },
      { files: open.flatMap((inputs) => inputs.nextFile ?? []) },
      {
        previous: { rows: open.flatMap((inputs) => inputs.previousRows ?? []) },
        next: { rows: open.flatMap((inputs) => inputs.nextRows ?? []) },
      },
      [],
    );
    for (const run of declarationRowRunsV1(paired.rows)) runs.push(run);
    candidates = paired.candidates;
  }
  workCount("authoring.declaration-transition.by-change.modules", derived);
  workCount("authoring.declaration-transition.by-change.open", open.length);
  runs.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
  const rows: DeclarationCorrespondence[] = [];
  for (const run of runs) for (const row of run.rows) rows.push(row);
  return Object.freeze({
    rows: Object.freeze(rows),
    candidates,
    inventoryUnitsScanned: scanned,
  });
}

/** The two rosters a declaration transition pairs for; only their module declaration rows are read. */
interface DeclarationTransitionRostersV1 {
  readonly previous: AuthoredSiteRoster;
  readonly next: AuthoredSiteRoster;
}

/** What `pairDeclarationInventories` reads of the two rosters: their rows. */
interface DeclarationPairingRostersV1 {
  readonly previous: Pick<AuthoredSiteRoster, "rows">;
  readonly next: Pick<AuthoredSiteRoster, "rows">;
}

/**
 * The declaration rows and candidates an accepted edit derives from two complete projects at two
 * heads, without hints unless a test passes `hints`. Release upgrade and
 * restore pair with it; tests read it as conformance evidence.
 */
export function declarationCorrespondenceEvidenceV1(
  input: Pick<
    DirectAuthoredSitePreparationInputV2,
    "previous" | "next" | "previousHead" | "nextHead"
  > & { readonly hints?: readonly CorrespondenceHintV1[] },
): Pick<PreparedDeclarationTransitionV2, "rows" | "candidates"> {
  const { previousRoster, nextRoster } = directAuthoredSiteRostersV2(input);
  const { rows, candidates } = pairDeclarationInventories(
    declarationInventory(input.previous),
    declarationInventory(input.next),
    input.previous,
    input.next,
    { previous: previousRoster, next: nextRoster },
    input.hints ?? [],
  );
  return Object.freeze({ rows, candidates });
}

function pairDeclarationInventories(
  left: ReadonlyMap<string, DeclarationIdentityRow>,
  right: ReadonlyMap<string, DeclarationIdentityRow>,
  previousProject: Pick<DerivedProject, "files">,
  nextProject: Pick<DerivedProject, "files">,
  rosters: DeclarationPairingRostersV1,
  hints: readonly CorrespondenceHintV1[],
): Pick<PreparedDeclarationTransitionV2, "rows" | "candidates"> & {
  /** Whether a key is left after the hints and the name pass, for the move and candidate passes. */
  readonly open: boolean;
} {
  const usedLeft = new Set<string>();
  const usedRight = new Set<string>();
  // The matcher takes rows only for bindings its rosters hold. An import statement is a roster row
  // only while a component head binds one of its bindings, and a module statement only when it
  // has a source occurrence. The other internal rows take part in no pairing.
  const unheld = (
    inventory: ReadonlyMap<string, DeclarationIdentityRow>,
    roster: Pick<AuthoredSiteRoster, "rows">,
    used: Set<string>,
  ): void => {
    const imports = rosterImportBindingKeysV1(roster);
    const statements = rosterModuleDeclarationKeysV1(roster);
    for (const [key, row] of inventory) {
      if (
        (row.declarationKind === IMPORT_BINDING_KIND && !imports.has(key)) ||
        (row.declarationKind === OTHER_DECLARATION_KIND && !statements.has(key))
      )
        used.add(key);
    }
  };
  unheld(left, rosters.previous, usedLeft);
  unheld(right, rosters.next, usedRight);
  const assertedLeft = new Set<string>();
  const rows: DeclarationCorrespondence[] = [];
  const moduleHint = (
    ref: CorrespondenceHintV1["previous"],
    inventory: ReadonlyMap<string, DeclarationIdentityRow>,
  ): [string, DeclarationIdentityRow] => {
    if (ref.kind !== "module-declaration") {
      throw new TypeError("cold correspondence hints must name module declarations");
    }
    const key = `${ref.path}\0${ref.name}`;
    const found = inventory.get(key);
    if (found === undefined || found.declarationKind !== ref.declarationKind) {
      throw new TypeError("correspondence hint does not name a derived declaration");
    }
    return [key, found];
  };
  const add = (
    leftKey: string,
    previous: DeclarationIdentityRow,
    rightKey: string,
    next: DeclarationIdentityRow,
    identity: "equal" | "break",
    evidence: DeclarationCorrespondence["evidence"],
  ): void => {
    if (usedLeft.has(leftKey) || usedRight.has(rightKey)) {
      throw new TypeError("correspondence is not bijective");
    }
    usedLeft.add(leftKey);
    usedRight.add(rightKey);
    rows.push(
      Object.freeze({
        previous: previous.ref,
        next: next.ref,
        identity,
        evidence,
      }),
    );
  };

  for (const hint of hints) {
    if (hint.previous.kind === "project" || hint.next.kind === "project") {
      if (hint.previous.kind !== "project" || hint.next.kind !== "project") {
        throw new TypeError("project correspondence hint endpoints disagree");
      }
      continue;
    }
    if (hint.previous.kind === "file" || hint.next.kind === "file") {
      if (hint.previous.kind !== "file" || hint.next.kind !== "file") {
        throw new TypeError("file correspondence hint endpoints disagree");
      }
      const previousPath = hint.previous.path;
      const nextPath = hint.next.path;
      // Authored rows and held statement rows pair by name; import rows stay within a module.
      const hinted = (key: string, row: DeclarationIdentityRow, path: string, used: Set<string>) =>
        row.ref.modulePath === path &&
        (isAuthoredDeclarationRow(row) ||
          (row.declarationKind === OTHER_DECLARATION_KIND && !used.has(key)));
      const previousRows = [...left].filter(([key, row]) =>
        hinted(key, row, previousPath, usedLeft),
      );
      const nextRows = [...right].filter(([key, row]) => hinted(key, row, nextPath, usedRight));
      if (
        !previousRows.some(([, row]) => isAuthoredDeclarationRow(row)) ||
        !nextRows.some(([, row]) => isAuthoredDeclarationRow(row))
      ) {
        throw new TypeError("file correspondence hint does not name derived source units");
      }
      for (const [leftKey, previous] of previousRows) {
        const candidate = nextRows.find(
          ([, next]) =>
            next.ref.localName === previous.ref.localName &&
            next.declarationKind === previous.declarationKind,
        );
        if (candidate === undefined) continue;
        const [rightKey, next] = candidate;
        if (hint.intent === "preserve" && previous.id !== next.id) {
          // An edited statement row is left to the rules below.
          if (previous.declarationKind === OTHER_DECLARATION_KIND) continue;
          throw new TypeError("preserve file hint changes declaration identity");
        }
        add(
          leftKey,
          previous,
          rightKey,
          next,
          hint.intent === "preserve" ? "equal" : "break",
          hint.intent === "preserve" ? "structural" : "explicit-break",
        );
      }
      continue;
    }
    const [leftKey, previous] = moduleHint(hint.previous, left);
    const [rightKey, next] = moduleHint(hint.next, right);
    if (hint.intent === "preserve" && previous.id !== next.id) {
      throw new TypeError("preserve correspondence hint changes declaration identity");
    }
    assertedLeft.add(leftKey);
    add(
      leftKey,
      previous,
      rightKey,
      next,
      hint.intent === "preserve" ? "equal" : "break",
      // An explicit break hint is its own evidence: never continuous, even by name.
      hint.intent === "break"
        ? "explicit-break"
        : leftKey === rightKey
          ? "name-contract"
          : "structural",
    );
  }

  for (const [key, previous] of left) {
    const next = right.get(key);
    if (next !== undefined && !usedLeft.has(key) && !usedRight.has(key)) {
      // An import binding pairs only with the same import: a re-pointed binding, or one replaced
      // by a local declaration, is a different head.
      if (
        (previous.declarationKind === IMPORT_BINDING_KIND ||
          next.declarationKind === IMPORT_BINDING_KIND) &&
        (previous.declarationKind !== next.declarationKind || previous.id !== next.id)
      )
        continue;
      add(
        key,
        previous,
        key,
        next,
        previous.id === next.id ? "equal" : "break",
        previous.id === next.id ? "exact-content" : "name-contract",
      );
    }
  }

  let open = false;
  for (const key of left.keys()) if (!usedLeft.has(key)) open = true;
  for (const key of right.keys()) if (!usedRight.has(key)) open = true;

  rows.push(
    ...componentDeclarationCorrespondence(
      retainedComponentDeclarationInventoryV1(previousProject),
      retainedComponentDeclarationInventoryV1(nextProject),
    ),
  );

  // An import binding's id names only the package and the imported name, which many modules
  // share, so it moves (a renamed alias) and competes only within its own module. A statement
  // row's content (`type Props = { label: string }`) can recur across modules too: it moves to
  // another module only while its content is in at most one module on each side, so a many-module
  // move offers no square of candidates.
  const spread = (
    inventory: ReadonlyMap<string, DeclarationIdentityRow>,
    used: ReadonlySet<string>,
  ): ReadonlyMap<string, ReadonlySet<string>> => {
    const modules = new Map<string, Set<string>>();
    for (const [key, row] of inventory) {
      if (row.declarationKind !== OTHER_DECLARATION_KIND || used.has(key)) continue;
      let paths = modules.get(row.id);
      if (paths === undefined) modules.set(row.id, (paths = new Set()));
      paths.add(row.ref.modulePath);
    }
    return modules;
  };
  const leftSpread = spread(left, usedLeft);
  const rightSpread = spread(right, usedRight);
  const sameContent = (previous: DeclarationIdentityRow, next: DeclarationIdentityRow): boolean =>
    next.declarationKind === previous.declarationKind &&
    next.id === previous.id &&
    (next.ref.modulePath === previous.ref.modulePath ||
      (previous.declarationKind !== IMPORT_BINDING_KIND &&
        (previous.declarationKind !== OTHER_DECLARATION_KIND ||
          (leftSpread.get(previous.id)!.size === 1 && rightSpread.get(next.id)!.size === 1))));
  // Structural declaration moves lock only mutually unique exact-content edges.
  for (;;) {
    const leftCandidates = new Map<string, readonly [string, DeclarationIdentityRow][]>();
    const rightDegrees = new Map<string, number>();
    for (const [leftKey, previous] of left) {
      if (usedLeft.has(leftKey)) continue;
      const candidates = [...right].filter(
        ([rightKey, next]) => !usedRight.has(rightKey) && sameContent(previous, next),
      );
      leftCandidates.set(leftKey, candidates);
      for (const [rightKey] of candidates) {
        rightDegrees.set(rightKey, (rightDegrees.get(rightKey) ?? 0) + 1);
      }
    }
    const unique = [...leftCandidates].flatMap(([leftKey, candidates]) =>
      candidates.length === 1 && rightDegrees.get(candidates[0]![0]) === 1
        ? [[leftKey, candidates[0]!] as const]
        : [],
    );
    if (unique.length === 0) break;
    for (const [leftKey, [rightKey, next]] of unique) {
      const previous = left.get(leftKey)!;
      if (!usedLeft.has(leftKey) && !usedRight.has(rightKey)) {
        add(leftKey, previous, rightKey, next, "equal", "structural");
      }
    }
  }

  const completed = [...completeModuleStatementPairsV1(rows, left, right, assertedLeft)];

  const candidates: AuthoredDeclarationCandidateEdge[] = [];
  for (const [leftKey, previous] of left) {
    if (usedLeft.has(leftKey)) continue;
    for (const [rightKey, next] of right) {
      if (!usedRight.has(rightKey) && sameContent(previous, next)) {
        candidates.push(Object.freeze({ previous: previous.ref, next: next.ref }));
      }
    }
  }
  completed.sort((a, b) => {
    const previous = compareAuthoredDeclarationRefs(a.previous, b.previous);
    return previous === 0 ? compareAuthoredDeclarationRefs(a.next, b.next) : previous;
  });
  candidates.sort(compareDeclarationCandidateEdges);
  return Object.freeze({
    rows: Object.freeze(completed),
    candidates: Object.freeze(candidates),
    open,
  });
}

type AuthenticatedAuthoredSiteOriginMapV1 = readonly [
  AuthoredSourceOriginSegmentV1,
  ...AuthoredSourceOriginSegmentV1[],
];

function authoredSiteRowModulePath(row: AuthoredSiteRosterRow): string {
  return row.ref.container.kind === "module"
    ? row.ref.container.modulePath
    : row.ref.container.declaration.modulePath;
}

function sameLineageRowKind(previous: AuthoredSiteRosterRow, next: AuthoredSiteRosterRow): boolean {
  if (previous.kind !== next.kind || previous.kind === "declaration") return false;
  if (previous.kind === "statement" && next.kind === "statement") {
    return previous.nfKind === next.nfKind;
  }
  if (previous.kind === "element" && next.kind === "element") {
    return previous.head.kind === next.head.kind;
  }
  return previous.kind === "block" && next.kind === "block";
}

function lineageRowRangeKey(row: AuthoredSiteRosterRow): string {
  const shape =
    row.kind === "statement"
      ? `statement:${row.nfKind}`
      : row.kind === "element"
        ? `element:${row.head.kind}`
        : row.kind;
  return JSON.stringify([authoredSiteRowModulePath(row), row.span.start, row.span.end, shape]);
}

function lineageDeclarationPairs(
  previous: AuthoredSiteRosterRow,
  next: AuthoredSiteRosterRow,
  declarations: readonly DeclarationCorrespondence[],
) {
  const left = previous.ref.container;
  const right = next.ref.container;
  if (left.kind === "module" || right.kind === "module") {
    return left.kind === "module" && right.kind === "module" && left.modulePath === right.modulePath
      ? Object.freeze([])
      : undefined;
  }
  const pair = declarations.find(
    (row) =>
      siteContinuousDeclarationCorrespondence(row) &&
      compareAuthoredDeclarationRefs(row.previous, left.declaration) === 0 &&
      compareAuthoredDeclarationRefs(row.next, right.declaration) === 0,
  );
  return pair === undefined
    ? undefined
    : Object.freeze([Object.freeze({ previous: pair.previous, next: pair.next })]);
}

function lineageSourceChainAgrees(
  previous: AuthoredSiteRosterRow,
  next: AuthoredSiteRosterRow,
  previousRows: ReadonlyMap<string, AuthoredSiteRosterRow>,
  nextRows: ReadonlyMap<string, AuthoredSiteRosterRow>,
  declarations: readonly DeclarationCorrespondence[],
): boolean {
  const chain = (row: AuthoredSiteRosterRow, rows: ReadonlyMap<string, AuthoredSiteRosterRow>) => {
    const parents: Extract<AuthoredSiteRosterRow, { kind: "declaration" }>[] = [];
    let ref = row.sourceParent;
    while (ref !== null) {
      const parent = rows.get(JSON.stringify(ref));
      if (parent === undefined) return undefined;
      if (parent.kind === "declaration") parents.unshift(parent);
      ref = parent.sourceParent;
    }
    return parents;
  };
  const left = chain(previous, previousRows);
  const right = chain(next, nextRows);
  if (left === undefined || right === undefined || left.length !== right.length) return false;
  return left.every((prior, index) => {
    const following = right[index]!;
    return (
      prior.declarations.length > 0 &&
      prior.declarations.length === following.declarations.length &&
      prior.declarations.every((binding) =>
        declarations.some(
          (pair) =>
            siteContinuousDeclarationCorrespondence(pair) &&
            compareAuthoredDeclarationRefs(pair.previous, binding) === 0 &&
            following.declarations.some(
              (candidate) => compareAuthoredDeclarationRefs(pair.next, candidate) === 0,
            ),
        ),
      )
    );
  });
}

function mappedLineageRange(
  row: AuthoredSiteRosterRow,
  originMap: AuthenticatedAuthoredSiteOriginMapV1,
) {
  const path = authoredSiteRowModulePath(row);
  const containing = originMap.filter(
    (segment) =>
      segment.previous.modulePath === path &&
      segment.previous.start <= row.span.start &&
      row.span.end <= segment.previous.end,
  );
  if (containing.length !== 1 || row.span.start === row.span.end) return undefined;
  const segment = containing[0]!;
  const start = segment.next.start + row.span.start - segment.previous.start;
  return Object.freeze({
    modulePath: segment.next.modulePath,
    start,
    end: start + row.span.end - row.span.start,
  });
}

/**
 * Rows of `paths` in roster order: each module's rows are its part's, already in ref order.
 */
function lineageModuleRows(
  roster: AuthoredSiteRoster,
  paths: ReadonlySet<string>,
): readonly AuthoredSiteRosterRow[] {
  const modules = authoredSiteRosterModuleRowsV1(roster);
  if (modules === undefined) {
    return roster.rows.filter((row) => paths.has(authoredSiteRowModulePath(row)));
  }
  const parts = [...paths].flatMap((path) => modules.get(path) ?? []);
  return paths.size === 1
    ? parts
    : parts.sort((left, right) => compareAuthoredSiteRefs(left.ref, right.ref));
}

/**
 * Shared structured/semantic proof seam. The caller authenticates each origin
 * map from its exact change before entry; this function derives only witnesses
 * whose complete endpoint spans are carried by one unambiguous mapped range.
 * `derived` is the matcher's result over the witnesses' pairs; it differs from the result over the
 * witnesses only in their ids (`rebindAuthoredSiteCorrespondenceEvidence`).
 */
export async function deriveStructuredAuthoredSiteLineageEvidenceV1(input: {
  readonly previousRoster: AuthoredSiteRoster;
  readonly nextRoster: AuthoredSiteRoster;
  readonly previousSource: ProjectSourceTreeV1;
  readonly nextSource: ProjectSourceTreeV1;
  readonly declarations: readonly DeclarationCorrespondence[];
  readonly declarationCandidates: readonly AuthoredDeclarationCandidateEdge[];
  readonly authenticatedOriginMaps: readonly AuthenticatedAuthoredSiteOriginMapV1[];
  readonly carriedModulePaths: readonly string[];
  readonly keptNodes?: readonly ProjectKeptNodesV1[];
}): Promise<{
  readonly retainedEvidence: readonly RetainedAuthoredSiteEvidenceVerification[];
  readonly derived: AuthoredSiteCorrespondenceResult;
}> {
  // 1. Every carried pair: a row whose whole span one mapped range carries onto a unique row of the
  // same shape, under continuous declarations. Only rows of the modules a segment maps from, and
  // rows of the modules it maps onto, can take part.
  const carried: {
    readonly previous: AuthoredSiteRosterRow;
    readonly next: AuthoredSiteRosterRow;
    readonly originMap: AuthenticatedAuthoredSiteOriginMapV1;
  }[] = [];
  if (input.authenticatedOriginMaps.length > 0) {
    const previousRows = new Map(
      input.previousRoster.rows.map((row) => [JSON.stringify(row.ref), row]),
    );
    const nextRows = new Map(input.nextRoster.rows.map((row) => [JSON.stringify(row.ref), row]));
    const nextByRange = new Map<string, AuthoredSiteRosterRow[]>();
    const mappedOnto = new Set(
      input.authenticatedOriginMaps.flatMap((map) => map.map((segment) => segment.next.modulePath)),
    );
    for (const next of lineageModuleRows(input.nextRoster, mappedOnto)) {
      if (next.kind === "declaration") continue;
      const range = lineageRowRangeKey(next);
      const rows = nextByRange.get(range) ?? [];
      rows.push(next);
      nextByRange.set(range, rows);
    }
    const claimedPrevious = new Set<string>();
    const claimedNext = new Set<string>();
    for (const originMap of input.authenticatedOriginMaps) {
      const mappedFrom = new Set(originMap.map((segment) => segment.previous.modulePath));
      for (const previous of lineageModuleRows(input.previousRoster, mappedFrom)) {
        const previousKey = JSON.stringify(previous.ref);
        if (previous.kind === "declaration") continue;
        const mapped = mappedLineageRange(previous, originMap);
        if (mapped === undefined) continue;
        const shape =
          previous.kind === "statement"
            ? `statement:${previous.nfKind}`
            : previous.kind === "element"
              ? `element:${previous.head.kind}`
              : previous.kind;
        const candidates = (
          nextByRange.get(JSON.stringify([mapped.modulePath, mapped.start, mapped.end, shape])) ??
          []
        ).filter(
          (next) =>
            sameLineageRowKind(previous, next) &&
            lineageDeclarationPairs(previous, next, input.declarations) !== undefined &&
            lineageSourceChainAgrees(previous, next, previousRows, nextRows, input.declarations),
        );
        if (candidates.length !== 1) continue;
        const next = candidates[0]!;
        const nextKey = JSON.stringify(next.ref);
        if (claimedPrevious.has(previousKey) || claimedNext.has(nextKey)) continue;
        carried.push({ previous, next, originMap });
        claimedPrevious.add(previousKey);
        claimedNext.add(nextKey);
      }
    }
  }

  // 2. Lineage locks before structural pairing, so the matcher must pair
  // every carried pair. Inside an edited declaration the structural pools pair by role and
  // head only: they would pair a moved `<p>` with its swapped sibling, or an unwrapped wrapper with
  // its same-tag child. Most carried pairs are what the pools pair anyway, and a witness is costly
  // to derive, retain and verify (each verification rehashes both source trees). So witness only
  // carried pairs the certifier would not otherwise produce: derive with the witnesses chosen so
  // far, add the outermost carried pairs the result misses, and repeat. The set only grows, so this
  // ends, and at the end every carried pair holds in the matcher output the witnesses shape.
  const edge = (row: (typeof carried)[number], index: number): VerifiedAuthoredSiteEvidenceEdge =>
    Object.freeze({
      kind: "lineage" as const,
      previous: Object.freeze({ rosterId: input.previousRoster.rosterId, ref: row.previous.ref }),
      next: Object.freeze({ rosterId: input.nextRoster.rosterId, ref: row.next.ref }),
      // A placeholder of the canonical shape; only the pairs matter for this selection.
      witnessId: `aslw1_b3:${index.toString(16).padStart(32, "0")}` as AuthoredSiteLineageWitnessId,
    });
  const selected = new Set<number>();
  for (;;) {
    // In index order, as step 3 hands the witnesses on; the matcher orders evidence itself.
    const derived = deriveAuthoredSiteCorrespondence({
      previousRoster: input.previousRoster,
      nextRoster: input.nextRoster,
      declarations: input.declarations,
      declarationCandidates: input.declarationCandidates,
      carriedModulePaths: input.carriedModulePaths,
      ...(input.keptNodes === undefined ? {} : { keptNodes: input.keptNodes }),
      evidence: Object.freeze(
        [...selected]
          .sort((left, right) => left - right)
          .map((index) => edge(carried[index]!, index)),
      ),
    });
    // Pairs by ref, so any roster spelling reads the same: the matcher orders its own copy.
    const paired = new Map<string, string>();
    if (carried.length > selected.size) {
      for (const row of derived.rows) {
        if (row.kind === "preserve" || row.kind === "break") {
          paired.set(authoredSiteRefKey(row.previous), authoredSiteRefKey(row.next));
        }
      }
    }
    const missing = carried.flatMap((row, index) =>
      !selected.has(index) &&
      paired.get(authoredSiteRefKey(row.previous.ref)) !== authoredSiteRefKey(row.next.ref)
        ? [index]
        : [],
    );
    if (missing.length === 0) {
      return Object.freeze({
        retainedEvidence: await lineageWitnessesV1(input, carried, selected),
        derived,
      });
    }
    // Witness the outermost misses first: once a carried element is locked, the pools under it
    // usually pair its carried descendants without witnesses of their own.
    const missingPrevious = new Set(
      missing.map((index) => JSON.stringify(carried[index]!.previous.ref)),
    );
    const outermost = missing.filter((index) => {
      const row = carried[index]!.previous;
      return (
        row.kind !== "element" ||
        row.syntacticParent === null ||
        !missingPrevious.has(JSON.stringify(row.syntacticParent))
      );
    });
    for (const index of outermost.length === 0 ? missing : outermost) selected.add(index);
  }
}

/** 3. The witnesses themselves. */
async function lineageWitnessesV1(
  input: Parameters<typeof deriveStructuredAuthoredSiteLineageEvidenceV1>[0],
  carried: readonly {
    readonly previous: AuthoredSiteRosterRow;
    readonly next: AuthoredSiteRosterRow;
    readonly originMap: AuthenticatedAuthoredSiteOriginMapV1;
  }[],
  selected: ReadonlySet<number>,
): Promise<readonly RetainedAuthoredSiteEvidenceVerification[]> {
  const retained: RetainedAuthoredSiteEvidenceVerification[] = [];
  for (const index of [...selected].sort((left, right) => left - right)) {
    const { previous, next, originMap } = carried[index]!;
    const declarationPairs = lineageDeclarationPairs(previous, next, input.declarations)!;
    const previousAddress = Object.freeze({
      rosterId: input.previousRoster.rosterId,
      ref: previous.ref,
    });
    const nextAddress = Object.freeze({ rosterId: input.nextRoster.rosterId, ref: next.ref });
    const witness = authoredSiteLineageWitness({
      revision: 1,
      fromHead: input.previousRoster.head,
      toHead: input.nextRoster.head,
      previousSourceManifestId: input.previousSource.manifest.manifestId,
      nextSourceManifestId: input.nextSource.manifest.manifestId,
      previous: previousAddress,
      next: nextAddress,
      previousSpanFingerprint: await authoredSiteSpanFingerprint(
        input.previousRoster,
        previousAddress,
        input.previousSource,
      ),
      nextSpanFingerprint: await authoredSiteSpanFingerprint(
        input.nextRoster,
        nextAddress,
        input.nextSource,
      ),
      originMap,
    });
    retained.push(
      Object.freeze({
        kind: "lineage" as const,
        witness,
        basis: Object.freeze({
          previousSource: input.previousSource,
          nextSource: input.nextSource,
          previousRoster: input.previousRoster,
          nextRoster: input.nextRoster,
          authenticatedOriginMap: originMap,
          declarationPairs,
        }),
      }),
    );
  }
  return Object.freeze(retained);
}

/** One matcher path for Objects and source changes; the matcher runs once per edit. */
export async function prepareStructuredAuthoredSiteCorrespondenceV2(
  input: Omit<DirectAuthoredSitePreparationInputV2, "retainedEvidence" | "carriedModulePaths"> & {
    readonly previousSource: ProjectSourceTreeV1;
    readonly nextSource: ProjectSourceTreeV1;
    readonly authenticatedOriginMaps: readonly AuthenticatedAuthoredSiteOriginMapV1[];
  },
): Promise<PreparedAuthoredSiteTransitionV2> {
  const rosters = directAuthoredSiteRostersV2(input);
  const carriedModulePaths = carriedProjectSourcePathsV1(input.previousSource, input.nextSource);
  const declarationCandidates = Object.freeze([...(input.declarationCandidates ?? [])]);
  const { retainedEvidence, derived } = await deriveStructuredAuthoredSiteLineageEvidenceV1({
    ...rosters,
    previousSource: input.previousSource,
    nextSource: input.nextSource,
    declarations: input.declarations,
    declarationCandidates,
    authenticatedOriginMaps: input.authenticatedOriginMaps,
    carriedModulePaths,
    ...(input.keptNodes === undefined ? {} : { keptNodes: input.keptNodes }),
  });
  return directAuthoredSiteTransitionV2(
    {
      declarations: input.declarations,
      carriedModulePaths,
      retainedEvidence,
      ...(input.keptNodes === undefined ? {} : { keptNodes: input.keptNodes }),
    },
    rosters,
    declarationCandidates,
    derived,
  );
}

/**
 * The project service's sole direct V2 producer. Ingress authentication is complete
 * before this seam; its retained inputs are origin-neutral and fully verified.
 */
interface DirectAuthoredSitePreparationInputV2 {
  readonly previous: Pick<DerivedProject, "files">;
  readonly next: Pick<DerivedProject, "files">;
  readonly previousHead: AcceptedProjectRevisionV3["head"];
  readonly nextHead: AcceptedProjectRevisionV3["head"];
  readonly declarations: readonly DeclarationCorrespondence[];
  readonly declarationCandidates?: readonly AuthoredDeclarationCandidateEdge[];
  readonly retainedEvidence?: readonly RetainedAuthoredSiteEvidenceVerification[];
  /**
   * `carriedProjectSourcePathsV1` of the source trees of `previous` and `next`, established by
   * the preparer from the exact admitted source trees.
   */
  readonly carriedModulePaths: readonly string[];
  /** The kept nodes of the NF operation batch that made the change (`savedKeptNodesV1`). */
  readonly keptNodes?: readonly ProjectKeptNodesV1[];
}

/** Rosters come only from the retained per-carrier derivation, so they always match their files. */
function directAuthoredSiteRostersV2(
  input: Pick<
    DirectAuthoredSitePreparationInputV2,
    "previous" | "next" | "previousHead" | "nextHead"
  >,
): Readonly<{ previousRoster: AuthoredSiteRoster; nextRoster: AuthoredSiteRoster }> {
  return Object.freeze({
    previousRoster: factAuthoredSiteRosterV1(input.previous, input.previousHead),
    nextRoster: factAuthoredSiteRosterV1(input.next, input.nextHead),
  });
}

/**
 * Retain the next roster of a successor whose change only edits modules, built from the accepted
 * roster by changed module (`factAuthoredSiteRosterSuccessorV1`): a module whose source, NF or
 * import manifest changed and each module whose routed imports can name one (an incoming edge of
 * either resolution index, followed on through re-exporting modules) derive their rows again. A
 * change that adds or removes a module, edits a stylesheet or an asset, or changes the derivation
 * context leaves the next roster to its whole derivation.
 */
function retainSuccessorRosterV1(
  before: ColdFactSnapshot,
  after: ColdFactSnapshot,
  beforeRoster: () => AuthoredSiteRoster,
  afterHead: AcceptedProjectRevisionV3["head"],
  changed: Readonly<{ sourcePaths: readonly string[]; assetPaths: readonly string[] }>,
): void {
  const dependencies = [RETAINED_DEPENDENCIES.get(before), RETAINED_DEPENDENCIES.get(after)];
  if (
    changed.assetPaths.length > 0 ||
    before.derivationContextId !== after.derivationContextId ||
    dependencies.includes(undefined)
  )
    return;
  const module = (facts: ColdFactSnapshot, path: string): boolean =>
    findSortedPath(facts.semanticUnits, path)?.normalizedLeaf?.kind === "module";
  const files = [before.derived.files, after.derived.files];
  if (files[0]!.length !== files[1]!.length) return;
  // A module's NF can change without its source: a classification behind a re-export.
  const edited = new Set<string>();
  for (const [index, file] of files[1]!.entries()) {
    const prior = files[0]![index]!;
    if (prior.path !== file.path) return;
    if (
      prior.module.nf.id !== file.module.nf.id ||
      (prior.imports !== file.imports &&
        JSON.stringify(prior.imports) !== JSON.stringify(file.imports))
    )
      edited.add(file.path);
  }
  for (const path of changed.sourcePaths) {
    if (!module(before, path) || !module(after, path)) return;
    edited.add(path);
  }
  // A routed import names the module declaring the binding, through re-exports of any depth, so
  // the walk passes on through each importer that re-exports (before or after the change).
  const reExports = (path: string): boolean =>
    files.some((side) => {
      const file = findSortedPath(side, path);
      return (
        file !== undefined &&
        moduleStatements(file.module.nf).some(
          (statement) => ImportDecl.is(statement) && statement.exported === true,
        )
      );
    });
  const rederive = new Set(edited);
  for (const pending = [...edited]; pending.length > 0;) {
    const path = pending.pop()!;
    for (const index of dependencies) {
      for (const { from } of index!.incoming.get(path) ?? []) {
        if (rederive.has(from)) continue;
        rederive.add(from);
        if (reExports(from)) pending.push(from);
      }
    }
  }
  factAuthoredSiteRosterSuccessorV1(after.derived, afterHead, beforeRoster(), rederive);
}

export async function prepareDirectAuthoredSiteCorrespondenceV2(
  input: DirectAuthoredSitePreparationInputV2,
): Promise<PreparedAuthoredSiteTransitionV2> {
  return directAuthoredSiteTransitionV2(
    input,
    directAuthoredSiteRostersV2(input),
    Object.freeze([...(input.declarationCandidates ?? [])]),
  );
}

/**
 * `derived`, when given, is the matcher's result over these rosters, declarations, candidates,
 * carried paths and kept nodes with placeholder ids for the retained witnesses' pairs.
 */
async function directAuthoredSiteTransitionV2(
  input: Pick<
    DirectAuthoredSitePreparationInputV2,
    "declarations" | "retainedEvidence" | "carriedModulePaths" | "keptNodes"
  >,
  { previousRoster, nextRoster }: ReturnType<typeof directAuthoredSiteRostersV2>,
  declarationCandidates: readonly AuthoredDeclarationCandidateEdge[],
  derived?: AuthoredSiteCorrespondenceResult,
): Promise<PreparedAuthoredSiteTransitionV2> {
  const retainedEvidence = Object.freeze([...(input.retainedEvidence ?? [])]);
  const { correspondence, ambiguity } = await deriveDirectProjectCorrespondenceV3({
    previousRoster,
    nextRoster,
    declarations: input.declarations,
    declarationCandidates,
    retainedEvidence,
    carriedModulePaths: input.carriedModulePaths,
    ...(input.keptNodes === undefined ? {} : { keptNodes: input.keptNodes }),
    ...(derived === undefined ? {} : { derived }),
  });
  return Object.freeze({
    previousRoster,
    nextRoster,
    declarations: correspondence.declarations,
    declarationCandidates,
    retainedEvidence,
    ambiguity,
    diagnostics:
      ambiguity.groupCount === 0
        ? Object.freeze([] as const)
        : Object.freeze([
            Object.freeze({
              code: "KST_AUTHORED_SITE_MATCH_AMBIGUOUS" as const,
              fault: "user" as const,
              report: ambiguity,
            }),
          ] as const),
    correspondence,
    ...(input.keptNodes === undefined ? {} : { keptNodes: input.keptNodes }),
  });
}

function sameAccepted(
  left: AcceptedProjectRevisionV3 | null,
  right: AcceptedProjectRevisionV3,
): boolean {
  return (
    left !== null &&
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId &&
    sameHead(left.head, right.head) &&
    left.sourceManifestId === right.sourceManifestId &&
    left.projectAssetManifestId === right.projectAssetManifestId &&
    left.derivedManifestId === right.derivedManifestId &&
    left.normalizedProjectRevisionId === right.normalizedProjectRevisionId &&
    left.derivationAuthority.derivationContextId === right.derivationAuthority.derivationContextId
  );
}

function canonicalCorrespondence(
  value: ProjectCorrespondenceIndexV1,
): ProjectCorrespondenceIndexV1 {
  return validateAcceptedProjectCorrespondence(value);
}

function rootsAgree(snapshot: ColdAcceptedFactSnapshot): boolean {
  const contentAgrees =
    sameAdmissionConfigurationV1(
      snapshot.accepted.admissionConfiguration,
      snapshot.facts.admissionConfiguration,
    ) &&
    snapshot.accepted.sourceManifestId === snapshot.facts.source.manifest.manifestId &&
    snapshot.accepted.projectAssetManifestId === snapshot.facts.assets.manifest.manifestId &&
    snapshot.accepted.derivedManifestId === snapshot.normalized.manifest.manifestId &&
    snapshot.facts.normalized.manifest.manifestId === snapshot.normalized.manifest.manifestId &&
    snapshot.accepted.normalizedProjectRevisionId ===
      snapshot.normalized.revision.normalizedProjectRevisionId &&
    snapshot.facts.normalized.revision.normalizedProjectRevisionId ===
      snapshot.normalized.revision.normalizedProjectRevisionId;
  if (!contentAgrees) return false;
  if (snapshot.accepted.head.seq === 0) {
    return (
      snapshot.accepted.authoredSites.correspondenceId === undefined &&
      snapshot.correspondence === undefined
    );
  }
  return (
    snapshot.correspondence !== undefined &&
    snapshot.accepted.authoredSites.correspondenceId === snapshot.correspondence.correspondenceId &&
    snapshot.correspondence.toHead.sessionId === snapshot.accepted.head.sessionId &&
    snapshot.correspondence.toHead.walEpoch === snapshot.accepted.head.walEpoch &&
    snapshot.correspondence.toHead.seq === snapshot.accepted.head.seq &&
    snapshot.correspondence.toHead.projectId === snapshot.accepted.head.projectId &&
    snapshot.correspondence.fromHead.sessionId === snapshot.accepted.head.sessionId &&
    snapshot.correspondence.fromHead.walEpoch === snapshot.accepted.head.walEpoch &&
    snapshot.correspondence.fromHead.seq + 1 === snapshot.accepted.head.seq
  );
}

/**
 * A native floor's facts hold exactly its accepted source and assets: all the three-way merge
 * reads from it (`nativeCandidate` uses its content index only). Its derived facts may come from
 * another context than its own record names.
 */
function contentAncestorAgrees(snapshot: ColdAcceptedFactSnapshot): boolean {
  return (
    snapshot.accepted.sourceManifestId === snapshot.facts.source.manifest.manifestId &&
    snapshot.accepted.projectAssetManifestId === snapshot.facts.assets.manifest.manifestId
  );
}

function snapshotContextAgrees(
  snapshot: ColdAcceptedFactSnapshot,
  context: ResolvedDerivationContextV1,
): boolean {
  if (
    snapshot.accepted.derivationAuthority.derivationContextId !== snapshot.facts.derivationContextId
  ) {
    return false;
  }
  if (
    !sameAdmissionConfigurationV1(
      snapshot.facts.admissionConfiguration,
      context.admissionConfiguration,
    )
  )
    return false;
  return snapshot.facts.derivationContextId === context.id;
}

function normalizedPayloadAgrees(
  left: NormalizedProjectPublicationV2,
  right: NormalizedProjectPublicationV2,
): boolean {
  if (
    left.revision.normalizedProjectRevisionId !== right.revision.normalizedProjectRevisionId ||
    left.manifest.manifestId !== right.manifest.manifestId
  )
    return false;
  const a = [...left.material].sort((x, y) => canonicalBytewiseCompare(x.id, y.id));
  const b = [...right.material].sort((x, y) => canonicalBytewiseCompare(x.id, y.id));
  if (
    a.length !== b.length ||
    a.some(
      (row, index) =>
        row.kind !== b[index]!.kind ||
        row.id !== b[index]!.id ||
        !sameBytes(row.bytes, b[index]!.bytes),
    )
  )
    return false;
  const leftNodes = [...left.nodes].map((node) => node.id).sort(canonicalBytewiseCompare);
  const rightNodes = [...right.nodes].map((node) => node.id).sort(canonicalBytewiseCompare);
  return (
    leftNodes.length === rightNodes.length &&
    leftNodes.every((id, index) => id === rightNodes[index])
  );
}

function abortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

async function candidateSourceDeltaFromChange(
  projectChange: Extract<ReturnType<typeof canonicalProjectChange>, { kind: "source-change" }>,
  accepted: ColdAcceptedFactSnapshot,
  observe: (kind: "compared" | "hashed") => void,
  observeIndex: ContentIndexObserver,
  observeView: (operation: ProjectSourceViewOperationV1) => void,
): Promise<
  Readonly<{
    delta: CanonicalProjectSourceDeltaV1;
    authenticatedOriginMaps: readonly AuthenticatedAuthoredSiteOriginMapV1[];
  }>
> {
  const indexes = RETAINED_CONTENT_INDEXES.get(accepted.facts.semanticUnits);
  if (indexes === undefined) throw new TypeError("retained source content index missing");
  const priorAt = (path: string) => {
    const entry = lookupContentIndex(indexes.source, path, observeIndex);
    if (entry === undefined) return undefined;
    if (entry.kind === "asset") throw new TypeError("asset in retained source content index");
    return {
      path: entry.path,
      kind: entry.kind,
      contentId: entry.contentId as `src1_b3:${string}`,
      byteLength: entry.byteLength,
      bytes: entry.readBytes(),
    };
  };
  const mutations: CanonicalProjectSourceDeltaV1["mutations"][number][] = [];
  const replace = (
    path: string,
    after: CompleteCanonicalProjectSourceV1["files"][number] | undefined,
    prior: ReturnType<typeof priorAt>,
  ): void => {
    observe("compared");
    if (prior === undefined && after === undefined) return;
    if (
      prior !== undefined &&
      after !== undefined &&
      prior.kind === after.kind &&
      sameBytes(prior.bytes, after.bytes)
    )
      return;
    mutations.push({
      path,
      before:
        prior === undefined
          ? null
          : {
              kind: prior.kind,
              contentId: prior.contentId,
              byteLength: prior.byteLength,
            },
      after: after === undefined ? null : { kind: after.kind, bytes: after.bytes },
    });
  };
  for (const operation of projectChange.changes) {
    const prior = priorAt(operation.path);
    if (operation.operation === "create-source-unit") {
      if (prior !== undefined)
        throw new ColdInputFailure(
          new TypeError(
            `create-source-unit path ${JSON.stringify(operation.path)} is already present on the bound basis`,
          ),
        );
    } else {
      if (prior === undefined)
        throw new ColdInputFailure(
          new TypeError(
            `${operation.operation} path ${JSON.stringify(operation.path)} is absent from the bound basis`,
          ),
        );
      observe("hashed");
      if ((await sourceContentHash(prior.bytes)) !== operation.expectedContentHash) {
        throw new ColdInputFailure(
          new TypeError(
            `${operation.operation} path ${JSON.stringify(operation.path)} expected content hash does not match the bound basis`,
          ),
        );
      }
    }
    replace(
      operation.path,
      operation.operation === "remove-source-unit"
        ? undefined
        : {
            path: operation.path,
            kind: operation.path.endsWith(".css") ? "stylesheet" : "module",
            bytes: operation.source,
          },
      prior,
    );
  }
  return Object.freeze({
    delta: observeProjectSourceViewV1(observeView, () =>
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: accepted.facts.source.manifest.manifestId,
        mutations,
      }),
    ),
    authenticatedOriginMaps: projectChange.originMaps ?? Object.freeze([]),
  });
}

function mergeSourceBytes(
  ancestor: Uint8Array,
  accepted: Uint8Array,
  workspace: Uint8Array,
  observe: (operation: keyof NativeReconciliationWork) => void,
): Uint8Array | null {
  const base = UTF8_FATAL.decode(ancestor).split("\n");
  const left = UTF8_FATAL.decode(accepted).split("\n");
  const right = UTF8_FATAL.decode(workspace).split("\n");
  for (let index = 0; index < base.length + left.length + right.length; index += 1)
    observe("mergeInputLines");
  interface Hunk {
    readonly start: number;
    readonly end: number;
    readonly replacement: readonly string[];
  }
  const hunks = (target: readonly string[]): readonly Hunk[] => {
    const width = target.length + 1;
    const table = new Uint32Array((base.length + 1) * width);
    for (let i = base.length - 1; i >= 0; i -= 1) {
      for (let j = target.length - 1; j >= 0; j -= 1) {
        observe("mergeLineComparisons");
        table[i * width + j] =
          base[i] === target[j]
            ? table[(i + 1) * width + j + 1]! + 1
            : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
      }
    }
    const matches: [number, number][] = [];
    let i = 0;
    let j = 0;
    while (i < base.length && j < target.length) {
      observe("mergeLineComparisons");
      if (base[i] === target[j]) {
        matches.push([i, j]);
        i += 1;
        j += 1;
      } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i += 1;
      else j += 1;
    }
    const output: Hunk[] = [];
    let baseCursor = 0;
    let targetCursor = 0;
    for (const [baseIndex, targetIndex] of [
      ...matches,
      [base.length, target.length] as [number, number],
    ]) {
      observe("mergeHunkVisits");
      if (baseCursor !== baseIndex || targetCursor !== targetIndex) {
        output.push(
          Object.freeze({
            start: baseCursor,
            end: baseIndex,
            replacement: Object.freeze(target.slice(targetCursor, targetIndex)),
          }),
        );
      }
      baseCursor = baseIndex + 1;
      targetCursor = targetIndex + 1;
    }
    return output;
  };
  const sameReplacement = (a: Hunk, b: Hunk) =>
    a.start === b.start &&
    a.end === b.end &&
    a.replacement.length === b.replacement.length &&
    a.replacement.every((line, index) => {
      observe("mergeLineComparisons");
      return line === b.replacement[index];
    });
  const overlaps = (a: Hunk, b: Hunk) => {
    observe("mergeHunkComparisons");
    if (a.start === a.end && b.start === b.end) return a.start === b.start;
    if (a.start === a.end) return a.start > b.start && a.start < b.end;
    if (b.start === b.end) return b.start > a.start && b.start < a.end;
    return a.start < b.end && b.start < a.end;
  };
  const merged: Hunk[] = [];
  for (const hunk of [...hunks(left), ...hunks(right)].sort((a, b) => {
    observe("mergeHunkComparisons");
    return a.start - b.start || a.end - b.end;
  })) {
    observe("mergeHunkVisits");
    const conflict = merged.find((prior) => overlaps(prior, hunk));
    if (conflict !== undefined) {
      observe("mergeHunkComparisons");
      if (!sameReplacement(conflict, hunk)) return null;
      continue;
    }
    merged.push(hunk);
  }
  const output: string[] = [];
  let cursor = 0;
  for (const hunk of merged) {
    observe("mergeHunkVisits");
    output.push(...base.slice(cursor, hunk.start), ...hunk.replacement);
    cursor = hunk.end;
  }
  output.push(...base.slice(cursor));
  for (let index = 0; index < output.length; index += 1) observe("mergeOutputLines");
  return UTF8.encode(output.join("\n"));
}

/** Reconcile only observation changes against immutable H1/H2 indexes. */
function nativeCandidate(
  request: Extract<PreparationRequest, { readonly kind: "native-reconciliation" }>,
  h1: ColdAcceptedFactSnapshot,
  h2: ColdAcceptedFactSnapshot,
  workspaceRevision: Awaited<ReturnType<typeof canonicalSavedWorkspaceRevisionV2>>,
  observe: (operation: keyof NativeReconciliationWork) => void,
): {
  sourceDelta: CanonicalProjectSourceDeltaV1;
  assets: CompleteCanonicalProjectAssetsV1;
  changedAssetPaths: readonly string[];
} | null {
  const ancestor = RETAINED_CONTENT_INDEXES.get(h1.facts.semanticUnits);
  const accepted = RETAINED_CONTENT_INDEXES.get(h2.facts.semanticUnits);
  const workspace = retainedSavedWorkspaceContentIndexesV2(workspaceRevision);
  if (ancestor === undefined || accepted === undefined || workspace === undefined) {
    throw new TypeError("authenticated native reconciliation indexes are unavailable");
  }
  const lookup = (index: ContentIndex, path: string, asset = false) => {
    observe(asset ? "assetLookups" : "sourceLookups");
    return lookupContentIndex(index, path, observe);
  };
  type CandidateEntry = Omit<ContentIndexEntry, "contentId"> & { readonly contentId?: string };
  const equal = (
    left: CandidateEntry | undefined,
    right: CandidateEntry | undefined,
    asset = false,
  ) => {
    observe(asset ? "assetIdentityComparisons" : "sourceIdentityComparisons");
    return left === undefined || right === undefined
      ? left === right
      : left.contentId !== undefined &&
          right.contentId !== undefined &&
          left.kind === right.kind &&
          left.contentId === right.contentId &&
          left.byteLength === right.byteLength;
  };
  const sourceBytes = (entry: CandidateEntry) => {
    observe("sourceBytesRead");
    return entry.readBytes();
  };
  const sortPaths = (paths: Iterable<string>) =>
    [...paths].sort((left, right) => {
      observe("pathSortComparisons");
      return canonicalBytewiseCompare(left, right);
    });
  const sourcePaths = new Set<string>();
  visitContentIndexChanges(
    ancestor.source,
    workspace.source,
    (path) => sourcePaths.add(path),
    observe,
  );
  const selected = new Map<string, CandidateEntry | undefined>();
  const acceptedAtPath = new Map<string, ContentIndexEntry | undefined>();
  for (const path of sortPaths(sourcePaths)) {
    observe("sourcePathsVisited");
    const a = lookup(ancestor.source, path);
    const b = lookup(accepted.source, path);
    observe("sourceLookups");
    const w = lookupContentIndex(workspace.source, path, observe);
    acceptedAtPath.set(path, b);
    let after: CandidateEntry | undefined;
    if (equal(b, a)) after = w;
    else if (equal(w, a) || equal(b, w)) after = b;
    else {
      if (
        a === undefined ||
        b === undefined ||
        w === undefined ||
        a.kind !== b.kind ||
        a.kind !== w.kind
      )
        return null;
      observe("sourceMerges");
      const ancestorBytes = sourceBytes(a);
      const acceptedBytes = sourceBytes(b);
      const workspaceBytes = sourceBytes(w);
      const bytes = mergeSourceBytes(ancestorBytes, acceptedBytes, workspaceBytes, observe);
      if (bytes === null) return null;
      // Merged bytes are admitted and hashed by the canonical source delta owner below.
      observe("sourceByteLengthComparisons");
      let equalsAccepted = bytes.byteLength === acceptedBytes.byteLength;
      for (let index = 0; equalsAccepted && index < bytes.byteLength; index += 1) {
        observe("sourceByteComparisons");
        equalsAccepted = bytes[index] === acceptedBytes[index];
      }
      after = equalsAccepted
        ? b
        : Object.freeze({
            path,
            kind: a.kind,
            byteLength: bytes.byteLength,
            readBytes: contentBytesReader({ bytes }),
          });
    }
    selected.set(path, after);
  }
  const mutations: CanonicalProjectSourceDeltaV1["mutations"][number][] = [];
  for (const path of sortPaths(selected.keys())) {
    observe("sourceDeltaPathsVisited");
    observe("sourceLookups");
    const before = acceptedAtPath.get(path);
    observe("sourceLookups");
    const after = selected.get(path);
    if (equal(before, after)) continue;
    if (before?.kind === "asset" || after?.kind === "asset")
      throw new TypeError("asset in source content index");
    observe("sourceMutations");
    mutations.push({
      path,
      before:
        before === undefined
          ? null
          : {
              kind: before.kind,
              contentId: before.contentId as `src1_b3:${string}`,
              byteLength: before.byteLength,
            },
      after: after === undefined ? null : { kind: after.kind, bytes: sourceBytes(after) },
    });
  }
  const assetPaths = new Set<string>();
  visitContentIndexChanges(
    ancestor.assets,
    workspace.assets,
    (path) => assetPaths.add(path),
    observe,
  );
  const assetMutations: Array<{
    key: string;
    after: CompleteCanonicalProjectAssetsV1["assets"][number] | null;
  }> = [];
  for (const path of sortPaths(assetPaths)) {
    observe("assetPathsVisited");
    const a = lookup(ancestor.assets, path, true);
    const b = lookup(accepted.assets, path, true);
    const w = lookup(workspace.assets, path, true);
    let after: ContentIndexEntry | undefined;
    if (equal(b, a, true)) after = w;
    else if (equal(w, a, true) || equal(b, w, true)) after = b;
    else return null;
    if (equal(b, after, true)) continue;
    observe("assetMutations");
    if (after !== undefined) observe("assetBytesRead");
    assetMutations.push({
      key: path,
      after: after === undefined ? null : Object.freeze({ path, bytes: after.readBytes() }),
    });
  }
  return {
    sourceDelta: admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: h2.facts.source.manifest.manifestId,
      mutations,
    }),
    assets: Object.freeze({
      revision: 1,
      assets: persistentSortedArray(h2.facts.assets.complete.assets, assetMutations, (asset) => {
        observe("assetViewPathComparisons");
        return asset.path;
      }),
    }),
    changedAssetPaths: Object.freeze(assetMutations.map((row) => row.key)),
  };
}

type FinalNativeRequest = Extract<PreparationRequest, { readonly kind: "native-reconciliation" }>;

const NATIVE_PREPARATION_IDENTITIES = new WeakMap<
  FinalNativeRequest,
  Readonly<{
    candidateKeyId: `b3:${string}`;
    evidenceId: `b3:${string}`;
  }>
>();
const NATIVE_RECOVERY_MARKER_IDS = new WeakMap<FinalNativeRequest, string>();

function retainNativePreparationIdentities(
  request: FinalNativeRequest,
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void,
): void {
  const rows = <T>(
    values: readonly T[],
    kind:
      | "capture-root-source-read"
      | "capture-root-asset-read"
      | "capture-root-authority-transition-read",
  ) =>
    persistentArray(values.length, (index) => {
      observe({ kind });
      return values[index];
    });
  // These measured views have the JSON encoding of the arrays they wrap. The complete proof is
  // authenticated once with canonical input ownership, never rebuilt after reconciliation.
  const evidence = {
    workspace: request.workspaceRevision.ref,
    acknowledgement: {
      ...request.contentAcknowledgement,
      sources: rows(request.contentAcknowledgement.sources, "capture-root-source-read"),
      assets: rows(request.contentAcknowledgement.assets, "capture-root-asset-read"),
    },
    authority: {
      ...request.acceptedAuthority,
      transitions: rows(
        request.acceptedAuthority.transitions,
        "capture-root-authority-transition-read",
      ),
    },
    observation: request.sourceObservation,
  };
  const encodedEvidence = UTF8.encode(`native-evidence\0${JSON.stringify(evidence)}`);
  observe({ kind: "capture-root-hashed" });
  const evidenceId = hashCanonicalId("b3:", encodedEvidence) as `b3:${string}`;
  const encodedCandidate = encodeCandidateKey(request.candidateKey);
  observe({ kind: "capture-root-hashed" });
  const candidateKeyId = hashCanonicalId("b3:", encodedCandidate) as `b3:${string}`;
  NATIVE_PREPARATION_IDENTITIES.set(request, Object.freeze({ candidateKeyId, evidenceId }));
  NATIVE_RECOVERY_MARKER_IDS.set(
    request,
    [
      candidateKeyId,
      evidenceId,
      // Recovery proves the accepted predecessor; the checker selects the successor context separately.
      request.acceptedRevision.derivationAuthority.derivationContextId,
    ].join("\0"),
  );
}

function sameWorkspaceRef(
  left: FinalNativeRequest["candidateKey"]["workspace"],
  right: FinalNativeRequest["candidateKey"]["workspace"],
): boolean {
  return (
    left.attachmentId === right.attachmentId &&
    left.bindingIncarnation === right.bindingIncarnation &&
    left.generation === right.generation &&
    left.contentId === right.contentId
  );
}

function sameEndpoint(
  left: AcceptedProjectTransitionEndpointV2,
  right: AcceptedProjectTransitionEndpointV2,
): boolean {
  return (
    sameHead(left.head, right.head) &&
    left.sourceManifestId === right.sourceManifestId &&
    left.projectAssetManifestId === right.projectAssetManifestId &&
    left.normalizedProjectRevisionId === right.normalizedProjectRevisionId &&
    left.acceptedRevisionId === right.acceptedRevisionId
  );
}

/** Requests this module canonicalized; authoring hands the same frozen value to preparation. */
const OWNED_NATIVE_PREPARATION_REQUESTS = new WeakSet<FinalNativeRequest>();
/**
 * Owned acknowledged sources copied from a verified canonical saved-source record: their bytes hash
 * to their `contentHash`, so the acknowledged-basis audit compares bytes instead of hashing them.
 */
const VERIFIED_ACKNOWLEDGED_SOURCES = new WeakSet<object>();

export async function canonicalNativePreparationRequestV1(
  request: FinalNativeRequest,
  observeCapture: (operation: SavedWorkspaceRevisionOperationV2) => void = () => {},
  observeAcknowledgedInput: (operation: SavedWorkspaceRevisionOperationV2) => void = () => {},
): Promise<FinalNativeRequest> {
  if (OWNED_NATIVE_PREPARATION_REQUESTS.has(request)) return request;
  try {
    const workspaceRevision = await canonicalSavedWorkspaceRevisionV2(
      request.workspaceRevision,
      observeCapture,
    );
    // Accepted history and the context owner supply frozen process-produced values.
    const acceptedRevision = request.acceptedRevision;
    const derivationContext = request.derivationContext;
    const contentAcknowledgement = canonicalProjectContentAcknowledgement(
      request.contentAcknowledgement,
      observeAcknowledgedInput,
    );
    const acceptedAuthority = request.acceptedAuthority;
    const workspace = Object.freeze({ ...workspaceRevision.ref });
    const candidateKey = Object.freeze({
      head: Object.freeze({
        ...acceptedRevision.head,
      }) as FinalNativeRequest["candidateKey"]["head"],
      workspace,
      derivationFingerprint: request.candidateKey.derivationFingerprint,
    });
    if (
      typeof candidateKey.derivationFingerprint !== "string" ||
      candidateKey.derivationFingerprint.length === 0 ||
      !sameHead(request.candidateKey.head, acceptedRevision.head) ||
      !sameWorkspaceRef(request.candidateKey.workspace, workspace) ||
      acceptedAuthority.cursor.attachmentId !== workspace.attachmentId ||
      acceptedAuthority.cursor.generation !== contentAcknowledgement.workspace.generation ||
      !sameHead(contentAcknowledgement.head, acceptedAuthority.cursor.floor.head) ||
      !sameEndpoint(acceptedAuthority.cursor.tail, {
        head: acceptedRevision.head,
        sourceManifestId: acceptedRevision.sourceManifestId,
        projectAssetManifestId: acceptedRevision.projectAssetManifestId,
        normalizedProjectRevisionId: acceptedRevision.normalizedProjectRevisionId,
        acceptedRevisionId: acceptedRevision.acceptedRevisionId,
      }) ||
      request.sourceObservation.workspace.attachmentId !== workspace.attachmentId ||
      !sameWorkspaceRef(request.sourceObservation.workspace, workspace) ||
      !sameWorkspaceRef(
        request.sourceObservation.acknowledgementRevision,
        contentAcknowledgement.workspace,
      )
    )
      throw new TypeError("native reconciliation basis cross-reference mismatch");
    const observationGap = request.sourceObservation.kind === "observation-gap";
    if (
      request.sourceObservation.kind === "unchanged-since-acknowledgement"
        ? !sameWorkspaceRef(workspace, contentAcknowledgement.workspace)
        : request.sourceObservation.kind === "newer-saved-revision"
          ? workspace.attachmentId !== contentAcknowledgement.workspace.attachmentId ||
            workspace.bindingIncarnation !== contentAcknowledgement.workspace.bindingIncarnation ||
            workspace.generation <= contentAcknowledgement.workspace.generation
          : observationGap
            ? workspace.attachmentId !== contentAcknowledgement.workspace.attachmentId ||
              workspace.bindingIncarnation < contentAcknowledgement.workspace.bindingIncarnation ||
              (workspace.bindingIncarnation ===
                contentAcknowledgement.workspace.bindingIncarnation &&
                workspace.generation <= contentAcknowledgement.workspace.generation) ||
              workspaceRevision.watchCursors.length !== 1 ||
              workspaceRevision.watchCursors[0]!.adapter !==
                request.sourceObservation.proof.adapter ||
              workspaceRevision.watchCursors[0]!.cursor !== request.sourceObservation.proof.cursor
            : true
    )
      throw new TypeError("native source observation arm does not match workspace generations");
    const acknowledgedSources = Object.freeze(
      request.acknowledgedSources.map((source) => {
        observeAcknowledgedInput({ kind: "capture-source-enumerated" });
        if (isVerifiedSavedSourceV2(source)) {
          // An immutable record over the verified record's private bytes: no copy, and its bytes
          // cannot change after they were hashed.
          const owned = immutableByteRecordSharing(
            { canonicalPath: source.canonicalPath, contentHash: source.contentHash },
            source,
          );
          VERIFIED_ACKNOWLEDGED_SOURCES.add(owned);
          return owned;
        }
        return observeByteCopies(
          () => observeAcknowledgedInput({ kind: "capture-source-copied" }),
          () =>
            Object.freeze({
              canonicalPath: source.canonicalPath,
              contentHash: source.contentHash,
              bytes: ownedBytes(source.bytes, "acknowledged source bytes"),
            }),
        );
      }),
    );
    const acknowledgedAssets = Object.freeze(
      request.acknowledgedAssets.map((asset) => {
        observeAcknowledgedInput({ kind: "capture-asset-enumerated" });
        const canonical = observeByteCopies(
          () => observeAcknowledgedInput({ kind: "capture-asset-copied" }),
          () =>
            observeProjectAssetHashing(
              () => observeAcknowledgedInput({ kind: "capture-asset-hashed" }),
              () => savedProjectAssetV1(asset.path, asset.bytes),
            ),
        );
        observeAcknowledgedInput({ kind: "capture-asset-canonicalized" });
        return canonical;
      }),
    );
    const sourceObservation = Object.freeze({
      kind: request.sourceObservation.kind,
      workspace,
      acknowledgementRevision: Object.freeze({
        ...contentAcknowledgement.workspace,
      }),
      proof: ownedObservationProof(request.sourceObservation.proof),
    });
    const owned = Object.freeze({
      kind: "native-reconciliation",
      workspaceRevision,
      acceptedRevision,
      candidateKey,
      contentAcknowledgement,
      acknowledgedSources,
      acknowledgedAssets,
      acceptedAuthority,
      sourceObservation,
      derivationContext,
    }) as FinalNativeRequest;
    retainNativePreparationIdentities(owned, observeAcknowledgedInput);
    OWNED_NATIVE_PREPARATION_REQUESTS.add(owned);
    return owned;
  } catch (error) {
    if (error instanceof ColdInputFailure) throw error;
    throw new ColdInputFailure(error);
  }
}

function sameHead(
  left: Readonly<{ sessionId: string; walEpoch: string; seq: number; projectId: string }>,
  right: Readonly<{ sessionId: string; walEpoch: string; seq: number; projectId: string }>,
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

async function acknowledgedFactsAgree(
  request: Extract<PreparationRequest, { readonly kind: "native-reconciliation" }>,
  acknowledged: ColdAcceptedFactSnapshot,
  observe: (
    operation:
      | { readonly kind: "identity-compared" }
      | { readonly kind: "source-enumerated" }
      | { readonly kind: "asset-enumerated" }
      | { readonly kind: "source-compared" }
      | { readonly kind: "asset-compared" }
      | { readonly kind: "source-hashed" }
      | ProjectSourceViewOperationV1,
  ) => void = () => {},
): Promise<boolean> {
  const floor = request.acceptedAuthority.cursor.floor;
  const tail = request.acceptedAuthority.cursor.tail;
  const identityAgrees = (condition: boolean): boolean => {
    observe({ kind: "identity-compared" });
    return condition;
  };
  if (
    !identityAgrees(sameHead(request.contentAcknowledgement.head, floor.head)) ||
    !identityAgrees(floor.sourceManifestId === acknowledged.accepted.sourceManifestId) ||
    !identityAgrees(
      floor.projectAssetManifestId === acknowledged.accepted.projectAssetManifestId,
    ) ||
    !identityAgrees(
      floor.normalizedProjectRevisionId === acknowledged.accepted.normalizedProjectRevisionId,
    ) ||
    !identityAgrees(tail.acceptedRevisionId === request.acceptedRevision.acceptedRevisionId) ||
    !identityAgrees(tail.sourceManifestId === request.acceptedRevision.sourceManifestId) ||
    !identityAgrees(
      tail.projectAssetManifestId === request.acceptedRevision.projectAssetManifestId,
    ) ||
    !identityAgrees(
      tail.normalizedProjectRevisionId === request.acceptedRevision.normalizedProjectRevisionId,
    ) ||
    !identityAgrees(sameHead(tail.head, request.acceptedRevision.head))
  )
    return false;
  const sources = observeProjectSourceViewV1(observe, () => acknowledged.facts.source.source.files);
  if (
    !identityAgrees(sources.length === request.acknowledgedSources.length) ||
    !identityAgrees(sources.length === request.contentAcknowledgement.sources.length)
  )
    return false;
  for (let index = 0; index < sources.length; index += 1) {
    observe({ kind: "source-enumerated" });
    const source = observeProjectSourceViewV1(observe, () => sources[index]!);
    const supplied = request.acknowledgedSources[index]!;
    const reference = request.contentAcknowledgement.sources[index]!;
    // A verified supplied record's bytes hash to its contentHash; equal bytes need no hash.
    let hash: string = supplied.contentHash;
    if (!VERIFIED_ACKNOWLEDGED_SOURCES.has(supplied)) {
      observe({ kind: "source-hashed" });
      hash = await sourceContentHash(source.bytes);
    }
    observe({ kind: "source-compared" });
    if (
      supplied.canonicalPath !== source.path ||
      supplied.contentHash !== hash ||
      !sameBytes(supplied.bytes, source.bytes) ||
      reference.canonicalPath !== source.path ||
      reference.contentHash !== hash
    )
      return false;
  }
  const assets = acknowledged.facts.assets.saved;
  if (
    !identityAgrees(assets.length === request.acknowledgedAssets.length) ||
    !identityAgrees(assets.length === request.contentAcknowledgement.assets.length)
  )
    return false;
  for (let index = 0; index < assets.length; index += 1) {
    observe({ kind: "asset-enumerated" });
    const asset = assets[index]!;
    const supplied = request.acknowledgedAssets[index]!;
    const reference = request.contentAcknowledgement.assets[index]!;
    observe({ kind: "asset-compared" });
    if (
      supplied.path !== asset.path ||
      supplied.contentId !== asset.contentId ||
      !sameBytes(supplied.bytes, asset.bytes) ||
      reference.path !== asset.path ||
      reference.contentId !== asset.contentId ||
      reference.byteLength !== asset.byteLength ||
      reference.mimeType !== asset.mimeType
    )
      return false;
  }
  return true;
}

async function finalNativeHistoryAgrees(
  request: FinalNativeRequest,
  h1: ColdAcceptedFactSnapshot,
  h2: ColdAcceptedFactSnapshot,
  observeAcknowledged?: Parameters<typeof acknowledgedFactsAgree>[2],
): Promise<boolean> {
  const authority = request.acceptedAuthority;
  if (
    !sameEndpoint(authority.cursor.floor, {
      head: h1.accepted.head,
      sourceManifestId: h1.accepted.sourceManifestId,
      projectAssetManifestId: h1.accepted.projectAssetManifestId,
      normalizedProjectRevisionId: h1.accepted.normalizedProjectRevisionId,
      acceptedRevisionId: h1.accepted.acceptedRevisionId,
    }) ||
    !sameEndpoint(authority.cursor.tail, {
      head: h2.accepted.head,
      sourceManifestId: h2.accepted.sourceManifestId,
      projectAssetManifestId: h2.accepted.projectAssetManifestId,
      normalizedProjectRevisionId: h2.accepted.normalizedProjectRevisionId,
      acceptedRevisionId: h2.accepted.acceptedRevisionId,
    }) ||
    !(await acknowledgedFactsAgree(request, h1, observeAcknowledged))
  )
    return false;
  const last = authority.transitions.at(-1);
  return last === undefined
    ? h1.accepted.acceptedRecordId === h2.accepted.acceptedRecordId
    : sameEndpoint(last.to, authority.cursor.tail);
}

function snapshotEndpoint(
  snapshot: Pick<ColdAcceptedMaterial, "accepted">,
): AcceptedProjectTransitionEndpointV2 {
  return {
    head: snapshot.accepted.head,
    sourceManifestId: snapshot.accepted.sourceManifestId,
    projectAssetManifestId: snapshot.accepted.projectAssetManifestId,
    normalizedProjectRevisionId: snapshot.accepted.normalizedProjectRevisionId,
    acceptedRevisionId: snapshot.accepted.acceptedRevisionId,
  };
}

type RetainedNativeAcceptedAuthority = Readonly<{
  accepted: AcceptedProjectRevisionV3;
  transition?: SourceCompleteAcceptedTransitionV3;
  correspondence?: ProjectCorrespondenceIndexV1;
}>;

function nativeIntervalAgrees(
  request: FinalNativeRequest,
  snapshots: readonly RetainedNativeAcceptedAuthority[],
): boolean {
  const authority = request.acceptedAuthority;
  if (
    snapshots.length !== authority.transitions.length + 1 ||
    !sameEndpoint(snapshotEndpoint(snapshots[0]!), authority.cursor.floor) ||
    !sameEndpoint(snapshotEndpoint(snapshots.at(-1)!), authority.cursor.tail)
  )
    return false;
  for (let index = 0; index < authority.transitions.length; index += 1) {
    const transition = authority.transitions[index]!;
    const from = snapshots[index]!;
    const to = snapshots[index + 1]!;
    const retainedTransition = to.transition;
    const retainedCorrespondence = to.correspondence;
    if (
      !sameEndpoint(snapshotEndpoint(from), transition.from) ||
      !sameEndpoint(snapshotEndpoint(to), transition.to) ||
      (retainedTransition === undefined
        ? retainedCorrespondence === undefined ||
          retainedCorrespondence.correspondenceId !== transition.correspondenceId ||
          !sameHead(retainedCorrespondence.fromHead, transition.from.head) ||
          !sameHead(retainedCorrespondence.toHead, transition.to.head)
        : retainedTransition.kind !== "successor" ||
          retainedTransition.correspondenceId !== transition.correspondenceId ||
          !sameEndpoint(retainedTransition.from, transition.from) ||
          !sameEndpoint(retainedTransition.to, transition.to))
    )
      return false;
  }
  return true;
}

function incrementalWorkReport(
  report: DerivationWorkReport,
  changedSourcePaths: readonly string[],
  changedAssetPaths: readonly string[],
  reusedFactCount: number,
  parsedSourceUnits: number,
): DerivationWorkReport {
  return Object.freeze({
    ...report,
    mode: "warm" as const,
    changedSourceUnits: changedSourcePaths.length,
    changedAssetUnits: changedAssetPaths.length,
    parsedSourceUnits,
    reusedFactCount,
  });
}

function materializeAcceptedColdInputV1(material: ColdAcceptedMaterial): Readonly<{
  source: CompleteCanonicalProjectSourceV1;
  assets: CompleteCanonicalProjectAssetsV1;
}> {
  return Object.freeze({
    source: Object.freeze({
      revision: 1 as const,
      files: Object.freeze(
        material.source.files.map((file) =>
          Object.freeze({
            path: file.path,
            kind: file.kind,
            bytes: Uint8Array.from(file.bytes),
          }),
        ),
      ),
      dependencies: Object.freeze(
        (material.source.dependencies ?? []).map((file) =>
          Object.freeze({
            path: file.path,
            kind: file.kind,
            bytes: Uint8Array.from(file.bytes),
          }),
        ),
      ),
    }),
    assets: Object.freeze({
      revision: 1 as const,
      assets: Object.freeze(
        material.assets.assets.map((asset) =>
          Object.freeze({
            path: asset.path,
            bytes: Uint8Array.from(asset.bytes),
          }),
        ),
      ),
    }),
  });
}

export function createColdProjectRevisionPreparer(
  provider: ColdFactProvider,
  options: Readonly<{
    readonly decodedAnalysisCacheBytes?: number;
    /** The project's shared analysis cache; absent, the preparer owns one of `decodedAnalysisCacheBytes`. */
    readonly analysisCache?: ProjectAnalysisCacheOwnerV1;
    /** Effective auto-repair. Startup-bound; absent is off. */
    readonly autoRepair?: boolean;
    /** The URL import rule of the gate's normalization; absent is not checked. */
    readonly urlImports?: NormalizeProjectOptions["urlImports"];
    /** Auto-reprint; implies auto-repair. Startup-bound; absent is off. */
    readonly autoReprint?: boolean;
  }> = Object.freeze({}),
): ColdProjectRevisionPreparer {
  const autoReprint = options.autoReprint === true;
  const autoRepair = options.autoRepair === true || autoReprint;
  const analysisCache =
    options.analysisCache ?? createProjectAnalysisCacheOwnerV1(options.decodedAnalysisCacheBytes);
  // A snapshot rebuilds its per-module rows even when it shares every unit (measured at 303 modules).
  const DECODED_BYTES_PER_MODULE = 8 * 1024;
  /**
   * Facts by accepted head, oldest first: the current head and at most one earlier head. Only a
   * native reconciliation reads an earlier head, as its acknowledged floor: one head back when the
   * folder was saved while an agent edit installed. An older floor answers `cold-required`; native
   * recovery derives it and stages it just before the head, so it stays for the preparation after.
   */
  const recovered = new Map<string, ColdAcceptedFactSnapshot>();
  const factEntryKeys = new WeakMap<ColdFactSnapshot, string>();
  let nextFactCarrier = 0;
  let candidateLeases = new WeakMap<ColdPreparedRevision, string>();
  // Bind a narrowed acknowledgement interval to the exact candidate so an
  // uncommitted native attempt cannot discard authority needed by a sibling.
  let candidateNativeAuthority = new WeakMap<
    ColdPreparedRevision,
    readonly RetainedNativeAcceptedAuthority[]
  >();
  const candidateLeaseCounts = new Map<string, number>();
  const decodedEntries = new Map<
    string,
    Readonly<{
      facts: ColdFactSnapshot;
      bytes: number;
    }>
  >();
  let decodedEvictions = 0;
  let currentFactKey: string | null = null;
  const decodedWeight = (facts: ColdFactSnapshot): number =>
    facts.semanticUnits.reduce(
      (total, unit) => total + unit.byteLength * 2 + DECODED_BYTES_PER_MODULE,
      4096,
    );
  const retainFacts = (facts: ColdFactSnapshot, pinned = false): string | undefined => {
    let key = factEntryKeys.get(facts);
    if (key === undefined) {
      key = `${factContentKey(facts)}\0carrier:${nextFactCarrier++}`;
      factEntryKeys.set(facts, key);
    }
    const previous = decodedEntries.get(key);
    if (previous !== undefined) {
      decodedEntries.delete(key);
      decodedEntries.set(key, previous);
      analysisCache.touch(`decoded-fact\0${key}`);
      if (pinned) analysisCache.pin(`decoded-fact\0${key}`);
    } else {
      const entry = Object.freeze({ facts, bytes: decodedWeight(facts) });
      decodedEntries.set(key, entry);
      analysisCache.retain({
        key: `decoded-fact\0${key}`,
        class: "decoded",
        bytes: entry.bytes,
        pinned,
        evict: () => {
          if (decodedEntries.get(key) !== entry) return;
          decodedEntries.delete(key);
          factEntryKeys.delete(facts);
          decodedEvictions += 1;
          for (const [recoveredKey, snapshot] of recovered) {
            if (snapshot.facts === entry.facts) recovered.delete(recoveredKey);
          }
        },
      });
    }
    if (decodedEntries.get(key)?.facts !== facts) return undefined;
    return key;
  };
  const acquirePrepared = (prepared: ColdPreparedRevision): void => {
    const key = retainFacts(prepared.facts, true);
    if (key === undefined) throw new TypeError("prepared fact carrier was not retained");
    candidateLeases.set(prepared, key);
    candidateLeaseCounts.set(key, (candidateLeaseCounts.get(key) ?? 0) + 1);
  };
  /** Ends `prepared`'s lease and forgets its facts unless a retained head or another lease uses them. */
  const releasePrepared = (prepared: ColdPreparedRevision): void => {
    const key = candidateLeases.get(prepared);
    if (key === undefined) return;
    candidateLeases.delete(prepared);
    candidateNativeAuthority.delete(prepared);
    const count = candidateLeaseCounts.get(key);
    if (count === undefined || count < 1) {
      throw new TypeError("prepared fact lease accounting differs");
    }
    if (count === 1) candidateLeaseCounts.delete(key);
    else candidateLeaseCounts.set(key, count - 1);
    if (count !== 1 || currentFactKey === key) return;
    analysisCache.unpin(`decoded-fact\0${key}`);
    forgetUnusedFacts(prepared.facts);
  };
  const headKey = (head: AcceptedProjectRevisionV3["head"]) =>
    `${head.sessionId}\0${head.walEpoch}\0${head.seq}\0${head.projectId}`;
  /** Drops `facts` unless a retained head, candidate or lease uses them. */
  const forgetUnusedFacts = (facts: ColdFactSnapshot): boolean => {
    const factKey = factEntryKeys.get(facts);
    if (
      factKey === undefined ||
      factKey === currentFactKey ||
      candidateLeaseCounts.has(factKey) ||
      decodedEntries.get(factKey)?.facts !== facts ||
      [...recovered.values()].some((retained) => retained.facts === facts)
    )
      return false;
    analysisCache.release(`decoded-fact\0${factKey}`);
    decodedEntries.delete(factKey);
    factEntryKeys.delete(facts);
    return true;
  };
  /** Forgets all but the last two heads and the facts no retained head, candidate or lease uses. */
  const forgetEarlierHeads = (): void => {
    for (const [key, snapshot] of recovered) {
      if (recovered.size <= 2) break;
      recovered.delete(key);
      forgetUnusedFacts(snapshot.facts);
    }
    // An interval entry without retained facts can no longer be an acknowledged floor.
    const first =
      recoveredNativeAuthority?.findIndex((entry) => recovered.has(headKey(entry.accepted.head))) ??
      -1;
    if (first > 0) recoveredNativeAuthority = Object.freeze(recoveredNativeAuthority!.slice(first));
  };

  const recoverOne = async (
    selector: Parameters<ColdFactProvider["loadAccepted"]>[0],
    signal: AbortSignal,
  ): Promise<ColdFactLoadAttempt> => {
    if (signal.aborted) return { kind: "missing" };
    const expectedHead =
      selector.kind === "accepted-revision" ? selector.accepted.head : selector.endpoint.head;
    const prior = recovered.get(headKey(expectedHead));
    if (
      prior !== undefined &&
      (selector.kind === "transition-endpoint" ||
        prior.accepted.acceptedRecordId === selector.accepted.acceptedRecordId)
    )
      return {
        kind: "loaded",
        material: Object.freeze({
          accepted: prior.accepted,
          source: prior.facts.source.source,
          assets: prior.facts.assets.complete,
          normalized: prior.normalized,
          ...(prior.correspondence === undefined ? {} : { correspondence: prior.correspondence }),
        }),
      };
    return provider.loadAccepted(selector);
  };

  let recoveredNativeAuthority: readonly RetainedNativeAcceptedAuthority[] | null = null;
  let recoveredNativeObservationGapMarker: string | null = null;
  /**
   * What the last `retainAccepted` left to do: unpin the head it displaced and forget the facts no
   * retained head, candidate or lease uses. It runs at `settleRetention`, which every entry below
   * calls first, so no operation sees it undone.
   */
  let retentionTail: (() => void) | undefined;
  const settleRetention = (): void => {
    const tail = retentionTail;
    retentionTail = undefined;
    tail?.();
  };
  const preparer: ColdProjectRevisionPreparer = {
    acquirePrepared(prepared) {
      settleRetention();
      acquirePrepared(prepared);
    },
    releasePrepared(prepared) {
      settleRetention();
      releasePrepared(prepared);
    },
    settleRetention,
    async draftDerivedFiles(request, signal, reportSystemFaults) {
      // A repair or reprint prepares other bytes than the draft, so its spans do not address it.
      if (autoRepair) return null;
      settleRetention();
      const attempt = await preparer.prepare(request, signal);
      if (attempt.kind !== "prepared") {
        const faults =
          "diagnostics" in attempt
            ? attempt.diagnostics.filter((row) => row.fault === "system")
            : [];
        if (faults.length > 0) reportSystemFaults(faults);
        return null;
      }
      const { facts } = attempt.prepared;
      preparer.releasePrepared(attempt.prepared);
      // Preparation retains a broken import for later stages to refuse; whole normalization refuses
      // it. A resolution row misses what names a type or a re-export cycle, and the owner's check
      // misses an `import()` type, so neither alone answers for the draft.
      if (facts.diagnostics.some((row) => row.code === "KST_UNRESOLVED_IMPORT")) return null;
      const files = facts.derived.files.map(normalizedSourceFileForDerivedV1);
      const modules = new Map(files.map((file) => [file.path, file.nf] as const));
      const view = { moduleAt: (path: string) => modules.get(path) };
      return files.some((file) => retainsUnresolvedProjectImportV1(file, view, modules))
        ? null
        : facts.derived.files;
    },
    retainAccepted(prepared, accepted): void {
      settleRetention();
      const current = provider.accepted();
      const retainedCorrespondence =
        prepared.correspondence.kind === "opening" ? undefined : prepared.correspondence.value;
      const snapshot: ColdAcceptedFactSnapshot = Object.freeze({
        accepted,
        facts: prepared.facts,
        normalized: prepared.facts.normalized,
        ...(prepared.correspondence.kind === "opening"
          ? {}
          : { correspondence: prepared.correspondence.value }),
      });
      const request = prepared.occurrenceRequest;
      const requestAgrees =
        request.normalizedProjectRevisionId === accepted.normalizedProjectRevisionId &&
        request.headProjectId === accepted.head.projectId &&
        ((request.kind === "opening" &&
          prepared.input.kind === "opening" &&
          accepted.head.seq === 0) ||
          (request.kind === "successor" &&
            prepared.input.kind !== "opening" &&
            retainedCorrespondence !== undefined &&
            request.from.head.sessionId === retainedCorrespondence.fromHead.sessionId &&
            request.from.head.walEpoch === retainedCorrespondence.fromHead.walEpoch &&
            request.from.head.seq === retainedCorrespondence.fromHead.seq &&
            request.from.head.projectId === retainedCorrespondence.fromHead.projectId));
      if (
        !sameAccepted(current, accepted) ||
        prepared.derivationContextId !== accepted.derivationAuthority.derivationContextId ||
        candidateLeases.get(prepared) === undefined ||
        !requestAgrees ||
        !rootsAgree(snapshot)
      ) {
        throw new AcceptedFactRetentionRefusal();
      }
      const retainedNativeInterval =
        prepared.input.kind === "native-reconciliation"
          ? candidateNativeAuthority.get(prepared)
          : recoveredNativeAuthority;
      if (request.kind === "opening") {
        recoveredNativeAuthority = Object.freeze([Object.freeze({ accepted })]);
      } else if (
        retainedNativeInterval !== null &&
        retainedNativeInterval !== undefined &&
        retainedCorrespondence !== undefined
      ) {
        const retainedTail = retainedNativeInterval.at(-1);
        recoveredNativeAuthority =
          retainedTail !== undefined &&
          retainedTail.accepted.acceptedRevisionId === request.from.acceptedRevisionId &&
          sameHead(retainedTail.accepted.head, request.from.head)
            ? Object.freeze([
                ...retainedNativeInterval,
                Object.freeze({ accepted, correspondence: retainedCorrespondence }),
              ])
            : null;
      }
      // Deleting first keeps the map ordered oldest first when a head is retained again.
      recovered.delete(headKey(accepted.head));
      recovered.set(headKey(accepted.head), snapshot);
      const committedKey = candidateLeases.get(prepared)!;
      if (decodedEntries.get(committedKey)?.facts !== prepared.facts) {
        throw new TypeError("committed fact carrier lease is unavailable");
      }
      analysisCache.pin(`decoded-fact\0${committedKey}`);
      const formerCurrent = currentFactKey;
      currentFactKey = committedKey;
      releasePrepared(prepared);
      // The new head is current from here; letting go of what it displaced waits for
      // `settleRetention` (the host runs it once the revision is served).
      retentionTail = () => {
        if (
          formerCurrent !== null &&
          formerCurrent !== committedKey &&
          !candidateLeaseCounts.has(formerCurrent)
        ) {
          analysisCache.unpin(`decoded-fact\0${formerCurrent}`);
        }
        forgetEarlierHeads();
      };
    },

    async recover(
      basis: RecoveryBasis,
      reason: ColdReason,
      signal: AbortSignal,
      options: ColdRecoveryOptionsV1 = {},
    ): Promise<ColdRecoveryAttempt> {
      const restoreNormalization = options.restoreNormalization;
      if (signal.aborted) return { kind: "cancelled", work: coldWork(reason) };
      settleRetention();
      let total = coldWork(reason);
      try {
        let nativeBasis: FinalNativeRequest | undefined;
        if (basis.kind === "native-reconciliation") {
          const capture = emptyStableCaptureWork();
          const acknowledgedInput = emptyStableCaptureWork();
          try {
            nativeBasis = await canonicalNativePreparationRequestV1(
              basis.request,
              (operation) => observeStableCapture(capture, operation),
              (operation) => observeStableCapture(acknowledgedInput, operation),
            );
          } finally {
            total = addSupplementalWork(total, { stableCapture: capture, acknowledgedInput });
          }
        }
        const acceptedBasis = basis.kind === "accepted-revision" ? basis : undefined;
        if (
          nativeBasis !== undefined &&
          (nativeBasis.sourceObservation.kind === "observation-gap") !==
            (reason === "observation-gap")
        ) {
          return {
            kind: "refused",
            diagnostics: [rootMismatch("native observation-gap recovery reason")],
            work: total,
          };
        }
        const accepted =
          nativeBasis !== undefined
            ? nativeBasis.acceptedRevision
            : acceptedBasis!.acceptedRevision;
        const context =
          nativeBasis !== undefined
            ? nativeBasis.derivationContext
            : acceptedBasis!.derivationContext;
        if (
          !sameAccepted(provider.accepted(), accepted) ||
          accepted.derivationAuthority.derivationContextId !== context.id
        )
          return {
            kind: "refused",
            diagnostics: [rootMismatch("recovery basis")],
            work: total,
          };
        const acceptedAuthority = nativeBasis?.acceptedAuthority;
        const acceptedEndpoint: AcceptedProjectTransitionEndpointV2 = Object.freeze({
          head: accepted.head,
          sourceManifestId: accepted.sourceManifestId,
          projectAssetManifestId: accepted.projectAssetManifestId,
          normalizedProjectRevisionId: accepted.normalizedProjectRevisionId,
          acceptedRevisionId: accepted.acceptedRevisionId,
        });
        const wanted =
          acceptedAuthority === undefined
            ? [acceptedEndpoint]
            : [
                acceptedAuthority.cursor.floor,
                ...acceptedAuthority.transitions.map((transition) => transition.to),
              ];
        const staged: ColdAcceptedFactSnapshot[] = [];
        const retained: RetainedNativeAcceptedAuthority[] = [];
        for (let endpointIndex = 0; endpointIndex < wanted.length; endpointIndex += 1) {
          const endpoint = wanted[endpointIndex]!;
          const head = endpoint.head;
          const isIntermediate = endpointIndex !== 0 && endpointIndex !== wanted.length - 1;
          if (isIntermediate) {
            if (provider.loadAcceptedTransitionAuthority === undefined) {
              return {
                kind: "held",
                diagnostics: [diagnostic(`accepted transition authority missing for ${head.seq}`)],
                work: total,
              };
            }
            const loaded = await provider.loadAcceptedTransitionAuthority(endpoint);
            if (signal.aborted) return { kind: "cancelled", work: total };
            if (loaded.kind === "held")
              return {
                kind: "held",
                diagnostics: loaded.diagnostics,
                work: total,
              };
            if (loaded.kind === "missing")
              return {
                kind: "held",
                diagnostics: [diagnostic(`accepted transition authority missing for ${head.seq}`)],
                work: total,
              };
            const intermediate = Object.freeze({
              accepted: loaded.authority.accepted,
              transition: loaded.authority.transition,
            });
            // An intermediate contributes only its transition; a library swap, dependency change
            // or upgrade between floor and head admits it under an earlier context.
            if (!sameEndpoint(snapshotEndpoint(intermediate), endpoint))
              return {
                kind: "refused",
                diagnostics: [rootMismatch(`accepted revision ${head.seq}`)],
                work: total,
              };
            retained.push(intermediate);
            continue;
          }
          const selector = sameHead(head, accepted.head)
            ? { kind: "accepted-revision" as const, accepted }
            : { kind: "transition-endpoint" as const, endpoint };
          /** The acknowledged floor below the head serves only as the three-way content ancestor. */
          const contentAncestor = selector.kind === "transition-endpoint";
          const prior = recovered.get(headKey(head));
          const loaded = await recoverOne(selector, signal);
          if (signal.aborted) return { kind: "cancelled", work: total };
          if (loaded.kind === "held")
            return {
              kind: "held",
              diagnostics: loaded.diagnostics,
              work: total,
            };
          if (loaded.kind === "missing")
            return {
              kind: "held",
              diagnostics: [diagnostic(`accepted facts missing for ${head.seq}`)],
              work: total,
            };
          // Facts this preparer already holds for the exact material under the same context are
          // the facts a rebuild would derive: an observation-gap recovery after startup recovery
          // re-verifies the native interval without deriving the project again.
          let restoredFacts: ColdFactSnapshot | undefined =
            options.rebuildFacts !== true &&
            prior !== undefined &&
            loaded.material.source === prior.facts.source.source &&
            loaded.material.assets === prior.facts.assets.complete &&
            prior.facts.derivationContextId === context.id
              ? prior.facts
              : undefined;
          let rebuilt: Awaited<ReturnType<typeof deriveColdProjectFacts>> | undefined;
          const rebuild = async (restored?: RestoredNormalizationInputV1): Promise<void> => {
            const retainedInput = materializeAcceptedColdInputV1(loaded.material);
            rebuilt = await deriveColdProjectFacts(
              {
                source: retainedInput.source,
                assets: retainedInput.assets,
                derivationContext: context,
                changedSourcePaths: Object.freeze([]),
                changedAssetPaths: Object.freeze([]),
                coldReason: reason,
                // Auto-repair edits new changes; the accepted bytes are derived as accepted.
                recordStore: provider,
                ...(restored === undefined ? {} : { restoredNormalization: restored }),
              },
              signal,
            );
            total = mergeColdDerivationWork(total, rebuilt.work);
          };
          // A stored normal form that fails to restore, or restores facts that
          // disagree with the accepted revision below, is counted and rebuilt cold.
          let restoredNormalization = false;
          const rejectRestoredNormalization = async (): Promise<void> => {
            restoredNormalization = false;
            total = Object.freeze({
              ...total,
              analysisSnapshotsRejected: total.analysisSnapshotsRejected + 1,
            });
            await rebuild();
          };
          // Stored closure analyses join only an accepted restore; a cold derivation, including
          // the rerun after a rejected one, holds none.
          let closureParts: readonly ClosureAnalysisPartV1[] = [];
          if (restoredFacts === undefined) {
            seedClosureAnalysisPartsV1([]);
            const restore =
              selector.kind === "accepted-revision" && restoreNormalization !== undefined
                ? await restoreNormalization(loaded.material.accepted)
                : undefined;
            if (signal.aborted) return { kind: "cancelled", work: total };
            if (restore?.kind === "loaded") {
              try {
                await rebuild({
                  normalized: loaded.material.normalized,
                  snapshot: restore.snapshot,
                });
                restoredNormalization = true;
                closureParts = restore.snapshot.analysis.closureParts;
              } catch (error) {
                if (error instanceof ColdDerivationFailure)
                  total = mergeColdDerivationWork(total, error.work);
                if (signal.aborted || abortError(failureCause(error))) throw error;
                await rejectRestoredNormalization();
              }
            } else {
              await rebuild();
            }
          }
          if (signal.aborted) return { kind: "cancelled", work: total };
          const loadedAccepted = loaded.material.accepted;
          const retainedRecord = Object.freeze({
            accepted: loadedAccepted,
            ...(loaded.material.correspondence === undefined
              ? {}
              : { correspondence: canonicalCorrespondence(loaded.material.correspondence) }),
          });
          // A floor admitted under an earlier context is derived again under the head's.
          const earlierContextAncestor =
            contentAncestor &&
            loadedAccepted.derivationAuthority.derivationContextId !== context.id;
          if (
            (!earlierContextAncestor &&
              loadedAccepted.derivationAuthority.derivationContextId !== context.id) ||
            !sameEndpoint(snapshotEndpoint(retainedRecord), endpoint)
          )
            return {
              kind: "refused",
              diagnostics: [rootMismatch(`accepted revision ${head.seq}`)],
              work: total,
            };
          retained.push(retainedRecord);
          const acceptedSnapshot = (): ColdAcceptedFactSnapshot =>
            Object.freeze({
              accepted: loadedAccepted,
              facts: restoredFacts ?? rebuilt!.facts,
              normalized: deeplyImmutable(loaded.material.normalized),
              ...(retainedRecord.correspondence === undefined
                ? {}
                : {
                    correspondence: retainedRecord.correspondence,
                  }),
            });
          let snapshot = acceptedSnapshot();
          if (
            restoredNormalization &&
            !(
              rootsAgree(snapshot) &&
              snapshotContextAgrees(snapshot, context) &&
              normalizedPayloadAgrees(snapshot.facts.normalized, snapshot.normalized)
            )
          ) {
            await rejectRestoredNormalization();
            if (signal.aborted) return { kind: "cancelled", work: total };
            snapshot = acceptedSnapshot();
          }
          if (restoredNormalization) {
            RESTORED_NORMALIZATION_FACTS.add(snapshot.facts);
            seedClosureAnalysisPartsV1(closureParts);
          }
          if (
            !(earlierContextAncestor
              ? contentAncestorAgrees(snapshot) && snapshot.facts.derivationContextId === context.id
              : rootsAgree(snapshot) &&
                snapshotContextAgrees(snapshot, context) &&
                normalizedPayloadAgrees(snapshot.facts.normalized, snapshot.normalized)) ||
            !sameHead(snapshot.accepted.head, head) ||
            snapshot.accepted.acceptedRevisionId !== endpoint.acceptedRevisionId ||
            snapshot.accepted.sourceManifestId !== endpoint.sourceManifestId ||
            snapshot.accepted.projectAssetManifestId !== endpoint.projectAssetManifestId ||
            snapshot.accepted.normalizedProjectRevisionId !== endpoint.normalizedProjectRevisionId
          )
            return {
              kind: "refused",
              diagnostics: [rootMismatch(`accepted revision ${head.seq}`)],
              work: total,
            };
          staged.push(snapshot);
        }
        let nativeHistoryValid = true;
        if (nativeBasis !== undefined) {
          const audit = emptyAcknowledgedAuditWork();
          try {
            nativeHistoryValid =
              nativeIntervalAgrees(nativeBasis, retained) &&
              (await finalNativeHistoryAgrees(
                nativeBasis,
                staged[0]!,
                staged.at(-1)!,
                (operation) => observeAcknowledgedAudit(audit, operation),
              ));
          } finally {
            total = addSupplementalWork(total, {
              acknowledgedBasisAudit: audit,
            });
          }
        }
        if (!nativeHistoryValid) {
          return {
            kind: "refused",
            diagnostics: [rootMismatch("accepted history transition")],
            work: total,
          };
        }
        if (!sameAccepted(provider.accepted(), accepted)) return { kind: "stale", work: total };
        if (signal.aborted) return { kind: "cancelled", work: total };
        const formerCurrentFactKey = currentFactKey;
        for (const snapshot of staged) {
          const selected = sameAccepted(snapshot.accepted, accepted);
          const key = retainFacts(snapshot.facts, selected);
          if (selected && key !== undefined) currentFactKey = key;
          if (key === undefined) continue;
          // `staged` ends with the current head; deleting first keeps the map oldest first.
          recovered.delete(headKey(snapshot.accepted.head));
          recovered.set(headKey(snapshot.accepted.head), snapshot);
        }
        if (
          formerCurrentFactKey !== null &&
          formerCurrentFactKey !== currentFactKey &&
          !candidateLeaseCounts.has(formerCurrentFactKey)
        ) {
          analysisCache.unpin(`decoded-fact\0${formerCurrentFactKey}`);
        }
        forgetEarlierHeads();
        if (nativeBasis !== undefined) {
          recoveredNativeAuthority = Object.freeze([...retained]);
        }
        if (nativeBasis?.sourceObservation.kind === "observation-gap") {
          const marker = NATIVE_RECOVERY_MARKER_IDS.get(nativeBasis);
          if (marker === undefined) {
            throw new TypeError("native recovery marker identity is unavailable");
          }
          recoveredNativeObservationGapMarker = marker;
        }
        const published =
          nativeBasis === undefined || staged.length === 1 ? staged : [staged[0]!, staged.at(-1)!];
        return {
          kind: "recovered",
          recovered: published as [ColdAcceptedFactSnapshot, ...ColdAcceptedFactSnapshot[]],
          work: total,
        };
      } catch (error) {
        const actualWork =
          error instanceof ColdDerivationFailure
            ? mergeColdDerivationWork(total, error.work)
            : total;
        if (signal.aborted || abortError(failureCause(error)))
          return { kind: "cancelled", work: actualWork };
        return {
          kind: "refused",
          diagnostics: [errorDiagnostic(error)],
          work: actualWork,
        };
      }
    },

    async prepare(
      request: PreparationRequest,
      signal: AbortSignal,
      templateFill?: ProjectOperationsDerivationV1,
      derivationBasis?: DerivationBasisV1,
    ): Promise<ColdPreparationAttempt> {
      const emptyWork =
        request.kind === "project-opening" ? coldWork("project-opening") : warmWork();
      let attemptedWork = emptyWork;
      let completedWork: DerivationWorkReport | undefined;
      /** Set once a change is repaired or reprinted; later refusals address those bytes. */
      let agentRewrites: AuthoringRewritesV1 | undefined;
      if (signal.aborted) return { kind: "cancelled", work: emptyWork };
      settleRetention();
      try {
        if (request.kind === "project-opening") {
          let opening: typeof request;
          try {
            opening = measureSourceView(
              (counts) => {
                attemptedWork = addSupplementalWork(attemptedWork, {
                  contentProjection: { ...warmWork().contentProjection, ...counts },
                });
              },
              () => decodeProjectOpeningRequestV1(encodeProjectOpeningRequestV1(request)),
            );
          } catch (error) {
            return {
              kind: "refused",
              diagnostics: [
                diagnostic(
                  error instanceof Error ? error.message : "malformed opening request",
                  "user",
                ),
              ],
              work: attemptedWork,
            };
          }
          if (provider.accepted() !== null) return { kind: "stale", work: attemptedWork };
          const result = await deriveColdProjectFacts(
            {
              source: opening.source,
              assets: opening.assets,
              derivationContext: opening.derivationContext,
              coldReason: "project-opening",
              autoRepair,
              urlImports: options.urlImports,
              recordStore: provider,
            },
            signal,
          );
          let openingWork = mergeColdDerivationWork(attemptedWork, result.work);
          if (result.facts.diagnostics.length > 0) {
            return {
              kind: "refused",
              diagnostics: agentPositionedColdDiagnosticsV1(
                result.facts,
                result.facts.diagnostics as readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]],
              ),
              work: openingWork,
            };
          }
          completedWork = openingWork;
          const occurrenceRequest = measureSourceView(
            (counts) => {
              openingWork = addSupplementalWork(openingWork, {
                contentProjection: { ...warmWork().contentProjection, ...counts },
              });
              completedWork = openingWork;
            },
            () =>
              prospectiveAcceptedOccurrenceRequestV2({
                revision: 2,
                kind: "opening",
                source: result.facts.source.source,
                assets: result.facts.assets.complete,
                normalizedProjectRevisionId:
                  result.facts.normalized.revision.normalizedProjectRevisionId,
                headProjectId: result.facts.normalized.revision.normalizedProjectRevisionId,
              }),
          );
          if (provider.accepted() !== null) return { kind: "stale", work: openingWork };
          if (signal.aborted) return { kind: "cancelled", work: openingWork };
          const prepared = Object.freeze({
            input: Object.freeze({ kind: "opening" as const }),
            derivationContextId: opening.derivationContext.id,
            admissionConfiguration: opening.derivationContext.admissionConfiguration,
            occurrenceRequest,
            facts: result.facts,
            correspondence: Object.freeze({ kind: "opening" as const }),
          });
          acquirePrepared(prepared);
          return {
            kind: "prepared",
            mode: "cold",
            prepared,
            work: openingWork,
          };
        }

        let derivationContext: ResolvedDerivationContextV1;
        let ownedChange: ReturnType<typeof canonicalProjectChange> | undefined;
        let finalNative: FinalNativeRequest | undefined;
        let retainedNativeCandidateAuthority:
          | readonly RetainedNativeAcceptedAuthority[]
          | undefined;
        const capture = emptyStableCaptureWork();
        const acknowledgedInput = emptyStableCaptureWork();
        try {
          finalNative =
            request.kind === "native-reconciliation"
              ? await canonicalNativePreparationRequestV1(
                  request,
                  (operation) => observeStableCapture(capture, operation),
                  (operation) => observeStableCapture(acknowledgedInput, operation),
                )
              : undefined;
          derivationContext = finalNative?.derivationContext ?? request.derivationContext;
          ownedChange =
            request.kind === "project-source" ? canonicalProjectChange(request.change) : undefined;
        } catch (error) {
          attemptedWork = addSupplementalWork(attemptedWork, {
            stableCapture: capture,
            acknowledgedInput,
          });
          return {
            kind: "refused",
            diagnostics: [
              diagnostic(
                error instanceof Error ? error.message : "malformed preparation request",
                "user",
              ),
            ],
            work: attemptedWork,
          };
        }
        attemptedWork = addSupplementalWork(attemptedWork, {
          stableCapture: capture,
          acknowledgedInput,
        });
        const current = provider.accepted();
        if (current === null) return { kind: "stale", work: attemptedWork };
        const accepted =
          request.kind === "native-reconciliation" ? finalNative!.acceptedRevision : current;
        if (!sameAccepted(current, accepted)) return { kind: "stale", work: attemptedWork };
        if (
          request.kind === "project-relink" &&
          (request.snapshot.accepted.acceptedRevisionId !== accepted.acceptedRevisionId ||
            request.snapshot.accepted.acceptedRecordId !== accepted.acceptedRecordId ||
            !sameHead(request.snapshot.head, accepted.head) ||
            request.snapshot.derivationContextId !==
              accepted.derivationAuthority.derivationContextId)
        )
          return { kind: "stale", work: attemptedWork };
        if (
          request.kind === "project-source" &&
          (ownedChange!.basis === "current" ||
            ownedChange!.basis.accepted.acceptedRevisionId !== accepted.acceptedRevisionId ||
            ownedChange!.basis.accepted.acceptedRecordId !== accepted.acceptedRecordId ||
            !sameHead(ownedChange!.basis.head, accepted.head) ||
            ownedChange!.basis.derivationContextId !==
              accepted.derivationAuthority.derivationContextId)
        )
          return { kind: "stale", work: attemptedWork };
        if (finalNative?.sourceObservation.kind === "observation-gap") {
          const marker = NATIVE_RECOVERY_MARKER_IDS.get(finalNative);
          if (marker === undefined || marker !== recoveredNativeObservationGapMarker) {
            return {
              kind: "cold-required",
              reason: "observation-gap",
              work: attemptedWork,
            };
          }
        }

        const h2 = recovered.get(headKey(accepted.head));
        // A floor retained as a content ancestor under a later context does not hold its own
        // record's facts: as the head again (a rolled-back successor) it is recovered first.
        if (
          h2 === undefined ||
          h2.facts.derivationContextId !== h2.accepted.derivationAuthority.derivationContextId
        )
          return {
            kind: "cold-required",
            reason: "accepted-facts-missing",
            work: attemptedWork,
          };
        // A relink keeps every fact; only an equal context keeps them all.
        if (
          request.kind === "project-relink" &&
          (derivationContext.id !== accepted.derivationAuthority.derivationContextId ||
            derivationContext.id !== h2.facts.derivationContextId)
        )
          return {
            kind: "refused",
            diagnostics: [
              diagnostic(
                "a relink derivation context differs from the accepted revision's; admit it as a project upgrade",
              ),
            ],
            work: attemptedWork,
          };
        const admissionConfigurationChanged = !sameAdmissionConfigurationV1(
          accepted.admissionConfiguration,
          derivationContext.admissionConfiguration,
        );
        if (!snapshotContextAgrees(h2, derivationContext) && !admissionConfigurationChanged)
          return {
            kind: "refused",
            diagnostics: [rootMismatch("cached derivation context")],
            work: attemptedWork,
          };
        let source: CompleteCanonicalProjectSourceV1;
        let assets: CompleteCanonicalProjectAssetsV1;
        let input: ColdPreparedRevision["input"];
        let projectedChange: CanonicalProjectSourceDeltaV1 | undefined;
        let structuredOriginMaps: readonly AuthenticatedAuthoredSiteOriginMapV1[] = Object.freeze(
          [],
        );
        let projectedAssetPaths: readonly string[] = Object.freeze([]);
        let applicabilityHashes = 0;
        let applicabilityComparisons = 0;
        const applicabilityIndexWork = { ...emptyContentIndexWork() };
        const applicabilityViewWork = { ...emptySourceViewWork() };
        if (request.kind === "project-source" && ownedChange!.kind === "asset-change") {
          // One asset created or replaced at the accepted head: no source row, one asset row.
          const change = ownedChange!;
          projectedChange = admitCanonicalProjectSourceDelta({
            revision: 1,
            fromSourceManifestId: accepted.sourceManifestId,
            mutations: [],
          });
          source = h2.facts.source.source;
          const bytes = change.bytes;
          const prior = findSortedPath(h2.facts.assets.saved, change.path);
          if (prior !== undefined && prior.contentId === projectAssetContentIdV1(bytes)) {
            if (change.basis === "current")
              throw new TypeError("asset no-op lost its bound project snapshot");
            return { kind: "normalized-source-noop", snapshot: change.basis, work: attemptedWork };
          }
          const { assetCount, totalByteLength } = h2.facts.assets.manifest;
          const count = assetCount + (prior === undefined ? 1 : 0);
          const total = totalByteLength - (prior?.byteLength ?? 0) + bytes.byteLength;
          if (count > PROJECT_ASSET_LIMITS_V2.count || total > PROJECT_ASSET_LIMITS_V2.bytes)
            return {
              kind: "refused",
              diagnostics: [
                diagnostic(
                  `${change.path}: the project's assets would be ${count} files and ${total} bytes, over the ${PROJECT_ASSET_LIMITS_V2.count}-file and ${PROJECT_ASSET_LIMITS_V2.bytes}-byte limits`,
                  "user",
                ),
              ],
              work: attemptedWork,
            };
          assets = Object.freeze({
            revision: 1 as const,
            assets: persistentSortedArray(
              h2.facts.assets.complete.assets,
              [{ key: change.path, after: Object.freeze({ path: change.path, bytes }) }],
              (asset) => asset.path,
            ),
          });
          projectedAssetPaths = Object.freeze([change.path]);
          input = Object.freeze({
            kind: "project-change",
            changeKind: "asset-change",
            changeId: coldProjectChangeIdV1(change),
          });
        } else if (request.kind === "project-source") {
          if (ownedChange!.kind !== "source-change")
            throw new TypeError("project-source change kind is unsupported");
          try {
            const candidateChange = await candidateSourceDeltaFromChange(
              ownedChange!,
              h2,
              (kind) => {
                if (kind === "hashed") applicabilityHashes += 1;
                else applicabilityComparisons += 1;
              },
              (operation) => {
                applicabilityIndexWork[operation] += 1;
              },
              (operation) => {
                const key = sourceViewWorkKey(operation);
                if (key !== undefined) applicabilityViewWork[key] += 1;
              },
            );
            projectedChange = candidateChange.delta;
            structuredOriginMaps = candidateChange.authenticatedOriginMaps;
          } finally {
            attemptedWork = addSupplementalWork(attemptedWork, {
              contentProjection: {
                ...warmWork().contentProjection,
                ...applicabilityIndexWork,
                ...applicabilityViewWork,
                sourceUnitsHashed: applicabilityHashes,
                sourceUnitsCompared: applicabilityComparisons,
              },
            });
          }
          source = h2.facts.source.source;
          assets = h2.facts.assets.complete;
          input = Object.freeze({
            kind: "project-change",
            changeKind: ownedChange!.kind,
            changeId: coldProjectChangeIdV1(ownedChange!),
          });
        } else if (request.kind === "project-relink") {
          // No source or asset changes: the successor differs from its predecessor only in what
          // the current ecosystem builder links. Its kind is the one the cold upgrade records.
          projectedChange = admitCanonicalProjectSourceDelta({
            revision: 1,
            fromSourceManifestId: accepted.sourceManifestId,
            mutations: [],
          });
          source = h2.facts.source.source;
          assets = h2.facts.assets.complete;
          input = Object.freeze({
            kind: "project-change",
            changeKind: "source-change",
            changeId: digest("project-relink", {
              acceptedRevisionId: accepted.acceptedRevisionId,
              derivationContextId: derivationContext.id,
            }),
          });
        } else {
          const ownedNative = finalNative!;
          const workspaceRevision = ownedNative.workspaceRevision;
          const acceptedAuthority = ownedNative.acceptedAuthority;
          const floorHead = acceptedAuthority.cursor.floor.head;
          const floor = recovered.get(headKey(floorHead));
          if (floor === undefined)
            return {
              kind: "cold-required",
              reason: "acknowledged-content-facts-missing",
              work: attemptedWork,
            };
          const retainedInterval = recoveredNativeAuthority;
          const retainedFloorIndex =
            retainedInterval?.findIndex((snapshot) =>
              sameEndpoint(snapshotEndpoint(snapshot), acceptedAuthority.cursor.floor),
            ) ?? -1;
          if (
            retainedInterval === null ||
            retainedFloorIndex < 0 ||
            !sameEndpoint(snapshotEndpoint(retainedInterval.at(-1)!), acceptedAuthority.cursor.tail)
          )
            return {
              kind: "cold-required",
              reason: "accepted-facts-missing",
              work: attemptedWork,
            };
          const selectedRetainedInterval =
            retainedFloorIndex === 0
              ? retainedInterval
              : Object.freeze(retainedInterval.slice(retainedFloorIndex));
          if (!nativeIntervalAgrees(ownedNative, selectedRetainedInterval))
            return {
              kind: "refused",
              diagnostics: [rootMismatch("accepted history transition")],
              work: attemptedWork,
            };
          retainedNativeCandidateAuthority = selectedRetainedInterval;
          const audit = emptyAcknowledgedAuditWork();
          let nativeBasisValid = false;
          try {
            // The floor is only the content ancestor: one admitted under an earlier context
            // agrees by its exact source and assets; the head's context is checked as ever.
            nativeBasisValid =
              (floor.accepted.derivationAuthority.derivationContextId === derivationContext.id
                ? snapshotContextAgrees(floor, derivationContext)
                : contentAncestorAgrees(floor)) &&
              snapshotContextAgrees(h2, derivationContext) &&
              (await finalNativeHistoryAgrees(ownedNative, floor, h2, (operation) =>
                observeAcknowledgedAudit(audit, operation),
              ));
          } finally {
            attemptedWork = addSupplementalWork(attemptedWork, {
              acknowledgedBasisAudit: audit,
            });
          }
          if (!nativeBasisValid)
            return {
              kind: "refused",
              diagnostics: [rootMismatch("acknowledged native content")],
              work: attemptedWork,
            };
          const reconciliation = { ...emptyNativeReconciliationWork() };
          let candidate: ReturnType<typeof nativeCandidate>;
          try {
            candidate = measureSourceView(
              (counts) => {
                attemptedWork = addSupplementalWork(attemptedWork, {
                  contentProjection: { ...warmWork().contentProjection, ...counts },
                });
              },
              () =>
                nativeCandidate(ownedNative, floor, h2, workspaceRevision, (key) => {
                  reconciliation[key] += 1;
                }),
            );
          } finally {
            attemptedWork = addSupplementalWork(attemptedWork, {
              nativeReconciliation: reconciliation,
            });
          }
          if (candidate === null)
            return {
              kind: "held",
              diagnostics: [
                diagnostic(
                  "native three-way reconciliation has overlapping source or asset changes",
                  "user",
                ),
              ],
              repairs: [
                Object.freeze({
                  kind: "resolve-native-overlap",
                  choices: Object.freeze([
                    "keep-workspace",
                    "accept-session",
                    "manual-combination",
                  ] as const),
                }),
              ],
              work: attemptedWork,
            };
          source = h2.facts.source.source;
          projectedChange = candidate.sourceDelta;
          projectedAssetPaths = candidate.changedAssetPaths;
          assets = candidate.assets;
          const identities = NATIVE_PREPARATION_IDENTITIES.get(ownedNative);
          if (identities === undefined)
            throw new TypeError("native preparation identities are unavailable");
          input = Object.freeze({ kind: "native-reconciliation", ...identities });
        }
        const retainedIndexes = RETAINED_CONTENT_INDEXES.get(h2.facts.semanticUnits);
        if (retainedIndexes === undefined) {
          throw new TypeError("retained source content index missing");
        }
        const rawSourceMutationCount = projectedChange!.mutations.length;
        /** Drop module members whose bytes equal the accepted bytes. */
        const admitSourceChange = (
          delta: CanonicalProjectSourceDeltaV1,
        ): CanonicalProjectSourceDeltaV1 => {
          let deltaPathsVisited = 0;
          let unitsCompared = 0;
          const indexWork = { ...emptyContentIndexWork() };
          try {
            if (delta.mutations.some((mutation) => isProjectDependencyPath(mutation.path))) {
              throw new TypeError("an incremental source change cannot change dependency files");
            }
            return admitCanonicalProjectSourceDelta({
              revision: 1,
              fromSourceManifestId: delta.fromSourceManifestId,
              mutations: delta.mutations.filter((mutation) => {
                deltaPathsVisited += 1;
                if (mutation.after?.kind !== "module") return true;
                const prior = lookupContentIndex(
                  retainedIndexes.source,
                  mutation.path,
                  (operation) => {
                    indexWork[operation] += 1;
                  },
                );
                unitsCompared += 1;
                return !(
                  prior?.kind === "module" && sameBytes(prior.readBytes(), mutation.after.bytes)
                );
              }),
            });
          } finally {
            attemptedWork = addSupplementalWork(attemptedWork, {
              contentProjection: {
                ...warmWork().contentProjection,
                ...indexWork,
                sourceUnitsCompared: unitsCompared,
                sourceDeltaPathsVisited: deltaPathsVisited,
              },
            });
          }
        };
        const normalizedNoop = (
          candidate: CanonicalProjectSourceDeltaV1,
        ): ColdPreparationAttempt | undefined => {
          if (templateFill?.catalogEvidence !== undefined) return undefined;
          if (
            !(
              request.kind === "project-source" &&
              rawSourceMutationCount > 0 &&
              candidate.mutations.length === 0 &&
              sameAdmissionConfigurationV1(
                accepted.admissionConfiguration,
                derivationContext.admissionConfiguration,
              ) &&
              projectedAssetPaths.length === 0
            )
          )
            return undefined;
          const snapshot = ownedChange!.basis;
          if (snapshot === "current") {
            throw new TypeError("normalized source no-op lost its bound project snapshot");
          }
          return {
            kind: "normalized-source-noop",
            snapshot,
            ...(rewrittenPaths.length === 0 ? {} : { rewrittenPaths }),
            work: attemptedWork,
          };
        };
        /** Paths whose candidate bytes differ from the change's own bytes. */
        let rewrittenPaths: readonly string[] = Object.freeze([]);
        /** Internal form and printed static imports of each auto-reprinted file. */
        const reprinted = new Map<string, AuthoringReprintedFileV1>();
        let sourceChange = admitSourceChange(projectedChange!);
        const unchanged = normalizedNoop(sourceChange);
        if (unchanged !== undefined) return unchanged;
        // A source change derives from its derivation basis when that is a clean candidate this
        // core leases at the same accepted revision, context and assets (the accepted facts are
        // under the request's context: `snapshotContextAgrees` above).
        const basis = derivationBasis?.prepared;
        let tip =
          basis !== undefined &&
          request.kind === "project-source" &&
          !autoRepair &&
          !admissionConfigurationChanged &&
          candidateLeases.get(basis) !== undefined &&
          basis.input.kind === "project-change" &&
          basis.occurrenceRequest.kind === "successor" &&
          basis.occurrenceRequest.from.acceptedRevisionId === accepted.acceptedRevisionId &&
          basis.derivationContextId === derivationContext.id &&
          basis.facts.assets.manifest.manifestId === h2.facts.assets.manifest.manifestId &&
          RETAINED_CONTENT_INDEXES.has(basis.facts.semanticUnits) &&
          RETAINED_RESOLUTION_INDEX.has(h2.facts)
            ? basis.facts
            : undefined;
        let basisOutcome: DerivationBasisOutcomeV1 | undefined =
          basis === undefined ? undefined : tip === undefined ? "moved" : "extended";
        /** One ordinary successor selection over an admitted candidate delta. */
        const deriveCandidate = async (recordChange: CanonicalProjectSourceDeltaV1) => {
          // The derivation predecessor and the change from it; the record change is the accepted
          // revision's.
          const predecessor = tip ?? h2.facts;
          const sourceChange =
            tip === undefined ? recordChange : tipSourceDeltaV1(recordChange, h2.facts, tip);
          const authoringReprint = !autoReprint
            ? undefined
            : authoringReprintV1(
                sourceChange,
                (path) => {
                  const mutation = sourceChange.mutations.find((row) => row.path === path);
                  if (mutation !== undefined) return mutation.after?.kind === "module";
                  return (
                    lookupContentIndex(retainedIndexes.source, path, () => {})?.kind === "module"
                  );
                },
                (path) => {
                  const prior = lookupContentIndex(retainedIndexes.source, path, () => {});
                  return prior?.kind === "module" ? prior.readBytes() : undefined;
                },
              );
          const sourceUnitsCompared = 0;
          const assetUnitsCompared = 0;
          const changed = Object.freeze({
            sourcePaths: Object.freeze(sourceChange.mutations.map((row) => row.path)),
            assetPaths: projectedAssetPaths,
          });
          let sourceUnitsHashed = 0;
          let sourceTreeNodesRead = 0;
          const sourceViewWork = { ...emptySourceViewWork() };
          let sourceUpdate: Awaited<ReturnType<typeof applyCanonicalProjectSourceDelta>>;
          try {
            sourceUpdate = await applyCanonicalProjectSourceDelta(
              predecessor.source,
              sourceChange,
              (operation) => {
                const viewKey = sourceViewWorkKey(operation);
                if (viewKey !== undefined) sourceViewWork[viewKey] += 1;
                if (operation.kind === "source-blob-hash") sourceUnitsHashed += 1;
                if (operation.kind === "source-manifest-node-read") {
                  sourceTreeNodesRead += 1;
                }
              },
            );
          } catch (error) {
            attemptedWork = addSupplementalWork(attemptedWork, {
              contentProjection: {
                ...warmWork().contentProjection,
                sourceUnitsCompared,
                assetUnitsCompared,
                sourceUnitsHashed,
                sourceTreeNodesRead,
                ...sourceViewWork,
              },
            });
            throw error;
          }
          source = sourceUpdate.source;
          const contentProjectionProgress = {
            ...warmWork().contentProjection,
            ...sourceViewWork,
            sourceUnitsEnumerated: 0,
            assetUnitsEnumerated: 0,
            sourceUnitsCompared,
            assetUnitsCompared,
            sourceUnitsHashed,
            sourceTreeNodesRead,
            sourceTreeNodesWritten: sourceUpdate.evidence.sourceManifestNodesWrittenCount,
          };
          let nextAssets: ColdFactSnapshot["assets"];
          try {
            nextAssets =
              changed.assetPaths.length === 0
                ? predecessor.assets
                : incrementalAssetPopulation(
                    predecessor.assets,
                    assets,
                    changed.assetPaths,
                    (key) => {
                      contentProjectionProgress[key] += 1;
                    },
                  ).assets;
          } catch (error) {
            attemptedWork = addSupplementalWork(attemptedWork, {
              contentProjection: contentProjectionProgress,
            });
            throw error;
          }
          const contentProjection = Object.freeze(contentProjectionProgress);
          let result: {
            readonly facts: ColdFactSnapshot;
            readonly work: DerivationWorkReport;
          };
          let parsedSemanticSourceUnits = 0;
          let reusedFactCount = 0;
          if (admissionConfigurationChanged) {
            result = await deriveColdProjectFacts(
              {
                source,
                assets: nextAssets.complete,
                derivationContext,
                coldReason: "derivation-context-changed",
                changedSourcePaths: [
                  ...new Set([
                    ...predecessor.source.source.files.map((file) => file.path),
                    ...source.files.map((file) => file.path),
                  ]),
                ],
                changedAssetPaths: [
                  ...new Set([
                    ...predecessor.assets.complete.assets.map((asset) => asset.path),
                    ...nextAssets.complete.assets.map((asset) => asset.path),
                  ]),
                ],
                autoRepair,
                urlImports: options.urlImports,
                recordStore: provider,
              },
              signal,
            );
            parsedSemanticSourceUnits = result.work.parsedSourceUnits;
          } else if (
            changed.sourcePaths.length === 0 &&
            derivationContext.id === predecessor.derivationContextId
          ) {
            const normalizedUpdate =
              changed.assetPaths.length === 0
                ? Object.freeze({
                    normalized: predecessor.normalized,
                    leaves: new Map<string, Extract<NormalizedProjectLeafV2, { kind: "asset" }>>(),
                    leavesRead: 0,
                    leavesWritten: 0,
                    treeNodesRead: 0,
                    treeNodesWritten: 0,
                  })
                : normalizedAssetSuccessor(
                    predecessor,
                    nextAssets,
                    changed.assetPaths,
                    derivationContext,
                  );
            const unitUpdate =
              changed.assetPaths.length === 0
                ? Object.freeze({
                    units: predecessor.semanticUnits,
                    reusedFactCount: predecessor.semanticUnits.length,
                  })
                : updateAssetSemanticUnits(
                    predecessor.semanticUnits,
                    nextAssets,
                    normalizedUpdate.leaves,
                    changed.assetPaths,
                    derivationContext,
                  );
            reusedFactCount = unitUpdate.reusedFactCount;
            const semanticInventoryWork = { ...emptySemanticInventoryWork() };
            const impactGapResolutionWork = { ...emptyResolutionWork() };
            result = Object.freeze({
              facts: retargetProjectFacts(predecessor, {
                source: sourceUpdate.tree,
                assets: nextAssets,
                normalized: normalizedUpdate.normalized,
                semanticUnits: unitUpdate.units,
                changedSourcePaths: changed.sourcePaths,
                changedAssetPaths: changed.assetPaths,
                observeSemanticInventory: (operation) => {
                  semanticInventoryWork[operation] += 1;
                },
                observeImpactGaps: observeImpactGapAsResolution(
                  observeResolutionWork(impactGapResolutionWork),
                ),
              }),
              work: warmWork({
                contentProjection,
                resolution: impactGapResolutionWork,
                semanticInventories: semanticInventoryWork,
                normalizedLeavesRead: normalizedUpdate.leavesRead,
                normalizedLeavesWritten: normalizedUpdate.leavesWritten,
                normalizedTreeNodesRead: normalizedUpdate.treeNodesRead,
                normalizedTreeNodesWritten: normalizedUpdate.treeNodesWritten,
              }),
            });
          } else {
            const scheduled = scheduleInvalidationV1(
              changed.sourcePaths,
              changed.assetPaths,
              retainedDependencies(predecessor).incoming,
            );
            const isolated =
              changed.sourcePaths.length === 1
                ? await deriveIsolatedSourceSuccessor(
                    predecessor,
                    {
                      sourceTree: sourceUpdate.tree,
                      derivationContext,
                      changedPath: changed.sourcePaths[0]!,
                      changedAssetPaths: changed.assetPaths,
                      nextFile: authoredChangedSourceFiles(sourceUpdate).find(
                        (file) => file.path === changed.sourcePaths[0],
                      ),
                      contentProjection,
                      autoRepair,
                      urlImports: options.urlImports,
                      recordStore: provider,
                      authoringReprint,
                      templateFill,
                    },
                    signal,
                  ).catch((error: unknown) => {
                    throw new ColdDerivationFailure(
                      failureCause(error),
                      mergeColdDerivationWork(
                        warmWork({ contentProjection }),
                        failureWork(error, warmWork()),
                      ),
                    );
                  })
                : null;
            if (isolated?.kind === "prepared") {
              parsedSemanticSourceUnits = isolated.work.parsedSourceUnits;
              reusedFactCount =
                predecessor.semanticUnits.length -
                (findSortedPath(predecessor.semanticUnits, changed.sourcePaths[0]!) === undefined
                  ? 0
                  : 1) +
                isolated.work.reusedFactCount;
              result = Object.freeze({
                facts: isolated.facts,
                work: isolated.work,
              });
            } else {
              const nextFiles = new Map(
                authoredChangedSourceFiles(sourceUpdate).map((file) => [file.path, file]),
              );
              const mutations = new Map(
                sourceChange.mutations.map((row) => [
                  row.path,
                  {
                    after:
                      row.after === null ||
                      (row.after.kind !== "module" && row.after.kind !== "stylesheet")
                        ? null
                        : { kind: row.after.kind, bytes: row.after.bytes },
                  },
                ]),
              );
              // The isolated probe's parse/index work really ran, but its affected
              // cardinalities describe a provisional one-unit project. Preserve the
              // executed work while letting the integrated successor report the one
              // authoritative affected closure below.
              const isolatedWork =
                isolated === null
                  ? warmWork()
                  : Object.freeze({
                      ...isolated.work,
                      affectedSourceUnits: 0,
                      affectedSubjects: 0,
                    });
              const incrementalResolution = await deriveResolutionSuccessor(
                predecessor,
                {
                  sourceTree: sourceUpdate.tree,
                  derivationContext,
                  changedSourcePaths: changed.sourcePaths,
                  changedAssetPaths: changed.assetPaths,
                  mutations,
                  nextFiles,
                  contentProjection,
                  autoRepair,
                  urlImports: options.urlImports,
                  recordStore: provider,
                  authoringReprint,
                  templateFill,
                  ...(isolated?.kind === "not-isolated" && isolated.parsed !== undefined
                    ? { seedParsed: { path: changed.sourcePaths[0]!, facts: isolated.parsed } }
                    : {}),
                },
                signal,
              )
                .then((attempt) =>
                  Object.freeze({
                    ...attempt,
                    work: mergeColdDerivationWork(isolatedWork, attempt.work),
                  }),
                )
                .catch((error: unknown) => {
                  throw new ColdDerivationFailure(
                    failureCause(error),
                    mergeColdDerivationWork(
                      isolatedWork,
                      failureWork(error, warmWork({ contentProjection })),
                    ),
                  );
                });
              if (incrementalResolution.kind === "cold-required") {
                const sourceIndex = RETAINED_CONTENT_INDEXES.get(predecessor.semanticUnits);
                if (sourceIndex === undefined) throw new TypeError("retained source index missing");
                const coverageWork = { ...emptyContentIndexWork() };
                let affectedBefore = 0;
                let affectedAfter = 0;
                try {
                  for (const item of scheduled) {
                    coverageWork.contentIndexUnitsRead += 1;
                    const prior = lookupContentIndex(sourceIndex.source, item.owner, (key) => {
                      coverageWork[key] += 1;
                    });
                    coverageWork.contentIndexComparisons += 1;
                    const mutation = sourceChange.mutations.find((row) => row.path === item.owner);
                    if (prior !== undefined) affectedBefore += 1;
                    if (mutation === undefined ? prior !== undefined : mutation.after !== null)
                      affectedAfter += 1;
                  }
                } finally {
                  // The successor's resolution work is reported once: here, so a failed cold
                  // derivation below still reports it, and not again with the attempt's work.
                  attemptedWork = addSupplementalWork(attemptedWork, {
                    contentProjection: { ...warmWork().contentProjection, ...coverageWork },
                    resolution: incrementalResolution.work.resolution,
                  });
                }
                const attemptWithoutResolution = Object.freeze({
                  ...incrementalResolution.work,
                  resolution: emptyResolutionWork(),
                });
                const wholeProjectAffected =
                  affectedAfter === sourceUpdate.manifest.fileCount &&
                  affectedBefore === predecessor.source.manifest.fileCount;
                if (!wholeProjectAffected) {
                  return {
                    kind: "settled" as const,
                    attempt: {
                      kind: "cold-required" as const,
                      reason: "incremental-resolution-proof-missing" as const,
                      work: mergeColdDerivationWork(
                        attemptedWork,
                        incrementalWorkReport(
                          attemptWithoutResolution,
                          changed.sourcePaths,
                          changed.assetPaths,
                          0,
                          incrementalResolution.work.parsedSourceUnits,
                        ),
                      ),
                    },
                  };
                }
                const global = await deriveWarmProjectFacts(
                  {
                    source,
                    sourceTree: sourceUpdate.tree,
                    assets: predecessor.assets.complete,
                    retainedAssets: predecessor.assets,
                    derivationContext,
                    changedSourcePaths: changed.sourcePaths,
                    changedAssetPaths: changed.assetPaths,
                    contentProjection,
                    autoRepair,
                    urlImports: options.urlImports,
                    recordStore: provider,
                    authoringReprint,
                    templateFill,
                  },
                  signal,
                );
                parsedSemanticSourceUnits = global.work.parsedSourceUnits;
                const shared = withSharedIncrementalFacts(global.facts, predecessor);
                // With the predecessor's resolution index, the schedule is the endpoints' as on
                // the resolution route, not every file: a chained derivation records the same.
                const scheduleResolutionWork = { ...emptyResolutionWork() };
                result = Object.freeze({
                  facts: RETAINED_RESOLUTION_INDEX.has(predecessor)
                    ? endpointSuccessorFactsV1(
                        predecessor,
                        shared,
                        changed.sourcePaths,
                        changed.assetPaths,
                        derivationContext,
                        observeResolutionWork(scheduleResolutionWork),
                      )
                    : shared,
                  work: addSupplementalWork(global.work, { resolution: scheduleResolutionWork }),
                });
                reusedFactCount = result.facts.semanticUnits.filter(
                  (unit) => findSortedPath(predecessor.semanticUnits, unit.path) === unit,
                ).length;
              } else {
                parsedSemanticSourceUnits = incrementalResolution.work.parsedSourceUnits;
                const affectedPaths = incrementalResolution.facts.impact.affectedPaths;
                reusedFactCount =
                  predecessor.semanticUnits.length -
                  affectedPaths.filter(
                    (path) => findSortedPath(predecessor.semanticUnits, path) !== undefined,
                  ).length +
                  affectedPaths.filter((path) => {
                    const unit = findSortedPath(incrementalResolution.facts.semanticUnits, path);
                    return (
                      unit !== undefined && findSortedPath(predecessor.semanticUnits, path) === unit
                    );
                  }).length;
                result = Object.freeze({
                  facts: incrementalResolution.facts,
                  work: incrementalResolution.work,
                });
              }
            }
          }
          if (
            changed.assetPaths.length > 0 &&
            (changed.sourcePaths.length > 0 ||
              derivationContext.id !== predecessor.derivationContextId)
          ) {
            const normalizedUpdate = normalizedAssetSuccessor(
              result.facts,
              nextAssets,
              changed.assetPaths,
              derivationContext,
            );
            const unitUpdate = updateAssetSemanticUnits(
              result.facts.semanticUnits,
              nextAssets,
              normalizedUpdate.leaves,
              changed.assetPaths,
              derivationContext,
            );
            reusedFactCount += unitUpdate.reusedFactCount - result.facts.semanticUnits.length;
            const semanticInventoryWork = { ...emptySemanticInventoryWork() };
            const impactGapResolutionWork = { ...emptyResolutionWork() };
            const invalidationSchedule = retainedInvalidationScheduleV1(result.facts);
            if (invalidationSchedule === undefined) {
              throw new TypeError("successor invalidation schedule is unavailable");
            }
            const facts = retargetProjectFacts(result.facts, {
              assets: nextAssets,
              normalized: normalizedUpdate.normalized,
              semanticUnits: unitUpdate.units,
              changedSourcePaths: changed.sourcePaths,
              changedAssetPaths: changed.assetPaths,
              invalidationSchedule,
              semanticInventoryPaths: invalidationSchedule.map((item) => item.owner),
              observeSemanticInventory: (operation) => {
                semanticInventoryWork[operation] += 1;
              },
              observeImpactGaps: observeImpactGapAsResolution(
                observeResolutionWork(impactGapResolutionWork),
              ),
            });
            result = {
              facts,
              work: addSupplementalWork(result.work, {
                resolution: impactGapResolutionWork,
                semanticInventories: semanticInventoryWork,
                normalizedLeavesRead: normalizedUpdate.leavesRead,
                normalizedLeavesWritten: normalizedUpdate.leavesWritten,
                normalizedTreeNodesRead: normalizedUpdate.treeNodesRead,
                normalizedTreeNodesWritten: normalizedUpdate.treeNodesWritten,
              }),
            };
          }
          // Derived from a tip, the facts become relative to the accepted revision (record pass).
          const derived = result.facts;
          const recordChanged =
            tip === undefined
              ? changed
              : Object.freeze({
                  sourcePaths: Object.freeze(recordChange.mutations.map((row) => row.path)),
                  assetPaths: projectedAssetPaths,
                });
          if (tip !== undefined) {
            const recordResolutionWork = { ...emptyResolutionWork() };
            result = {
              facts: endpointSuccessorFactsV1(
                h2.facts,
                derived,
                recordChanged.sourcePaths,
                recordChanged.assetPaths,
                derivationContext,
                observeResolutionWork(recordResolutionWork),
              ),
              work: addSupplementalWork(result.work, { resolution: recordResolutionWork }),
            };
          }
          return {
            kind: "derived" as const,
            changed: recordChanged,
            derivation: Object.freeze({
              predecessor,
              changed,
              affectedPaths: derived.impact.affectedPaths,
              workItems: retainedInvalidationScheduleV1(derived),
            }),
            sourceUpdate,
            nextAssets,
            result,
            reusedFactCount,
            parsedSemanticSourceUnits,
          };
        };
        let candidate = await deriveCandidate(sourceChange).catch(async (error: unknown) => {
          const repairs = failureCause(error);
          if (!autoRepair || !(repairs instanceof AuthoringRepairsRequiredV1)) throw error;
          // Normalization of the agent's bytes succeeded and
          // recorded repairs or reprints. Edit only the repaired spans and
          // replace each reprinted file whole, then derive once more through
          // the same successor selection from the accepted basis.
          attemptedWork = mergeColdDerivationWork(
            attemptedWork,
            asWarm(failureWork(error, warmWork())),
          );
          const candidateBytes = new Map(
            sourceChange.mutations.map((row) => [row.path, row] as const),
          );
          const repaired = new Map<string, AuthoringRewrittenSourceV1>(
            authoringRepairedSourceV1(
              repairs.rewrites.filter((row) => !repairs.reprinted.has(row.path)),
              (path) => {
                const mutation = candidateBytes.get(path);
                if (mutation !== undefined)
                  return mutation.after?.kind === "module" ? mutation.after.bytes : undefined;
                const prior = lookupContentIndex(retainedIndexes.source, path, () => {});
                return prior?.kind === "module" ? prior.readBytes() : undefined;
              },
            ),
          );
          const journaled = new Set(repairs.rewrites.map((row) => row.path));
          for (const [path, printed] of repairs.reprinted) {
            // A reprinted path is a module of the change, or an accepted module
            // the rewrite journal names (a repair outside the change).
            const inChange = candidateBytes.get(path);
            if (
              inChange === undefined
                ? !journaled.has(path) ||
                  lookupContentIndex(retainedIndexes.source, path, () => {})?.kind !== "module"
                : inChange.after?.kind !== "module"
            ) {
              throw new TypeError(`auto-reprint names ${JSON.stringify(path)} outside the change`);
            }
            repaired.set(path, Object.freeze({ bytes: UTF8.encode(printed.text), edits: null }));
            reprinted.set(path, printed);
          }
          rewrittenPaths = Object.freeze([...repaired.keys()].sort(canonicalBytewiseCompare));
          agentRewrites = repaired;
          attemptedWork = addSupplementalWork(attemptedWork, { parsedSourceUnits: repaired.size });
          sourceChange = admitSourceChange(
            Object.freeze({
              revision: 1 as const,
              fromSourceManifestId: sourceChange.fromSourceManifestId,
              mutations: Object.freeze(
                [...new Set([...candidateBytes.keys(), ...repaired.keys()])]
                  .sort(canonicalBytewiseCompare)
                  .map((path) => {
                    const mutation = candidateBytes.get(path);
                    const edited = repaired.get(path);
                    if (edited === undefined) return mutation!;
                    if (mutation !== undefined) {
                      return Object.freeze({
                        ...mutation,
                        after: Object.freeze({ kind: "module" as const, bytes: edited.bytes }),
                      });
                    }
                    const prior = lookupContentIndex(retainedIndexes.source, path, () => {})!;
                    return Object.freeze({
                      path,
                      before: Object.freeze({
                        kind: "module" as const,
                        contentId: prior.contentId as `src1_b3:${string}`,
                        byteLength: prior.byteLength,
                      }),
                      after: Object.freeze({ kind: "module" as const, bytes: edited.bytes }),
                    });
                  }),
              ),
            }),
          );
          structuredOriginMaps = repairedOriginMapsV1(structuredOriginMaps, repaired);
          return { kind: "repaired" as const };
        });
        if (candidate.kind === "repaired") {
          const repairedUnchanged = normalizedNoop(sourceChange);
          if (repairedUnchanged !== undefined) return repairedUnchanged;
          candidate = await deriveCandidate(sourceChange).catch((error: unknown) => {
            const cause = failureCause(error);
            if (!(cause instanceof AuthoringRepairsRequiredV1)) throw error;
            throw new ColdDerivationFailure(
              authoringRepairsDivergedV1(cause),
              failureWork(error, warmWork()),
            );
          });
        }
        // A derivation from the tip that needs a cold derivation derives from the accepted
        // revision instead, whose own outcome production then takes.
        if (
          candidate.kind === "settled" &&
          tip !== undefined &&
          candidate.attempt.kind === "cold-required"
        ) {
          tip = undefined;
          basisOutcome = "cold-required";
          candidate = await deriveCandidate(sourceChange);
        }
        if (basisOutcome !== undefined) derivationBasis!.observe(basisOutcome);
        if (candidate.kind === "settled") return candidate.attempt;
        const { changed, derivation, reusedFactCount, parsedSemanticSourceUnits } = candidate;
        let { result } = candidate;
        if (reuseAssertEnabled()) assertScheduledUnitsV1(h2.facts, result.facts);
        // State retained per snapshot follows the derivation; transition outputs below read the
        // accepted revision and the record change.
        const markerInventoryWork = { ...emptySemanticInventoryWork() };
        retainCatalogInstanceMarkersV1(
          result.facts,
          derivation.predecessor,
          derivation.changed.sourcePaths,
          (operation) => {
            markerInventoryWork[operation] += 1;
          },
        );
        // Root and stray-manifest facts resolve through imports, so affected importers re-derive too.
        retainFileRouteInventoryV1(result.facts, derivation.predecessor, [
          ...derivation.changed.sourcePaths,
          ...derivation.affectedPaths,
        ]);
        retainServerOnlyModulesV1(
          result.facts,
          derivation.predecessor,
          derivation.changed.sourcePaths,
        );
        result = {
          ...result,
          work: addSupplementalWork(result.work, { semanticInventories: markerInventoryWork }),
        };
        // A reprint must not change the internal form it printed;
        // import statements are part of that form.
        for (const [path, printed] of reprinted) {
          const leaf = findSortedPath(result.facts.semanticUnits, path)?.normalizedLeaf;
          if (leaf?.kind !== "module" || leaf.nfId !== printed.nfId) {
            throw new TypeError(
              `auto-reprint of ${JSON.stringify(path)} changed its internal form`,
            );
          }
        }
        const retainedIndexWork = { ...emptyContentIndexWork() };
        let nativeContent: ColdPreparedRevision["nativeContent"];
        try {
          retainContentIndexes(
            result.facts,
            derivation.predecessor,
            [...derivation.changed.sourcePaths, ...derivation.changed.assetPaths],
            (key) => {
              retainedIndexWork[key] += 1;
            },
          );
          if (finalNative !== undefined) {
            const prospectiveIndexes = RETAINED_CONTENT_INDEXES.get(result.facts.semanticUnits);
            const capturedIndexes = retainedSavedWorkspaceContentIndexesV2(
              finalNative.workspaceRevision,
            );
            if (prospectiveIndexes === undefined || capturedIndexes === undefined) {
              throw new TypeError("native content correspondence indexes are unavailable");
            }
            retainedIndexWork.contentIndexComparisons += 2;
            nativeContent = Object.freeze({
              workspace: Object.freeze({ ...finalNative.workspaceRevision.ref }),
              disposition:
                prospectiveIndexes.source?.id === capturedIndexes.source?.id &&
                prospectiveIndexes.assets?.id === capturedIndexes.assets?.id
                  ? ("exact-captured" as const)
                  : ("install-required" as const),
            });
          }
        } finally {
          attemptedWork = addSupplementalWork(attemptedWork, {
            contentProjection: { ...warmWork().contentProjection, ...retainedIndexWork },
          });
        }
        const incremental = incrementalWorkReport(
          result.work,
          derivation.changed.sourcePaths,
          derivation.changed.assetPaths,
          reusedFactCount,
          parsedSemanticSourceUnits,
        );
        let successorWork = mergeColdDerivationWork(attemptedWork, incremental);
        completedWork = successorWork;
        if (signal.aborted) return { kind: "cancelled", work: successorWork };
        const diagnosticInventory = RETAINED_SEMANTIC_INVENTORIES.get(result.facts)?.diagnostics;
        if (diagnosticInventory === undefined) {
          throw new TypeError("retained diagnostic inventory is unavailable");
        }
        const blockingDiagnostics = result.facts.impact.affectedPaths
          .flatMap((path) => lookupSemanticInventoryOwnerV1(diagnosticInventory, path)?.rows ?? [])
          .filter((row) => row.code !== "KST_UNRESOLVED_IMPORT");
        const blockingHead = blockingDiagnostics[0];
        if (blockingHead !== undefined) {
          return {
            kind: "refused",
            diagnostics: agentPositionedDiagnosticsV1(
              [blockingHead, ...blockingDiagnostics.slice(1)] as const,
              agentRewrites,
            ),
            work: successorWork,
          };
        }
        const assetChange = assetDelta(h2.facts, result.facts, changed.assetPaths);
        const occurrenceRequest = measureSourceView(
          (counts) => {
            successorWork = addSupplementalWork(successorWork, {
              contentProjection: { ...warmWork().contentProjection, ...counts },
            });
            completedWork = successorWork;
          },
          () =>
            prospectiveAcceptedOccurrenceRequestV2({
              revision: 2,
              kind: "successor",
              from: {
                head: accepted.head,
                acceptedRevisionId: accepted.acceptedRevisionId,
              },
              sourceDelta: sourceChange,
              assetDelta: assetChange,
              normalizedProjectRevisionId:
                result.facts.normalized.revision.normalizedProjectRevisionId,
              headProjectId: result.facts.normalized.revision.normalizedProjectRevisionId,
            }),
        );
        if (!sameAccepted(provider.accepted(), accepted))
          return { kind: "stale", work: successorWork };
        if (signal.aborted) return { kind: "cancelled", work: successorWork };
        const nextHead = Object.freeze({
          ...accepted.head,
          seq: accepted.head.seq + 1,
          projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
        });
        // The site preparation below derives these same rosters again from its memo.
        const rosters = workTimed("gate.prepare.fact-derivation.rosters", () => {
          // A streamed entry builds its roster from its tip's (the change since the tip), any
          // other entry from the accepted revision's; either predecessor only lends kept parts.
          const tipRoster =
            derivation.predecessor === h2.facts
              ? undefined
              : retainedFactAuthoredSiteRosterV1(derivation.predecessor.derived);
          if (tipRoster === undefined)
            retainSuccessorRosterV1(
              h2.facts,
              result.facts,
              () => factAuthoredSiteRosterV1(h2.facts.derived, accepted.head),
              nextHead,
              changed,
            );
          else
            retainSuccessorRosterV1(
              derivation.predecessor,
              result.facts,
              () => tipRoster,
              nextHead,
              derivation.changed,
            );
          return directAuthoredSiteRostersV2({
            previous: h2.facts.derived,
            next: result.facts.derived,
            previousHead: accepted.head,
            nextHead,
          });
        });
        const declarationTransition = workTimed(
          "gate.prepare.fact-derivation.declaration-transition",
          () =>
            declarationTransitionV2(
              h2,
              result.facts,
              changed.sourcePaths,
              { previous: rosters.previousRoster, next: rosters.nextRoster },
              ownedChange?.correspondence,
            ),
        );
        successorWork = addSupplementalWork(successorWork, {
          correspondenceInventoryUnitsScanned: declarationTransition.inventoryUnitsScanned,
        });
        completedWork = successorWork;
        // The nodes the fill's NF operations kept: accepted correspondence takes them, and an
        // interpreted successor pairs them with the rosters for its state relation
        // (`AuthoredSiteOperationPairV1`).
        const moduleNfId = (facts: ColdFactSnapshot) => (path: string) => {
          const leaf = findSortedPath(facts.semanticUnits, path)?.normalizedLeaf;
          return leaf?.kind === "module" ? leaf.nfId : undefined;
        };
        const keptNodes = savedKeptNodesV1(
          templateFill?.keptNodes,
          moduleNfId(h2.facts),
          moduleNfId(result.facts),
        );
        const authoredSiteInput = {
          previous: h2.facts.derived,
          next: result.facts.derived,
          previousHead: accepted.head,
          nextHead,
          declarations: declarationTransition.rows,
          declarationCandidates: declarationTransition.candidates,
          ...(keptNodes === undefined ? {} : { keptNodes }),
        };
        let authoredSites: PreparedAuthoredSiteTransitionV2;
        const correspondenceStart = workStart();
        try {
          authoredSites =
            finalNative === undefined
              ? await prepareStructuredAuthoredSiteCorrespondenceV2({
                  ...authoredSiteInput,
                  previousSource: h2.facts.source,
                  nextSource: result.facts.source,
                  authenticatedOriginMaps: structuredOriginMaps,
                })
              : await prepareDirectAuthoredSiteCorrespondenceV2({
                  ...authoredSiteInput,
                  carriedModulePaths: carriedProjectSourcePathsV1(
                    h2.facts.source,
                    result.facts.source,
                  ),
                });
        } finally {
          workEnd("gate.prepare.fact-derivation.correspondence", correspondenceStart);
        }
        const catalogEvidence =
          templateFill?.catalogEvidence === undefined
            ? undefined
            : (() => {
                const sources = (facts: ColdFactSnapshot) =>
                  facts.source.source.files
                    .filter((file) => file.kind === "module")
                    .map((file) => ({
                      path: file.path,
                      source: new TextDecoder("utf-8", { fatal: true }).decode(file.bytes),
                    }));
                const previous = sources(h2.facts);
                const next = sources(result.facts);
                const relation = bindCatalogSourceEvidenceV1({
                  claim: templateFill.catalogEvidence!,
                  previous,
                  next,
                  previousSourceId: hashCanonicalId(
                    "b3:",
                    new TextEncoder().encode(JSON.stringify(previous)),
                  ),
                  nextSourceId: hashCanonicalId(
                    "b3:",
                    new TextEncoder().encode(JSON.stringify(next)),
                  ),
                });
                return Object.freeze({
                  relation,
                  previousRevisionId: h2.facts.normalized.revision.normalizedProjectRevisionId,
                  nextRevisionId: result.facts.normalized.revision.normalizedProjectRevisionId,
                });
              })();
        // Evidence beyond the bytes changes the successor, so it names another change: the same
        // bytes written by hand carry none.
        const preparedInput =
          (catalogEvidence === undefined && keptNodes === undefined) ||
          input.kind !== "project-change"
            ? input
            : Object.freeze({
                ...input,
                changeId: hashCanonicalId(
                  "b3:",
                  new TextEncoder().encode(
                    JSON.stringify(
                      keptNodes === undefined
                        ? [input.changeId, catalogEvidence!.relation]
                        : [input.changeId, catalogEvidence?.relation ?? null, keptNodes],
                    ),
                  ),
                ),
              });
        const prepared = Object.freeze({
          input: preparedInput,
          ...(catalogEvidence === undefined ? {} : { catalogEvidence }),
          derivationContextId: derivationContext.id,
          admissionConfiguration: derivationContext.admissionConfiguration,
          occurrenceRequest,
          facts: result.facts,
          ...(nativeContent === undefined ? {} : { nativeContent }),
          correspondence: Object.freeze({
            kind: "successor" as const,
            value: authoredSites.correspondence,
          }),
          authoredSites,
          ...(rewrittenPaths.length === 0 ? {} : { rewrittenPaths }),
        });
        if (retainedNativeCandidateAuthority !== undefined) {
          candidateNativeAuthority.set(prepared, retainedNativeCandidateAuthority);
        }
        if (agentRewrites !== undefined) PREPARED_AGENT_REWRITES.set(prepared, agentRewrites);
        acquirePrepared(prepared);
        return {
          kind: "prepared",
          mode: "warm",
          prepared,
          work: successorWork,
          ...(tip === undefined || derivation.workItems === undefined
            ? {}
            : {
                derivation: Object.freeze({
                  workItems: derivation.workItems,
                  changedPaths: Object.freeze(
                    [...derivation.changed.sourcePaths, ...derivation.changed.assetPaths].sort(
                      canonicalBytewiseCompare,
                    ),
                  ),
                  affectedPaths: derivation.affectedPaths,
                }),
              }),
        };
      } catch (error) {
        const actualWork = failureWork(error, emptyWork);
        const reportedWork =
          completedWork ??
          (request.kind === "project-opening"
            ? mergeColdDerivationWork(attemptedWork, actualWork)
            : error instanceof ColdDerivationFailure
              ? mergeColdDerivationWork(attemptedWork, asWarm(actualWork))
              : attemptedWork);
        if (signal.aborted || abortError(failureCause(error)))
          return { kind: "cancelled", work: reportedWork };
        return {
          kind: "refused",
          diagnostics: agentPositionedDiagnosticsV1(
            [errorDiagnostic(error)] as const,
            agentRewrites,
          ),
          work: reportedWork,
        };
      }
    },
  };
  const frozen = Object.freeze(preparer);
  DECODED_ANALYSIS_CACHE_STATUS.set(frozen, () => {
    settleRetention();
    return Object.freeze({
      budgetBytes: analysisCache.status().budgetBytes,
      retainedBytes: analysisCache.status().retainedBytes,
      rawBytes: analysisCache.status().rawBytes,
      decodedBytes: analysisCache.status().decodedBytes,
      pinnedEntries: analysisCache.status().pinnedEntries,
      entries: decodedEntries.size,
      evictions: decodedEvictions,
    });
  });
  PREPARER_ANALYSIS_CACHE.set(frozen, analysisCache);
  return frozen;
}
