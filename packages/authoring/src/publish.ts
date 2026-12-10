/**
 * Accepted checkpoint derived module → durable {@link VersionArtifact}.
 * Every artifact is native ESM or NF handlers with literal `residue: []`.
 */
import {
  analyzeLinkedModuleFacts,
  storedParameters,
  EffectsRejectError,
  projectImportKinds,
  linkedValueCalls,
  OPEN_AUTHORITY_CAPABILITY_IMPORTS,
  OPEN_AUTHORITY_EDGES,
  openAuthoritySignature,
  projectLinkedUnitEffects,
  sameLinkedUnitEffectsV1,
  type ExternalEffectSummary,
  type LinkedModuleEffectFacts,
  type LinkedModuleImport,
  type ProjectImportKinds,
  type RecordEffectsResult,
  type LinkedUnitEffectsResult,
  type LinkedUnitEffectsV1,
} from "@karst/nf-effects";
import {
  type PreparedNfRecord,
  type NfPreparedUnit,
  type NfUnitEffectsSourceV1,
  type QualifiedSharedNfExecution,
} from "@karst/nf-interpreter";
import type {
  CapabilityImport,
  DrizzleOperatorImport,
  Signature,
  TableImport,
} from "@karst/nf-effects";
import {
  authenticatedInlineServerFunctionSitesOf,
  entityStatementFromNorm,
  authenticatedAuthoredSourceOccurrencesOf,
  projectExportRowsV1,
  type ImportBinding,
  commitDirectiveOfFunctionV1,
  fileRouteHttpEntryIdV1,
  fileRouteHttpStructureVersionV1,
  type FileRouteHttpEntryStructureV1,
  type FileRouteHttpTableStructureV1,
  unitEnvironmentReadNamesV1,
} from "@karst/nf-transform";
import {
  AUTHOR_IMPORTABLE_NAMED_EXPORTS,
  RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER,
  RESERVED_CAPABILITY_PATH_BY_SPECIFIER,
  RESERVED_MODULE_NAMED_EXPORTS,
  isReservedCapabilitySpecifier,
  NODE_BUILTIN_IMPORTS_SETTING,
  NODE_BUILTIN_MODULE_NAMES,
} from "@karst/nf-transform/project";
import {
  isNamespaceBuilderName,
  isNamespaceRow,
  relaxedAmbientTable,
} from "@karst/nf-interpreter/evaluator";
import {
  DETERMINISTIC_STDLIB_GLOBAL_NAMES,
  IMPORT_META_ENV_ROW,
  RELAXED_PROFILE_ID,
  SERVER_ONLY_MARKER,
  isCanonicalProjectCssPath,
  projectPathSet,
  relativeSpecifier,
  resolveCssSpecifier,
  resolveSpecifier,
  exportedDeclarationLocalNameV1,
  moduleStatements,
  nodeAtPath,
  serverRoutePathOf,
} from "@karst/nf-core";
import {
  PUBLIC_ENVIRONMENT_GLOBAL,
  PUBLIC_ENVIRONMENT_READ,
} from "@karst/nf-core/public-environment";
import {
  declarationLocalNames,
  type DeclNode,
  type AdmissionConfigurationV1,
  effectsAnalysisEnabledV1,
  encodeToString,
  isServerModuleExport,
  serverClientElementDependencies,
  serverModuleExportCallable,
  serverModuleProjectionOmissions,
  unloadedServerStatements,
  type NfDiagnostic,
  type ServerModuleProjectionOmission,
  type NfExecutionProfile,
  type NfProjectEnvelope,
  type NfServerQueryRowV1,
  type NfServerRouteRowV1,
  type PartitionManifest,
} from "@karst/nf-core";
import type {
  EntityStatement,
  InterpreterProfile,
  LinkedBinding,
  NormalizedInlineServerFunctionSite,
  NormNode,
} from "@karst/nf-core";
import {
  FuncDecl,
  FunctionLike,
  Ident,
  ImportDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  Param,
  ParamList,
  PatternParam,
  RestElement,
  SideEffectImport,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";
import { COLLECTION_OPERATION_NAMES, collectionsNamedV1 } from "@karst/db";
import { canonicalBytewiseCompare, canonicalJsonText, hashCanonicalId } from "@karst/crypto";
import { workCount, workEnd, workStart } from "@karst/crypto/work";
import {
  collectionSchemaBindingExportName,
  emitCollectionSchemaModule,
  projectShape,
  type CollectionView,
  type EntityProjectionView,
} from "@karst/db/shape";
import { posix } from "node:path";
import { sameValueV1 } from "./same-value";
import { sourceDeclarations } from "./source-declarations.js";
import { nativeDirectiveFunctionId } from "@karst/server-operation/query/native-identity";

import {
  isClientModuleUrlOf,
  decodeUiArtifactV1,
  nativeSolidDataOperationsEntryBytesOf,
  encodeUiArtifactV1,
  type AdmittedNativeSolidDataOperationsArtifact,
  type NativeFileRoutePagesV1,
  type NativeServerReferenceRecord,
} from "@karst/atlas";
import { ClientAnalysisRestoreRejectedError } from "@karst/client-compiler/session-compile";
import {
  emittedUiOwnerPieceRowsV1,
  emittedUiPlanV1,
  type EmittedUiPlanV1,
} from "./ui-plan-emission";
import {
  hasNoServerCopy,
  RELEASE_PACKAGES_ONLY,
  SERVER_MODULE_PACKAGE_ROSTER,
  type BareImportRule,
} from "./server-module-packages";
import {
  admitPreviewArtifact,
  AUTHORED_ARGUMENT_PROJECTION_VERSION,
  AUTHORED_DRIZZLE_ORM_SPECIFIERS,
  BROWSER_MODULE_EMITTER_ABI,
  ModuleUnavailableError,
  NODE_ESM_INTRINSICS,
  retainIssuedServerRecord,
  serverModuleOutputPathOf,
  serverModuleRouteHandlerIdOf,
  SERVER_LOADED_KARST_ENTRIES,
  serverInterpreterEnvironmentModulePath,
  serverInterpreterHostBindings,
  serverInterpreterLibraryId,
} from "@karst/app-host/publication";
import type {
  AssetEntry,
  HttpEntryBindingV1,
  RouteEntry,
  ServerModuleReloadFactsV1,
  VersionArtifact,
} from "@karst/app-host/publication";
import type { EmittedModule } from "@karst/client-compiler";
import ts from "@typescript/typescript6";

import {
  projectEntityStatementsAtOwnerV1,
  projectCollectionStatementsV1,
  projectFileAtPathV1,
} from "./entity-statement";
import type { DerivedModule } from "./module";
import { normalizedSourceFileForDerivedV1, type DerivedProject } from "./project-derive";
import {
  projectServerContributorProjectionV1,
  retainServerContributorEmittedGraphV1,
} from "./project-server-contributor-projection.js";
import { PublishError } from "./publish-error";
import type { LinkedOwnerSelectionV1 } from "./project-owner-outputs.js";
import type { ServerAnalysisFrameV1 } from "./server-analysis-retention.js";
import {
  projectServerOperationArtifactRows,
  serverOperationArtifactPinsFieldV1,
  rebindServerOperationArtifactUiV1,
  retainServerArtifactEncodingPiecesV1,
  retainServerOperationContributorProjectionV1,
  retainServerOperationNativeSolidDataOperationsV1,
} from "./server-operation-artifact";
import {
  analyzeProjectServerCallables,
  serverCallableAnalysisAtPathV1,
  serverCommitTableV1,
  serverCallableAnalysisDerivationOriginV1,
  serverInlineCallableAnalysisV1,
  type ServerOperationArtifactRow,
} from "./server-operation-derive";
import { artifactFingerprint, encodedContractField } from "./artifact-fingerprint";
import { foreignImportsOf, OPEN_TIER_GRANTS } from "./foreign-imports";
import {
  analysisImportAuthoritiesOf,
  capabilityImportsOf,
  projectCollectionRosterV1,
} from "./analysis-import-authorities";
import { admittedCallableOccurrencesOf } from "./admitted-callable-occurrences.js";
import {
  browserInvocationContextModule,
  BrowserContextSourceError,
} from "./browser-invocation-context.js";
import {
  deriveServerPartitionPlan,
  ESM_PARTITION,
  LINKED_CALL_ABI,
  type CurrentRouteOwnership,
  type GateNfPlan,
  type InterpretedServerRowsOf,
  applicationServerBindingFactsOf,
  serverExternalBinding,
} from "./nf-partition";
import {
  interpretedSuccessorStageV1,
  prepareInterpretedProjectionV1,
  type InterpretedFactsPortV1,
  type InterpretedProjectionOutcomeV1,
  type InterpretedProjectionProducerV1,
  type CollectionReadsV1,
  type InterpretedUnitEffectsProducerV1,
} from "./interpreted-successor.js";
import { applicationInterpretedServerProducerV1 } from "./interpreted-successor-application.js";
import { resolutionOwnerInputsV1 } from "./semantic-invalidation-basis.js";
import {
  httpExecutorOfV1,
  interpretedHttpEntriesV1,
  applicationInterpretedModuleV1,
  applicationInterpretedSelectionV1,
} from "./application-interpreted-module.js";

/** Re-exported so every existing `PublishError` importer keeps one import path. */
export { PublishError } from "./publish-error";

/** Dark NF publication refusal. Carries gate diagnostics; never falls back to ESM. */
export class NfPublicationError extends Error {
  readonly code: string | undefined;
  readonly diagnostics: readonly NfDiagnostic[];
  constructor(diagnostics: readonly NfDiagnostic[]) {
    super(diagnostics.map((row) => `${row.code}/${row.reason}`).join("; "));
    this.name = "NfPublicationError";
    this.code = diagnostics[0]?.code;
    this.diagnostics = diagnostics;
  }
}

/**
 * Preview-asset key of an emitted module's own URL, a project (`/m/b3-…js`) or release
 * (`/m/r/b3-…js`) module URL of its hash.
 */
function moduleAssetPath(mod: Pick<EmittedModule, "url" | "hash">): string {
  if (!isClientModuleUrlOf(mod.url, mod.hash))
    throw publishFault(`client module URL ${JSON.stringify(mod.url)} differs from its hash`);
  return mod.url.slice(1);
}

/** Asset record for one emitted client module. Content is identity on `mod.hash`, its `contentId`. */
export function assetEntryFromClientModule(mod: EmittedModule): AssetEntry {
  const bytes = Buffer.from(mod.bytes);
  return {
    path: moduleAssetPath(mod),
    contentType: "text/javascript",
    bytesBase64: bytes.toString("base64"),
    contentId: mod.hash as `b3:${string}`,
    ...(mod.debugArtifacts === undefined || mod.debugArtifacts.length === 0
      ? {}
      : {
          clientDebugArtifacts: Object.freeze(
            mod.debugArtifacts.map(({ kind, url, hash }) =>
              Object.freeze({ kind, url, hash: hash as `b3:${string}` }),
            ),
          ),
        }),
  };
}

export function assetsFromEmit(modules: readonly EmittedModule[]): AssetEntry[] {
  return modules.map(assetEntryFromClientModule);
}

/**
 * `prior`, when it is the entry `assetEntryFromClientModule(mod)` would build: same id, same debug routes.
 * @internal Exported for its test.
 */
export function issuedClientModuleEntry(
  prior: AssetEntry | undefined,
  mod: EmittedModule,
): AssetEntry | undefined {
  if (
    prior === undefined ||
    prior.path !== moduleAssetPath(mod) ||
    prior.contentType !== "text/javascript"
  ) {
    return undefined;
  }
  const before = prior.clientDebugArtifacts ?? [];
  const after = mod.debugArtifacts ?? [];
  return before.length === after.length &&
    before.every(
      (row, index) =>
        row.kind === after[index]!.kind &&
        row.url === after[index]!.url &&
        row.hash === after[index]!.hash,
    )
    ? prior
    : undefined;
}

function uiAssets(
  base: readonly AssetEntry[] | undefined,
  uiPlan: EmittedUiPlanV1 | undefined,
  previousUiBytes?: Uint8Array,
): readonly AssetEntry[] | undefined {
  const previous =
    previousUiBytes === undefined
      ? new Set<string>()
      : new Set(
          decodeUiArtifactV1(previousUiBytes)
            .plan.modules.filter(
              (module) => module.side === "client" && module.entryKey.startsWith("assets/"),
            )
            .map((module) => module.entryKey.slice("assets/".length)),
        );
  const assets = (base ?? []).filter(
    (asset) =>
      !previous.has(asset.path) &&
      (uiPlan === undefined || !/^m\/(?:r\/)?b3-[a-f0-9]{32}\.js$/u.test(asset.path)),
  );
  // The predecessor artifact's UI module entries, which this process issued: a module whose path
  // (its content id) and debug descriptors are unchanged keeps its entry, so its bytes are neither
  // encoded nor hashed again.
  const issued = new Map(
    (base ?? []).filter((asset) => previous.has(asset.path)).map((asset) => [asset.path, asset]),
  );
  const byPath = new Map(assets.map((asset) => [asset.path, asset]));
  for (const module of uiPlan === undefined ? [] : emittedUiPlanV1(uiPlan).browserModules) {
    const asset =
      issuedClientModuleEntry(issued.get(moduleAssetPath(module)), module) ??
      assetEntryFromClientModule(module);
    const prior = byPath.get(asset.path);
    if (
      prior !== undefined &&
      (prior.contentId !== asset.contentId || prior.contentType !== asset.contentType)
    ) {
      throw publishFault(`UI browser module collides with asset ${JSON.stringify(asset.path)}`);
    }
    if (prior === undefined) {
      assets.push(asset);
      byPath.set(asset.path, asset);
    }
  }
  return assets.length === 0
    ? undefined
    : Object.freeze(assets.sort((a, b) => canonicalBytewiseCompare(a.path, b.path)));
}

/** The artifact's `assets` field, absent when there are none. */
function withAssets(assets: readonly AssetEntry[] | undefined): {
  readonly assets?: readonly AssetEntry[];
} {
  return assets === undefined ? {} : { assets };
}

/** Native ESM emitter identity. Changes to graph layout or source rewriting bump this. */
export const SERVER_MODULE_EMITTER_ABI = "server-module-emitter/6";

/**
 * The product's single server NF posture.  Publication derives this
 * value at the session boundary; callers cannot choose a weaker or ambient
 * execution profile for an admitted artifact. Activation and invocation fuel and allocation are
 * each 1,000,000; the fuel is about 55 ms of a plain loop on local `workerd`: an early coded stop
 * for runaway application code, not a cost cap. Activation is the whole server program's module
 * initialization, so it fits module-level setup such as a table of thousands of rows; its 1 s
 * deadline bounds the start's wall time. Programs keep their own budgets (`program-assembly.ts`).
 */
export const BOUNDED_SERVER_NF_PROFILE: NfExecutionProfile = Object.freeze({
  id: "bounded-nf/server-v1",
  interpreterAbi: "interpreter/1",
  workerEnvironmentAbi: "worker-environment/1",
  externalCallAbi: "linked-call/1",
  projection: "server",
  interpreterAmbientAuthority: "none",
  externalTargetTrust: "permissive-server-module",
  capabilityPolicyId: "policy/default",
  activationResources: Object.freeze({
    fuel: 1_000_000,
    allocation: 1_000_000,
    deadlineMs: 1_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  }),
  invocationResources: Object.freeze({
    fuel: 1_000_000,
    allocation: 1_000_000,
    deadlineMs: 5_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  }),
});

export { SERVER_MODULE_PACKAGE_ROSTER } from "./server-module-packages";
export type { BareImportRefusalV1, BareImportRule } from "./server-module-packages";

export interface BuildArtifactOptions {
  /** Selected by the authenticated host profile; absent preserves Node emission exactly. */
  readonly contextMode?: "node-async-local" | "explicit-browser";
  /**
   * The admission configuration's native authored Node builtin opt-in (KST_NODE_BUILTIN_IMPORT).
   * Absent refuses a bare builtin name in server emission.
   */
  readonly nodeBuiltinImports?: boolean;
  /** `admission.effectsAnalysis: false`, recorded on the artifact for the host's re-derivations. */
  readonly effectsAnalysis?: false;
  /**
   * The project's bare package import rule for server ESM and relaxed interpreted modules
   * (KST_IMPORT_NOT_DIRECT_DEPENDENCY). Absent admits only release packages. Strict interpreted
   * bindings keep `SERVER_MODULE_PACKAGE_ROSTER`.
   */
  readonly bareImports?: BareImportRule;
  /** Complete post-patch project used to close and emit the native server ESM graph. */
  readonly project: DerivedProject;
  /** Durable served-image coordinate; absent preserves the legacy module-id coordinate. */
  readonly publication?: Readonly<{
    readonly versionId: string;
    readonly carrierPath: string;
  }>;
  /**
   * Browser-shell assets supplied by the publication caller (D-1). The
   * service CARRIES them and never builds or discovers a shell: the shell is a
   * platform constant attached at publication, and derivation is shared with
   * hosted postures that must stay byte-identical. Absent — or empty — emits no
   * `assets` key at all, exactly like `entities`.
   */
  readonly assets?: readonly AssetEntry[];
  /**
   * Native operation rows, derived project-wide by `deriveProject` under
   * explicit `artifactPins`. ABSENT means "not derived"; an EMPTY array means
   * "derived, and the complete project declares none" — both ride onto the
   * artifact unchanged, because admission has to tell them apart. Rows are
   * re-stamped with THIS carrier's `v` (Driver decision 7) and re-admitted
   * through the same function the gate side ran.
   */
  readonly serverOperations?: readonly ServerOperationArtifactRow[];
  /** Sole complete data-operation assembly admission result; raw bytes cannot enter publication. */
  readonly nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
  /** Exact source/compiler join; a shape-compatible copied plan is refused. */
  readonly uiPlan?: EmittedUiPlanV1;
  /**
   * The file-page structure the image binds; present exactly when the
   * admission configuration selects `routing.pages: "files"`.
   */
  readonly filePages?: NativeFileRoutePagesV1;
  /** The carrier file's parse-scoped import manifest. Absent is a module without imports. */
  readonly imports?: ReadonlyArray<ImportBinding>;
  /** Path {@link imports} were collected from. Defaults to `app/main.tsx`. */
  readonly modulePath?: string;
  /**
   * An addressed build's other modules: `project` holds only the modules the server analysis
   * addressed, and the unloaded-module check (KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE) reads these too.
   */
  readonly outsideModules?: readonly DerivedProject["files"][number][];
}

export interface PublicationVersionCoordinate {
  readonly projectId: string;
  readonly styleAuthority: PublicationStyleAuthority;
  readonly carrierPath: string;
  readonly carrierModuleId: string;
}

interface PublicationStyleAuthority {
  readonly engineSchemaVersion: string;
  readonly styleEngineAuthorityId: string;
  readonly tailwindVersion: "4.3.2";
  readonly tailwindIntegrity: string;
  readonly catalogStyleAuthorityId: string;
  readonly safetyPolicyVersion: string;
}

/**
 * Durable identity of one served project image. `projectId` is the canonical
 * styled-project root, so it commits every module and the accepted stylesheet
 * identity; the carrier fields preserve which module supplies `nfProto`.
 */
export async function publicationVersionIdOf(
  coordinate: PublicationVersionCoordinate,
): Promise<string> {
  return artifactFingerprint("served-project-image-v1", [
    coordinate.projectId,
    encodedContractField(coordinate.styleAuthority, "styleAuthority"),
    coordinate.carrierPath,
    coordinate.carrierModuleId,
  ]);
}

function refuseBrowserServerRender(opts: BuildArtifactOptions, modulePath: string): void {
  if (opts.contextMode !== "explicit-browser" || opts.uiPlan === undefined) return;
  if (!emittedUiPlanV1(opts.uiPlan).plan.sites.some((site) => site.initial === "ssr")) return;
  throw new PublisherUserError(
    "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
    `server module ${JSON.stringify(modulePath)} renders on the server, which the browser runtime does not support; select client rendering`,
    {
      id: "rewrite-browser-context-flow",
      params: { module: modulePath, reason: "unsupported-server-render" },
    },
  );
}

/**
 * How one module build runs inside a partitioned build. The partitioned build refuses the project's
 * browser server rendering and admits its final artifact once, so a module build does neither; a route module contributes only its route metadata.
 */
interface ModuleBuildModeV1 {
  /** `"skip"`: no module-rooted graph; `ServerModuleGraph`: the build's complete graph. */
  readonly graph?: "skip" | ServerModuleGraph;
  /** `false`: the caller replaces the canonical project with its own contributor projection. */
  readonly contributorProjection?: false;
  /** Retained per-module server emission for the module-rooted graph. */
  readonly emission?: ServerAnalysisFrameV1;
}

/** One route module's contribution to a multi-module partitioned build. */
interface ModuleRouteMetadataV1 {
  readonly routes: readonly RouteEntry[];
  readonly entities: readonly EntityStatement[];
}

function buildArtifactWithCanonicalEntities(
  m: DerivedModule,
  tenantId: string,
  opts: BuildArtifactOptions,
  completeProjectEntities: readonly EntityStatement[],
  mode: ModuleBuildModeV1,
): VersionArtifact {
  return buildModuleV1(m, tenantId, opts, completeProjectEntities, mode, false) as VersionArtifact;
}

/**
 * Route metadata of one route module: its routes and entities, without emitting
 * a server graph, encoding carriers or admitting an artifact. Equal to the same fields of
 * {@link buildArtifactWithCanonicalEntities} for that module, whose graph entities the complete
 * graph already carries.
 */
function moduleRouteMetadataV1(
  m: DerivedModule,
  opts: BuildArtifactOptions,
  completeProjectEntities: readonly EntityStatement[],
): ModuleRouteMetadataV1 {
  return buildModuleV1(
    m,
    "",
    opts,
    completeProjectEntities,
    { graph: "skip" },
    true,
  ) as ModuleRouteMetadataV1;
}

/**
 * A module's route names. The publication surface is the SERVER-marked functions and nothing else.
 * It used to be `m.fnNodes`, every top-level function, which after the `action` keyword was deleted
 * meant every client handler and every pure helper became an externally addressable route with a
 * residue module that evaluates client-only reactive machinery on a tier where it cannot run. A
 * capability-surface change, so it is fix-now at any trust class.
 * Every native reference needs an exact executable route for selected-image correspondence. Pure
 * managed actions do not enter `serverTierFnNodes`, so derive their module route from the admitted
 * reference roster as queries do.
 */
function moduleRouteNamesV1(
  m: DerivedModule,
  modulePath: string,
  nativeReferences: readonly NativeServerReferenceRecord[],
): readonly string[] {
  const nativeReferenceNames = nativeReferences
    .filter((reference) => reference.modulePath === modulePath)
    .map((reference) => reference.exportName);
  return [...new Set([...m.serverTierFnNodes.keys(), ...nativeReferenceNames])];
}

/**
 * The route path of a module's `name`: the callable id's URL form. Function-level directives are
 * addressed by their canonical authored site identity. The generated ESM export is only a module
 * binding and must never become a second route identity.
 */
function moduleRoutePathV1(
  opts: BuildArtifactOptions,
  modulePath: string,
  name: string,
  inlineRoute: InlineNativeRoute | undefined,
): string {
  return serverRoutePathOf(
    inlineRoute?.reference.callableId ?? namedServerRouteId(opts, modulePath, name),
  );
}

function buildModuleV1(
  m: DerivedModule,
  tenantId: string,
  opts: BuildArtifactOptions,
  completeProjectEntities: readonly EntityStatement[],
  mode: ModuleBuildModeV1,
  routesOnly: boolean,
): VersionArtifact | ModuleRouteMetadataV1 {
  const artifactVersion = opts.publication?.versionId ?? m.nf.id;
  const modulePath = opts.modulePath ?? "app/main.tsx";
  const imports = opts.imports ?? [];
  const importAuthorities = analysisImportAuthoritiesOf(opts.project, modulePath, imports);
  const nativeReferences = opts.nativeSolidDataOperations?.operations.serverReferences ?? [];
  const nativeQueryNames = nativeReferences
    .filter((reference) => reference.transport === "query" && reference.modulePath === modulePath)
    .map((reference) => reference.exportName);
  const fnNames = moduleRouteNamesV1(m, modulePath, nativeReferences);
  // A component-scoped query is a component local, never a server module export.
  const nativeQueryWrapperNames = (opts.nativeSolidDataOperations?.operations.queries ?? [])
    .filter(
      (query) => query.modulePath === modulePath && query.declarationOccurrencePath === undefined,
    )
    .map((query) => query.exportName);

  const moduleRouteNames = fnNames;
  const serverExportNames = [...new Set([...moduleRouteNames, ...nativeQueryWrapperNames])];
  if (moduleRouteNames.includes("_server")) {
    throw new ModuleUnavailableError(
      artifactVersion,
      "invalid-layout",
      'route name "_server" collides with the Solid server-function endpoint',
      { module: opts.modulePath ?? "app/main.tsx" },
    );
  }
  // Program capability bridges and collection authority also serve projects
  // without server routes. Materialize these host modules without
  // making any authored client module an executable server root.
  const schemaOnlyGraph = serverExportNames.length === 0;
  const serverGraph =
    mode.graph === "skip"
      ? undefined
      : mode.graph !== undefined
        ? mode.graph
        : serverModuleGraph({
            contextMode: opts.contextMode,
            nodeBuiltinImports: opts.nodeBuiltinImports === true,
            bareImports: opts.bareImports ?? RELEASE_PACKAGES_ONLY,
            carrier: m,
            carrierPath: opts.modulePath ?? "app/main.tsx",
            project: opts.project,
            completeProjectEntities,
            version: artifactVersion,
            routeNames: serverExportNames,
            nativeReferences,
            ...(schemaOnlyGraph
              ? { excludedSourcePaths: new Set(opts.project.files.map((file) => file.path)) }
              : {}),
            ...(mode.emission === undefined ? {} : { emission: mode.emission }),
            // A schema-only graph loads no authored module and refuses none (KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE).
            ...(opts.outsideModules === undefined || schemaOnlyGraph
              ? {}
              : { outsideModules: opts.outsideModules }),
          });
  const routeProjections =
    moduleRouteNames.length === 0
      ? new Map<string, ServerRouteProjection>()
      : projectServerRouteProjections({
          project: opts.project,
          carrierPath: opts.modulePath ?? "app/main.tsx",
          routeNames: moduleRouteNames,
          nativeReferences,
          effectsAnalysis: opts.effectsAnalysis !== false,
        });

  const routes: RouteEntry[] = fnNames.map((name) => {
    const inlineRoute = inlineNativeRouteOf(
      opts.project,
      modulePath,
      name,
      nativeReferences.find(
        (reference) => reference.modulePath === modulePath && reference.exportName === name,
      ),
    );
    const params = authoredParameterNames(
      inlineRoute?.declaration ??
        m.serverTierFnNodes.get(name) ??
        // InlineServerFunction cannot reach here (an expression, never a module statement).
        moduleStatements(m.nf).find(
          (node) =>
            InlineServerCallableDecl.is(node) && InlineServerCallableDecl.name(node) === name,
        ),
      name,
    );
    const routeProjection = routeProjections.get(name);
    const routeCapabilityImports =
      routeProjection?.capabilityImports ?? importAuthorities.capabilityImports;
    const routeTableImports = routeProjection?.tableImports ?? importAuthorities.tableImports;
    const routeDrizzleOperatorImports =
      routeProjection?.drizzleOperatorImports ?? importAuthorities.drizzleOperatorImports;
    // A route the server callable analysis projects takes its envelope. Publication analyzes no
    // module itself: the only other routes are callable-less server-module exports, whose
    // effects no analysis states.
    const envelope = routeProjection?.envelope ?? {
      name,
      effects: nativeQueryNames.includes(name)
        ? routeTableImports.map((table) => ({
            kind: "reads" as const,
            subject: table.entity,
            tier: "entity" as const,
          }))
        : [],
    };
    // Frozen throughout, and independent of the artifact version, so a retained route is the same
    // object in the next image and its encoding piece is reused (`artifactPieceOf`).
    return deepFrozenRouteV1({
      path: moduleRoutePathV1(opts, modulePath, name, inlineRoute),
      handler: {
        kind: "module",
        // The module graph's entry for this carrier.
        module: serverOutputPath(modulePath, artifactVersion),
        export: name,
        id: serverModuleRouteHandlerIdOf(modulePath, name),
      },
      envelope,
      params,
      projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
      ...(routeCapabilityImports.length === 0 ? {} : { capabilityImports: routeCapabilityImports }),
      ...(routeTableImports.length === 0 ? {} : { tableImports: routeTableImports }),
      ...(routeDrizzleOperatorImports.length === 0
        ? {}
        : { drizzleOperatorImports: routeDrizzleOperatorImports }),
    });
  });
  // New artifacts never mint residue. Retained on-disk residue is the
  // activation's problem; this publisher's job is to stop producing it.
  const residue: VersionArtifact["residue"] = [];

  // Entity decls ride the artifact as full EntityStatements, sorted by name.
  const localEntities = [
    ...projectEntityStatementsAtOwnerV1(opts.project, modulePath).values(),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const moduleEntities =
    serverGraph === undefined
      ? localEntities
      : mergeArtifactEntityStatements(serverGraph.entities, localEntities);
  const entities = mergeArtifactEntityStatements(completeProjectEntities, moduleEntities);
  const frozenEntities = Object.freeze(entities);

  if (routesOnly) return { routes, entities: frozenEntities };

  const nfProto = new TextEncoder().encode(encodeToString(m.nf));
  const contributorProjection =
    opts.serverOperations === undefined || mode.contributorProjection === false
      ? null
      : projectServerContributorProjectionV1({
          rows: opts.serverOperations,
          entities: frozenEntities,
          callableAnalysis: opts.project.serverCallableAnalysis!,
          serverModules: serverGraph?.modules,
        });
  const artifact: VersionArtifact = Object.freeze({
    v: artifactVersion,
    ...(opts.effectsAnalysis === false ? { effectsAnalysis: false as const } : {}),
    ...(opts.filePages === undefined ? {} : { filePages: opts.filePages }),
    ...(opts.uiPlan === undefined
      ? {}
      : { uiArtifact: encodeUiArtifactV1(emittedUiPlanV1(opts.uiPlan)) }),
    ...(opts.publication === undefined
      ? {}
      : {
          carrier: Object.freeze({
            path: opts.publication.carrierPath,
            moduleId: m.nf.id,
          }),
        }),
    tenantId,
    emitterAbi:
      opts.contextMode === "explicit-browser"
        ? BROWSER_MODULE_EMITTER_ABI
        : SERVER_MODULE_EMITTER_ABI,
    routes,
    residue,
    ...(serverGraph === undefined
      ? {}
      : {
          serverModules: serverGraph.modules,
          serverModuleFacts: serverGraph.moduleFacts,
          environmentNames: serverGraph.environmentNames,
          serverPackages: serverGraph.packages,
          ...(serverGraph.packageIdentity === undefined
            ? {}
            : { serverPackageIdentity: serverGraph.packageIdentity }),
          serverTableEntities: tableEntitiesForStatements(frozenEntities),
          serverCollectionFacts: shapeProjectionV1(frozenEntities).collectionFacts,
        }),
    nfProto,
    ...withAssets(uiAssets(opts.assets, opts.uiPlan)),
    ...(frozenEntities.length === 0 ? {} : { entities: frozenEntities }),
    // The modules the server reads (operation and callable closures, emitted modules, collection
    // owners); a build without server analysis keeps the complete project, and one whose analysis
    // found none of these carries none.
    ...(((opts.serverOperations?.length ?? 0) === 0 &&
      frozenEntities.length === 0 &&
      m.serverTierFnNodes.size === 0) ||
    (opts.serverOperations !== undefined && contributorProjection === null)
      ? {}
      : {
          canonicalProject: contributorProjection?.canonicalProject ?? envelopeOf(opts.project),
        }),
    // Derived rows. Deliberately NOT collapsed on emptiness the way `entities`
    // is: an empty collection is the positive fact "derived,
    // none declared", and dropping it would make it indistinguishable from
    // "never derived" at admission.
    ...(opts.serverOperations === undefined
      ? {}
      : {
          serverOperations: projectServerOperationArtifactRows(opts.serverOperations, {
            version: artifactVersion,
            path: modulePath,
            module: m,
            project: opts.project,
          }),
          ...serverOperationArtifactPinsFieldV1(opts.serverOperations),
        }),
    ...(opts.nativeSolidDataOperations === undefined
      ? {}
      : {
          nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
            opts.nativeSolidDataOperations,
          ),
        }),
  });

  if (contributorProjection !== null) {
    retainServerOperationContributorProjectionV1(artifact, contributorProjection);
  }
  return artifact;
}

export { analysisImportAuthoritiesOf, capabilityImportsOf } from "./analysis-import-authorities";

const PARTITIONED_CLAIM_OWNERS_V1 = new WeakMap<VersionArtifact, LinkedOwnerSelectionV1>();

/** Exact current publisher outputs; cloned or recovered artifacts carry no live producer authority. */
export function partitionedArtifactLinkedOwnerSelectionV1(
  artifact: VersionArtifact,
): LinkedOwnerSelectionV1 | undefined {
  return PARTITIONED_CLAIM_OWNERS_V1.get(artifact);
}

/**
 * The partitioned artifact for the same server graph with `uiPlan` as its UI
 * carrier (or none). Only the UI carrier is encoded; no server module is
 * re-emitted, and nothing is admitted here: the result's claim owner admits it
 * once. `artifact` is an exact current partitioned artifact, emitted for this
 * edit or a predecessor's; the result carries its exact producer authority.
 */
export function partitionedArtifactWithUiPlanV1(
  artifact: VersionArtifact,
  uiPlan: EmittedUiPlanV1 | undefined,
): VersionArtifact {
  const selection = PARTITIONED_CLAIM_OWNERS_V1.get(artifact);
  if (selection === undefined) {
    throw publishFault("server UI rebinding requires the exact current partitioned artifact");
  }
  const encodeStarted = workStart();
  const uiArtifact = uiPlan === undefined ? undefined : encodeUiArtifactV1(emittedUiPlanV1(uiPlan));
  workEnd("service.ui-artifact-encode", encodeStarted);
  if (uiArtifact !== undefined) workCount("service.ui-artifact-encode.bytes", uiArtifact.length);
  const rebound = rebindServerOperationArtifactUiV1(
    artifact,
    uiArtifact,
    uiAssets(artifact.assets, uiPlan, artifact.uiArtifact),
  );
  PARTITIONED_CLAIM_OWNERS_V1.set(rebound, selection);
  const routeMetadata = ARTIFACT_ROUTE_METADATA.get(artifact);
  if (routeMetadata !== undefined) ARTIFACT_ROUTE_METADATA.set(rebound, routeMetadata);
  if (uiPlan !== undefined) ARTIFACT_UI_PLANS.set(rebound, uiPlan);
  return rebound;
}

type ServerRouteMetadataRowV1 = readonly [
  path: string,
  version: string,
  metadata: ModuleRouteMetadataV1,
];

/** Each partitioned artifact's framed route metadata and sealed UI plan, for the restart snapshot. */
const ARTIFACT_ROUTE_METADATA = new WeakMap<
  VersionArtifact,
  ReadonlyMap<string, ModuleRouteMetadataV1>
>();
const ARTIFACT_UI_PLANS = new WeakMap<VersionArtifact, EmittedUiPlanV1>();
/** Each metadata value's snapshot row, kept so an unchanged module's row keeps its page. */
const ROUTE_METADATA_ROWS = new WeakMap<ModuleRouteMetadataV1, ServerRouteMetadataRowV1>();

/**
 * The route paths `artifact` serves: its published routes and its server record's entries. A
 * module's route the partition gives neither reaches no artifact id.
 */
function servedRoutePathsV1(artifact: VersionArtifact): ReadonlySet<string> {
  const entries = PARTITIONED_CLAIM_OWNERS_V1.get(artifact)?.nf?.prepared?.record.entries ?? [];
  return new Set([
    ...artifact.routes.map((route) => route.path),
    ...entries.map((entry) => serverRoutePathOf(entry.entryId)),
  ]);
}

/**
 * `artifact`'s restart snapshot route metadata rows, in path order. A module with a route the
 * artifact does not serve has no row, since no id would cover that route: it is derived on restart.
 */
export function serverRouteMetadataRowsV1(
  artifact: VersionArtifact,
): readonly ServerRouteMetadataRowV1[] {
  const framed = ARTIFACT_ROUTE_METADATA.get(artifact);
  if (framed === undefined) return [];
  const served = servedRoutePathsV1(artifact);
  return [...framed]
    .filter(([, metadata]) => metadata.routes.every((route) => served.has(route.path)))
    .sort(([a], [b]) => canonicalBytewiseCompare(a, b))
    .map(([path, metadata]) => {
      let row = ROUTE_METADATA_ROWS.get(metadata);
      if (row === undefined) {
        row = Object.freeze([path, artifact.v, Object.freeze(metadata)] as const);
        ROUTE_METADATA_ROWS.set(metadata, row);
      }
      return row;
    });
}

/** The owner piece rows of `artifact`'s sealed UI plan: its restart snapshot rows. */
export function serverArtifactUiOwnerPieceRowsV1(
  artifact: VersionArtifact,
): ReturnType<typeof emittedUiOwnerPieceRowsV1> {
  const plan = ARTIFACT_UI_PLANS.get(artifact);
  return plan === undefined ? [] : emittedUiOwnerPieceRowsV1(plan);
}

/**
 * Restart snapshot route metadata of one accepted server artifact, by source path. A served route's
 * fields and the entities reach the server artifact id. The handler does not always (publication
 * replaces its module; a record entry's route drops it), so adoption checks each route's identity
 * against the module's derivation, and the build requires an adopted module's every route served.
 */
export type ServerRouteMetadataRestoreV1 = ReadonlyMap<string, RetainedModuleRouteMetadataV1>;

/** Decode stored route metadata rows; a repeated path or a row of another shape throws. */
export function restoreServerRouteMetadataV1(
  rows: readonly (readonly [path: string, version: string, metadata: unknown])[],
): ServerRouteMetadataRestoreV1 {
  const restored = new Map<string, RetainedModuleRouteMetadataV1>();
  for (const [path, version, value] of rows) {
    const metadata = value as Partial<ModuleRouteMetadataV1> | null;
    if (
      restored.has(path) ||
      !Array.isArray(metadata?.routes) ||
      !Array.isArray(metadata.entities)
    ) {
      throw new TypeError("stored route metadata has another shape");
    }
    restored.set(
      path,
      Object.freeze({ version, metadata: deepFreezeJsonV1(metadata as ModuleRouteMetadataV1) }),
    );
  }
  return restored;
}

function retainPartitionedClaimOwnersV1(
  artifact: VersionArtifact,
  selection: LinkedOwnerSelectionV1,
  nativeSolidDataOperations: AdmittedNativeSolidDataOperationsArtifact | undefined,
  encodingPieces: ServerAnalysisFrameV1 | undefined,
): VersionArtifact {
  if (nativeSolidDataOperations !== undefined) {
    retainServerOperationNativeSolidDataOperationsV1(artifact, nativeSolidDataOperations);
  }
  if (encodingPieces !== undefined) retainServerArtifactEncodingPiecesV1(artifact, encodingPieces);
  PARTITIONED_CLAIM_OWNERS_V1.set(artifact, Object.freeze(selection));
  return artifact;
}

export interface BuildPartitionedVersionArtifactInput {
  readonly project: DerivedProject;
  readonly tenantId: string;
  readonly profile: NfExecutionProfile;
  readonly admissionConfiguration?: AdmissionConfigurationV1;
  readonly base: Omit<BuildArtifactOptions, "project">;
  /**
   * The owner pass's interpreted server projection. Absent, a publication with an
   * admission configuration prepares its server NF record cold.
   */
  readonly interpreted?: InterpretedServerPublicationV1;
  /**
   * `"deferred"`: the caller admits the final artifact exactly once, when it encodes it (the
   * claim owner). Otherwise the build admits it before returning.
   */
  readonly admission?: "deferred";
  /** Retained per-module server emission; absent, every module is emitted. */
  readonly emission?: ServerAnalysisFrameV1;
  /** Retained per-module canonical encodings of rows and project modules, for the claim owner. */
  readonly encodingPieces?: ServerAnalysisFrameV1;
  /** Retained per-module route metadata; absent, every route module's metadata is derived. */
  readonly routeMetadata?: ServerAnalysisFrameV1;
  /**
   * The HTTP method-table structure of the project's route files and the
   * project scope of its entry ids. Required when the admission configuration routes: the route
   * files are compiled as server roots and the image carries the bound table. `serverOnly` is the
   * project's server-only module set (`fileRouteClientProjectionV1.serverOnly`), which an owner
   * session already applies; a publication without one that serves interpreted entries must
   * carry it, since its cold server projection makes those modules whole-module server roots.
   */
  readonly http?: Readonly<{
    projectScope: string;
    structure: FileRouteHttpTableStructureV1;
    serverOnly?: readonly string[];
  }>;
}

/** The HTTP entries one image serves, by executor (`fileRouteHttpServingV1`). */
interface ImageHttpEntriesV1 {
  /** Route files and declarations on the esm executor: the route file's emitted module serves. */
  readonly compiled: readonly FileRouteHttpEntryStructureV1[];
  /** Relaxed route files declaring their own handlers: the server interpreter instance serves. */
  readonly interpreted: readonly FileRouteHttpEntryStructureV1[];
  /** The interpreted entries' route files: whole-module server roots of the declaration graph. */
  readonly files: ReadonlySet<string>;
}

const NO_HTTP_ENTRIES: ImageHttpEntriesV1 = Object.freeze({
  compiled: [],
  interpreted: [],
  files: new Set<string>(),
});

/**
 * The HTTP entries this image serves, read from the same execution selection admission reads. An
 * entry neither executor serves is left out of the image; admission refuses its revision with
 * KST_HTTP_HANDLER_PROFILE_UNSUPPORTED, so no admitted image lacks an entry of its structure.
 */
function imageHttpEntriesV1(
  input: BuildPartitionedVersionArtifactInput,
  filesByPath: ReadonlyMap<string, DerivedProject["files"][number]>,
): ImageHttpEntriesV1 {
  if (input.admissionConfiguration?.routing !== undefined && input.http === undefined) {
    throw publishFault("a routed project publishes its HTTP method table");
  }
  if (input.http === undefined) return NO_HTTP_ENTRIES;
  if (input.admissionConfiguration === undefined)
    throw publishFault("an HTTP method table needs the admission configuration");
  const defaults = input.admissionConfiguration;
  const executorAt = (path: string) => {
    const file = filesByPath.get(path);
    if (file === undefined)
      throw publishFault(`HTTP route module ${JSON.stringify(path)} is absent`);
    return httpExecutorOfV1(file.module.nf, path, defaults);
  };
  const esm = (path: string): boolean => executorAt(path) === "esm";
  const interpreted = interpretedHttpEntriesV1(input.http.structure.entries, executorAt);
  return Object.freeze({
    compiled: input.http.structure.entries.filter(
      (entry) => esm(entry.file) && esm(entry.declaration.modulePath),
    ),
    interpreted: interpreted.entries,
    files: interpreted.files,
  });
}

/** The server NF record an image's interpreted HTTP entries run in. */
interface HttpRecordV1 {
  readonly recordId: string;
  /** The record's entry ids. */
  readonly entryIds: ReadonlySet<string>;
  /** Project paths of the ESM modules the record's external slots target. */
  readonly externalModulePaths: readonly string[];
}

/**
 * Bind the image's HTTP entries. A compiled entry binds its route file's emitted module and
 * method export; one whose module the graph did not emit is a publish fault. An interpreted entry
 * binds the record entry of the same id, which the record must carry, and names its route file
 * and export. The binding version is a change witness, never a cache key; it over-invalidates:
 *
 * - compiled: the emitted text of every authored server module the route module reaches through
 *   post-elision imports, which is what executes and what the server owner's rebuild covers.
 *   Publication refuses an ESM import of a module the NF record owns
 *   (`ownership-overlap`), so every module reached here was emitted.
 * - interpreted: the record id, which covers every unit, plus the emitted text of every
 *   ESM module the record's external slots reach.
 *
 * A handler or helper edit that changes executed code changes the version and never the
 * structure; an unused import does not. The structure version covers the bound rows only.
 */
function boundHttpEntryTableV1(
  input: BuildPartitionedVersionArtifactInput,
  entries: ImageHttpEntriesV1,
  graph: Pick<ServerModuleGraph, "modules" | "projectEdges"> | undefined,
  artifactVersion: string,
  /** The image's server NF record. */
  record?: HttpRecordV1,
): Pick<VersionArtifact, "httpEntries"> {
  if (input.http === undefined) return {};
  const { projectScope, structure } = input.http;
  const directory = input.admissionConfiguration?.routing?.directory;
  if (directory === undefined)
    throw publishFault("an HTTP method table needs the routing directory");
  if (entries.compiled.length > 0 && graph === undefined)
    throw publishFault("compiled HTTP entries need the server module graph");
  if (entries.interpreted.length > 0 && (graph === undefined || record === undefined)) {
    throw publishFault("interpreted HTTP entries need the server NF record");
  }
  const closures = new Map(
    (input.project.serverCallableAnalysis?.closures ?? []).map(
      (closure) => [`${closure.root.modulePath}\0${closure.root.localName}`, closure] as const,
    ),
  );
  const executed = (roots: readonly string[]): readonly (readonly [string, string | null])[] => {
    const seen = new Set<string>();
    const pending = [...roots];
    while (pending.length > 0) {
      const path = pending.pop()!;
      if (seen.has(path)) continue;
      seen.add(path);
      for (const target of graph!.projectEdges.get(path) ?? []) pending.push(target);
    }
    return [...seen].sort(canonicalBytewiseCompare).map((path) => {
      const output = serverOutputPath(path, artifactVersion);
      const text = graph!.modules[output];
      if (text === undefined)
        throw publishFault(
          `HTTP route modules ${JSON.stringify(roots)} reach ${JSON.stringify(path)}, which was not emitted`,
        );
      return [output, text] as const;
    });
  };
  let externalTexts: readonly (readonly [string, string | null])[] | undefined;
  const compiled = new Set(entries.compiled);
  const interpreted = new Set(entries.interpreted);
  const served = structure.entries.filter((entry) => compiled.has(entry) || interpreted.has(entry));
  if (served.length > 0) workCount("file-routes.http-table-binds");
  const modulesByPath = new Map(input.project.files.map((file) => [file.path, file.module.nf]));
  const defaultCommit = input.admissionConfiguration?.commit;
  const bound = served.map((entry) => {
    const { modulePath, localName } = entry.declaration;
    const entryId = fileRouteHttpEntryIdV1(projectScope, directory, entry.relPath, entry.method);
    const closure = closures.get(`${modulePath}\0${localName}`);
    if (closure === undefined)
      throw publishFault(`HTTP handler ${modulePath}#${localName} has no callable analysis`);
    const directive = commitDirectiveOfFunctionV1(modulesByPath.get(modulePath)!, localName);
    const commit =
      directive === "use autocommit" || (directive === undefined && defaultCommit === "autocommit")
        ? ({ commit: "autocommit" } as const)
        : {};
    let binding: HttpEntryBindingV1;
    if (compiled.has(entry)) {
      const module = serverOutputPath(entry.file, artifactVersion);
      if (graph!.modules[module] === undefined || !graph!.projectEdges.has(entry.file)) {
        throw publishFault(
          `compiled HTTP route module ${JSON.stringify(entry.file)} was not emitted`,
        );
      }
      binding = {
        executor: "esm",
        module,
        export: entry.export,
        version: hashCanonicalId(
          "htb1_b3:",
          new TextEncoder().encode(
            JSON.stringify(["esm", entry.file, entry.export, executed([entry.file])]),
          ),
        ),
        // The handler closure's Karst authority: the host narrows its capability calls to it.
        envelope: closure.envelope,
        capabilityImports: closure.capabilityImports,
        ...commit,
      };
    } else {
      if (!record!.entryIds.has(entryId)) {
        throw publishFault(
          `interpreted HTTP handler ${entry.file}#${entry.export} is not an entry of its server NF record`,
        );
      }
      externalTexts ??= executed(record!.externalModulePaths);
      binding = {
        executor: "interpreter",
        module: entry.file,
        export: entry.export,
        version: hashCanonicalId(
          "htb1_b3:",
          new TextEncoder().encode(
            JSON.stringify([
              "interpreter",
              entry.file,
              entry.export,
              record!.recordId,
              externalTexts,
            ]),
          ),
        ),
        envelope: closure.envelope,
        capabilityImports: closure.capabilityImports,
        ...commit,
      };
    }
    return Object.freeze({
      entryId,
      method: entry.method,
      path: entry.path,
      file: entry.file,
      export: entry.export,
      ...(entry.page === true ? { page: true as const } : {}),
      binding: Object.freeze(binding),
    });
  });
  const structureVersion =
    served.length === structure.entries.length
      ? structure.structureVersion
      : fileRouteHttpStructureVersionV1(directory, served);
  return { httpEntries: Object.freeze({ structureVersion, entries: Object.freeze(bound) }) };
}

/** The generated export binding does not replace the authored callable identity. */
function namedServerRouteId(
  opts: BuildArtifactOptions,
  modulePath: string,
  exportName: string,
): string {
  const references = opts.nativeSolidDataOperations?.operations.serverReferences ?? [
    ...(opts.project.nativeServerReferences?.references ?? []),
    ...(opts.project.nativeRouterQueryReferences?.serverReferences ?? []),
  ];
  // Without a reference row the id is the declaration's own identity, `path#name`.
  return (
    references.find(
      (reference) => reference.modulePath === modulePath && reference.exportName === exportName,
    )?.callableId ?? `${modulePath}#${exportName}`
  );
}

function classifyCurrentRoutes(
  project: DerivedProject,
  opts: BuildArtifactOptions,
): CurrentRouteOwnership[] {
  const routes: CurrentRouteOwnership[] = [];
  for (const file of project.files) {
    for (const name of file.module.serverTierFnNodes.keys()) {
      if (
        opts.nativeSolidDataOperations?.operations.serverReferences.some(
          (reference) => reference.modulePath === file.path && reference.exportName === name,
        )
      )
        continue;
      routes.push({
        routeId: namedServerRouteId(opts, file.path, name),
        modulePath: file.path,
        exportName: name,
        executor: "module",
      });
    }
  }
  for (const reference of opts.nativeSolidDataOperations?.operations.serverReferences ?? []) {
    if (
      routes.some(
        (route) =>
          route.executor === "module" &&
          route.routeId === reference.callableId &&
          route.modulePath === reference.modulePath &&
          route.exportName === reference.exportName,
      )
    )
      continue;
    routes.push({
      routeId: reference.callableId,
      modulePath: reference.modulePath,
      exportName: reference.exportName,
      executor: "module",
    });
  }
  return routes;
}

function refuseLinked(diagnostics: readonly NfDiagnostic[]): never {
  throw new NfPublicationError(Object.freeze([...diagnostics]));
}

function refuseUnsupportedLinked(
  modulePath: string,
  reason: "unsupported-construct" | "unsupported-external-binding",
  localName?: string,
  /** The analyzer's own reason, when an analyzer refusal became this one. */
  cause?: string,
): never {
  refuseLinked([
    Object.freeze({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
      fault: "user" as const,
      reason,
      modulePath,
      ...(localName === undefined ? {} : { localName }),
      repair: Object.freeze({
        id: "choose-supported-execution-profile" as const,
        params: Object.freeze({
          reason,
          binding: localName ?? modulePath,
          ...(cause === undefined ? {} : { cause }),
        }),
      }),
    }),
  ]);
}

/**
 * Every row of the relaxed server table an identifier spells: plain values to a relaxed unit's
 * analysis, as Node's intrinsics are to a compiled module, so a call of one (`parseInt`, `fetch`,
 * `new TextEncoder()`) publishes. Interpreter qualification refuses calls, `new` and writes on
 * `process` and `globalThis`. A plain callee receives its arguments as opaque code does: an
 * authored callback passed to one (`JSON.stringify(v, replacer)`, `Uint8Array.from(xs, f)`)
 * contributes its capability effects. `fetch` and `crypto` are ambient host authority, not Karst
 * capabilities. The language constants and the deterministic roster (`Set`, `Map`, `Array`) are
 * left out, because the analysis models them itself; a free call root outside the table (timers)
 * refuses KST_AMBIENT_AUTHORITY_FORBIDDEN.
 */
const RELAXED_SERVER_PLAIN_GLOBALS: ReadonlySet<string> = new Set(
  relaxedAmbientTable(RELAXED_PROFILE_ID, "server")!
    .rows.filter(
      (row) =>
        row.source !== "stdlib" &&
        row.name !== IMPORT_META_ENV_ROW &&
        !DETERMINISTIC_STDLIB_GLOBAL_NAMES.has(row.name),
    )
    .map((row) => row.name),
);

const AUTHORED_ANALYZER_REFUSALS: ReadonlySet<string> = new Set([
  "KST_ANALYZED_VALUE_TOO_LARGE",
  "KST_UNRESOLVED_IDENTIFIER",
  "KST_DUPLICATE_IMPORT_LOCAL",
  "KST_AMBIENT_AUTHORITY_FORBIDDEN",
]);

function refuseLinkedAnalyzerError(
  error: unknown,
  modulePath: string,
  reason: "unsupported-construct" | "unsupported-external-binding",
  localName?: string,
): never {
  if (!(error instanceof EffectsRejectError)) throw error;
  // An authored-code refusal the analyzer owns refuses on every executor, so it keeps its own code
  // and repair: KST_AMBIENT_AUTHORITY_FORBIDDEN (a free undeclared call root), KST_UNRESOLVED_IDENTIFIER (the `arguments` object),
  // KST_DUPLICATE_IMPORT_LOCAL, KST_ANALYZED_VALUE_TOO_LARGE, and a value crossing module state
  // (`keep-value-out-of-module-state`).
  // Analyzer limits (KST_UNSUPPORTED_SOURCE_FORM and the rest) are this executor's unsupported construct.
  if (
    error.fault === "user" &&
    error.repair !== undefined &&
    (AUTHORED_ANALYZER_REFUSALS.has(error.code) ||
      error.repair.id === "keep-value-out-of-module-state")
  )
    throw error;
  const binding = typeof error.meta?.name === "string" ? error.meta.name : undefined;
  refuseUnsupportedLinked(modulePath, reason, localName ?? binding, error.message);
}

function envelopeOf(project: DerivedProject): NfProjectEnvelope {
  const files = [...project.files]
    .map((file) => ({
      path: file.path,
      module: file.module.nf,
      imports: file.imports,
    }))
    .sort((left, right) => canonicalBytewiseCompare(left.path, right.path));
  const exports = [
    ...projectExportRowsV1(files.map((file) => ({ path: file.path, nf: file.module }))),
  ];
  return { files, exports };
}

/** The route metadata fields an interpreted route carries; any other field is refused. */
const INTERPRETED_ROUTE_FIELDS: ReadonlySet<string> = new Set([
  "path",
  "handler",
  "envelope",
  "params",
  "projectionVersion",
  "capabilityImports",
  "tableImports",
  "drizzleOperatorImports",
]);

type CurrentRouteArtifact =
  | { readonly ok: true; readonly artifact: ModuleRouteMetadataV1 }
  | { readonly ok: false; readonly error: unknown };

/**
 * The serving rows of each interpreted server unit: entry
 * identities, the route rows today's image carries for interpreted entries, and the native
 * query rows whose source is an interpreted entry. A module whose route metadata cannot be
 * built gets its entries only; the publisher refuses that module before the unit is used.
 */
function interpretedServerRowsOfV1(input: {
  readonly opts: BuildArtifactOptions;
  readonly filesByPath: ReadonlyMap<string, DerivedProject["files"][number]>;
  readonly currentArtifactOf: (modulePath: string) => CurrentRouteArtifact;
}): InterpretedServerRowsOf {
  const operations = input.opts.nativeSolidDataOperations?.operations;
  const references = operations?.serverReferences ?? [
    ...(input.opts.project.nativeServerReferences?.references ?? []),
    ...(input.opts.project.nativeRouterQueryReferences?.serverReferences ?? []),
  ];
  const single = <T>(rows: readonly T[], what: string): T | undefined => {
    if (rows.length > 1) throw publishFault(`interpreted server entry has ${rows.length} ${what}`);
    return rows[0];
  };
  /** Rows grouped once per publication by `keyOf`, in their order; each entry reads its group. */
  const groupBy = <T>(rows: readonly T[], keyOf: (row: T) => string | undefined) => {
    const groups = new Map<string, T[]>();
    for (const row of rows) {
      const key = keyOf(row);
      if (key === undefined) continue;
      const group = groups.get(key);
      if (group === undefined) groups.set(key, [row]);
      else group.push(row);
    }
    return groups;
  };
  const operationReferences = groupBy(references, (row) =>
    row.transport === "operation" ? `${row.modulePath}\0${row.exportName}` : undefined,
  );
  const operationRows = groupBy(input.opts.serverOperations ?? [], (row) => row.callableId);
  // Interpreted query rows by source entry module, computed once per partition entry roster.
  let queriesFor: GateNfPlan["entries"] | undefined;
  let queriesByModule = new Map<string, NfServerQueryRowV1[]>();
  const queriesOf = (entries: GateNfPlan["entries"]): ReadonlyMap<string, NfServerQueryRowV1[]> => {
    if (queriesFor === entries) return queriesByModule;
    queriesFor = entries;
    queriesByModule = new Map();
    const sources = new Map(
      (operations?.serverReferences ?? []).map((row) => [row.serverReferenceId, row]),
    );
    for (const query of operations?.queries ?? []) {
      // A component-scoped query is a component local: no server module binds it, so it is no
      // worker producer, exactly as an ESM one is absent from the execution manifest.
      if (query.declarationOccurrencePath !== undefined) continue;
      const source = sources.get(query.sourceServerReferenceId);
      const entry =
        source === undefined ? undefined : entries.find((row) => row.routeId === source.callableId);
      if (source === undefined || entry === undefined) continue;
      if (entry.modulePath !== source.modulePath || entry.exportName !== source.exportName) {
        throw publishFault(
          `native query source ${JSON.stringify(source.callableId)} differs from its interpreted entry`,
        );
      }
      // A server unit owns its entries' query rows, whichever module declares the query.
      const rows = queriesByModule.get(source.modulePath) ?? [];
      rows.push({
        modulePath: query.modulePath,
        exportName: query.exportName,
        routerKey: query.routerKey,
        queryId: query.queryId,
        queryVersion: query.queryVersion,
        declarationId: query.declarationId,
        sourceServerReferenceId: query.sourceServerReferenceId,
        source: {
          callableId: source.callableId,
          declarationId: source.declarationId,
          modulePath: source.modulePath,
          exportName: source.exportName,
        },
      });
      queriesByModule.set(source.modulePath, rows);
    }
    return queriesByModule;
  };
  const rowsOf: InterpretedServerRowsOf = (modulePath, partition) => {
    const entries = partition.entries.filter((entry) => entry.modulePath === modulePath);
    const moduleId = input.filesByPath.get(modulePath)!.module.nf.id;
    const current = entries.length === 0 ? undefined : input.currentArtifactOf(modulePath);
    const routes: NfServerRouteRowV1[] = [];
    for (const entry of entries) {
      const published =
        current?.ok === true
          ? current.artifact.routes.find(
              (candidate) => candidate.path === serverRoutePathOf(entry.routeId),
            )
          : undefined;
      // Absent metadata is refused with its cause where the image routes are composed.
      if (published === undefined) continue;
      for (const key of Object.keys(published)) {
        if (!INTERPRETED_ROUTE_FIELDS.has(key)) {
          throw publishFault(
            `interpreted route ${JSON.stringify(entry.routeId)} carries ${key}, which its server unit cannot`,
          );
        }
      }
      if (published.params === undefined || published.projectionVersion === undefined) {
        throw publishFault(
          `interpreted route ${JSON.stringify(entry.routeId)} has no authored argument projection`,
        );
      }
      const { handler: _handler, path: _path, ...fields } = published;
      // The JSON form routes.json stores: optional fields are absent, never undefined.
      routes.push(
        JSON.parse(
          JSON.stringify({
            ...fields,
            path: published.path,
            handler: {
              partitionId: partition.partitionId,
              entryId: entry.routeId,
              id: `nf:decl:${entry.exportName}@${moduleId}`,
            },
          }),
        ) as NfServerRouteRowV1,
      );
    }
    return {
      entries: entries.map((entry) => {
        const reference = single(
          operationReferences.get(`${entry.modulePath}\0${entry.exportName}`) ?? [],
          "operation references",
        );
        const operation = single(operationRows.get(entry.routeId) ?? [], "operation rows");
        return {
          entryId: entry.routeId,
          exportName: entry.exportName,
          ...(reference === undefined ? {} : { serverReferenceId: reference.serverReferenceId }),
          ...(operation === undefined ? {} : { operationVersion: operation.operationVersion }),
        };
      }),
      routes,
      queries: queriesOf(partition.entries).get(modulePath) ?? [],
    };
  };
  return rowsOf;
}

type DeferredV1<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

function deferredV1<T>(compute: () => T): DeferredV1<T> {
  try {
    return { ok: true, value: compute() };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * A module's last linked analysis, the unit inputs it was computed from, and the collections it
 * read: it is reused while the inputs are equal and each of those names reads the same.
 */
const LINKED_MODULE_FACTS_V1 = new WeakMap<
  NormNode,
  {
    readonly key: string;
    readonly facts: LinkedModuleEffectFacts;
    readonly collectionReads: CollectionReadsV1;
  }
>();
const NO_COLLECTION_READS: CollectionReadsV1 = Object.freeze([]);
/** Each module's stored parameters, shared by the units sliced from it. */
const STORED_PARAMETERS = new WeakMap<NormNode, ReturnType<typeof storedParameters>>();
const storedParametersOf = (module: NormNode): ReturnType<typeof storedParameters> => {
  let known = STORED_PARAMETERS.get(module);
  if (known === undefined) {
    known = storedParameters(module);
    STORED_PARAMETERS.set(module, known);
  }
  return known;
};
/** A module's last unit effect rows: an unchanged result keeps its frozen object. */
const LINKED_UNIT_EFFECTS_V1 = new WeakMap<NormNode, LinkedUnitEffectsV1>();

interface InterpretedUnitEffectsV1 {
  /** The successor's unit effect producer: rows prepared with each unit (callee units first). */
  readonly producer: InterpretedUnitEffectsProducerV1;
  /** Canonical text of what a module's effects read besides its unit: authorities, ESM signatures. */
  readonly key: (modulePath: string) => string;
  /**
   * After an `effects`-stage refusal: raise the deferred refusal the whole projection raised
   * first (each analyzed module's analysis in path order, then each used ESM export's summary).
   */
  readonly raise: () => void;
}

/** The ESM module a used external slot's carried import names (the cold plan's `targetOf`). */
function externalModulePathOfV1(
  filesByPath: ReadonlyMap<string, DerivedProject["files"][number]>,
  knownPaths: ReturnType<typeof projectPathSet>,
  row: { readonly importingModulePath: string; readonly localName: string },
): string | undefined {
  const binding = filesByPath
    .get(row.importingModulePath)
    ?.imports.find((candidate) => candidate.local === row.localName);
  if (binding === undefined) return undefined;
  return resolveSpecifier(row.importingModulePath, binding.specifier, knownPaths) ?? undefined;
}

/**
 * Off mode's unit facts: each top-level name of the unit's body is a definition with the open
 * authority, and no call is tracked. Lexical calls feed only effect rows and their `unresolved-edge`
 * refusal; the unit's reads and the linked-call ABI come from the NF unit.
 */
function openUnitFactsV1(source: NfUnitEffectsSourceV1): LinkedModuleEffectFacts {
  const statements = moduleStatements(source.module);
  const directFunctions: Record<string, Signature> = {};
  for (const index of source.body) {
    for (const name of declarationLocalNames(statements[index]!)) {
      directFunctions[name] = openAuthoritySignature(name);
    }
  }
  return Object.freeze({
    modulePath: source.path,
    directFunctions: Object.freeze(directFunctions),
    lexicalCalls: Object.freeze([]),
    moduleInitDirect: OPEN_AUTHORITY_EDGES,
  });
}

/**
 * Per-unit NF record effects. Each server unit's effect rows come
 * from its own analysis, its callee units' exported signatures and its used ESM exports' summaries;
 * the successor composes the record's rows. Refusals are kept and raised by `raise`, after the
 * preparation and record refusals that precede them.
 */
function interpretedUnitEffectsV1(input: {
  readonly project: DerivedProject;
  readonly filesByPath: ReadonlyMap<string, DerivedProject["files"][number]>;
  readonly knownPaths: ReturnType<typeof projectPathSet>;
  readonly defaults: AdmissionConfigurationV1;
}): InterpretedUnitEffectsV1 {
  const analyses = new Map<string, DeferredV1<LinkedModuleEffectFacts>>();
  const summaries = new Map<string, DeferredV1<Signature | null>>();
  // Off mode: every definition carries the open authority, with no analysis and no ESM summary.
  const effectsAnalysis = effectsAnalysisEnabledV1(input.defaults);
  /** Summary keys of the ESM exports prepared units used (the refusals `raise` may report). */
  const usedSummaries = new Set<string>();
  const bindingFacts = applicationServerBindingFactsOf(input.project);
  // The roster by name, and what each name reads: every declaration of it, whole (the analysis
  // decoder reads a declaration's fields, relations, title and access, and follows a relation only
  // by looking up its target's name, which it records too).
  const collectionsNamed = collectionsNamedV1(projectCollectionRosterV1(input.project));
  const collectionTexts = new Map<string, string>();
  const collectionReadNow = (name: string): string => {
    let text = collectionTexts.get(name);
    if (text === undefined) {
      text = JSON.stringify(collectionsNamed(name));
      collectionTexts.set(name, text);
    }
    return text;
  };
  /** Per module: what its last analysis this publication read of the roster. */
  const collectionReadsByPath = new Map<string, CollectionReadsV1>();
  /** Project-wide, once per publication: how a unit sees another module's declarations. */
  let importKinds: ProjectImportKinds | undefined;
  const importKindsOf = (): ProjectImportKinds =>
    (importKinds ??= projectImportKinds(
      input.project.files.map((file) => ({
        path: file.path,
        module: file.module.nf,
        imports: file.imports,
      })),
    ));
  /**
   * The values a module holds where its unit's analysis cannot see them, each of which gets a row:
   * an exported `const` another module reads as a value, and a callable-less `"use server"` export,
   * which the host holds as a route entry (ESM publishes that route with no effects). Every such
   * export gets one whether or not a reader exists, so a unit's rows never depend on its readers.
   */
  const heldValuesOf = (path: string, statements: readonly NormNode[]): readonly string[] => {
    const kinds = importKindsOf();
    const exported = new Set<string>();
    for (const key of kinds.index.moduleExports.get(path)?.values() ?? []) {
      const record = kinds.index.decls.get(key);
      if (record?.ownerPath === path && kinds.importKind(record) === "value") {
        exported.add(record.localName);
      }
    }
    const held = new Set<string>();
    for (const statement of statements) {
      const serverExport =
        isServerModuleExport(statement) && serverModuleExportCallable(statement) === undefined;
      for (const name of declarationLocalNames(statement)) {
        if (serverExport || exported.has(name)) held.add(name);
      }
    }
    return [...held].sort(canonicalBytewiseCompare);
  };
  /** How a module's analysis sees each of its project imports (part of its unit's key). */
  const linkedKindsOf = (path: string): readonly (readonly [string, string])[] => {
    const kinds = importKindsOf();
    return [...(kinds.index.imports.get(path) ?? [])]
      .map(([local, key]): readonly [string, string] => {
        const record = kinds.index.decls.get(key);
        return [local, record === undefined ? "absent" : kinds.importKind(record)];
      })
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right));
  };

  const authoritiesOf = (path: string, imports: DerivedProject["files"][number]["imports"]) =>
    analysisImportAuthoritiesOf(input.project, path, imports);

  const analysisOf = (source: NfUnitEffectsSourceV1): DeferredV1<LinkedModuleEffectFacts> =>
    deferredV1(() => {
      if (!effectsAnalysis) {
        collectionReadsByPath.set(source.path, NO_COLLECTION_READS);
        return openUnitFactsV1(source);
      }
      const file = input.filesByPath.get(source.path);
      const imports = file?.imports;
      if (file === undefined || imports === undefined)
        throw publishFault(`linked unit ${JSON.stringify(source.path)} is absent from the project`);
      // A relaxed unit's server table rows are plain to the analysis (`RELAXED_SERVER_PLAIN_GLOBALS`).
      // The unit runs in the server interpreter instance, so the server executor decides.
      const selected = applicationInterpretedSelectionV1(
        file.module.nf,
        source.path,
        input.defaults,
      );
      const relaxed =
        selected.ok && selected.server === "interpreter" && selected.profile === "relaxed";
      // Another unit's declaration reads as route callable analysis reads it (`projectImportKinds`):
      // a plain `const` as data, a function as a callable, any other `const` as a value whose row
      // every read reaches. A cell of another unit's Router query is its key-only value, which
      // server code reads only for `key`/`keyFor(...)` (the query census refuses any other
      // reference): plain data. An ESM export is never a class (the server refuses an ESM class
      // import): a function is called through its exact summary and a value is read live.
      const kinds = importKindsOf();
      const linkedImports = source.bindings
        .filter(
          (binding) =>
            binding.kind !== "environment" &&
            (binding.kind !== "internal-cell" || binding.to.modulePath !== source.path),
        )
        .map((binding): LinkedModuleImport => {
          if (binding.kind !== "internal-cell")
            return { local: binding.local, kind: "callable" as const };
          if (
            input.filesByPath
              .get(binding.to.modulePath)
              ?.module.queryNodes.has(binding.to.localName)
          )
            return { local: binding.local, kind: "plain" as const };
          const key = kinds.index.locals.get(binding.to.modulePath)?.get(binding.to.localName);
          const target = key === undefined ? undefined : kinds.index.decls.get(key);
          // Anything else (a component, a collection) keeps the unclassified callable that may be
          // a class: route callable analysis refuses such a read.
          const kind = target === undefined ? "unsupported" : kinds.importKind(target);
          return kind === "unsupported" ? { local: binding.local } : { local: binding.local, kind };
        });
      // The imports a held value's code may call: another unit's function, class or value, and an
      // ESM function (an ESM value has no call summary; a call through one refuses).
      const reachableLocals = new Set(
        source.bindings.flatMap((binding) => {
          if (binding.kind === "environment") return [];
          if (binding.kind === "internal-cell") {
            const kind = linkedImports.find((row) => row.local === binding.local)?.kind;
            return kind === "plain" || kind === "cell" ? [] : [binding.local];
          }
          const key = kinds.index.imports.get(source.path)?.get(binding.local);
          const target = key === undefined ? undefined : kinds.index.decls.get(key);
          const kind = target === undefined ? undefined : kinds.importKind(target);
          return kind === "callable" || kind === "class" ? [binding.local] : [];
        }),
      );
      const statements = moduleStatements(source.module);
      const body = source.body.map((index) => statements[index]!);
      const heldValues = heldValuesOf(source.path, body);
      const authorities = authoritiesOf(source.path, imports);
      const foreignImports = foreignImportsOf(source.path, imports, input.knownPaths);
      const key = `${JSON.stringify([
        source.path,
        source.body,
        linkedImports,
        authorities.capabilityImports,
        authorities.tableImports,
        authorities.drizzleOperatorImports,
        authorities.collectionOperationImports,
        foreignImports,
        relaxed,
        heldValues,
      ])}`;
      const cached = LINKED_MODULE_FACTS_V1.get(source.module);
      if (
        cached?.key === key &&
        cached.collectionReads.every(([name, text]) => collectionReadNow(name) === text)
      ) {
        collectionReadsByPath.set(source.path, cached.collectionReads);
        return cached.facts;
      }
      workCount("service.linked-effects.unit-analyses");
      const collectionNames = new Set<string>();
      let facts: LinkedModuleEffectFacts;
      try {
        facts = analyzeLinkedModuleFacts(
          { ...source.module, children: body },
          {
            modulePath: source.path,
            linkedImports,
            ...(heldValues.length === 0 ? {} : { heldValues }),
            storedParameters: storedParametersOf(source.module),
            ...(authorities.capabilityImports.length === 0
              ? {}
              : { capabilityImports: authorities.capabilityImports }),
            ...(authorities.tableImports.length === 0
              ? {}
              : { tableImports: authorities.tableImports }),
            ...(authorities.drizzleOperatorImports.length === 0
              ? {}
              : { drizzleOperatorImports: authorities.drizzleOperatorImports }),
            collectionOperationImports: authorities.collectionOperationImports,
            collections: authorities.collections,
            collectionRead: (name) => collectionNames.add(name),
            ...(foreignImports.length === 0 ? {} : { foreignImports, grants: OPEN_TIER_GRANTS }),
            ...(relaxed
              ? { plainGlobals: RELAXED_SERVER_PLAIN_GLOBALS, relaxedMembers: true }
              : {}),
          },
        );
      } catch (error) {
        refuseLinkedAnalyzerError(error, source.path, "unsupported-construct");
      }
      const valueCalls = linkedValueCalls(body, {
        valueImports: new Set(
          linkedImports.flatMap((row) => (row.kind === "value" ? [row.local] : [])),
        ),
        callables: new Set(
          linkedImports.flatMap((row) => (reachableLocals.has(row.local) ? [row.local] : [])),
        ),
        heldValues: new Set(heldValues),
        definitions: new Set(Object.keys(facts.directFunctions)),
      });
      if (valueCalls.length > 0) {
        facts = Object.freeze({ ...facts, lexicalCalls: [...facts.lexicalCalls, ...valueCalls] });
      }
      const collectionReads: CollectionReadsV1 = Object.freeze(
        [...collectionNames]
          .sort(canonicalBytewiseCompare)
          .map((name) => Object.freeze([name, collectionReadNow(name)] as const)),
      );
      LINKED_MODULE_FACTS_V1.set(source.module, { key, facts, collectionReads });
      collectionReadsByPath.set(source.path, collectionReads);
      return facts;
    });

  // The summary of one used ESM export; null when it has none (a collection, or a live value,
  // which is read and not called: a call through it finds none in the unit's projection).
  const summaryOf = (
    row: GateNfPlan["esmRequiredExports"][number],
  ): DeferredV1<Signature | null> => {
    const key = JSON.stringify([row.modulePath, row.exportName, row.callAbi]);
    const cached = summaries.get(key);
    if (cached !== undefined) return cached;
    const computed = deferredV1((): Signature | null => {
      const file = input.filesByPath.get(row.modulePath);
      if (file === undefined) {
        refuseLinked([
          Object.freeze({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
            fault: "user" as const,
            reason: "unsupported-external-binding" as const,
            modulePath: row.modulePath,
            localName: row.exportName,
            repair: Object.freeze({
              id: "choose-supported-execution-profile",
              params: Object.freeze({
                reason: "unsupported-external-binding",
                binding: row.exportName,
              }),
            }),
          }),
        ]);
      }
      // A default import's summary is its declaration's: analysis keys callables by local name.
      const localName =
        exportedDeclarationLocalNameV1(file.module.nf, row.exportName) ?? row.exportName;
      if (file.module.entityNodes.has(localName)) return null;
      if (row.callAbi !== LINKED_CALL_ABI) return null;
      let signature: Signature | undefined;
      try {
        // The project's callable analysis roots only server functions. A plain ESM helper called
        // by interpreted server code is analyzed as its own root: the declarations it reaches plus
        // its module's top-level code that runs at load (an IIFE initializer), not declarations it
        // does not reach (a client component). A refusal there refuses the binding. A server
        // function missing from that analysis is a fault of the analysis, so it is not re-analyzed.
        const reanalyze =
          input.project.serverCallableAnalysis !== undefined &&
          !file.module.serverTierFnNodes.has(localName) &&
          !input.project.serverCallableAnalysis.closures.some(
            (closure) =>
              closure.root.modulePath === file.path && closure.root.localName === localName,
          );
        const { serverCallableAnalysis: _precomputed, ...unanalyzed } = input.project;
        signature = projectServerRouteProjections({
          project: reanalyze ? unanalyzed : input.project,
          carrierPath: file.path,
          routeNames: [localName],
          routeModuleByName: new Map([[localName, file.path]]),
          effectsAnalysis,
        }).get(localName)?.envelope;
      } catch (error) {
        if (!(error instanceof EffectsRejectError) && !(error instanceof PublishError)) throw error;
        refuseUnsupportedLinked(
          row.modulePath,
          "unsupported-external-binding",
          row.exportName,
          error.message,
        );
      }
      if (signature === undefined) {
        refuseLinked([
          Object.freeze({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
            fault: "user" as const,
            reason: "unsupported-external-binding" as const,
            modulePath: row.modulePath,
            localName: row.exportName,
            repair: Object.freeze({
              id: "choose-supported-execution-profile",
              params: Object.freeze({
                reason: "unsupported-external-binding",
                binding: row.exportName,
              }),
            }),
          }),
        ]);
      }
      return signature;
    });
    summaries.set(key, computed);
    return computed;
  };

  const units = new Map<string, LinkedUnitEffectsResult>();
  const unitOf = (
    source: NfUnitEffectsSourceV1,
    context: Parameters<InterpretedUnitEffectsProducerV1["unit"]>[1],
  ): LinkedUnitEffectsResult => {
    collectionReadsByPath.delete(source.path);
    const analysis = analysisOf(source);
    analyses.set(source.path, analysis);
    // A refused analysis or summary is raised by `raise`; until then the unit has no rows and
    // names the module whose deferred refusal the publisher reports.
    const unavailable: LinkedUnitEffectsResult = {
      ok: false,
      diagnostics: [
        Object.freeze({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
          fault: "user" as const,
          reason: "unsupported-construct" as const,
          modulePath: source.path,
          repair: Object.freeze({
            id: "choose-supported-execution-profile",
            params: Object.freeze({ reason: "unsupported-construct", binding: source.path }),
          }),
        }),
      ],
    };
    if (!analysis.ok) return unavailable;
    // By local slot: each used external row with the ESM module it targets. A binding and the
    // summary it reads name that module: two ESM modules may export one name.
    const used = new Map<
      string,
      { readonly row: (typeof source.usedExternals)[number]; readonly modulePath: string }
    >();
    const external: ExternalEffectSummary[] = [];
    for (const row of source.usedExternals) {
      const modulePath = externalModulePathOfV1(input.filesByPath, input.knownPaths, row);
      // A row that names no module gets no effect rows; the ESM graph faults on it (`graphOf`).
      if (modulePath === undefined) return unavailable;
      used.set(row.localSlot, { row, modulePath });
      if (row.callAbi !== LINKED_CALL_ABI) continue;
      // The successor refuses an unsupported slot's row before the record is used.
      if ("refused" in serverExternalBinding(bindingFacts, modulePath, row.exportName))
        return unavailable;
      if (!effectsAnalysis) continue;
      const summaryKey = JSON.stringify([modulePath, row.exportName, row.callAbi]);
      usedSummaries.add(summaryKey);
      const summary = summaryOf({ modulePath, exportName: row.exportName, callAbi: row.callAbi });
      if (!summary.ok) return unavailable;
      if (summary.value === null) continue;
      external.push({
        target: { kind: "same-image", partitionId: ESM_PARTITION },
        targetModulePath: modulePath,
        exportName: row.exportName,
        callAbi: LINKED_CALL_ABI,
        signature: summary.value,
      });
    }
    const bindings: LinkedBinding[] = source.bindings.map((binding) => {
      const from = { modulePath: source.path, localName: binding.local };
      if (binding.kind === "internal-cell") return { kind: "internal-cell", from, to: binding.to };
      if (binding.kind === "environment") {
        return {
          kind: "environment",
          from,
          slot: binding.slot,
          bindingClass: binding.bindingClass,
        };
      }
      const target = used.get(binding.slot);
      if (target === undefined)
        throw publishFault(
          `linked unit ${JSON.stringify(source.path)} binds an unused external slot`,
        );
      return {
        kind: "external-export",
        from,
        target: target.row.target,
        targetModulePath: target.modulePath,
        exportName: target.row.exportName,
        callAbi: target.row.callAbi,
      };
    });
    workCount("service.linked-effects.unit-projections");
    const result = projectLinkedUnitEffects({
      modulePath: source.path,
      facts: analysis.value,
      bindings,
      exports: source.exports,
      entries: context.entries.map((entry) => ({
        entryId: entry.entryId,
        target: { modulePath: entry.modulePath, localName: entry.exportName },
        callAbi: LINKED_CALL_ABI,
      })),
      imported: context.imported,
      external,
    });
    if (!result.ok) return result;
    const previous = LINKED_UNIT_EFFECTS_V1.get(source.module);
    if (previous !== undefined && sameLinkedUnitEffectsV1(previous, result.value))
      return { ok: true, value: previous };
    LINKED_UNIT_EFFECTS_V1.set(source.module, result.value);
    return result;
  };

  return {
    producer: {
      unit: (source, context) => {
        const result = unitOf(source, context);
        units.set(source.path, result);
        return result;
      },
      collectionReads: (path) => collectionReadsByPath.get(path),
      collectionReadNow,
    },
    key: (modulePath) => {
      const file = input.filesByPath.get(modulePath);
      if (file === undefined) return "absent";
      const authorities = authoritiesOf(modulePath, file.imports);
      // Every candidate ESM export's summary: an edit there re-prepares this unit (its importer).
      const signatures: unknown[] = [];
      for (const binding of effectsAnalysis ? file.imports : []) {
        const target = resolveSpecifier(modulePath, binding.specifier, input.knownPaths);
        const targetFile = target === null ? undefined : input.filesByPath.get(target);
        if (target === null || targetFile === undefined) continue;
        const selected = applicationInterpretedSelectionV1(
          targetFile.module.nf,
          target,
          input.defaults,
        );
        // A target interpreted on the server is no ESM export of the server image.
        if (selected.ok && selected.server === "interpreter") continue;
        const bound = serverExternalBinding(bindingFacts, target, binding.imported);
        if ("refused" in bound || bound.callAbi !== LINKED_CALL_ABI) continue;
        const summary = summaryOf({
          modulePath: target,
          exportName: binding.imported,
          callAbi: bound.callAbi,
        });
        signatures.push([
          target,
          binding.imported,
          summary.ok ? (summary.value ?? null) : "refused",
        ]);
      }
      // Another module's declarations decide this module's import kinds and which of its exports
      // are held values. The collection roster is not here: the successor checks the names the
      // unit's analysis read (`collectionReads`).
      const { collections: _roster, ...imported } = authorities;
      return JSON.stringify([
        imported,
        signatures,
        linkedKindsOf(modulePath),
        heldValuesOf(modulePath, moduleStatements(file.module.nf)),
      ]);
    },
    raise: () => {
      for (const path of [...analyses.keys()].sort(canonicalBytewiseCompare)) {
        const analysis = analyses.get(path)!;
        if (!analysis.ok) throw analysis.error;
      }
      for (const key of [...usedSummaries].sort(canonicalBytewiseCompare)) {
        const summary = summaries.get(key);
        if (summary !== undefined && !summary.ok) throw summary.error;
      }
    },
  };
}

/** The server NF record of one publication and the ESM image graph around it. */
interface InterpretedServerRecordV1 {
  readonly prepared: PreparedNfRecord;
  readonly execution: QualifiedSharedNfExecution;
  readonly effects: Extract<RecordEffectsResult, { readonly ok: true }>;
  readonly serverGraph: ReturnType<typeof serverModuleGraph>;
  /**
   * The modules the server NF record interprets, a unit or not (a module that runs nothing on the
   * server has none): the ESM image serves none of their routes and roots none of them.
   */
  readonly interpreted: ReadonlySet<string>;
  /** The unit modules that own server code: the ESM graph never emits them. */
  readonly recordOwned: ReadonlySet<string>;
  readonly esmModuleRoutes: readonly Extract<CurrentRouteOwnership, { executor: "module" }>[];
}

/** The owner pass's interpreted server projection: its session prepares the server units. */
export interface InterpretedServerPublicationV1 {
  /** Selection refusals of the session: no projection is prepared. */
  readonly refused?: readonly NfDiagnostic[];
  readonly prepare: (producer: InterpretedProjectionProducerV1) => InterpretedProjectionOutcomeV1;
  /** Modules whose rows read project-wide facts this edit changed (the collection roster). */
  readonly volatile?: readonly string[];
}

/** A cold server projection over one derived project, for publications without an owner session. */
function coldServerProjectionV1(
  project: DerivedProject,
  defaults: AdmissionConfigurationV1,
  serverOnlyModules: ReadonlySet<string>,
): InterpretedServerPublicationV1["prepare"] {
  const files = new Map(project.files.map((file) => [file.path, file] as const));
  const paths = Object.freeze([...files.keys()].sort(canonicalBytewiseCompare));
  const port: InterpretedFactsPortV1 = Object.freeze({
    configurationKey: canonicalJsonText({
      defaultExecutor: defaults.defaultExecutor,
      interpreterProfile: defaults.interpreterProfile,
      ssr: defaults.ssr,
    }),
    paths: () => paths,
    module: (path: string) => {
      const file = files.get(path);
      return file === undefined ? undefined : applicationInterpretedModuleV1(file, defaults);
    },
    imports: (path: string) => files.get(path)?.imports,
    importers: () => {
      throw publishFault("a cold server projection reads no reverse import edges");
    },
    selection: (path: string) => {
      const file = files.get(path);
      if (file === undefined)
        throw publishFault(`interpreted selection: no module ${JSON.stringify(path)}`);
      return applicationInterpretedSelectionV1(file.module.nf, path, defaults);
    },
    serverOnlyModule: (path: string) => serverOnlyModules.has(path),
    // The rows of `facts.resolutions`, read from each module's own NF.
    capabilityImports: (path: string) =>
      resolutionOwnerInputsV1(path, files.get(path)).some((row) =>
        isReservedCapabilitySpecifier(row.specifier),
      ),
    compiledServerLinks: true,
  });
  return (producer) => {
    const staged = interpretedSuccessorStageV1({
      facts: port,
      predecessor: { kind: "opening" },
      serverPartitionId: producer.partitionId,
    });
    if (!staged.ok) refuseLinked(staged.diagnostics);
    return prepareInterpretedProjectionV1(staged.stage, producer);
  };
}

/**
 * The server NF record of one publication: the successor's server
 * projection with this publication's route rows, unit effects and ESM bridges. The units fix the
 * used rows; the ESM server graph is built from them; host bindings come from its bridges.
 * Undefined when no declaration is server-owned.
 */
function interpretedServerRecordV1(input: {
  readonly project: DerivedProject;
  readonly admissionConfiguration: AdmissionConfigurationV1;
  readonly profile: NfExecutionProfile;
  readonly opts: BuildArtifactOptions;
  readonly carrierFile: DerivedProject["files"][number];
  readonly carrierPath: string;
  readonly artifactVersion: string;
  readonly completeProjectEntities: readonly EntityStatement[];
  readonly routes: readonly CurrentRouteOwnership[];
  readonly queryNamesBySourcePath: ReadonlyMap<string, readonly string[]>;
  readonly filesByPath: ReadonlyMap<string, DerivedProject["files"][number]>;
  readonly knownPaths: ReturnType<typeof projectPathSet>;
  readonly serverRows: InterpretedServerRowsOf;
  readonly interpreted?: InterpretedServerPublicationV1;
  readonly emission?: ServerAnalysisFrameV1;
  /**
   * The interpreted HTTP entries as record entries; their route files and the project's
   * server-only modules (whole-module graph roots of a cold projection), absent when the
   * publication supplied none.
   */
  readonly http: {
    readonly entries: readonly {
      readonly entryId: string;
      readonly modulePath: string;
      readonly exportName: string;
    }[];
    readonly files: ReadonlySet<string>;
    readonly serverOnly: readonly string[] | undefined;
  };
}): InterpretedServerRecordV1 | undefined {
  const { opts } = input;
  const effects = interpretedUnitEffectsV1({
    project: input.project,
    filesByPath: input.filesByPath,
    knownPaths: input.knownPaths,
    defaults: input.admissionConfiguration,
  });
  type Graph = Pick<
    InterpretedServerRecordV1,
    "serverGraph" | "interpreted" | "recordOwned" | "esmModuleRoutes"
  > & {
    readonly key: string;
  };
  let graph: Graph | undefined;
  const interpretedServerPaths: ReadonlySet<string> = new Set(
    input.project.files.flatMap((file) => {
      const selection = applicationInterpretedSelectionV1(
        file.module.nf,
        file.path,
        input.admissionConfiguration,
      );
      return selection.ok && selection.server === "interpreter" ? [file.path] : [];
    }),
  );
  const graphOf = (units: ReadonlyMap<string, NfPreparedUnit>): Graph => {
    // Modules whose server code the record runs: the ESM graph never emits them. An interpreted
    // module that owns nothing there (its code is client-only, or runs in the ESM image; a unit or
    // none) is no graph root, but compiled code that imports it gets it emitted.
    const recordOwned: ReadonlySet<string> = new Set(
      [...units].flatMap(([path, unit]) => (unit.unit.owned.length > 0 ? [path] : [])),
    );
    // A query neither of whose modules has record server code is the ESM image's (the query check
    // in `partitionedVersionArtifactV1`): its modules are graph roots even when they are units.
    const references = new Map(
      (opts.nativeSolidDataOperations?.operations.serverReferences ?? []).map((row) => [
        row.serverReferenceId,
        row,
      ]),
    );
    const esmQueryModules = new Set<string>();
    for (const query of opts.nativeSolidDataOperations?.operations.queries ?? []) {
      const source =
        query.declarationOccurrencePath === undefined
          ? references.get(query.sourceServerReferenceId)
          : undefined;
      if (
        source === undefined ||
        recordOwned.has(source.modulePath) ||
        recordOwned.has(query.modulePath)
      )
        continue;
      esmQueryModules.add(query.modulePath).add(source.modulePath);
    }
    const byLocal = (
      left: { readonly importingModulePath: string; readonly localName: string },
      right: typeof left,
    ) =>
      canonicalBytewiseCompare(left.importingModulePath, right.importingModulePath) ||
      canonicalBytewiseCompare(left.localName, right.localName);
    const usedExports = new Map<
      string,
      { readonly modulePath: string; readonly exportName: string }
    >();
    for (const unit of units.values()) {
      for (const row of unit.usedExternals) {
        const modulePath = externalModulePathOfV1(input.filesByPath, input.knownPaths, row);
        if (modulePath === undefined)
          throw publishFault(`used external slot ${JSON.stringify(row.localSlot)} names no module`);
        usedExports.set(`${modulePath}\0${row.exportName}\0${row.callAbi}`, {
          modulePath,
          exportName: row.exportName,
        });
      }
    }
    const esmRequiredExports = [...usedExports.values()].sort(
      (left, right) =>
        canonicalBytewiseCompare(left.modulePath, right.modulePath) ||
        canonicalBytewiseCompare(left.exportName, right.exportName),
    );
    const environment = [...units.values()].flatMap((unit) => unit.usedEnvironment).sort(byLocal);
    const esmModuleRoutes = input.routes.filter(
      (route): route is Extract<CurrentRouteOwnership, { executor: "module" }> =>
        route.executor === "module" && !interpretedServerPaths.has(route.modulePath),
    );
    const routeNamesBySourcePath = new Map<string, string[]>(
      [...input.queryNamesBySourcePath].map(([path, names]) => [path, [...names]] as const),
    );
    for (const route of esmModuleRoutes) {
      const names = routeNamesBySourcePath.get(route.modulePath) ?? [];
      names.push(route.exportName);
      routeNamesBySourcePath.set(route.modulePath, names);
    }
    const serverGraph = serverModuleGraph({
      contextMode: opts.contextMode,
      nodeBuiltinImports: opts.nodeBuiltinImports === true,
      bareImports: opts.bareImports ?? RELEASE_PACKAGES_ONLY,
      interpreterProfiles: new Map(
        [...units].map(([path, unit]) => [path, unit.unit.profile] as const),
      ),
      carrier: input.carrierFile.module,
      carrierPath: input.carrierPath,
      project: input.project,
      completeProjectEntities: input.completeProjectEntities,
      version: input.artifactVersion,
      routeNames: esmModuleRoutes.map((route) => route.exportName),
      excludedSourcePaths: recordOwned,
      interpretedServerPaths,
      // Every interpreted module, not only the record's units: one that runs nothing on the server
      // (the carrier included) is emitted only when compiled code imports it.
      nonRootSourcePaths:
        esmQueryModules.size === 0
          ? interpretedServerPaths
          : new Set([...interpretedServerPaths].filter((path) => !esmQueryModules.has(path))),
      additionalRootPaths: [
        ...esmModuleRoutes.map((route) => route.modulePath),
        ...esmRequiredExports.map((row) => row.modulePath),
        ...(opts.nativeSolidDataOperations?.operations.serverReferences ?? [])
          .filter((reference) => reference.transport === "query")
          .map((reference) => reference.modulePath),
        ...input.queryNamesBySourcePath.keys(),
      ],
      routeNamesBySourcePath,
      ...(opts.nativeSolidDataOperations === undefined
        ? {}
        : { nativeReferences: opts.nativeSolidDataOperations.operations.serverReferences }),
      interpreterEnvironment: environment,
      ...(input.emission === undefined ? {} : { emission: input.emission }),
      ...(opts.outsideModules === undefined ? {} : { outsideModules: opts.outsideModules }),
    });
    // The bridges' exact bytes: a changed bridge rewrites every row it installs.
    const bridges = [
      ...new Set(environment.map((row) => serverInterpreterEnvironmentModulePath(row.specifier))),
    ]
      .sort(canonicalBytewiseCompare)
      .map((path) => [
        path,
        serverGraph.modules[path] === undefined
          ? null
          : serverInterpreterLibraryId(serverGraph.modules[path]!),
      ]);
    return {
      serverGraph,
      interpreted: interpretedServerPaths,
      recordOwned,
      esmModuleRoutes,
      key: JSON.stringify(bridges),
    };
  };
  const base = applicationInterpretedServerProducerV1({
    defaults: input.admissionConfiguration,
    commit: input.admissionConfiguration.commit,
    linkedProfile: input.profile,
    bindingFacts: applicationServerBindingFactsOf(input.project),
    routes: input.routes,
    httpEntries: input.http.entries,
    serverRows: input.serverRows,
    effects: effects.producer,
    effectsKey: effects.key,
    ...(input.interpreted?.volatile === undefined ? {} : { volatile: input.interpreted.volatile }),
    hostBindings: (used, profileOf) => {
      if (graph === undefined) throw publishFault("server host bindings precede their ESM bridges");
      const modules = [...new Set(used.map((row) => row.importingModulePath))].map(
        (modulePath) => ({ modulePath, profile: profileOf(modulePath) }),
      );
      return serverInterpreterHostBindings(
        { environment: used } as unknown as PartitionManifest,
        modules,
        graph.serverGraph.modules,
      );
    },
    tablesKey: "esm-bridges",
  });
  const producer: InterpretedProjectionProducerV1 = Object.freeze({
    ...base,
    tables: (units: ReadonlyMap<string, NfPreparedUnit>) => (graph = graphOf(units)).key,
  });
  if (input.interpreted?.refused !== undefined) refuseLinked(input.interpreted.refused);
  let prepare = input.interpreted?.prepare;
  if (prepare === undefined) {
    // The owner session's server-only set, never a second derivation.
    if (input.http.files.size > 0 && input.http.serverOnly === undefined) {
      throw publishFault(
        "a cold server projection of interpreted HTTP entries needs the project's server-only modules",
      );
    }
    prepare = coldServerProjectionV1(
      input.project,
      input.admissionConfiguration,
      new Set([...input.http.files, ...(input.http.serverOnly ?? [])]),
    );
  }
  const outcome = prepare(producer);
  if (!outcome.ok) {
    if (outcome.stage === "effects") effects.raise();
    refuseLinked(outcome.diagnostics);
  }
  if (outcome.successor === null) return undefined;
  if (graph === undefined || outcome.successor.effects === null) {
    throw publishFault("the interpreted server successor skipped its ESM bridges or effects");
  }
  // Compiled server code that imports a module the server NF record owns would need it
  // in both images; the ESM image emits no module for it, so it would fail at load. One refusal
  // per interpreted module, naming its compiled importers (`users`).
  const importers = new Map<string, string[]>();
  for (const [importer, targets] of graph.serverGraph.projectEdges) {
    for (const target of targets) {
      if (graph.recordOwned.has(target))
        importers.set(target, [...(importers.get(target) ?? []), importer]);
    }
  }
  if (importers.size > 0) {
    refuseLinked(
      [...importers]
        .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
        .map(([path, users]) =>
          Object.freeze({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
            fault: "user" as const,
            reason: "ownership-overlap" as const,
            modulePath: path,
            repair: Object.freeze({
              id: "choose-supported-execution-profile",
              params: Object.freeze({
                reason: "ownership-overlap",
                binding: path,
                users: Object.freeze([...new Set(users)].sort(canonicalBytewiseCompare)),
              }),
            }),
          }),
        ),
    );
  }
  return Object.freeze({
    prepared: outcome.successor.prepared,
    execution: outcome.successor.execution,
    effects: outcome.successor.effects,
    serverGraph: graph.serverGraph,
    interpreted: graph.interpreted,
    recordOwned: graph.recordOwned,
    esmModuleRoutes: graph.esmModuleRoutes,
  });
}

/**
 * Gate composition that derives a module-grain linked partition and the
 * complementary ESM image. Ordinary session publication supplies the one
 * product execution profile to this function.
 */
export async function buildPartitionedVersionArtifact(
  input: BuildPartitionedVersionArtifactInput,
): Promise<VersionArtifact> {
  const routeMetadata = new Map<string, ModuleRouteMetadataV1>();
  const adopted: string[] = [];
  const artifact = await partitionedVersionArtifactV1(input, routeMetadata, adopted);
  input.routeMetadata?.finish(routeMetadata.keys());
  ARTIFACT_ROUTE_METADATA.set(artifact, routeMetadata);
  if (adopted.length > 0) {
    const served = servedRoutePathsV1(artifact);
    for (const path of adopted) {
      if (routeMetadata.get(path)!.routes.some((route) => !served.has(route.path)))
        throw new ClientAnalysisRestoreRejectedError(
          "restored route metadata has an unserved route",
        );
    }
  }
  if (input.base.uiPlan !== undefined) ARTIFACT_UI_PLANS.set(artifact, input.base.uiPlan);
  return artifact;
}

async function partitionedVersionArtifactV1(
  input: BuildPartitionedVersionArtifactInput,
  /** Receives the metadata of every route module the route-metadata frame reused or retained. */
  routeMetadata: Map<string, ModuleRouteMetadataV1>,
  /** Receives every route module whose metadata the frame restored. */
  adoptedRouteMetadata: string[],
): Promise<VersionArtifact> {
  workCount("service.server-artifact-build");
  workCount(
    "service.server-artifact-build.server-operations",
    input.base.serverOperations?.length ?? 0,
  );
  // An image of a file-pages project without its page structure would restore no page tree.
  if (
    (input.admissionConfiguration?.routing?.pages === "files") !==
    (input.base.filePages !== undefined)
  ) {
    throw new TypeError(
      "file-page structure must accompany exactly the file-pages admission configuration",
    );
  }
  const completeProjectEntities = completeProjectEntityStatements(input.project);
  const initialOpts: BuildArtifactOptions = {
    ...input.base,
    project: input.project,
    ...(input.admissionConfiguration?.nodeBuiltinImports === true
      ? { nodeBuiltinImports: true }
      : {}),
    ...(input.admissionConfiguration !== undefined &&
    !effectsAnalysisEnabledV1(input.admissionConfiguration)
      ? { effectsAnalysis: false as const }
      : {}),
  };
  const carrierPath = initialOpts.modulePath ?? input.project.files[0]!.path;
  const opts = initialOpts;
  refuseBrowserServerRender(opts, carrierPath);
  const knownPaths = projectPathSet(input.project.files);
  const filesByPath = new Map(input.project.files.map((file) => [file.path, file] as const));
  const carrierFile = input.project.files.find((file) => file.path === carrierPath);
  if (carrierFile === undefined) {
    throw publishFault(`carrier ${JSON.stringify(carrierPath)} is absent from the derived project`);
  }
  const routes = classifyCurrentRoutes(input.project, opts);
  // Public query wrappers and HTTP handlers are not routes, but the graph's route-name map is
  // also the emitter's exact export-preservation roster for each root module.
  const queryNamesBySourcePath = new Map<string, string[]>();
  for (const query of opts.nativeSolidDataOperations?.operations.queries ?? []) {
    if (query.declarationOccurrencePath !== undefined) continue;
    const names = queryNamesBySourcePath.get(query.modulePath) ?? [];
    names.push(query.exportName);
    queryNamesBySourcePath.set(query.modulePath, names);
  }
  // A compiled HTTP entry roots its route file, which keeps the method export and runs the
  // file's own imports, as upstream evaluates it. An interpreted one is an entry of the
  // server NF record, whose declaration graph roots its handler.
  const httpEntries = imageHttpEntriesV1(input, filesByPath);
  for (const entry of httpEntries.compiled) {
    const names = queryNamesBySourcePath.get(entry.file) ?? [];
    if (!names.includes(entry.export)) names.push(entry.export);
    queryNamesBySourcePath.set(entry.file, names);
  }
  const artifactVersion = opts.publication?.versionId ?? carrierFile.module.nf.id;
  // Each route module's route metadata, derived once (no per-route graph, encoding or admission):
  // the source of the image routes and of the interpreted server units' route rows.
  // A failure is kept and raised where the image routes are composed, after the linked refusals.
  const currentArtifacts = new Map<string, CurrentRouteArtifact>();
  const currentArtifactOf = (path: string): CurrentRouteArtifact => {
    const cached = currentArtifacts.get(path);
    if (cached !== undefined) return cached;
    const file = filesByPath.get(path);
    if (file === undefined)
      throw publishFault(`current route module ${JSON.stringify(path)} is absent`);
    let built: CurrentRouteArtifact;
    try {
      built = {
        ok: true,
        artifact: retainedModuleRouteMetadataV1(
          input.routeMetadata,
          routeMetadata,
          adoptedRouteMetadata,
          file,
          {
            ...opts,
            project: input.project,
            publication: { versionId: artifactVersion, carrierPath: path },
            imports: file.imports,
            modulePath: path,
          },
          completeProjectEntities,
          filesByPath,
          knownPaths,
        ),
      };
    } catch (error) {
      built = { ok: false, error };
    }
    currentArtifacts.set(path, built);
    return built;
  };
  const serverRows = interpretedServerRowsOfV1({ opts, filesByPath, currentArtifactOf });
  const unsupportedProfile = (): never =>
    refuseLinked([
      Object.freeze({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
        fault: "user" as const,
        reason: "unsupported-profile" as const,
        modulePath: carrierPath,
        repair: Object.freeze({
          id: "choose-supported-execution-profile" as const,
          params: Object.freeze({
            reason: "unsupported-profile",
            executionProfileId: input.profile.id,
          }),
        }),
      }),
    ]);
  let linked: InterpretedServerRecordV1 | undefined;
  if (input.admissionConfiguration === undefined) {
    const bounded = deriveServerPartitionPlan({
      project: input.project,
      routes,
      profile: input.profile,
    });
    if (!bounded.ok) refuseLinked(bounded.diagnostics);
    // A bounded partition has no shared execution profile, so no host installs it.
    if (bounded.linked !== undefined) unsupportedProfile();
  } else {
    linked = interpretedServerRecordV1({
      project: input.project,
      admissionConfiguration: input.admissionConfiguration,
      profile: input.profile,
      opts,
      carrierFile,
      carrierPath,
      artifactVersion,
      completeProjectEntities,
      routes,
      queryNamesBySourcePath,
      filesByPath,
      knownPaths,
      serverRows,
      ...(input.interpreted === undefined ? {} : { interpreted: input.interpreted }),
      ...(input.emission === undefined ? {} : { emission: input.emission }),
      http: {
        entries: httpEntries.interpreted.map((entry) =>
          Object.freeze({
            entryId: fileRouteHttpEntryIdV1(
              input.http!.projectScope,
              input.admissionConfiguration!.routing!.directory,
              entry.relPath,
              entry.method,
            ),
            modulePath: entry.file,
            exportName: entry.export,
          }),
        ),
        files: httpEntries.files,
        serverOnly: input.http?.serverOnly,
      },
    });
  }
  if (linked === undefined) {
    const currentRoutes = routes.filter(
      (route): route is Exclude<CurrentRouteOwnership, { executor: "host-auth" }> =>
        route.executor !== "host-auth",
    );
    const routePaths = [
      ...new Set([
        ...currentRoutes.map((route) => route.modulePath),
        ...queryNamesBySourcePath.keys(),
      ]),
    ].sort(canonicalBytewiseCompare);
    // The carrier-only build preserves no HTTP handler export.
    if (httpEntries.interpreted.length > 0)
      throw publishFault("interpreted HTTP entries have no server NF record");
    if (
      httpEntries.compiled.length === 0 &&
      (routePaths.length === 0 || (routePaths.length === 1 && routePaths[0] === carrierPath))
    ) {
      const artifact = buildArtifactWithCanonicalEntities(
        carrierFile.module,
        input.tenantId,
        opts,
        completeProjectEntities,
        input.emission === undefined ? {} : { emission: input.emission },
      );
      const entities = mergeArtifactEntityStatements(
        completeProjectEntities,
        artifact.entities ?? [],
      );
      const frozenEntities = Object.freeze(entities);
      const contributorProjection =
        opts.serverOperations === undefined
          ? null
          : projectServerContributorProjectionV1({
              rows: opts.serverOperations,
              entities: frozenEntities,
              callableAnalysis: opts.project.serverCallableAnalysis!,
              serverModules: artifact.serverModules,
            });
      const finalArtifact = Object.freeze({
        ...artifact,
        ...(frozenEntities.length === 0
          ? {}
          : {
              entities: frozenEntities,
              ...(contributorProjection === null
                ? { canonicalProject: artifact.canonicalProject ?? envelopeOf(input.project) }
                : {}),
            }),
        ...(frozenEntities.length === 0 || artifact.serverModules === undefined
          ? {}
          : {
              serverTableEntities: tableEntitiesForStatements(frozenEntities),
            }),
        ...(artifact.serverModules === undefined
          ? {}
          : { serverCollectionFacts: shapeProjectionV1(frozenEntities).collectionFacts }),
        ...(contributorProjection === null
          ? {}
          : { canonicalProject: contributorProjection.canonicalProject }),
        ...boundHttpEntryTableV1(input, httpEntries, undefined, artifactVersion),
      });
      if (contributorProjection !== null) {
        retainServerOperationContributorProjectionV1(finalArtifact, contributorProjection);
      }
      return retainPartitionedClaimOwnersV1(
        finalArtifact,
        { nf: null, effects: null },
        opts.nativeSolidDataOperations,
        input.encodingPieces,
      );
    }

    // A project with noncarrier routes needs the multi-module ESM assembly even
    // when it has no native operation payload. Build that image from the same
    // admitted route and project graph.
    const graphCarrierPath = routePaths[0]!;
    const graphCarrier = filesByPath.get(graphCarrierPath)!;
    const routeNamesBySourcePath = new Map<string, string[]>(
      [...queryNamesBySourcePath].map(([path, names]) => [path, [...names]] as const),
    );
    for (const route of currentRoutes) {
      if (route.executor !== "module") continue;
      const names = routeNamesBySourcePath.get(route.modulePath) ?? [];
      names.push(route.exportName);
      routeNamesBySourcePath.set(route.modulePath, names);
    }
    const serverGraph = serverModuleGraph({
      contextMode: opts.contextMode,
      nodeBuiltinImports: opts.nodeBuiltinImports === true,
      bareImports: opts.bareImports ?? RELEASE_PACKAGES_ONLY,
      carrier: graphCarrier.module,
      carrierPath: graphCarrierPath,
      project: input.project,
      completeProjectEntities,
      version: artifactVersion,
      routeNames: [],
      additionalRootPaths: routePaths,
      routeNamesBySourcePath,
      ...(opts.nativeSolidDataOperations === undefined
        ? {}
        : { nativeReferences: opts.nativeSolidDataOperations.operations.serverReferences }),
      ...(input.emission === undefined ? {} : { emission: input.emission }),
      ...(opts.outsideModules === undefined ? {} : { outsideModules: opts.outsideModules }),
    });
    // Each route module contributes its route metadata; the complete graph above is the only
    // server-module emission and the final artifact is admitted once.
    const currentArtifactsByPath = new Map<string, ModuleRouteMetadataV1>();
    workCount("service.server-artifact-route-builds", routePaths.length);
    for (const path of routePaths) {
      const current = currentArtifactOf(path);
      if (!current.ok) throw current.error;
      currentArtifactsByPath.set(path, current.artifact);
    }
    const publishedRoutes = currentRoutes.map((route) => {
      const published = currentArtifactsByPath
        .get(route.modulePath)
        ?.routes.find((candidate) => candidate.path === serverRoutePathOf(route.routeId));
      if (published === undefined) {
        throw publishFault(
          `current route metadata is absent for ${JSON.stringify(route.modulePath)}#${JSON.stringify(route.routeId)}`,
        );
      }
      if (
        route.executor === "module" &&
        (published.handler.kind !== "module" ||
          published.handler.module !== serverOutputPath(route.modulePath, artifactVersion))
      ) {
        throw publishFault(
          `current route ${JSON.stringify(published.path)} does not name its module's output`,
        );
      }
      return published;
    });
    let carriedEntities = mergeArtifactEntityStatements(
      completeProjectEntities,
      serverGraph.entities,
    );
    for (const current of currentArtifactsByPath.values()) {
      carriedEntities = mergeArtifactEntityStatements(carriedEntities, current.entities ?? []);
    }
    // The carrier's fields beside the routes, graph and entities replaced below.
    const base = buildArtifactWithCanonicalEntities(
      carrierFile.module,
      input.tenantId,
      opts,
      completeProjectEntities,
      { graph: "skip", contributorProjection: false },
    );
    const frozenCarriedEntities = Object.freeze(carriedEntities);
    const contributorProjection =
      opts.serverOperations === undefined
        ? null
        : projectServerContributorProjectionV1({
            rows: opts.serverOperations,
            entities: frozenCarriedEntities,
            callableAnalysis: opts.project.serverCallableAnalysis!,
            serverModules: serverGraph.modules,
          });
    const finalArtifact = Object.freeze({
      ...base,
      routes: Object.freeze(publishedRoutes),
      serverModules: serverGraph.modules,
      serverModuleFacts: serverGraph.moduleFacts,
      environmentNames: serverGraph.environmentNames,
      serverPackages: serverGraph.packages,
      ...(serverGraph.packageIdentity === undefined
        ? {}
        : { serverPackageIdentity: serverGraph.packageIdentity }),
      serverTableEntities: tableEntitiesForStatements(frozenCarriedEntities),
      serverCollectionFacts: shapeProjectionV1(frozenCarriedEntities).collectionFacts,
      ...(frozenCarriedEntities.length === 0 ? {} : { entities: frozenCarriedEntities }),
      // The contributor projection; without server analysis, the complete project.
      ...(contributorProjection !== null
        ? { canonicalProject: contributorProjection.canonicalProject }
        : opts.serverOperations !== undefined ||
            (base.canonicalProject === undefined &&
              frozenCarriedEntities.length === 0 &&
              publishedRoutes.length === 0)
          ? {}
          : { canonicalProject: base.canonicalProject ?? envelopeOf(input.project) }),
      ...boundHttpEntryTableV1(input, httpEntries, serverGraph, artifactVersion),
    });
    if (contributorProjection !== null) {
      retainServerOperationContributorProjectionV1(finalArtifact, contributorProjection);
    }
    return retainPartitionedClaimOwnersV1(
      finalArtifact,
      { nf: null, effects: null },
      opts.nativeSolidDataOperations,
      input.encodingPieces,
    );
  }
  const {
    serverGraph,
    interpreted,
    recordOwned,
    esmModuleRoutes,
    prepared,
    execution,
    effects: projected,
  } = linked;
  const serverTableEntities = tableEntitiesForStatements(completeProjectEntities);
  // A query whose source or declaring module has server code in the NF record is served
  // only by its source entry's server unit row; without that row neither the ESM image nor the
  // record serves it. A unit that owns no server code leaves the query to the ESM image.
  {
    const operations = opts.nativeSolidDataOperations?.operations;
    const sources = new Map(
      (operations?.serverReferences ?? []).map((row) => [row.serverReferenceId, row]),
    );
    for (const query of operations?.queries ?? []) {
      // A component-scoped query has no server producer to serve it.
      if (query.declarationOccurrencePath !== undefined) continue;
      const source = sources.get(query.sourceServerReferenceId);
      if (
        source === undefined ||
        (!recordOwned.has(source.modulePath) && !recordOwned.has(query.modulePath))
      )
        continue;
      if (
        prepared.units
          .get(source.modulePath)
          ?.unit.server?.queries.some((row) => row.queryId === query.queryId) === true
      )
        continue;
      refuseLinked([
        Object.freeze({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
          fault: "user" as const,
          reason: "unsupported-external-binding" as const,
          modulePath: query.modulePath,
          localName: query.exportName,
          repair: Object.freeze({
            id: "choose-supported-execution-profile",
            params: Object.freeze({
              reason: "unsupported-external-binding",
              binding: query.exportName,
            }),
          }),
        }),
      ]);
    }
  }
  const admitted = { record: prepared.admitted };
  const qualified = { execution };

  const currentArtifactsByPath = new Map<string, ModuleRouteMetadataV1>();
  const currentRoutePaths = new Set([
    ...esmModuleRoutes.map((route) => route.modulePath),
    ...prepared.record.entries.map((entry) => entry.modulePath),
  ]);
  for (const path of [...currentRoutePaths].sort(canonicalBytewiseCompare)) {
    const current = currentArtifactOf(path);
    if (!current.ok) refuseLinkedAnalyzerError(current.error, path, "unsupported-construct");
    currentArtifactsByPath.set(path, current.artifact);
  }
  let carriedEntities = mergeArtifactEntityStatements(
    completeProjectEntities,
    serverGraph.entities,
  );
  for (const currentArtifact of currentArtifactsByPath.values()) {
    carriedEntities = mergeArtifactEntityStatements(
      carriedEntities,
      currentArtifact.entities ?? [],
    );
  }

  const currentRouteOf = (
    modulePath: string,
    routeId: string,
  ): VersionArtifact["routes"][number] => {
    const published = currentArtifactsByPath
      .get(modulePath)
      ?.routes.find((candidate) => candidate.path === serverRoutePathOf(routeId));
    if (published === undefined) {
      throw publishFault(
        `current route metadata is absent for ${JSON.stringify(modulePath)}#${JSON.stringify(routeId)}`,
      );
    }
    return published;
  };
  const retainedRoutes = routes.filter(
    (route): route is Extract<CurrentRouteOwnership, { executor: "module" }> =>
      route.executor === "module" && !interpreted.has(route.modulePath),
  );
  const publishedRoutes: VersionArtifact["routes"] = retainedRoutes.map((route) => {
    const published = currentRouteOf(route.modulePath, route.routeId);
    if (published.handler.kind !== "module") {
      throw publishFault(
        `current route ${JSON.stringify(route.routeId)} changed executor classification`,
      );
    }
    return {
      ...published,
      handler: {
        ...published.handler,
        module: serverOutputPath(route.modulePath, artifactVersion),
      },
    };
  });
  const nfProto = new TextEncoder().encode(encodeToString(carrierFile.module.nf));
  // The record and units travel beside the image and accepted history stores them;
  // this process retains them as their issuer.
  retainIssuedServerRecord(
    Object.freeze({
      id: prepared.id,
      record: prepared.record,
      recordBytes: prepared.recordBytes,
      recordParts: prepared.recordParts,
      units: new Map([...prepared.units.values()].map((unit) => [unit.id, unit.bytes])),
    }),
  );
  const frozenCarriedEntities = Object.freeze(carriedEntities);
  const contributorProjection =
    opts.serverOperations === undefined
      ? null
      : projectServerContributorProjectionV1({
          rows: opts.serverOperations,
          entities: frozenCarriedEntities,
          callableAnalysis: opts.project.serverCallableAnalysis!,
          serverModules: serverGraph.modules,
        });
  const artifact: VersionArtifact = Object.freeze({
    v: artifactVersion,
    ...(opts.effectsAnalysis === false ? { effectsAnalysis: false as const } : {}),
    ...(opts.filePages === undefined ? {} : { filePages: opts.filePages }),
    ...(opts.uiPlan === undefined
      ? {}
      : { uiArtifact: encodeUiArtifactV1(emittedUiPlanV1(opts.uiPlan)) }),
    carrier: Object.freeze({
      path: opts.publication?.carrierPath ?? carrierPath,
      moduleId: carrierFile.module.nf.id,
    }),
    tenantId: input.tenantId,
    emitterAbi:
      opts.contextMode === "explicit-browser"
        ? BROWSER_MODULE_EMITTER_ABI
        : SERVER_MODULE_EMITTER_ABI,
    routes: publishedRoutes,
    residue: [],
    serverModules: serverGraph.modules,
    serverModuleFacts: serverGraph.moduleFacts,
    // The native graph's reads and the record units' kept statements' reads.
    environmentNames: Object.freeze(
      [
        ...new Set([
          ...serverGraph.environmentNames,
          ...unitEnvironmentReadNamesV1(prepared.units.values()),
        ]),
      ].sort(),
    ),
    serverPackages: serverGraph.packages,
    ...(serverGraph.packageIdentity === undefined
      ? {}
      : { serverPackageIdentity: serverGraph.packageIdentity }),
    serverTableEntities,
    serverCollectionFacts: shapeProjectionV1(frozenCarriedEntities).collectionFacts,
    ...(frozenCarriedEntities.length === 0 ? {} : { entities: frozenCarriedEntities }),
    // Analysis data, not executable units: the modules the server reads (operation and callable
    // closures, emitted ESM modules, collection owners), as the ESM image carries them. A module
    // the server reads nothing of stays out, so its edit leaves the image unchanged. A build
    // without server analysis (no operation rows) names no contributors and keeps the project.
    ...(opts.serverOperations === undefined
      ? { canonicalProject: envelopeOf(input.project) }
      : contributorProjection === null
        ? {}
        : { canonicalProject: contributorProjection.canonicalProject }),
    nfProto,
    // The image commits interpreted code by reference through the record id.
    serverRecordId: prepared.id,
    ...boundHttpEntryTableV1(input, httpEntries, serverGraph, artifactVersion, {
      recordId: prepared.id,
      entryIds: new Set(prepared.record.entries.map((entry) => entry.entryId)),
      externalModulePaths: [
        ...new Set(prepared.record.externalTargets.map((row) => row.targetModulePath)),
      ],
    }),
    ...withAssets(uiAssets(opts.assets, opts.uiPlan)),
    ...(opts.serverOperations === undefined
      ? {}
      : {
          serverOperations: projectServerOperationArtifactRows(opts.serverOperations, {
            version: artifactVersion,
            path: carrierPath,
            module: carrierFile.module,
            project: input.project,
          }),
          ...serverOperationArtifactPinsFieldV1(opts.serverOperations),
        }),
    ...(opts.nativeSolidDataOperations === undefined
      ? {}
      : {
          nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
            opts.nativeSolidDataOperations,
          ),
        }),
  });
  if (input.admission !== "deferred") {
    const [admissionFailure] = admitPreviewArtifact(artifact);
    if (admissionFailure !== undefined) {
      throw publishFault(
        `linked partition artifact failed preview admission (${admissionFailure.code}): ` +
          admissionFailure.message,
      );
    }
  }
  if (contributorProjection !== null) {
    retainServerOperationContributorProjectionV1(artifact, contributorProjection);
  }
  return retainPartitionedClaimOwnersV1(
    artifact,
    {
      nf: Object.freeze({ admitted: admitted.record, execution: qualified.execution, prepared }),
      effects: projected,
    },
    opts.nativeSolidDataOperations,
    input.encodingPieces,
  );
}

/**
 * Convert the parse-owned reserved import roster into the analyzer/runtime
 * capability vocabulary. The authored local is retained exactly: aliases are
 * lexical identity, while the path is the capability authority it denotes.
 */

interface ServerRouteProjection {
  readonly envelope: Signature;
  readonly capabilityImports: readonly CapabilityImport[];
  readonly tableImports: readonly TableImport[];
  readonly drizzleOperatorImports: readonly DrizzleOperatorImport[];
}

interface ProjectServerRouteProjectionInput {
  readonly project: DerivedProject;
  readonly carrierPath: string;
  readonly routeNames: readonly string[];
  readonly routeModuleByName?: ReadonlyMap<string, string>;
  readonly nativeReferences?: readonly NativeServerReferenceRecord[];
  /** `admission.effectsAnalysis`, for a project derived without its server callable analysis. */
  readonly effectsAnalysis: boolean;
}

interface InlineNativeRoute {
  readonly reference: NativeServerReferenceRecord;
  readonly declaration: NormNode;
  readonly site: NormalizedInlineServerFunctionSite;
}

/** The inline server function sites, with offsets into its source, of the project module at `path`. */
function sourceInlineSitesOf(
  project: DerivedProject,
  path: string,
): readonly NormalizedInlineServerFunctionSite[] {
  const owner = projectFileAtPathV1(project, path);
  if (owner === undefined) throw publishFault("inline server function source owner is absent");
  const sites = authenticatedInlineServerFunctionSitesOf(normalizedSourceFileForDerivedV1(owner));
  if (sites === null)
    throw publishFault("inline server function source owner is not authenticated");
  return sites;
}

/** Resolve a generated native export back to its one admitted inline body. */
function inlineNativeRouteOf(
  project: DerivedProject,
  modulePath: string,
  exportName: string,
  expectedReference?: NativeServerReferenceRecord,
): InlineNativeRoute | undefined {
  const projectReferences = [
    ...(project.nativeServerReferences?.references ?? []),
    ...(project.nativeRouterQueryReferences?.serverReferences ?? []),
  ].filter(
    (reference) => reference.modulePath === modulePath && reference.exportName === exportName,
  );
  const references = expectedReference === undefined ? projectReferences : [expectedReference];
  if (references.length === 0) return undefined;
  const file = project.files.find((candidate) => candidate.path === modulePath);
  const sites = file === undefined ? [] : sourceInlineSitesOf(project, modulePath);
  const matches =
    file === undefined
      ? []
      : references.flatMap((reference) =>
          sites
            // By occurrence as well as content: one module may hold the same inline body twice.
            .filter(
              (site) =>
                site.declarationId === reference.declarationId &&
                nativeDirectiveFunctionId(site.subject) === reference.callableId,
            )
            .map((site) => ({ reference, site })),
        );
  if (matches.length === 0) return undefined;
  const canonicalMatches =
    expectedReference === undefined
      ? projectReferences
      : projectReferences.filter(
          (reference) =>
            reference.serverReferenceId === expectedReference.serverReferenceId &&
            reference.transport === expectedReference.transport &&
            reference.callableId === expectedReference.callableId &&
            reference.declarationId === expectedReference.declarationId &&
            reference.callableVersion === expectedReference.callableVersion,
        );
  if (
    references.length !== 1 ||
    matches.length !== 1 ||
    file === undefined ||
    canonicalMatches.length !== 1
  ) {
    throw publishFault(
      `native route ${JSON.stringify(exportName)} has ${matches.length} canonical inline bodies`,
    );
  }
  const match = matches[0]!;
  const declaration = nodeAtPath(file.module.nf, match.site.nodePath);
  if (
    declaration === undefined ||
    !InlineServerFunction.is(declaration) ||
    declaration.id !== match.reference.declarationId
  ) {
    throw publishFault(
      `native route ${JSON.stringify(exportName)} lost its canonical inline declaration`,
    );
  }
  return Object.freeze({ ...match, declaration });
}

/**
 * Project-aware direct-call closure for native routes.
 *
 * Each declaration's effects come from `analyzeLinkedModuleFacts`. This join supplies the
 * missing project edge: a bare call to a named/aliased project import reaches
 * that declaration's already-analyzed signature and import authority. An
 * imported callable used as data (`const f = helper`, callback argument,
 * return, property) is deliberately outside the supported closure and refuses
 * KST_HELPER_CALL_TARGET_UNRESOLVED. Guessing whether it later runs would either under-grant or union an
 * unreachable helper.
 */
function projectServerRouteProjections(
  input: ProjectServerRouteProjectionInput,
): ReadonlyMap<string, ServerRouteProjection> {
  const roots = input.routeNames.flatMap((localName) => {
    const modulePath = input.routeModuleByName?.get(localName) ?? input.carrierPath;
    const file = input.project.files.find((candidate) => candidate.path === modulePath);
    const declaration = file?.module.serverTierFnNodes.get(localName);
    return declaration !== undefined &&
      isServerModuleExport(declaration) &&
      serverModuleExportCallable(declaration) === undefined
      ? []
      : [Object.freeze({ modulePath, localName })];
  });
  const analysis =
    input.project.serverCallableAnalysis ??
    analyzeProjectServerCallables(input.project, roots, input.effectsAnalysis);
  const analyzedRoots = new Set(roots.map((root) => `${root.modulePath}\0${root.localName}`));
  const out = new Map<string, ServerRouteProjection>();
  for (const routeName of input.routeNames) {
    const path = input.routeModuleByName?.get(routeName) ?? input.carrierPath;
    const namedClosures = analysis.closures.filter(
      (closure) => closure.root.modulePath === path && closure.root.localName === routeName,
    );
    if (!analyzedRoots.has(`${path}\0${routeName}`)) {
      // A callable-less server-module export. Off mode gives every project route the open
      // authority: one the derivation analyzed (an operation row's evaluated binding) takes its
      // open closure; any other binds its module's table and operator imports.
      if (input.effectsAnalysis) continue;
      if (namedClosures.length === 0) {
        const file = input.project.files.find((candidate) => candidate.path === path);
        const imports = analysisImportAuthoritiesOf(input.project, path, file?.imports ?? []);
        out.set(
          routeName,
          Object.freeze({
            envelope: openAuthoritySignature(routeName),
            capabilityImports: OPEN_AUTHORITY_CAPABILITY_IMPORTS,
            tableImports: imports.tableImports,
            drizzleOperatorImports: imports.drizzleOperatorImports,
          }),
        );
        continue;
      }
    }
    const inlineRoute = inlineNativeRouteOf(
      input.project,
      path,
      routeName,
      input.nativeReferences?.find(
        (reference) => reference.modulePath === path && reference.exportName === routeName,
      ),
    );
    const inlineClosure =
      inlineRoute === undefined
        ? undefined
        : serverInlineCallableAnalysisV1(analysis, inlineRoute.reference.callableId);
    const closures = [...namedClosures, ...(inlineClosure === undefined ? [] : [inlineClosure])];
    if (closures.length !== 1) {
      throw publishFault(
        `native route ${JSON.stringify(routeName)} has ${closures.length} canonical callable closures`,
      );
    }
    const closure = closures[0]!;
    if (
      inlineRoute !== undefined &&
      closure.declarationId !== inlineRoute.reference.declarationId
    ) {
      throw publishFault(
        `native route ${JSON.stringify(routeName)} disagrees with its canonical inline callable`,
      );
    }
    out.set(
      routeName,
      Object.freeze({
        envelope:
          inlineRoute === undefined
            ? closure.envelope
            : Object.freeze({ ...closure.envelope, name: routeName }),
        capabilityImports: closure.capabilityImports,
        tableImports: closure.tableImports,
        drizzleOperatorImports: closure.drizzleOperatorImports,
      }),
    );
  }
  return out;
}

interface ServerModuleGraph {
  readonly entry: string;
  readonly modules: Readonly<Record<string, string>>;
  /** Exact authored modules visited by the post-elision server graph. */
  readonly sourcePaths: readonly string[];
  /** Each visited authored module's post-elision project imports, excluded targets included. */
  readonly projectEdges: ReadonlyMap<string, readonly string[]>;
  /** Each emitted authored module's re-import facts, by output path. */
  readonly moduleFacts: Readonly<Record<string, ServerModuleReloadFactsV1>>;
  readonly packages: readonly string[];
  /**
   * The dependency identity {@link packages} link under (`BareImportRule.identity`), present
   * exactly when the graph links a package: the same package names under another dependency state
   * are another image.
   */
  readonly packageIdentity?: string;
  readonly tableEntities: Readonly<Record<string, string>>;
  readonly entities: readonly EntityStatement[];
  /** The sorted unique environment names the emitted authored modules read. */
  readonly environmentNames: readonly string[];
}

interface ServerModuleGraphInput {
  readonly contextMode?: "node-async-local" | "explicit-browser";
  /** Native authored Node builtin opt-in; see `BuildArtifactOptions.nodeBuiltinImports`. */
  readonly nodeBuiltinImports: boolean;
  /** See `BuildArtifactOptions.bareImports`. */
  readonly bareImports: BareImportRule;
  /**
   * The interpreter profile of each interpreted module; a module without a row is strict. Strict
   * package bindings keep the strict roster.
   */
  readonly interpreterProfiles?: ReadonlyMap<string, InterpreterProfile>;
  readonly carrier: DerivedModule;
  readonly carrierPath: string;
  readonly project: DerivedProject;
  readonly completeProjectEntities: readonly EntityStatement[];
  readonly version: string;
  readonly routeNames: readonly string[];
  readonly excludedSourcePaths?: ReadonlySet<string>;
  /**
   * Modules that are no graph roots (the modules the server NF record interprets); one is
   * emitted only when an emitted module imports it.
   */
  readonly nonRootSourcePaths?: ReadonlySet<string>;
  readonly interpreterEnvironment?: PartitionManifest["environment"];
  readonly additionalRootPaths?: readonly string[];
  /**
   * Modules the server NF record interprets: its statement join decides which of their top-level
   * statements the server runs, so the image's unloaded-module check skips them.
   */
  readonly interpretedServerPaths?: ReadonlySet<string>;
  readonly routeNamesBySourcePath?: ReadonlyMap<string, readonly string[]>;
  readonly nativeReferences?: readonly NativeServerReferenceRecord[];
  /** Retained per-module emission; absent, every visited module is emitted. */
  readonly emission?: ServerAnalysisFrameV1;
  /** The project's modules outside `project` (an addressed build), read by KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE alone. */
  readonly outsideModules?: readonly DerivedProject["files"][number][];
}

/**
 * The image runs a module only when server code imports it, so a module outside it runs in the
 * browser alone. Refuses KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE for the first of its top-level statements that declare nothing
 * and that the server would depend on (`unloadedServerStatements`): one naming `globalThis`, or
 * naming, directly or through its module's declarations, an import from a module the server runs
 * (the image's modules and the server NF record's). Running it in the browser alone would leave
 * the server's copy of that state unchanged. The NF record's statement join decides the modules it
 * interprets. An addressed build reads the project's other modules too (`outsideModules`), so a
 * warm build refuses what a cold one does; each module's reach is walked once per NF.
 */
function refuseUnloadedServerStatementsV1(
  input: ServerModuleGraphInput,
  files: ReadonlyMap<string, DerivedProject["files"][number]>,
  knownSourcePaths: ReadonlySet<string>,
  loaded: ReadonlySet<string>,
): void {
  const outside = input.outsideModules ?? [];
  let paths: ReadonlySet<string> | undefined;
  const serverRuns = (path: string) =>
    loaded.has(path) ||
    input.excludedSourcePaths?.has(path) === true ||
    input.nonRootSourcePaths?.has(path) === true;
  // The refusal names the first module by path, as a cold build of the complete project does.
  let first: { file: DerivedProject["files"][number]; statement: NormNode } | undefined;
  const visit = (file: DerivedProject["files"][number]): void => {
    const path = file.path;
    if (first !== undefined && canonicalBytewiseCompare(path, first.file.path) > 0) return;
    if (serverRuns(path) || input.interpretedServerPaths?.has(path) === true) return;
    const [statement] = unloadedServerStatements(file.module.nf, file.imports, (binding) => {
      paths ??=
        outside.length === 0
          ? knownSourcePaths
          : new Set([...knownSourcePaths, ...outside.map((row) => row.path)]);
      const target = resolveSpecifier(path, binding.specifier, paths);
      return target !== null && serverRuns(target);
    });
    if (statement !== undefined) first = { file, statement: statement as NormNode };
  };
  for (const file of files.values()) visit(file);
  for (const file of outside) visit(file);
  if (first !== undefined) {
    const { file, statement } = first;
    const path = file.path;
    const index = moduleStatements(file.module.nf).indexOf(statement);
    const occurrence = authenticatedAuthoredSourceOccurrencesOf(
      normalizedSourceFileForDerivedV1(file),
    )?.find(
      (row) =>
        row.occurrencePath.length === 1 &&
        row.occurrencePath[0] === index &&
        row.contentId === statement.id,
    );
    const line =
      occurrence === undefined
        ? undefined
        : file.module.source.slice(0, occurrence.start).split("\n").length;
    throw new PublisherUserError(
      "KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE",
      `the top-level statement ${line === undefined ? `#${index + 1}` : `at line ${line}`} of ` +
        `${JSON.stringify(path)} changes state the server reads, but the server does not load ` +
        `${JSON.stringify(path)}: no server code imports it`,
      {
        id: "move-load-time-write-to-server-code",
        params: { module: path, statement: index, ...(line === undefined ? {} : { line }) },
      },
    );
  }
}

const CAPABILITY_MODULE_PATHS: Readonly<Record<string, string>> = Object.freeze({
  "karst/auth": "__karst/capabilities/auth.js",
  "karst/db": "__karst/capabilities/db.js",
  "karst/storage": "__karst/capabilities/storage.js",
});

const SERVER_REACTIVE_DATA_MODULE_PATH = "__karst/reactive-data.js";
const SERVER_DATABASE_SCHEMA_MODULE_PATH = "__karst/db-schema.js";

function serverReactiveDataModuleSource(): string {
  return [
    'const LIVE_REFRESH_SOURCE = Symbol.for("karst.reactive-data.refresh-source.v1");',
    'const REACTIVE_DATA_PROVIDER = Symbol.for("karst.reactive-data.provider.v1");',
    "function selectedProvider() {",
    "  const provider = globalThis[REACTIVE_DATA_PROVIDER];",
    '  return provider !== null && typeof provider === "object" && provider.revision === 1 && typeof provider.refresh?.subscribe === "function"',
    "    ? provider.refresh",
    "    : null;",
    "}",
    "export function withLiveRefresh(queryRef) {",
    "  const wrapped = function (...args) {",
    "    const provider = selectedProvider();",
    "    const run = () => Reflect.apply(queryRef, this, args);",
    '    return typeof provider?.invoke === "function" ? provider.invoke(queryRef, args, run) : run();',
    "  };",
    "  Object.defineProperties(wrapped, {",
    "    [LIVE_REFRESH_SOURCE]: { configurable: false, enumerable: false, writable: false, value: queryRef },",
    "    key: { configurable: true, enumerable: true, get: () => queryRef.key },",
    "    keyFor: { configurable: true, enumerable: true, get: () => queryRef.keyFor },",
    "  });",
    "  return wrapped;",
    "}",
    "export function withOptimism(actionRef) { return actionRef; }",
    'export function createOptimisticView() { throw new TypeError("managed display is unavailable in server operation modules"); }',
    "",
  ].join("\n");
}

/**
 * The interpreted server's `@solidjs/router` bridge when server code binds `query`. A server
 * unit's Router query declaration evaluates to its key-only value: `key` and `keyFor(...)` follow
 * the transport key rule the client, SSR and compiled server modules use (`createTransportQuery`),
 * and the source never runs. The query census refuses every server-code reference other than
 * `key` and `keyFor(...)` at derivation (KST_ROUTER_QUERY_SOURCE_INVALID `lost-reference`), so a call of the value is an
 * unreachable guard: a KST_QUERY_CAPABILITY_INVALID `server-query-called` system fault.
 */
function serverInterpreterRouterBridgeSource(
  otherNames: readonly string[],
  runtimeSpecifier: string,
): string {
  return [
    ...(otherNames.length === 0
      ? []
      : [
          `export { ${[...otherNames].sort(canonicalBytewiseCompare).join(", ")} } from "@solidjs/router";`,
        ]),
    'import { query as routerQuery } from "@solidjs/router";',
    `import { createTransportQuery } from ${JSON.stringify(runtimeSpecifier)};`,
    "export function query(source, name) {",
    "  const keys = createTransportQuery(routerQuery, () => undefined, name);",
    "  const refuse = () => {",
    '    throw Object.assign(new TypeError("KST_QUERY_CAPABILITY_INVALID: Router query " + JSON.stringify(name) + " was called in interpreted server code, which derivation admits only for key and keyFor"), {',
    '      code: "KST_QUERY_CAPABILITY_INVALID", fault: "system",',
    '      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason: "server-query-called" }) }),',
    "    });",
    "  };",
    "  return Object.freeze(Object.defineProperties(refuse, {",
    "    key: { value: keys.key, enumerable: true },",
    "    keyFor: { value: Object.freeze((...args) => keys.keyFor(...args)), enumerable: true },",
    "  }));",
    "}",
    "",
  ].join("\n");
}

/** Every export the generated `karst/db` module can carry. */
const DATABASE_CAPABILITY_EXPORTS: readonly string[] = Object.freeze([
  "drizzle",
  "collection",
  "transaction",
  ...COLLECTION_OPERATION_NAMES,
]);

/**
 * The capability module exports an import reads. A namespace import (`"*"`) reads every export
 * the ESM namespace exposes: all of `karst/db`, `asSystem` and `currentUser` of `karst/auth`, and
 * `Storage` of `karst/storage`. Both executors share this, so a namespace adds the whole set at
 * once and an added member never changes the module.
 */
function capabilityExportNames(specifier: string, importedName: string): readonly string[] {
  if (importedName !== "*") return [importedName];
  if (specifier === "karst/db") return DATABASE_CAPABILITY_EXPORTS;
  return [
    ...(RESERVED_MODULE_NAMED_EXPORTS.get(specifier) ?? [
      RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER.get(specifier)!,
    ]),
  ];
}

/**
 * A package's interpreter bridge. A namespace import reads the package's own ESM namespace object,
 * `default` included, under the export name `"*"`.
 */
function serverInterpreterLibraryBridgeSource(
  specifier: string,
  names: ReadonlySet<string>,
): string {
  const from = JSON.stringify(specifier);
  const named = [...names].filter((name) => name !== "*").sort(canonicalBytewiseCompare);
  return [
    ...(names.has("*")
      ? [`import * as namespace from ${from};`, 'export { namespace as "*" };']
      : []),
    ...(named.length === 0 ? [] : [`export { ${named.join(", ")} } from ${from};`]),
    "",
  ].join("\n");
}

function capabilityModuleSource(
  specifier: string,
  importedNames: readonly string[],
  version: string,
): string {
  const path = RESERVED_CAPABILITY_PATH_BY_SPECIFIER.get(specifier);
  if (path === undefined) {
    throw new ModuleUnavailableError(
      version,
      "invalid-layout",
      `reserved capability ${JSON.stringify(specifier)} has no semantic path`,
      { specifier },
    );
  }
  if (specifier === "karst/db") {
    const names = new Set(importedNames);
    const supported = new Set(DATABASE_CAPABILITY_EXPORTS);
    const unknown = [...names].filter((name) => !supported.has(name));
    if (unknown.length > 0) {
      throw new ModuleUnavailableError(
        version,
        "invalid-layout",
        `reserved database module requests unknown exports ${JSON.stringify(unknown)}`,
        { specifier },
      );
    }
    return [
      `export { ${[...names].map((name) => (name === "drizzle" ? "collectionDrizzle as drizzle" : name)).join(", ")} } from "../runtime.js";`,
      "",
    ].join("\n");
  }
  return [
    'import { createCapabilityNamespace } from "../runtime.js";',
    ...importedNames.map((name) =>
      specifier === "karst/auth" && name === "asSystem"
        ? 'import { asSystem } from "../runtime.js";\nexport { asSystem };'
        : `export const ${name} = createCapabilityNamespace(${JSON.stringify(path)});`,
    ),
    "",
  ].join("\n");
}

/** The last generated schema module and the TypeScript source it was transpiled from. */
let SERVER_DATABASE_SCHEMA_MODULE:
  | {
      readonly projection: ReturnType<typeof projectShape>;
      readonly schemaSource: string;
      readonly source: string;
    }
  | undefined;

/** The latest shape projections, newest first, with the entity statements they project. */
const SHAPE_PROJECTIONS: {
  readonly entities: readonly EntityStatement[];
  readonly projection: ReturnType<typeof projectShape>;
}[] = [];

/**
 * `projectShape(entities)`, reused while the entity statements are equal: the projection reads
 * nothing else, and an artifact build projects the same collections several times.
 */
function shapeProjectionV1(entities: readonly EntityStatement[]): ReturnType<typeof projectShape> {
  const prior = SHAPE_PROJECTIONS.find((row) => sameValueV1(row.entities, entities));
  if (prior !== undefined) return prior.projection;
  const projection = projectShape(entities);
  // A copy: the caller's array is not the key's to change.
  SHAPE_PROJECTIONS.unshift(Object.freeze({ entities: Object.freeze([...entities]), projection }));
  if (SHAPE_PROJECTIONS.length > 4) SHAPE_PROJECTIONS.pop();
  return projection;
}

/**
 * The generated database schema module: a function of the schema source the complete entity
 * projection emits, so an edit that leaves every entity unchanged reuses the previous transpile.
 * A projection without entities is written as its transpiled bytes directly, so a collectionless
 * image never starts the TypeScript emitter (a process's first transpile costs 20–30 ms).
 */
function serverDatabaseSchemaModuleV1(projection: ReturnType<typeof projectShape>): string {
  if (projection.entities.length === 0) return entitylessServerDatabaseSchemaModuleV1(projection);
  if (SERVER_DATABASE_SCHEMA_MODULE?.projection === projection)
    return SERVER_DATABASE_SCHEMA_MODULE.source;
  const schemaSource = emitCollectionSchemaModule(projection, { profile: "karst" });
  if (SERVER_DATABASE_SCHEMA_MODULE?.schemaSource === schemaSource) {
    SERVER_DATABASE_SCHEMA_MODULE = Object.freeze({ ...SERVER_DATABASE_SCHEMA_MODULE, projection });
    return SERVER_DATABASE_SCHEMA_MODULE.source;
  }
  workCount("service.server-database-schema-transpile");
  const source = ts.transpileModule(schemaSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    fileName: "db-schema.ts",
  }).outputText;
  SERVER_DATABASE_SCHEMA_MODULE = Object.freeze({ projection, schemaSource, source });
  return source;
}

/**
 * The `ts.transpileModule` output of `emitCollectionSchemaModule` for a projection without
 * entities (karst profile): the unused `drizzle-orm/pg-core` import is elided
 * and the printer re-indents. A project service test asserts byte equality with the transpile.
 */
function entitylessServerDatabaseSchemaModuleV1(
  projection: ReturnType<typeof projectShape>,
): string {
  if (
    Object.keys(projection.collectionFacts.collections).length !== 0 ||
    Object.keys(projection.validators).length !== 0
  ) {
    throw new TypeError("an entityless database schema projection carries collections");
  }
  return [
    "function __karstFreeze(value) {",
    '    if (value !== null && typeof value === "object") {',
    "        for (const member of Object.values(value))",
    "            __karstFreeze(member);",
    "        Object.freeze(value);",
    "    }",
    "    return value;",
    "}",
    "const __karstCollectionSchema = __karstFreeze({",
    `    "generation": ${JSON.stringify(projection.collectionFacts.generation)},`,
    '    "collections": {}',
    "});",
    "const __karstEntities = __karstFreeze([]);",
    "const __karstTables = Object.freeze({});",
    "const __karstBinding = Object.freeze({",
    "    collectionSchema: __karstCollectionSchema,",
    "    entities: __karstEntities,",
    "    tables: __karstTables,",
    "});",
    `export { __karstBinding as ${collectionSchemaBindingExportName([])} };`,
    "",
  ].join("\n");
}

interface RetainedServerModuleEmissionV1 {
  readonly emitted: EmittedServerModule;
}

/** One module's emission as the restart snapshot stores it. */
interface RestoredServerModuleEmissionV1 {
  readonly source: string;
  readonly edges: readonly ServerModuleEdge[];
  readonly reload: ServerModuleOwnReloadFacts;
  readonly resolutions: EmittedServerModule["resolutions"];
  readonly environmentNames: readonly string[];
  readonly statements: readonly EntityStatement[];
  /** The stored unit, bound to the emission it restores so the next snapshot reuses it. */
  readonly unit: Uint8Array;
}

/** Restart snapshot server-module emissions of one accepted server artifact, by source path. */
export type ServerModuleEmissionRestoreV1 = ReadonlyMap<string, RestoredServerModuleEmissionV1>;

const SERVER_MODULE_EMISSION_UNIT_TAG = "server-module-emission/2";
/** Each server graph's emitted modules, by the graph's `modules` object (the artifact's). */
const SERVER_GRAPH_EMISSIONS = new WeakMap<
  object,
  readonly (readonly [sourcePath: string, emitted: EmittedServerModule])[]
>();
const SERVER_MODULE_EMISSION_UNITS = new WeakMap<EmittedServerModule, Uint8Array>();

/**
 * The restart snapshot units of `artifact`'s authored server-module emissions, one per emitted
 * module, or none when this process did not build its server graph. A unit holds the emission's
 * source, edges, re-import facts, resolutions and environment names and the entity statements of
 * its tables. Units
 * are cached per emission: a retained emission's charge includes its unit
 * ({@link retainedServerModuleEmissionV1}).
 */
export function serverModuleEmissionUnitsV1(artifact: VersionArtifact): readonly Uint8Array[] {
  const emissions =
    artifact.serverModules === undefined
      ? undefined
      : SERVER_GRAPH_EMISSIONS.get(artifact.serverModules);
  if (emissions === undefined) return [];
  return emissions.map(([path, emitted]) => {
    let unit = SERVER_MODULE_EMISSION_UNITS.get(emitted);
    if (unit === undefined) {
      unit = new TextEncoder().encode(
        JSON.stringify([
          SERVER_MODULE_EMISSION_UNIT_TAG,
          path,
          emitted.source,
          emitted.edges,
          [emitted.reload.loadEffects, emitted.reload.topLevelState, emitted.reload.foreignWrites],
          emitted.resolutions,
          emitted.environmentNames,
          emitted.tables.map((table) => table.statement),
        ]),
      );
      SERVER_MODULE_EMISSION_UNITS.set(emitted, unit);
    }
    return unit;
  });
}

function storedStringsV1(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw new TypeError(`${label} must be a string list`);
  return Object.freeze([...(value as string[])]);
}

function storedServerModuleEdgeV1(value: unknown): ServerModuleEdge {
  const edge = value as Record<string, unknown> | null;
  const text = (field: string): string => {
    const item = edge?.[field];
    if (typeof item !== "string") throw new TypeError(`stored server edge ${field} must be text`);
    return item;
  };
  switch (edge?.kind) {
    case "project":
      return Object.freeze({ kind: "project", path: text("path") });
    case "capability":
      return Object.freeze({
        kind: "capability",
        specifier: text("specifier"),
        importedNames: storedStringsV1(edge.importedNames, "stored capability names"),
      });
    case "reactive-data":
      return Object.freeze({ kind: "reactive-data" });
    case "database-schema":
      return Object.freeze({
        kind: "database-schema",
        importedNames: storedStringsV1(edge.importedNames, "stored schema names"),
      });
    case "package":
      return Object.freeze({ kind: "package", package: text("package") });
    default:
      throw new TypeError("stored server edge has an unknown kind");
  }
}

/**
 * Decode restart snapshot emission units; a malformed unit throws. Restored emissions become
 * served code only when the server artifact they link reproduces the accepted one.
 */
export function restoreServerModuleEmissionsV1(
  units: readonly Uint8Array[],
): ServerModuleEmissionRestoreV1 {
  const restored = new Map<string, RestoredServerModuleEmissionV1>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const unit of units) {
    const row = JSON.parse(decoder.decode(unit)) as unknown;
    if (!Array.isArray(row) || row.length !== 8 || row[0] !== SERVER_MODULE_EMISSION_UNIT_TAG)
      throw new TypeError("stored server module emission has another shape");
    const [, path, source, edges, reload, resolutions, environmentNames, statements] =
      row as unknown[];
    if (typeof path !== "string" || typeof source !== "string" || restored.has(path))
      throw new TypeError("stored server module emission needs one text source per path");
    if (
      !Array.isArray(edges) ||
      !Array.isArray(reload) ||
      reload.length !== 3 ||
      reload.some((fact) => typeof fact !== "boolean") ||
      !Array.isArray(resolutions) ||
      resolutions.some(
        (resolution) =>
          !Array.isArray(resolution) ||
          resolution.length !== 2 ||
          typeof resolution[0] !== "string" ||
          (resolution[1] !== null && typeof resolution[1] !== "string"),
      ) ||
      !Array.isArray(statements) ||
      statements.some((statement) => {
        const entity = statement as Record<string, unknown> | null;
        return (
          typeof entity !== "object" ||
          entity === null ||
          entity.stmt !== "entity" ||
          typeof entity.name !== "string"
        );
      })
    )
      throw new TypeError("stored server module emission has another shape");
    const [loadEffects, topLevelState, foreignWrites] = reload as boolean[];
    restored.set(
      path,
      Object.freeze({
        source,
        edges: Object.freeze(edges.map(storedServerModuleEdgeV1)),
        reload: Object.freeze({
          loadEffects: loadEffects!,
          topLevelState: topLevelState!,
          foreignWrites: foreignWrites!,
        }),
        resolutions: deepFreezeJsonV1(resolutions as [string, string | null][]),
        environmentNames: storedStringsV1(environmentNames, "stored environment names"),
        statements: deepFreezeJsonV1(statements as EntityStatement[]),
        unit,
      }),
    );
  }
  return restored;
}

function deepFreezeJsonV1<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreezeJsonV1(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * The emission `restored` stands for under `input`: its tables bind each statement to the
 * collection the current projection materializes, as emission does. Undefined when the
 * projection cannot materialize one; the module is then emitted, which refuses it.
 */
function restoredServerModuleEmissionV1(
  restored: RestoredServerModuleEmissionV1,
  input: EmitServerModuleInput,
): EmittedServerModule | undefined {
  const tables: EmittedServerModule["tables"][number][] = [];
  for (const statement of restored.statements) {
    const projection = input.projectionByEntity.get(statement.name);
    const collection = input.collectionByEntity.get(statement.name);
    if (
      projection === undefined ||
      collection === undefined ||
      collection.physicalTable !== `${projection.schema}.${projection.table}`
    )
      return undefined;
    tables.push(
      Object.freeze({ physical: collection.physicalTable, entity: statement.name, statement }),
    );
  }
  const emitted: EmittedServerModule = Object.freeze({
    source: restored.source,
    edges: restored.edges,
    reload: restored.reload,
    resolutions: restored.resolutions,
    environmentNames: restored.environmentNames,
    tables: Object.freeze(tables),
  });
  SERVER_MODULE_EMISSION_UNITS.set(emitted, restored.unit);
  return emitted;
}

const SERVER_EMISSION_MODULE_IDS = new WeakMap<NormNode, string>();

/**
 * A module's id in the server-emission frame: what an emission of an importing module reads from
 * it, its exported project imports (`declaringPath` routes an import through them). An emission
 * keys its own module by {@link serverEmissionSourceKeyV1}, so an edit to this module that leaves
 * its re-exports alone does not re-emit its importers.
 */
export function serverEmissionModuleIdV1(file: DerivedProject["files"][number]): string {
  const nf = file.module.nf;
  let id = SERVER_EMISSION_MODULE_IDS.get(nf);
  if (id !== undefined) return id;
  id = JSON.stringify(
    moduleStatements(nf).flatMap((node) =>
      !ImportDecl.is(node) || node.exported !== true
        ? []
        : [
            [
              ImportDecl.targetKind(node),
              ImportDecl.target(node),
              Array.from({ length: ImportDecl.bindingCount(node) }, (_, index) =>
                ImportDecl.bindingImported(node, index),
              ),
            ],
          ],
    ),
  );
  SERVER_EMISSION_MODULE_IDS.set(nf, id);
  return id;
}

const SERVER_EMISSION_SOURCE_DIGESTS = new WeakMap<DerivedModule, string>();
const SERVER_EMISSION_CLASSIFICATIONS = new WeakMap<
  DerivedModule,
  Readonly<{
    imports: readonly ImportBinding[];
    key: unknown;
  }>
>();

/**
 * Digest of the source `emitServerModule` reads from its module: the authored text with each
 * component function declaration replaced by its name, and the text of every inline server site.
 * The emitter strips such a declaration, so only its name (binding resolution of kept code) and
 * the inline server sites it holds, which the emitter lifts, reach the emitted bytes. KST_SERVER_FUNCTION_INVALID
 * refuses a site that captures a component binding, so a site's text and the module scope
 * determine its lifted function. Whole-file passes read component bodies too; a component or
 * module holding text they read keeps it ({@link WHOLE_MODULE_EMISSION_READS}). A span that does
 * not read as that declaration keeps its text.
 */
function serverEmissionSourceDigestV1(input: EmitServerModuleInput): string {
  const module = input.module;
  let digest = SERVER_EMISSION_SOURCE_DIGESTS.get(module);
  if (digest !== undefined) return digest;
  const source = module.source;
  const segments: string[] = [];
  if (WHOLE_MODULE_EMISSION_READS.module.test(source)) segments.push(source);
  else {
    const spans = [...module.componentSpans]
      .flatMap(([name, span]) => {
        const text = source.slice(span.start, span.end);
        const declaration = new RegExp(
          "^(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?function\\s*\\*?\\s*" +
            `${name.replace(/\$/gu, "\\$")}(?![\\p{ID_Continue}$\\u200c\\u200d])`,
          "u",
        );
        return declaration.test(text) &&
          text.endsWith("}") &&
          !WHOLE_MODULE_EMISSION_READS.component.test(text)
          ? [{ name, ...span }]
          : [];
      })
      .sort((left, right) => left.start - right.start);
    let at = 0;
    for (const span of spans) {
      if (span.start < at) throw publishFault("component source spans overlap");
      segments.push(source.slice(at, span.start), span.name);
      at = span.end;
    }
    segments.push(source.slice(at));
  }
  const sites = sourceInlineSitesOf(input.project, input.sourcePath).map((site) =>
    source.slice(site.startOffset, site.endOffset),
  );
  digest = hashCanonicalId("b3:", new TextEncoder().encode(JSON.stringify([segments, sites])));
  SERVER_EMISSION_SOURCE_DIGESTS.set(module, digest);
  return digest;
}

/**
 * Everything `emitServerModule` reads from its own module: the source digest
 * ({@link serverEmissionSourceDigestV1}) and the NF classification that selects kept statements.
 * A component edit can change another statement's classification: route-projection omissions
 * follow references.
 */
function serverEmissionSourceKeyV1(input: EmitServerModuleInput): unknown {
  const module = input.module;
  let classification = SERVER_EMISSION_CLASSIFICATIONS.get(module);
  if (classification?.imports !== input.imports) {
    classification = Object.freeze({
      imports: input.imports,
      key: [
        [...loweredTopLevelDeclarationNames(module.nf)],
        serverModuleProjectionOmissions(module.nf, input.imports).map((omission) => [
          omission.reason,
          declarationLocalNames(omission.declaration),
          (moduleStatements(module.nf) as readonly DeclNode[]).indexOf(omission.declaration),
        ]),
        [...module.componentNodes.keys()],
        [...module.entityNodes.keys()],
        [...module.queryNodes].map(([name, node]) => [name, node.kind]),
        moduleStatements(module.nf).flatMap((node) =>
          SideEffectImport.is(node)
            ? [[SideEffectImport.targetKind(node), SideEffectImport.target(node)]]
            : [],
        ),
      ],
    });
    SERVER_EMISSION_CLASSIFICATIONS.set(module, classification);
  }
  return [
    serverEmissionSourceDigestV1(input),
    classification.key,
    (() => {
      const boundaries = commitBoundariesOfModuleV1(input);
      return [
        [...boundaries.named].sort(([left], [right]) => canonicalBytewiseCompare(left, right)),
        boundaries.inline.map((row) => [row.nodePath, row.mode]),
      ];
    })(),
  ];
}

/**
 * Modules whose declarations an emission of `file` reads besides its own: the targets of its
 * project imports and, through re-exporting modules, each re-export's target (an import routed
 * through a re-export is emitted against the declaring module).
 */
function serverModuleEmissionReadsV1(
  file: DerivedProject["files"][number],
  files: ReadonlyMap<string, DerivedProject["files"][number]>,
  paths: ReadonlySet<string>,
): readonly string[] {
  const reads = new Set<string>();
  const pending: string[] = [];
  for (const binding of file.imports) {
    const target = resolveSpecifier(file.path, binding.specifier, paths);
    if (target !== null && !reads.has(target)) {
      reads.add(target);
      pending.push(target);
    }
  }
  while (pending.length > 0) {
    const current = files.get(pending.pop()!);
    if (current === undefined) continue;
    for (const node of moduleStatements(current.module.nf)) {
      if (
        !ImportDecl.is(node) ||
        node.exported !== true ||
        ImportDecl.targetKind(node) !== "project"
      )
        continue;
      const target = ImportDecl.target(node);
      if (!paths.has(target) || reads.has(target)) continue;
      reads.add(target);
      pending.push(target);
    }
  }
  return [...reads];
}

interface RetainedModuleRouteMetadataV1 {
  /** The artifact version the metadata was derived under. */
  readonly version: string;
  readonly metadata: ModuleRouteMetadataV1;
}

/** Every module `file` reaches through project imports, transitively. */
function transitiveImportPathsV1(
  file: DerivedProject["files"][number],
  files: ReadonlyMap<string, DerivedProject["files"][number]>,
  paths: ReadonlySet<string>,
): readonly string[] {
  const reads = new Set<string>();
  const pending = [file];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const binding of current.imports) {
      const target = resolveSpecifier(current.path, binding.specifier, paths);
      if (target === null || reads.has(target)) continue;
      reads.add(target);
      const next = files.get(target);
      if (next !== undefined) pending.push(next);
    }
  }
  return [...reads];
}

const ROWS_BY_MODULE_PATH = new WeakMap<
  readonly { readonly modulePath: string }[],
  ReadonlyMap<string, readonly unknown[]>
>();
const NO_ROWS: readonly never[] = Object.freeze([]);

/** The rows of `path`, in list order; a frozen list is grouped by module path once. */
function rowsAtModulePathV1<T extends { readonly modulePath: string }>(
  rows: readonly T[] | undefined,
  path: string,
): readonly T[] {
  if (rows === undefined) return NO_ROWS;
  if (!Object.isFrozen(rows)) return rows.filter((row) => row.modulePath === path);
  let byPath = ROWS_BY_MODULE_PATH.get(rows);
  if (byPath === undefined) {
    const groups = new Map<string, T[]>();
    for (const row of rows) {
      const group = groups.get(row.modulePath) ?? [];
      group.push(row);
      groups.set(row.modulePath, group);
    }
    byPath = groups;
    ROWS_BY_MODULE_PATH.set(rows, byPath);
  }
  return (byPath.get(path) ?? NO_ROWS) as readonly T[];
}

/**
 * Route metadata of one route module, reused from `frame` under a complete input key: the module
 * unchanged with every module it reaches through imports
 * (by NF id, in the frame), the same imports and resolutions, the module's native reference and
 * query rows, its callable-analysis closures, its admitted callable occurrences (rebound across an
 * import component without an NF id change) and the emission options. The frame's context covers
 * the derivation context and the project's collection declarations, which determine the complete
 * project entities. The metadata does not depend on the artifact version, so a reused value is
 * returned as the same objects and its routes keep their encoding pieces. A restored value of the
 * current version stands in for deriving, retained only when recovery accepts the attempt. Without a frame or a callable analysis, the metadata is
 * derived. `framed` receives the metadata when the frame reused, restored or retained it, and
 * `adopted` the path when it restored it.
 */
function retainedModuleRouteMetadataV1(
  frame: ServerAnalysisFrameV1 | undefined,
  framed: Map<string, ModuleRouteMetadataV1>,
  adopted: string[],
  file: DerivedProject["files"][number],
  opts: BuildArtifactOptions,
  completeProjectEntities: readonly EntityStatement[],
  files: ReadonlyMap<string, DerivedProject["files"][number]>,
  paths: ReadonlySet<string>,
): ModuleRouteMetadataV1 {
  const derive = () => moduleRouteMetadataV1(file.module, opts, completeProjectEntities);
  const analysis = opts.project.serverCallableAnalysis;
  if (
    frame === undefined ||
    analysis === undefined ||
    serverCallableAnalysisDerivationOriginV1(analysis) === undefined
  )
    return derive();
  const path = file.path;
  const version = opts.publication!.versionId;
  const rowsOf = <T extends { readonly modulePath: string }>(rows: readonly T[] | undefined) =>
    rowsAtModulePathV1(rows, path);
  const references = [
    ...rowsOf(opts.nativeSolidDataOperations?.operations.serverReferences),
    ...rowsOf(opts.project.nativeServerReferences?.references),
    ...rowsOf(opts.project.nativeRouterQueryReferences?.serverReferences),
  ];
  const key = JSON.stringify([
    opts.contextMode ?? null,
    opts.nodeBuiltinImports === true,
    file.imports.map((binding) => [
      binding.local,
      binding.imported,
      binding.specifier,
      resolveSpecifier(path, binding.specifier, paths),
    ]),
    references,
    rowsOf(opts.nativeSolidDataOperations?.operations.queries),
    serverCallableAnalysisAtPathV1(analysis, path),
    references.map(
      (reference) => serverInlineCallableAnalysisV1(analysis, reference.callableId) ?? null,
    ),
    [...admittedCallableOccurrencesOf(path, file.module)].sort(([a], [b]) =>
      canonicalBytewiseCompare(a, b),
    ),
  ]);
  const retained = frame.reuse<RetainedModuleRouteMetadataV1>(path, "route-metadata", key);
  if (retained !== undefined) {
    // Route metadata does not depend on the artifact version (a handler module is the source
    // path's output path), so the retained value serves every later version as the same objects.
    framed.set(path, retained.metadata);
    return retained.metadata;
  }
  const stored = frame.restored(path) as RetainedModuleRouteMetadataV1 | undefined;
  if (stored?.version === version) {
    frame.adopt<RetainedModuleRouteMetadataV1>(path, "route-metadata", key, {
      value: stored,
      reads: transitiveImportPathsV1(file, files, paths),
      bytes: 512 + 512 * stored.metadata.routes.length,
    });
    // After `adopt`, which makes this failure reject the restore.
    if (!derivedRouteIdentitiesV1(stored.metadata, file, opts, version))
      throw new ClientAnalysisRestoreRejectedError("restored route metadata has another roster");
    framed.set(path, stored.metadata);
    adopted.push(path);
    return stored.metadata;
  }
  const metadata = derive();
  framed.set(path, metadata);
  frame.retain<RetainedModuleRouteMetadataV1>(path, "route-metadata", key, {
    value: Object.freeze({ version, metadata }),
    reads: transitiveImportPathsV1(file, files, paths),
    bytes: 512 + 512 * metadata.routes.length,
  });
  return metadata;
}

/** Whether `metadata`'s routes are the module's roster: each path, export, handler module and id. */
function derivedRouteIdentitiesV1(
  metadata: ModuleRouteMetadataV1,
  file: DerivedProject["files"][number],
  opts: BuildArtifactOptions,
  version: string,
): boolean {
  const path = file.path;
  const nativeReferences = opts.nativeSolidDataOperations?.operations.serverReferences ?? [];
  const names = moduleRouteNamesV1(file.module, path, nativeReferences);
  return (
    metadata.routes.length === names.length &&
    names.every((name, at) => {
      const route = metadata.routes[at];
      const handler = route?.handler;
      return (
        route?.path ===
          moduleRoutePathV1(
            opts,
            path,
            name,
            inlineNativeRouteOf(
              opts.project,
              path,
              name,
              nativeReferences.find(
                (reference) => reference.modulePath === path && reference.exportName === name,
              ),
            ),
          ) &&
        handler?.kind === "module" &&
        handler.export === name &&
        handler.module === serverOutputPath(path, version) &&
        handler.id === serverModuleRouteHandlerIdOf(path, name)
      );
    })
  );
}

const SERVER_EMISSION_COLLECTION_DECLARATIONS = new WeakMap<NormNode, string | null>();

/**
 * The project's collection declarations, bound or standalone, by module: each declaring
 * statement's local names and its `entityStatementFromNorm` statement, the complete roster
 * (`projectCollectionStatementsV1`) route metadata derives its entities from. They key every
 * retained route metadata (the frame context); a server emission reads only its own module's
 * ({@link retainedServerModuleEmissionV1}).
 */
export function serverEmissionCollectionDeclarationsV1(
  files: DerivedProject["files"],
): readonly string[] {
  return files.flatMap((file) => {
    const nf = file.module.nf;
    let declarations = SERVER_EMISSION_COLLECTION_DECLARATIONS.get(nf);
    if (declarations === undefined) {
      const rows = moduleStatements(nf).flatMap((node) => {
        const statement = entityStatementFromNorm(node);
        return statement === null ? [] : [[declarationLocalNames(node), statement]];
      });
      declarations = rows.length === 0 ? null : JSON.stringify(rows);
      SERVER_EMISSION_COLLECTION_DECLARATIONS.set(nf, declarations);
    }
    return declarations === null ? [] : [`${file.path}\0${declarations}`];
  });
}

/**
 * Emit one server module, reusing its retained emission under a complete input key: its own
 * module's server-relevant source and classification ({@link serverEmissionSourceKeyV1}, so a
 * component-only edit reuses it), the modules it reads unchanged in what it reads of them (by
 * {@link serverEmissionModuleIdV1}, in the frame), the same imports, export roster, native
 * references, the project's references of its inline routes and emission options, the bare
 * import rule's dependency identity (the emission admitted its package imports under that rule),
 * and every specifier it resolved still resolving to the same module. The frame's context is the
 * derivation context. An emission reads no other collection: it materializes only its own
 * module's, each from its own statement and name (descriptors name a relation target by name
 * only). Those statements are literal-only (`collectionStatementFromNode`), so its source digest
 * ({@link serverEmissionSourceKeyV1}) covers them. The whole-roster consumers (roster validation,
 * the projection, the generated schema module and `karst/db` bridge, the schema-import and
 * table-identity checks) run on every build, so a roster change that refuses still refuses.
 */
function retainedServerModuleEmissionV1(
  frame: ServerAnalysisFrameV1,
  input: EmitServerModuleInput,
  files: ReadonlyMap<string, DerivedProject["files"][number]>,
): EmittedServerModule {
  const paths = input.sourcePaths;
  // The emission reads its own module's native references, and inline routes also read the
  // project's references of this module.
  const referencesOf = (rows: readonly NativeServerReferenceRecord[] | undefined) =>
    rowsAtModulePathV1(rows, input.sourcePath).map((reference) => [
      reference.serverReferenceId,
      reference.callableId,
      reference.callableVersion,
      reference.declarationId,
      reference.exportName,
      reference.transport,
    ]);
  const key = JSON.stringify([
    input.contextMode ?? null,
    input.nodeBuiltinImports,
    input.bareImports.identity,
    input.routeNames,
    referencesOf(input.nativeReferences),
    referencesOf(input.project.nativeServerReferences?.references),
    referencesOf(input.project.nativeRouterQueryReferences?.serverReferences),
    input.imports.map((binding) => [
      binding.local,
      binding.imported,
      binding.specifier,
      resolveSpecifier(input.sourcePath, binding.specifier, paths),
    ]),
    serverEmissionSourceKeyV1(input),
  ]);
  const retained = frame.reuse<RetainedServerModuleEmissionV1>(
    input.sourcePath,
    "server-module",
    key,
  );
  if (
    retained !== undefined &&
    retained.emitted.resolutions.every(
      ([specifier, target]) => resolveSpecifier(input.sourcePath, specifier, paths) === target,
    )
  )
    return retained.emitted;
  const stored = frame.restored(input.sourcePath) as RestoredServerModuleEmissionV1 | undefined;
  const restored = stored === undefined ? undefined : restoredServerModuleEmissionV1(stored, input);
  const emitted = restored ?? emitServerModule(input);
  const file = files.get(input.sourcePath);
  frame.retain<RetainedServerModuleEmissionV1>(input.sourcePath, "server-module", key, {
    value: Object.freeze({ emitted }),
    ...(file === undefined ? {} : { reads: serverModuleEmissionReadsV1(file, files, paths) }),
    // The UTF-16 source and the snapshot unit cached beside it (about one byte per character).
    bytes: 512 + 3 * emitted.source.length,
    ...(restored === undefined ? {} : { restored: true as const }),
  });
  return emitted;
}

/**
 * Close the native server graph from the carrier after TypeScript elision, then
 * rewrite every surviving project/reserved specifier to its materialized `.js`
 * path. Bare package specifiers stay bare and are committed separately as the
 * exact worker link roster.
 */
function serverModuleGraph(input: ServerModuleGraphInput): ServerModuleGraph {
  const files = new Map(input.project.files.map((file) => [file.path, file] as const));
  const excluded = input.excludedSourcePaths ?? new Set<string>();
  const carrierFile = files.get(input.carrierPath);
  if (
    !excluded.has(input.carrierPath) &&
    (carrierFile === undefined || carrierFile.module.nf.id !== input.carrier.nf.id)
  ) {
    throw new ModuleUnavailableError(
      input.version,
      "invalid-layout",
      `carrier ${JSON.stringify(input.carrierPath)} is absent from the derived project`,
      { module: input.carrierPath },
    );
  }

  const outputBySource = new Map<string, string>();
  const sourceByOutput = new Map<string, string>();
  for (const sourcePath of files.keys()) {
    const outputPath = serverOutputPath(sourcePath, input.version);
    const prior = sourceByOutput.get(outputPath);
    if (prior !== undefined && prior !== sourcePath) {
      throw new ModuleUnavailableError(
        input.version,
        "invalid-layout",
        `source paths ${JSON.stringify(prior)} and ${JSON.stringify(sourcePath)} collide at ${JSON.stringify(outputPath)}`,
        { module: outputPath },
      );
    }
    outputBySource.set(sourcePath, outputPath);
    sourceByOutput.set(outputPath, sourcePath);
  }
  const knownSourcePaths: ReadonlySet<string> = new Set(outputBySource.keys());

  const completeProjectProjection = shapeProjectionV1(input.completeProjectEntities);
  const projectionByEntity = new Map(
    completeProjectProjection.entities.map((view) => [view.entity, view] as const),
  );
  const collectionByEntity = new Map(
    Object.entries(completeProjectProjection.collectionFacts.collections),
  );

  const modules = new Map<string, string>();
  const packages = new Set<string>();
  const tableEntities = new Map<string, string>();
  const entityStatements = new Map<string, EntityStatement>();
  // Program server imports use these exact image-owned bridges even when the
  // application has no server imports. They grant no client authority.
  const capabilities = new Map<string, Set<string>>([
    ["karst/auth", new Set(["asSystem", "currentUser"])],
    ["karst/storage", new Set(["Storage"])],
  ]);
  // A program binds the application image's bridge, so each server-loaded `karst` entry's bridge is
  // published on every image, whole: its bytes never follow the application's imports.
  const interpreterLibraries = new Map<string, Set<string>>();
  for (const specifier of SERVER_LOADED_KARST_ENTRIES) {
    const roster = AUTHOR_IMPORTABLE_NAMED_EXPORTS.get(specifier);
    if (roster === undefined)
      throw new TypeError(`server-loaded karst entry ${specifier} has no closed name list`);
    interpreterLibraries.set(specifier, new Set(roster));
    packages.add("karst");
  }
  refuseUnboundCommitCrossingV1(input.project, new Set(input.interpreterProfiles?.keys() ?? []));
  for (const row of input.interpreterEnvironment ?? []) {
    // A namespace has no `query` the key-only bridge could replace, so server code would read
    // the Router's callable query through it.
    if (row.specifier === "@solidjs/router" && row.importedName === "*") {
      throw new PublisherUserError(
        "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
        `namespace import of "@solidjs/router" in ${JSON.stringify(row.importingModulePath)} is unsupported in interpreted server code; use named imports`,
        { id: "use-named" },
      );
    }
    if (isReservedCapabilitySpecifier(row.specifier)) {
      const names = capabilities.get(row.specifier) ?? new Set<string>();
      for (const name of capabilityExportNames(row.specifier, row.importedName)) names.add(name);
      capabilities.set(row.specifier, names);
    } else if (row.specifier !== "karst/db/schema" && row.specifier !== "karst/reactive-data") {
      // The interpreter binds packages, and a vendored URL is no package.
      if (/^https?:\/\//u.test(row.specifier)) {
        throw new PublisherUserError(
          "KST_URL_IMPORT_UNSUPPORTED",
          `import from ${JSON.stringify(row.specifier)} in ${JSON.stringify(row.importingModulePath)} is unsupported in interpreted ` +
            "server code; import a registry package added with dependency_add, or copy the module into the project",
          {
            id: "replace-url-import",
            params: { url: row.specifier, reason: "interpreted-server" },
          },
        );
      }
      const root = packageRootOf(row.specifier);
      const builtin = serverNodeBuiltinSpecifier(row.specifier, input.nodeBuiltinImports);
      if (builtin === undefined) {
        if ((input.interpreterProfiles?.get(row.importingModulePath) ?? "strict") === "strict") {
          if (!SERVER_MODULE_PACKAGE_ROSTER.has(root))
            throw new ModuleUnavailableError(
              input.version,
              "package-unavailable",
              "interpreter package is unavailable",
              { specifier: row.specifier },
            );
        } else {
          admitServerPackage(input.bareImports, row.specifier, row.importingModulePath, [
            row.localName,
          ]);
        }
        packages.add(root);
      }
      // A `karst` entry's bridge is seeded whole above.
      if (root !== "karst") {
        const names = interpreterLibraries.get(row.specifier) ?? new Set<string>();
        names.add(row.importedName);
        interpreterLibraries.set(row.specifier, names);
      }
    }
  }
  // Programs bind the schema owner's exact installed collection bridge,
  // including projects with collections and no ordinary server functions.
  if (input.completeProjectEntities.length > 0) {
    const names = capabilities.get("karst/db") ?? new Set<string>();
    for (const name of COLLECTION_OPERATION_NAMES) names.add(name);
    names.add("transaction");
    capabilities.set("karst/db", names);
  }
  let needsReactiveDataModule =
    input.interpreterEnvironment?.some((row) => row.specifier === "karst/reactive-data") === true;
  const schemaImports = new Set<string>();
  const pending = [
    ...(!excluded.has(input.carrierPath) &&
    input.nonRootSourcePaths?.has(input.carrierPath) !== true
      ? [input.carrierPath]
      : []),
    ...(input.additionalRootPaths ?? []).filter(
      (path) => !excluded.has(path) && input.nonRootSourcePaths?.has(path) !== true,
    ),
  ];
  const visited = new Set<string>();
  const projectEdges = new Map<string, readonly string[]>();
  const reloadBySource = new Map<string, EmittedServerModule["reload"]>();
  const emissions: (readonly [string, EmittedServerModule])[] = [];
  while (pending.length > 0) {
    const sourcePath = pending.shift()!;
    if (visited.has(sourcePath) || excluded.has(sourcePath)) continue;
    visited.add(sourcePath);
    const file = files.get(sourcePath);
    const outputPath = outputBySource.get(sourcePath);
    if (file === undefined || outputPath === undefined) {
      throw new ModuleUnavailableError(
        input.version,
        "invalid-layout",
        `project dependency ${JSON.stringify(sourcePath)} has no emitted module`,
        { module: sourcePath },
      );
    }
    const emitInput: EmitServerModuleInput = {
      contextMode: input.contextMode,
      nodeBuiltinImports: input.nodeBuiltinImports,
      bareImports: input.bareImports,
      project: input.project,
      module: file.module,
      imports: file.imports,
      sourcePath,
      outputPath,
      outputBySource,
      sourcePaths: knownSourcePaths,
      routeNames:
        input.routeNamesBySourcePath?.get(sourcePath) ??
        (sourcePath === input.carrierPath ? input.routeNames : []),
      ...(input.nativeReferences === undefined ? {} : { nativeReferences: input.nativeReferences }),
      version: input.version,
      projectionByEntity,
      collectionByEntity,
    };
    const emitted =
      input.emission === undefined
        ? emitServerModule(emitInput)
        : retainedServerModuleEmissionV1(input.emission, emitInput, files);
    emissions.push([sourcePath, emitted]);
    modules.set(outputPath, emitted.source);
    for (const table of emitted.tables) {
      const prior = tableEntities.get(table.physical);
      if (prior !== undefined) {
        throw new ModuleUnavailableError(
          input.version,
          "invalid-layout",
          `generated table identity ${JSON.stringify(table.physical)} is owned more than once ` +
            `(${JSON.stringify(prior)} and ${JSON.stringify(table.entity)})`,
          { module: sourcePath },
        );
      }
      tableEntities.set(table.physical, table.entity);
      entityStatements.set(table.entity, table.statement);
    }
    projectEdges.set(
      sourcePath,
      Object.freeze(emitted.edges.flatMap((edge) => (edge.kind === "project" ? [edge.path] : []))),
    );
    reloadBySource.set(sourcePath, emitted.reload);
    for (const edge of emitted.edges) {
      if (edge.kind === "project") {
        if (!excluded.has(edge.path)) pending.push(edge.path);
      } else if (edge.kind === "capability") {
        const names = capabilities.get(edge.specifier) ?? new Set<string>();
        for (const imported of edge.importedNames)
          for (const name of capabilityExportNames(edge.specifier, imported)) names.add(name);
        capabilities.set(edge.specifier, names);
      } else if (edge.kind === "reactive-data") needsReactiveDataModule = true;
      else if (edge.kind === "database-schema") {
        for (const name of edge.importedNames) schemaImports.add(name);
      } else packages.add(edge.package);
    }
  }

  refuseUnloadedServerStatementsV1(input, files, knownSourcePaths, visited);

  if (needsReactiveDataModule) {
    if (modules.has(SERVER_REACTIVE_DATA_MODULE_PATH)) {
      throw new ModuleUnavailableError(
        input.version,
        "invalid-layout",
        "server reactive-data module path collides with an authored module",
        { module: SERVER_REACTIVE_DATA_MODULE_PATH },
      );
    }
    modules.set(SERVER_REACTIVE_DATA_MODULE_PATH, serverReactiveDataModuleSource());
  }

  {
    const exports = completeProjectProjection.collectionFacts.nativeExports;
    const validNames = new Set(exports.map((row) => row.name));
    if ([...schemaImports].some((name) => name !== "*" && !validNames.has(name))) {
      throw new ModuleUnavailableError(
        input.version,
        "invalid-layout",
        "generated database schema requests an unknown export",
        {
          specifier: "karst/db/schema",
        },
      );
    }
    if (modules.has(SERVER_DATABASE_SCHEMA_MODULE_PATH)) {
      throw new ModuleUnavailableError(
        input.version,
        "invalid-layout",
        "generated database schema path collides with an authored module",
        {
          module: SERVER_DATABASE_SCHEMA_MODULE_PATH,
        },
      );
    }
    modules.set(
      SERVER_DATABASE_SCHEMA_MODULE_PATH,
      serverDatabaseSchemaModuleV1(completeProjectProjection),
    );
    packages.add("drizzle-orm");
  }

  for (const specifier of [...capabilities.keys()].sort(canonicalBytewiseCompare)) {
    const path = CAPABILITY_MODULE_PATHS[specifier];
    if (path === undefined || modules.has(path)) {
      throw new ModuleUnavailableError(
        input.version,
        "invalid-layout",
        `capability module ${JSON.stringify(specifier)} cannot be materialized`,
        { specifier },
      );
    }
    const importedNames = [...capabilities.get(specifier)!].sort(canonicalBytewiseCompare);
    if (importedNames.length === 0) {
      throw new ModuleUnavailableError(
        input.version,
        "invalid-layout",
        `capability module ${JSON.stringify(specifier)} has no imported export`,
        { specifier },
      );
    }
    modules.set(path, capabilityModuleSource(specifier, importedNames, input.version));
  }

  for (const [specifier, names] of interpreterLibraries) {
    const path = serverInterpreterEnvironmentModulePath(specifier);
    if (specifier === "@solidjs/router" && names.has("query")) {
      modules.set(
        path,
        serverInterpreterRouterBridgeSource(
          [...names].filter((name) => name !== "query"),
          relativeModuleSpecifier(path, "__karst/runtime.js"),
        ),
      );
      continue;
    }
    modules.set(path, serverInterpreterLibraryBridgeSource(specifier, names));
  }
  const moduleFacts: Record<string, ServerModuleReloadFactsV1> = {};
  for (const [sourcePath, reload] of [...reloadBySource].sort(([a], [b]) =>
    canonicalBytewiseCompare(outputBySource.get(a)!, outputBySource.get(b)!),
  )) {
    const imports = new Set<string>();
    for (const target of projectEdges.get(sourcePath) ?? []) {
      const output = outputBySource.get(target);
      if (output !== undefined && reloadBySource.has(target)) imports.add(output);
    }
    moduleFacts[outputBySource.get(sourcePath)!] = Object.freeze({
      imports: Object.freeze([...imports].sort(canonicalBytewiseCompare)),
      ...reload,
    });
  }
  const sourcePaths = Object.freeze([...visited].sort(canonicalBytewiseCompare));
  const frozenModules = Object.freeze(
    Object.fromEntries([...modules.entries()].sort(([a], [b]) => canonicalBytewiseCompare(a, b))),
  );
  retainServerContributorEmittedGraphV1(frozenModules, sourcePaths);
  SERVER_GRAPH_EMISSIONS.set(frozenModules, Object.freeze(emissions));
  return {
    entry: outputBySource.get(input.carrierPath)!,
    modules: frozenModules,
    sourcePaths,
    projectEdges,
    moduleFacts: Object.freeze(moduleFacts),
    packages: Object.freeze([...packages].sort(canonicalBytewiseCompare)),
    ...(packages.size === 0 ? {} : { packageIdentity: input.bareImports.identity }),
    tableEntities: Object.freeze(
      Object.fromEntries(
        [...tableEntities.entries()].sort(([a], [b]) => canonicalBytewiseCompare(a, b)),
      ),
    ),
    entities: Object.freeze(
      [...entityStatements.values()].sort((a, b) => canonicalBytewiseCompare(a.name, b.name)),
    ),
    environmentNames: Object.freeze(
      [...new Set(emissions.flatMap(([, emitted]) => emitted.environmentNames))].sort(),
    ),
  };
}

function tableEntitiesForStatements(
  entities: readonly EntityStatement[],
): Readonly<Record<string, string>> {
  const projection = shapeProjectionV1(entities);
  return Object.freeze(
    Object.fromEntries(
      projection.entities
        .map((view) => [`${view.schema}.${view.table}`, view.entity] as const)
        .sort(([left], [right]) => canonicalBytewiseCompare(left, right)),
    ),
  );
}

function serverOutputPath(sourcePath: string, version: string): string {
  if (sourcePath.startsWith("/") || sourcePath.includes("\\")) {
    throw new ModuleUnavailableError(
      version,
      "invalid-layout",
      `source path ${JSON.stringify(sourcePath)} is not project-relative`,
      { module: sourcePath },
    );
  }
  const sourceSegments = sourcePath.split("/");
  // `.` and `..` only: a catch-all route file (`[...rest].tsx`) holds `...` in a safe segment.
  if (sourceSegments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new ModuleUnavailableError(
      version,
      "invalid-layout",
      `source path ${JSON.stringify(sourcePath)} contains an unsafe segment`,
      { module: sourcePath },
    );
  }
  const fileName = sourceSegments.pop()!;
  const stem = fileName.replace(/\.(?:tsx?|mts|cts)$/u, "");
  if (stem === fileName || stem === "") {
    throw new ModuleUnavailableError(
      version,
      "invalid-layout",
      `source path ${JSON.stringify(sourcePath)} has no supported TypeScript extension`,
      { module: sourcePath },
    );
  }
  return serverModuleOutputPathOf(sourcePath);
}

type ServerModuleEdge =
  | { readonly kind: "project"; readonly path: string }
  | {
      readonly kind: "capability";
      readonly specifier: string;
      readonly importedNames: readonly string[];
    }
  | { readonly kind: "reactive-data" }
  | { readonly kind: "database-schema"; readonly importedNames: readonly string[] }
  | { readonly kind: "package"; readonly package: string };

interface EmittedServerModule {
  readonly source: string;
  readonly edges: readonly ServerModuleEdge[];
  /** The module's own re-import facts; the graph adds its authored imports. */
  readonly reload: ServerModuleOwnReloadFacts;
  /** Every specifier the emission resolved against the project's module paths, and its target. */
  readonly resolutions: readonly (readonly [specifier: string, target: string | null])[];
  /** {@link emittedEnvironmentNames} of the emitted JavaScript. */
  readonly environmentNames: readonly string[];
  readonly tables: readonly {
    readonly physical: string;
    readonly entity: string;
    readonly statement: EntityStatement;
  }[];
}

interface EmitServerModuleInput {
  readonly contextMode?: "node-async-local" | "explicit-browser";
  readonly nodeBuiltinImports: boolean;
  /**
   * The session's dependency state. Its `identity` is part of the retained emission key, the only
   * guard on a dependency change: a reused module's packages were admitted under the same rule.
   */
  readonly bareImports: BareImportRule;
  readonly project: DerivedProject;
  readonly module: DerivedModule;
  readonly imports: readonly ImportBinding[];
  readonly sourcePath: string;
  readonly outputPath: string;
  readonly outputBySource: ReadonlyMap<string, string>;
  /** The keys of `outputBySource`. */
  readonly sourcePaths: ReadonlySet<string>;
  readonly routeNames: readonly string[];
  readonly nativeReferences?: readonly NativeServerReferenceRecord[];
  readonly version: string;
  readonly projectionByEntity: ReadonlyMap<string, EntityProjectionView>;
  readonly collectionByEntity: ReadonlyMap<string, CollectionView>;
}

type CommitModeV1 = "autocommit" | "transaction";

/** A module's emitted commit boundaries: every server function of a project with an immediate one. */
interface ModuleCommitBoundariesV1 {
  /** Top-level functions and top-level `const` inline functions, by local name. */
  readonly named: ReadonlyMap<string, CommitModeV1>;
  /** Inline server functions no top-level `const` binds, by NF path: wrapped where written. */
  readonly inline: readonly { readonly nodePath: readonly number[]; readonly mode: CommitModeV1 }[];
}

function commitBoundariesOfModuleV1(
  input: Pick<EmitServerModuleInput, "project" | "sourcePath">,
): ModuleCommitBoundariesV1 {
  const table = serverCommitTableV1(input.project.serverCallableAnalysis);
  const named = new Map<string, CommitModeV1>();
  const prefix = `${input.sourcePath}\0`;
  for (const [key, row] of table.named) {
    if (key.startsWith(prefix) && row.serverFunction) named.set(key.slice(prefix.length), row.mode);
  }
  const inline = table.inline
    .filter((site) => site.modulePath === input.sourcePath && site.unboundUnder !== undefined)
    .map((site) => Object.freeze({ nodePath: site.nodePath, mode: site.mode }));
  return { named, inline };
}

const COMMIT_BOUNDARY_LOCAL = "__karstCommitBoundary$0";

/**
 * Wraps each inline server function of `sites` in `statement` where it is written, by source span:
 * code holding it, in an object literal or another function, then calls it through its boundary.
 * Records each span it wraps in `wrapped`.
 */
function wrapInlineCommitBoundariesV1(
  statement: ts.Statement,
  sourceFile: ts.SourceFile,
  sites: readonly { readonly start: number; readonly end: number; readonly mode: CommitModeV1 }[],
  wrapped: Set<number>,
): ts.Statement {
  if (sites.length === 0) return statement;
  const f = ts.factory;
  const transformed = ts.transform(statement, [
    (context) => (root) => {
      const visit = (node: ts.Node): ts.VisitResult<ts.Node> => {
        const site =
          (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.pos >= 0
            ? sites.find(
                (candidate) =>
                  candidate.start === node.getStart(sourceFile) && candidate.end === node.end,
              )
            : undefined;
        const visited = ts.visitEachChild(node, visit, context);
        if (site === undefined) return visited;
        wrapped.add(site.start);
        return f.createCallExpression(f.createIdentifier(COMMIT_BOUNDARY_LOCAL), undefined, [
          f.createStringLiteral(site.mode),
          visited as ts.Expression,
        ]);
      };
      return ts.visitNode(root, visit) as ts.Statement;
    },
  ]);
  const result = transformed.transformed[0] as ts.Statement;
  transformed.dispose();
  return result;
}

/**
 * Emitted server code calls a server function as plain JavaScript, so a call's mode is decided by
 * the function's own binding. `commitBoundary` holds the mode in the module's bytes. A project with
 * no immediate function emits none. `inlineWrapped` says an inline function was wrapped in place
 * ({@link wrapInlineCommitBoundariesV1}), which also needs the import.
 */
function withCommitBoundariesV1(
  statements: ts.Statement[],
  boundaries: ReadonlyMap<string, CommitModeV1>,
  specifier: string,
  inlineWrapped: boolean,
): void {
  if (boundaries.size === 0 && !inlineWrapped) return;
  const f = ts.factory;
  const name = COMMIT_BOUNDARY_LOCAL;
  const call = (mode: string, value: ts.Expression): ts.Expression =>
    f.createCallExpression(f.createIdentifier(name), undefined, [
      f.createStringLiteral(mode),
      value,
    ]);
  const rebinds: ts.Statement[] = [];
  let applied = inlineWrapped;
  for (let index = 0; index < statements.length; index += 1) {
    const statement = statements[index]!;
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      const mode = boundaries.get(statement.name.text);
      if (mode === undefined) continue;
      applied = true;
      rebinds.push(
        f.createExpressionStatement(
          f.createAssignment(
            f.createIdentifier(statement.name.text),
            call(mode, f.createIdentifier(statement.name.text)),
          ),
        ),
      );
    } else if (ts.isVariableStatement(statement)) {
      statements[index] = f.updateVariableStatement(
        statement,
        statement.modifiers,
        f.updateVariableDeclarationList(
          statement.declarationList,
          statement.declarationList.declarations.map((declaration) => {
            const mode = ts.isIdentifier(declaration.name)
              ? boundaries.get(declaration.name.text)
              : undefined;
            if (mode === undefined || declaration.initializer === undefined) return declaration;
            applied = true;
            return f.updateVariableDeclaration(
              declaration,
              declaration.name,
              declaration.exclamationToken,
              declaration.type,
              call(mode, declaration.initializer),
            );
          }),
        ),
      );
    }
  }
  if (!applied) return;
  statements.unshift(
    f.createImportDeclaration(
      undefined,
      f.createImportClause(
        false,
        undefined,
        f.createNamedImports([
          f.createImportSpecifier(
            false,
            f.createIdentifier("commitBoundary"),
            f.createIdentifier(name),
          ),
        ]),
      ),
      f.createStringLiteral(specifier),
    ),
    ...rebinds,
  );
}

/**
 * An interpreted server function calls another as a plain closure, with no boundary to read the
 * callee's mode, so a crossing that a boundary would decide refuses here. Server code holding an
 * inline server function that no top-level `const` binds calls it through the boundary written
 * where it is ({@link wrapInlineCommitBoundariesV1}); a crossing whose closure writes still refuses
 * here, before anything runs.
 */
function refuseUnboundCommitCrossingV1(
  project: DerivedProject,
  interpreted: ReadonlySet<string>,
): void {
  const analysis = project.serverCallableAnalysis;
  const { named, inline } = serverCommitTableV1(analysis);
  if (analysis === undefined || (named.size === 0 && inline.length === 0)) return;
  const key = (row: { readonly modulePath: string; readonly localName: string }): string =>
    `${row.modulePath}\0${row.localName}`;
  const groups = new Set(
    project.files
      .filter((file) =>
        file.imports.some((row) => row.specifier === "karst/db" && row.imported === "transaction"),
      )
      .map((file) => file.path),
  );
  const refuse = (
    root: { readonly modulePath: string; readonly localName: string },
    modulePath: string,
    callee: string,
    reason: "interpreted-direct-call" | "nested-inline",
  ): never => {
    throw new PublisherUserError(
      "KST_COMMIT_MODE_CONFLICT",
      `${root.localName} in ${JSON.stringify(root.modulePath)} calls ` +
        (reason === "interpreted-direct-call"
          ? `${callee} in ${JSON.stringify(modulePath)} across commit modes; ` +
            "an interpreted server function called directly cannot change its mode"
          : `an inline server function under ${callee} in ${JSON.stringify(modulePath)} across ` +
            "commit modes; only a top-level const inline function can change its mode"),
      { id: "fix-commit-directive", params: { reason, module: modulePath, callee } },
    );
  };
  const roots = [
    ...analysis.closures.flatMap((closure) => {
      const mode = named.get(key(closure.root))?.mode;
      return mode === undefined ? [] : [{ closure, mode, site: undefined }];
    }),
    ...inline.flatMap((site) => {
      const closure = serverInlineCallableAnalysisV1(analysis, site.callableId);
      return closure === undefined ? [] : [{ closure, mode: site.mode, site }];
    }),
  ];
  for (const { closure, mode, site } of roots) {
    const reach = [closure.root, ...closure.reachedDeclarations];
    const grouping = reach.some((row) => groups.has(row.modulePath));
    const crosses = (callee: "autocommit" | "transaction"): boolean =>
      callee !== mode || (callee === "autocommit" && grouping);
    for (const reached of closure.reachedDeclarations) {
      if (key(reached) === key(closure.root) || !interpreted.has(reached.modulePath)) continue;
      const callee = named.get(key(reached));
      if (callee === undefined || !callee.serverFunction || !callee.writes) continue;
      if (crosses(callee.mode)) {
        refuse(closure.root, reached.modulePath, reached.localName, "interpreted-direct-call");
      }
    }
    const held = new Set(reach.map(key));
    for (const nested of inline) {
      if (nested === site || nested.unboundUnder === undefined || !nested.writes) continue;
      const enclosed =
        site !== undefined &&
        nested.modulePath === site.modulePath &&
        nested.nodePath.length > site.nodePath.length &&
        site.nodePath.every((step, at) => nested.nodePath[at] === step);
      const reachedOwner = nested.unboundUnder.some((name) =>
        held.has(`${nested.modulePath}\0${name}`),
      );
      if ((enclosed || reachedOwner) && crosses(nested.mode)) {
        refuse(
          closure.root,
          nested.modulePath,
          nested.unboundUnder[0] ?? nested.callableId,
          "nested-inline",
        );
      }
    }
  }
}

function inlineNativeRouteStatement(
  input: EmitServerModuleInput,
  sourceFile: ts.SourceFile,
  routeName: string,
): ts.FunctionDeclaration | undefined {
  const route = inlineNativeRouteOf(
    input.project,
    input.sourcePath,
    routeName,
    input.nativeReferences?.find(
      (reference) =>
        reference.modulePath === input.sourcePath && reference.exportName === routeName,
    ),
  );
  if (route === undefined) return undefined;
  const functions: Array<ts.ArrowFunction | ts.FunctionExpression> = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      node.getStart(sourceFile) === route.site.startOffset &&
      node.end === route.site.endOffset
    ) {
      functions.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (functions.length !== 1) {
    throw publishFault(
      `native route ${JSON.stringify(routeName)} has ${functions.length} exact source bodies`,
    );
  }
  const arrow = functions[0]!;
  const body = ts.isBlock(arrow.body)
    ? arrow.body
    : ts.factory.createBlock([ts.factory.createReturnStatement(arrow.body)], true);
  return ts.factory.createFunctionDeclaration(
    [
      ts.factory.createModifier(ts.SyntaxKind.ExportKeyword),
      ...(arrow.modifiers?.filter((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ??
        []),
    ],
    undefined,
    routeName,
    arrow.typeParameters,
    arrow.parameters,
    arrow.type,
    body,
  );
}

function replaceInlineNativeRouteFunctions(
  statement: ts.Statement,
  sourceFile: ts.SourceFile,
  routes: readonly Readonly<{
    readonly start: number;
    readonly end: number;
    readonly name: string;
  }>[],
): ts.Statement {
  if (routes.length === 0) return statement;
  const transformed = ts.transform(statement, [
    (context) => (root) => {
      const visit = (node: ts.Node): ts.VisitResult<ts.Node> => {
        if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
          const route = routes.find(
            (candidate) =>
              candidate.start === node.getStart(sourceFile) && candidate.end === node.end,
          );
          if (route !== undefined) return ts.factory.createIdentifier(route.name);
        }
        return ts.visitEachChild(node, visit, context);
      };
      return ts.visitNode(root, visit) as ts.Statement;
    },
  ]);
  const result = transformed.transformed[0] as ts.Statement;
  transformed.dispose();
  return result;
}

/** The `Symbol.for` key of the carrier global: every spelling of the carrier contains it. */
const PUBLIC_ENVIRONMENT_KEY = PUBLIC_ENVIRONMENT_GLOBAL.description!;

/**
 * Whether `node` is the `PUBLIC_ENVIRONMENT_READ` carrier,
 * `globalThis[Symbol.for("karst.public-env.v1")] ?? <fallback>`, with or without its parentheses.
 */
function isPublicEnvironmentCarrier(node: ts.Expression): boolean {
  let value = node;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  if (
    !ts.isBinaryExpression(value) ||
    value.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken
  )
    return false;
  const read = value.left;
  if (
    !ts.isElementAccessExpression(read) ||
    !ts.isIdentifier(read.expression) ||
    read.expression.text !== "globalThis"
  )
    return false;
  const key = read.argumentExpression;
  return (
    ts.isCallExpression(key) &&
    key.arguments.length === 1 &&
    ts.isPropertyAccessExpression(key.expression) &&
    ts.isIdentifier(key.expression.expression) &&
    key.expression.expression.text === "Symbol" &&
    key.expression.name.text === "for" &&
    ts.isStringLiteralLike(key.arguments[0]!) &&
    key.arguments[0].text === PUBLIC_ENVIRONMENT_KEY
  );
}

/**
 * The environment names an emitted server module reads with a literal key, sorted and unique:
 * `<env>.NAME`, `<env>["NAME"]` and `const { NAME } = <env>`, where `<env>` is `process.env` or the
 * `PUBLIC_ENVIRONMENT_READ` carrier `import.meta.env` became. A computed key names nothing.
 * Publication lists them as the environment names native server code reads; the walk reads the
 * emitted JavaScript the graph rewrite already parsed.
 */
function emittedEnvironmentNames(file: ts.SourceFile): readonly string[] {
  if (!file.text.includes("process.env") && !file.text.includes(PUBLIC_ENVIRONMENT_KEY))
    return Object.freeze([]);
  const names = new Set<string>();
  const isEnv = (node: ts.Expression): boolean =>
    (ts.isPropertyAccessExpression(node) &&
      node.name.text === "env" &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "process") ||
    isPublicEnvironmentCarrier(node);
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      isEnv(node.expression) &&
      ts.isIdentifier(node.name)
    ) {
      names.add(node.name.text);
    } else if (
      ts.isElementAccessExpression(node) &&
      isEnv(node.expression) &&
      ts.isStringLiteralLike(node.argumentExpression)
    ) {
      names.add(node.argumentExpression.text);
    } else if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      isEnv(node.initializer) &&
      ts.isObjectBindingPattern(node.name)
    ) {
      for (const element of node.name.elements) {
        const key =
          element.dotDotDotToken === undefined ? (element.propertyName ?? element.name) : undefined;
        if (key !== undefined && (ts.isIdentifier(key) || ts.isStringLiteralLike(key)))
          names.add(key.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return Object.freeze([...names].sort());
}

/**
 * Each `import.meta.env` becomes `PUBLIC_ENVIRONMENT_READ`, the frozen `PUBLIC_` view the server
 * worker installs: native `import.meta` has no `env`.
 */
function rewriteImportMetaEnv(statement: ts.Statement): ts.Statement {
  const transformed = ts.transform(statement, [
    (context) => (root) => {
      const visit = (node: ts.Node): ts.VisitResult<ts.Node> => {
        if (
          ts.isPropertyAccessExpression(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === "env" &&
          ts.isMetaProperty(node.expression) &&
          node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
          node.expression.name.text === "meta"
        ) {
          // Printed verbatim and reparsed by `transpileModule`: one carrier spelling for every emitter.
          return ts.factory.createIdentifier(PUBLIC_ENVIRONMENT_READ);
        }
        return ts.visitEachChild(node, visit, context);
      };
      return ts.visitNode(root, visit) as ts.Statement;
    },
  ]);
  const result = transformed.transformed[0] as ts.Statement;
  transformed.dispose();
  return result;
}

/**
 * Refuses a server function that depends on a declaration the server module omits because it
 * creates an element at load or reads one there (`serverClientElementDependencies`): the version would publish and the
 * call would fail with a ReferenceError. A reader in another module refuses in effects analysis
 * with the same code.
 */
function refuseServerReadOfClientElements(
  module: DeclNode,
  omissions: readonly ServerModuleProjectionOmission[],
  path: string,
): void {
  const [row] = serverClientElementDependencies(module, omissions);
  if (row === undefined) return;
  const how =
    row.via === "read"
      ? `reads ${JSON.stringify(row.name)}`
      : `reads state the initializer of ${JSON.stringify(row.name)} may write`;
  throw new PublisherUserError(
    "KST_SERVER_READS_CLIENT_ONLY_CODE",
    `native route ${JSON.stringify(row.reader)} ${how}; ${JSON.stringify(row.name)} of ${path} ` +
      "is client code the server does not load (it creates JSX at module load or reads a " +
      "declaration that does); keep the data the " +
      "server reads in a declaration without JSX",
    { id: "move-server-data-out-of-client-code", params: { route: row.reader, helper: row.name } },
  );
}

/**
 * Emits one authored module's server form by filtering its source statements: components,
 * declarations that create JSX at module load, collections, lowered declarations, CSS imports, a mixed module's top-level statements no server
 * code depends on (`client-statement` omissions), the function helpers the server half never names
 * ({@link withoutUnreachedHelpers}) and the client-only declarations it never names
 * ({@link withoutClientOnlyDeclarations}) are dropped; everything else is kept, and only route
 * names are exported.
 *
 * Security finding triage FILE / COMMENT (2026-10-29, narrowed 2026-10-30): unmarked (client)
 * module-scope code is kept in the server module when server code names it or when it runs at
 * load and reads no package without a server copy. It is not exported and not a route, so nothing
 * outside the Worker can call it, and the body is already public in the client projection.
 * Example: `function save() { setC(1); }` beside a `"use server"` `total` that calls it publishes
 * `app/main.js` with both bodies and `export { total }`; when `total` does not call it, `save` is
 * dropped.
 */
function emitServerModule(input: EmitServerModuleInput): EmittedServerModule {
  const sf = ts.createSourceFile(
    input.sourcePath,
    input.module.source,
    ts.ScriptTarget.Latest,
    true,
    input.sourcePath.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.TSX,
  );
  const checker = residueTypeChecker(sf, input.module.source);
  refuseUnsupportedImportEquals(sf);
  refuseSourceTextExecution(sf, checker, input.sourcePath);
  const loweredNames = new Set(loweredTopLevelDeclarationNames(input.module.nf));
  const getDefinitions = getDefinitionNames(input.module.nf);
  const preservedExports = new Set(input.routeNames);
  const reExportedNames = new Set<string>();
  /** Top-level statements only the browser runs (`client-statement`), by their position. */
  const clientStatements: { readonly node: DeclNode; readonly index: number }[] = [];
  const omissions = serverModuleProjectionOmissions(input.module.nf, input.imports);
  refuseServerReadOfClientElements(input.module.nf, omissions, input.sourcePath);
  for (const omission of omissions) {
    for (const name of declarationLocalNames(omission.declaration)) loweredNames.add(name);
    if (omission.reason === "client-statement") {
      clientStatements.push({
        node: omission.declaration,
        index: (moduleStatements(input.module.nf) as readonly DeclNode[]).indexOf(
          omission.declaration,
        ),
      });
    }
  }
  const entityStatements = projectEntityStatementsAtOwnerV1(input.project, input.sourcePath);
  const standaloneCollections = new Map<
    number,
    { readonly end: number; readonly entity: EntityStatement }
  >();
  const standaloneNodes = moduleStatements(input.module.nf).flatMap((node, index) =>
    node.kind === "ExprStmt" && entityStatementFromNorm(node) !== null ? [{ node, index }] : [],
  );
  const clientStatementStarts = new Set<number>();
  if (clientStatements.length > 0) {
    const owner = projectFileAtPathV1(input.project, input.sourcePath);
    if (owner === undefined) throw publishFault("client statement source owner is absent");
    const occurrences = authenticatedAuthoredSourceOccurrencesOf(
      normalizedSourceFileForDerivedV1(owner),
    );
    for (const { node, index } of clientStatements) {
      const matches = occurrences?.filter(
        (row) =>
          row.occurrencePath.length === 1 &&
          row.occurrencePath[0] === index &&
          row.contentId === node.id,
      );
      // Without its exact authored occurrence the statement stays, as every statement did.
      if (matches?.length === 1) clientStatementStarts.add(matches[0]!.start);
    }
  }
  if (standaloneNodes.length > 0) {
    const owner = projectFileAtPathV1(input.project, input.sourcePath);
    if (owner === undefined) throw publishFault("standalone collection source owner is absent");
    const normalized = normalizedSourceFileForDerivedV1(owner);
    const occurrences = authenticatedAuthoredSourceOccurrencesOf(normalized);
    for (const { node, index } of standaloneNodes) {
      const matches = occurrences?.filter(
        (row) =>
          row.occurrencePath.length === 1 &&
          row.occurrencePath[0] === index &&
          row.contentId === node.id,
      );
      if (matches?.length !== 1 || standaloneCollections.has(matches[0]!.start)) {
        throw publishFault("standalone collection has no exact authored statement occurrence");
      }
      const row = matches[0]!;
      standaloneCollections.set(row.start, {
        end: row.end,
        entity: entityStatementFromNorm(node)!,
      });
    }
  }
  const generatedStatements = new Set<ts.Statement>();
  const inlineRoutes = input.routeNames.flatMap((name) => {
    const route = inlineNativeRouteOf(
      input.project,
      input.sourcePath,
      name,
      input.nativeReferences?.find(
        (reference) => reference.modulePath === input.sourcePath && reference.exportName === name,
      ),
    );
    return route === undefined
      ? []
      : [{ start: route.site.startOffset, end: route.site.endOffset, name }];
  });
  const tables: Array<{
    readonly physical: string;
    readonly entity: string;
    readonly statement: EntityStatement;
  }> = [];
  const materializeCollection = (entity: EntityStatement): CollectionView => {
    const projection = input.projectionByEntity.get(entity.name);
    const collection = input.collectionByEntity.get(entity.name);
    if (
      projection === undefined ||
      collection === undefined ||
      collection.physicalTable !== `${projection.schema}.${projection.table}`
    ) {
      throw new ModuleUnavailableError(
        input.version,
        "invalid-layout",
        `collection ${JSON.stringify(entity.name)} in ${JSON.stringify(input.sourcePath)} cannot be materialized`,
        { module: input.sourcePath },
      );
    }
    tables.push({ physical: collection.physicalTable, entity: entity.name, statement: entity });
    return collection;
  };
  const skippedDeclarations = new Set<ts.Node>();
  let kept: ts.Statement[] = [];
  /** Each authored statement kept as written, with the source node a strip records. */
  const authoredSourceNodes = new Map<ts.Statement, ts.Node>();
  const clientStyleTargets = new Set(
    moduleStatements(input.module.nf).flatMap((statement) =>
      SideEffectImport.is(statement) &&
      SideEffectImport.targetKind(statement) === "project" &&
      isCanonicalProjectCssPath(SideEffectImport.target(statement))
        ? [SideEffectImport.target(statement)]
        : [],
    ),
  );
  // Names a local export list exports; re-exported below if their declaration is kept.
  /** Exported name → local declaration name, from local export lists. */
  const listedExports = new Map<string, string>();
  for (const { statement: stmt, sourceNode } of sourceDeclarations(sf.statements)) {
    if (clientStatementStarts.has(stmt.getStart(sf))) {
      skippedDeclarations.add(sourceNode);
      continue;
    }
    const standalone = standaloneCollections.get(stmt.getStart(sf));
    if (standalone !== undefined) {
      if (!ts.isExpressionStatement(stmt) || stmt.end !== standalone.end) {
        throw publishFault(
          "standalone collection source occurrence differs from its admitted statement",
        );
      }
      materializeCollection(standalone.entity);
      standaloneCollections.delete(stmt.getStart(sf));
      skippedDeclarations.add(sourceNode);
      continue;
    }
    // A named re-export is not emitted: a server import through it is routed to
    // the declaring module. A local export list is replaced by one naming only
    // the declarations this emitter keeps. A re-export of a preserved export (an
    // HTTP route file's method) is the module's own export and is kept.
    if (
      ts.isExportDeclaration(stmt) &&
      stmt.exportClause !== undefined &&
      ts.isNamedExports(stmt.exportClause) &&
      stmt.exportClause.elements.length > 0
    ) {
      const preserved =
        stmt.moduleSpecifier === undefined || stmt.isTypeOnly
          ? []
          : stmt.exportClause.elements.filter(
              (element) => !element.isTypeOnly && preservedExports.has(element.name.text),
            );
      if (preserved.length > 0) {
        for (const element of preserved) reExportedNames.add(element.name.text);
        if (preserved.length === stmt.exportClause.elements.length) {
          kept.push(stmt);
        } else {
          const narrowed = ts.factory.updateExportDeclaration(
            stmt,
            stmt.modifiers,
            false,
            ts.factory.updateNamedExports(stmt.exportClause, preserved),
            stmt.moduleSpecifier,
            stmt.attributes,
          );
          kept.push(narrowed);
          generatedStatements.add(narrowed);
        }
        continue;
      }
      if (stmt.moduleSpecifier === undefined && !stmt.isTypeOnly) {
        for (const element of stmt.exportClause.elements) {
          if (!element.isTypeOnly) {
            listedExports.set(element.name.text, (element.propertyName ?? element.name).text);
          }
        }
      }
      skippedDeclarations.add(sourceNode);
      continue;
    }
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      clientStyleTargets.has(resolveCssSpecifier(input.sourcePath, stmt.moduleSpecifier.text) ?? "")
    ) {
      // CSS stays in the accepted client style corpus. It is not executable
      // server-module material, so the carrier's server projection omits only
      // this import while retaining the surrounding module and state cells.
      skippedDeclarations.add(sourceNode);
      continue;
    }
    const ownsInlineRoute = inlineRoutes.some(
      (route) => route.start >= stmt.getStart(sf) && route.end <= stmt.end,
    );
    if (
      ts.isFunctionDeclaration(stmt) &&
      stmt.name !== undefined &&
      input.module.componentNodes.has(stmt.name.text)
    ) {
      skippedDeclarations.add(sourceNode);
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      const name = variableName(stmt);
      if (name !== null && input.module.entityNodes.has(name)) {
        const entity = entityStatements.get(name);
        if (entity === undefined) throw publishFault("bound collection has no canonical statement");
        const collection = materializeCollection(entity);
        const generated = generatedCollectionStatement(
          stmt,
          entity,
          collection,
          input.version,
          input.sourcePath,
        );
        kept.push(generated.statement);
        generatedStatements.add(generated.statement);
        continue;
      }
      const declaration = stmt.declarationList.declarations[0];
      let initializer = declaration?.initializer;
      while (initializer !== undefined && ts.isParenthesizedExpression(initializer)) {
        initializer = initializer.expression;
      }
      const authoredToken =
        initializer !== undefined &&
        ts.isCallExpression(initializer) &&
        ts.isIdentifier(initializer.expression) &&
        initializer.expression.text === "token";
      const preservedExport = name !== null && preservedExports.has(name);
      if (
        (!preservedExport && !ownsInlineRoute && loweredNames.has(name ?? "")) ||
        authoredToken ||
        (name !== null &&
          (input.module.entityNodes.has(name) ||
            (!preservedExport && !ownsInlineRoute && input.module.queryNodes.has(name))))
      ) {
        skippedDeclarations.add(sourceNode);
        continue;
      }
    }
    kept.push(stmt);
    authoredSourceNodes.set(stmt, sourceNode);
  }
  if (standaloneCollections.size > 0) {
    throw publishFault("standalone collection source occurrence was not consumed");
  }
  for (const routeName of input.routeNames) {
    const generated = inlineNativeRouteStatement(input, sf, routeName);
    if (generated === undefined) continue;
    kept.push(generated);
    generatedStatements.add(generated);
  }
  // `export default <name>` is lowered graph data whenever the name resolves
  // only to declarations this emitter stripped. The declaration form
  // `export default function Tasks() {}` is already stripped above as a
  // component; the assignment form names that same lowered declaration, and
  // keeping it would emit a native module whose default export reads a binding
  // the module does not carry — the KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD load failure this strip prevents.
  kept = kept.filter((stmt) => {
    if (!ts.isExportAssignment(stmt) || stmt.isExportEquals === true) return true;
    if (!ts.isIdentifier(stmt.expression)) return true;
    const symbol = checker.getSymbolAtLocation(stmt.expression);
    return symbol === undefined || boundInResidue(symbol, skippedDeclarations);
  });
  const exportedNames = new Set([...preservedExports, ...listedExports.values()]);
  kept = withoutUnreachedHelpers(kept, {
    sourceFile: sf,
    authoredSourceNodes,
    named: exportedNames,
    inlineRoutes,
    skippedDeclarations,
  });
  kept = withoutClientOnlyDeclarations(kept, {
    sourceFile: sf,
    sourcePath: input.sourcePath,
    authoredSourceNodes,
    named: exportedNames,
    inlineRoutes,
    skippedDeclarations,
  });

  refuseModuleCapabilityReads(kept, checker, input.imports, input.version, input.sourcePath);
  for (const stmt of kept) {
    // ESM import/export specifiers are resolved by the native loader. Their
    // identifiers are declarations/names, not module-evaluation value reads.
    if (
      ts.isImportDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      generatedStatements.has(stmt)
    )
      continue;
    refuseModuleEvaluationUnbound(stmt, checker, skippedDeclarations);
  }

  const keptNames = new Set<string>();
  const addBindingNames = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) {
      keptNames.add(name.text);
      return;
    }
    for (const element of name.elements) {
      if (!ts.isOmittedExpression(element)) addBindingNames(element.name);
    }
  };
  for (const stmt of kept) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name !== undefined) keptNames.add(stmt.name.text);
    if (ts.isVariableStatement(stmt)) {
      for (const declaration of stmt.declarationList.declarations)
        addBindingNames(declaration.name);
    }
  }
  const routeExports = new Set<string>();
  for (const stmt of kept) {
    if (!ts.canHaveModifiers(stmt)) continue;
    if (!ts.getModifiers(stmt)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      continue;
    }
    if (ts.isFunctionDeclaration(stmt) && stmt.name !== undefined) {
      routeExports.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const declaration of stmt.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) routeExports.add(declaration.name.text);
      }
    }
  }

  const serverQueryFactories = serverQueryFactoryCalls(kept, input.module.queryNodes, checker);
  const reload = serverModuleReloadFacts(
    kept,
    authoredSourceNodes,
    serverQueryFactories,
    getDefinitions,
    checker,
  );
  const hygienic = hygienicEvalBindings(kept, sf, checker);
  const readsPublicEnvironment = input.module.source.includes("import.meta");
  const commitBoundaries = commitBoundariesOfModuleV1(input);
  const sourceSites =
    commitBoundaries.inline.length === 0
      ? []
      : sourceInlineSitesOf(input.project, input.sourcePath);
  const inlineCommitSites = commitBoundaries.inline.map((row) => {
    const site = sourceSites.find(
      (candidate) =>
        candidate.nodePath.length === row.nodePath.length &&
        candidate.nodePath.every((step, at) => row.nodePath[at] === step),
    );
    if (site === undefined) throw publishFault("inline server function has no source site");
    return { start: site.startOffset, end: site.endOffset, mode: row.mode };
  });
  const inlineWrapped = new Set<number>();
  const transformed = hygienic.map((stmt) => {
    const replaced = replaceInlineNativeRouteFunctions(
      wrapInlineCommitBoundariesV1(
        stripTierMarker(stmt, getDefinitions),
        sf,
        inlineCommitSites,
        inlineWrapped,
      ),
      sf,
      inlineRoutes,
    );
    return readsPublicEnvironment ? rewriteImportMetaEnv(replaced) : replaced;
  });
  // An emitted inline server function without its boundary would run in its caller's mode.
  for (const site of inlineCommitSites) {
    if (
      !inlineWrapped.has(site.start) &&
      kept.some(
        (stmt) =>
          !generatedStatements.has(stmt) &&
          stmt.pos >= 0 &&
          stmt.getStart(sf) <= site.start &&
          site.end <= stmt.end,
      )
    ) {
      throw publishFault("an emitted inline server function has no commit boundary");
    }
  }
  const missingExports = new Map<string, string>();
  for (const [name, local] of listedExports) {
    if (keptNames.has(local) && !routeExports.has(name)) missingExports.set(name, local);
  }
  for (const name of input.routeNames) {
    if (!routeExports.has(name) && !reExportedNames.has(name) && !missingExports.has(name))
      missingExports.set(name, name);
  }
  if (missingExports.size > 0) {
    transformed.push(
      ts.factory.createExportDeclaration(
        undefined,
        false,
        ts.factory.createNamedExports(
          [...missingExports].map(([name, local]) =>
            ts.factory.createExportSpecifier(false, local === name ? undefined : local, name),
          ),
        ),
        undefined,
      ),
    );
  }

  const transportQueries = wrapServerQueryFactories(transformed, serverQueryFactories);
  const authoredThrows = markRetainedAuthoredThrows(transportQueries.statements);
  const authoredClasses = registerAuthoredClasses(authoredThrows.statements);
  const printer = ts.createPrinter({ removeComments: true });
  const strippedSource = authoredClasses.statements
    .map((stmt) => printer.printNode(ts.EmitHint.Unspecified, stmt, sf))
    .join("\n");
  const transpiled = ts.transpileModule(strippedSource, {
    fileName: input.sourcePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      removeComments: true,
      alwaysStrict: false,
      useDefineForClassFields: true,
    },
  }).outputText;
  // Close and rewrite the graph over emitted JavaScript, after TypeScript has
  // elided type-only and value-unused imports. The package/link roster thereby
  // describes bytes the worker actually loads, not source-only dependencies.
  const emittedFile = ts.createSourceFile(
    input.outputPath,
    transpiled,
    ts.ScriptTarget.ES2020,
    true,
    ts.ScriptKind.JS,
  );
  const environmentNames = emittedEnvironmentNames(emittedFile);
  const rewritten = rewriteServerModuleSpecifiers([...emittedFile.statements], emittedFile, input);
  const outputStatements = [...rewritten.statements];
  withCommitBoundariesV1(
    outputStatements,
    commitBoundaries.named,
    relativeModuleSpecifier(input.outputPath, "__karst/runtime.js"),
    inlineWrapped.size > 0,
  );
  if (transportQueries.factoryName !== undefined) {
    // Internal key-rule import, as the client's `_$queryFactory`; not an authored graph edge.
    outputStatements.unshift(
      ts.factory.createImportDeclaration(
        undefined,
        ts.factory.createImportClause(
          false,
          undefined,
          ts.factory.createNamedImports([
            ts.factory.createImportSpecifier(
              false,
              ts.factory.createIdentifier("createTransportQuery"),
              ts.factory.createIdentifier(transportQueries.factoryName),
            ),
          ]),
        ),
        ts.factory.createStringLiteral(
          relativeModuleSpecifier(input.outputPath, "__karst/runtime.js"),
        ),
      ),
    );
  }
  if (authoredClasses.registrarName !== undefined) {
    // Internal provenance import, as the throw marker's.
    outputStatements.unshift(
      ts.factory.createImportDeclaration(
        undefined,
        ts.factory.createImportClause(
          false,
          undefined,
          ts.factory.createNamedImports([
            ts.factory.createImportSpecifier(
              false,
              ts.factory.createIdentifier("registerAuthoredClass"),
              ts.factory.createIdentifier(authoredClasses.registrarName),
            ),
          ]),
        ),
        ts.factory.createStringLiteral(
          relativeModuleSpecifier(input.outputPath, "__karst/runtime.js"),
        ),
      ),
    );
  }
  if (authoredThrows.markerName !== undefined) {
    // Internal provenance import is not an authored graph edge or capability grant.
    outputStatements.unshift(
      ts.factory.createImportDeclaration(
        undefined,
        ts.factory.createImportClause(
          false,
          undefined,
          ts.factory.createNamedImports([
            ts.factory.createImportSpecifier(
              false,
              ts.factory.createIdentifier("markAuthoredThrow"),
              ts.factory.createIdentifier(authoredThrows.markerName),
            ),
          ]),
        ),
        ts.factory.createStringLiteral(
          relativeModuleSpecifier(input.outputPath, "__karst/runtime.js"),
        ),
      ),
    );
  }
  const source =
    outputStatements
      .map((stmt) => printer.printNode(ts.EmitHint.Unspecified, stmt, emittedFile))
      .join("\n") + "\n";
  const resolutions = rewritten.resolutions;
  if (input.contextMode !== "explicit-browser")
    return { source, edges: rewritten.edges, reload, tables, resolutions, environmentNames };
  try {
    return {
      source: browserInvocationContextModule(source, input.outputPath, input.sourcePath),
      edges: rewritten.edges,
      reload,
      tables,
      resolutions,
      environmentNames,
    };
  } catch (error) {
    if (!(error instanceof BrowserContextSourceError)) throw error;
    throw new PublisherUserError("KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED", error.message, {
      id: "rewrite-browser-context-flow",
      params: { module: input.sourcePath, reason: error.reason },
    });
  }
}

/** A module's own re-import facts, before the graph adds its authored imports. */
type ServerModuleOwnReloadFacts = Readonly<Omit<ServerModuleReloadFactsV1, "imports">>;

/**
 * The re-import facts of one module's kept statements. Generated statements (collections, inline
 * routes, narrowed exports) and Router query factories, which emission rewrites to transport
 * queries, run only Karst code; a factory's other arguments still count. A `GET(...)` definition
 * (`getDefinitions`) is a server function declaration, which emission writes as `const f = fn`,
 * and counts as one: no load effect, no state. An authored statement has a load effect when it
 * evaluates more than its own bindings: an initializer, destructuring default or computed key that
 * calls, constructs (except an empty global `Map`, `Set`, `WeakMap` or `WeakSet`), awaits or
 * assigns. A binding holds state when it is `let` or `var`, or a `const`
 * or `export default` whose value is not a function or a primitive literal. Any other statement (a
 * class, which emission also registers at load, an enum, a namespace, an expression or control
 * statement other than a directive) counts as both. Property writes anywhere in the kept code,
 * function bodies and inline routes included, are classified by {@link propertyWriteOwner}: a
 * write to an imported binding is a foreign write, and a write to a function the module declares
 * at top level holds state. Implicit calls (getters, iterators, coercion) are not detected.
 */
function serverModuleReloadFacts(
  kept: readonly ts.Statement[],
  authoredSourceNodes: ReadonlyMap<ts.Statement, ts.Node>,
  serverQueryFactories: ReadonlySet<ts.Node>,
  getDefinitions: ReadonlySet<string>,
  checker: ts.TypeChecker,
): ServerModuleOwnReloadFacts {
  let loadEffects = false;
  let topLevelState = false;
  let foreignWrites = false;
  const effect = (node: ts.Node): boolean => evaluatesEffect(node, checker);
  for (const stmt of kept) {
    for (const owner of propertyWriteOwners(stmt, checker)) {
      if (owner === "foreign") foreignWrites = true;
      else topLevelState = true;
    }
    if (!authoredSourceNodes.has(stmt)) continue;
    if (
      ts.isImportDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      ts.isFunctionDeclaration(stmt) ||
      isGetDefinition(stmt, getDefinitions) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isEmptyStatement(stmt) ||
      (ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression))
    )
      continue;
    if (ts.isExportAssignment(stmt)) {
      if (effect(stmt.expression)) loadEffects = true;
      // `export default name` re-exports a binding already classified where it is declared.
      if (!ts.isIdentifier(stmt.expression) && !isImmutableValue(stmt.expression))
        topLevelState = true;
      continue;
    }
    if (!ts.isVariableStatement(stmt)) {
      loadEffects = true;
      topLevelState = true;
      continue;
    }
    const mutableBinding = (stmt.declarationList.flags & ts.NodeFlags.Const) === 0;
    for (const declaration of stmt.declarationList.declarations) {
      if (effect(declaration.name)) loadEffects = true;
      const initializer =
        declaration.initializer === undefined ? undefined : unwrapped(declaration.initializer);
      if (initializer !== undefined && serverQueryFactories.has(initializer)) {
        if ((initializer as ts.CallExpression).arguments.some(effect)) loadEffects = true;
        continue;
      }
      if (initializer !== undefined && effect(initializer)) loadEffects = true;
      if (mutableBinding || initializer === undefined || !isImmutableValue(initializer))
        topLevelState = true;
    }
  }
  return Object.freeze({ loadEffects, topLevelState, foreignWrites });
}

/** `expression` without parentheses, `as`, `satisfies` and `!`. */
function unwrapped(expression: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression)
  )
    expression = expression.expression;
  return expression;
}

/** A function or a primitive literal: a value no code can change. */
function isImmutableValue(expression: ts.Expression): boolean {
  return (
    ts.isArrowFunction(expression) ||
    ts.isFunctionExpression(expression) ||
    ts.isStringLiteral(expression) ||
    ts.isNumericLiteral(expression) ||
    ts.isBigIntLiteral(expression) ||
    ts.isNoSubstitutionTemplateLiteral(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isPrefixUnaryExpression(expression) &&
      (ts.isNumericLiteral(expression.operand) || ts.isBigIntLiteral(expression.operand)))
  );
}

const EMPTY_COLLECTION_CONSTRUCTORS = new Set(["Map", "Set", "WeakMap", "WeakSet"]);

/**
 * Whether evaluating `node` at load runs code beyond building its value; bodies are not run. The
 * residue checker has no lib, so a global constructor name resolves to no symbol.
 */
function evaluatesEffect(expression: ts.Node, checker: ts.TypeChecker): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isFunctionLike(node)) {
      // A body runs later; a computed member name runs now.
      const name = (node as { readonly name?: ts.Node }).name;
      if (name !== undefined && ts.isComputedPropertyName(name)) visit(name);
      return;
    }
    if (ts.isClassExpression(node)) {
      found = true;
      return;
    }
    if (ts.isNewExpression(node)) {
      if (
        !(
          ts.isIdentifier(node.expression) &&
          EMPTY_COLLECTION_CONSTRUCTORS.has(node.expression.text) &&
          checker.getSymbolAtLocation(node.expression) === undefined &&
          (node.arguments?.length ?? 0) === 0
        )
      )
        found = true;
      return;
    }
    if (
      ts.isCallExpression(node) ||
      ts.isTaggedTemplateExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isDeleteExpression(node) ||
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(expression);
  return found;
}

/** Built-in calls that write properties of their first argument. */
const PROPERTY_WRITING_CALLS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Object", new Set(["assign", "defineProperties", "defineProperty", "setPrototypeOf"])],
  ["Reflect", new Set(["defineProperty", "set"])],
]);

/**
 * The owner of each property `node` writes anywhere in its subtree, function bodies included: an
 * assignment or compound assignment to, `delete` of, or `++`/`--` on a member, or a
 * {@link PROPERTY_WRITING_CALLS} target. Writes whose owner {@link propertyWriteOwner} cannot
 * name are omitted. Destructuring assignment targets are not followed.
 */
function propertyWriteOwners(
  node: ts.Node,
  checker: ts.TypeChecker,
): readonly PropertyWriteOwner[] {
  const owners: PropertyWriteOwner[] = [];
  const member = (target: ts.Expression): void => {
    const access = unwrapped(target);
    if (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) {
      const owner = propertyWriteOwner(access.expression, checker);
      if (owner !== undefined) owners.push(owner);
    }
  };
  const visit = (current: ts.Node): void => {
    if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      current.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      member(current.left);
    else if (ts.isDeleteExpression(current)) member(current.expression);
    else if (
      (ts.isPrefixUnaryExpression(current) || ts.isPostfixUnaryExpression(current)) &&
      (current.operator === ts.SyntaxKind.PlusPlusToken ||
        current.operator === ts.SyntaxKind.MinusMinusToken)
    )
      member(current.operand);
    else if (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      ts.isIdentifier(current.expression.expression) &&
      PROPERTY_WRITING_CALLS.get(current.expression.expression.text)?.has(
        current.expression.name.text,
      ) === true &&
      current.arguments[0] !== undefined
    ) {
      const owner = propertyWriteOwner(current.arguments[0], checker);
      if (owner !== undefined) owners.push(owner);
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return owners;
}

/** Whose property a write changes: another module's (`foreign`) or this module's top level. */
type PropertyWriteOwner = "foreign" | "own";

/**
 * The owner of a property write to `base`, followed through member and element access
 * (`f.prototype`, `ns.f`) to its root binding and through local bindings initialised from such a
 * chain (`const g = f`, `const { f } = ns`). `foreign`: the root is an import, or a binding whose
 * type has call signatures (a function-typed parameter). `own`: it is a function or class this
 * module declares at top level. A function or class declared inside a body is a fresh value per
 * call and has no owner, nor does any other base.
 */
function propertyWriteOwner(
  base: ts.Expression,
  checker: ts.TypeChecker,
  seen: Set<ts.Symbol> = new Set(),
): PropertyWriteOwner | undefined {
  let root = unwrapped(base);
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root))
    root = unwrapped(root.expression);
  if (!ts.isIdentifier(root)) return undefined;
  const symbol = checker.getSymbolAtLocation(root);
  if (symbol === undefined || seen.has(symbol)) return undefined;
  seen.add(symbol);
  const declaration = symbol.declarations?.[0];
  if (declaration === undefined) return undefined;
  if (
    ts.isImportSpecifier(declaration) ||
    ts.isImportClause(declaration) ||
    ts.isNamespaceImport(declaration) ||
    ts.isImportEqualsDeclaration(declaration)
  )
    return "foreign";
  if (ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration))
    return ts.isSourceFile(declaration.parent) ? "own" : undefined;
  let binding: ts.Node = declaration;
  while (ts.isBindingElement(binding)) binding = binding.parent.parent;
  if (ts.isVariableDeclaration(binding) && binding.initializer !== undefined) {
    const initializer = unwrapped(binding.initializer);
    if (ts.isFunctionLike(initializer) || ts.isClassExpression(initializer))
      return ts.isSourceFile(binding.parent.parent.parent) ? "own" : undefined;
    const aliased = propertyWriteOwner(initializer, checker, seen);
    if (aliased !== undefined) return aliased;
  }
  return checker.getTypeAtLocation(root).getCallSignatures().length > 0 ? "foreign" : undefined;
}

/**
 * The kept statements without each helper the server half never names (#1181). A helper is an
 * authored, unexported top-level function declaration or single function-valued variable
 * declaration that is not a route, not listed by a local export list, holds no inline route and
 * is not itself a `"use server"` function; declaring one runs nothing at load. Every other kept
 * statement is a root. A helper stays when a root, or a helper that stays, names it: any identifier
 * with its name counts, so shadowing or a property name only keeps more. A helper only components
 * use is dropped with its reads, so `transpileModule` then elides the imports only it used.
 */
function withoutUnreachedHelpers(
  kept: readonly ts.Statement[],
  input: Readonly<{
    sourceFile: ts.SourceFile;
    authoredSourceNodes: ReadonlyMap<ts.Statement, ts.Node>;
    /** Names the module exports or serves as routes. */
    named: ReadonlySet<string>;
    inlineRoutes: readonly Readonly<{ start: number; end: number }>[];
    skippedDeclarations: Set<ts.Node>;
  }>,
): ts.Statement[] {
  const helperName = (stmt: ts.Statement): string | undefined => {
    if (
      !input.authoredSourceNodes.has(stmt) ||
      !ts.canHaveModifiers(stmt) ||
      ts.getModifiers(stmt)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    )
      return undefined;
    let name: string;
    let body: ts.ConciseBody | undefined;
    if (ts.isFunctionDeclaration(stmt) && stmt.name !== undefined) {
      name = stmt.name.text;
      body = stmt.body;
    } else if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.length === 1) {
      const declaration = stmt.declarationList.declarations[0]!;
      let initializer = declaration.initializer;
      while (initializer !== undefined && ts.isParenthesizedExpression(initializer)) {
        initializer = initializer.expression;
      }
      if (
        !ts.isIdentifier(declaration.name) ||
        initializer === undefined ||
        !(ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
      )
        return undefined;
      name = declaration.name.text;
      body = initializer.body;
    } else return undefined;
    if (input.named.has(name)) return undefined;
    if (body !== undefined && ts.isBlock(body) && opensWithTierDirective(body)) return undefined;
    const start = stmt.getStart(input.sourceFile);
    if (input.inlineRoutes.some((route) => route.start >= start && route.end <= stmt.end))
      return undefined;
    return name;
  };
  const helpers = new Map<string, ts.Statement[]>();
  const helperOf = new Map<ts.Statement, string>();
  for (const stmt of kept) {
    const name = helperName(stmt);
    if (name === undefined) continue;
    helperOf.set(stmt, name);
    helpers.set(name, [...(helpers.get(name) ?? []), stmt]);
  }
  if (helpers.size === 0) return [...kept];
  const reached = new Set<string>();
  const pending = kept.filter((stmt) => !helperOf.has(stmt));
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && helpers.has(node.text) && !reached.has(node.text)) {
      reached.add(node.text);
      pending.push(...helpers.get(node.text)!);
    }
    ts.forEachChild(node, visit);
  };
  for (let cursor = 0; cursor < pending.length; cursor += 1) visit(pending[cursor]!);
  return kept.filter((stmt) => {
    const name = helperOf.get(stmt);
    if (name === undefined || reached.has(name)) return true;
    input.skippedDeclarations.add(input.authoredSourceNodes.get(stmt)!);
    return false;
  });
}

/**
 * The kept statements without the client-only declarations no other kept code names. A
 * client-only declaration is an authored, unexported top-level variable, function or class
 * declaration that is not a route, not listed by a local export list, holds no inline route, is
 * not a `"use server"` function, and reads (outside type positions) a value import of a package
 * with no server copy (`hasNoServerCopy`), directly or through another
 * client-only declaration it names. Such code could never load on the server, and the module
 * could not publish with it, so dropping it loses nothing the server ran; `transpileModule` then
 * elides the import.
 *
 * Dropping must not change what the code that stays observes, so it refuses KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE naming the
 * declaration when kept code names a client-only declaration, or when a binding escapes the
 * dropped declaration's load-time evaluation ({@link loadTimeEscapes}) and is another import, or
 * a module binding kept code reads other than a `const` bound to a primitive literal. Names are
 * compared by spelling, so shadowing only refuses more.
 */
function withoutClientOnlyDeclarations(
  kept: readonly ts.Statement[],
  input: Readonly<{
    sourceFile: ts.SourceFile;
    sourcePath: string;
    authoredSourceNodes: ReadonlyMap<ts.Statement, ts.Node>;
    /** Names the module exports or serves as routes. */
    named: ReadonlySet<string>;
    inlineRoutes: readonly Readonly<{ start: number; end: number }>[];
    skippedDeclarations: Set<ts.Node>;
  }>,
): ts.Statement[] {
  // Local name -> specifier, for every value import and for those the server cannot load.
  const imported = new Map<string, string>();
  const unavailable = new Map<string, string>();
  // Local names of namespace-of-builders import rows (the catalog's `v`).
  const builderNamespaces = new Set<string>();
  for (const stmt of kept) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const clause = stmt.importClause;
    if (clause === undefined || clause.isTypeOnly) continue;
    const specifier = stmt.moduleSpecifier.text;
    const bindings = clause.namedBindings;
    const locals = [
      ...(clause.name === undefined ? [] : [clause.name.text]),
      ...(bindings === undefined
        ? []
        : ts.isNamespaceImport(bindings)
          ? [bindings.name.text]
          : bindings.elements.filter((row) => !row.isTypeOnly).map((row) => row.name.text)),
    ];
    if (bindings !== undefined && ts.isNamedImports(bindings)) {
      for (const row of bindings.elements) {
        if (!row.isTypeOnly && isNamespaceRow(specifier, (row.propertyName ?? row.name).text))
          builderNamespaces.add(row.name.text);
      }
    }
    for (const local of locals) {
      imported.set(local, specifier);
      if (serverUnavailableSpecifier(specifier)) unavailable.set(local, specifier);
    }
  }
  if (unavailable.size === 0) return [...kept];
  const functionBody = (expression: ts.Expression | undefined): ts.ConciseBody | undefined => {
    while (expression !== undefined && ts.isParenthesizedExpression(expression)) {
      expression = expression.expression;
    }
    return expression !== undefined &&
      (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression))
      ? expression.body
      : undefined;
  };
  // Every top-level declaration by name; candidates also by statement.
  const localDeclarations = new Map<string, ts.Statement>();
  const candidates = new Map<ts.Statement, readonly string[]>();
  for (const stmt of kept) {
    let names: readonly string[];
    let serverFunction = false;
    if (
      (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
      stmt.name !== undefined
    ) {
      names = [stmt.name.text];
      serverFunction =
        ts.isFunctionDeclaration(stmt) &&
        stmt.body !== undefined &&
        opensWithTierDirective(stmt.body);
    } else if (ts.isVariableStatement(stmt)) {
      names = stmt.declarationList.declarations.flatMap((row) => declarationBindingNames(row.name));
      serverFunction = stmt.declarationList.declarations.some((row) => {
        const body = functionBody(row.initializer);
        return body !== undefined && ts.isBlock(body) && opensWithTierDirective(body);
      });
    } else continue;
    for (const name of names) localDeclarations.set(name, stmt);
    if (
      names.length === 0 ||
      serverFunction ||
      !input.authoredSourceNodes.has(stmt) ||
      ts.getModifiers(stmt)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ||
      names.some((name) => input.named.has(name))
    )
      continue;
    const start = stmt.getStart(input.sourceFile);
    if (input.inlineRoutes.some((route) => route.start >= start && route.end <= stmt.end)) continue;
    candidates.set(stmt, names);
  }
  const reads = new Map<ts.Statement, ReadonlySet<string>>();
  const readsOf = (stmt: ts.Statement): ReadonlySet<string> => {
    let names = reads.get(stmt);
    if (names === undefined) reads.set(stmt, (names = valueIdentifierNames(stmt)));
    return names;
  };
  // Client-only (to a fixpoint), with the unavailable import its chain reaches.
  type Origin = { readonly specifier: string; readonly bindings: readonly string[] };
  const origins = new Map<ts.Statement, Origin>();
  const clientOnly = new Map<string, ts.Statement>();
  for (let changed = true; changed;) {
    changed = false;
    for (const [stmt, names] of candidates) {
      if (origins.has(stmt)) continue;
      let origin: Origin | undefined;
      for (const name of readsOf(stmt)) {
        const specifier = unavailable.get(name);
        if (specifier !== undefined) {
          origin = {
            specifier,
            bindings: [...readsOf(stmt)].filter((read) => unavailable.get(read) === specifier),
          };
          break;
        }
      }
      if (origin === undefined) {
        const via = [...readsOf(stmt)].find((name) => clientOnly.has(name));
        if (via !== undefined) origin = origins.get(clientOnly.get(via)!);
      }
      if (origin === undefined) continue;
      origins.set(stmt, origin);
      for (const name of names) clientOnly.set(name, stmt);
      changed = true;
    }
  }
  if (clientOnly.size === 0) return [...kept];
  const dropped = new Set(clientOnly.values());
  const refuse = (stmt: ts.Statement, reason: string): never => {
    const declaration = candidates.get(stmt)![0]!;
    const { specifier, bindings } = origins.get(stmt)!;
    throw new PublisherUserError(
      "KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE",
      `server code in ${JSON.stringify(input.sourcePath)} cannot drop ${JSON.stringify(declaration)}, which ` +
        `reads ${JSON.stringify(specifier)}, a package with no server copy: ${reason}; move ` +
        `${JSON.stringify(declaration)} and the code it shares out of server-reached code`,
      {
        id: "move-client-import-out-of-server-code",
        params: {
          module: input.sourcePath,
          specifier,
          package: packageRootOf(specifier),
          bindings: [...bindings],
          declaration,
        },
      },
    );
  };
  const keptReads = new Set<string>();
  for (const stmt of kept) {
    if (dropped.has(stmt) || ts.isImportDeclaration(stmt)) continue;
    for (const name of readsOf(stmt)) keptReads.add(name);
  }
  for (const [name, stmt] of clientOnly) {
    if (keptReads.has(name)) refuse(stmt, `kept code reads ${JSON.stringify(name)}`);
  }
  /** A module `const` bound to a primitive literal: no load-time code can change it. */
  const literalConstant = (name: string): boolean => {
    const stmt = localDeclarations.get(name);
    if (
      stmt === undefined ||
      !ts.isVariableStatement(stmt) ||
      (stmt.declarationList.flags & ts.NodeFlags.Const) === 0
    )
      return false;
    const declaration = stmt.declarationList.declarations.find(
      (row) => ts.isIdentifier(row.name) && row.name.text === name,
    );
    return declaration?.initializer !== undefined && isPrimitiveLiteral(declaration.initializer);
  };
  for (const stmt of dropped) {
    const own = new Set(candidates.get(stmt));
    const escaped = loadTimeEscapes(
      stmt,
      (name) => (own.has(name) ? undefined : localDeclarations.get(name)),
      builderNamespaces,
    );
    for (const name of escaped) {
      if (own.has(name) || unavailable.has(name) || clientOnly.has(name)) continue;
      if (imported.has(name))
        refuse(stmt, `it calls, writes or passes import ${JSON.stringify(name)} at load`);
      if (localDeclarations.has(name) && keptReads.has(name) && !literalConstant(name))
        refuse(
          stmt,
          `it calls, writes or passes ${JSON.stringify(name)}, which kept code reads, at load`,
        );
    }
  }
  return kept.filter((stmt) => {
    if (!dropped.has(stmt)) return true;
    input.skippedDeclarations.add(input.authoredSourceNodes.get(stmt)!);
    return false;
  });
}

/** A number, string, boolean, `null` or bigint literal, or a template with no substitutions. */
function isPrimitiveLiteral(expression: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (
    ts.isPrefixUnaryExpression(expression) &&
    (expression.operator === ts.SyntaxKind.MinusToken ||
      expression.operator === ts.SyntaxKind.PlusToken)
  )
    return ts.isNumericLiteral(expression.operand) || ts.isBigIntLiteral(expression.operand);
  return (
    ts.isNumericLiteral(expression) ||
    ts.isBigIntLiteral(expression) ||
    ts.isStringLiteral(expression) ||
    ts.isNoSubstitutionTemplateLiteral(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword
  );
}

/** A bare specifier server emission would refuse because its package has no server copy. */
function serverUnavailableSpecifier(specifier: string): boolean {
  return (
    hasNoServerCopy(specifier) &&
    !isReservedCapabilitySpecifier(specifier) &&
    specifier !== "karst/db/schema" &&
    specifier !== "karst/reactive-data"
  );
}

/**
 * Is `node` a name a declaration binds, rather than a read? `parent` is passed because generated
 * statements carry no parent links.
 */
function isDeclaredName(node: ts.Identifier, parent: ts.Node | undefined): boolean {
  if (parent === undefined) return false;
  return (
    ((ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
      parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === node)
  );
}

/** The identifier spellings `node` reads or writes outside type positions. */
function valueIdentifierNames(node: ts.Node): Set<string> {
  const names = new Set<string>();
  const visit = (current: ts.Node, parent: ts.Node | undefined): void => {
    if (ts.isTypeNode(current) && !ts.isExpressionWithTypeArguments(current)) return;
    if (ts.isIdentifier(current)) {
      if (!isDeclaredName(current, parent)) names.add(current.text);
      return;
    }
    ts.forEachChild(current, (child) => visit(child, current));
  };
  visit(node, undefined);
  return names;
}

/**
 * The bindings that escape evaluating `stmt` at load: every name in the callee or an argument of
 * a call, `new` or tagged template that runs at load, and in the target of a write. A plain read
 * does not escape. A function body runs at load only when called where it stands; one that is an
 * argument or part of a callee may run, so all of it escapes. An escaped module binding's own
 * declaration (`declarationOf`) escapes too, transitively, since calling or passing it runs or
 * shares what it holds.
 *
 * A builder call `ns.member(...)` through a namespace-of-builders import (`builderNamespaces`, the
 * catalog's `v`; `isNamespaceBuilderName`) is the exception: a builder only reads its arguments,
 * writes only what it creates and stores a function argument unrun, so its arguments are visited
 * as reads rather than escaped, and a function argument is skipped, inline or as the name of a
 * module function (a function declaration, or a `const` bound to a function). A builder may call
 * an argument's method (`options.map`), so a function nested in another argument escapes in full,
 * and a module binding an argument names is followed into its declaration once under the same
 * rule; an imported argument's methods cannot be seen and are admitted. Inside a class, where its
 * name may shadow the namespace's, every call escapes.
 */
function loadTimeEscapes(
  stmt: ts.Statement,
  declarationOf: (name: string) => ts.Node | undefined,
  builderNamespaces: ReadonlySet<string>,
): ReadonlySet<string> {
  const escaped = new Set<string>();
  // Depth inside classes, where a class name may shadow a builder namespace's name.
  let scoped = 0;
  // Depth inside builder arguments, where a nested function may run at load.
  let builderArguments = 0;
  // Declarations a builder argument names, followed under the builder-argument rule (`follow`).
  const followed = new Set<ts.Node>();
  const isBuilderCall = (node: ts.CallExpression): boolean => {
    const callee = node.expression;
    return (
      scoped === 0 &&
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      ts.isIdentifier(callee.name) &&
      builderNamespaces.has(callee.expression.text) &&
      isNamespaceBuilderName(callee.name.text)
    );
  };
  const walked = new Set<ts.Node>();
  const escapeAll = (node: ts.Node, parent: ts.Node | undefined): void => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isIdentifier(node)) {
      if (!isDeclaredName(node, parent ?? node.parent)) note(node.text);
      return;
    }
    ts.forEachChild(node, (child) => escapeAll(child, node));
  };
  const note = (name: string): void => {
    if (escaped.has(name)) return;
    escaped.add(name);
    const declaration = declarationOf(name);
    if (declaration === undefined || walked.has(declaration)) return;
    walked.add(declaration);
    escapeAll(declaration, undefined);
  };
  /** Inside builder arguments: a module binding's declaration, visited once as an argument. */
  const follow = (name: string): void => {
    const declaration = declarationOf(name);
    if (declaration === undefined || followed.has(declaration) || walked.has(declaration)) return;
    followed.add(declaration);
    visit(declaration);
  };
  /** Whether `name` is a module function: a function declaration or a `const` bound to one. */
  const namesModuleFunction = (name: string): boolean => {
    const declaration = declarationOf(name);
    if (declaration === undefined) return false;
    if (ts.isFunctionDeclaration(declaration)) return true;
    if (
      !ts.isVariableStatement(declaration) ||
      (declaration.declarationList.flags & ts.NodeFlags.Const) === 0
    )
      return false;
    const row = declaration.declarationList.declarations.find(
      (candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === name,
    );
    const value = row?.initializer && unwrapped(row.initializer);
    return value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isIdentifier(node)) {
      if (builderArguments > 0 && !isDeclaredName(node, node.parent)) follow(node.text);
      return;
    }
    if (ts.isFunctionLike(node) && !isImmediatelyInvoked(node)) {
      if (builderArguments > 0) escapeAll(node, undefined);
      return;
    }
    if (ts.isCallExpression(node) && isBuilderCall(node)) {
      builderArguments += 1;
      for (const argument of node.arguments) {
        const value = unwrapped(argument);
        if (
          ts.isArrowFunction(value) ||
          ts.isFunctionExpression(value) ||
          (ts.isIdentifier(value) && namesModuleFunction(value.text))
        )
          continue;
        visit(argument);
      }
      builderArguments -= 1;
      return;
    }
    if (
      ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isTaggedTemplateExpression(node)
    ) {
      escapeAll(node, undefined);
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      escapeAll(node.left, node);
      visit(node.right);
      return;
    }
    if (
      ts.isDeleteExpression(node) ||
      ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken))
    ) {
      escapeAll(node, undefined);
      return;
    }
    // Spreading or array-destructuring a value runs its iterator; `+` and templates run toString.
    if (
      ts.isSpreadElement(node) ||
      ts.isSpreadAssignment(node) ||
      ts.isTemplateExpression(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    ) {
      escapeAll(node, undefined);
      return;
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isArrayBindingPattern(node.name) &&
      node.initializer !== undefined
    ) {
      escapeAll(node.initializer, undefined);
      visit(node.name);
      return;
    }
    if (ts.isClassLike(node)) {
      scoped += 1;
      ts.forEachChild(node, visit);
      scoped -= 1;
      return;
    }
    ts.forEachChild(node, visit);
  };
  if (ts.isClassDeclaration(stmt)) {
    for (const member of stmt.members) {
      if (ts.isPropertyDeclaration(member) && isStaticMember(member)) visit(member);
    }
  } else if (ts.isVariableStatement(stmt)) {
    visit(stmt);
  }
  return escaped;
}

/** The names a variable declaration's binding name binds. */
function declarationBindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : declarationBindingNames(element.name),
  );
}

/**
 * The Router `query(source, name)` call of each retained server query declaration. Its cache keys
 * must follow the transport key rule the client, SSR and host use (`createTransportQuery`), so a
 * server-authored `keyFor(new Date(0))` names the same instance a client caches.
 */
function serverQueryFactoryCalls(
  kept: readonly ts.Statement[],
  queryNodes: ReadonlyMap<string, NormNode>,
  checker: ts.TypeChecker,
): ReadonlySet<ts.Node> {
  const calls = new Set<ts.Node>();
  const fromRouter = (importDeclaration: ts.Node): boolean =>
    ts.isImportDeclaration(importDeclaration) &&
    ts.isStringLiteral(importDeclaration.moduleSpecifier) &&
    importDeclaration.moduleSpecifier.text === "@solidjs/router";
  const isRouterQuery = (callee: ts.Expression): boolean => {
    if (ts.isIdentifier(callee)) {
      const declaration = checker.getSymbolAtLocation(callee)?.declarations?.[0];
      return (
        declaration !== undefined &&
        ts.isImportSpecifier(declaration) &&
        (declaration.propertyName ?? declaration.name).text === "query" &&
        fromRouter(declaration.parent.parent.parent)
      );
    }
    if (
      !ts.isPropertyAccessExpression(callee) ||
      callee.name.text !== "query" ||
      !ts.isIdentifier(callee.expression)
    )
      return false;
    const declaration = checker.getSymbolAtLocation(callee.expression)?.declarations?.[0];
    return (
      declaration !== undefined &&
      ts.isNamespaceImport(declaration) &&
      fromRouter(declaration.parent.parent)
    );
  };
  for (const stmt of kept) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const declaration of stmt.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        queryNodes.get(declaration.name.text)?.kind !== "RouterServerQueryDecl"
      )
        continue;
      const found: ts.CallExpression[] = [];
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          node.arguments.length === 2 &&
          isRouterQuery(node.expression)
        )
          found.push(node);
        if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
      };
      if (declaration.initializer !== undefined) visit(declaration.initializer);
      if (found.length !== 1) {
        throw publishFault(
          `server query ${JSON.stringify(declaration.name.text)} has ${found.length} Router query calls`,
        );
      }
      calls.add(found[0]!);
    }
  }
  return calls;
}

/** Rewrite each selected `query(source, name)` to `createTransportQuery(query, source, name)`. */
function wrapServerQueryFactories(
  statements: readonly ts.Statement[],
  calls: ReadonlySet<ts.Node>,
): { readonly statements: readonly ts.Statement[]; readonly factoryName?: string } {
  if (calls.size === 0) return { statements };
  const names = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, collect);
  };
  statements.forEach(collect);
  let ordinal = 0;
  while (names.has(`__karstTransportQuery$${ordinal}`)) ordinal += 1;
  const factoryName = `__karstTransportQuery$${ordinal}`;
  let wrapped = 0;
  const transformed = ts.transform(
    [...statements],
    [
      (context) => {
        const visit: ts.Visitor = (node) => {
          const next = ts.visitEachChild(node, visit, context);
          if (!ts.isCallExpression(next) || !calls.has(ts.getOriginalNode(node))) return next;
          wrapped += 1;
          return ts.factory.createCallExpression(
            ts.factory.createIdentifier(factoryName),
            undefined,
            [next.expression, ...next.arguments],
          );
        };
        return (node) => ts.visitNode(node, visit) as ts.Statement;
      },
    ],
  );
  try {
    if (wrapped !== calls.size)
      throw publishFault("server query factory call lost its source position");
    return { statements: [...transformed.transformed], factoryName };
  } finally {
    transformed.dispose();
  }
}

/** Mark retained authored throws before transpilation can introduce its own exceptions. */
function markRetainedAuthoredThrows(statements: readonly ts.Statement[]): {
  readonly statements: readonly ts.Statement[];
  readonly markerName?: string;
} {
  const names = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, collect);
  };
  statements.forEach(collect);
  let ordinal = 0;
  while (names.has(`__karstAuthoredThrow$${ordinal}`)) ordinal += 1;
  const markerName = `__karstAuthoredThrow$${ordinal}`;
  let marked = false;
  const transformed = ts.transform(
    [...statements],
    [
      (context) => {
        const visit: ts.Visitor = (node) => {
          const next = ts.visitEachChild(node, visit, context);
          if (!ts.isThrowStatement(next)) return next;
          marked = true;
          return ts.factory.updateThrowStatement(
            next,
            ts.factory.createCallExpression(ts.factory.createIdentifier(markerName), undefined, [
              next.expression,
            ]),
          );
        };
        return (node) => ts.visitNode(node, visit) as ts.Statement;
      },
    ],
  );
  try {
    return { statements: [...transformed.transformed], ...(marked ? { markerName } : {}) };
  } finally {
    transformed.dispose();
  }
}

/**
 * Register each top-level class right after its declaration, so a thrown instance of an authored
 * `Error` subclass is marked as an authored throw; a package's class is never registered.
 */
function registerAuthoredClasses(statements: readonly ts.Statement[]): {
  readonly statements: readonly ts.Statement[];
  readonly registrarName?: string;
} {
  // An ambient `declare class` is erased; its name may bind any value at runtime.
  const registered = (stmt: ts.Statement): stmt is ts.ClassDeclaration & { name: ts.Identifier } =>
    ts.isClassDeclaration(stmt) &&
    stmt.name !== undefined &&
    !ts.getModifiers(stmt)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword);
  if (!statements.some(registered)) return { statements };
  const names = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, collect);
  };
  statements.forEach(collect);
  let ordinal = 0;
  while (names.has(`__karstAuthoredClass$${ordinal}`)) ordinal += 1;
  const registrarName = `__karstAuthoredClass$${ordinal}`;
  return {
    statements: statements.flatMap((stmt) =>
      registered(stmt)
        ? [
            stmt,
            ts.factory.createExpressionStatement(
              ts.factory.createCallExpression(
                ts.factory.createIdentifier(registrarName),
                undefined,
                [ts.factory.createIdentifier(stmt.name.text)],
              ),
            ),
          ]
        : [stmt],
    ),
    registrarName,
  };
}

function generatedCall(
  receiver: ts.Expression,
  method: string,
  args: readonly ts.Expression[],
): ts.CallExpression {
  return ts.factory.createCallExpression(
    ts.factory.createPropertyAccessExpression(receiver, method),
    undefined,
    args,
  );
}

/** Emit only the declaration's inert facts; native tables come from the protected schema module. */
function frozenCollectionValue(value: unknown): ts.Expression {
  const freeze = (expression: ts.Expression): ts.Expression =>
    generatedCall(ts.factory.createIdentifier("Object"), "freeze", [expression]);
  if (value === null) return ts.factory.createNull();
  if (typeof value === "string") return ts.factory.createStringLiteral(value);
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 0
      ? ts.factory.createPrefixUnaryExpression(
          ts.SyntaxKind.MinusToken,
          ts.factory.createNumericLiteral(-value),
        )
      : ts.factory.createNumericLiteral(value);
  }
  if (value === true) return ts.factory.createTrue();
  if (value === false) return ts.factory.createFalse();
  if (Array.isArray(value)) {
    return freeze(ts.factory.createArrayLiteralExpression(value.map(frozenCollectionValue)));
  }
  if (value !== null && typeof value === "object") {
    return freeze(
      ts.factory.createObjectLiteralExpression(
        Object.entries(value).map(([key, field]) =>
          ts.factory.createPropertyAssignment(
            key === "__proto__"
              ? ts.factory.createComputedPropertyName(ts.factory.createStringLiteral(key))
              : ts.factory.createStringLiteral(key),
            frozenCollectionValue(field),
          ),
        ),
        true,
      ),
    );
  }
  throw new TypeError("canonical collection descriptor contains an unsupported value");
}

function generatedCollectionStatement(
  source: ts.VariableStatement,
  entity: EntityStatement,
  collection: CollectionView,
  version: string,
  sourcePath: string,
): { readonly statement: ts.VariableStatement } {
  const initializer = generatedCall(ts.factory.createIdentifier("Object"), "freeze", [
    ts.factory.createObjectLiteralExpression(
      [
        ts.factory.createPropertyAssignment("name", ts.factory.createStringLiteral(collection.key)),
        ts.factory.createPropertyAssignment(
          "fields",
          frozenCollectionValue(collection.descriptors),
        ),
        ts.factory.createPropertyAssignment(
          "__karstCollectionDeclaration",
          ts.factory.createCallExpression(ts.factory.createIdentifier("Symbol"), undefined, [
            ts.factory.createStringLiteral("karst.collection"),
          ]),
        ),
      ],
      true,
    ),
  ]);
  const declaration = source.declarationList.declarations[0];
  if (declaration === undefined || !ts.isIdentifier(declaration.name)) {
    throw new ModuleUnavailableError(
      version,
      "invalid-layout",
      `entity ${JSON.stringify(entity.name)} has no identifier declaration`,
      { module: sourcePath },
    );
  }
  return {
    statement: ts.factory.updateVariableStatement(
      source,
      source.modifiers,
      ts.factory.updateVariableDeclarationList(source.declarationList, [
        ts.factory.updateVariableDeclaration(
          declaration,
          declaration.name,
          undefined,
          undefined,
          initializer,
        ),
      ]),
    ),
  };
}

function refuseModuleCapabilityReads(
  statements: readonly ts.Statement[],
  checker: ts.TypeChecker,
  imports: readonly ImportBinding[],
  version: string,
  sourcePath: string,
): void {
  const locals = new Set(capabilityImportsOf(imports).map((binding) => binding.local));
  if (locals.size === 0) return;
  const walkedBodies = new Set<ts.Node>();
  const bodiesToWalk: ts.Node[] = [];
  const walk = (body: ts.Node): void => {
    if (!walkedBodies.has(body)) {
      walkedBodies.add(body);
      bodiesToWalk.push(body);
    }
  };
  const noteInvocation = (callee: ts.Identifier): void => {
    const symbol = checker.getSymbolAtLocation(callee);
    for (const declaration of symbol?.declarations ?? []) {
      // `new C()` runs C's instance field initializers and constructor, and its base's.
      if (ts.isClassDeclaration(declaration)) {
        for (const member of declaration.members) {
          if (ts.isConstructorDeclaration(member) && member.body !== undefined) walk(member.body);
          else if (ts.isPropertyDeclaration(member) && !isStaticMember(member)) walk(member);
        }
        const base = declaration.heritageClauses?.find(
          (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
        )?.types[0]?.expression;
        if (base !== undefined && ts.isIdentifier(base)) noteInvocation(base);
        continue;
      }
      const body = ts.isFunctionDeclaration(declaration)
        ? declaration.body
        : ts.isVariableDeclaration(declaration) &&
            declaration.initializer !== undefined &&
            ts.isFunctionLike(declaration.initializer)
          ? declaration.initializer
          : undefined;
      if (body !== undefined) walk(body);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && !isImmediatelyInvoked(node) && !walkedBodies.has(node)) {
      return;
    }
    // An instance field initializer runs at construction, not at module evaluation.
    if (ts.isPropertyDeclaration(node) && !isStaticMember(node) && !walkedBodies.has(node)) return;
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      let callee: ts.Node = node.expression;
      while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
      if (ts.isIdentifier(callee)) noteInvocation(callee);
    }
    if (ts.isIdentifier(node) && locals.has(node.text) && ts.isExpression(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (
        symbol?.declarations?.some(
          (declaration) => ts.isImportSpecifier(declaration) || ts.isNamespaceImport(declaration),
        )
      ) {
        throw new PublisherUserError(
          "KST_CAPABILITY_READ_AT_MODULE_LOAD",
          `server module ${JSON.stringify(sourcePath)} reads capability ${JSON.stringify(node.text)} during module evaluation`,
          {
            id: "move-capability-read-into-function",
            params: { version, module: sourcePath, capability: node.text },
          },
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const statement of statements) {
    if (!ts.isImportDeclaration(statement)) visit(statement);
  }
  for (let i = 0; i < bodiesToWalk.length; i += 1) {
    ts.forEachChild(bodiesToWalk[i]!, visit);
  }
}

function packageRootOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

function relativeModuleSpecifier(fromOutput: string, toOutput: string): string {
  const relative = posix.relative(posix.dirname(fromOutput), toOutput);
  return relative.startsWith(".") ? relative : `./${relative}`;
}

function rewriteServerModuleSpecifiers(
  statements: readonly ts.Statement[],
  sourceFile: ts.SourceFile,
  input: EmitServerModuleInput,
): {
  readonly statements: readonly ts.Statement[];
  readonly edges: readonly ServerModuleEdge[];
  readonly resolutions: EmittedServerModule["resolutions"];
} {
  const edges: ServerModuleEdge[] = [];
  const resolutions: (readonly [string, string | null])[] = [];
  const edgeKeys = new Set<string>();
  const note = (edge: ServerModuleEdge): void => {
    const key = JSON.stringify(edge);
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(edge);
  };
  const replace = (
    literal: ts.StringLiteralLike,
    importedNames: readonly string[] = ["*"],
    /** The local names the statement binds, for a refusal to name. */
    bindings: readonly string[] = [],
  ): ts.StringLiteral => {
    const specifier = literal.text;
    const resolved = resolveSpecifier(input.sourcePath, specifier, input.sourcePaths);
    resolutions.push([specifier, resolved]);
    if (resolved !== null) {
      const output = input.outputBySource.get(resolved);
      if (output === undefined) {
        throw new ModuleUnavailableError(
          input.version,
          "invalid-layout",
          `project import ${JSON.stringify(specifier)} from ${JSON.stringify(input.sourcePath)} has no emitted target`,
          { module: input.sourcePath, specifier },
        );
      }
      note({ kind: "project", path: resolved });
      return ts.factory.createStringLiteral(relativeModuleSpecifier(input.outputPath, output));
    }
    if (isReservedCapabilitySpecifier(specifier)) {
      const output = CAPABILITY_MODULE_PATHS[specifier];
      if (output === undefined) {
        throw new ModuleUnavailableError(
          input.version,
          "invalid-layout",
          `reserved capability ${JSON.stringify(specifier)} has no generated module`,
          { module: input.sourcePath, specifier },
        );
      }
      note({ kind: "capability", specifier, importedNames });
      return ts.factory.createStringLiteral(relativeModuleSpecifier(input.outputPath, output));
    }
    if (specifier === "karst/db/schema") {
      note({ kind: "database-schema", importedNames });
      return ts.factory.createStringLiteral(
        relativeModuleSpecifier(input.outputPath, SERVER_DATABASE_SCHEMA_MODULE_PATH),
      );
    }
    if (specifier === "karst/reactive-data") {
      note({ kind: "reactive-data" });
      return ts.factory.createStringLiteral(
        relativeModuleSpecifier(input.outputPath, SERVER_REACTIVE_DATA_MODULE_PATH),
      );
    }
    if (/^https?:\/\//u.test(specifier)) {
      // A vendored URL import: normalization admitted only URLs the vendor
      // lock records, and the module executor's resolve hook loads their vendored files.
      return ts.factory.createStringLiteral(specifier);
    }
    const builtin = serverNodeBuiltinSpecifier(specifier, input.nodeBuiltinImports);
    if (builtin !== undefined) {
      // Admitted only by the native `execution.nodeBuiltinImports` opt-in
      // (KST_NODE_BUILTIN_IMPORT). Builtins are ambient to the Node
      // worker and therefore do not occupy an artifact package roster entry.
      return ts.factory.createStringLiteral(builtin);
    }
    const packageRoot = packageRootOf(specifier);
    admitServerPackage(input.bareImports, specifier, input.sourcePath, bindings);
    if (packageRoot === "drizzle-orm" && !AUTHORED_DRIZZLE_ORM_SPECIFIERS.has(specifier)) {
      throw new ModuleUnavailableError(
        input.version,
        "package-unavailable",
        `drizzle-orm entry ${JSON.stringify(specifier)} is not admitted; import from ` +
          `${[...AUTHORED_DRIZZLE_ORM_SPECIFIERS].map((entry) => JSON.stringify(entry)).join(" or ")}`,
        { module: input.sourcePath, specifier },
      );
    }
    note({ kind: "package", package: packageRoot });
    return ts.factory.createStringLiteral(specifier);
  };

  // Normalization routes an import through a re-exporting module to the
  // declaring module; the emitted import does the same, since re-exports are
  // not emitted.
  const projectPaths = new Set(input.project.files.map((file) => file.path));
  const declaringPath = (path: string, name: string): string => {
    const seen = new Set<string>();
    for (let current = path; ;) {
      if (seen.has(current)) return current;
      seen.add(current);
      // NamespaceImportDecl cannot reach here (a namespace import is never re-exported).
      const currentFile = input.project.files.find((file) => file.path === current);
      const reExport =
        currentFile === undefined
          ? undefined
          : moduleStatements(currentFile.module.nf).find(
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
        !projectPaths.has(ImportDecl.target(reExport))
          ? null
          : ImportDecl.target(reExport);
      if (next === null) return current;
      current = next;
    }
  };
  const routedImports = (
    node: ts.ImportDeclaration,
  ): readonly ts.ImportDeclaration[] | undefined => {
    const bindings = node.importClause?.namedBindings;
    if (
      !ts.isStringLiteralLike(node.moduleSpecifier) ||
      node.importClause?.name !== undefined ||
      bindings === undefined ||
      !ts.isNamedImports(bindings)
    )
      return undefined;
    const target = resolveSpecifier(input.sourcePath, node.moduleSpecifier.text, projectPaths);
    if (target === null) return undefined;
    const groups = new Map<string, ts.ImportSpecifier[]>();
    for (const element of bindings.elements) {
      const path = declaringPath(target, (element.propertyName ?? element.name).text);
      groups.set(path, [...(groups.get(path) ?? []), element]);
    }
    if (groups.size === 1 && groups.has(target)) return undefined;
    return [...groups]
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
      .map(([path, elements]) =>
        ts.factory.createImportDeclaration(
          node.modifiers,
          ts.factory.createImportClause(
            node.importClause!.isTypeOnly,
            undefined,
            ts.factory.createNamedImports(elements),
          ),
          ts.factory.createStringLiteral(relativeSpecifier(input.sourcePath, path, projectPaths)),
          node.attributes,
        ),
      );
  };
  const transform: ts.TransformerFactory<ts.Node> = (context) => {
    const importNames = (node: ts.ImportDeclaration): readonly string[] => {
      const bindings = node.importClause?.namedBindings;
      if (bindings === undefined) return [];
      if (ts.isNamespaceImport(bindings)) return ["*"];
      return bindings.elements
        .filter((element) => !element.isTypeOnly)
        .map((element) => (element.propertyName ?? element.name).text);
    };
    const localNames = (node: ts.ImportDeclaration): readonly string[] => {
      const clause = node.importClause;
      if (clause === undefined) return [];
      const bindings = clause.namedBindings;
      return [
        ...(clause.name === undefined ? [] : [clause.name.text]),
        ...(bindings === undefined
          ? []
          : ts.isNamespaceImport(bindings)
            ? [bindings.name.text]
            : bindings.elements.map((element) => element.name.text)),
      ];
    };
    const exportNames = (node: ts.ExportDeclaration): readonly string[] => {
      if (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause)) return ["*"];
      return node.exportClause.elements
        .filter((element) => !element.isTypeOnly)
        .map((element) => (element.propertyName ?? element.name).text);
    };
    const visit = (node: ts.Node): ts.VisitResult<ts.Node> => {
      // The `server-only` marker names no package: the server links nothing for it.
      if (
        ts.isImportDeclaration(node) &&
        node.importClause === undefined &&
        ts.isStringLiteralLike(node.moduleSpecifier) &&
        node.moduleSpecifier.text === SERVER_ONLY_MARKER
      )
        return [];
      const routed = ts.isImportDeclaration(node) ? routedImports(node) : undefined;
      if (routed !== undefined) {
        return routed.map((statement) =>
          ts.factory.updateImportDeclaration(
            statement,
            statement.modifiers,
            statement.importClause,
            replace(
              statement.moduleSpecifier as ts.StringLiteral,
              importNames(statement),
              localNames(statement),
            ),
            statement.attributes,
          ),
        );
      }
      if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
        return ts.factory.updateImportDeclaration(
          node,
          node.modifiers,
          node.importClause,
          replace(node.moduleSpecifier, importNames(node), localNames(node)),
          node.attributes,
        );
      }
      if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier !== undefined &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      ) {
        return ts.factory.updateExportDeclaration(
          node,
          node.modifiers,
          node.isTypeOnly,
          node.exportClause,
          replace(node.moduleSpecifier, exportNames(node), exportNames(node)),
          node.attributes,
        );
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length === 1 &&
        ts.isStringLiteralLike(node.arguments[0]!)
      ) {
        return ts.factory.updateCallExpression(node, node.expression, node.typeArguments, [
          replace(node.arguments[0]!),
        ]);
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (root) => ts.visitNode(root, visit) as ts.Node;
  };
  const result = ts.transform(ts.factory.updateSourceFile(sourceFile, statements), [transform]);
  const transformedSource = result.transformed[0] as ts.SourceFile;
  const out = [...transformedSource.statements];
  result.dispose();
  return { statements: out, edges, resolutions };
}

function mergeArtifactEntityStatements(
  graphEntities: readonly EntityStatement[],
  carrierEntities: readonly EntityStatement[],
): EntityStatement[] {
  const merged = new Map(graphEntities.map((statement) => [statement.name, statement] as const));
  for (const statement of carrierEntities) {
    const prior = merged.get(statement.name);
    if (prior && !sameJsonValue(prior, statement)) {
      throw publishFault(
        `emitted graph entity ${JSON.stringify(statement.name)} and its carrier statement disagree`,
      );
    }
    merged.set(statement.name, statement);
  }
  return [...merged.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function completeProjectEntityStatements(project: DerivedProject): EntityStatement[] {
  return [...projectCollectionStatementsV1(project).values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

/** JSON-domain structural equality: object key insertion order is not semantic. */
function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => sameJsonValue(value, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  if (
    leftKeys.length !== rightKeys.length ||
    leftKeys.some((key, index) => key !== rightKeys[index])
  ) {
    return false;
  }
  return leftKeys.every((key) => sameJsonValue(leftRecord[key], rightRecord[key]));
}

/** `route` with every object and array in it frozen; JSON data only, so no cycle is possible. */
function deepFrozenRouteV1(route: RouteEntry): RouteEntry {
  const freeze = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  };
  freeze(route);
  return route;
}

/** Authored parameter names from the accepted route's normal-form declaration. */
function authoredParameterNames(node: NormNode | undefined, routeName: string): readonly string[] {
  const callable = node === undefined ? undefined : (serverModuleExportCallable(node) ?? node);
  if (node !== undefined && isServerModuleExport(node) && callable === node) {
    return Object.freeze([]);
  }
  const params =
    callable === undefined
      ? undefined
      : InlineServerFunction.is(callable)
        ? InlineServerFunction.params(callable)
        : FunctionLike.is(callable)
          ? FunctionLike.params(callable)
          : undefined;
  if (params === undefined) {
    throw publishFault(`route ${JSON.stringify(routeName)} has no canonical callable ParamList`);
  }
  return ParamList.params(params).map((param) => {
    // A rest parameter is spelled `...name` (the projection's `REST_PARAMETER_PREFIX`): its
    // field spreads as the trailing arguments. Any other pattern parameter has no name.
    const pattern = PatternParam.is(param) ? PatternParam.pattern(param) : undefined;
    const target =
      pattern !== undefined && RestElement.is(pattern) ? RestElement.target(pattern) : undefined;
    const name = Param.is(param)
      ? Param.name(param)
      : target !== undefined && Ident.is(target)
        ? `...${Ident.name(target)}`
        : undefined;
    if (name === undefined) {
      throw publishFault(`route ${JSON.stringify(routeName)} has a malformed authored parameter`);
    }
    return name;
  });
}

function publishFault(message: string): PublishError {
  return new PublishError(message);
}

type PublisherUserCode =
  | "KST_IMPORT_EXPORT_FORM_UNSUPPORTED"
  | "KST_CAPABILITY_READ_AT_MODULE_LOAD"
  | "KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD"
  | "KST_HELPER_CALL_TARGET_UNRESOLVED"
  | "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED"
  | "KST_NODE_BUILTIN_IMPORT"
  | "KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE"
  | "KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE"
  | "KST_SOURCE_TEXT_EXECUTION"
  | "KST_SERVER_READS_CLIENT_ONLY_CODE"
  | "KST_COMMIT_MODE_CONFLICT"
  | "KST_IMPORT_NOT_DIRECT_DEPENDENCY"
  | "KST_URL_IMPORT_UNSUPPORTED";

/**
 * A server ESM or relaxed interpreted package import: KST_IMPORT_NOT_DIRECT_DEPENDENCY for a package the project does not
 * declare; KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE for a release package without a server copy
 * (`hasNoServerCopy`). `bindings` are the local names the import binds.
 */
function admitServerPackage(
  rule: BareImportRule,
  specifier: string,
  modulePath: string,
  bindings: readonly string[],
): void {
  const refusal = rule(specifier);
  if (refusal === null) {
    if (hasNoServerCopy(specifier)) {
      const packageName = packageRootOf(specifier);
      const read = bindings.length === 0 ? "" : ` (${bindings.join(", ")})`;
      throw new PublisherUserError(
        "KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE",
        `server code in ${JSON.stringify(modulePath)} reads ${JSON.stringify(specifier)}${read}, ` +
          `but package ${JSON.stringify(packageName)} has no server copy; move the code that reads it ` +
          "out of server functions, exported declarations and top-level statements",
        {
          id: "move-client-import-out-of-server-code",
          params: { module: modulePath, specifier, package: packageName, bindings: [...bindings] },
        },
      );
    }
    return;
  }
  const { params } = refusal;
  throw new PublisherUserError(
    "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
    `import from ${JSON.stringify(specifier)} in ${JSON.stringify(modulePath)} is not admitted: ` +
      (params.reason === "transitive-only"
        ? `${JSON.stringify(params.package)} is installed only as a dependency of another package`
        : `${JSON.stringify(params.package)} is not a dependency in package.json`),
    refusal.repair,
  );
}

/**
 * Server emission of a Node builtin: its canonical `node:` specifier when the native
 * opt-in admits it, `undefined` for any other specifier. Server code resolves a bare
 * builtin name to the builtin, so it is the same import. NF refuses `node:` imports
 * without the opt-in; this refuses a bare name that reached server emission from a
 * module NF could not classify as server-tier.
 */
function serverNodeBuiltinSpecifier(specifier: string, admitted: boolean): string | undefined {
  const bare = NODE_BUILTIN_MODULE_NAMES.has(specifier);
  if (!bare && !specifier.startsWith("node:")) return undefined;
  if (!admitted) {
    throw new PublisherUserError(
      "KST_NODE_BUILTIN_IMPORT",
      `import from ${JSON.stringify(specifier)} is not admitted: authored Node builtin imports are denied ` +
        `unless a native project enables ${NODE_BUILTIN_IMPORTS_SETTING}, and the browser runtime always denies them`,
      {
        id: "replace-node-builtin-import",
        params: { specifier, setting: NODE_BUILTIN_IMPORTS_SETTING },
      },
    );
  }
  return bare ? `node:${specifier}` : specifier;
}

class PublisherUserError extends Error {
  readonly fault = "user" as const;
  readonly repair?: {
    readonly id: string;
    readonly params?: Record<string, unknown>;
  };

  constructor(
    readonly code: PublisherUserCode,
    message: string,
    repair?: { readonly id: string; readonly params?: Record<string, unknown> },
  ) {
    super(message);
    this.name = "PublisherUserError";
    if (repair !== undefined) this.repair = repair;
  }
}

type SourceTextExecutionCallee = "eval" | "Function" | "unknown";
type SourceTextExecutionForm =
  | "direct-reference"
  | "immutable-alias"
  | "globalThis-property"
  | "globalThis-computed"
  | "globalThis-dynamic"
  | "globalThis-rest"
  | "ambient-realm-value";

const SOURCE_TEXT_EXECUTION_CALLEES: ReadonlySet<string> = new Set(["eval", "Function"]);
const AMBIENT_REALM_KEYS: ReadonlySet<string> = new Set(["globalThis", "global"]);
const MAX_STATIC_SOURCE_TEXT_KEY_DEPTH = 16;
const MAX_SOURCE_TEXT_EXECUTION_KEY_LENGTH = "Function".length;
const MAX_AMBIENT_GLOBAL_KEY_LENGTH = 128;

function transparentStaticExpressionChild(node: ts.Node): ts.Expression | undefined {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return node.expression;
  }
  return undefined;
}

function unwrappedStaticExpression(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    const child = transparentStaticExpressionChild(current);
    if (child === undefined) return current;
    current = child;
  }
}

function outermostTransparentExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (transparentStaticExpressionChild(current.parent) === current) {
    current = current.parent as ts.Expression;
  }
  return current;
}

function isImmutableAliasOrigin(node: ts.Expression): boolean {
  let current = node;
  for (;;) {
    const parent = current.parent;
    if (transparentStaticExpressionChild(parent) !== current) break;
    current = parent as ts.Expression;
  }
  const declaration = current.parent;
  return (
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer === current &&
    ts.isIdentifier(declaration.name) &&
    ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0
  );
}

function valueSymbolOfIdentifier(
  node: ts.Identifier,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  return ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);
}

function enclosingImportClause(node: ts.Node): ts.ImportClause | undefined {
  let current: ts.Node | undefined = node;
  while (current !== undefined && !ts.isSourceFile(current)) {
    if (ts.isImportClause(current)) return current;
    current = current.parent;
  }
  return undefined;
}

/** Whether one checker declaration creates a binding in the JavaScript bytes
 * emitted by this publisher. Checker resolution alone is insufficient:
 * type-only imports, ambient declarations, and bodyless overload signatures
 * all own symbols while `transpileModule` removes their bindings. */
function isAmbientDeclaration(declaration: ts.Declaration): boolean {
  let current: ts.Node | undefined = declaration;
  while (current !== undefined) {
    if (ts.isSourceFile(current)) return current.isDeclarationFile;
    if (
      ts.canHaveModifiers(current) &&
      ts
        .getModifiers(current as ts.HasModifiers)
        ?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) === true
    ) {
      return true;
    }
    if (ts.isModuleDeclaration(current) && ts.isStringLiteral(current.name)) return true;
    current = current.parent;
  }
  return false;
}

function declarationSurvivesJavaScriptEmit(declaration: ts.Declaration): boolean {
  if (isAmbientDeclaration(declaration)) return false;
  if (ts.isImportEqualsDeclaration(declaration)) return !declaration.isTypeOnly;
  if (
    ts.isImportSpecifier(declaration) ||
    ts.isNamespaceImport(declaration) ||
    ts.isImportClause(declaration)
  ) {
    if (ts.isImportSpecifier(declaration) && declaration.isTypeOnly) return false;
    return enclosingImportClause(declaration)?.isTypeOnly !== true;
  }
  if (
    ts.isInterfaceDeclaration(declaration) ||
    ts.isTypeAliasDeclaration(declaration) ||
    ts.isTypeParameterDeclaration(declaration)
  ) {
    return false;
  }
  if (ts.isFunctionDeclaration(declaration) && declaration.body === undefined) return false;
  return true;
}

function symbolSurvivesJavaScriptEmit(symbol: ts.Symbol | undefined): symbol is ts.Symbol {
  return symbol?.declarations?.some(declarationSurvivesJavaScriptEmit) === true;
}

function immutableConstInitializer(
  node: ts.Identifier,
  checker: ts.TypeChecker,
): { readonly symbol: ts.Symbol; readonly initializer: ts.Expression } | undefined {
  const symbol = valueSymbolOfIdentifier(node, checker);
  if (symbol === undefined || symbol.declarations?.length !== 1) return undefined;
  const declaration = symbol.declarations[0]!;
  if (
    !ts.isVariableDeclaration(declaration) ||
    !ts.isIdentifier(declaration.name) ||
    declaration.initializer === undefined ||
    !ts.isVariableDeclarationList(declaration.parent) ||
    (declaration.parent.flags & ts.NodeFlags.Const) === 0
  ) {
    return undefined;
  }
  return { symbol, initializer: declaration.initializer };
}

function immutableAmbientRealmBindingInitializer(
  node: ts.Identifier,
  checker: ts.TypeChecker,
): { readonly symbol: ts.Symbol; readonly initializer: ts.Expression } | undefined {
  const symbol = valueSymbolOfIdentifier(node, checker);
  if (symbol === undefined || symbol.declarations?.length !== 1) return undefined;
  const element = symbol.declarations[0]!;
  if (
    !ts.isBindingElement(element) ||
    !ts.isIdentifier(element.name) ||
    !ts.isObjectBindingPattern(element.parent) ||
    !ts.isVariableDeclaration(element.parent.parent) ||
    element.parent.parent.initializer === undefined ||
    !ts.isVariableDeclarationList(element.parent.parent.parent) ||
    (element.parent.parent.parent.flags & ts.NodeFlags.Const) === 0 ||
    !AMBIENT_REALM_KEYS.has(bindingElementStaticKey(element, checker) ?? "")
  ) {
    return undefined;
  }
  return { symbol, initializer: element.parent.parent.initializer };
}

function isAmbientGlobalThisExpression(
  node: ts.Expression,
  checker: ts.TypeChecker,
  seen: ReadonlySet<ts.Symbol> = new Set(),
): boolean {
  const expression = unwrappedStaticExpression(node);
  if (ts.isPropertyAccessExpression(expression)) {
    return (
      AMBIENT_REALM_KEYS.has(expression.name.text) &&
      isAmbientGlobalThisExpression(expression.expression, checker, seen)
    );
  }
  if (ts.isElementAccessExpression(expression) && expression.argumentExpression !== undefined) {
    const key = boundedStaticString(
      expression.argumentExpression,
      checker,
      MAX_AMBIENT_GLOBAL_KEY_LENGTH,
    );
    return (
      key !== undefined &&
      AMBIENT_REALM_KEYS.has(key) &&
      isAmbientGlobalThisExpression(expression.expression, checker, seen)
    );
  }
  if (!ts.isIdentifier(expression)) return false;
  const symbol = valueSymbolOfIdentifier(expression, checker);
  if (AMBIENT_REALM_KEYS.has(expression.text) && !symbolSurvivesJavaScriptEmit(symbol)) return true;
  const alias = immutableConstInitializer(expression, checker);
  const bindingAlias = immutableAmbientRealmBindingInitializer(expression, checker);
  const origin = alias ?? bindingAlias;
  if (origin === undefined || seen.has(origin.symbol)) return false;
  return isAmbientGlobalThisExpression(
    origin.initializer,
    checker,
    new Set([...seen, origin.symbol]),
  );
}

/**
 * Runtime import-equals declarations are outside the publisher's named ESM
 * surface. TypeScript's ESNext transform erases `import x = require(...)`, so
 * accepting it can turn a checker-resolved local `eval` or `Function` use into
 * an ambient call. Refuse the unsupported runtime form before transpilation;
 * type-only import-equals declarations remain ordinary erased type syntax.
 */
function refuseUnsupportedImportEquals(sourceFile: ts.SourceFile): void {
  const visit = (node: ts.Node): void => {
    if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly) {
      throw new PublisherUserError(
        "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
        "runtime import-equals declarations are unsupported in native server ESM; use a named import",
        { id: "use-named" },
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

function boundedStaticString(
  node: ts.Expression,
  checker: ts.TypeChecker,
  maxLength = MAX_SOURCE_TEXT_EXECUTION_KEY_LENGTH,
  seen: ReadonlySet<ts.Symbol> = new Set(),
  depth = 0,
): string | undefined {
  if (depth > MAX_STATIC_SOURCE_TEXT_KEY_DEPTH) return undefined;
  const expression = unwrappedStaticExpression(node);
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return expression.text.length <= maxLength ? expression.text : undefined;
  }
  if (ts.isTemplateExpression(expression)) {
    let value = expression.head.text;
    if (value.length > maxLength) return undefined;
    for (const span of expression.templateSpans) {
      const interpolation = boundedStaticString(
        span.expression,
        checker,
        maxLength,
        seen,
        depth + 1,
      );
      if (interpolation === undefined) return undefined;
      value += interpolation + span.literal.text;
      if (value.length > maxLength) return undefined;
    }
    return value;
  }
  if (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = boundedStaticString(expression.left, checker, maxLength, seen, depth + 1);
    if (left === undefined) return undefined;
    const right = boundedStaticString(expression.right, checker, maxLength, seen, depth + 1);
    if (right === undefined || left.length + right.length > maxLength) {
      return undefined;
    }
    return left + right;
  }
  if (!ts.isIdentifier(expression)) return undefined;
  const alias = immutableConstInitializer(expression, checker);
  if (alias === undefined || seen.has(alias.symbol)) return undefined;
  return boundedStaticString(
    alias.initializer,
    checker,
    maxLength,
    new Set([...seen, alias.symbol]),
    depth + 1,
  );
}

function bindingElementStaticKey(
  element: ts.BindingElement,
  checker: ts.TypeChecker,
): string | undefined {
  if (element.dotDotDotToken !== undefined) return undefined;
  const propertyName = element.propertyName;
  if (propertyName === undefined)
    return ts.isIdentifier(element.name) ? element.name.text : undefined;
  if (
    ts.isIdentifier(propertyName) ||
    ts.isStringLiteral(propertyName) ||
    ts.isNoSubstitutionTemplateLiteral(propertyName)
  ) {
    return propertyName.text;
  }
  return ts.isComputedPropertyName(propertyName)
    ? boundedStaticString(propertyName.expression, checker, MAX_AMBIENT_GLOBAL_KEY_LENGTH)
    : undefined;
}

function bindingElementSourceTextExecutionKey(
  element: ts.BindingElement,
  checker: ts.TypeChecker,
): SourceTextExecutionCallee | undefined {
  const key = bindingElementStaticKey(element, checker);
  return key !== undefined && SOURCE_TEXT_EXECUTION_CALLEES.has(key)
    ? (key as SourceTextExecutionCallee)
    : undefined;
}

/**
 * Universal publisher fence for authored source-text execution. This walks the
 * complete TypeScript source before lowering or KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD load analysis: a route
 * body is dormant at module load but can still invoke `eval` when the route is
 * called. The checker distinguishes ambient globals from imported or lexical
 * bindings with the same spelling.
 */
function refuseSourceTextExecution(
  root: ts.Node,
  checker: ts.TypeChecker,
  sourcePath: string,
): void {
  const refuse = (callee: SourceTextExecutionCallee, form: SourceTextExecutionForm): never => {
    throw new PublisherUserError(
      "KST_SOURCE_TEXT_EXECUTION",
      `source-text execution through ambient ${JSON.stringify(callee)} is refused in ${JSON.stringify(sourcePath)}`,
      {
        id: "remove-source-text-execution",
        params: { callee, form, path: sourcePath },
      },
    );
  };
  const visit = (node: ts.Node): void => {
    if (ts.isExpressionWithTypeArguments(node)) {
      const heritage = node.parent;
      if (
        ts.isHeritageClause(heritage) &&
        heritage.token === ts.SyntaxKind.ExtendsKeyword &&
        (ts.isClassDeclaration(heritage.parent) || ts.isClassExpression(heritage.parent))
      ) {
        visit(node.expression);
      }
      return;
    }
    // Type syntax is erased and cannot execute source text. Stop before its
    // identifiers so `typeof eval` and `typeof globalThis.Function` remain
    // truthful non-value controls rather than mislabeled direct references.
    if (
      ts.isTypeNode(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeParameterDeclaration(node)
    ) {
      return;
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer !== undefined &&
      isAmbientGlobalThisExpression(node.initializer, checker)
    ) {
      for (const element of node.name.elements) {
        if (element.dotDotDotToken !== undefined) refuse("unknown", "globalThis-rest");
        const key = bindingElementStaticKey(element, checker);
        if (key === undefined) refuse("unknown", "globalThis-dynamic");
        const callee = bindingElementSourceTextExecutionKey(element, checker);
        if (callee !== undefined) refuse(callee, "immutable-alias");
      }
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      SOURCE_TEXT_EXECUTION_CALLEES.has(node.name.text) &&
      isAmbientGlobalThisExpression(node.expression, checker)
    ) {
      refuse(node.name.text as SourceTextExecutionCallee, "globalThis-property");
    }
    if (ts.isElementAccessExpression(node) && node.argumentExpression !== undefined) {
      if (isAmbientGlobalThisExpression(node.expression, checker)) {
        const key = boundedStaticString(
          node.argumentExpression,
          checker,
          MAX_AMBIENT_GLOBAL_KEY_LENGTH,
        );
        if (key === undefined) refuse("unknown", "globalThis-dynamic");
        if (key !== undefined && SOURCE_TEXT_EXECUTION_CALLEES.has(key)) {
          refuse(key as Exclude<SourceTextExecutionCallee, "unknown">, "globalThis-computed");
        }
      }
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      if (
        SOURCE_TEXT_EXECUTION_CALLEES.has(node.name.text) &&
        !symbolSurvivesJavaScriptEmit(valueSymbolOfIdentifier(node.name, checker))
      ) {
        refuse(node.name.text as SourceTextExecutionCallee, "direct-reference");
      }
      if (node.objectAssignmentInitializer !== undefined) {
        visit(node.objectAssignmentInitializer);
      }
      if (isAmbientGlobalThisExpression(node.name, checker)) {
        refuse("unknown", "ambient-realm-value");
      }
      return;
    }
    if (
      ts.isExpression(node) &&
      (!ts.isIdentifier(node) ||
        (!isNonValueIdentifierPosition(node) && !isEvalValueBindingIdentifier(node))) &&
      isAmbientGlobalThisExpression(node, checker)
    ) {
      const expression = outermostTransparentExpression(node);
      const parent = expression.parent;
      const isMemberReceiver =
        (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
        parent.expression === expression;
      const isImmutableRootAlias = isImmutableAliasOrigin(expression);
      const isVettedObjectDestructure =
        ts.isVariableDeclaration(parent) &&
        parent.initializer === expression &&
        ts.isObjectBindingPattern(parent.name);
      const isSafeGlobalDefinition = isSafeAmbientObjectDefinePropertyTarget(expression, checker);
      if (
        !isMemberReceiver &&
        !isImmutableRootAlias &&
        !isVettedObjectDestructure &&
        !isSafeGlobalDefinition
      ) {
        refuse("unknown", "ambient-realm-value");
      }
    }
    if (
      ts.isIdentifier(node) &&
      ts.isExpression(node) &&
      SOURCE_TEXT_EXECUTION_CALLEES.has(node.text) &&
      !isNonValueIdentifierPosition(node) &&
      !isEvalValueBindingIdentifier(node) &&
      !symbolSurvivesJavaScriptEmit(valueSymbolOfIdentifier(node, checker))
    ) {
      refuse(
        node.text as SourceTextExecutionCallee,
        isImmutableAliasOrigin(node) ? "immutable-alias" : "direct-reference",
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
}

/**
 * The Stage B browser probe publishes one static handle on the open client
 * realm. Permit only the direct ambient built-in form; the complete-source
 * KST_SOURCE_TEXT_EXECUTION fence still refuses arbitrary calls, shadowed receivers, dynamic
 * keys, and replacement of the source-execution globals themselves.
 */
function isSafeAmbientObjectDefinePropertyTarget(
  node: ts.Expression,
  checker: ts.TypeChecker,
): boolean {
  const expression = outermostTransparentExpression(node);
  const call = expression.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== expression) return false;
  const callee = unwrappedStaticExpression(call.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "defineProperty") {
    return false;
  }
  const receiver = unwrappedStaticExpression(callee.expression);
  if (
    !ts.isIdentifier(receiver) ||
    receiver.text !== "Object" ||
    symbolSurvivesJavaScriptEmit(valueSymbolOfIdentifier(receiver, checker))
  ) {
    return false;
  }
  const keyNode = call.arguments[1];
  if (keyNode === undefined) return false;
  const key = boundedStaticString(keyNode, checker, MAX_AMBIENT_GLOBAL_KEY_LENGTH);
  return key !== undefined && !SOURCE_TEXT_EXECUTION_CALLEES.has(key);
}

function isEvalValueBindingIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.name === node) ||
    (ts.isFunctionDeclaration(parent) && parent.name === node) ||
    (ts.isFunctionExpression(parent) && parent.name === node) ||
    (ts.isClassDeclaration(parent) && parent.name === node) ||
    (ts.isClassExpression(parent) && parent.name === node) ||
    (ts.isEnumDeclaration(parent) && parent.name === node) ||
    (ts.isModuleDeclaration(parent) && parent.name === node) ||
    (ts.isImportEqualsDeclaration(parent) && parent.name === node) ||
    (ts.isImportClause(parent) && parent.name === node) ||
    (ts.isImportSpecifier(parent) && parent.name === node) ||
    (ts.isNamespaceImport(parent) && parent.name === node)
  );
}

/** The binding name {@link hygienicEvalBindings} renames, and the prefix of its fresh names. */
const HYGIENIC_EVAL_BINDING = "eval";
const HYGIENIC_EVAL_PREFIX = "__karstEval$";

/**
 * Text that keeps a component's body in a server emission's key
 * (`serverEmissionSourceDigestV1`). The emitter strips component bodies, but three passes read
 * the whole module: KST_IMPORT_EXPORT_FORM_UNSUPPORTED (`refuseUnsupportedImportEquals`), KST_SOURCE_TEXT_EXECUTION
 * (`refuseSourceTextExecution`) and {@link hygienicEvalBindings}. These patterns must cover every
 * token those passes read, so they are built from the passes' own constants; a pass that reads
 * another token adds it here. `module` matches text whose presence anywhere keeps every component:
 * an ambient realm key, through which an alias declared outside a component reaches into it, and
 * a unicode escape, which can spell any identifier. `component` matches text that keeps the
 * component holding it: a source-text callee, the renamed binding and its fresh-name prefix, and a
 * static `import` (an import-equals declaration).
 */
const WHOLE_MODULE_EMISSION_READS: Readonly<{ module: RegExp; component: RegExp }> = (() => {
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const identifierChar = "[\\p{ID_Continue}$\\u200c\\u200d]";
  const identifiers = (names: Iterable<string>) =>
    `(?<!${identifierChar})(?:${[...names].map(literal).join("|")})(?!${identifierChar})`;
  return Object.freeze({
    module: new RegExp(`${identifiers(AMBIENT_REALM_KEYS)}|\\\\u`, "u"),
    component: new RegExp(
      [
        identifiers([...SOURCE_TEXT_EXECUTION_CALLEES, HYGIENIC_EVAL_BINDING]),
        literal(HYGIENIC_EVAL_PREFIX),
        `(?<!${identifierChar})import(?!\\s*[(.])`,
      ].join("|"),
      "u",
    ),
  });
})();

/** Native ESM is strict mode and cannot bind the identifier `eval`. A bound
 * same-spelled value is ordinary authored code, not ambient source execution,
 * so preserve its symbol identity while emitting a fresh legal local name. */
function hygienicEvalBindings(
  statements: readonly ts.Statement[],
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): readonly ts.Statement[] {
  const authoredNames = new Set<string>();
  const bindings: ts.Symbol[] = [];
  const seenBindings = new Set<ts.Symbol>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      authoredNames.add(node.text);
      if (node.text === HYGIENIC_EVAL_BINDING && isEvalValueBindingIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (symbolSurvivesJavaScriptEmit(symbol) && !seenBindings.has(symbol)) {
          seenBindings.add(symbol);
          bindings.push(symbol);
        }
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);
  if (bindings.length === 0) return statements;

  const replacements = new Map<ts.Symbol, string>();
  let suffix = 0;
  for (const symbol of bindings) {
    let replacement: string;
    do {
      replacement = `${HYGIENIC_EVAL_PREFIX}${suffix}`;
      suffix += 1;
    } while (authoredNames.has(replacement));
    authoredNames.add(replacement);
    replacements.set(symbol, replacement);
  }
  const replacementOf = (node: ts.Identifier): string | undefined => {
    const symbol = valueSymbolOfIdentifier(node, checker);
    return symbol === undefined ? undefined : replacements.get(symbol);
  };
  const bindingIdentifiers = (name: ts.BindingName): readonly ts.Identifier[] => {
    if (ts.isIdentifier(name)) return [name];
    return name.elements.flatMap((element) =>
      ts.isOmittedExpression(element) ? [] : bindingIdentifiers(element.name),
    );
  };
  const declarationIdentifiers = (statement: ts.Statement): readonly ts.Identifier[] => {
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.flatMap((declaration) =>
        bindingIdentifiers(declaration.name),
      );
    }
    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isModuleDeclaration(statement)) &&
      statement.name !== undefined &&
      ts.isIdentifier(statement.name)
    ) {
      return [statement.name];
    }
    return [];
  };
  const directNamedExportStatements = new Set<ts.Statement>();
  const directNamedExports = new Map<string, string>();
  for (const statement of statements) {
    const modifiers = ts.canHaveModifiers(statement)
      ? ts.getModifiers(statement as ts.HasModifiers)
      : undefined;
    if (
      modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) !== true ||
      modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)
    ) {
      continue;
    }
    const identifiers = declarationIdentifiers(statement);
    if (!identifiers.some((identifier) => replacementOf(identifier) !== undefined)) continue;
    directNamedExportStatements.add(statement);
    for (const identifier of identifiers) {
      directNamedExports.set(identifier.text, replacementOf(identifier) ?? identifier.text);
    }
  }
  const transform: ts.TransformerFactory<ts.Statement> = (context) => {
    const visit = (node: ts.Node): ts.VisitResult<ts.Node> => {
      if (ts.isStatement(node) && directNamedExportStatements.has(node)) {
        const modifiers = ts
          .getModifiers(node as ts.HasModifiers)
          ?.filter((modifier) => modifier.kind !== ts.SyntaxKind.ExportKeyword);
        return ts.visitEachChild(
          ts.factory.replaceModifiers(node as ts.HasModifiers, modifiers) as ts.Node,
          visit,
          context,
        );
      }
      if (ts.isImportSpecifier(node)) {
        const replacement = replacementOf(node.name);
        if (replacement !== undefined) {
          return ts.factory.updateImportSpecifier(
            node,
            node.isTypeOnly,
            node.propertyName ?? node.name,
            ts.factory.createIdentifier(replacement),
          );
        }
      }
      if (ts.isExportSpecifier(node)) {
        const target = checker.getExportSpecifierLocalTargetSymbol(node);
        const replacement = target === undefined ? undefined : replacements.get(target);
        if (replacement !== undefined) {
          return ts.factory.updateExportSpecifier(
            node,
            node.isTypeOnly,
            ts.factory.createIdentifier(replacement),
            node.name,
          );
        }
      }
      if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) {
        const replacement = replacementOf(node.name);
        if (replacement !== undefined) {
          const preserveObjectKey =
            ts.isObjectBindingPattern(node.parent) &&
            node.dotDotDotToken === undefined &&
            node.propertyName === undefined;
          return ts.factory.updateBindingElement(
            node,
            node.dotDotDotToken,
            preserveObjectKey ? node.name : node.propertyName,
            ts.factory.createIdentifier(replacement),
            node.initializer === undefined
              ? undefined
              : (ts.visitNode(node.initializer, visit) as ts.Expression),
          );
        }
      }
      if (ts.isShorthandPropertyAssignment(node)) {
        const replacement = replacementOf(node.name);
        if (replacement !== undefined) {
          const local = ts.factory.createIdentifier(replacement);
          const value =
            node.objectAssignmentInitializer === undefined
              ? local
              : ts.factory.createBinaryExpression(
                  local,
                  ts.SyntaxKind.EqualsToken,
                  ts.visitNode(node.objectAssignmentInitializer, visit) as ts.Expression,
                );
          return ts.factory.createPropertyAssignment(node.name, value);
        }
      }
      if (ts.isIdentifier(node)) {
        const replacement = replacementOf(node);
        if (replacement !== undefined) return ts.factory.createIdentifier(replacement);
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (node) => ts.visitNode(node, visit) as ts.Statement;
  };
  const result = ts.transform([...statements], [transform]);
  const transformed = [...result.transformed];
  if (directNamedExports.size > 0) {
    transformed.push(
      ts.factory.createExportDeclaration(
        undefined,
        false,
        ts.factory.createNamedExports(
          [...directNamedExports].map(([exported, local]) =>
            ts.factory.createExportSpecifier(
              false,
              local === exported ? undefined : ts.factory.createIdentifier(local),
              ts.factory.createIdentifier(exported),
            ),
          ),
        ),
        undefined,
      ),
    );
  }
  result.dispose();
  return transformed;
}

/**
 * Bind the authored module without ambient declarations so an unresolved value
 * identifier is observably free. The returned checker is tied to `sourceFile`.
 */
function residueTypeChecker(sourceFile: ts.SourceFile, source: string): ts.TypeChecker {
  // Every publisher output is ESM, including authored files with no import or
  // export before route exports are synthesized. Bind them as external modules
  // now so the checker, rather than a second hand-written scope model, resolves
  // module locals named `globalThis` with real TypeScript lexical semantics.
  if (!ts.isExternalModule(sourceFile)) {
    (sourceFile as ts.SourceFile & { externalModuleIndicator?: ts.Node }).externalModuleIndicator =
      sourceFile;
  }
  const fileName = sourceFile.fileName;
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    jsx: ts.JsxEmit.Preserve,
    noLib: true,
    noResolve: true,
  };
  const host: ts.CompilerHost = {
    fileExists: (candidate) => candidate === fileName,
    getCanonicalFileName: (candidate) => candidate,
    getCurrentDirectory: () => "/",
    getDefaultLibFileName: () => "",
    getNewLine: () => "\n",
    getSourceFile: (candidate) => (candidate === fileName ? sourceFile : undefined),
    readFile: (candidate) => (candidate === fileName ? source : undefined),
    useCaseSensitiveFileNames: () => true,
    writeFile: () => {},
  };
  return ts.createProgram([fileName], options, host).getTypeChecker();
}

function isNonValueIdentifierPosition(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    (ts.isImportSpecifier(parent) && parent.propertyName === node) ||
    (ts.isExportSpecifier(parent) && parent.name === node) ||
    (ts.isLabeledStatement(parent) && parent.label === node) ||
    ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === node)
  );
}

/**
 * Native-module-eligible top-level NF kinds. Everything else the module walk
 * lowers a top-level statement to is graph data — materialized onto the artifact
 * or projected into the client store — and its source spelling names lowering
 * vocabulary (`createMemo`, `effect`, `action`, `query`, `ref`, …) that
 * a Node ESM worker does not define at load.
 *
 * A retained top-level `InlineServerCallableDecl` stays in the kept set as a
 * server callable source statement. Its kind and type slots do not select an
 * executor.
 */
// InlineServerFunction cannot reach here (an expression, never a module statement).
const RESIDUE_TOP_LEVEL_KINDS: ReadonlySet<string> = new Set([
  "FuncDecl",
  "VarDecl",
  "InlineServerCallableDecl",
]);

/**
 * Names of the module's top-level declarations whose NF kind is NOT a native
 * module statement — the #859 chokepoint: the emitter asks the NF what kind a
 * statement is. Atom[0]-named kinds carry the name in `atoms[0]`
 * (`ATOM0_NAMED_DECL_KINDS`); `VarDecl` carries it as the first child's atom.
 * Native `createSignal` / `createMemo` / `effect` calls are ordinary `VarDecl`
 * and remain executable ESM. Function-declaration sources are
 * `FuncDecl`/`InlineServerCallableDecl`/`ComponentDecl`, and the component clause
 * already owns the last.
 */
function loweredTopLevelDeclarationNames(nf: NormNode): ReadonlySet<string> {
  const names = new Set<string>();
  for (const node of moduleStatements(nf)) {
    if (RESIDUE_TOP_LEVEL_KINDS.has(node.kind)) continue;
    for (const name of declarationLocalNames(node)) names.add(name);
  }
  return names;
}

/**
 * Own string keys of a fresh Node `worker_threads` Worker `globalThis` — the
 * names a native ESM module may evaluate while it LOADS. Measured against a
 * Worker loading an ESM file and pinned by `publish.test.ts` so the KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD
 * allowlist can neither admit an absent name nor refuse a present one. SES
 * Compartment keys (`Compartment`, `harden`, `lockdown`) are deliberately
 * absent: they are not Node module-scope bindings.
 */
/** Preserve the publisher's established import surface. */
export { NODE_ESM_INTRINSICS };

function isStaticMember(member: ts.PropertyDeclaration): boolean {
  return (
    member.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword) === true
  );
}

/** Is this function-like node the callee of a call that runs where it stands —
 *  `(() => …)()`, `new (function () {…})()`, or `(() => …).call(…)` / `.apply(…)`? */
function isImmediatelyInvoked(node: ts.Node): boolean {
  let current: ts.Node = node;
  while (current.parent !== undefined && ts.isParenthesizedExpression(current.parent))
    current = current.parent;
  const parent = current.parent;
  // Extracted inline routes are factory-created declarations with no parent;
  // declaring one does not evaluate its body while the module loads.
  if (parent === undefined) return false;
  if (
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    parent.expression === current
  ) {
    return true;
  }
  return (
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === current &&
    (parent.name.text === "call" || parent.name.text === "apply") &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent
  );
}

/** The top-level statement of the source file that contains `node`. */
function topLevelStatementOf(node: ts.Node): ts.Statement | undefined {
  let current: ts.Node | undefined = node;
  while (current !== undefined && !ts.isSourceFile(current.parent)) current = current.parent;
  return current !== undefined && ts.isStatement(current) ? current : undefined;
}

/** Does `node` sit inside a statement this emitter stripped as lowered graph data? */
function isSkippedDeclaration(node: ts.Node, skippedDeclarations: ReadonlySet<ts.Node>): boolean {
  let current: ts.Node | undefined = node;
  while (current !== undefined && !ts.isSourceFile(current)) {
    if (skippedDeclarations.has(current)) return true;
    current = current.parent;
  }
  return false;
}

/** Does the emitted native module still carry a declaration binding this symbol? */
function boundInResidue(symbol: ts.Symbol, skippedDeclarations: ReadonlySet<ts.Node>): boolean {
  const declarations = symbol.declarations ?? [];
  if (declarations.length === 0) return true;
  return declarations.some(
    (declaration) => !isSkippedDeclaration(declaration, skippedDeclarations),
  );
}

/**
 * Refuse a module-scope value reference native ESM cannot resolve while it
 * LOADS (KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD): a name no kept statement declares that is not a Node
 * worker global. Normalization already refused every name nothing binds
 * (KST_UNRESOLVED_IDENTIFIER), so two shapes reach here — a browser global another executor
 * admits (`const width = window.innerWidth`), and a reference to a declaration
 * this emitter STRIPPED as lowered graph data (a plain expression beside a
 * stripped `createMemo` declaration). Both evaluate at
 * `import()`; both used to publish and then take the whole version down at
 * activation with a bare host `ReferenceError`. Function bodies and defaults
 * execute only when called and are not this rule (a browser global there fails
 * when the function runs). `typeof window` is legal JS and does not throw, so it
 * is not refused.
 *
 * Known edges, measured by the #859 adversarial probe and left coded-but-open:
 * a `const` TDZ ordering (`const y = x + 1; const x = 1`) still publishes and
 * dies at load because it is not an unbound NAME. String-built functions are
 * owned by the preceding KST_SOURCE_TEXT_EXECUTION source-text-execution fence. The bare
 * Object.prototype names `globalThis` inherits
 * (`toString`, `valueOf`, `hasOwnProperty`, `constructor`) are refused
 * although the worker would resolve them — a coded refusal of an unwritable
 * shape, accepted. An import-bound name counts as bound here on purpose.
 */
function refuseModuleEvaluationUnbound(
  root: ts.Node,
  checker: ts.TypeChecker,
  skippedDeclarations: ReadonlySet<ts.Node>,
): void {
  const refuse = (name: string, why: string): never => {
    throw new PublisherUserError(
      "KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD",
      `module evaluation references ${JSON.stringify(name)}, which ${why}; ` +
        "the version could publish but never load",
      { id: "move-load-time-read-into-function", params: { name } },
    );
  };
  const isSkipped = (node: ts.Node): boolean => isSkippedDeclaration(node, skippedDeclarations);
  // A module-level function INVOKED at module scope runs at load too, so its
  // body is walked once it is seen in call position (transitively — a helper
  // it calls runs as well). Bodies of functions merely declared or stored are
  // not this rule: an unbound name there is the invocation's fault at serve time.
  const walkedBodies = new Set<ts.Node>();
  const bodiesToWalk: ts.Node[] = [];
  const noteInvocation = (callee: ts.Identifier): void => {
    const symbol = checker.getSymbolAtLocation(callee);
    for (const declaration of symbol?.declarations ?? []) {
      const statement = topLevelStatementOf(declaration);
      if (statement === undefined || isSkipped(declaration)) continue;
      const body = ts.isFunctionDeclaration(declaration)
        ? declaration.body
        : ts.isVariableDeclaration(declaration) &&
            declaration.initializer !== undefined &&
            ts.isFunctionLike(declaration.initializer)
          ? declaration.initializer
          : undefined;
      if (body !== undefined && !walkedBodies.has(body)) {
        walkedBodies.add(body);
        bodiesToWalk.push(body);
      }
    }
  };
  const visit = (node: ts.Node): void => {
    // A function body runs only when called — EXCEPT an IIFE, whose body runs
    // at load exactly like the statement around it, so it is walked as such,
    // and a module-level function invoked at module scope (queued above).
    // (A callback handed to an intrinsic at module scope — `[1].map(f)` — also
    // runs at load and is NOT seen here; the normalizer refuses that shape
    // upstream as KST_UNSUPPORTED_SOURCE_FORM today, and it is recorded as this rule's known edge.)
    if (ts.isFunctionLike(node) && !isImmediatelyInvoked(node) && !walkedBodies.has(node)) return;
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      let callee: ts.Node = node.expression;
      while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
      if (ts.isIdentifier(callee)) noteInvocation(callee);
    }
    // Type positions are erased by transpile and never evaluate: an ambient
    // entity type in an annotation (`const t: Task = …`) resolves to nothing
    // under this lib-less checker and must not read as an unbound value.
    if (
      ts.isTypeNode(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeParameterDeclaration(node)
    ) {
      return;
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      const symbol = checker.getShorthandAssignmentValueSymbol(node);
      if (symbol === undefined) {
        if (!NODE_ESM_INTRINSICS.has(node.name.text)) {
          refuse(node.name.text, "no module declaration binds");
        }
      } else if (!boundInResidue(symbol, skippedDeclarations)) {
        refuse(
          node.name.text,
          "names a declaration the module does not carry (lowered graph data)",
        );
      }
      ts.forEachChild(node, visit);
      return;
    }
    if (
      ts.isIdentifier(node) &&
      ts.isExpression(node) &&
      !isNonValueIdentifierPosition(node) &&
      !(ts.isTypeOfExpression(node.parent) && node.parent.expression === node)
    ) {
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol === undefined) {
        if (!NODE_ESM_INTRINSICS.has(node.text)) {
          refuse(node.text, "no module declaration binds");
        }
      } else if (!boundInResidue(symbol, skippedDeclarations)) {
        refuse(node.text, "names a declaration the module does not carry (lowered graph data)");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  // Drain load-invoked function bodies (each may enqueue more).
  for (let i = 0; i < bodiesToWalk.length; i += 1) {
    const body = bodiesToWalk[i]!;
    ts.forEachChild(body, visit);
  }
}

/**
 * Drop a `"use server"` directive from a native module function body.
 *
 * The marker is a property of the DECLARATION (— the NF carries it as
 * an atom, not as a statement), so the code the server actually runs is the same
 * bytes before and after a producer gains its marker. That is worth holding
 * exactly: the migration then cannot change server behaviour, only who is
 * addressable. Body-scoped and top-level only — a directive nested inside some
 * other function is not this marker and is left alone.
 */
function opensWithTierDirective(body: ts.Block): boolean {
  const first = body.statements[0];
  return (
    first !== undefined &&
    ts.isExpressionStatement(first) &&
    ts.isStringLiteral(first.expression) &&
    first.expression.text === "use server"
  );
}

/** The names of the module's `GET(...)` definitions: its `get`-marked `FuncDecl`s. */
function getDefinitionNames(nf: NormNode): ReadonlySet<string> {
  return new Set(
    moduleStatements(nf).flatMap((statement) =>
      FuncDecl.is(statement) && FuncDecl.get(statement) !== undefined
        ? [FuncDecl.name(statement)]
        : [],
    ),
  );
}

/**
 * Whether `stmt` is the top-level `const f = GET(fn)` statement of a `GET(...)` definition named in
 * `getDefinitions`. Normalization admits the definition as one identifier declarator, and a
 * module-scope name has one declaration, so its name identifies the statement.
 */
function isGetDefinition(stmt: ts.Statement, getDefinitions: ReadonlySet<string>): boolean {
  if (getDefinitions.size === 0 || !ts.isVariableStatement(stmt)) return false;
  const declarations = stmt.declarationList.declarations;
  return (
    declarations.length === 1 &&
    ts.isIdentifier(declarations[0]!.name) &&
    getDefinitions.has(declarations[0]!.name.text)
  );
}

/**
 * `stmt` without its `"use server"` marker. `getDefinitions` names the module's `GET(...)`
 * definitions (`get`-marked `FuncDecl`s): `const f = GET(fn)` emits as `const f = fn`. The host
 * dispatches a server function through its own transport, so `GET` declares nothing there, and
 * Solid's server-side `GET` accepts only a function its own compiler registered.
 */
function stripTierMarker(stmt: ts.Statement, getDefinitions: ReadonlySet<string>): ts.Statement {
  if (ts.isFunctionDeclaration(stmt) && stmt.body !== undefined) {
    if (!opensWithTierDirective(stmt.body)) return stmt;
    return ts.factory.updateFunctionDeclaration(
      stmt,
      stmt.modifiers,
      stmt.asteriskToken,
      stmt.name,
      stmt.typeParameters,
      stmt.parameters,
      stmt.type,
      ts.factory.updateBlock(stmt.body, stmt.body.statements.slice(1)),
    );
  }
  // The arrow-const spelling converges to the same `FuncDecl`, so it reaches
  // residue by the same route and must shed the marker by the same rule —
  // otherwise "the server bytes do not change when a producer gains its marker"
  // is true for one spelling and false for the other.
  if (!ts.isVariableStatement(stmt)) return stmt;
  const declarations = stmt.declarationList.declarations;
  if (declarations.length !== 1) return stmt;
  const declaration = declarations[0]!;
  let initializer = declaration.initializer;
  let getDefinition = false;
  if (initializer !== undefined && isGetDefinition(stmt, getDefinitions)) {
    // Normalization admitted exactly `GET(<arrow or function expression>)`, parentheses aside.
    const unwrap = (value: ts.Expression): ts.Expression =>
      ts.isParenthesizedExpression(value) ? unwrap(value.expression) : value;
    const call = unwrap(initializer);
    if (ts.isCallExpression(call) && call.arguments.length === 1) {
      initializer = unwrap(call.arguments[0]!);
      getDefinition = true;
    }
  }
  if (
    initializer === undefined ||
    !(ts.isArrowFunction(initializer) || (getDefinition && ts.isFunctionExpression(initializer))) ||
    !ts.isBlock(initializer.body) ||
    !opensWithTierDirective(initializer.body)
  ) {
    return stmt;
  }
  const body = ts.factory.updateBlock(initializer.body, initializer.body.statements.slice(1));
  return ts.factory.updateVariableStatement(
    stmt,
    stmt.modifiers,
    ts.factory.updateVariableDeclarationList(stmt.declarationList, [
      ts.factory.updateVariableDeclaration(
        declaration,
        declaration.name,
        declaration.exclamationToken,
        declaration.type,
        ts.isArrowFunction(initializer)
          ? ts.factory.updateArrowFunction(
              initializer,
              initializer.modifiers,
              initializer.typeParameters,
              initializer.parameters,
              initializer.type,
              initializer.equalsGreaterThanToken,
              body,
            )
          : ts.factory.updateFunctionExpression(
              initializer,
              initializer.modifiers,
              initializer.asteriskToken,
              initializer.name,
              initializer.typeParameters,
              initializer.parameters,
              initializer.type,
              body,
            ),
      ),
    ]),
  );
}

/** The declared name of a top-level `const|let <name> = …` VariableStatement, or
 *  null for a destructuring/multi-declarator binding (never an entity decl). */
function variableName(stmt: import("@typescript/typescript6").VariableStatement): string | null {
  const decls = stmt.declarationList.declarations;
  if (decls.length !== 1) return null;
  const name = decls[0]!.name;
  return ts.isIdentifier(name) ? name.text : null;
}
