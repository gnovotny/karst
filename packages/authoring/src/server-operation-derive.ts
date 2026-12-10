import {
  analyzeProjectCallables,
  closureReachableIds,
  closureStateReadModulesV1,
  moduleStoreSummary,
  openProjectCallables,
  type OpenProjectCallableFile,
  type ProjectCallableAnalysis,
  type ProjectCallableClosure,
  type ProjectCallableFile,
  ProjectCallableAnalysisError,
  type ProjectCallableRoot,
  type ModuleStoreSummaryV1,
  type CombinedProjectStoresV1,
} from "@karst/nf-effects";
import {
  NativeQueryIdentityError,
  nativeDirectiveFunctionId,
  nativeOperationVersion,
} from "@karst/server-operation/query/native-identity";
import {
  commitDirectiveOfFunctionV1,
  commitDirectiveOfServerCallableV1,
  commitDirectiveRowsV1,
  reifyServerFunctionTransport,
  inlineServerFunctionSitesOf,
  nativeTargetKeyV1,
  type NativeFactsViewV1,
  type NativeServerRootsV1,
} from "@karst/nf-transform";
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import {
  canonicalDeclKey,
  compiledServerCallableParts,
  declarationLocalNames,
  isServerModuleExport,
  serverModuleExportCallable,
  type InlineServerFunctionOccurrenceSubject,
  retainedServerCallableParts,
  nodeOf,
  type DeclIndex,
  type NormNode,
  nodeAtPath,
  moduleCodeStatementsV1,
  resolveSpecifier,
} from "@karst/nf-core";
import {
  InlineServerCallableDecl,
  InlineServerFunction,
  VarDecl,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";
import type { ServerOperationArtifactRow as CarriedServerOperationArtifactRow } from "@karst/app-host/publication";
import { NODE_ESM_INTRINSICS } from "@karst/app-host/publication";
import type { ServerCallableContract, ServerCallablePinsContract } from "@karst/server-operation";
import {
  analysisImportAuthoritiesOf,
  projectCollectionRosterV1,
  databaseImportAuthoritiesOf,
} from "./analysis-import-authorities";
import { admittedCallableOccurrencesOf } from "./admitted-callable-occurrences.js";
import type { DerivedProject } from "./project-derive";
import { positionProjectEffectsRejectionV1 } from "./project-effects-diagnostics.js";
import { foreignImportsOf, OPEN_TIER_GRANTS } from "./foreign-imports";
import { liftedHandlerNodesOf } from "./module";
import { PublishError } from "./publish-error";
import type { ServerAnalysisFrameV1 } from "./server-analysis-retention.js";

const OPERATION_NARROWING = Object.freeze([
  "activation",
  "anonymous-session",
  "callable-version",
  "program",
  "tenant",
]);
const EXECUTION_VEHICLE = "interpreted-rpc-shell" as const;
const METERING_POLICY = "tenant-default";

export type ArtifactPins = ServerCallablePinsContract;

/**
 * The artifact row vocabulary is declared ONCE, by the artifact owner
 * (`@karst/app-host`), and instantiated here with the contract type only
 * this package can name. No second row shape is declared in the project service.
 */
export type ServerOperationArtifactRow = CarriedServerOperationArtifactRow<ServerCallableContract>;

const SERVER_OPERATION_SOURCE_PATHS = new WeakMap<object, string>();
const SERVER_OPERATION_CONTRIBUTOR_PATHS = new WeakMap<object, readonly string[]>();
export interface ServerOperationDerivationOriginV1 {
  readonly project: DerivedProject;
  readonly pins: ArtifactPins;
}

const SERVER_OPERATION_DERIVATION_ROSTERS = new WeakMap<
  object,
  ServerOperationDerivationOriginV1
>();
const SERVER_CALLABLE_ANALYSIS_DERIVATIONS = new WeakMap<
  ProjectCallableAnalysis,
  ServerOperationDerivationOriginV1
>();
const SERVER_CALLABLE_ANALYSIS_BY_PATH = new WeakMap<
  ProjectCallableAnalysis,
  ReadonlyMap<string, readonly ProjectCallableClosure[]>
>();
const SERVER_INLINE_CALLABLE_ANALYSIS_BY_ID = new WeakMap<
  ProjectCallableAnalysis,
  ReadonlyMap<string, ProjectCallableClosure>
>();
/** Inline closures by the module path of their site, each with its callable id. */
const SERVER_INLINE_CALLABLE_ANALYSIS_BY_PATH = new WeakMap<
  ProjectCallableAnalysis,
  ReadonlyMap<string, readonly InlineServerCallableAtPathV1[]>
>();
/**
 * The row last derived from one retained closure and the activation id it was derived under. A
 * closure has one current row: a row under an earlier activation is not kept.
 */
const SERVER_OPERATION_ROW_BY_CLOSURE = new WeakMap<
  ProjectCallableClosure,
  Readonly<{
    pinsKey: string;
    row: ServerOperationArtifactRow;
  }>
>();
type ServerCallableProjectV1 = Pick<DerivedProject, "files">;

/** Separate server-policy producer memo; neither project admission results nor pins are its key. */
export interface ServerCallableAnalysisSnapshotV1 {
  /** Off mode: the open-authority twin, not effects analysis. */
  readonly open?: true;
  readonly roots: readonly ProjectCallableRoot[];
  readonly additions: readonly {
    readonly modulePath: string;
    readonly occurrencePath: readonly number[];
    readonly declarationId: string;
    readonly analysisName: string;
  }[];
  readonly analysis: ProjectCallableAnalysis;
}

const SERVER_POLICY_ANALYSES = new WeakMap<
  DerivedProject["files"],
  {
    readonly entries: ServerCallableAnalysisSnapshotV1[];
  }
>();

export function serverCallableAnalysisSnapshotV1(
  project: Pick<DerivedProject, "files">,
): readonly ServerCallableAnalysisSnapshotV1[] {
  return SERVER_POLICY_ANALYSES.get(project.files)?.entries.slice() ?? [];
}

/** The containing project snapshot has already bound source, NF and the full context. */
export function restoreServerCallableAnalysisV1(
  project: Pick<DerivedProject, "files">,
  entries: readonly ServerCallableAnalysisSnapshotV1[],
): void {
  SERVER_POLICY_ANALYSES.set(project.files, { entries: [...entries] });
}

/**
 * What a derivation's rows and closures hold beside their values, as the restart snapshot stores
 * it. Rows and closures are the very objects of the stored projection (one graph encoding).
 */
export interface StoredServerOperationDerivationV1 {
  readonly analyses: readonly ServerCallableAnalysisSnapshotV1[];
  readonly rows: readonly (readonly [
    row: ServerOperationArtifactRow,
    sourcePath: string,
    contributors: readonly string[],
  ])[];
  readonly rowByClosure: readonly (readonly [
    closure: ProjectCallableClosure,
    row: ServerOperationArtifactRow,
  ])[];
  readonly inline: readonly (readonly [callableId: string, closure: ProjectCallableClosure])[];
  readonly commitModes: ServerCommitTableV1;
}

export function storedServerOperationDerivationV1(
  input: Readonly<{
    project: ServerCallableProjectV1;
    pins: ArtifactPins;
    serverOperations: readonly ServerOperationArtifactRow[];
    callableAnalysis: ProjectCallableAnalysis;
  }>,
): StoredServerOperationDerivationV1 {
  const inline = [...(SERVER_INLINE_CALLABLE_ANALYSIS_BY_ID.get(input.callableAnalysis) ?? [])];
  return Object.freeze({
    analyses: serverCallableAnalysisSnapshotV1(input.project),
    rows: input.serverOperations.map((row) => {
      const sourcePath = SERVER_OPERATION_SOURCE_PATHS.get(row);
      const contributors = SERVER_OPERATION_CONTRIBUTOR_PATHS.get(row);
      if (sourcePath === undefined || contributors === undefined) {
        throw new TypeError("a stored operation row lacks its derivation provenance");
      }
      return Object.freeze([row, sourcePath, contributors] as const);
    }),
    rowByClosure: [
      ...input.callableAnalysis.closures,
      ...inline.map(([, closure]) => closure),
    ].flatMap((closure) => {
      const slot = SERVER_OPERATION_ROW_BY_CLOSURE.get(closure);
      return slot?.pinsKey === input.pins.activationId
        ? [Object.freeze([closure, slot.row] as const)]
        : [];
    }),
    inline,
    commitModes: serverCommitTableV1(input.callableAnalysis),
  });
}

/**
 * Register a stored derivation of `project`: every lookup its rows and analysis answer when
 * derived answers the same, and the retained analysis of `project.files` is the stored one.
 */
export function restoreServerOperationDerivationV1(
  input: Readonly<{
    project: DerivedProject;
    pins: ArtifactPins;
    serverOperations: readonly ServerOperationArtifactRow[];
    nativeRouterQueryCallables: readonly ServerOperationArtifactRow[];
    callableAnalysis: ProjectCallableAnalysis;
    stored: StoredServerOperationDerivationV1;
  }>,
): void {
  const { stored } = input;
  const derivation = Object.freeze({
    project: input.project,
    pins: Object.freeze({
      programId: input.pins.programId,
      activationId: input.pins.activationId,
    }),
  });
  for (const [row, sourcePath, contributors] of stored.rows) {
    SERVER_OPERATION_SOURCE_PATHS.set(row, sourcePath);
    SERVER_OPERATION_CONTRIBUTOR_PATHS.set(row, contributors);
  }
  for (const [closure, row] of stored.rowByClosure) {
    SERVER_OPERATION_ROW_BY_CLOSURE.set(
      closure,
      Object.freeze({ pinsKey: input.pins.activationId, row }),
    );
  }
  SERVER_OPERATION_DERIVATION_ROSTERS.set(input.serverOperations, derivation);
  SERVER_OPERATION_DERIVATION_ROSTERS.set(input.nativeRouterQueryCallables, derivation);
  registerCallableAnalysisV1(input.callableAnalysis, derivation, new Map(stored.inline));
  SERVER_COMMIT_MODES.set(input.callableAnalysis, stored.commitModes);
  restoreServerCallableAnalysisV1(input.project, stored.analyses);
}

function registerCallableAnalysisV1(
  callableAnalysis: ProjectCallableAnalysis,
  derivation: ServerOperationDerivationOriginV1,
  inline: ReadonlyMap<string, ProjectCallableClosure>,
): void {
  SERVER_CALLABLE_ANALYSIS_DERIVATIONS.set(callableAnalysis, derivation);
  SERVER_INLINE_CALLABLE_ANALYSIS_BY_ID.set(callableAnalysis, inline);
  const byPath = new Map<string, ProjectCallableClosure[]>();
  for (const closure of callableAnalysis.closures) {
    const rows = byPath.get(closure.root.modulePath) ?? [];
    rows.push(closure);
    byPath.set(closure.root.modulePath, rows);
  }
  SERVER_CALLABLE_ANALYSIS_BY_PATH.set(
    callableAnalysis,
    new Map([...byPath].map(([path, rows]) => [path, Object.freeze(rows)] as const)),
  );
  const inlineByPath = new Map<string, InlineServerCallableAtPathV1[]>();
  for (const [callableId, closure] of inline) {
    const rows = inlineByPath.get(closure.root.modulePath) ?? [];
    rows.push(Object.freeze({ callableId, closure }));
    inlineByPath.set(closure.root.modulePath, rows);
  }
  SERVER_INLINE_CALLABLE_ANALYSIS_BY_PATH.set(
    callableAnalysis,
    new Map([...inlineByPath].map(([path, rows]) => [path, Object.freeze(rows)] as const)),
  );
}

/**
 * The per-module contributions behind a restored derivation, under the frame's restore guard.
 * Closures come from the snapshot. A module's inline sources and callable input (the off-mode
 * input when `effectsAnalysis` is false) are pure functions of its NF and imports that a restart
 * does not read: the first edit derives them.
 */
export function adoptRestoredServerCallablePartsV1(
  project: ServerCallableProjectV1,
  closures: Iterable<ProjectCallableClosure>,
  stored: Pick<ProjectCallableAnalysis, "storeSummaries" | "stores">,
  frame: ServerAnalysisFrameV1,
  effectsAnalysis: boolean,
): void {
  // The combined stores' own summaries, so the first edit finds them unchanged by identity.
  for (const [path, summary] of effectsAnalysis
    ? (stored.stores?.summaries ?? stored.storeSummaries ?? [])
    : []) {
    frame.adopt(path, STORE_SUMMARY_PART, "", { value: summary });
  }
  if (effectsAnalysis && stored.stores !== undefined) {
    frame.share(STORES_SHARED, stored.stores, storesBytesV1(stored.stores));
  }
  const knownPaths = new Set(project.files.map((file) => file.path));
  const targets = new Map<string, readonly string[]>();
  for (const file of project.files) {
    const fileTargets = importTargetsV1(file, knownPaths);
    targets.set(file.path, fileTargets);
    frame.adoptLazy(file.path, "inline-sources", "", () => moduleInlineServerCallableSources(file));
    if (!effectsAnalysis) {
      frame.adoptLazy(
        file.path,
        "open-callable-file",
        "",
        (): OpenCallableFileV1 => {
          const additions = moduleInlineServerCallableSources(file).map(
            inlineAnalysisDeclarationV1,
          );
          return Object.freeze({
            nf: file.module.nf,
            file: openCallableFileV1(project, file, additions.length === 0 ? undefined : additions),
          });
        },
        { reads: fileTargets, bytes: 256 + 64 * file.imports.length },
      );
      continue;
    }
    frame.adoptLazy(
      file.path,
      "callable-file",
      "",
      (): RetainedCallableFileV1 => {
        const additions = moduleInlineServerCallableSources(file).map(inlineAnalysisDeclarationV1);
        return Object.freeze({
          nf: file.module.nf,
          file: callableFileV1(
            project,
            file,
            knownPaths,
            additions.length === 0 ? undefined : additions,
          ),
          targets: fileTargets,
        });
      },
      { reads: fileTargets, bytes: 256 + 64 * file.imports.length },
    );
  }
  for (const closure of closures) {
    frame.adopt(closure.root.modulePath, `closure\0${closure.root.localName}`, "", {
      value: closure,
      // An off-mode closure is keyed by its root module alone (`openServerCallablesV1`).
      ...(effectsAnalysis ? { reads: closureReadsV1(closure, targets) } : {}),
      bytes: 1280 + 96 * closure.reachedDeclarations.length,
    });
  }
}

/** Exact source ownership retained beside the derived artifact row. */
export function serverOperationSourcePathV1(row: ServerOperationArtifactRow): string | undefined {
  return SERVER_OPERATION_SOURCE_PATHS.get(row);
}

/**
 * Exact module owners used by the existing callable/effect derivation for one
 * authentic operation row. The root owner is included. Cloned or decoded rows
 * deliberately carry no provenance.
 */
export function serverOperationContributorPathsV1(
  row: ServerOperationArtifactRow,
): readonly string[] | undefined {
  return SERVER_OPERATION_CONTRIBUTOR_PATHS.get(row);
}

/** Exact project/pin origin for a retained callable analysis. */
export function serverCallableAnalysisDerivationOriginV1(
  analysis: ProjectCallableAnalysis,
): ServerOperationDerivationOriginV1 | undefined {
  return SERVER_CALLABLE_ANALYSIS_DERIVATIONS.get(analysis);
}

/** Indexed authentic callable lookup; the complete roster is indexed at derivation time. */
export function serverCallableAnalysisAtPathV1(
  analysis: ProjectCallableAnalysis,
  path: string,
  observe?: (path: string) => void,
): readonly ProjectCallableClosure[] {
  const index = SERVER_CALLABLE_ANALYSIS_BY_PATH.get(analysis);
  if (index === undefined || !SERVER_CALLABLE_ANALYSIS_DERIVATIONS.has(analysis)) {
    throw new TypeError("server callable lookup requires an authenticated derivation");
  }
  observe?.(path);
  return index.get(path) ?? Object.freeze([]);
}

export interface InlineServerCallableAtPathV1 {
  readonly callableId: string;
  readonly closure: ProjectCallableClosure;
}

/**
 * The inline server closures whose site is in the module at `path`, indexed at derivation time
 * beside the named roots `serverCallableAnalysisAtPathV1` returns.
 */
export function serverInlineCallableAnalysisAtPathV1(
  analysis: ProjectCallableAnalysis,
  path: string,
): readonly InlineServerCallableAtPathV1[] {
  const index = SERVER_INLINE_CALLABLE_ANALYSIS_BY_PATH.get(analysis);
  if (index === undefined || !SERVER_CALLABLE_ANALYSIS_DERIVATIONS.has(analysis)) {
    throw new TypeError("inline server callable lookup requires an authenticated derivation");
  }
  return index.get(path) ?? Object.freeze([]);
}

/** Exact inline callable closure retained beside its authenticated named-root analysis. */
export function serverInlineCallableAnalysisV1(
  analysis: ProjectCallableAnalysis,
  callableId: string,
): ProjectCallableClosure | undefined {
  if (!SERVER_CALLABLE_ANALYSIS_DERIVATIONS.has(analysis)) {
    throw new TypeError("inline server callable lookup requires an authenticated derivation");
  }
  return SERVER_INLINE_CALLABLE_ANALYSIS_BY_ID.get(analysis)?.get(callableId);
}

export function isAuthenticServerOperationDerivationRosterV1(
  rows: readonly ServerOperationArtifactRow[],
): boolean {
  return SERVER_OPERATION_DERIVATION_ROSTERS.has(rows);
}

export function serverOperationDerivationOriginV1(
  rows: readonly ServerOperationArtifactRow[],
): ServerOperationDerivationOriginV1 | undefined {
  return SERVER_OPERATION_DERIVATION_ROSTERS.get(rows);
}

/**
 * Whether a roster may be projected under `pins`: rows carry no pins of their own, so a roster is
 * held to the pins its versions were derived under. Only a roster this module derived records
 * them; any other roster is refused.
 */
export function serverOperationRowsDerivedUnderV1(
  rows: readonly ServerOperationArtifactRow[],
  pins: { readonly programId: string; readonly activationId: string },
): boolean {
  const derived = SERVER_OPERATION_DERIVATION_ROSTERS.get(rows)?.pins;
  return (
    derived !== undefined &&
    derived.programId === pins.programId &&
    derived.activationId === pins.activationId
  );
}

/** Merge only the two exact rosters emitted by one server derivation pass. */
export function mergeServerOperationDerivationRostersV1(
  serverOperations: readonly ServerOperationArtifactRow[],
  nativeRouterQueryCallables: readonly ServerOperationArtifactRow[],
): readonly ServerOperationArtifactRow[] {
  const derivation = SERVER_OPERATION_DERIVATION_ROSTERS.get(serverOperations);
  if (
    derivation === undefined ||
    SERVER_OPERATION_DERIVATION_ROSTERS.get(nativeRouterQueryCallables) !== derivation
  ) {
    throw new PublishError("server operation derivation roster lacks owner provenance");
  }
  const executableOperations = new Map(
    serverOperations.map((row) => [row.callableId, row] as const),
  );
  for (const row of nativeRouterQueryCallables) {
    const previous = executableOperations.get(row.callableId);
    if (
      previous !== undefined &&
      (previous.declarationId !== row.declarationId ||
        previous.operationVersion !== row.operationVersion)
    ) {
      throw new PublishError(
        `server operation derivation refused: callable ${JSON.stringify(row.callableId)} ` +
          "has divergent operation and query projections",
      );
    }
    executableOperations.set(row.callableId, row);
  }
  const roster = Object.freeze(
    [...executableOperations.values()].sort((left, right) =>
      canonicalBytewiseCompare(left.callableId, right.callableId),
    ),
  );
  SERVER_OPERATION_DERIVATION_ROSTERS.set(roster, derivation);
  return roster;
}

export type { OperationProjectionDescriptor } from "@karst/app-host/publication";

export { capabilityImportsOf } from "./analysis-import-authorities";

export interface ServerOperationDerivation {
  /** Published execution catalog joined to the canonical native reference roster. */
  readonly serverOperations: readonly ServerOperationArtifactRow[];
  /** Internal callable rows for exact query source/reference derivation. */
  readonly nativeRouterQueryCallables: readonly ServerOperationArtifactRow[];
  /** One service-owned analysis projected into routes and operation contracts. */
  readonly callableAnalysis: ProjectCallableAnalysis;
}

function canonicalStrings(values: Iterable<string>): readonly string[] {
  return Object.freeze([...new Set(values)].sort(canonicalBytewiseCompare));
}

interface CallableEffects {
  readonly direct: readonly string[];
  readonly transitive: readonly string[];
}

function closureKey(root: ProjectCallableRoot): string {
  return canonicalDeclKey(root);
}

function inlineAnalysisName(callableId: string): string {
  // Outside the authored TypeScript binding namespace.
  return `#karst-inline:${callableId}`;
}

const NAMED_CALLABLE_ROOTS = new WeakMap<object, Map<string, ProjectCallableRoot>>();
function namedServerCallableRoots(
  project: ServerCallableProjectV1,
  nativeRoots?: NativeServerRootsV1,
  /**
   * HTTP handler functions of route files: server entry roots whose
   * effects are analyzed like any server callable, but which mint no operation row or reference.
   * A handler outside `project` (an addressed subset) is not this derivation's root.
   */
  httpRoots: readonly ProjectCallableRoot[] = [],
): readonly ProjectCallableRoot[] {
  const roots = new Map<string, ProjectCallableRoot>();
  const filesByPath = new Map(project.files.map((file) => [file.path, file]));
  const rootOf = (modulePath: string, localName: string): ProjectCallableRoot => {
    const file = filesByPath.get(modulePath);
    if (file === undefined) return Object.freeze({ modulePath, localName });
    let retained = NAMED_CALLABLE_ROOTS.get(file.module);
    if (retained === undefined) NAMED_CALLABLE_ROOTS.set(file.module, (retained = new Map()));
    const key = JSON.stringify([modulePath, localName]);
    let root = retained.get(key);
    if (root === undefined) retained.set(key, (root = Object.freeze({ modulePath, localName })));
    return root;
  };
  for (const file of project.files) {
    for (const [localName, declaration] of file.module.serverTierFnNodes) {
      if (
        isServerModuleExport(declaration) &&
        serverModuleExportCallable(declaration) === undefined
      )
        continue;
      const root = rootOf(file.path, localName);
      roots.set(closureKey(root), root);
    }
  }
  for (const candidate of [...(nativeRoots?.invocation ?? []), ...(nativeRoots?.query ?? [])]) {
    const root = rootOf(candidate.key.modulePath, candidate.key.localName);
    roots.set(closureKey(root), root);
  }
  for (const candidate of httpRoots) {
    if (!filesByPath.has(candidate.modulePath)) continue;
    const root = rootOf(candidate.modulePath, candidate.localName);
    roots.set(closureKey(root), root);
  }
  return Object.freeze(
    [...roots.values()].sort((left, right) =>
      canonicalBytewiseCompare(closureKey(left), closureKey(right)),
    ),
  );
}

/** One module's callable-analysis input; `additions` are its inline sites as named declarations. */
function callableFileV1(
  project: ServerCallableProjectV1,
  file: ServerCallableProjectV1["files"][number],
  knownPaths: ReadonlySet<string>,
  additions: readonly NormNode[] | undefined,
): ProjectCallableFile {
  const authorities = analysisImportAuthoritiesOf(project, file.path, file.imports);
  const foreignImports = foreignImportsOf(file.path, file.imports, knownPaths);
  const liftedHandlerNodes = liftedHandlerNodesOf(file.module);
  const admittedCallableOccurrences = admittedCallableOccurrencesOf(file.path, file.module);
  return Object.freeze({
    path: file.path,
    module:
      additions !== undefined
        ? Object.freeze({
            ...file.module.nf,
            // An analysis view: the module's assembly record, which must stay last, is left out.
            children: Object.freeze([...moduleCodeStatementsV1(file.module.nf), ...additions]),
          })
        : file.module.nf,
    imports: file.imports,
    authority: Object.freeze({
      capabilityImports: authorities.capabilityImports,
      tableImports: authorities.tableImports,
      drizzleOperatorImports: authorities.drizzleOperatorImports,
      collectionOperationImports: authorities.collectionOperationImports,
      ...(foreignImports.length === 0 ? {} : { foreignImports, grants: OPEN_TIER_GRANTS }),
      ...(liftedHandlerNodes.size === 0 ? {} : { liftedHandlerNodes }),
      admittedCallableOccurrences,
      plainGlobals: NODE_ESM_INTRINSICS,
      freeCallRoots: "runtime",
    }),
  });
}

/** A module's store summary part (`moduleStoreSummary`), a function of the module alone. */
const STORE_SUMMARY_PART = "store-summary";
/** The project's combined stores, shared across frames and validated by the analysis. */
const STORES_SHARED = "stores";

function storesBytesV1(stores: CombinedProjectStoresV1 | undefined): number {
  return stores === undefined
    ? 0
    : 512 + 96 * (stores.resolutions.length + stores.stored.length + stores.unfollowable.length);
}

/** A module's retained callable input, the NF node it was derived from, and the modules its imports name. */
interface RetainedCallableFileV1 {
  readonly nf: NormNode;
  readonly file: ProjectCallableFile;
  readonly targets: readonly string[];
}

function importTargetsV1(
  file: ServerCallableProjectV1["files"][number],
  knownPaths: ReadonlySet<string>,
): readonly string[] {
  const targets = new Set<string>();
  for (const binding of file.imports) {
    const target = resolveSpecifier(file.path, binding.specifier, knownPaths);
    if (target !== null && target !== file.path) targets.add(target);
  }
  return Object.freeze([...targets]);
}

/**
 * A closure part's reads: every module it reached, and the modules their imports name; and the
 * modules of the module values its refusals read, whose plain data may lie past those.
 */
function closureReadsV1(
  closure: ProjectCallableClosure,
  targets: ReadonlyMap<string, readonly string[]>,
): ReadonlySet<string> {
  const reads = new Set<string>(closureStateReadModulesV1(closure));
  for (const path of [
    closure.root.modulePath,
    ...closure.reachedDeclarations.map((row) => row.modulePath),
    ...(closure.reachedStatements ?? []).map((row) => row.modulePath),
  ]) {
    reads.add(path);
    for (const target of targets.get(path) ?? []) reads.add(target);
  }
  return reads;
}

const READ_KEY_TEXT = new TextEncoder();

/** A closure's read key (`analyzeProjectCallables`' `analyzed`) as a fixed-width digest. */
function readKeyDigestV1(readKey: string | undefined): string | undefined {
  return readKey === undefined ? undefined : hashCanonicalId("b3:", READ_KEY_TEXT.encode(readKey));
}

/**
 * Callable analysis through retained per-module contributions: each module's analysis input,
 * and each root's closure keyed by the modules it reached and the modules their imports name.
 * A closure also holds its read key, which names those modules' content but for the bodies of
 * declarations it does not reach: an edit to such a declaration changes its module's id and keeps
 * the closure. The collections it looked up are no part of either key: the analysis re-checks them
 * on every reuse (`collectionReads`), so a collection it never named does not change it. Only roots
 * without a reusable closure are analyzed; admitted-occurrence validation still covers every root.
 */
function analyzeServerCallablesInFrameV1(
  project: ServerCallableProjectV1,
  roots: readonly ProjectCallableRoot[],
  additionsByPath: ReadonlyMap<string, readonly NormNode[]>,
  frame: ServerAnalysisFrameV1,
): ProjectCallableAnalysis {
  const knownPaths = new Set(project.files.map((file) => file.path));
  const inputs = new Map<string, RetainedCallableFileV1>();
  const changed = new Set<string>();
  for (const file of project.files) {
    const derive = (): RetainedCallableFileV1 =>
      Object.freeze({
        nf: file.module.nf,
        file: callableFileV1(project, file, knownPaths, additionsByPath.get(file.path)),
        targets: importTargetsV1(file, knownPaths),
      });
    const retained = frame.reuse<RetainedCallableFileV1>(file.path, "callable-file", "");
    if (retained === undefined) {
      // The module, or a module its imports name, changed (or is new).
      changed.add(file.path);
      const input = derive();
      frame.retain(file.path, "callable-file", "", {
        value: input,
        reads: input.targets,
        bytes: 256 + 64 * file.imports.length,
      });
      inputs.set(file.path, input);
    } else {
      // An equal module held as another node: its input (whose authority names this module's
      // nodes) is rebound to the current node, so retention holds no superseded tree.
      inputs.set(
        file.path,
        retained.nf === file.module.nf
          ? retained
          : frame.refresh(file.path, "callable-file", derive()),
      );
    }
  }
  /** A module's store summary: retained, else derived from its analysis input once. */
  const storeSummaryOf = (path: string): ModuleStoreSummaryV1 => {
    const retained = frame.reuse<ModuleStoreSummaryV1>(path, STORE_SUMMARY_PART, "");
    if (retained !== undefined) return retained;
    return frame.retain(path, STORE_SUMMARY_PART, "", {
      value: moduleStoreSummary(inputs.get(path)!.file.module),
    });
  };
  const kept = new Set<ProjectCallableClosure>();
  const readKeys = new Map<ProjectCallableClosure, string | undefined>();
  const previousStores = frame.shared<CombinedProjectStoresV1>(STORES_SHARED);
  let analysis: ProjectCallableAnalysis;
  try {
    analysis = analyzeProjectCallables({
      collections: projectCollectionRosterV1(project),
      files: project.files.map((file) => inputs.get(file.path)!.file),
      roots,
      previous: (root, readKey) => {
        const closure = frame.reuse<ProjectCallableClosure>(
          root.modulePath,
          `closure\0${root.localName}`,
          "",
          (value) => readKeyDigestV1(readKey(value)),
        );
        if (closure !== undefined) kept.add(closure);
        return closure;
      },
      analyzed: (closure, readKey) => readKeys.set(closure, readKeyDigestV1(readKey)),
      storeSummaryOf: (file) => storeSummaryOf(file.path),
      previousStores,
      changed: (path) => changed.has(path),
      onCombine: () => workCount("service.server-analysis.store-combines"),
    });
  } catch (error) {
    throw positionProjectEffectsRejectionV1(project, error);
  }
  if (analysis.stores !== previousStores) {
    frame.share(STORES_SHARED, analysis.stores, storesBytesV1(analysis.stores));
  }
  const targetsOf = new Map([...inputs].map(([path, input]) => [path, input.targets] as const));
  // A retained closure the analysis refused (its store or collection reads changed) is no result.
  const reused = analysis.closures.filter((closure) => kept.has(closure)).length;
  workCount("service.server-analysis.closures.reused", reused);
  workCount("service.server-analysis.closures.analyzed", analysis.closures.length - reused);
  for (const closure of analysis.closures) {
    if (kept.has(closure)) continue;
    const readKey = readKeys.get(closure);
    frame.retain(closure.root.modulePath, `closure\0${closure.root.localName}`, "", {
      value: closure,
      reads: closureReadsV1(closure, targetsOf),
      // An edit to a declaration the closure does not reach keeps it (`analyzeProjectCallables`).
      ...(readKey === undefined ? {} : { readKey }),
      // The closure and the operation row derived from it (`rowOf`).
      bytes: 1280 + 96 * closure.reachedDeclarations.length,
    });
  }
  return analysis;
}

/** A module's off-mode reach input and the NF node it was derived from. */
interface OpenCallableFileV1 {
  readonly nf: NormNode;
  readonly file: OpenProjectCallableFile;
}

/** One module's off-mode input; `additions` are its inline sites as named declarations. */
function openCallableFileV1(
  project: ServerCallableProjectV1,
  file: ServerCallableProjectV1["files"][number],
  additions: readonly NormNode[] | undefined,
): OpenProjectCallableFile {
  return Object.freeze({
    path: file.path,
    module:
      additions === undefined
        ? file.module.nf
        : Object.freeze({
            ...file.module.nf,
            // The analysis view `callableFileV1` reads: the assembly record is left out.
            children: Object.freeze([...moduleCodeStatementsV1(file.module.nf), ...additions]),
          }),
    imports: file.imports,
    ...databaseImportAuthoritiesOf(project, file.imports),
  });
}

/**
 * Off mode: the open-authority twin over every root. Each module's input is retained, so its
 * reference mentions (cached by node) are reused; reach is recomputed for every root, because a
 * holder edge can come from a module the root never reads.
 *
 * A root's closure is retained keyed by its root module alone, and the recomputed closure is kept
 * as that same object while it states the same facts, so a row is reused (`rowOf`) while its
 * closure, declaration, callable id, commit and activation hold.
 */
function openServerCallablesV1(
  project: ServerCallableProjectV1,
  roots: readonly ProjectCallableRoot[],
  additionsByPath: ReadonlyMap<string, readonly NormNode[]>,
  frame: ServerAnalysisFrameV1 | undefined,
): ProjectCallableAnalysis {
  const knownPaths = new Set(project.files.map((file) => file.path));
  const files = project.files.map((file) => {
    const derive = (): OpenCallableFileV1 =>
      Object.freeze({
        nf: file.module.nf,
        file: openCallableFileV1(project, file, additionsByPath.get(file.path)),
      });
    if (frame === undefined) return derive().file;
    const retained = frame.reuse<OpenCallableFileV1>(file.path, "open-callable-file", "");
    if (retained === undefined) {
      return frame.retain(file.path, "open-callable-file", "", {
        value: derive(),
        reads: importTargetsV1(file, knownPaths),
        bytes: 256 + 64 * file.imports.length,
      }).file;
    }
    return retained.nf === file.module.nf
      ? retained.file
      : frame.refresh(file.path, "open-callable-file", derive()).file;
  });
  if (frame === undefined) return openProjectCallables({ files, roots });
  const kept = new Set<ProjectCallableClosure>();
  const analysis = openProjectCallables({
    files,
    roots,
    previous: (root) => {
      const closure = frame.reuse<ProjectCallableClosure>(
        root.modulePath,
        `closure\0${root.localName}`,
        "",
      );
      if (closure !== undefined) kept.add(closure);
      return closure;
    },
  });
  for (const closure of analysis.closures) {
    if (kept.has(closure)) continue;
    frame.retain(closure.root.modulePath, `closure\0${closure.root.localName}`, "", {
      value: closure,
      // The closure and the operation row derived from it (`rowOf`).
      bytes: 1280 + 96 * closure.reachedDeclarations.length,
    });
  }
  return analysis;
}

function analyzeProjectServerCallablesWith(
  project: ServerCallableProjectV1,
  roots: readonly ProjectCallableRoot[],
  additions: readonly Readonly<{
    readonly modulePath: string;
    readonly declaration: NormNode;
    readonly occurrencePath: readonly number[];
    readonly analysisName: string;
  }>[],
  frame?: ServerAnalysisFrameV1,
  /** `admission.effectsAnalysis`; false derives the open-authority twin. */
  effectsAnalysis = true,
): ProjectCallableAnalysis {
  const open = !effectsAnalysis;
  const additionInputs = additions.map((row) => ({
    modulePath: row.modulePath,
    occurrencePath: row.occurrencePath,
    declarationId: row.declaration.id,
    analysisName: row.analysisName,
  }));
  let retained = SERVER_POLICY_ANALYSES.get(project.files);
  if (retained === undefined) {
    retained = { entries: [] };
    SERVER_POLICY_ANALYSES.set(project.files, retained);
  }
  const previous = retained.entries.find(
    (entry) =>
      (entry.open === true) === open &&
      entry.roots.length === roots.length &&
      entry.roots.every(
        (root, at) =>
          root.modulePath === roots[at]!.modulePath && root.localName === roots[at]!.localName,
      ) &&
      entry.additions.length === additionInputs.length &&
      entry.additions.every((row, at) => {
        const next = additionInputs[at]!;
        return (
          row.modulePath === next.modulePath &&
          row.declarationId === next.declarationId &&
          row.analysisName === next.analysisName &&
          row.occurrencePath.length === next.occurrencePath.length &&
          row.occurrencePath.every((slot, index) => slot === next.occurrencePath[index])
        );
      }),
  );
  if (previous !== undefined) return previous.analysis;
  const knownPaths = new Set(project.files.map((file) => file.path));
  const additionsByPath = new Map<string, NormNode[]>();
  for (const addition of additions) {
    const declarations = additionsByPath.get(addition.modulePath) ?? [];
    declarations.push(addition.declaration);
    additionsByPath.set(addition.modulePath, declarations);
  }
  let analysis: ProjectCallableAnalysis;
  if (open) {
    try {
      analysis = openServerCallablesV1(project, roots, additionsByPath, frame);
    } catch (error) {
      throw positionProjectEffectsRejectionV1(project, error);
    }
  } else if (frame !== undefined) {
    analysis = analyzeServerCallablesInFrameV1(project, roots, additionsByPath, frame);
  } else {
    try {
      analysis = analyzeProjectCallables({
        collections: projectCollectionRosterV1(project),
        files: project.files.map((file) =>
          callableFileV1(project, file, knownPaths, additionsByPath.get(file.path)),
        ),
        roots,
      });
    } catch (error) {
      throw positionProjectEffectsRejectionV1(project, error);
    }
  }
  retained.entries.push(
    Object.freeze({
      ...(open ? { open: true as const } : {}),
      roots: Object.freeze([...roots]),
      additions: Object.freeze(additionInputs),
      analysis,
    }),
  );
  return analysis;
}

export function analyzeProjectServerCallables(
  project: ServerCallableProjectV1,
  roots: readonly ProjectCallableRoot[],
  /** `admission.effectsAnalysis`; false derives the open-authority twin. */
  effectsAnalysis = true,
): ProjectCallableAnalysis {
  return analyzeProjectServerCallablesWith(project, roots, [], undefined, effectsAnalysis);
}

/** The inline and named server functions store the same child fields at the same slots. */
const INLINE_SERVER_CHILD_SLOTS: Pick<
  typeof InlineServerCallableDecl.slots,
  keyof typeof InlineServerFunction.slots
> = InlineServerFunction.slots;
void INLINE_SERVER_CHILD_SLOTS;

interface InlineServerCallableSourceV1 {
  readonly file: ServerCallableProjectV1["files"][number];
  readonly site: ReturnType<typeof inlineServerFunctionSitesOf>[number];
  readonly declaration: SplitNodeOf<"InlineServerFunction">;
  readonly callableId: string;
  /** `#` cannot occur in an authored binding, so the analysis root never collides with one. */
  readonly analysisName: string;
}

/** The admitted inline server sites of one module, in site order. */
function moduleInlineServerCallableSources(
  file: ServerCallableProjectV1["files"][number],
): readonly InlineServerCallableSourceV1[] {
  const sources: InlineServerCallableSourceV1[] = [];
  for (const site of inlineServerFunctionSitesOf(file.module.nf, file.path)) {
    const declaration = nodeAtPath(file.module.nf, site.nodePath);
    if (declaration === undefined || !InlineServerFunction.is(declaration)) {
      throw new PublishError(
        `server operation derivation refused: inline server source ${JSON.stringify(site.subject)} ` +
          "lost its admitted declaration",
      );
    }
    const callableId = nativeDirectiveFunctionId(site.subject);
    sources.push(
      Object.freeze({
        file,
        site,
        declaration,
        callableId,
        analysisName: inlineAnalysisName(callableId),
      }),
    );
  }
  return Object.freeze(sources);
}

/** Every admitted inline server site, in project file and site order. */
function inlineServerCallableSources(
  project: ServerCallableProjectV1,
  frame?: ServerAnalysisFrameV1,
): readonly InlineServerCallableSourceV1[] {
  const sources: InlineServerCallableSourceV1[] = [];
  for (const file of project.files) {
    if (frame === undefined) {
      sources.push(...moduleInlineServerCallableSources(file));
      continue;
    }
    // Sources name the module's nodes; an equal module held as another node is rebound to it.
    const retained = frame.reuse<readonly InlineServerCallableSourceV1[]>(
      file.path,
      "inline-sources",
      "",
    );
    if (retained === undefined) {
      const rows = moduleInlineServerCallableSources(file);
      sources.push(
        ...frame.retain(file.path, "inline-sources", "", {
          value: rows,
          bytes: 128 + 256 * rows.length,
        }),
      );
    } else if (retained.every((source) => source.file === file)) {
      sources.push(...retained);
    } else {
      sources.push(
        ...frame.refresh(file.path, "inline-sources", moduleInlineServerCallableSources(file)),
      );
    }
  }
  return Object.freeze(sources);
}

/** An inline site as the named declaration the callable analysis reads. */
function inlineAnalysisDeclarationV1(source: InlineServerCallableSourceV1): NormNode {
  return Object.freeze(
    nodeOf({
      ...source.declaration,
      kind: "InlineServerCallableDecl",
      atoms: Object.freeze([source.analysisName]),
    }),
  ) as NormNode;
}

interface ServerCallableRosterAnalysisV1 {
  /** Closures of the named roots only. */
  readonly named: readonly ProjectCallableClosure[];
  readonly inlineByCallableId: ReadonlyMap<string, ProjectCallableClosure>;
  readonly storeSummaries?: ProjectCallableAnalysis["storeSummaries"];
  readonly stores?: ProjectCallableAnalysis["stores"];
}

const SERVER_CALLABLE_ROSTER_VIEWS = new WeakMap<
  ProjectCallableAnalysis,
  ServerCallableRosterAnalysisV1
>();

/**
 * One project callable pass over the named roots and every inline site. Each
 * anonymous inline function is analyzed as a named InlineServerCallableDecl:
 * the two share their child fields (pinned by INLINE_SERVER_CHILD_SLOTS), and
 * the named form carries only its analysis name. That name is outside the
 * binding namespace, so the copy is unchecked and keeps the inline function's
 * id as its analysis cache key.
 */
function analyzeServerCallableRoster(
  project: ServerCallableProjectV1,
  namedRoots: readonly ProjectCallableRoot[],
  inline: readonly InlineServerCallableSourceV1[],
  frame: ServerAnalysisFrameV1 | undefined,
  effectsAnalysis: boolean,
): ServerCallableRosterAnalysisV1 {
  const inlineByAnalysisName = new Map(
    inline.map((source) => [source.analysisName, source] as const),
  );
  let analysis: ProjectCallableAnalysis;
  try {
    analysis = analyzeProjectServerCallablesWith(
      project,
      Object.freeze([
        ...namedRoots,
        ...inline.map((source) =>
          Object.freeze({
            modulePath: source.file.path,
            localName: source.analysisName,
          }),
        ),
      ]),
      Object.freeze(
        inline.map((source) =>
          Object.freeze({
            modulePath: source.file.path,
            declaration: inlineAnalysisDeclarationV1(source),
            occurrencePath: source.site.nodePath,
            analysisName: source.analysisName,
          }),
        ),
      ),
      frame,
      effectsAnalysis,
    );
  } catch (error) {
    const source =
      error instanceof ProjectCallableAnalysisError
        ? inlineByAnalysisName.get(error.repair.params.route)
        : undefined;
    if (source !== undefined && error instanceof ProjectCallableAnalysisError) {
      const helper = error.repair.params.helper;
      throw new ProjectCallableAnalysisError(
        { modulePath: source.file.path, localName: source.site.subject.ownerName },
        helper,
        error.repair.id === "call-project-helper-directly"
          ? `inline server callable uses imported helper ${JSON.stringify(helper)} as data`
          : error.detail,
        error.repair.id,
      );
    }
    throw error;
  }
  const retained = SERVER_CALLABLE_ROSTER_VIEWS.get(analysis);
  if (retained !== undefined) return retained;
  const named: ProjectCallableClosure[] = [];
  const inlineByCallableId = new Map<string, ProjectCallableClosure>();
  for (const closure of analysis.closures) {
    const source = inlineByAnalysisName.get(closure.root.localName);
    if (source === undefined) named.push(closure);
    else inlineByCallableId.set(source.callableId, closure);
  }
  for (const source of inline) {
    if (!inlineByCallableId.has(source.callableId)) {
      throw new PublishError(
        `inline server callable ${JSON.stringify(source.site.subject.ownerName)} has no callable analysis`,
      );
    }
  }
  const view = Object.freeze({
    named: Object.freeze(named),
    inlineByCallableId,
    ...(analysis.storeSummaries === undefined ? {} : { storeSummaries: analysis.storeSummaries }),
    ...(analysis.stores === undefined ? {} : { stores: analysis.stores }),
  });
  SERVER_CALLABLE_ROSTER_VIEWS.set(analysis, view);
  return view;
}

/** Inline server function occurrence subject -> stable callable identity, without source offsets. */
export async function inlineServerCallableId(
  subject: InlineServerFunctionOccurrenceSubject,
): Promise<string> {
  return nativeDirectiveFunctionId(subject);
}

export interface ServerOperationVersionSource {
  readonly declarationId: string;
  readonly transport: NonNullable<ReturnType<typeof reifyServerFunctionTransport>>;
  readonly effects: CallableEffects;
  readonly reachableDeclarationIds: readonly string[];
  /** Absent for the whole-handler default, whose identity is unchanged. */
  readonly commit?: "autocommit";
}

/** Whether an effect row writes. */
export function writeShapedEffectV1(effect: string): boolean {
  return effect.startsWith("writes ") || effect.startsWith("writes:") || effect.includes(".write");
}

/** A named server root's effective commit mode, for the emitted boundary and its refusal. */
interface ServerCommitModeV1 {
  readonly mode: "autocommit" | "transaction";
  /** A `"use server"` function; an HTTP handler called directly runs in its caller's mode. */
  readonly serverFunction: boolean;
  /**
   * The closure writes, as effects analysis shows. A function that only reads has no mode for a
   * caller to cross. Off mode has no static write fact: false, and crossings refuse at run time.
   */
  readonly writes: boolean;
}

/** An inline server function's mode, for the refusals its closure and its site need. */
interface InlineServerCommitSiteV1 {
  readonly callableId: string;
  readonly modulePath: string;
  readonly nodePath: readonly number[];
  readonly mode: ServerCommitModeV1["mode"];
  readonly writes: boolean;
  /**
   * Set when no boundary can be emitted for the site, because it is not the initializer of a
   * top-level `const`: the top-level names it sits under. Server code that holds it calls a plain
   * closure.
   */
  readonly unboundUnder?: readonly string[];
}

export interface ServerCommitTableV1 {
  /** Keyed `modulePath\0localName`. */
  readonly named: ReadonlyMap<string, ServerCommitModeV1>;
  readonly inline: readonly InlineServerCommitSiteV1[];
}

const NO_SERVER_COMMIT_MODES: ServerCommitTableV1 = Object.freeze({
  named: new Map(),
  inline: Object.freeze([]),
});

const SERVER_COMMIT_MODES = new WeakMap<ProjectCallableAnalysis, ServerCommitTableV1>();

/** Empty when no function of the project is immediate. */
export function serverCommitTableV1(
  analysis: ProjectCallableAnalysis | undefined,
): ServerCommitTableV1 {
  return (
    (analysis === undefined ? undefined : SERVER_COMMIT_MODES.get(analysis)) ??
    NO_SERVER_COMMIT_MODES
  );
}

/** `"use autocommit"` on a query source (KST_COMMIT_DIRECTIVE_INVALID): a query writes nothing and has no mode. */
class QueryCommitDirectiveError extends Error {
  readonly code = "KST_COMMIT_DIRECTIVE_INVALID" as const;
  readonly fault = "user" as const;
  readonly repair: Readonly<{
    id: "fix-commit-directive";
    params: Readonly<{ file: string; directive: "use autocommit"; reason: "query" }>;
  }>;
  constructor(file: string) {
    super(
      `KST_COMMIT_DIRECTIVE_INVALID: "use autocommit" in ${file} is on a query source, which writes nothing`,
    );
    this.name = "QueryCommitDirectiveError";
    this.repair = Object.freeze({
      id: "fix-commit-directive",
      params: Object.freeze({ file, directive: "use autocommit", reason: "query" }),
    });
  }
}

/** The `execution.commit` of a non-query server function, its directive over the project default. */
function operationCommitV1(
  declaration: NormNode,
  defaultCommit: "autocommit" | undefined,
): "autocommit" | undefined {
  const directive = commitDirectiveOfServerCallableV1(declaration);
  return directive === "use autocommit" || (directive === undefined && defaultCommit !== undefined)
    ? "autocommit"
    : undefined;
}

function serverCommitModesOfRosterV1(
  project: ServerCallableProjectV1,
  closures: readonly ProjectCallableClosure[],
  /** Inline callables: `const f = async () => { "use server" }` is directly callable by name. */
  inline: readonly {
    readonly file: { readonly path: string; readonly module: { readonly nf: NormNode } };
    readonly site: { readonly nodePath: readonly number[] };
    readonly declaration: NormNode;
    readonly callableId: string;
    readonly effects: CallableEffects;
  }[],
  defaultCommit: "autocommit" | undefined,
  /** `admission.effectsAnalysis`: off mode states no write fact. */
  effectsAnalysis: boolean,
): ServerCommitTableV1 {
  if (
    defaultCommit === undefined &&
    !project.files.some((file) =>
      commitDirectiveRowsV1(file.module.nf).some((row) => row.directive === "use autocommit"),
    )
  ) {
    return NO_SERVER_COMMIT_MODES;
  }
  const modes = new Map<string, ServerCommitModeV1>();
  const sites: InlineServerCommitSiteV1[] = [];
  const modeOf = (directive: string | undefined): ServerCommitModeV1["mode"] =>
    directive === "use autocommit" || (directive === undefined && defaultCommit !== undefined)
      ? "autocommit"
      : "transaction";
  const writes = (effects: CallableEffects): boolean =>
    effectsAnalysis && [...effects.direct, ...effects.transitive].some(writeShapedEffectV1);
  for (const { file, site, declaration, callableId, effects } of inline) {
    const owner = nodeAtPath(file.module.nf, site.nodePath.slice(0, 1));
    const mode = modeOf(commitDirectiveOfServerCallableV1(declaration));
    const bound = owner !== undefined && VarDecl.is(owner) && VarDecl.init(owner) === declaration;
    sites.push(
      Object.freeze({
        callableId,
        modulePath: file.path,
        nodePath: site.nodePath,
        mode,
        writes: writes(effects),
        ...(bound
          ? {}
          : { unboundUnder: owner === undefined ? [] : [...declarationLocalNames(owner)] }),
      }),
    );
    if (bound) {
      modes.set(
        `${file.path}\0${declarationLocalNames(owner)[0]}`,
        Object.freeze({ mode, serverFunction: true, writes: writes(effects) }),
      );
    }
  }
  const files = new Map(project.files.map((file) => [file.path, file.module] as const));
  for (const closure of closures) {
    const module = files.get(closure.root.modulePath);
    if (module === undefined) continue;
    const { localName } = closure.root;
    const declaration =
      module.serverFunctionNodes.get(localName) ?? module.serverTierFnNodes.get(localName);
    const directive =
      declaration === undefined
        ? commitDirectiveOfFunctionV1(module.nf, localName)
        : commitDirectiveOfServerCallableV1(declaration);
    modes.set(
      `${closure.root.modulePath}\0${localName}`,
      Object.freeze({
        mode: modeOf(directive),
        serverFunction: declaration !== undefined,
        // A named closure's effects stop at an inline callable it calls.
        writes:
          writes(closure.effects) ||
          closure.reachedDeclarations.some(
            (reached) => modes.get(`${reached.modulePath}\0${reached.localName}`)?.writes === true,
          ),
      }),
    );
  }
  return Object.freeze({ named: modes, inline: Object.freeze(sites) });
}

/** Canonical version owner shared by production derivation and exact fixtures. */
export async function serverOperationVersion(
  source: ServerOperationVersionSource,
  pins: ArtifactPins,
): Promise<string> {
  try {
    return await nativeOperationVersion(source, pins);
  } catch (error) {
    if (error instanceof NativeQueryIdentityError) {
      throw new PublishError(error.message);
    }
    throw error;
  }
}

/**
 * Pure project-level operation artifact derivation over already-admitted NF.
 * Native action occurrences are joined by resolved declaration identity.
 * The canonical data-operations entry carries native reference reachability;
 * operation rows carry only the shared execution catalog.
 */
export async function deriveServerOperations(
  project: DerivedProject,
  declIndex: DeclIndex,
  artifactPins: ArtifactPins,
  native?: Readonly<{
    readonly view: NativeFactsViewV1;
    readonly roots: NativeServerRootsV1;
    /** Server functions an ordinary owner calls directly (`nativeDirectServerCallTargetsV1`). */
    readonly directTargets: ReadonlySet<string>;
    /** HTTP handler functions: analyzed roots without operation rows. */
    readonly httpRoots?: readonly ProjectCallableRoot[];
  }>,
  /** Retained per-module contributions; absent, every row is derived. */
  frame?: ServerAnalysisFrameV1,
  /** `data.database.commit`: the project default of a function without a directive. */
  defaultCommit?: "autocommit",
  /** `admission.effectsAnalysis`; false derives the open-authority twin. */
  effectsAnalysis = true,
): Promise<ServerOperationDerivation> {
  const pins = Object.freeze({
    programId: artifactPins.programId,
    activationId: artifactPins.activationId,
  });
  // Rows carry no program id (the artifact carries the pins once); their versions read the
  // activation id.
  const pinsKey = pins.activationId;
  // A row is a function of its closure, its root declaration (whose id names its transport and
  // name, so the contract's meaning), its callable id (`path#name`, or the inline site's id), its
  // commit mode and the activation id. A closure is reused only while what it read holds (its read
  // key, which names the root declaration's id, or else the ids of the modules it read), so the
  // row derived from it is reused while the rest holds:
  // an edit the callable does not read keeps the row, and any edit to what it reads derives it
  // again. On the live path the host does not re-derive a row, so this condition is its freshness.
  const rowOf = async (
    closure: ProjectCallableClosure,
    commit: "autocommit" | undefined,
    declarationId: string,
    callableId: string,
    derive: () => Promise<ServerOperationArtifactRow>,
  ): Promise<ServerOperationArtifactRow> => {
    if (frame === undefined) return derive();
    const slot = SERVER_OPERATION_ROW_BY_CLOSURE.get(closure);
    if (
      slot?.pinsKey === pinsKey &&
      slot.row.contract.execution.commit === commit &&
      slot.row.declarationId === declarationId &&
      slot.row.callableId === callableId
    ) {
      return slot.row;
    }
    const row = await derive();
    SERVER_OPERATION_ROW_BY_CLOSURE.set(closure, Object.freeze({ pinsKey, row }));
    return row;
  };
  // Each Router query source, by its target, to the query call naming it; and the targets a Router
  // action names as its source, which makes them operations too.
  const inlineQueryCalls = new Map<
    string,
    { readonly path: string; readonly occurrence: readonly number[] }
  >();
  const actionSourceTargets = new Set<string>();
  for (const file of native === undefined ? [] : project.files) {
    const queries = new Set(
      native!.view
        .calls(file.path)
        .filter((call) => call.native?.kind === "query")
        .map((call) => call.occurrence.join(".")),
    );
    for (const site of native!.view.argumentSites(file.path)) {
      if (site.role !== "server-callable") continue;
      const key = nativeTargetKeyV1(site.target);
      if (!queries.has(site.call.join("."))) actionSourceTargets.add(key);
      else inlineQueryCalls.set(key, { path: file.path, occurrence: site.call });
    }
  }
  const directTargets = native?.directTargets ?? new Set<string>();
  const inline = inlineServerCallableSources(project, frame);
  const inlineSources = inline.map((source) => {
    const sourceKey =
      native === undefined
        ? undefined
        : nativeTargetKeyV1(native.view.targetAt(source.file.path, source.site.nodePath));
    const call = sourceKey === undefined ? undefined : inlineQueryCalls.get(sourceKey);
    // A query source is also an operation when ordinary code calls it directly or an action names it.
    const operation =
      call === undefined || directTargets.has(sourceKey!) || actionSourceTargets.has(sourceKey!);
    return { ...source, call, operation };
  });
  const roster = analyzeServerCallableRoster(
    project,
    namedServerCallableRoots(project, native?.roots, native?.httpRoots),
    inline,
    frame,
    effectsAnalysis,
  );
  // The memo is a plain producer result; each operation derivation gets its
  // own provenance-bearing wrapper so a later pin set cannot restamp it.
  const callableAnalysis: ProjectCallableAnalysis = Object.freeze({
    closures: roster.named,
    ...(roster.storeSummaries === undefined ? {} : { storeSummaries: roster.storeSummaries }),
    ...(roster.stores === undefined ? {} : { stores: roster.stores }),
  });
  SERVER_COMMIT_MODES.set(
    callableAnalysis,
    serverCommitModesOfRosterV1(
      project,
      roster.named,
      inlineSources.flatMap(({ file, site, declaration, callableId }) => {
        const effects = roster.inlineByCallableId.get(callableId)?.effects;
        return effects === undefined ? [] : [{ file, site, declaration, callableId, effects }];
      }),
      defaultCommit,
      effectsAnalysis,
    ),
  );
  const closuresByRoot = new Map(
    callableAnalysis.closures.map((closure) => [closureKey(closure.root), closure] as const),
  );
  const inlineEffectsByDeclaration = roster.inlineByCallableId;
  const serverOperations: ServerOperationArtifactRow[] = [];
  const nativeRouterQueryCallables: ServerOperationArtifactRow[] = [];
  const nativeInvocationRoots = new Set(
    (native?.roots.invocation ?? []).map((row) => `${row.key.modulePath}\0${row.key.localName}`),
  );
  const nativeQueryRoots = new Map<string, NativeServerRootsV1["query"][number]>(
    (native?.roots.query ?? []).map(
      (root) => [`${root.key.modulePath}\0${root.key.localName}`, root] as const,
    ),
  );

  for (const file of project.files) {
    const candidates = new Map(file.module.serverFunctionNodes);
    for (const [name, declaration] of file.module.serverTierFnNodes) {
      const nativeKey = `${file.path}\0${name}`;
      if (nativeInvocationRoots.has(nativeKey) || nativeQueryRoots.has(nativeKey)) {
        candidates.set(name, declaration);
      }
    }
    for (const [name, declaration] of candidates) {
      const nativeKey = `${file.path}\0${name}`;
      // Direct server-reference calls and named Router-action sources share the same
      // canonical operation row. Query-only roots stay in the internal
      // callable roster and acquire no operation authority by adjacency.
      const operationReachable = nativeInvocationRoots.has(nativeKey);
      const queryRoot = nativeQueryRoots.get(nativeKey);
      const queryReachable = queryRoot !== undefined;
      if (!operationReachable && !queryReachable) {
        continue;
      }
      const parts =
        retainedServerCallableParts(declaration) ?? compiledServerCallableParts(declaration);
      const transport = reifyServerFunctionTransport(declaration);
      const record = declIndex.decls.get({
        modulePath: file.path,
        localName: name,
      });
      if (parts === null || transport === null || record === undefined) {
        throw new PublishError(
          `server operation derivation refused: admitted declaration ${JSON.stringify(name)} ` +
            "could not be projected",
        );
      }
      const recordKey = canonicalDeclKey(record.key);
      const analysis = closuresByRoot.get(recordKey);
      if (analysis === undefined) {
        throw new PublishError(
          `server operation derivation refused: admitted declaration ${JSON.stringify(name)} ` +
            "is absent from the accepted call/effect graph",
        );
      }
      if (queryReachable && commitDirectiveOfServerCallableV1(declaration) === "use autocommit") {
        throw new QueryCommitDirectiveError(file.path);
      }
      // One row serves a query source and any direct call of it, and a query has no mode.
      const commit = queryReachable ? undefined : operationCommitV1(declaration, defaultCommit);
      const row = await rowOf(
        analysis,
        commit,
        declaration.id,
        record.runtimeIdentity,
        async () => {
          const version = await serverOperationVersion(
            {
              declarationId: declaration.id,
              transport,
              effects: analysis.effects,
              reachableDeclarationIds: closureReachableIds(analysis),
              ...(commit === undefined ? {} : { commit }),
            },
            pins,
          );
          const contract: ServerCallableContract = Object.freeze({
            callableId: record.runtimeIdentity,
            version,
            args: transport.args,
            result: transport.result,
            meaning: parts.name,
            effects: analysis.effects,
            authorization: Object.freeze({
              narrowing: OPERATION_NARROWING,
            }),
            execution: Object.freeze({
              vehicle: EXECUTION_VEHICLE,
              meteringPolicy: METERING_POLICY,
              ...(commit === undefined ? {} : { commit }),
            }),
          });
          const derived = Object.freeze({
            declarationId: declaration.id,
            callableId: record.runtimeIdentity,
            operationVersion: version,
            capabilityImports: analysis.capabilityImports,
            contract,
            projection: Object.freeze({
              kind: "server-function-ref",
              callableId: record.runtimeIdentity,
            }),
          });
          SERVER_OPERATION_SOURCE_PATHS.set(derived, file.path);
          SERVER_OPERATION_CONTRIBUTOR_PATHS.set(
            derived,
            canonicalStrings([
              analysis.root.modulePath,
              ...analysis.reachedDeclarations.map((reached) => reached.modulePath),
              ...(analysis.reachedStatements ?? []).map((reached) => reached.modulePath),
            ]),
          );
          return derived;
        },
      );
      if (operationReachable) serverOperations.push(row);
      if (queryReachable) nativeRouterQueryCallables.push(row);
    }
  }

  for (const { file, site, declaration, callableId, call, operation } of inlineSources) {
    const projection = call === undefined ? "operation" : "query";
    const transport = declaration === undefined ? null : reifyServerFunctionTransport(declaration);
    if (declaration === undefined || transport === null) {
      throw new PublishError(
        `server operation derivation refused: inline ${projection} source ` +
          `${JSON.stringify(site.subject)} could not be projected`,
      );
    }
    const analysis = inlineEffectsByDeclaration.get(callableId);
    if (analysis === undefined) {
      throw new PublishError(
        `server operation derivation refused: inline ${projection} source ` +
          `${JSON.stringify(site.subject)} is absent from the canonical call/effect graph`,
      );
    }
    if (call !== undefined && commitDirectiveOfServerCallableV1(declaration) === "use autocommit") {
      throw new QueryCommitDirectiveError(file.path);
    }
    const commit = call !== undefined ? undefined : operationCommitV1(declaration, defaultCommit);
    const row = await rowOf(analysis, commit, declaration.id, callableId, async () => {
      const version = await serverOperationVersion(
        {
          declarationId: declaration.id,
          transport,
          effects: analysis.effects,
          reachableDeclarationIds: closureReachableIds(analysis),
          ...(commit === undefined ? {} : { commit }),
        },
        pins,
      );
      const contract: ServerCallableContract = Object.freeze({
        callableId,
        version,
        args: transport.args,
        result: transport.result,
        meaning: site.subject.ownerName,
        effects: analysis.effects,
        authorization: Object.freeze({
          narrowing: OPERATION_NARROWING,
        }),
        execution: Object.freeze({
          vehicle: EXECUTION_VEHICLE,
          meteringPolicy: METERING_POLICY,
          ...(commit === undefined ? {} : { commit }),
        }),
      });
      const derived = Object.freeze({
        declarationId: declaration.id,
        callableId,
        operationVersion: version,
        capabilityImports: analysis.capabilityImports,
        contract,
        projection: Object.freeze({ kind: "server-function-ref", callableId }),
      });
      SERVER_OPERATION_SOURCE_PATHS.set(derived, file.path);
      SERVER_OPERATION_CONTRIBUTOR_PATHS.set(
        derived,
        canonicalStrings([
          file.path,
          ...analysis.reachedDeclarations.map((reached) => reached.modulePath),
          ...(analysis.reachedStatements ?? []).map((reached) => reached.modulePath),
        ]),
      );
      return derived;
    });
    if (operation) serverOperations.push(row);
    if (call !== undefined) nativeRouterQueryCallables.push(row);
  }

  serverOperations.sort((left, right) =>
    canonicalBytewiseCompare(left.callableId, right.callableId),
  );
  nativeRouterQueryCallables.sort((left, right) =>
    canonicalBytewiseCompare(left.callableId, right.callableId),
  );
  const admittedServerOperations = Object.freeze(serverOperations);
  const admittedNativeRouterQueryCallables = Object.freeze(nativeRouterQueryCallables);
  const derivation = Object.freeze({
    project,
    pins: Object.freeze({ ...pins }),
  });
  SERVER_OPERATION_DERIVATION_ROSTERS.set(admittedServerOperations, derivation);
  SERVER_OPERATION_DERIVATION_ROSTERS.set(admittedNativeRouterQueryCallables, derivation);
  registerCallableAnalysisV1(callableAnalysis, derivation, new Map(inlineEffectsByDeclaration));
  return Object.freeze({
    serverOperations: admittedServerOperations,
    nativeRouterQueryCallables: admittedNativeRouterQueryCallables,
    callableAnalysis,
  });
}
