/**
 * Native Router-query adapter.
 *
 * Native source-fact analysis owns source resolution. Server-reference emission owns
 * server-reference/operation rows and the source-to-reference correspondence. This module joins those authorities to
 * normalized occurrence paths, then asks the canonical NF printer for exact
 * client-use spans. It never recovers authority from spelling or order.
 */
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { reuseAssertEnabled, workCount } from "@karst/crypto/work";
import {
  NativeQueryIdentityError,
  nativeRouterQueryId as deriveNativeRouterQueryId,
  nativeRouterQueryVersion,
  type NativeArtifactPins,
} from "@karst/server-operation/query/native-identity";
import {
  authoredUseMarkerForDeclaration,
  nativeFactReadsV1,
  nativeNearestSpanOfV1,
  nativeTargetPathV1,
  printTopLevelDeclWithSites,
  type NativeRouteProjectionV1,
  type NativeRouteRoutingInputV1,
  type NativeArgumentSiteV1,
  type NativeCallV1,
  type NativeFactsViewV1,
  type NativeQueryKeyV1,
  type NativeReferenceV1,
  type NativeQueryAuthorityViolationReasonV1,
  type NativeResolvedRouteV1,
  type NativeRouteAnchorV1,
  type NativeTargetV1,
  type NormFile,
  type NormProject,
  type PrintedAuthoredUseMarker,
  type ProjectSource,
  type SourceUseProvenanceRow,
  sourceUseRowsV1,
} from "@karst/nf-transform";
import {
  childAt,
  childCount,
  declarationLocalNames,
  isServerTierFunction,
  serverModuleExportCallable,
  nativeDataDeclarationParts,
  someRuntimeChild,
  type DeclNode,
  type NormNode,
  nodeAtPath,
  projectPathSet,
  type ProjectPathLookup,
  forEachRuntimeChild,
  isIssuedContentAddressedNode,
  scopeChainAtV1,
} from "@karst/nf-core";
import {
  Arrow,
  Call,
  ChainCall,
  ChainMember,
  ComponentDecl,
  FunctionExpr,
  Ident,
  ImportDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  Member,
  Module,
  OptionalChain,
  RouterServerActionDecl,
} from "@karst/nf-core/nodes";
import {
  type NativeRouterQueryRecord,
  type NativeServerReferenceRecord,
  type OptimisticMappingV1,
  type PrintedAuthoredUseRecord,
  type SlotId,
} from "@karst/atlas";
import { artifactFingerprint, encodedContractField } from "./artifact-fingerprint";
import { PublishError } from "./publish-error";
import { sameValueV1 } from "./same-value";
import { censusPartsFallbackV1, type ServerAnalysisFrameV1 } from "./server-analysis-retention";
import {
  exactNativeCompileFile,
  NATIVE_SOLID_DATA_COMPILE_CODE,
  nativeOccurrenceIndices,
  type ExactNativeCompileOccurrence,
  type NativeSourceLocation,
} from "./native-compile-provenance";
import {
  serverOperationContributorPathsV1,
  writeShapedEffectV1,
  type ArtifactPins,
  type ServerOperationArtifactRow,
} from "./server-operation-derive";
import {
  nativeQueryAuthorityRefusalTextV1,
  nativeQueryKeyRefusalTextV1,
  nativeQueryRefusalSubjectV1,
  nativeQueryRefusalWhereV1,
  nativeQuerySourceRefusalTextV1,
  type NativeQueryRefusalHintsV1,
  type NativeQueryRefusalPositionV1,
} from "./native-router-query-refusal-text";
import {
  deriveNativeRouterActionCensus,
  nativeRouterActionCensusPathsV1,
  nativeSourceLineAndColumnV1,
  type RouterActionEmissionProjection,
  type RouterActionRoot,
  type RouterActionUseSite,
} from "./native-router-action-census";

export const NATIVE_ROUTER_QUERY_SOURCE_CODE = "KST_ROUTER_QUERY_SOURCE_INVALID" as const;
export const NATIVE_ROUTER_QUERY_KEY_CODE = "KST_ROUTER_QUERY_KEY_INVALID" as const;
export const NATIVE_ROUTER_QUERY_CAPABILITY_CODE = "KST_QUERY_CAPABILITY_INVALID" as const;
export const NATIVE_ROUTER_QUERY_AUTHORITY_CODE = "KST_QUERY_CACHE_ACCESS_UNSUPPORTED" as const;
export interface QueryVersionSource {
  readonly transport: {
    readonly args: unknown;
    readonly result: unknown;
  };
}

export async function queryVersion(
  source: QueryVersionSource,
  vehicleId: string,
  pins: NativeArtifactPins,
  routerKey: string,
): Promise<string> {
  try {
    return await nativeRouterQueryVersion(source, vehicleId, pins, routerKey);
  } catch (error) {
    if (error instanceof NativeQueryIdentityError) {
      throw new PublishError(error.message);
    }
    throw error;
  }
}

/**
 * A query's id and version are hashes of a few fields; a warm analysis mints every query again with
 * the same fields, so each is kept by its complete input. Least recently used first out.
 */
const QUERY_IDENTITY_LIMIT = 4096;
const QUERY_IDS = new Map<string, string>();

function recalledV1(memo: Map<string, string>, key: string): string | undefined {
  const value = memo.get(key);
  if (value !== undefined) {
    memo.delete(key);
    memo.set(key, value);
  }
  return value;
}

function keptV1(memo: Map<string, string>, key: string, value: string): string {
  memo.set(key, value);
  if (memo.size > QUERY_IDENTITY_LIMIT) memo.delete(memo.keys().next().value!);
  return value;
}

async function nativeRouterQueryId(
  callableId: string,
  declarationId: string,
  routerKey: string,
  site?: string,
): Promise<string> {
  const key = JSON.stringify([callableId, declarationId, routerKey, site ?? null]);
  return (
    recalledV1(QUERY_IDS, key) ??
    keptV1(
      QUERY_IDS,
      key,
      await deriveNativeRouterQueryId(callableId, declarationId, routerKey, site),
    )
  );
}

/**
 * The versions minted from a deeply frozen operation contract (`deepFrozenV1`), by operation
 * version, activation and Router key: the contract's arguments and results cannot change.
 */
const QUERY_VERSIONS = new WeakMap<object, Map<string, string>>();

async function candidateQueryVersionV1(
  contract: ServerOperationArtifactRow["contract"],
  operationVersion: string,
  pins: ArtifactPins,
  routerKey: string,
): Promise<string> {
  const mint = () => queryVersion({ transport: contract }, operationVersion, pins, routerKey);
  if (!deepFrozenV1(contract)) return mint();
  let memo = QUERY_VERSIONS.get(contract);
  if (memo === undefined) QUERY_VERSIONS.set(contract, (memo = new Map()));
  const key = JSON.stringify([operationVersion, pins.activationId, routerKey]);
  return recalledV1(memo, key) ?? keptV1(memo, key, await mint());
}

export class NativeRouterQueryProjectionError extends Error {
  readonly code = NATIVE_ROUTER_QUERY_CAPABILITY_CODE;
  readonly fault = "system" as const;
  readonly params = Object.freeze({ reason: "missing-artifact-pins" as const });
  readonly repair = Object.freeze({
    id: "report-system-fault" as const,
    params: this.params,
  });

  constructor(path: string) {
    super(
      `${NATIVE_ROUTER_QUERY_CAPABILITY_CODE}: managed Router query projection refused: ` +
        `missing artifact pins at ${path}`,
    );
    this.name = "NativeRouterQueryProjectionError";
  }
}

export class NativeSolidDataCompileWitnessError extends Error {
  readonly code = NATIVE_SOLID_DATA_COMPILE_CODE;
  readonly fault = "system" as const;
  readonly params: Readonly<{
    reason: "malformed-admission" | "identity-mismatch";
  }>;
  readonly repair: Readonly<{
    id: "report-system-fault";
    params: NativeSolidDataCompileWitnessError["params"];
  }>;

  constructor(
    detail: string,
    reason: NativeSolidDataCompileWitnessError["params"]["reason"] = "malformed-admission",
  ) {
    super(
      `${NATIVE_SOLID_DATA_COMPILE_CODE}: native Solid data compile witness refused: ${detail}`,
    );
    this.name = "NativeSolidDataCompileWitnessError";
    this.params = Object.freeze({ reason });
    this.repair = Object.freeze({ id: "report-system-fault", params: this.params });
  }
}

export type NativeRouterQuerySourceReason =
  | "dynamic-source"
  | "non-callable"
  | "effectful"
  | "lost-reference"
  | "ambiguous"
  | "unbound-projection";
export type NativeRouterQueryKeyReason =
  | "dynamic-key"
  | "empty-key"
  | "reserved-key"
  | "duplicate-query";
export type NativeRouterQueryAuthorityReason = NativeQueryAuthorityViolationReasonV1;
export type NativeQueryComputationKind =
  | "createMemo"
  | "createProjection"
  | "createOptimistic"
  | "createOptimisticStore"
  | "direct";

/** Exact server-reference seam: one source target and one NF occurrence own one query ref. */
export interface NativeQueryServerReferenceAuthority {
  /** The query source as the native-fact view names it (the `server-callable` argument target). */
  readonly target: import("@karst/nf-transform").NativeTargetV1;
  readonly nfOccurrencePath: string;
  readonly serverReferenceId: string;
}

export type NativeManagedQueryBindingId =
  | `import:${string}:${string}:${string}`
  | `module:${SlotId}`
  | `local:${string}:${string}:${string}`;

/**
 * The binding a query record's uses name: a module binding (`module:<path>#<name>`), or for a
 * declaration inside a component the component local at its occurrence
 * (`local:<path>:<occurrence>:<name>`, path and name URI-encoded).
 */
export function nativeQueryRecordBindingIdV1(
  record: Pick<NativeRouterQueryRecord, "modulePath" | "exportName" | "declarationOccurrencePath">,
): NativeManagedQueryBindingId {
  return record.declarationOccurrencePath === undefined
    ? (`module:${record.modulePath}#${record.exportName}` as NativeManagedQueryBindingId)
    : `local:${encodeURIComponent(record.modulePath)}:${record.declarationOccurrencePath}:${encodeURIComponent(record.exportName)}`;
}

/** One row in the complete printer roster consumed by the client transform. */
export interface NativeQueryUseSite {
  readonly queryUseSiteId: string;
  readonly ownerSlot: SlotId;
  readonly bindingId: NativeManagedQueryBindingId;
  readonly invocation: NativeQueryComputationKind;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly sourceServerReferenceId: string;
  readonly contract: {
    readonly arguments: ServerOperationArtifactRow["contract"]["args"];
    readonly result: ServerOperationArtifactRow["contract"]["result"];
  };
  readonly sourceUse: SourceUseProvenanceRow;
  readonly printed: PrintedAuthoredUseRecord;
}

/**
 * A route whose `preload` names the function holding an unclassified native preload query read:
 * the `defineRoutes` / `defineRoute` call (by module and occurrence), the route object, and the
 * preload function by native target.
 */
export interface NativeRoutePreloadQueryOwner {
  /** Module holding the `defineRoutes` / `defineRoute` call. */
  readonly modulePath: string;
  /** The call's occurrence in `modulePath`. */
  readonly call: readonly number[];
  /** The route object literal. */
  readonly route: NativeRouteAnchorV1;
  readonly routePath: string | null;
  /** The route's `preload` value. */
  readonly preloadSite: NativeRouteAnchorV1;
  /** The preload function: a declaration, or a function nested in one (`within`). */
  readonly preloadTarget: NativeTargetV1;
}

/**
 * Route-preload carrier for the Router tree projection. It deliberately has no client owner,
 * delivery class or ReleaseImage identity; the tree projection decides those from this exact row.
 */
export interface NativeRoutePreloadQueryUseSite {
  readonly queryUseSiteId: string;
  readonly bindingId: NativeManagedQueryBindingId;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly sourceServerReferenceId: string;
  readonly contract: NativeQueryUseSite["contract"];
  readonly sourceUse: SourceUseProvenanceRow;
  readonly printed: PrintedAuthoredUseRecord;
  readonly routeOwners: readonly NativeRoutePreloadQueryOwner[];
}

export interface NativeRouterQueryCensus {
  readonly queries: readonly NativeRouterQueryRecord[];
  readonly sources: readonly Pick<
    NativeServerReferenceRecord,
    "serverReferenceId" | "modulePath" | "exportName"
  >[];
  readonly bindings: readonly Readonly<{
    readonly bindingId: NativeManagedQueryBindingId;
    readonly queryId: string;
    readonly references: readonly string[];
  }>[];
  readonly uses: readonly NativeQueryUseSite[];
}

export interface DeriveNativeRouterQueryCensusInput {
  /** The native-fact view over (at least) `project`'s NF. */
  readonly view: NativeFactsViewV1;
  /** The modules the census covers. */
  readonly project: NormProject;
  readonly serverReferences: readonly NativeServerReferenceRecord[];
  readonly serverOperations: readonly ServerOperationArtifactRow[];
  readonly sourceAuthorities: readonly NativeQueryServerReferenceAuthority[];
  readonly pins: ArtifactPins;
  /** The snapshot's routing and file-route inventory (`NO_ROUTE_DIRECTORY_V1` without one). */
  readonly routing: NativeRouteRoutingInputV1;
  /** The shared route projection of exactly `project`'s modules under `routing`. */
  readonly routes: NativeRouteProjectionV1;
  /** `admission.effectsAnalysis`: off mode states no write fact for the `effectful` check. */
  readonly effectsAnalysis: boolean;
}

const NATIVE_SOLID_DATA_COMPILE_WITNESS = Symbol("native-solid-data-compile-witness");
const admittedCompileWitnesses = new WeakSet<object>();
/** The NF view a witness was derived from. */
const viewsByCompileWitness = new WeakMap<object, NativeFactsViewV1>();
const optimisticMappingsByCompileWitness = new WeakMap<object, readonly OptimisticMappingV1[]>();
/** The modules the optimistic census read for the witness's mappings (`readPaths` of the census). */
const optimisticReadPathsByCompileWitness = new WeakMap<object, readonly string[]>();

/** Attach the one source-derived mapping roster after exact action projection, with its reads. */
export function attachOptimisticMappingsToCompileWitness(
  witness: NativeSolidDataCompileWitness,
  mappings: readonly OptimisticMappingV1[],
  readPaths: readonly string[],
): void {
  if (!admittedCompileWitnesses.has(witness) || optimisticMappingsByCompileWitness.has(witness)) {
    throw new NativeSolidDataCompileWitnessError(
      "optimistic mapping attachment is absent or repeated",
    );
  }
  optimisticMappingsByCompileWitness.set(witness, immutableProjectionCopy(mappings));
  optimisticReadPathsByCompileWitness.set(witness, readPaths);
}

/**
 * The modules the optimistic census read when it derived the witness's mappings and the checker's
 * optimistic targets; empty when no census ran (no optimistic site).
 */
export function optimisticReadPathsOfCompileWitness(
  witness: NativeSolidDataCompileWitness,
): readonly string[] {
  return optimisticReadPathsByCompileWitness.get(witness) ?? [];
}

/** Whether a module's NF declares an optimistic action, by its immutable root node. */
const optimismByModule = new WeakMap<NormNode, boolean>();

function moduleHasOptimism(module: NormNode): boolean {
  let known = optimismByModule.get(module);
  if (known !== undefined) return known;
  // Runtime-analysis walk: a router declaration is a statement, never inside a type.
  const visit = (node: NormNode): boolean =>
    (RouterServerActionDecl.is(node) && RouterServerActionDecl.optimismMode(node) !== undefined) ||
    someRuntimeChild(node, visit);
  known = visit(module);
  optimismByModule.set(module, known);
  return known;
}

export function optimisticMappingsOfCompileWitness(
  witness: NativeSolidDataCompileWitness,
): readonly OptimisticMappingV1[] {
  if (!admittedCompileWitnesses.has(witness)) {
    throw new NativeSolidDataCompileWitnessError("unadmitted optimistic mapping witness");
  }
  const mappings = optimisticMappingsByCompileWitness.get(witness);
  const hasOptimism = witness.project.files.some((file) => moduleHasOptimism(file.nf));
  if (hasOptimism && (mappings === undefined || mappings.length === 0)) {
    throw new NativeSolidDataCompileWitnessError(
      "optimistic action lost its admitted mapping roster",
    );
  }
  return mappings ?? Object.freeze([]);
}

/**
 * Exact immutable source-fact → NF occurrence → server-reference projection carried into compilation.
 * The private symbol makes the type nominal; the process-local admission set
 * makes a cast or object spread fail at runtime. A census alone is deliberately
 * absent from the compile boundary because its internally consistent rows do
 * not prove which server-reference roster authorized them.
 */
export interface NativeSolidDataCompileWitness {
  readonly [NATIVE_SOLID_DATA_COMPILE_WITNESS]: true;
  /**
   * The modules the derivation read, sorted: every module whose facts, NF or resolution produced
   * a row the witness carries ({@link WitnessReadSetV1}). The correspondences cover exactly these.
   */
  readonly readPaths: readonly string[];
  /** The read modules' paths, NF ids and imports in `project` ({@link readSetCorrespondence}). */
  readonly canonicalProjectCorrespondence: string;
  /** The read modules' paths, NF ids and imports in the compile project. */
  readonly compileProjectCorrespondence: string;
  /** Canonical pre-lowering NF the census was proved against; admission re-proves its NF ids. */
  readonly project: NormProject;
  readonly serverReferences: DeriveNativeRouterQueryCensusInput["serverReferences"];
  readonly serverOperations: DeriveNativeRouterQueryCensusInput["serverOperations"];
  readonly sourceAuthorities: DeriveNativeRouterQueryCensusInput["sourceAuthorities"];
  readonly pins: DeriveNativeRouterQueryCensusInput["pins"];
  readonly census: NativeRouterQueryCensus;
  readonly routePreloadQueries: readonly NativeRoutePreloadQueryUseSite[];
  readonly actionRoots: readonly RouterActionRoot[];
  readonly actionUses: readonly RouterActionUseSite[];
  readonly actionEmission: RouterActionEmissionProjection;
  /** The snapshot's routing and file-route inventory (`NO_ROUTE_DIRECTORY_V1` without one). */
  readonly routing: NativeRouteRoutingInputV1;
  /** The shared route projection of `project`; the Router tree reads it. */
  readonly routeProjection: NativeRouteProjectionV1;
}

export interface DeriveNativeSolidDataCompileWitnessInput {
  /** Authored text of `project`'s modules, read by the action census for positions. */
  readonly sources: ProjectSource;
  /** The native-fact view over `project`'s NF. */
  readonly view: NativeFactsViewV1;
  /** Canonical pre-lowering NF against which source occurrence identity is proved. */
  readonly project: NormProject;
  /** Post-lowering client NF that is authorized to consume the proved census. */
  readonly compileProject: NormProject;
  readonly serverReferences: DeriveNativeRouterQueryCensusInput["serverReferences"];
  readonly serverOperations: DeriveNativeRouterQueryCensusInput["serverOperations"];
  readonly sourceAuthorities: DeriveNativeRouterQueryCensusInput["sourceAuthorities"];
  readonly pins: DeriveNativeRouterQueryCensusInput["pins"];
  readonly routing: DeriveNativeRouterQueryCensusInput["routing"];
  readonly routes: DeriveNativeRouterQueryCensusInput["routes"];
  readonly effectsAnalysis: DeriveNativeRouterQueryCensusInput["effectsAnalysis"];
  /** Retained per-module census contributions (`ServerAnalysisFrameV1`); absent, all derive. */
  readonly frame?: ServerAnalysisFrameV1;
}

export interface AdmittedNativeSolidDataProjection {
  readonly serverReferences: DeriveNativeRouterQueryCensusInput["serverReferences"];
  readonly serverOperations: DeriveNativeRouterQueryCensusInput["serverOperations"];
  readonly queryCensus: NativeRouterQueryCensus;
  readonly routePreloadQueries: readonly NativeRoutePreloadQueryUseSite[];
  readonly actionRoots: readonly RouterActionRoot[];
  readonly actionUses: readonly RouterActionUseSite[];
  readonly actionEmission: RouterActionEmissionProjection;
  readonly optimisticMappings: readonly OptimisticMappingV1[];
}

export type NativeRouterQueryCensusErrorParams =
  | {
      readonly reason: NativeRouterQuerySourceReason;
      readonly path: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly reason: NativeRouterQueryKeyReason;
      readonly path: string;
      readonly start: number;
      readonly end: number;
      readonly routerKey?: string;
      readonly otherPath?: string;
      readonly otherStart?: number;
    };

const SOURCE_REASONS = new Set<NativeRouterQuerySourceReason>([
  "dynamic-source",
  "non-callable",
  "effectful",
  "lost-reference",
  "ambiguous",
  "unbound-projection",
]);
const COMPUTATION_EXPORTS = new Set<NativeQueryComputationKind>([
  "createMemo",
  "createProjection",
  "createOptimistic",
  "createOptimisticStore",
]);
const USE_DOMAIN = "native-query-use-v4";
const ROUTE_PRELOAD_USE_DOMAIN = "native-route-preload-query-use-v2";
const COMPILE_PROJECT_DOMAIN = "native-query-compile-project-v3";
const COMPILE_PROJECT_ENTRY_DOMAIN = "native-query-compile-project-entry-v1";

function freeze<T extends object>(value: T): T {
  return Object.freeze(value);
}
function isSourceReason(value: string): value is NativeRouterQuerySourceReason {
  return SOURCE_REASONS.has(value as NativeRouterQuerySourceReason);
}
type NativeRouterQueryKeyErrorParams = Extract<
  NativeRouterQueryCensusErrorParams,
  { readonly reason: NativeRouterQueryKeyReason }
>;
function isKeyParams(
  params: NativeRouterQueryCensusErrorParams,
): params is NativeRouterQueryKeyErrorParams {
  return !isSourceReason(params.reason);
}

/** Message-only context of a census refusal: the position and the words its site knows. */
interface NativeQueryRefusalContext {
  readonly position?: NativeQueryRefusalPositionV1;
  readonly otherPosition?: NativeQueryRefusalPositionV1;
  readonly hints?: NativeQueryRefusalHintsV1;
}

export class NativeRouterQueryCensusError extends Error {
  readonly fault = "user" as const;
  readonly params: NativeRouterQueryCensusErrorParams;
  readonly repair: {
    readonly id: "bind-admitted-query-callable" | "bind-static-router-query-key";
    readonly params: NativeRouterQueryCensusErrorParams;
  };
  /** What the message was written from, which `positionedNativeQueryRefusalV1` extends. */
  readonly hints: NativeQueryRefusalHintsV1;
  constructor(
    readonly code: typeof NATIVE_ROUTER_QUERY_SOURCE_CODE | typeof NATIVE_ROUTER_QUERY_KEY_CODE,
    readonly reason: NativeRouterQuerySourceReason | NativeRouterQueryKeyReason,
    location: NativeSourceLocation,
    extra: {
      readonly routerKey?: string;
      readonly otherPath?: string;
      readonly otherStart?: number;
    } = {},
    context: NativeQueryRefusalContext = {},
  ) {
    const params = isSourceReason(reason)
      ? freeze({ reason, path: location.path, start: location.start, end: location.end })
      : freeze({
          reason,
          path: location.path,
          start: location.start,
          end: location.end,
          ...(extra.routerKey === undefined ? {} : { routerKey: extra.routerKey }),
          ...(extra.otherPath === undefined ? {} : { otherPath: extra.otherPath }),
          ...(extra.otherStart === undefined ? {} : { otherStart: extra.otherStart }),
        });
    const where = nativeQueryRefusalWhereV1(location.path, location.start, context.position);
    const hints = context.hints ?? {};
    super(
      `${code}: ` +
        (isSourceReason(reason)
          ? nativeQuerySourceRefusalTextV1(reason, where, hints)
          : nativeQueryKeyRefusalTextV1(reason, where, {
              ...(extra.routerKey === undefined ? {} : { routerKey: extra.routerKey }),
              ...(extra.otherPath === undefined || extra.otherStart === undefined
                ? {}
                : {
                    other: nativeQueryRefusalWhereV1(
                      extra.otherPath,
                      extra.otherStart,
                      context.otherPosition,
                    ),
                  }),
            })),
    );
    this.name = "NativeRouterQueryCensusError";
    this.params = params;
    this.hints = hints;
    this.repair = freeze({
      id: isSourceReason(reason) ? "bind-admitted-query-callable" : "bind-static-router-query-key",
      params,
    });
  }
}

export class NativeRouterQueryAuthorityError extends Error {
  readonly code = NATIVE_ROUTER_QUERY_AUTHORITY_CODE;
  readonly fault = "user" as const;
  readonly params: Readonly<{
    readonly reason: NativeRouterQueryAuthorityReason;
    readonly path: string;
    readonly start: number;
    readonly end: number;
  }>;
  readonly repair: Readonly<{
    readonly id: "remove-managed-query-cache-authority";
    readonly params: NativeRouterQueryAuthorityError["params"];
  }>;

  constructor(
    readonly reason: NativeRouterQueryAuthorityReason,
    location: NativeSourceLocation,
    position?: NativeQueryRefusalPositionV1,
  ) {
    super(
      `${NATIVE_ROUTER_QUERY_AUTHORITY_CODE}: ` +
        nativeQueryAuthorityRefusalTextV1(
          reason,
          nativeQueryRefusalWhereV1(location.path, location.start, position),
        ),
    );
    this.name = "NativeRouterQueryAuthorityError";
    this.params = freeze({
      reason,
      path: location.path,
      start: location.start,
      end: location.end,
    });
    this.repair = freeze({
      id: "remove-managed-query-cache-authority",
      params: this.params,
    });
  }
}

/**
 * `error` again with the authored text's positions and names when it is a managed Router query
 * refusal over a module of `sources`, else `error` itself. Refusal sites hold offsets only; the
 * author reads one-based line:column, and the source's span text names the function refused.
 */
export function positionedNativeQueryRefusalV1(
  error: unknown,
  sources: readonly { readonly path: string; readonly source: string }[],
): unknown {
  const sourceOf = (path: string | undefined): string | undefined =>
    path === undefined ? undefined : sources.find((file) => file.path === path)?.source;
  if (error instanceof NativeRouterQueryAuthorityError) {
    const source = sourceOf(error.params.path);
    return source === undefined
      ? error
      : new NativeRouterQueryAuthorityError(
          error.reason,
          error.params,
          nativeSourceLineAndColumnV1(source, error.params.start),
        );
  }
  if (!(error instanceof NativeRouterQueryCensusError)) return error;
  const { params } = error;
  const source = sourceOf(params.path);
  if (source === undefined) return error;
  const other =
    "otherPath" in params && params.otherStart !== undefined
      ? sourceOf(params.otherPath)
      : undefined;
  // A site that knows its subject says so, even when it names none (`subject: undefined`).
  const subject =
    "subject" in error.hints
      ? error.hints.subject
      : nativeQueryRefusalSubjectV1(source.slice(params.start, params.end));
  return new NativeRouterQueryCensusError(
    error.code,
    error.reason,
    params,
    isKeyParams(params) ? params : {},
    {
      // An empty span is a site whose node had none (offset 0): it has no position to name.
      ...(params.end > params.start
        ? { position: nativeSourceLineAndColumnV1(source, params.start) }
        : {}),
      // The other declaration's position is in the prepared text; the preparer maps only `start`.
      ...(other === undefined || !("otherStart" in params) || params.otherStart === undefined
        ? {}
        : { otherPosition: nativeSourceLineAndColumnV1(other, params.otherStart) }),
      hints: { ...error.hints, ...(subject === undefined ? {} : { subject }) },
    },
  );
}

function refuseSource(
  reason: NativeRouterQuerySourceReason,
  location: NativeSourceLocation,
  hints?: NativeQueryRefusalHintsV1,
): never {
  throw new NativeRouterQueryCensusError(
    NATIVE_ROUTER_QUERY_SOURCE_CODE,
    reason,
    location,
    {},
    hints === undefined ? {} : { hints },
  );
}
function refuseKey(
  reason: NativeRouterQueryKeyReason,
  location: NativeSourceLocation,
  extra: {
    readonly routerKey?: string;
    readonly otherPath?: string;
    readonly otherStart?: number;
  } = {},
): never {
  throw new NativeRouterQueryCensusError(NATIVE_ROUTER_QUERY_KEY_CODE, reason, location, extra);
}

/** A site's static key, for a source refusal's example. */
function routerKeyHint(site: QueryCallSite): NativeQueryRefusalHintsV1 {
  return site.queryKey.kind === "dynamic" ? {} : { routerKey: site.queryKey.value };
}

/** One `@solidjs/router` `query(...)` call of the census, in document order of its module. */
interface QueryCallSite {
  readonly path: string;
  readonly call: NativeCallV1;
  readonly queryKey: NativeQueryKeyV1;
  readonly location: NativeSourceLocation;
}

/**
 * What the census reads, keyed by NF occurrence and native target over `input.project`. Spans are
 * looked up only for diagnostics.
 */
interface QueryCensusContext {
  readonly input: DeriveNativeRouterQueryCensusInput;
  readonly view: NativeFactsViewV1;
  /** What the derivation read; the targeted reads below record their module themselves. */
  readonly reads: WitnessReadSetV1;
  /** Project module paths in bytewise order. */
  readonly paths: readonly string[];
  /** The module at `path`; no provenance requirement (diagnostics). */
  fileAt(path: string): NormFile | undefined;
  /** The module at `path` with authenticated source-use provenance (`exactNativeCompileFile`). */
  exactFile(path: string, location: NativeSourceLocation): NormFile;
  /** The input's server-reference rows with this id, in input order. */
  referencesOf(serverReferenceId: string): readonly NativeServerReferenceRecord[];
  /** The input's operation rows of this callable, in input order. */
  operationsOf(callableId: string): readonly ServerOperationArtifactRow[];
  /** The authored span of `occurrence` (or its nearest spanned ancestor) in `path`. */
  locate(path: string, occurrence: readonly number[]): NativeSourceLocation;
  /** The view's calls of `path` by occurrence. */
  callAt(path: string, occurrence: readonly number[]): NativeCallV1 | undefined;
  /** Query-transport authorities by the native target of their source node. */
  authoritiesFor(target: NativeTargetV1): readonly NativeQueryServerReferenceAuthority[];
  /** The shared route projection the census reads route rows from. */
  readonly routes: NativeRouteProjectionV1;
  /** Resolved route rows naming a preload target, by that target. */
  preloadRoutesFor(
    target: NativeTargetV1,
  ): readonly Readonly<{ path: string; route: PreloadRouteV1 }>[];
}

/**
 * A route row whose `preload` names a function: a declared route object in its route call, or a
 * file page's `route` configuration object (no call; `call` is empty).
 */
interface PreloadRouteV1 {
  readonly at: NativeResolvedRouteV1["at"];
  readonly call: readonly number[];
  readonly routePath: string | null;
  readonly preload: NonNullable<NativeResolvedRouteV1["preload"]>;
}

function occurrenceKey(occurrence: readonly number[]): string {
  return occurrence.join(".");
}
function occurrencePathOf(occurrence: readonly number[]): string {
  return occurrence.length === 0 ? "root" : `root.${occurrence.join(".")}`;
}
function compareOccurrences(left: readonly number[], right: readonly number[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.length - right.length;
}
function isPrefix(prefix: readonly number[], occurrence: readonly number[]): boolean {
  return (
    prefix.length <= occurrence.length &&
    prefix.every((value, index) => occurrence[index] === value)
  );
}
/** Identity of a declaration or site target; none for a package, binding or unresolved value. */
function targetIdentity(target: NativeTargetV1): string | undefined {
  switch (target.kind) {
    case "decl":
      return `decl\0${target.key.modulePath}\0${target.key.localName}\0${occurrenceKey(target.within)}`;
    case "site":
      return `site\0${target.path}\0${occurrenceKey(target.occurrence)}`;
    default:
      return undefined;
  }
}

/**
 * The modules a witness derivation reads, recorded as it reads them: a module whose facts give a
 * row the derivation consumes, whose NF it reads at an occurrence, or whose rows it carries, and
 * every module that row's resolution read on the way (`nativeFactReadsV1`: an imported binding,
 * a re-export, a query key's `const` chain). A module the derivation only scanned and found no
 * row in is not read: an edit there that adds a row is the server attempt's to see, not the
 * witness's. A path outside the derivation's project is no module of it (an addressed subset's
 * view reads the complete project) and is not recorded.
 */
class WitnessReadSetV1 {
  readonly #project: ReadonlySet<string>;
  readonly #paths = new Set<string>();
  /** The reads of the derivation `record` is running. */
  #recording: Set<string> | undefined;

  constructor(project: NormProject) {
    this.#project = new Set(project.files.map((file) => file.path));
  }

  /** Module `path`, read directly. */
  module(path: string | undefined): void {
    if (path === undefined || !this.#project.has(path)) return;
    this.#paths.add(path);
    this.#recording?.add(path);
  }

  /** Run `derive` and return what it read besides its value, so a reuse can read it again. */
  async record<T>(
    derive: () => Promise<T>,
  ): Promise<Readonly<{ value: T; reads: readonly string[] }>> {
    const recording = new Set<string>();
    this.#recording = recording;
    try {
      const value = await derive();
      return { value, reads: Object.freeze([...recording].sort(canonicalBytewiseCompare)) };
    } finally {
      this.#recording = undefined;
    }
  }

  /** A call or value-use row of module `path` and the modules its resolution read. */
  row(path: string, row: object): void {
    this.module(path);
    for (const read of nativeFactReadsV1(row)) this.module(read);
  }

  /** The module holding `target`. */
  target(target: NativeTargetV1 | null | undefined): void {
    if (target !== null && target !== undefined) this.module(nativeTargetPathV1(target));
  }

  /** Every module of `path`'s resolved rows read (`view.reads`), and `path`. */
  resolution(view: NativeFactsViewV1, path: string): void {
    this.module(path);
    for (const read of view.reads(path)) this.module(read);
  }

  paths(): readonly string[] {
    return Object.freeze([...this.#paths].sort(canonicalBytewiseCompare));
  }
}

function queryCensusContext(
  input: DeriveNativeRouterQueryCensusInput,
  reads: WitnessReadSetV1,
): QueryCensusContext {
  const { view, project } = input;
  /** The project's files at each path: one, unless the project holds a path twice. */
  const filesAt = new Map<string, NormFile[]>();
  for (const file of project.files) {
    if (view.moduleAt(file.path)?.id !== file.nf.id) {
      throw new TypeError(`native fact view does not read the current NF of ${file.path}`);
    }
    const at = filesAt.get(file.path);
    if (at === undefined) filesAt.set(file.path, [file]);
    else at.push(file);
  }
  const paths = Object.freeze([...filesAt.keys()].sort(canonicalBytewiseCompare));
  const routes = input.routes;
  const exactFiles = new Map<string, NormFile>();
  /** Server-reference rows by `serverReferenceId` and operation rows by `callableId`, in order. */
  let referenceRows: Map<string, NativeServerReferenceRecord[]> | undefined;
  let operationRows: Map<string, ServerOperationArtifactRow[]> | undefined;
  const bucketed = <T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> => {
    const byKey = new Map<string, T[]>();
    for (const row of rows) {
      const bucket = byKey.get(keyOf(row));
      if (bucket === undefined) byKey.set(keyOf(row), [row]);
      else bucket.push(row);
    }
    return byKey;
  };
  const referencesOf = (serverReferenceId: string): readonly NativeServerReferenceRecord[] =>
    (referenceRows ??= bucketed(input.serverReferences, (row) => row.serverReferenceId)).get(
      serverReferenceId,
    ) ?? [];
  const callIndexes = new Map<string, ReadonlyMap<string, NativeCallV1>>();
  let authorities: ReadonlyMap<string, readonly NativeQueryServerReferenceAuthority[]> | undefined;
  let preloadRoutes:
    | ReadonlyMap<string, readonly Readonly<{ path: string; route: PreloadRouteV1 }>[]>
    | undefined;
  const locate = (path: string, occurrence: readonly number[]): NativeSourceLocation => {
    const file = filesAt.get(path)?.[0];
    const span = file === undefined ? undefined : nativeNearestSpanOfV1(file, occurrence);
    return freeze({ path, start: span?.start ?? 0, end: span?.end ?? 0 });
  };
  return freeze({
    input,
    view,
    reads,
    paths,
    routes,
    fileAt: (path: string) => {
      reads.module(path);
      return filesAt.get(path)?.[0];
    },
    referencesOf,
    operationsOf: (callableId: string) =>
      (operationRows ??= bucketed(input.serverOperations, (row) => row.callableId)).get(
        callableId,
      ) ?? [],
    exactFile(path: string, location: NativeSourceLocation): NormFile {
      reads.module(path);
      let file = exactFiles.get(path);
      if (file === undefined) {
        file = exactNativeCompileFile(filesAt.get(path) ?? [], location, refuseSource);
        exactFiles.set(path, file);
      }
      return file;
    },
    locate,
    callAt(path: string, occurrence: readonly number[]): NativeCallV1 | undefined {
      let index = callIndexes.get(path);
      if (index === undefined) {
        index = new Map(view.calls(path).map((call) => [occurrenceKey(call.occurrence), call]));
        callIndexes.set(path, index);
      }
      const call = index.get(occurrenceKey(occurrence));
      if (call !== undefined) reads.row(path, call);
      return call;
    },
    authoritiesFor(target: NativeTargetV1): readonly NativeQueryServerReferenceAuthority[] {
      // An authority names its source by NF occurrence in the module of its query reference.
      authorities ??= (() => {
        const byTarget = new Map<string, NativeQueryServerReferenceAuthority[]>();
        for (const authority of input.sourceAuthorities) {
          const modules = new Set(
            referencesOf(authority.serverReferenceId)
              .filter((row) => row.transport === "query")
              .map((row) => row.modulePath),
          );
          const occurrence = nativeOccurrenceIndices(authority.nfOccurrencePath);
          if (modules.size !== 1 || occurrence === null) continue;
          const key = targetIdentity(view.targetAt([...modules][0]!, occurrence));
          if (key === undefined) continue;
          const bucket = byTarget.get(key);
          if (bucket === undefined) byTarget.set(key, [authority]);
          else bucket.push(authority);
        }
        return byTarget;
      })();
      const key = targetIdentity(target);
      return key === undefined ? [] : (authorities.get(key) ?? []);
    },
    preloadRoutesFor(target: NativeTargetV1) {
      preloadRoutes ??= preloadRouteTableV1(routes);
      const key = targetIdentity(target);
      const rows = key === undefined ? [] : (preloadRoutes.get(key) ?? []);
      for (const { path, route } of rows) {
        reads.module(path);
        reads.module(route.at.path);
        reads.module(route.preload.site.path);
        reads.target(route.preload.target);
      }
      return rows;
    },
  });
}

/** Resolved route rows naming a preload target, by that target's identity. */
function preloadRouteTableV1(
  routes: NativeRouteProjectionV1,
): ReadonlyMap<string, readonly Readonly<{ path: string; route: PreloadRouteV1 }>[]> {
  const byTarget = new Map<string, Readonly<{ path: string; route: PreloadRouteV1 }>[]>();
  for (const projected of routes.rows) {
    const row = projected.row;
    if (row.kind === "unresolved" || row.preload === null || row.preload.target === null) continue;
    let path: string;
    let route: PreloadRouteV1;
    if (projected.source.kind === "file") {
      // A file page's preload lives in its `route` configuration, which `fileRoutes` spreads.
      const config = projected.source.config;
      if (config === null) continue;
      path = config.path;
      route = freeze({
        at: config,
        call: Object.freeze([]),
        routePath: row.kind === "file-route" ? row.routePath : null,
        preload: row.preload,
      });
    } else {
      if (row.kind !== "route") continue;
      path = (projected as Extract<typeof projected, { readonly modulePath: string }>).modulePath;
      route = freeze({
        at: row.at,
        call: row.call,
        routePath: row.routePath,
        preload: row.preload,
      });
    }
    const key = targetIdentity(row.preload.target);
    if (key === undefined) continue;
    const bucket = byTarget.get(key);
    if (bucket === undefined) byTarget.set(key, [{ path, route }]);
    else bucket.push({ path, route });
  }
  return byTarget;
}

function refuseRouterQueryAuthority(census: QueryCensusContext): void {
  for (const path of census.paths) {
    const violation = census.view.violations(path)[0];
    if (violation !== undefined) {
      throw new NativeRouterQueryAuthorityError(
        violation.reason,
        census.locate(path, violation.occurrence),
      );
    }
  }
}

/** The NF occurrence a source use names, joined to its exact source-use provenance row. */
function exactOccurrence(
  census: QueryCensusContext,
  path: string,
  viewOccurrence: readonly number[],
  role: "call" | "value",
  location: NativeSourceLocation,
): ExactNativeCompileOccurrence {
  const file = census.exactFile(path, location);
  // The view keys an optional call (`todos?.(x)`) by its chain; its call row is the last segment's.
  const chain = role === "call" ? nodeAtPath(file.nf, viewOccurrence) : undefined;
  const occurrence =
    chain !== undefined && OptionalChain.is(chain)
      ? [...viewOccurrence, OptionalChain.segmentCount(chain)]
      : viewOccurrence;
  const occurrencePath = occurrencePathOf(occurrence);
  const rows = sourceUseRowsV1(file)!.filter(
    (row) => row.role === role && row.occurrencePath === occurrencePath,
  );
  if (rows.length !== 1) refuseSource(rows.length === 0 ? "lost-reference" : "ambiguous", location);
  if (occurrence.length === 0) refuseSource("lost-reference", location);
  const node = nodeAtPath(file.nf, occurrence);
  const declaration = nodeAtPath(file.nf, occurrence.slice(0, 1));
  if (node === undefined || declaration === undefined) refuseSource("lost-reference", location);
  return {
    file,
    row: rows[0]!,
    absolute: Object.freeze([...occurrence]),
    node,
    declaration,
    declarationPath: `root.${occurrence[0]!}`,
  };
}

/** Every Router `query(...)` call of the project, by module path then document order. */
function queryCalls(census: QueryCensusContext): QueryCallSite[] {
  const calls: QueryCallSite[] = [];
  for (const path of census.paths) {
    const sites = census.view
      .calls(path)
      .filter((call) => call.native?.kind === "query")
      .sort((left, right) => compareOccurrences(left.occurrence, right.occurrence));
    for (const call of sites) {
      if (call.native?.kind !== "query") continue;
      // The call's reads include its source's module and its key's `const` chain.
      census.reads.row(path, call);
      calls.push(
        freeze({
          path,
          call,
          queryKey: call.native.queryKey,
          location: census.locate(path, call.occurrence),
        }),
      );
    }
  }
  return calls;
}
function admittedKey(site: QueryCallSite): string {
  if (site.queryKey.kind === "dynamic") refuseKey("dynamic-key", site.location);
  const value = site.queryKey.value;
  if (value.length === 0) refuseKey("empty-key", site.location, { routerKey: value });
  if (value.includes("~karst~")) refuseKey("reserved-key", site.location, { routerKey: value });
  return value;
}
function sourceArgument(census: QueryCensusContext, site: QueryCallSite): NativeArgumentSiteV1 {
  const rows = census.view
    .argumentSites(site.path)
    .filter(
      (row) =>
        row.role === "server-callable" &&
        row.index === 0 &&
        compareOccurrences(row.call, site.call.occurrence) === 0,
    );
  if (rows.length !== 1)
    refuseSource(
      rows.length === 0 ? "dynamic-source" : "ambiguous",
      site.location,
      routerKeyHint(site),
    );
  return rows[0]!;
}
function querySource(
  census: QueryCensusContext,
  argument: NativeArgumentSiteV1,
  location: NativeSourceLocation,
): {
  readonly reference: NativeServerReferenceRecord;
  readonly operation: ServerOperationArtifactRow;
} {
  const authorities = census.authoritiesFor(argument.target);
  if (authorities.length !== 1)
    refuseSource(authorities.length === 0 ? "lost-reference" : "ambiguous", location);
  const authority = authorities[0]!;
  const sourcePath = nativeOccurrenceIndices(authority.nfOccurrencePath);
  const sourceReferences = census.referencesOf(authority.serverReferenceId);
  const modulePath = sourceReferences[0]!.modulePath;
  const sourceFile = census.exactFile(modulePath, location);
  const sourceNode = sourcePath === null ? undefined : nodeAtPath(sourceFile.nf, sourcePath);
  if (
    sourceNode === undefined ||
    (!InlineServerCallableDecl.is(sourceNode) &&
      !InlineServerFunction.is(sourceNode) &&
      !isServerTierFunction(sourceNode) &&
      serverModuleExportCallable(sourceNode) === undefined)
  )
    refuseSource("lost-reference", location);
  const references = sourceReferences.filter(
    (row) =>
      row.transport === "query" &&
      row.modulePath === modulePath &&
      row.declarationId === sourceNode.id,
  );
  if (references.length !== 1)
    refuseSource(references.length === 0 ? "lost-reference" : "ambiguous", location);
  const reference = references[0]!;
  const operations = census
    .operationsOf(reference.callableId)
    .filter(
      (row) =>
        row.declarationId === reference.declarationId &&
        row.operationVersion === reference.callableVersion,
    );
  if (operations.length !== 1)
    refuseSource(operations.length === 0 ? "lost-reference" : "ambiguous", location);
  const operation = operations[0]!;
  if (
    operation.contract.callableId !== reference.callableId ||
    operation.contract.version !== reference.callableVersion
  )
    refuseSource("lost-reference", location);
  // Off mode states no write fact: a write in a query refuses at run time.
  if (
    census.input.effectsAnalysis &&
    (operation.contract.effects.direct.some(writeShapedEffectV1) ||
      operation.contract.effects.transitive.some(writeShapedEffectV1))
  ) {
    const { target } = argument;
    // A declaration names the function; a site or a node inside a declaration is an inline one.
    refuseSource(
      "effectful",
      location,
      target.kind === "decl" && target.within.length === 0
        ? { subject: target.key.localName }
        : target.kind === "decl" || target.kind === "site"
          ? { subject: null }
          : undefined,
    );
  }
  return { reference, operation };
}

/**
 * A query declaration inside a component: the component, the declaration's NF path (which locates
 * it), and its path inside the component's statement (which identifies it, as a Router action's
 * does, so an edit elsewhere in the module that moves the component keeps the query's identity).
 */
interface NestedQueryPlace {
  readonly component: string;
  readonly occurrencePath: string;
  readonly within: string;
}

/**
 * The `RouterServerQueryDecl` whose whole value is `site`'s call, at module scope or as a direct
 * statement of a component body, or null for a query the managed census does not own (a client
 * query, or a `query(...)` call that is not a declaration's value: the authored call supplies
 * Solid's ordinary key/read behavior at evaluation time; a directive source is still projected
 * as a query-transport server reference).
 */
function queryDeclaration(
  census: QueryCensusContext,
  site: QueryCallSite,
): {
  readonly declaration: NormNode;
  readonly exportName: string;
  readonly argument: NativeArgumentSiteV1;
  readonly nested?: NestedQueryPlace;
} | null {
  const file = census.exactFile(site.path, site.location);
  const occurrence = site.call.occurrence;
  const node = nodeAtPath(file.nf, occurrence);
  // A declaration holds its call as a direct child; a call that is a module child has none.
  const declarationAt = occurrence.slice(0, -1);
  if (node === undefined || occurrence.length === 0) refuseSource("lost-reference", site.location);
  if (declarationAt.length === 0) return null;
  const declaration = nodeAtPath(file.nf, declarationAt);
  if (declaration === undefined) refuseSource("lost-reference", site.location);
  const parts = nativeDataDeclarationParts(declaration);
  // CollectionDecl cannot reach here (the call is a router query() call).
  if (!Call.is(node)) refuseSource("unbound-projection", site.location);
  if (parts === null || parts.call !== node) return null;
  if (declaration.kind === "RouterClientQueryDecl") return null;
  if (declaration.kind !== "RouterServerQueryDecl")
    refuseSource("unbound-projection", site.location);
  const names = declarationLocalNames(declaration);
  if (names.length !== 1) refuseSource("ambiguous", site.location);
  const top = nodeAtPath(file.nf, declarationAt.slice(0, 1));
  // Classification places a declaration at module scope or directly in a component body.
  const nested =
    declarationAt.length === 3 &&
    top !== undefined &&
    ComponentDecl.is(top) &&
    declarationAt[1] === ComponentDecl.slots.body;
  if (declarationAt.length !== 1 && !nested) refuseSource("unbound-projection", site.location);
  if (nested) refuseComponentLocalReads(census, site, file.nf);
  return {
    declaration,
    exportName: names[0]!,
    argument: sourceArgument(census, site),
    ...(nested
      ? {
          nested: freeze({
            component: ComponentDecl.name(top as NormNode & { kind: "ComponentDecl" }),
            occurrencePath: occurrencePathOf(declarationAt),
            within: occurrenceKey(declarationAt.slice(1)),
          }),
        }
      : {}),
  };
}

/**
 * A component-scoped declaration is evaluated once per activation and shared by every instance,
 * so its source and key may read only module bindings. A name in the source or key that a
 * component binds (a prop, a signal, any local) refuses KST_ROUTER_QUERY_SOURCE_INVALID `dynamic-source` or KST_ROUTER_QUERY_KEY_INVALID
 * `dynamic-key`. An inline function source is its own scope: a server function's capture of an
 * enclosing client binding already refuses at normalization (KST_SERVER_FUNCTION_INVALID).
 */
function refuseComponentLocalReads(
  census: QueryCensusContext,
  site: QueryCallSite,
  module: NormNode,
): void {
  const call = site.call.occurrence;
  const node = nodeAtPath(module, call) as DeclNode & { kind: "Call" };
  for (const [index, reason] of [
    [0, "dynamic-source"],
    [1, "dynamic-key"],
  ] as const) {
    if (index >= Call.argCount(node)) continue;
    const argument = [...call, Call.argSlot(node, index)];
    const read = componentLocalRead(module as DeclNode, argument);
    if (read === undefined) continue;
    if (reason === "dynamic-source") {
      // The read names the source only when it is the whole argument (`load`, not `props.load`).
      const named = read.length === argument.length ? nodeAtPath(module, read) : undefined;
      refuseSource(reason, census.locate(site.path, read), {
        ...routerKeyHint(site),
        subject: named !== undefined && Ident.is(named) ? Ident.name(named) : undefined,
      });
    }
    refuseKey(reason, census.locate(site.path, read));
  }
}

/** The first name at or below `at`, outside a function literal, that a non-module scope binds. */
function componentLocalRead(
  module: DeclNode,
  at: readonly number[],
): readonly number[] | undefined {
  const node = nodeAtPath(module, at);
  if (
    node === undefined ||
    Arrow.is(node) ||
    FunctionExpr.is(node) ||
    InlineServerFunction.is(node)
  )
    return undefined;
  if (Ident.is(node)) {
    const binding = scopeChainAtV1(module, at).lookup(Ident.name(node));
    return binding !== undefined && binding.scope.length > 0 ? at : undefined;
  }
  let found: readonly number[] | undefined;
  forEachRuntimeChild(node, (_child, index) => {
    found ??= componentLocalRead(module, [...at, index]);
  });
  return found;
}

interface QueryCandidate {
  readonly site: QueryCallSite;
  /** Identity of the query declaration's native target: what a query read's edge names. */
  readonly target: string;
  readonly routerKey: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly record: NativeRouterQueryRecord;
  readonly operation: ServerOperationArtifactRow;
  readonly reference: NativeServerReferenceRecord;
}
async function mintCandidate(
  census: QueryCensusContext,
  site: QueryCallSite,
  declaration: NonNullable<ReturnType<typeof queryDeclaration>>,
): Promise<QueryCandidate> {
  const routerKey = admittedKey(site);
  const { reference, operation } = querySource(census, declaration.argument, site.location);
  const declarationId = declaration.declaration.id;
  const target = targetIdentity(census.view.targetAt(site.path, site.call.occurrence));
  if (target === undefined) refuseSource("lost-reference", site.location);
  const nested = declaration.nested;
  const queryId = await nativeRouterQueryId(
    reference.callableId,
    declarationId,
    routerKey,
    nested === undefined ? undefined : JSON.stringify([site.path, nested.component, nested.within]),
  );
  const version = await candidateQueryVersionV1(
    operation.contract,
    operation.operationVersion,
    census.input.pins,
    routerKey,
  );
  return {
    site,
    target,
    routerKey,
    queryId,
    queryVersion: version,
    operation,
    reference,
    record: freeze({
      queryId,
      queryVersion: version,
      declarationId,
      sourceServerReferenceId: reference.serverReferenceId,
      routerKey,
      modulePath: site.path,
      exportName: declaration.exportName,
      ...(nested === undefined ? {} : { declarationOccurrencePath: nested.occurrencePath }),
    }),
  };
}
/**
 * Two declarations with one source and one Router key mint one `queryVersion`, which the client
 * and SSR correlate by: both would claim one Router cache entry. The later one, in path and
 * offset order, refuses KST_ROUTER_QUERY_KEY_INVALID `duplicate-query` naming the earlier one; the author gives each a
 * distinct Router key or shares one declaration.
 */
function refuseDuplicateQueries(candidates: readonly QueryCandidate[]): void {
  const ordered = [...candidates].sort(
    (left, right) =>
      canonicalBytewiseCompare(left.site.path, right.site.path) ||
      left.site.location.start - right.site.location.start,
  );
  const first = new Map<string, QueryCandidate>();
  for (const candidate of ordered) {
    const other = first.get(candidate.queryVersion);
    if (other === undefined) {
      first.set(candidate.queryVersion, candidate);
      continue;
    }
    refuseKey("duplicate-query", candidate.site.location, {
      routerKey: candidate.routerKey,
      otherPath: other.site.path,
      otherStart: other.site.location.start,
    });
  }
}

interface PendingUseBase {
  readonly source: NativeSourceLocation;
  readonly role: "call" | "value";
  readonly query: QueryCandidate;
  readonly occurrence: ExactNativeCompileOccurrence;
  readonly bindingId: NativeManagedQueryBindingId;
  readonly useSiteId: string;
}
type PendingUse =
  | (PendingUseBase & {
      readonly kind: "component";
      readonly invocation: NativeQueryComputationKind;
    })
  | (PendingUseBase & {
      readonly kind: "route-preload";
      readonly routeOwners: readonly NativeRoutePreloadQueryOwner[];
    });
/**
 * The value use a query read's callee makes: the one reference inside the call naming the query.
 * A `ChainCall` segment's callee is the chain's base and earlier segments, its preceding siblings.
 */
function valueForCall(
  census: QueryCensusContext,
  path: string,
  call: NativeCallV1,
  target: string,
  location: NativeSourceLocation,
): NativeReferenceV1 {
  const module = census.view.moduleAt(path);
  const node = module === undefined ? undefined : nodeAtPath(module, call.occurrence);
  const segment = node !== undefined && ChainCall.is(node) ? call.occurrence.at(-1) : undefined;
  const chain = call.occurrence.slice(0, -1);
  const inside = (occurrence: readonly number[]): boolean =>
    segment === undefined
      ? isPrefix(call.occurrence, occurrence)
      : isPrefix(chain, occurrence) &&
        occurrence.length > chain.length &&
        occurrence[chain.length]! <= segment;
  const rows = census.view
    .references(path)
    .filter((row) => inside(row.occurrence) && targetIdentity(row.value) === target);
  if (rows.length !== 1) refuseSource(rows.length === 0 ? "lost-reference" : "ambiguous", location);
  census.reads.row(path, rows[0]!);
  return rows[0]!;
}
/** The nearest enclosing call to a Solid computation (`createMemo`, ...), else `direct`. */
function managedInvocation(
  census: QueryCensusContext,
  occurrence: ExactNativeCompileOccurrence,
): NativeQueryComputationKind {
  for (let length = occurrence.absolute.length - 1; length > 0; length -= 1) {
    const call = census.callAt(occurrence.file.path, occurrence.absolute.slice(0, length));
    const native = call?.native;
    if (
      native !== null &&
      native !== undefined &&
      native.package === "solid-js" &&
      COMPUTATION_EXPORTS.has(native.export as NativeQueryComputationKind)
    )
      return native.export as NativeQueryComputationKind;
  }
  return "direct";
}
/** The route rows whose `preload` names the function owning the use at `owner` of `path`. */
function routePreloadOwners(
  census: QueryCensusContext,
  path: string,
  owner: readonly number[],
): readonly NativeRoutePreloadQueryOwner[] {
  if (owner.length === 0) return Object.freeze([]);
  const rows = census
    .preloadRoutesFor(census.view.targetAt(path, owner))
    .slice()
    .sort(
      (left, right) =>
        canonicalBytewiseCompare(left.route.at.path, right.route.at.path) ||
        compareOccurrences(left.route.at.occurrence, right.route.at.occurrence) ||
        canonicalBytewiseCompare(left.path, right.path) ||
        compareOccurrences(left.route.call, right.route.call),
    );
  return Object.freeze(
    rows.map(({ path: modulePath, route }) =>
      freeze({
        modulePath,
        call: Object.freeze([...route.call]),
        route: freeze({ path: route.at.path, occurrence: Object.freeze([...route.at.occurrence]) }),
        routePath: route.routePath,
        preloadSite: freeze({
          path: route.preload!.site.path,
          occurrence: Object.freeze([...route.preload!.site.occurrence]),
        }),
        preloadTarget: route.preload!.target!,
      }),
    ),
  );
}
function bindingId(
  census: QueryCensusContext,
  path: string,
  value: NativeReferenceV1,
  query: QueryCandidate,
  location: NativeSourceLocation,
): NativeManagedQueryBindingId {
  // A component local is read only inside its component, so in its own module.
  if (query.record.declarationOccurrencePath !== undefined) {
    if (path !== query.site.path || value.name !== query.record.exportName)
      refuseSource("lost-reference", location);
    return nativeQueryRecordBindingIdV1(query.record);
  }
  if (path === query.site.path) return `module:${query.site.path}#${value.name}`;
  // The client compile prints the import from the routed manifest, so the binding names the
  // manifest row: the authored text and the routed spelling differ through a re-export.
  const bindings = census.fileAt(path)?.imports.filter((row) => row.local === value.name) ?? [];
  if (bindings.length !== 1)
    refuseSource(bindings.length === 0 ? "lost-reference" : "ambiguous", location);
  const binding = bindings[0]!;
  return `import:${encodeURIComponent(binding.specifier)}:${encodeURIComponent(binding.imported)}:${encodeURIComponent(binding.local)}`;
}
/**
 * A use-site id is the read's lexical position, the `(ownerId, occurrence)` read identity: the
 * query, the module and NF occurrence path of the use, its role, and for a component use its
 * computation and binding. The position names one node, so two uses never share an id; a query
 * key or source edit changes `queryId`. The owning declaration's content does not enter it: a text
 * edit elsewhere in the component keeps the id, and with it the client entry's route read table.
 */
async function pendingUse(
  census: QueryCensusContext,
  query: QueryCandidate,
  occurrence: ExactNativeCompileOccurrence,
  role: "call" | "value",
  value: NativeReferenceV1,
  location: NativeSourceLocation,
): Promise<PendingUse> {
  const path = occurrence.file.path;
  const exactBinding = bindingId(census, path, value, query, location);
  if (occurrence.declaration.kind === "ComponentDecl") {
    const invocation = managedInvocation(census, occurrence);
    const useSiteId = await artifactFingerprint(USE_DOMAIN, [
      query.queryId,
      occurrence.file.path,
      occurrence.row.occurrencePath,
      role,
      invocation,
      exactBinding,
    ]);
    return {
      kind: "component",
      source: location,
      role,
      query,
      occurrence,
      invocation,
      bindingId: exactBinding,
      useSiteId,
    };
  }
  const routeOwners = routePreloadOwners(census, path, value.owner);
  if (routeOwners.length === 0) refuseSource("lost-reference", location);
  const useSiteId = await artifactFingerprint(ROUTE_PRELOAD_USE_DOMAIN, [
    query.queryId,
    occurrence.file.path,
    occurrence.row.occurrencePath,
    role,
    exactBinding,
    encodedContractField(routeOwners, "native route-preload query owners"),
  ]);
  return {
    kind: "route-preload",
    source: location,
    role,
    query,
    occurrence,
    bindingId: exactBinding,
    useSiteId,
    routeOwners,
  };
}
async function collectPendingUses(
  census: QueryCensusContext,
  queriesByTarget: ReadonlyMap<string, QueryCandidate>,
  declaredQueryTargets: ReadonlySet<string>,
): Promise<PendingUse[]> {
  const uses: PendingUse[] = [];
  const occupiedValues = new Set<string>();
  for (const path of census.paths) {
    await collectCallUses(
      census,
      path,
      queriesByTarget,
      declaredQueryTargets,
      occupiedValues,
      uses,
    );
  }
  for (const path of census.paths) {
    await collectValueUses(census, path, queriesByTarget, occupiedValues, uses);
  }
  return uses;
}

/** The pending uses of module `path` alone: its query reads, then its other value uses. */
async function collectModulePendingUses(
  census: QueryCensusContext,
  path: string,
  queriesByTarget: ReadonlyMap<string, QueryCandidate>,
  declaredQueryTargets: ReadonlySet<string>,
): Promise<PendingUse[]> {
  const uses: PendingUse[] = [];
  const occupiedValues = new Set<string>();
  await collectCallUses(census, path, queriesByTarget, declaredQueryTargets, occupiedValues, uses);
  await collectValueUses(census, path, queriesByTarget, occupiedValues, uses);
  return uses;
}

async function collectCallUses(
  census: QueryCensusContext,
  path: string,
  queriesByTarget: ReadonlyMap<string, QueryCandidate>,
  declaredQueryTargets: ReadonlySet<string>,
  occupiedValues: Set<string>,
  uses: PendingUse[],
): Promise<void> {
  for (const call of census.view.calls(path)) {
    if (call.edge?.kind !== "query-read") continue;
    census.reads.row(path, call);
    const location = census.locate(path, call.occurrence);
    const target = targetIdentity(call.edge.target);
    const query = target === undefined ? undefined : queriesByTarget.get(target);
    if (query === undefined) {
      if (target !== undefined && declaredQueryTargets.has(target)) continue;
      refuseSource("lost-reference", location);
    }
    const value = valueForCall(census, path, call, query.target, location);
    occupiedValues.add(`${path}\0${occurrenceKey(value.occurrence)}`);
    const occurrence = exactOccurrence(census, path, call.occurrence, "call", location);
    uses.push(await pendingUse(census, query, occurrence, "call", value, location));
  }
}

async function collectValueUses(
  census: QueryCensusContext,
  path: string,
  queriesByTarget: ReadonlyMap<string, QueryCandidate>,
  occupiedValues: ReadonlySet<string>,
  uses: PendingUse[],
): Promise<void> {
  for (const value of census.view.references(path)) {
    if (occupiedValues.has(`${path}\0${occurrenceKey(value.occurrence)}`)) continue;
    const target = targetIdentity(value.value);
    const query = target === undefined ? undefined : queriesByTarget.get(target);
    if (query === undefined) continue;
    census.reads.row(path, value);
    const location = census.locate(path, value.occurrence);
    const occurrence = exactOccurrence(census, path, value.occurrence, "value", location);
    if (managedInvocation(census, occurrence) === "direct") continue;
    const relative = occurrence.absolute.slice(1);
    const parent =
      relative.length === 0 ? undefined : nodeAtPath(occurrence.declaration, relative.slice(0, -1));
    const index = relative.at(-1);
    // CollectionDecl cannot reach here (its two operands are literals, never a query value).
    const args =
      parent === undefined
        ? undefined
        : Call.is(parent)
          ? Call.args(parent)
          : ChainCall.is(parent)
            ? ChainCall.args(parent)
            : undefined;
    const operand =
      index === undefined || parent === undefined || index >= childCount(parent)
        ? undefined
        : childAt(parent, index);
    if (
      args === undefined ||
      operand === undefined ||
      !args.some((argument) => argument === operand)
    )
      continue;
    uses.push(await pendingUse(census, query, occurrence, "value", value, location));
  }
}

/**
 * Server code reads a Router query only for its keys. The interpreted server evaluates a query
 * declaration to its key-only value, but a compiled server module retains the Router's callable
 * query, which would run its source under an envelope that lacks the source's reads. So a
 * reference to a query declaration from server code, other than `q.key` or a call `q.keyFor(...)`
 * (also through `?.`), refuses KST_ROUTER_QUERY_SOURCE_INVALID `lost-reference` at the reference: passing it to a helper,
 * `q.call(...)`, `[q][0](...)`, an alias. Server code is every `"use server"` module and server
 * function, and every top-level declaration it references, transitively; components and Router
 * declarations are not server code, so client and SSR uses are unaffected.
 */
function refuseServerQueryValues(
  census: QueryCensusContext,
  queryTargets: ReadonlySet<string>,
): void {
  if (queryTargets.size === 0) return;
  const { view } = census;
  const seen = new Set<string>();
  const pending: (readonly [string, readonly number[]])[] = [];
  const reach = (path: string, region: readonly number[]): void => {
    const key = `${path}\0${occurrenceKey(region)}`;
    if (seen.has(key)) return;
    seen.add(key);
    pending.push([path, region]);
  };
  for (const path of census.paths) {
    if (view.directives(path).some((row) => row.placement === "module")) reach(path, []);
    for (const row of view.serverFunctions(path)) reach(path, row.occurrence);
  }
  while (pending.length > 0) {
    const [path, region] = pending.pop()!;
    const module = view.moduleAt(path);
    if (module === undefined) continue;
    census.reads.module(path);
    for (const reference of view.references(path)) {
      if (!isPrefix(region, reference.occurrence)) continue;
      const target = targetIdentity(reference.value);
      if (reference.value.kind === "decl") census.reads.row(path, reference);
      if (target !== undefined && queryTargets.has(target)) {
        if (!isQueryKeyRead(module, reference.occurrence)) {
          refuseSource("lost-reference", census.locate(path, reference.occurrence), {
            serverValue: true,
          });
        }
        continue;
      }
      if (reference.value.kind !== "decl") continue;
      const { modulePath, localName } = reference.value.key;
      const declaring = view.moduleAt(modulePath);
      const statements =
        declaring !== undefined && Module.is(declaring) ? Module.statements(declaring) : [];
      const index = statements.findIndex((statement) =>
        declarationLocalNames(statement).includes(localName),
      );
      const statement = statements[index];
      if (
        statement === undefined ||
        ComponentDecl.is(statement) ||
        ImportDecl.is(statement) ||
        nativeDataDeclarationParts(statement) !== null
      )
        continue;
      reach(modulePath, [index]);
    }
  }
}

/** `q.key`, `q.keyFor(...)`, `q?.key` or `q?.keyFor(...)` with `q` the reference at `occurrence`. */
function isQueryKeyRead(module: NormNode, occurrence: readonly number[]): boolean {
  if (occurrence.at(-1) !== 0) return false;
  const parent = nodeAtPath(module, occurrence.slice(0, -1));
  if (parent === undefined) return false;
  if (Member.is(parent)) {
    if (Member.name(parent) === "key") return true;
    const call = nodeAtPath(module, occurrence.slice(0, -2));
    return (
      Member.name(parent) === "keyFor" &&
      call !== undefined &&
      Call.is(call) &&
      occurrence.at(-2) === Call.slots.callee
    );
  }
  if (!OptionalChain.is(parent) || OptionalChain.segmentCount(parent) === 0) return false;
  const member = OptionalChain.segment(parent, 0);
  if (!ChainMember.is(member)) return false;
  if (ChainMember.name(member) === "key") return true;
  return (
    ChainMember.name(member) === "keyFor" &&
    OptionalChain.segmentCount(parent) > 1 &&
    ChainCall.is(OptionalChain.segment(parent, 1))
  );
}

interface PrintedQueryUses {
  readonly componentUses: readonly NativeQueryUseSite[];
  readonly routePreloadUses: readonly NativeRoutePreloadQueryUseSite[];
}

/**
 * The use records of a declaration's print are a function of the declaration's content, its
 * module path, each marker's use-site id, role and path below the declaration, and the project
 * path set. The path set enters only through `relativeSpecifier`'s twin test, which no path
 * passes when the set holds no `.ts`/`.tsx` twin. Normalization issues new nodes on every
 * derivation, so records are kept by module path, content id and markers, for an issued node
 * printed against a twin-free path set; any other print runs on every call. Least recently used
 * first out.
 */
const USE_RECORD_LIMIT = 4096;
const USE_RECORDS = new Map<string, readonly PrintedAuthoredUseRecord[]>();
let useRecordPrints = 0;

/** Declarations printed for use records since load; tests read it to observe reuse. */
export function nativeRouterQueryUsePrintCountForTesting(): number {
  return useRecordPrints;
}

function hasModuleTwin(files: readonly NormFile[], knownPaths: ProjectPathLookup): boolean {
  return files.some((file) => file.path.endsWith(".ts") && knownPaths.has(`${file.path}x`));
}

function printedUseRecords(
  declaration: NormNode,
  markers: readonly PrintedAuthoredUseMarker[],
  modulePath: string,
  knownPaths: ProjectPathLookup,
  twinFree: boolean,
): readonly PrintedAuthoredUseRecord[] {
  const key =
    twinFree && isIssuedContentAddressedNode(declaration)
      ? `${modulePath}\0${declaration.id}\0${JSON.stringify(
          markers.map((marker) => [marker.useSiteId, marker.role, marker.nfOccurrencePath]),
        )}`
      : undefined;
  const recalled = key === undefined ? undefined : USE_RECORDS.get(key);
  if (key !== undefined && recalled !== undefined) {
    USE_RECORDS.delete(key);
    USE_RECORDS.set(key, recalled);
    return recalled;
  }
  useRecordPrints += 1;
  const records = printTopLevelDeclWithSites(declaration, markers, {
    modulePath,
    knownPaths,
  }).authoredUseRecords;
  if (key !== undefined) {
    USE_RECORDS.set(key, records);
    if (USE_RECORDS.size > USE_RECORD_LIMIT) USE_RECORDS.delete(USE_RECORDS.keys().next().value!);
  }
  return records;
}

function printUses(
  pending: readonly PendingUse[],
  files: readonly NormFile[],
  knownPaths: ProjectPathLookup = projectPathSet(files),
  twinFree = !hasModuleTwin(files, knownPaths),
): PrintedQueryUses {
  const byDeclaration = new Map<NormNode, PendingUse[]>();
  for (const use of pending) {
    const bucket = byDeclaration.get(use.occurrence.declaration) ?? [];
    bucket.push(use);
    byDeclaration.set(use.occurrence.declaration, bucket);
  }
  const componentUses: NativeQueryUseSite[] = [];
  const routePreloadUses: NativeRoutePreloadQueryUseSite[] = [];
  for (const [declaration, uses] of byDeclaration) {
    const markers = uses.map((use) =>
      authoredUseMarkerForDeclaration(
        use.useSiteId,
        use.occurrence.row,
        use.occurrence.file,
        declaration,
        use.occurrence.declarationPath,
      ),
    );
    // One declaration lives in one file; its `import("…")` types spell from that file.
    const printed = printedUseRecords(
      declaration,
      markers,
      uses[0]!.occurrence.file.path,
      knownPaths,
      twinFree,
    );
    if (printed.length !== uses.length) refuseSource("lost-reference", uses[0]!.source);
    const records = new Map(printed.map((record) => [record.useSiteId, record]));
    for (const use of uses) {
      const record = records.get(use.useSiteId);
      if (record === undefined || record.role !== use.role)
        refuseSource("lost-reference", use.source);
      const common = {
        bindingId: use.bindingId,
        queryId: use.query.queryId,
        queryVersion: use.query.queryVersion,
        sourceServerReferenceId: use.query.record.sourceServerReferenceId,
        contract: freeze({
          arguments: use.query.operation.contract.args,
          result: use.query.operation.contract.result,
        }),
        sourceUse: freeze({ ...use.occurrence.row }),
        printed: record,
      };
      if (use.kind === "component") {
        const owner = use.occurrence.declaration;
        if (!ComponentDecl.is(owner)) refuseSource("lost-reference", use.source);
        componentUses.push(
          freeze({
            queryUseSiteId: use.useSiteId,
            ownerSlot: `${use.occurrence.file.path}#${ComponentDecl.name(owner)}` as SlotId,
            ...common,
            invocation: use.invocation,
          }),
        );
      } else {
        routePreloadUses.push(
          freeze({
            queryUseSiteId: use.useSiteId,
            ...common,
            routeOwners: use.routeOwners,
          }),
        );
      }
    }
  }
  return sortedPrintedUsesV1(componentUses, routePreloadUses);
}

function sortedPrintedUsesV1(
  componentUses: NativeQueryUseSite[],
  routePreloadUses: NativeRoutePreloadQueryUseSite[],
): PrintedQueryUses {
  return freeze({
    componentUses: Object.freeze(
      componentUses.sort(
        (left, right) =>
          canonicalBytewiseCompare(left.ownerSlot, right.ownerSlot) ||
          left.printed.startLine - right.printed.startLine ||
          left.printed.startColumn - right.printed.startColumn ||
          canonicalBytewiseCompare(left.queryUseSiteId, right.queryUseSiteId),
      ),
    ),
    routePreloadUses: Object.freeze(
      routePreloadUses.sort(
        (left, right) =>
          canonicalBytewiseCompare(left.sourceUse.path, right.sourceUse.path) ||
          left.sourceUse.start - right.sourceUse.start ||
          canonicalBytewiseCompare(left.queryUseSiteId, right.queryUseSiteId),
      ),
    ),
  });
}

/** One module's printed query uses, and the modules their derivation read (witness reads). */
interface QueryCensusPartV1 {
  readonly uses: PrintedQueryUses;
  readonly reads: readonly string[];
  readonly source: string | undefined;
}

const QUERY_CENSUS_PART = "query-census";

/**
 * The printed uses of every project module, each a server-analysis part reused while its key
 * holds: the module's NF id and authored text, the NF ids of the modules its resolved rows read
 * (`view.reads`), the query declarations it can name (every candidate's record, target and
 * contract, and the declared query targets), the route rows naming preload functions, and the
 * project path set its prints spell against. A reused part records its witness reads again.
 * Only the modules whose parts do not hold are collected; a refusal derives the whole roster.
 */
async function printedUsesByPartsV1(
  census: QueryCensusContext,
  candidates: readonly QueryCandidate[],
  declaredQueryTargets: ReadonlySet<string>,
  frame: ServerAnalysisFrameV1,
  sources: ProjectSource,
): Promise<PrintedQueryUses> {
  const files = census.input.project.files;
  const knownPaths = projectPathSet(files);
  const twinFree = !hasModuleTwin(files, knownPaths);
  const key = hashCanonicalId(
    "query-census-part:",
    new TextEncoder().encode(
      JSON.stringify([
        candidates
          .map((row) => [
            row.target,
            row.site.path,
            row.record,
            row.operation.contract.args,
            row.operation.contract.result,
          ])
          .sort((left, right) => canonicalBytewiseCompare(left[0] as string, right[0] as string)),
        [...declaredQueryTargets].sort(canonicalBytewiseCompare),
        [...preloadRouteTableV1(census.routes)].sort(([left], [right]) =>
          canonicalBytewiseCompare(left, right),
        ),
        census.paths,
        twinFree,
      ]),
    ),
  );
  const byTarget = new Map(candidates.map((row) => [row.target, row]));
  const byQueryId = new Map(candidates.map((row) => [row.queryId, row]));
  const withContractOf = <T extends NativeQueryUseSite | NativeRoutePreloadQueryUseSite>(
    use: T,
  ): T => {
    const contract = byQueryId.get(use.queryId)?.operation.contract;
    if (contract === undefined) throw new TypeError("a retained query use lost its query");
    return contract.args === use.contract.arguments && contract.result === use.contract.result
      ? use
      : freeze({ ...use, contract: freeze({ arguments: contract.args, result: contract.result }) });
  };
  const sourceOf = new Map(sources.map((file) => [file.path, file.source] as const));
  const componentUses: NativeQueryUseSite[] = [];
  const routePreloadUses: NativeRoutePreloadQueryUseSite[] = [];
  const derived: (readonly [string, QueryCensusPartV1])[] = [];
  for (const path of census.paths) {
    const retained = frame.reuse<QueryCensusPartV1>(path, QUERY_CENSUS_PART, key);
    if (retained !== undefined && retained.source === sourceOf.get(path)) {
      for (const read of retained.reads) census.reads.module(read);
      // A use names its query's contract by the operation's own objects, as derivation does.
      componentUses.push(...retained.uses.componentUses.map((use) => withContractOf(use)));
      routePreloadUses.push(...retained.uses.routePreloadUses.map((use) => withContractOf(use)));
      continue;
    }
    const recorded = await census.reads.record(async () =>
      printUses(
        await collectModulePendingUses(census, path, byTarget, declaredQueryTargets),
        files,
        knownPaths,
        twinFree,
      ),
    );
    const part: QueryCensusPartV1 = freeze({
      uses: recorded.value,
      reads: recorded.reads,
      source: sourceOf.get(path),
    });
    derived.push([path, part]);
    componentUses.push(...part.uses.componentUses);
    routePreloadUses.push(...part.uses.routePreloadUses);
  }
  // Retained only once every part derived.
  for (const [path, part] of derived) {
    frame.retain(path, QUERY_CENSUS_PART, key, {
      value: part,
      reads: census.view.reads(path),
      bytes: 128 + 512 * (part.uses.componentUses.length + part.uses.routePreloadUses.length),
      auxiliary: true,
    });
  }
  workCount(
    "service.server-analysis.query-census.modules.reused",
    census.paths.length - derived.length,
  );
  workCount("service.server-analysis.query-census.modules.rederived", derived.length);
  return sortedPrintedUsesV1(componentUses, routePreloadUses);
}

interface NativeRouterQueryProjection {
  readonly census: NativeRouterQueryCensus;
  readonly routePreloadUses: readonly NativeRoutePreloadQueryUseSite[];
}

/** Produce the managed census plus the exact, still-unclassified route carriers. */
async function deriveNativeRouterQueryProjection(
  input: DeriveNativeRouterQueryCensusInput,
  reads: WitnessReadSetV1,
  parts?: Readonly<{ frame: ServerAnalysisFrameV1; sources: ProjectSource }>,
): Promise<NativeRouterQueryProjection> {
  const census = queryCensusContext(input, reads);
  const candidates: QueryCandidate[] = [];
  const calls = queryCalls(census);
  for (const site of calls) {
    const declaration = queryDeclaration(census, site);
    if (declaration !== null) candidates.push(await mintCandidate(census, site, declaration));
  }
  if (candidates.length > 0) refuseRouterQueryAuthority(census);
  refuseDuplicateQueries(candidates);
  const byTarget = new Map(candidates.map((row) => [row.target, row]));
  const declaredQueryTargets = new Set(
    calls.flatMap((site) => {
      const target = targetIdentity(census.view.targetAt(site.path, site.call.occurrence));
      return target === undefined ? [] : [target];
    }),
  );
  refuseServerQueryValues(census, declaredQueryTargets);
  const wholeUses = async (): Promise<PrintedQueryUses> =>
    printUses(
      await collectPendingUses(census, byTarget, declaredQueryTargets),
      input.project.files,
    );
  const printedUses =
    parts === undefined
      ? await wholeUses()
      : await printedUsesByPartsV1(
          census,
          candidates,
          declaredQueryTargets,
          parts.frame,
          parts.sources,
        ).catch(censusPartsFallbackV1(wholeUses));
  const uses = printedUses.componentUses;
  const queries = Object.freeze(
    candidates
      .map((row) => row.record)
      .sort((left, right) => canonicalBytewiseCompare(left.queryId, right.queryId)),
  );
  const sources = Object.freeze(
    [
      ...new Map(
        candidates.map(({ reference }) => [
          reference.serverReferenceId,
          freeze({
            serverReferenceId: reference.serverReferenceId,
            modulePath: reference.modulePath,
            exportName: reference.exportName,
          }),
        ]),
      ).values(),
    ].sort((left, right) =>
      canonicalBytewiseCompare(left.serverReferenceId, right.serverReferenceId),
    ),
  );
  const bindingRows = new Map<
    string,
    { bindingId: NativeManagedQueryBindingId; queryId: string; references: string[] }
  >();
  for (const candidate of candidates) {
    const bindingId = nativeQueryRecordBindingIdV1(candidate.record);
    if (bindingRows.has(bindingId)) refuseSource("ambiguous", candidate.site.location);
    bindingRows.set(bindingId, {
      bindingId,
      queryId: candidate.queryId,
      references: [],
    });
  }
  for (const use of uses) {
    const existing = bindingRows.get(use.bindingId);
    if (existing !== undefined) {
      if (existing.queryId !== use.queryId) refuseSource("ambiguous", use.sourceUse);
      existing.references.push(use.queryUseSiteId);
    } else {
      bindingRows.set(use.bindingId, {
        bindingId: use.bindingId,
        queryId: use.queryId,
        references: [use.queryUseSiteId],
      });
    }
  }
  const bindings = Object.freeze(
    [...bindingRows.values()]
      .sort((left, right) => canonicalBytewiseCompare(left.bindingId, right.bindingId))
      .map((row) =>
        freeze({
          bindingId: row.bindingId,
          queryId: row.queryId,
          references: Object.freeze([...row.references].sort(canonicalBytewiseCompare)),
        }),
      ),
  );
  const derived = deepFrozenCensusV1(
    freeze({ queries, sources, bindings, uses }),
    candidates.map((row) => row.operation.contract),
  );
  return freeze({
    census: parts === undefined ? derived : keptQueryCensusV1(parts.frame, derived),
    routePreloadUses: printedUses.routePreloadUses,
  });
}

const QUERY_CENSUS_SHARED = "native-router-query-census";

/**
 * `census`, or the equal census the frame's retention derived last: a census equal to its
 * predecessor's is handed on by reference, so a reader that keys on the census object (the carrier
 * key's admitted read plans, `claimPartitionNativeInputsV1`) keeps its result, and the later
 * equality checks of producer rows (the Router tree, the data operations) end at that object.
 */
function keptQueryCensusV1(
  frame: ServerAnalysisFrameV1,
  census: NativeRouterQueryCensus,
): NativeRouterQueryCensus {
  const prior = frame.shared<NativeRouterQueryCensus>(QUERY_CENSUS_SHARED);
  const kept = prior !== undefined && sameValueV1(prior, census) ? prior : census;
  workCount(`service.server-analysis.query-census.${kept === prior ? "kept" : "derived"}`);
  frame.share(
    QUERY_CENSUS_SHARED,
    kept,
    1024 + 256 * (kept.queries.length + kept.bindings.length + kept.uses.length),
  );
  return kept;
}

/** Produce only the client-managed query census. Route carriers stay witness-only. */
export async function deriveNativeRouterQueryCensus(
  input: DeriveNativeRouterQueryCensusInput,
): Promise<NativeRouterQueryCensus> {
  return (await deriveNativeRouterQueryProjection(input, new WitnessReadSetV1(input.project)))
    .census;
}

/** Plain objects and arrays found frozen all the way down, and censuses built so. */
const DEEP_FROZEN = new WeakSet<object>();

/**
 * Whether `value` is a primitive, or a frozen plain object or array whose every own property is
 * deeply frozen: no one can change it, so a projection may hold it as it is.
 */
export function deepFrozenV1(value: unknown): boolean {
  return frozenThroughoutV1(value, DEEP_FROZEN);
}

/** `deepFrozenV1`, trusting and recording the objects in `known`; without it, a full walk. */
function frozenThroughoutV1(value: unknown, known: WeakSet<object> | undefined): boolean {
  if (value === null || typeof value !== "object") return typeof value !== "function";
  if (known?.has(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  if (!Object.isFrozen(value) || (prototype !== Object.prototype && prototype !== Array.prototype))
    return false;
  for (const key of Reflect.ownKeys(value)) {
    // An accessor can answer differently on each read.
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!("value" in descriptor) || !frozenThroughoutV1(descriptor.value, known)) return false;
  }
  known?.add(value);
  return true;
}

/**
 * Package-private: `census` as its producer hands it on, recorded as deeply frozen without a walk
 * when every operation contract its rows name is (`contracts`). The producer builds every other
 * row frozen from strings, numbers and the printer's frozen use records, so `deepFrozenV1` then
 * answers at the root. Under `KARST_REUSE_ASSERT` the census is walked in full first, trusting no
 * record, and a census that is not frozen throughout throws.
 */
export function deepFrozenCensusV1(
  census: NativeRouterQueryCensus,
  contracts: readonly object[],
): NativeRouterQueryCensus {
  if (!contracts.every(deepFrozenV1)) return census;
  if (reuseAssertEnabled() && !frozenThroughoutV1(census, undefined)) {
    throw new Error("a produced query census is not deeply frozen (KARST_REUSE_ASSERT)");
  }
  DEEP_FROZEN.add(census);
  return census;
}

/** `value` as an immutable projection: itself when deeply frozen, otherwise a frozen copy. */
function immutableProjectionCopy<T>(value: T): T {
  if (deepFrozenV1(value)) return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map((entry) => immutableProjectionCopy(entry))) as T;
  }
  if (value !== null && typeof value === "object") {
    const copy: Record<PropertyKey, unknown> = {};
    for (const key of Reflect.ownKeys(value)) {
      copy[key] = immutableProjectionCopy((value as Record<PropertyKey, unknown>)[key]);
    }
    return Object.freeze(copy) as T;
  }
  return value;
}

/**
 * The witness's own frozen copy of project source. A list that is already frozen, with frozen
 * files, is kept as is, so analyses keyed by that list are shared with the caller that made it.
 */
export function nativeWitnessSourcesV1(sources: ProjectSource): ProjectSource {
  return Object.isFrozen(sources) && sources.every((file) => Object.isFrozen(file))
    ? sources
    : immutableProjectionCopy(sources);
}

/** A read module's correspondence entry, kept per NF node with the path and imports it digests. */
interface CorrespondenceEntryV1 {
  readonly path: string;
  readonly imports: NormFile["imports"];
  readonly digest: string;
}
const CORRESPONDENCE_ENTRIES = new WeakMap<NormNode, CorrespondenceEntryV1>();

function sameImportRowsV1(left: NormFile["imports"], right: NormFile["imports"]): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every(
        (row, index) =>
          row.local === right[index]!.local &&
          row.imported === right[index]!.imported &&
          row.specifier === right[index]!.specifier,
      ))
  );
}

/** The kept digest of one read module (`correspondenceEntryV1`), when its inputs are unchanged. */
function keptCorrespondenceEntryV1(path: string, file: NormFile): string | undefined {
  const kept = CORRESPONDENCE_ENTRIES.get(file.nf);
  return kept !== undefined && kept.path === path && sameImportRowsV1(kept.imports, file.imports)
    ? kept.digest
    : undefined;
}

/** The digest of one read module's path, NF id and imports (local, imported, specifier). */
async function correspondenceEntryV1(path: string, file: NormFile): Promise<string> {
  const digest = await artifactFingerprint(COMPILE_PROJECT_ENTRY_DOMAIN, [
    encodedContractField(
      {
        path,
        nfId: file.nf.id,
        imports: file.imports.map(({ local, imported, specifier }) => ({
          local,
          imported,
          specifier,
        })),
      },
      "native query compile project file",
    ),
  ]);
  CORRESPONDENCE_ENTRIES.set(file.nf, { path, imports: file.imports, digest });
  return digest;
}

/**
 * The read modules of `project`: each read path's entry (`correspondenceEntryV1`: its NF id and
 * imports), and the class degradations of those modules. A read path `project` lacks refuses
 * KST_COMPILE_WITNESS_INVALID.
 */
const CORRESPONDENCES_LIMIT = 16;
/** Correspondences by their complete input (`readSetCorrespondence`), least recently used first out. */
const CORRESPONDENCES = new Map<string, string>();

async function readSetCorrespondence(
  project: NormProject,
  readPaths: readonly string[],
): Promise<string> {
  const byPath = new Map<string, NormFile>();
  for (const file of project.files) if (!byPath.has(file.path)) byPath.set(file.path, file);
  const files: (readonly [string, string])[] = [];
  for (const path of readPaths) {
    const file = byPath.get(path);
    if (file === undefined) {
      throw new NativeSolidDataCompileWitnessError(
        `read module ${path} is absent from the project`,
        "identity-mismatch",
      );
    }
    files.push([
      path,
      keptCorrespondenceEntryV1(path, file) ?? (await correspondenceEntryV1(path, file)),
    ]);
  }
  const read = new Set(readPaths);
  const degrades = project.classDegrades.filter((degrade) => read.has(degrade.path));
  // The witness takes it of two projects and admission takes it again of both: one input (the
  // read modules' entries, and the degradations as the digest encodes them) gives one digest.
  const degradeField = encodedContractField(
    degrades,
    "native query compile project class degradation roster",
  );
  const key = `${files.map(([path, entry]) => `${path}\0${entry}`).join("\n")}\n${degradeField}`;
  const kept = CORRESPONDENCES.get(key);
  if (kept !== undefined) {
    CORRESPONDENCES.delete(key);
    CORRESPONDENCES.set(key, kept);
    return kept;
  }
  const digest = await artifactFingerprint(COMPILE_PROJECT_DOMAIN, [
    encodedContractField(files, "native query compile project files"),
    degradeField,
  ]);
  CORRESPONDENCES.set(key, digest);
  if (CORRESPONDENCES.size > CORRESPONDENCES_LIMIT)
    CORRESPONDENCES.delete(CORRESPONDENCES.keys().next().value!);
  return digest;
}

/**
 * What the witness carries besides the census rows, read as the witness reads it: every
 * server-reference row's module and every query operation's closure contributors (the operation
 * rows are the derivation's own, before the witness copies them); the action census's modules
 * and what their action rows resolved through; and the route projection's modules, which the
 * Router tree derived from the witness reads by occurrence (route calls, anchors, components,
 * preloads, file pages and configurations).
 */
function readCarriedRowsV1(
  reads: WitnessReadSetV1,
  input: DeriveNativeSolidDataCompileWitnessInput,
  sources: ProjectSource,
): void {
  const { view } = input;
  for (const row of input.serverReferences) reads.module(row.modulePath);
  for (const row of input.serverOperations) {
    const contributors = serverOperationContributorPathsV1(row);
    if (contributors === undefined) {
      throw new TypeError("a witness operation row lacks its derivation provenance");
    }
    for (const path of contributors) reads.module(path);
  }
  const actionPaths = nativeRouterActionCensusPathsV1({
    sources,
    view,
    project: input.project,
  });
  const actionModules = new Set(actionPaths);
  for (const path of actionPaths) {
    reads.module(path);
    for (const call of view.calls(path)) {
      if (call.edge?.kind === "action-call" || call.native?.package === "@solidjs/router") {
        reads.row(path, call);
      }
    }
    for (const member of view.actionMembers(path)) reads.target(member.target);
    for (const reference of view.references(path)) {
      const at = nativeTargetPathV1(reference.value);
      if (at !== undefined && actionModules.has(at)) reads.row(path, reference);
    }
  }
  for (const projected of input.routes.rows) {
    if (!("modulePath" in projected)) {
      const { source, row } = projected;
      reads.module(source.file);
      reads.module(source.component?.path);
      reads.module(source.config?.path);
      reads.target(row.component);
      reads.module(row.preload?.site.path);
      reads.target(row.preload?.target);
      continue;
    }
    const { source, modulePath, row } = projected;
    // A route object's component and preload resolve through its module's imports.
    reads.resolution(view, modulePath);
    reads.resolution(view, row.at.path);
    reads.module(source.at.path);
    reads.module(row.parent?.path);
    if (row.kind !== "route") continue;
    reads.target(row.component);
    reads.module(row.preload?.site.path);
    reads.target(row.preload?.target);
    for (const child of row.childRoutes) reads.module(child.path);
  }
}

/** Internal producer. It is intentionally not re-exported by `@karst/authoring`. */
export async function deriveNativeSolidDataCompileWitness(
  input: DeriveNativeSolidDataCompileWitnessInput,
): Promise<NativeSolidDataCompileWitness> {
  const sources = nativeWitnessSourcesV1(input.sources);
  const serverReferences = immutableProjectionCopy(input.serverReferences);
  const serverOperations = immutableProjectionCopy(input.serverOperations);
  const sourceAuthorities = immutableProjectionCopy(input.sourceAuthorities);
  const pins = immutableProjectionCopy(input.pins);
  const reads = new WitnessReadSetV1(input.project);
  let queryProjection: Awaited<ReturnType<typeof deriveNativeRouterQueryProjection>>;
  try {
    queryProjection = await deriveNativeRouterQueryProjection(
      {
        view: input.view,
        project: input.project,
        serverReferences,
        serverOperations,
        sourceAuthorities,
        pins,
        routing: input.routing,
        routes: input.routes,
        effectsAnalysis: input.effectsAnalysis,
      },
      reads,
      input.frame === undefined ? undefined : { frame: input.frame, sources },
    );
  } catch (error) {
    throw positionedNativeQueryRefusalV1(error, sources);
  }
  const actionCensus = await deriveNativeRouterActionCensus(
    {
      sources,
      view: input.view,
      project: input.project,
    },
    input.frame,
  );
  readCarriedRowsV1(reads, input, sources);
  const readPaths = reads.paths();
  const witness = Object.freeze({
    [NATIVE_SOLID_DATA_COMPILE_WITNESS]: true as const,
    readPaths,
    canonicalProjectCorrespondence: await readSetCorrespondence(input.project, readPaths),
    compileProjectCorrespondence: await readSetCorrespondence(input.compileProject, readPaths),
    project: input.project,
    serverReferences,
    serverOperations,
    sourceAuthorities,
    pins,
    census: queryProjection.census,
    routePreloadQueries: queryProjection.routePreloadUses,
    actionRoots: actionCensus.roots,
    actionUses: actionCensus.uses,
    actionEmission: actionCensus.emission,
    routing: input.routing,
    routeProjection: input.routes,
  });
  admittedCompileWitnesses.add(witness);
  viewsByCompileWitness.set(witness, input.view);
  return witness;
}

/** A witness as the restart snapshot stores it: its fields, its mappings, no admission marker. */
export interface StoredNativeSolidDataCompileWitnessV1 {
  readonly fields: Omit<NativeSolidDataCompileWitness, typeof NATIVE_SOLID_DATA_COMPILE_WITNESS>;
  readonly optimisticMappings: readonly OptimisticMappingV1[] | undefined;
  readonly optimisticReadPaths: readonly string[] | undefined;
}

export function storedNativeSolidDataCompileWitnessV1(
  witness: NativeSolidDataCompileWitness,
): StoredNativeSolidDataCompileWitnessV1 {
  const { [NATIVE_SOLID_DATA_COMPILE_WITNESS]: _marker, ...fields } = witness;
  return Object.freeze({
    fields: Object.freeze(fields),
    optimisticMappings: optimisticMappingsByCompileWitness.get(witness),
    optimisticReadPaths: optimisticReadPathsByCompileWitness.get(witness),
  });
}

/**
 * Admit a stored witness over `view`. Its `project`, `routing` and `routeProjection` are the
 * restoring snapshot's own; every emission re-proves its NF ids (`admitNativeSolidDataCompileWitness`).
 */
export function restoreNativeSolidDataCompileWitnessV1(
  stored: StoredNativeSolidDataCompileWitnessV1,
  view: NativeFactsViewV1,
): NativeSolidDataCompileWitness {
  const witness: NativeSolidDataCompileWitness = Object.freeze({
    [NATIVE_SOLID_DATA_COMPILE_WITNESS]: true as const,
    ...stored.fields,
  });
  admittedCompileWitnesses.add(witness);
  viewsByCompileWitness.set(witness, view);
  if (stored.optimisticMappings !== undefined) {
    optimisticMappingsByCompileWitness.set(witness, stored.optimisticMappings);
  }
  if (stored.optimisticReadPaths !== undefined) {
    optimisticReadPathsByCompileWitness.set(witness, stored.optimisticReadPaths);
  }
  return witness;
}

/**
 * `witness`'s rows, admitted over another project: `project` and `compileProject` (with `view`,
 * `routing` and `routes` over them) replace the witness's own, and both correspondences are taken
 * over the witness's read modules in them. Only the server-analysis early cutoff calls it, for a project whose NF differs from
 * the witness's in nothing a census reader reads (`server-analysis-cutoff.ts`).
 */
export async function rebindNativeSolidDataCompileWitnessV1(
  witness: NativeSolidDataCompileWitness,
  input: Readonly<{
    project: NormProject;
    compileProject: NormProject;
    view: NativeFactsViewV1;
    routing: NativeRouteRoutingInputV1;
    routes: NativeRouteProjectionV1;
  }>,
): Promise<NativeSolidDataCompileWitness> {
  if (!admittedCompileWitnesses.has(witness)) {
    throw new NativeSolidDataCompileWitnessError("unadmitted witness");
  }
  const rebound: NativeSolidDataCompileWitness = Object.freeze({
    ...witness,
    canonicalProjectCorrespondence: await readSetCorrespondence(input.project, witness.readPaths),
    compileProjectCorrespondence: await readSetCorrespondence(
      input.compileProject,
      witness.readPaths,
    ),
    project: input.project,
    routing: input.routing,
    routeProjection: input.routes,
  });
  admittedCompileWitnesses.add(rebound);
  viewsByCompileWitness.set(rebound, input.view);
  const mappings = optimisticMappingsByCompileWitness.get(witness);
  if (mappings !== undefined) optimisticMappingsByCompileWitness.set(rebound, mappings);
  const reads = optimisticReadPathsByCompileWitness.get(witness);
  if (reads !== undefined) optimisticReadPathsByCompileWitness.set(rebound, reads);
  return rebound;
}

/** The native-fact view over `witness.project`, shared with the producer that derived the witness. */
export function nativeFactsViewOfCompileWitnessV1(
  witness: NativeSolidDataCompileWitness,
): NativeFactsViewV1 {
  const view = viewsByCompileWitness.get(witness);
  if (view === undefined) throw new NativeSolidDataCompileWitnessError("unadmitted witness");
  return view;
}

/**
 * Re-admit a retained compile witness against the exact normalized project. Every row the witness
 * carries is a function of its frozen inputs and its canonical project's NF, so admission re-proves
 * the NF ids of the canonical and compile projects (before every cold/delta emit) and returns the
 * witness's own rows; it does not rerun the census.
 */
export async function admitNativeSolidDataCompileWitness(
  witness: NativeSolidDataCompileWitness,
  compileProject: NormProject,
): Promise<AdmittedNativeSolidDataProjection> {
  await admitNativeSolidDataCompileWitnessCorrespondenceV1(witness, compileProject);
  return freeze({
    serverReferences: witness.serverReferences,
    serverOperations: witness.serverOperations,
    queryCensus: witness.census,
    routePreloadQueries: witness.routePreloadQueries,
    actionRoots: witness.actionRoots,
    actionUses: witness.actionUses,
    actionEmission: witness.actionEmission,
    optimisticMappings: optimisticMappingsOfCompileWitness(witness),
  });
}

/**
 * The witness admission alone: the witness is process-admitted and frozen, and every module its
 * derivation read (`readPaths`) is present in `compileProject` with the path, NF id and imports
 * it had (and in the witness's own canonical project). Every row the witness carries then names
 * current source; a module it did not read may differ. The interpreted transport runs it on every
 * edit.
 */
export async function admitNativeSolidDataCompileWitnessCorrespondenceV1(
  witness: NativeSolidDataCompileWitness,
  compileProject: NormProject,
): Promise<void> {
  if (
    !admittedCompileWitnesses.has(witness) ||
    witness[NATIVE_SOLID_DATA_COMPILE_WITNESS] !== true ||
    !Object.isFrozen(witness)
  ) {
    throw new NativeSolidDataCompileWitnessError("unadmitted or mutable witness");
  }
  if (
    (await readSetCorrespondence(witness.project, witness.readPaths)) !==
    witness.canonicalProjectCorrespondence
  ) {
    throw new NativeSolidDataCompileWitnessError(
      "canonical project identity mismatch",
      "identity-mismatch",
    );
  }
  if (
    (await readSetCorrespondence(compileProject, witness.readPaths)) !==
    witness.compileProjectCorrespondence
  ) {
    throw new NativeSolidDataCompileWitnessError(
      "compile project identity mismatch",
      "identity-mismatch",
    );
  }
}
