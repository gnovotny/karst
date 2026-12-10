import type { AuthoredSiteRosterRow } from "@karst/atlas";
import type {
  ProjectCallableAnalysis,
  ProjectCallableClosure,
  ProjectCallableRoot,
} from "@karst/nf-effects";
import {
  declaringExportPathV1,
  defaultImportMismatchDetailV1,
  exportedNamesV1,
  NormalizeError,
  type NativeFactsViewV1,
  type NativeRouteProjectionV1,
  type NativeRouteRoutingInputV1,
  type NormFile,
  type NormProject,
  type ProjectSource,
} from "@karst/nf-transform";
import {
  DEFAULT_EXPORT_NAME,
  defaultExportLocalNameV1,
  importTargetOf,
  importTargetSpecifier,
  moduleStatements,
  resolveProjectSpecifier,
} from "@karst/nf-core";
import { ImportDecl } from "@karst/nf-core/nodes";
import type { DeclIndex } from "@karst/nf-core";

import {
  nativeServerFunctionPlanV1,
  planNativeServerReferences,
  projectNativeServerReferences,
  refuseCrossModuleQuerySourcesV1,
  refuseUnboundServerFunctionValuesV1,
  type NativeServerReferenceProjection,
} from "./native-server-references.js";
import {
  projectNativeRouterActions,
  type NativeRouterActionProjection,
} from "./native-router-actions.js";
import { deriveNativeRouterActionCensus } from "./native-router-action-census.js";
import { refuseNativeRouterActionPendingFlagsV1 } from "./native-router-action-pending-flag.js";
import {
  deriveNativeOptimisticCandidatesV1,
  type NativeOptimisticSourceTargetsV1,
} from "./native-optimistic-template-census.js";
import {
  attachOptimisticMappingsToCompileWitness,
  deriveNativeSolidDataCompileWitness,
  nativeWitnessSourcesV1,
  rebindNativeSolidDataCompileWitnessV1,
  restoreNativeSolidDataCompileWitnessV1,
  storedNativeSolidDataCompileWitnessV1,
  type NativeRouterQueryCensus,
  type NativeSolidDataCompileWitness,
  type StoredNativeSolidDataCompileWitnessV1,
} from "./native-router-query-census.js";
import {
  prepareUiPlacementV1,
  restoreUiPlacementV1,
  uiPlacementOriginV1,
  type PreparedUiPlacementV1,
} from "./ui-placement-projection.js";
import {
  projectNativeRouterQueryReferences,
  type NativeRouterQueryReferenceProjection,
} from "./native-router-query-references.js";
import type { NativeRouterRenderEdgePartV1 } from "./native-router-tree.js";
import type { DerivedProject } from "./project-derive.js";
import {
  decodeServerAnalysisFrameGraphV1,
  encodeServerAnalysisFrameGraphV1,
} from "./server-analysis-frame-codec.js";
import type { ServerAnalysisFrameV1 } from "./server-analysis-retention.js";
import { admitServerOperationArtifactRows } from "./server-operation-artifact.js";
import {
  deriveServerOperations,
  mergeServerOperationDerivationRostersV1,
  restoreServerOperationDerivationV1,
  storedServerOperationDerivationV1,
  type ArtifactPins,
  type ServerOperationArtifactRow,
  type StoredServerOperationDerivationV1,
} from "./server-operation-derive.js";

/** An export that names a project declaration or a site in one. */
const isDeclarationTarget = (kind: string): boolean => kind === "decl" || kind === "site";

/** The first re-export of `file` whose name no module declares, which cold normalization retains. */
function unresolvedReExportV1(
  file: NormFile,
  view: Pick<NativeFactsViewV1, "moduleAt">,
  projectPaths: Pick<ReadonlySet<string>, "has">,
): { readonly imported: string; readonly specifier: string } | undefined {
  for (const node of moduleStatements(file.nf)) {
    // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
    if (!ImportDecl.is(node) || node.exported !== true) continue;
    const target = importTargetOf(node)!;
    if (target.kind === "package") continue;
    for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
      const imported = ImportDecl.bindingImported(node, index);
      if (
        target.kind === "unresolved" ||
        declaringExportPathV1(target.target, imported, (path) => view.moduleAt(path)) === null
      )
        return { imported, specifier: importTargetSpecifier(target, file.path, projectPaths) };
    }
  }
  return undefined;
}

/** Whether `file` retains what `refuseUnresolvedProjectImportV1` refuses. */
export function retainsUnresolvedProjectImportV1(
  file: NormFile,
  view: Pick<NativeFactsViewV1, "moduleAt">,
  projectPaths: Pick<ReadonlySet<string>, "has">,
): boolean {
  return (
    file.unresolvedProjectImports?.[0] !== undefined ||
    unresolvedReExportV1(file, view, projectPaths) !== undefined
  );
}

/** Refuse a candidate's retained unresolved binding or re-export before executable consumers join it. */
export function refuseUnresolvedProjectImportV1(
  file: NormFile,
  view: NativeFactsViewV1,
  projectPaths: Pick<ReadonlySet<string>, "has">,
): void {
  const binding = file.unresolvedProjectImports?.[0];
  const missing = binding ?? unresolvedReExportV1(file, view, projectPaths);
  if (missing === undefined) return;
  const specifier = missing.specifier;
  const target = resolveProjectSpecifier(file.path, specifier, projectPaths);
  const targetModule = target.kind === "resolved" ? view.moduleAt(target.path) : undefined;
  // A module's default declaration is a candidate under `default`, as normalization offers it.
  const candidates =
    target.kind === "resolved" && targetModule !== undefined
      ? [
          ...new Set(
            exportedNamesV1(targetModule).filter((name) =>
              name === DEFAULT_EXPORT_NAME
                ? defaultExportLocalNameV1(targetModule) !== undefined
                : isDeclarationTarget(view.exportTarget(target.path, name).kind),
            ),
          ),
        ].sort()
      : [];
  const detail =
    target.kind !== "resolved"
      ? `module ${JSON.stringify(specifier)} imported by ${file.path} does not resolve to a project module (${target.kind})`
      : binding === undefined
        ? `re-export ${JSON.stringify(missing.imported)} from ${JSON.stringify(specifier)} in ${file.path} does not resolve to an exported declaration`
        : (defaultImportMismatchDetailV1(binding, targetModule) ??
          `import ${JSON.stringify(binding.imported)} from ${JSON.stringify(specifier)} in ${file.path} does not name an exported declaration in ${target.path}`);
  throw Object.assign(
    new NormalizeError("KST_UNRESOLVED_IMPORT", detail, {
      id: "fix-import",
      params: {
        name: missing.imported,
        candidateFile: file.path,
        specifier,
        reason:
          target.kind === "resolved"
            ? "missing-export"
            : target.kind === "missing"
              ? "missing-module"
              : target.kind,
        ...(target.kind === "resolved" ? { targetFile: target.path } : {}),
        candidates: candidates.slice(0, 40),
        ...(candidates.length > 40 ? { omittedCandidates: candidates.length - 40 } : {}),
      },
    }),
    { file: file.path },
  );
}

export interface ProjectExecutableProjectionV1 {
  readonly serverOperations: readonly ServerOperationArtifactRow[];
  readonly serverCallableAnalysis: ProjectCallableAnalysis;
  readonly nativeServerReferences: NativeServerReferenceProjection;
  readonly nativeRouterQueryReferences: NativeRouterQueryReferenceProjection;
  readonly nativeRouterQueryCallables: readonly ServerOperationArtifactRow[];
  readonly nativeRouterQueries: NativeRouterQueryCensus;
  readonly nativeSolidDataCompileWitness: NativeSolidDataCompileWitness;
  readonly nativeRouterActions: NativeRouterActionProjection;
  readonly uiPlacement?: PreparedUiPlacementV1;
  readonly optimisticTargets: readonly NativeOptimisticSourceTargetsV1[];
}

const AUTHENTIC_PROJECT_EXECUTABLE_PROJECTIONS_V1 = new WeakSet<ProjectExecutableProjectionV1>();

export function isAuthenticProjectExecutableProjectionV1(
  projection: ProjectExecutableProjectionV1,
): boolean {
  return AUTHENTIC_PROJECT_EXECUTABLE_PROJECTIONS_V1.has(projection);
}

/**
 * The restart snapshot's server-analysis frame: the complete projection, every derivation fact its
 * values hold beside them, and the parts a warm edit reuses that it cannot rebuild from them.
 */
interface StoredServerAnalysisFrameV1 {
  /** The inputs the frame was derived from; a frame of others is not used. */
  readonly normalizedProjectRevisionId: string;
  readonly pins: ArtifactPins;
  readonly projection: Omit<ProjectExecutableProjectionV1, "nativeSolidDataCompileWitness">;
  readonly witness: StoredNativeSolidDataCompileWitnessV1;
  readonly derivation: StoredServerOperationDerivationV1;
  readonly renderEdges: readonly (readonly [path: string, part: NativeRouterRenderEdgePartV1])[];
  /** UI placement's component analyses (`uiPlacementOriginV1`), with `projection.uiPlacement`. */
  readonly uiAnalyses?: ReadonlyMap<string, unknown>;
}

export type { StoredServerAnalysisFrameV1 };

/**
 * A stored shape's keys, true when required. Typed over the shape, so a new field does not compile
 * until it is listed here, which is the point to bump the snapshot epoch.
 */
type FrameKeysV1<T> = Readonly<Record<keyof T & string, boolean>>;

function requireFrameKeysV1<T extends object>(value: T, keys: FrameKeysV1<T>): void {
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(keys, key)) throw new TypeError(`a stored frame has an unknown ${key}`);
  }
  for (const [key, required] of Object.entries(keys)) {
    if (required && !Object.hasOwn(value, key)) throw new TypeError(`a stored frame lacks ${key}`);
  }
}

/**
 * The frame's aggregates, its closures and its operation rows are closed: a frame whose keys differ
 * from the current code's is rejected, not restored with a field a later edit reads as undefined.
 */
function requireStoredFrameShapeV1(stored: StoredServerAnalysisFrameV1): void {
  requireFrameKeysV1<StoredServerAnalysisFrameV1>(stored, {
    normalizedProjectRevisionId: true,
    pins: true,
    projection: true,
    witness: true,
    derivation: true,
    renderEdges: true,
    uiAnalyses: false,
  });
  requireFrameKeysV1<ArtifactPins>(stored.pins, { programId: true, activationId: true });
  const { projection, witness, derivation } = stored;
  requireFrameKeysV1<StoredServerAnalysisFrameV1["projection"]>(projection, {
    serverOperations: true,
    serverCallableAnalysis: true,
    nativeServerReferences: true,
    nativeRouterQueryReferences: true,
    nativeRouterQueryCallables: true,
    nativeRouterQueries: true,
    nativeRouterActions: true,
    uiPlacement: false,
    optimisticTargets: true,
  });
  requireFrameKeysV1<NativeServerReferenceProjection>(projection.nativeServerReferences, {
    pins: true,
    references: true,
    bindings: true,
    occurrences: true,
  });
  requireFrameKeysV1<NativeRouterQueryReferenceProjection>(projection.nativeRouterQueryReferences, {
    serverReferences: true,
    sourceAuthorities: true,
  });
  requireFrameKeysV1<NativeRouterQueryCensus>(projection.nativeRouterQueries, {
    queries: true,
    sources: true,
    bindings: true,
    uses: true,
  });
  requireFrameKeysV1<NativeRouterActionProjection>(projection.nativeRouterActions, {
    actions: true,
    roots: true,
    emission: true,
  });
  if (projection.uiPlacement !== undefined) {
    requireFrameKeysV1<PreparedUiPlacementV1>(projection.uiPlacement, {
      revision: true,
      declarations: true,
      crossings: true,
      revealCandidates: true,
      authoredRegions: true,
      router: true,
    });
  }
  requireFrameKeysV1<StoredNativeSolidDataCompileWitnessV1>(witness, {
    fields: true,
    optimisticMappings: true,
    optimisticReadPaths: true,
  });
  requireFrameKeysV1<StoredNativeSolidDataCompileWitnessV1["fields"]>(witness.fields, {
    readPaths: true,
    canonicalProjectCorrespondence: true,
    compileProjectCorrespondence: true,
    project: true,
    serverReferences: true,
    serverOperations: true,
    sourceAuthorities: true,
    pins: true,
    census: true,
    routePreloadQueries: true,
    actionRoots: true,
    actionUses: true,
    actionEmission: true,
    routing: true,
    routeProjection: true,
  });
  requireFrameKeysV1<StoredServerOperationDerivationV1>(derivation, {
    analyses: true,
    rows: true,
    rowByClosure: true,
    inline: true,
    commitModes: true,
  });
  for (const [row] of derivation.rows) {
    requireFrameKeysV1<ServerOperationArtifactRow>(row, {
      declarationId: true,
      callableId: true,
      operationVersion: true,
      capabilityImports: true,
      contract: true,
      projection: true,
    });
  }
  requireFrameKeysV1<ProjectCallableAnalysis>(projection.serverCallableAnalysis, {
    closures: true,
    storeSummaries: false,
    stores: false,
  });
  const closures = [
    ...projection.serverCallableAnalysis.closures,
    ...derivation.inline.map(([, closure]) => closure),
  ];
  for (const closure of closures) {
    requireFrameKeysV1<ProjectCallableClosure>(closure, {
      root: true,
      declarationId: true,
      runtimeIdentity: true,
      effects: true,
      envelope: true,
      reachedDeclarations: true,
      reachedStatements: false,
      capabilityImports: true,
      tableImports: true,
      drizzleOperatorImports: true,
      moduleStateReads: false,
      collectionReads: false,
    });
  }
}

/** The names under which a frame's graph refers to the snapshot's own objects. */
function frameBoundObjectsV1(
  normalizedProject: NormProject,
  routing: NativeRouteRoutingInputV1,
  routes: NativeRouteProjectionV1,
): readonly (readonly [string, object])[] {
  return [
    ["normalized-project", normalizedProject],
    ["routing", routing],
    ["routes", routes],
  ];
}

/** Encode a complete projection for the restart snapshot; a value it cannot hold throws. */
export function encodeServerAnalysisFrameV1(
  input: Readonly<{
    projection: ProjectExecutableProjectionV1;
    normalizedProject: NormProject;
    normalizedProjectRevisionId: string;
    derivedProject: DerivedProject;
    pins: ArtifactPins;
    routing: NativeRouteRoutingInputV1;
    routes: NativeRouteProjectionV1;
    renderEdges: StoredServerAnalysisFrameV1["renderEdges"];
  }>,
): Uint8Array {
  const { nativeSolidDataCompileWitness: witness, ...projection } = input.projection;
  const stored: StoredServerAnalysisFrameV1 = {
    normalizedProjectRevisionId: input.normalizedProjectRevisionId,
    pins: input.pins,
    projection,
    witness: storedNativeSolidDataCompileWitnessV1(witness),
    derivation: storedServerOperationDerivationV1({
      project: input.derivedProject,
      pins: input.pins,
      serverOperations: input.projection.serverOperations,
      callableAnalysis: input.projection.serverCallableAnalysis,
    }),
    renderEdges: input.renderEdges,
    ...(input.projection.uiPlacement === undefined
      ? {}
      : { uiAnalyses: uiPlacementOriginV1(input.projection.uiPlacement).analyses }),
  };
  return encodeServerAnalysisFrameGraphV1(
    stored,
    new Map(
      frameBoundObjectsV1(input.normalizedProject, input.routing, input.routes).map(
        ([name, value]) => [value, name] as const,
      ),
    ),
  );
}

/**
 * The projection a stored frame holds, registered as derived. It replaces derivation only on a
 * restart restore of an accepted revision: the frame's identity checks here bind it to the
 * normalized revision and pins, the snapshot root binds it to the derivation context, and the
 * caller's guard compares the owners it produces with the accepted ones. A restart so skips this
 * module's refusals: they read only what the normalized revision and derivation context bind, and
 * the revision was accepted with them passing under `preparation-algorithm`, which the golden
 * refusal corpus ties to any change of what they refuse. Returns undefined for a frame of other
 * inputs; a malformed one or one of another shape throws.
 */
export function restoreServerAnalysisFrameV1(
  input: Readonly<{
    bytes: Uint8Array;
    normalizedProject: NormProject;
    normalizedProjectRevisionId: string;
    derivedProject: DerivedProject;
    view: NativeFactsViewV1;
    pins: ArtifactPins;
    routing: NativeRouteRoutingInputV1;
    routes: NativeRouteProjectionV1;
    enableUiPlacement: boolean;
    uiSiteRows: readonly AuthoredSiteRosterRow[];
  }>,
):
  | Readonly<{
      projection: ProjectExecutableProjectionV1;
      renderEdges: StoredServerAnalysisFrameV1["renderEdges"];
      closures: Iterable<ProjectCallableClosure>;
    }>
  | undefined {
  const stored = decodeServerAnalysisFrameGraphV1(
    input.bytes,
    new Map(frameBoundObjectsV1(input.normalizedProject, input.routing, input.routes)),
  ) as StoredServerAnalysisFrameV1;
  requireStoredFrameShapeV1(stored);
  const { uiPlacement } = stored.projection;
  if (
    stored.normalizedProjectRevisionId !== input.normalizedProjectRevisionId ||
    stored.pins.programId !== input.pins.programId ||
    stored.pins.activationId !== input.pins.activationId ||
    (uiPlacement !== undefined) !== input.enableUiPlacement
  ) {
    return undefined;
  }
  // Nothing is registered until the frame is whole: a rejected one leaves no retained analysis.
  if (uiPlacement !== undefined && stored.uiAnalyses === undefined) {
    throw new TypeError("a stored placement lacks its analyses");
  }
  const projection: ProjectExecutableProjectionV1 = Object.freeze({
    ...stored.projection,
    nativeSolidDataCompileWitness: restoreNativeSolidDataCompileWitnessV1(
      stored.witness,
      input.view,
    ),
  });
  restoreServerOperationDerivationV1({
    project: input.derivedProject,
    pins: input.pins,
    serverOperations: projection.serverOperations,
    nativeRouterQueryCallables: projection.nativeRouterQueryCallables,
    callableAnalysis: projection.serverCallableAnalysis,
    stored: stored.derivation,
  });
  if (uiPlacement !== undefined) {
    restoreUiPlacementV1(
      uiPlacement,
      input.uiSiteRows,
      stored.uiAnalyses as Parameters<typeof restoreUiPlacementV1>[2],
    );
  }
  AUTHENTIC_PROJECT_EXECUTABLE_PROJECTIONS_V1.add(projection);
  return Object.freeze({
    projection,
    renderEdges: stored.renderEdges,
    closures: [
      ...projection.serverCallableAnalysis.closures,
      ...stored.derivation.inline.map(([, closure]) => closure),
    ],
  });
}

/**
 * The modules `refuseCrossModuleQuerySourcesV1` checks: every module of `project`, or those of
 * `only`. A module outside `only` reads nothing an edit changed (an edited module's importers are
 * affected, transitively), so its predecessor verdict holds.
 */
function querySourceCheckPathsV1(
  project: NormProject,
  only: readonly string[] | undefined,
): readonly string[] {
  const paths = project.files.map((file) => file.path);
  if (only === undefined) return paths;
  const selected = new Set(only);
  return paths.filter((path) => selected.has(path));
}

/**
 * `previous`, a projection derived over `previousProject`, as a projection of `derivedProject`:
 * the same rows, closures and references, with its operation rosters and callable analysis
 * registered to `derivedProject` and its compile witness admitted over `normalizedProject`. Only
 * the server-analysis text cutoff calls it, for a project whose NF differs from `previousProject`
 * in nothing the analysis reads (`server-analysis-cutoff.ts`). `stored` is `previous`'s
 * derivation (`storedServerOperationDerivationV1`). The rosters and the analysis are new objects,
 * so `previous` keeps its own registrations.
 */
export async function rebindProjectExecutableProjectionV1(
  input: Readonly<{
    previous: ProjectExecutableProjectionV1;
    stored: StoredServerOperationDerivationV1;
    normalizedProject: NormProject;
    derivedProject: DerivedProject;
    view: NativeFactsViewV1;
    pins: ArtifactPins;
    routing: NativeRouteRoutingInputV1;
    routes: NativeRouteProjectionV1;
    /**
     * The modules whose KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION verdict can differ from the
     * predecessor's: an incremental preparation's affected paths. Absent: every module.
     */
    querySourceCheckPaths?: readonly string[];
  }>,
): Promise<ProjectExecutableProjectionV1> {
  const { previous } = input;
  if (!AUTHENTIC_PROJECT_EXECUTABLE_PROJECTIONS_V1.has(previous) || previous.uiPlacement) {
    throw new TypeError("only an addressed projection this module derived is rebound");
  }
  refuseCrossModuleQuerySourcesV1({
    view: input.view,
    paths: querySourceCheckPathsV1(input.normalizedProject, input.querySourceCheckPaths),
    files: () => input.normalizedProject.files,
  });
  const serverOperations = Object.freeze([...previous.serverOperations]);
  const nativeRouterQueryCallables = Object.freeze([...previous.nativeRouterQueryCallables]);
  const serverCallableAnalysis = Object.freeze({ ...previous.serverCallableAnalysis });
  restoreServerOperationDerivationV1({
    project: input.derivedProject,
    pins: input.pins,
    serverOperations,
    nativeRouterQueryCallables,
    callableAnalysis: serverCallableAnalysis,
    stored: input.stored,
  });
  const projection: ProjectExecutableProjectionV1 = Object.freeze({
    ...previous,
    serverOperations,
    nativeRouterQueryCallables,
    serverCallableAnalysis,
    nativeSolidDataCompileWitness: await rebindNativeSolidDataCompileWitnessV1(
      previous.nativeSolidDataCompileWitness,
      {
        project: input.normalizedProject,
        compileProject: compileProjectOfV1(input.derivedProject),
        view: input.view,
        routing: input.routing,
        routes: input.routes,
      },
    ),
  });
  AUTHENTIC_PROJECT_EXECUTABLE_PROJECTIONS_V1.add(projection);
  return projection;
}

/**
 * `previous`, a projection derived over an earlier project, as a projection of `derivedProject`:
 * its server operations, callable analysis, server references, query references and callables and
 * Router actions stay, with its operation rosters and callable analysis registered to
 * `derivedProject`; its position rows are derived again over the current project, in cold
 * derivation's order and with its refusals: the unresolved-import check (KST_UNRESOLVED_IMPORT), the action
 * census (KST_ACTION_TRANSFER_UNSUPPORTED) and its pending flags (KST_ACTION_PENDING_SIGNAL_UNSUPPORTED), the compile witness from the kept references,
 * operations and source authorities, the unbound server value check (KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE, KST_SERVER_MODULE_VALUE_READ_BY_CLIENT) and the optimistic
 * candidates. Only the server-analysis row cutoff calls it, for a project whose changed modules
 * hold no server code and change none of its rows but by position, and whose kept outputs name
 * nothing those modules replaced or positioned (`server-analysis-cutoff.ts`). `stored` is
 * `previous`'s derivation (`storedServerOperationDerivationV1`). The rosters and the analysis are
 * new objects, so `previous` keeps its own registrations.
 */
export async function rederiveProjectPositionRowsV1(
  input: Readonly<{
    previous: ProjectExecutableProjectionV1;
    stored: StoredServerOperationDerivationV1;
    sources: ProjectSource;
    normalizedProject: NormProject;
    derivedProject: DerivedProject;
    view: NativeFactsViewV1;
    pins: ArtifactPins;
    routing: NativeRouteRoutingInputV1;
    routes: NativeRouteProjectionV1;
    effectsAnalysis: boolean;
    /** The complete project, read by the unbound server value check (KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE, KST_SERVER_MODULE_VALUE_READ_BY_CLIENT) to refuse. */
    completeProject: () => {
      readonly files: readonly NormFile[];
      readonly declarationIndex: DeclIndex;
    };
    frame?: ServerAnalysisFrameV1;
    /**
     * The modules whose KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION verdict can differ from the
     * predecessor's: an incremental preparation's affected paths. Absent: every module.
     */
    querySourceCheckPaths?: readonly string[];
  }>,
): Promise<ProjectExecutableProjectionV1> {
  const { previous } = input;
  if (!AUTHENTIC_PROJECT_EXECUTABLE_PROJECTIONS_V1.has(previous) || previous.uiPlacement) {
    throw new TypeError("only an addressed projection this module derived is rebound");
  }
  const projectPaths = new Set(input.normalizedProject.files.map((file) => file.path));
  for (const file of input.normalizedProject.files) {
    if (input.view.moduleAt(file.path)?.id !== file.nf.id) {
      throw new TypeError(`native fact view does not read the current NF of ${file.path}`);
    }
  }
  for (const file of input.normalizedProject.files) {
    refuseUnresolvedProjectImportV1(file, input.view, projectPaths);
  }
  const witnessSources = nativeWitnessSourcesV1(input.sources);
  const actionCensus = await deriveNativeRouterActionCensus(
    { sources: witnessSources, view: input.view, project: input.normalizedProject },
    input.frame,
  );
  refuseNativeRouterActionPendingFlagsV1({
    census: actionCensus,
    view: input.view,
    files: input.normalizedProject.files,
    sources: witnessSources,
  });
  const serverOperations = Object.freeze([...previous.serverOperations]);
  const nativeRouterQueryCallables = Object.freeze([...previous.nativeRouterQueryCallables]);
  const serverCallableAnalysis = Object.freeze({ ...previous.serverCallableAnalysis });
  restoreServerOperationDerivationV1({
    project: input.derivedProject,
    pins: input.pins,
    serverOperations,
    nativeRouterQueryCallables,
    callableAnalysis: serverCallableAnalysis,
    stored: input.stored,
  });
  refuseCrossModuleQuerySourcesV1({
    view: input.view,
    paths: querySourceCheckPathsV1(input.normalizedProject, input.querySourceCheckPaths),
    files: () => input.normalizedProject.files,
  });
  const queryReferences = previous.nativeRouterQueryReferences;
  const nativeSolidDataCompileWitness = await deriveNativeSolidDataCompileWitness({
    sources: witnessSources,
    view: input.view,
    project: input.normalizedProject,
    compileProject: compileProjectOfV1(input.derivedProject),
    serverReferences: queryReferences.serverReferences,
    serverOperations: nativeRouterQueryCallables,
    sourceAuthorities: queryReferences.sourceAuthorities,
    pins: input.pins,
    routing: input.routing,
    routes: input.routes,
    effectsAnalysis: input.effectsAnalysis,
    ...(input.frame === undefined ? {} : { frame: input.frame }),
  });
  refuseUnboundServerFunctionValuesV1({
    plan: nativeServerFunctionPlanV1(input.view, input.derivedProject),
    bindings: previous.nativeServerReferences.bindings,
    project: input.completeProject,
  });
  const optimisticCandidates = deriveNativeOptimisticCandidatesV1({
    view: input.view,
    project: input.normalizedProject,
    actionRoots: nativeSolidDataCompileWitness.actionRoots,
    actionProjections: previous.nativeRouterActions.roots,
    queryCensus: nativeSolidDataCompileWitness.census,
    queryAuthorities: queryReferences.sourceAuthorities,
    serverReferences: [
      ...previous.nativeServerReferences.references,
      ...queryReferences.serverReferences,
    ],
    serverOperations,
  });
  attachOptimisticMappingsToCompileWitness(
    nativeSolidDataCompileWitness,
    optimisticCandidates.mappings,
    optimisticCandidates.readPaths,
  );
  const projection: ProjectExecutableProjectionV1 = Object.freeze({
    ...previous,
    optimisticTargets: optimisticCandidates.targets,
    serverOperations,
    serverCallableAnalysis,
    nativeRouterQueryCallables,
    nativeRouterQueries: nativeSolidDataCompileWitness.census,
    nativeSolidDataCompileWitness,
  });
  AUTHENTIC_PROJECT_EXECUTABLE_PROJECTIONS_V1.add(projection);
  return projection;
}

/** The post-lowering client NF a compile witness authorizes: `project`'s module NF and imports. */
function compileProjectOfV1(project: DerivedProject): NormProject {
  return {
    files: project.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
    autofixCount: project.autofixCount,
    rewrites: project.rewrites,
    classDegrades: [],
  };
}

/**
 * Derive the complete executable authority attached to one current normalized
 * project. Cold project derivation and warm owner repair share this producer;
 * neither caller may restamp predecessor operation rows onto current facts.
 */
export async function projectExecutableProjectionV1(input: {
  readonly sources: ProjectSource;
  readonly normalizedProject: NormProject;
  readonly derivedProject: DerivedProject;
  /** The native-fact view over `normalizedProject`'s NF (a snapshot's `nativeFactsViewOfV1`). */
  readonly view: NativeFactsViewV1;
  readonly declarationIndex: DeclIndex;
  /**
   * The complete project's normalized files and declaration index when `normalizedProject` is an
   * addressed subset of `view`'s project; project-wide checks (KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE, KST_SERVER_MODULE_VALUE_READ_BY_CLIENT) read it only to refuse.
   */
  readonly completeProject?: () => {
    readonly files: readonly NormFile[];
    readonly declarationIndex: DeclIndex;
  };
  readonly pins: ArtifactPins;
  /** `data.database.commit`: the project default of a function without a directive. */
  readonly defaultCommit?: "autocommit" | undefined;
  /** `admission.effectsAnalysis`; false derives route authority without effects analysis. */
  readonly effectsAnalysis?: boolean;
  /** UI plan preparation runs only for an enabled server UI delivery path. */
  readonly enableUiPlacement?: boolean;
  /** A placement whose analyses this one reuses where the modules they read are unchanged. */
  readonly previousUiPlacement?: PreparedUiPlacementV1;
  /** The complete roster rows UI placement is prepared from; absent, placement derives them. */
  readonly uiSiteRows?: readonly AuthoredSiteRosterRow[];
  /** Modules the client compile omits; UI placement places none of their components. */
  readonly uiOmittedPaths?: readonly string[];
  /** One call per component render analysis or module initializer walk performed by UI placement. */
  readonly observeUi?: (kind: "analysis" | "module-walk", path: string) => void;
  /** Retained per-module server-analysis contributions; absent, every contribution is derived. */
  readonly frame?: ServerAnalysisFrameV1;
  /** The snapshot's routing and file-route inventory (`NO_ROUTE_DIRECTORY_V1` without one). */
  readonly routing: NativeRouteRoutingInputV1;
  /** The shared route projection of exactly `normalizedProject`'s modules under `routing`. */
  readonly routes: NativeRouteProjectionV1;
  /** HTTP handler functions of route files: analyzed server entry roots, never operations. */
  readonly httpRoots?: readonly ProjectCallableRoot[];
  /**
   * The modules whose KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION verdict can differ from the
   * predecessor's: an incremental preparation's affected paths. Absent: every module.
   */
  readonly querySourceCheckPaths?: readonly string[];
}): Promise<ProjectExecutableProjectionV1> {
  // Cold normalization retains unresolved imports for candidate checking.
  // Executable consumers require resolved bindings and run before the checker.
  const projectPaths = new Set(input.normalizedProject.files.map((file) => file.path));
  for (const file of input.normalizedProject.files) {
    if (input.view.moduleAt(file.path)?.id !== file.nf.id) {
      throw new TypeError(`native fact view does not read the current NF of ${file.path}`);
    }
  }
  for (const file of input.normalizedProject.files) {
    refuseUnresolvedProjectImportV1(file, input.view, projectPaths);
  }
  // Native action transfer owns the semantic meaning of managed callbacks.
  // Validate it before the generic callable analyzer so an unsupported
  // transfer keeps its stable KST_ACTION_TRANSFER_UNSUPPORTED diagnostic instead of being preempted by
  // a lower-level effect diagnostic inside the same authored callback. The
  // compile witness below receives the same frozen sources, facts and project,
  // so it reuses this census instead of deriving it again. A `createSignal` pending flag written
  // around a census call in one tick refuses here too (KST_ACTION_PENDING_SIGNAL_UNSUPPORTED).
  const witnessSources = nativeWitnessSourcesV1(input.sources);
  const actionCensus = await deriveNativeRouterActionCensus(
    {
      sources: witnessSources,
      view: input.view,
      project: input.normalizedProject,
    },
    input.frame,
  );
  refuseNativeRouterActionPendingFlagsV1({
    census: actionCensus,
    view: input.view,
    files: input.normalizedProject.files,
    sources: witnessSources,
  });
  refuseCrossModuleQuerySourcesV1({
    view: input.view,
    paths: querySourceCheckPathsV1(input.normalizedProject, input.querySourceCheckPaths),
    files: () => input.normalizedProject.files,
  });
  const nativePlan = planNativeServerReferences(input.view, input.derivedProject);
  const { serverOperations, nativeRouterQueryCallables, callableAnalysis } =
    await deriveServerOperations(
      input.derivedProject,
      input.declarationIndex,
      input.pins,
      input.httpRoots === undefined ? nativePlan : { ...nativePlan, httpRoots: input.httpRoots },
      input.frame,
      input.defaultCommit,
      input.effectsAnalysis ?? true,
    );
  admitServerOperationArtifactRows(serverOperations);
  const nativeServerReferences = await projectNativeServerReferences({
    plan: nativePlan,
    project: input.derivedProject,
    operations: serverOperations,
    pins: input.pins,
  });
  const nativeRouterQueryReferences = await projectNativeRouterQueryReferences({
    view: input.view,
    project: input.normalizedProject,
    operations: nativeRouterQueryCallables,
    pins: input.pins,
    sources: witnessSources,
  });
  const compileProject = compileProjectOfV1(input.derivedProject);
  const nativeSolidDataCompileWitness = await deriveNativeSolidDataCompileWitness({
    sources: witnessSources,
    view: input.view,
    project: input.normalizedProject,
    compileProject,
    serverReferences: nativeRouterQueryReferences.serverReferences,
    serverOperations: nativeRouterQueryCallables,
    sourceAuthorities: nativeRouterQueryReferences.sourceAuthorities,
    pins: input.pins,
    routing: input.routing,
    routes: input.routes,
    effectsAnalysis: input.effectsAnalysis ?? true,
    ...(input.frame === undefined ? {} : { frame: input.frame }),
  });
  const nativeRouterActionResult = await projectNativeRouterActions({
    view: input.view,
    project: input.normalizedProject,
    declarationIndex: input.declarationIndex,
    roots: nativeSolidDataCompileWitness.actionRoots,
    operations: serverOperations,
    pins: input.pins,
    t3a: nativeServerReferences,
  });
  refuseUnboundServerFunctionValuesV1({
    plan: nativePlan,
    bindings: nativeRouterActionResult.serverReferences.bindings,
    project:
      input.completeProject ??
      (() => ({
        files: input.normalizedProject.files,
        declarationIndex: input.declarationIndex,
      })),
  });
  const admittedExecutableOperations = mergeServerOperationDerivationRostersV1(
    serverOperations,
    nativeRouterQueryCallables,
  );
  admitServerOperationArtifactRows(admittedExecutableOperations);
  const optimisticCandidates = deriveNativeOptimisticCandidatesV1({
    view: input.view,
    project: input.normalizedProject,
    actionRoots: nativeSolidDataCompileWitness.actionRoots,
    actionProjections: nativeRouterActionResult.roots,
    queryCensus: nativeSolidDataCompileWitness.census,
    queryAuthorities: nativeRouterQueryReferences.sourceAuthorities,
    serverReferences: [
      ...nativeRouterActionResult.serverReferences.references,
      ...nativeRouterQueryReferences.serverReferences,
    ],
    serverOperations: admittedExecutableOperations,
  });
  attachOptimisticMappingsToCompileWitness(
    nativeSolidDataCompileWitness,
    optimisticCandidates.mappings,
    optimisticCandidates.readPaths,
  );
  const uiPlacement =
    input.enableUiPlacement !== true
      ? undefined
      : prepareUiPlacementV1(input.normalizedProject, {
          ...(input.uiSiteRows === undefined ? {} : { rows: input.uiSiteRows }),
          view: input.view,
          ...(input.previousUiPlacement === undefined
            ? {}
            : { previous: input.previousUiPlacement }),
          ...(input.routing.routing?.pages !== "files"
            ? {}
            : {
                filePageModules: (input.routing.inventory?.pages ?? []).map((page) => page.file),
              }),
          ...(input.uiOmittedPaths === undefined || input.uiOmittedPaths.length === 0
            ? {}
            : { omittedPaths: new Set(input.uiOmittedPaths) }),
          ...(input.observeUi === undefined
            ? {}
            : {
                observeAnalysis: (path: string) => input.observeUi!("analysis", path),
                observeModuleWalk: (path: string) => input.observeUi!("module-walk", path),
              }),
        });
  const projection = Object.freeze({
    ...(uiPlacement === undefined ? {} : { uiPlacement }),
    optimisticTargets: optimisticCandidates.targets,
    serverOperations: admittedExecutableOperations,
    serverCallableAnalysis: callableAnalysis,
    nativeServerReferences: nativeRouterActionResult.serverReferences,
    nativeRouterQueryReferences,
    nativeRouterQueryCallables,
    nativeRouterQueries: nativeSolidDataCompileWitness.census,
    nativeSolidDataCompileWitness,
    nativeRouterActions: Object.freeze({
      actions: nativeRouterActionResult.actions,
      roots: nativeRouterActionResult.roots,
      emission: nativeRouterActionResult.emission,
    }),
  });
  AUTHENTIC_PROJECT_EXECUTABLE_PROJECTIONS_V1.add(projection);
  return projection;
}
