/**
 * Interpreted successor preparation.
 *
 * The preparer's work items (`scheduleInvalidationV1`, unchanged: the ESM affected set) drive an
 * owner-phase cutoff loop here. A successor re-prepares an interpreted module's unit only when the
 * module has its own reason, an interface summary it reads changed, or a non-summary input of its
 * unit changed (ownership, cross-host, operation, query, server, site or candidate rows); every
 * other unit, its summary, effect rows and issuer facts are reused from the predecessor's basis.
 *
 * - {@link interpretedSuccessorV1}: the loop over an {@link InterpretedFactsPortV1} and one
 *   {@link InterpretedProjectionProducerV1} per projection. Missing or incompatible bases are cold
 *   with an explicit reason; a warm successor that prepares every unit reports `whole-program`.
 *   It composes {@link interpretedSuccessorStageV1} (selection, graph, walk),
 *   {@link prepareInterpretedProjectionV1} per projection, and {@link interpretedSuccessorBasisOfV1},
 *   so an owner pass can settle its projections apart.
 * - {@link interpretedGraphRowsV1}: one module's rows of the declaration reference graph
 *   (`@karst/nf-interpreter` `deriveNfProjections` walks them for ownership and program-style
 *   entry ids);
 * - {@link ServerIdentityIndexV1}: which client units name which server identities, so a changed
 *   identity re-prepares exactly its callers.
 * - {@link InterpretedUnitStoreV1}: with a unit store (an owner provider's), each unit preparation
 *   records what it asked ({@link InterpretedUnitReadsV1}); a dirty unit whose input key and every
 *   recorded answer are equal now takes the stored unit instead of being prepared.
 */

import {
  composeRecordEffects,
  sameLinkedUnitEffectsV1,
  type LinkedImportedEffectV1,
  type RecordEffectsResult,
  type LinkedUnitEffectsResult,
} from "@karst/nf-effects";
import {
  canonicalBytewiseCompare,
  canonicalJsonEqual,
  canonicalJsonText,
  hashCanonicalId,
} from "@karst/crypto";
import { reuseAssertEnabled, workCount, workTimed } from "@karst/crypto/work";
import {
  admitNfRecordView,
  admittedNfClaimOwnerV1,
  deriveNfProjections,
  nfInitializationDependencies,
  nfUnitDynamicImports,
  nfInitializationOrder,
  nfModuleGraphRows,
  isCompiledCallableServerRoot,
  nfResolutionOfModules,
  prepareNfRecord,
  prepareNfUnit,
  qualifyNfRecordAtIssuer,
  updateNfRecord,
  validateNfRecordTables,
  type NfTemplateFillCoverageV1,
  type NfDeclarationGraph,
  type NfDeclarationReferenceV1,
  type NfIssuerQualificationState,
  type NfModuleGraphRowsV1,
  type NfModuleProjectionV1,
  type PreparedNfRecord,
  type NfPreparedUnit,
  type NfProjectionBasis,
  type NfProjectionChanges,
  type NfProjectionState,
  type NfResolutionIndex,
  type NfUnitEffectsSourceV1,
  type NfUnitInput,
  type NfUnitResult,
  type NfProjections,
  type NfServerEntry,
  type QualifiedSharedNfExecution,
} from "@karst/nf-interpreter";
import { nativeModuleFactsV1 } from "@karst/nf-transform";
import {
  declarationLocalNames,
  isCanonicalProjectModulePath,
  isProjectSpecifier,
  moduleStatements,
  resolveSpecifier,
  type BindingRef,
  type CrossHostLinkRequirement,
  type DeclKey,
  type DeclRecord,
  type EnvironmentBindingRequirement,
  type ExternalPartitionDependency,
  type InterpreterProfile,
  type ModuleExecutor,
  type NfCrossHostRowV1,
  type NfDiagnostic,
  type NfExternalTargetRowV1,
  type NfOperationStubRowV1,
  type NfProjectEnvelope,
  type NfQueryReadRowV1,
  type NfQueryStubRowV1,
  type NfActionStubRowV1,
  type NfRecordProfileV1,
  type NfServerRowsV1,
  type NfSummaryEffectV1,
  type NfUnitV1,
  type NormNode,
  type PartitionManifest,
  type SharedCallGrant,
  type SharedHostBinding,
  type SharedNfExecutionProfile,
} from "@karst/nf-core";
import { Arrow, FuncDecl, FunctionExpr, SideEffectImport, VarDecl } from "@karst/nf-core/nodes";
import type { AuthoredSiteRosterRow } from "@karst/atlas";

import type { InvalidationWorkItemV1 } from "./semantic-invalidation-basis.js";

// ---------------------------------------------------------------------------------------------
// Declaration graph rows from the fact index

/** What one module's graph rows read: its NF, and resolution by binding identity. */
export interface InterpretedGraphFactsV1 {
  module(path: string): NormNode | undefined;
  /** The module's import rows (`InterpretedFactsPortV1.imports`). */
  imports(path: string): EnvelopeFile["imports"] | undefined;
  readonly resolution: NfResolutionIndex;
  /** See `InterpretedFactsPortV1.serverOnlyModule`. */
  serverOnlyModule?(path: string): boolean;
  /** See `InterpretedFactsPortV1.compiledServerLinks`. */
  readonly compiledServerLinks?: boolean;
  /** Whether the server runs interpreted module `path` compiled (`NfModuleGraphRowsV1.compiledServer`). */
  compiledServerModule?(path: string): boolean;
}

/** Per statement position: the module-scope names it references, in first-use order. */
type StatementNames = ReadonlyMap<number, readonly string[]>;

const STATEMENT_NAMES = new WeakMap<NormNode, StatementNames>();

/**
 * The module-scope names each top-level statement of `module` reads, from the local reference
 * facts (`nativeModuleFactsV1`, the rows the fact view's `references` resolves):
 *
 * - only uses whose binding is declared at module scope (`scope = []`): a top-level
 *   declaration or import local. Parameters, nested and block-scoped bindings, props and free
 *   globals drop out;
 * - the binding is the edge, never its resolved value: `const a = b` is an edge to `a`, which
 *   value resolution (`ownInitializer`) would follow to `b`;
 * - a component tag is a use of its root binding; a Router wrapper names its handle import;
 * - a linked view's inline site is a reference to its appended server function, whose
 *   own statement holds the site's body.
 *
 * Returned tags and returned calls (`renderEdges`) are `references` rows already. A pure function
 * of the module node, cached by it.
 */
function statementNames(module: NormNode): StatementNames {
  const known = STATEMENT_NAMES.get(module);
  if (known !== undefined) return known;
  const names = new Map<number, string[]>();
  for (const reference of nativeModuleFactsV1(module).references) {
    const binding = reference.resolvedBy;
    if (binding === undefined || binding.scope.length !== 0) continue;
    const position = reference.occurrence[0]!;
    const row = names.get(position);
    if (row === undefined) names.set(position, [reference.name]);
    else if (!row.includes(reference.name)) row.push(reference.name);
  }
  STATEMENT_NAMES.set(module, names);
  return names;
}

/**
 * Graph rows of interpreted module `path`: its statements as `nfModuleGraphRows` nodes,
 * each reference resolved by binding identity (`resolution.local ?? resolution.imported`). The
 * local part is cached by module node; resolution is read on every call, so a caller rebuilds
 * the rows of every module whose NF, import rows or resolution changed.
 */
export function interpretedGraphRowsV1(
  facts: InterpretedGraphFactsV1,
  path: string,
): NfModuleGraphRowsV1 {
  const module = facts.module(path);
  if (module === undefined) throw new Error(`interpreted graph rows: no module ${path}`);
  const names = statementNames(module);
  return nfModuleGraphRows(
    path,
    module,
    (_statement, position) => {
      const references: NfDeclarationReferenceV1[] = [];
      for (const name of names.get(position) ?? []) {
        const target = facts.resolution.local(path, name) ?? facts.resolution.imported(path, name);
        if (target === undefined) continue;
        const declaration =
          facts.compiledServerLinks === true
            ? facts.resolution.declaration(target)?.declaration
            : undefined;
        references.push(
          declaration !== undefined && isCompiledCallableServerRoot(declaration)
            ? { name, target, callableServerTarget: true }
            : { name, target },
        );
      }
      return references;
    },
    facts.imports(path) ?? [],
    facts.serverOnlyModule?.(path) === true,
    facts.compiledServerModule?.(path) === true,
  );
}

// ---------------------------------------------------------------------------------------------
// Server identities by reverse reachability

/**
 * A server identity a client unit names:
 *
 * - `entry:<entryId>`: a cross-host row's program-style entry id (closure digest of the root);
 * - `operation:<serverReferenceId>`: an operation stub row;
 * - `query:<queryId>@<queryVersion>`: a query stub row (the version hashes the reachable bodies);
 * - `operation-binding:` / `query-source:`: the rest of a stub row a unit copies (the operation's
 *   binding, the query's source reference), so a change there finds its callers even when the
 *   reference id and query version stay.
 */
export type ServerIdentityKeyV1 = string;

export const serverIdentityKeyV1 = Object.freeze({
  entry: (entryId: string): ServerIdentityKeyV1 => `entry:${entryId}`,
  operation: (serverReferenceId: string): ServerIdentityKeyV1 => `operation:${serverReferenceId}`,
  query: (queryId: string, queryVersion: string): ServerIdentityKeyV1 =>
    `query:${queryId}@${queryVersion}`,
  operationBinding: (serverReferenceId: string, binding: unknown): ServerIdentityKeyV1 =>
    `operation-binding:${canonicalJsonText([serverReferenceId, binding])}`,
  querySource: (queryId: string, sourceServerReferenceId: string): ServerIdentityKeyV1 =>
    `query-source:${canonicalJsonText([queryId, sourceServerReferenceId])}`,
});

/** The rows of a unit that name server identities. */
export type IdentityRowsV1 = Pick<NfUnitV1, "projection" | "crossHost" | "operations" | "queries"> &
  Partial<Pick<NfUnitV1, "actions">>;

/** The identities client unit `unit` names, sorted and unique. A server unit names none. */
function clientUnitIdentityKeysV1(unit: IdentityRowsV1): readonly ServerIdentityKeyV1[] {
  if (unit.projection !== "client") return [];
  const keys = new Set<ServerIdentityKeyV1>();
  for (const row of unit.crossHost) keys.add(serverIdentityKeyV1.entry(row.entryId));
  for (const row of unit.operations) {
    keys.add(serverIdentityKeyV1.operation(row.serverReferenceId));
    keys.add(serverIdentityKeyV1.operationBinding(row.serverReferenceId, row.binding));
  }
  for (const row of unit.queries) {
    keys.add(serverIdentityKeyV1.query(row.queryId, row.queryVersion));
    keys.add(serverIdentityKeyV1.querySource(row.queryId, row.sourceServerReferenceId));
  }
  for (const row of unit.actions ?? []) {
    keys.add(serverIdentityKeyV1.operation(row.binding.serverReferenceId));
    keys.add(serverIdentityKeyV1.operationBinding(row.binding.serverReferenceId, row.binding));
  }
  return Object.freeze([...keys].sort());
}

/**
 * Reverse index from server identity to the client units naming it. Built from units: cold over
 * every client unit, warm by replacing the re-prepared ones. Application operation and query ids are
 * owned by the executable projection; the successor only compares them with the predecessor's
 * and asks this index for the callers of the ones that went away.
 */
export interface ServerIdentityIndexV1 {
  /** Identity → client unit paths naming it. */
  readonly callers: ReadonlyMap<ServerIdentityKeyV1, ReadonlySet<string>>;
  /** Client unit path → the identities it names. */
  readonly named: ReadonlyMap<string, readonly ServerIdentityKeyV1[]>;
}

const EMPTY_SERVER_IDENTITY_INDEX_V1: ServerIdentityIndexV1 = Object.freeze({
  callers: new Map(),
  named: new Map(),
});

/**
 * `index` with the units of `changed` replaced (`null` removes a path). A server unit or a client
 * unit naming nothing leaves no row.
 */
export function updateServerIdentityIndexV1(
  index: ServerIdentityIndexV1,
  changed: Iterable<readonly [string, IdentityRowsV1 | null]>,
): ServerIdentityIndexV1 {
  const callers = new Map(index.callers);
  const named = new Map(index.named);
  // Copied sets of the keys this update touches; a key emptied and named again keeps its copy.
  const copies = new Map<ServerIdentityKeyV1, Set<string>>();
  const callersOf = (key: ServerIdentityKeyV1): Set<string> => {
    let paths = copies.get(key);
    if (paths === undefined) {
      paths = new Set(callers.get(key));
      copies.set(key, paths);
      callers.set(key, paths);
    }
    return paths;
  };
  for (const [path, unit] of changed) {
    for (const key of named.get(path) ?? []) callersOf(key).delete(path);
    named.delete(path);
    const keys = unit === null ? [] : clientUnitIdentityKeysV1(unit);
    if (keys.length === 0) continue;
    named.set(path, keys);
    for (const key of keys) callersOf(key).add(path);
  }
  for (const [key, paths] of copies) if (paths.size === 0) callers.delete(key);
  return Object.freeze({ callers, named });
}

/** The cold index over every unit of a projection. */
export function serverIdentityIndexV1(
  units: Iterable<readonly [string, IdentityRowsV1]>,
): ServerIdentityIndexV1 {
  return updateServerIdentityIndexV1(EMPTY_SERVER_IDENTITY_INDEX_V1, units);
}

/** Client unit paths naming any of `stale`, sorted: the units whose rows must be prepared again. */
export function identityCallersV1(
  index: ServerIdentityIndexV1,
  stale: Iterable<ServerIdentityKeyV1>,
): readonly string[] {
  const paths = new Set<string>();
  for (const key of stale) for (const path of index.callers.get(key) ?? []) paths.add(path);
  return Object.freeze([...paths].sort());
}

/**
 * Identities of the predecessor that the successor no longer has. Each one's callers name a stale
 * id. A new id's callers are prepared for their own reasons, except a module-scope grant's holder
 * (`InterpretedProjectionProducerV1.holders`).
 */
export function staleServerIdentitiesV1(
  before: Iterable<ServerIdentityKeyV1>,
  after: ReadonlySet<ServerIdentityKeyV1>,
): readonly ServerIdentityKeyV1[] {
  const stale = new Set<ServerIdentityKeyV1>();
  for (const key of before) if (!after.has(key)) stale.add(key);
  return Object.freeze([...stale].sort());
}

// ---------------------------------------------------------------------------------------------
// Facts port

type EnvelopeFile = NfProjectEnvelope["files"][number];
type OwnedRow = PartitionManifest["owned"][number];
type EntryRow = PartitionManifest["entries"][number];

/** One module's execution selection, from its own NF and the source owner's configuration. */
export type InterpretedSelectionV1 =
  | {
      readonly ok: true;
      readonly client: ModuleExecutor;
      readonly server: ModuleExecutor;
      readonly profile: InterpreterProfile;
    }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

/**
 * What the successor reads of one source basis. The application preparer
 * implements it over a `ColdFactSnapshot` (`interpretedFactsPortOfSnapshotV1`); a program
 * over its `SemanticInvalidationBasisV1` (`interpretedFactsPortOfBasisV1`). Unchanged modules must
 * keep their `NormNode` objects across bases: per-module facts are cached by node.
 */
export interface InterpretedFactsPortV1 {
  /**
   * Everything that selects execution (executor defaults, profile defaults, SSR). A different key
   * than the basis's is the `execution-configuration` cold reason.
   */
  readonly configurationKey: string;
  /** Every module path, sorted. Read only by cold preparation. */
  paths(): readonly string[];
  /** The NF of module `path`; undefined when `path` is not a module of the basis. */
  module(path: string): NormNode | undefined;
  /** The carried import rows of module `path`. */
  imports(path: string): EnvelopeFile["imports"] | undefined;
  /** Modules with a resolved module import edge to `path` (reverse resolution edges). */
  importers(path: string): readonly string[];
  /** The execution selection of module `path`. */
  selection(path: string): InterpretedSelectionV1;
  /**
   * Whether module `path` is server-only: a route file the interpreted
   * record serves HTTP entries from, or a module only HTTP handlers reach. Its every statement
   * is a server root of the declaration graph. A route file is that by its own source; a
   * handler-only module by the project's import edges, so its caller names a module whose
   * membership changed as a work item.
   */
  serverOnlyModule?(path: string): boolean;
  /**
   * Whether module `path` has a reserved capability import (`karst/db`, `karst/auth`, ...), in
   * any import form. Its server unit is that import's receiver, so it has one
   * ({@link interpretedServerUnitPathsV1}). It reads the module's own source only. Absent: none.
   */
  capabilityImports?(path: string): boolean;
  /**
   * Application projects: a client reference to a callable server root of a module compiled on both
   * hosts is a cross-host link the ESM server image serves (`callableServerTarget` graph rows).
   */
  readonly compiledServerLinks?: boolean;
}

const PORT_RESOLUTION = new WeakMap<InterpretedFactsPortV1, NfResolutionIndex>();
const IMPORT_ROWS = new WeakMap<object, ReadonlyMap<string, EnvelopeFile["imports"][number]>>();
const ENVELOPE_FILES = new WeakMap<
  NormNode,
  { readonly imports: EnvelopeFile["imports"]; readonly file: EnvelopeFile }
>();

/** The resolution index over `port`, answered per query from per-module declaration records. */
export function interpretedResolutionOfPortV1(port: InterpretedFactsPortV1): NfResolutionIndex {
  let resolution = PORT_RESOLUTION.get(port);
  if (resolution === undefined) {
    resolution = nfResolutionOfModules({
      module: (path) => port.module(path),
      importRow: (path, local) => {
        const rows = port.imports(path);
        if (rows === undefined) return undefined;
        let byLocal = IMPORT_ROWS.get(rows);
        if (byLocal === undefined)
          IMPORT_ROWS.set(rows, (byLocal = new Map(rows.map((row) => [row.local, row]))));
        return byLocal.get(local);
      },
    });
    PORT_RESOLUTION.set(port, resolution);
  }
  return resolution;
}

/** The envelope file of module `path`: one object per (module node, import rows). */
function envelopeFileOf(port: InterpretedFactsPortV1, path: string): EnvelopeFile {
  const module = port.module(path);
  const imports = port.imports(path);
  if (module === undefined || imports === undefined)
    throw new Error(`interpreted successor: no module ${path}`);
  const known = ENVELOPE_FILES.get(module);
  if (known !== undefined && known.imports === imports && known.file.path === path)
    return known.file;
  const file = Object.freeze({ path, module, imports });
  ENVELOPE_FILES.set(module, { imports, file });
  return file;
}

// ---------------------------------------------------------------------------------------------
// Producers

/** One projection's ownership, from the declaration-graph walk. */
export interface InterpretedProjectionOwnershipV1 {
  readonly projection: "client" | "server";
  /** The projection's owner rows of module `path`, by local name. */
  owned(path: string): readonly OwnedRow[];
  owns(path: string, localName: string): boolean;
  /** Modules with at least one owner row in the projection. */
  readonly ownedPaths: ReadonlySet<string>;
  /** Client-to-server links of importing module `path` (client projection; none on the server). */
  crossHostLinks(path: string): readonly CrossHostLinkRequirement[];
  /** The walk's server entries whose root module is `path` (program-style entry ids), by entry id. */
  serverEntries(path: string): readonly NfServerEntry[];
}

/** What a producer reads to build one module's rows. */
export interface InterpretedModuleContextV1 {
  readonly file: EnvelopeFile;
  readonly profile: InterpreterProfile;
  readonly ownership: InterpretedProjectionOwnershipV1;
  readonly resolution: NfResolutionIndex;
  /**
   * The interpreted modules the projection carries (less its omitted ones): a candidate row
   * binds one as internal. A `units: "run"` server record holds a unit for only some of them.
   */
  readonly sources: ReadonlySet<string>;
}

/** One module's unit-input rows besides its NF, profile and owner rows. */
export interface InterpretedModuleRowsV1 {
  readonly externalCandidates: readonly ExternalPartitionDependency[];
  readonly environmentCandidates: readonly EnvironmentBindingRequirement[];
  readonly crossHost: readonly NfCrossHostRowV1[];
  readonly operations: readonly NfOperationStubRowV1[];
  readonly queries: readonly NfQueryStubRowV1[];
  /** Client projection: module-level Router action rows. Absent: none. */
  readonly actions?: readonly NfActionStubRowV1[];
  readonly server: NfServerRowsV1 | null;
  readonly sites: readonly AuthoredSiteRosterRow[];
  /** Client projection: the module's managed query read rows (`NfUnitInput.reads`). Absent: none. */
  readonly reads?: readonly NfQueryReadRowV1[];
  /** By local slot: the refusal reported when the unit uses that candidate row. */
  readonly unsupported?: ReadonlyMap<string, NfDiagnostic>;
  /** The module's refusals, raised before any unit refusal (the client's strict placement). */
  readonly diagnostics?: readonly NfDiagnostic[];
  /** Canonical text of further inputs the unit reads (for example used ESM signatures). */
  readonly key?: string;
}

/** Server projection: one unit's effect rows (`projectLinkedUnitEffects` over its analysis). */
export interface InterpretedUnitEffectsProducerV1 {
  unit(
    source: NfUnitEffectsSourceV1,
    context: {
      /** The record entries the unit owns. */
      readonly entries: readonly EntryRow[];
      /** The effective signature of another unit's exported definition, from that unit's rows. */
      readonly imported: (target: BindingRef) => LinkedImportedEffectV1 | undefined;
    },
  ): LinkedUnitEffectsResult;
  /**
   * The collections the last `unit` call for `path` read, each with the canonical text of the
   * declarations it read; absent when that call read nothing it can name. A unit's analysis reads
   * the project's collection roster only by name, so a unit whose inputs are unchanged is prepared
   * again only when one of these names reads differently (`collectionReadNow`), not when any
   * collection changes.
   */
  collectionReads?(path: string): CollectionReadsV1 | undefined;
  /** What a collection name reads now, as `collectionReads` records it. */
  collectionReadNow?(name: string): string;
}

/** Collection names a unit's analysis looked up, sorted, each with the text it read. */
export type CollectionReadsV1 = readonly (readonly [name: string, text: string])[];

/**
 * One projection's producer: the inputs of its units and record that only the owner phase has
 * (route metadata, transport grants, installed libraries, ESM bridges). Every method is per
 * module or per used row, so a warm successor asks only for what it prepares.
 */
export interface InterpretedProjectionProducerV1 {
  readonly projection: "client" | "server";
  readonly partitionId: string;
  /** The execution profile; the record commits its header (modules and tables are ignored). */
  readonly profile: SharedNfExecutionProfile;
  /** The record entries module `path` owns. */
  entries(path: string, context: InterpretedModuleContextV1): readonly EntryRow[];
  /** Module `path`'s rows; `entries` is the whole roster (route and query rows read it). */
  rows(
    path: string,
    context: InterpretedModuleContextV1,
    entries: readonly EntryRow[],
  ): InterpretedModuleRowsV1;
  /**
   * Modules whose rows read facts outside their own module that no work item names (route
   * metadata, query census): their rows are recomputed on every successor.
   */
  volatile(): Iterable<string>;
  /**
   * Client: each module's managed query read rows (`InterpretedModuleRowsV1.reads`, before the
   * producer drops a row that names no read in its unit). Another module's edit changes them (a
   * route's leaves, a query's identity), so a module whose rows differ from its unit's is a
   * candidate.
   */
  reads?(): ReadonlyMap<string, readonly NfQueryReadRowV1[]>;
  /** Client: the operation and query identities the producer currently issues (`serverIdentityKeyV1`). */
  identities?(): ReadonlySet<ServerIdentityKeyV1>;
  /**
   * Client: the modules whose unit names an issued identity whatever their own source, by
   * identity: a module-scope operation grant, which a server function gains when a client
   * starts calling it.
   */
  holders?(): ReadonlyMap<ServerIdentityKeyV1, readonly string[]>;
  /** The host-binding rows of exactly `used`; `profileOf` is each importing module's profile. */
  hostBindings(
    used: readonly EnvironmentBindingRequirement[],
    profileOf: (modulePath: string) => InterpreterProfile,
  ): readonly SharedHostBinding[];
  /** Key of the inputs `hostBindings` reads besides its rows (installed libraries); a change refreshes every unit's rows. */
  readonly tablesKey: string;
  /**
   * The tables key once the units are final, when it depends on them (server host-binding ids hash
   * ESM bridge sources built from the final units' used rows). Called once per preparation; its
   * result replaces `tablesKey`.
   */
  tables?(units: ReadonlyMap<string, NfPreparedUnit>): string;
  /**
   * The record's `siteRosterId` over its unit paths; null for none. The application client names
   * the content id of its units' roster parts (`authoredSiteRosterContentIdV1`), never the head's.
   */
  readonly siteRosterId: ((unitPaths: readonly string[]) => `b3:${string}`) | null;
  /** Server only: the project's default commit mode the record carries (`NfRecordV1.commit`). */
  readonly commit?: "autocommit";
  /** Client only: `execution.attachmentHooks`, which the record carries (`NfRecordV1.attachmentHooks`). */
  readonly attachmentHooks?: true;
  /** Dependency edges of the record: every candidate external row's partition, or only used rows'. */
  readonly dependencyEdges: "candidates" | "used";
  readonly effects?: InterpretedUnitEffectsProducerV1;
  /**
   * `"always"`: the projection has an NF record even when no module owns a declaration in it (a
   * program's two projections always both exist). Default `"owned"`: no record then.
   */
  readonly record?: "owned" | "always";
  /**
   * Interpreted modules this projection carries no unit for: the client's server-only modules
   * (HTTP route files and the modules only handlers reach). No module
   * of the projection imports one, so it is absent from the record as it is from the compiled
   * client. Default: none.
   */
  omitted?(): ReadonlySet<string>;
  /**
   * Server projection. `"run"`: a unit only for each module the server runs something of
   * ({@link InterpretedSuccessorStageV1.serverUnits}); the other interpreted modules stay
   * interpreted for candidate rows (`InterpretedModuleContextV1.sources`). Default `"every"`: a
   * unit for every interpreted module the projection carries (a program reads both units of each).
   */
  readonly units?: "every" | "run";
}

// ---------------------------------------------------------------------------------------------
// Basis

/** One projection's retained preparation. */
export interface InterpretedProjectionBasisV1 {
  readonly projection: "client" | "server";
  readonly prepared: PreparedNfRecord;
  readonly execution: QualifiedSharedNfExecution;
  readonly qualification: NfIssuerQualificationState;
  /** Record effects (server projection with an effects producer). */
  readonly effects: Extract<RecordEffectsResult, { readonly ok: true }> | null;
  /** Canonical text of the record profile header; ABI fields separately. */
  readonly profileKey: string;
  readonly abiKey: string;
  /** The producer's shape: which optional inputs it has, and its dependency-edge rule. */
  readonly shapeKey: string;
  readonly tablesKey: string;
  /** The modules whose rows were volatile: recomputed once more by the next successor. */
  readonly volatile: ReadonlySet<string>;
  /** Per module: the digest of the canonical text of its non-summary inputs. */
  readonly inputs: ReadonlyMap<string, string>;
  /** Per module: the canonical text of the part of its unit's summary readers observe ({@link readerSummaryText}). */
  readonly summaries: ReadonlyMap<string, string>;
  /** Per module: the modules whose summary its unit read. */
  readonly reads: ReadonlyMap<string, readonly string[]>;
  /** Per module: the units that read its summary. */
  readonly readers: ReadonlyMap<string, ReadonlySet<string>>;
  readonly entries: ReadonlyMap<string, readonly EntryRow[]>;
  /** Per module: the partitions of its candidate external rows. */
  readonly candidatePartitions: ReadonlyMap<string, readonly string[]>;
  readonly grants: ReadonlyMap<string, readonly SharedCallGrant[]>;
  readonly unitEffects: ReadonlyMap<string, LinkedUnitEffectsResult> | null;
  /** Per module: the collections its unit's analysis read (`collectionReads`), with effects only. */
  readonly collectionReads: ReadonlyMap<string, CollectionReadsV1> | null;
  readonly identities: ServerIdentityIndexV1;
  /**
   * The roster's source modules, frozen: kept while the set holds the same paths, so issuer
   * qualification keeps its source ownership check (`qualifyNfRecordAtIssuer`).
   */
  readonly sourcePaths: readonly string[];
}

/**
 * One question a unit's preparation asked its projection basis, with the canonical text of the
 * answer: `has` (`ownedModulePaths`), `owns`, and the resolution index's five queries. A
 * declaration answer holds the record's key, kind, flags and declaration NF id (a content hash).
 * `declaration` keeps the key it asked with. `module` is a module's NF id: with effects, the
 * producer reads the modules of the unit's internal-cell bindings (their declarations' import kinds
 * and query cells).
 */
type BasisReadV1 =
  | readonly [
      kind: "has" | "owns" | "local" | "imported" | "exportOwner" | "hasModule" | "module",
      a: string,
      b: string,
      answer: string,
    ]
  | readonly [kind: "declaration", a: string, b: string, answer: string, key: DeclKey];

/**
 * How one unit was prepared: `prepareNfUnit` is a function of its input (whose canonical text is
 * the input key, `inputOf`), the producer's constants (the projection's profile, ABI and shape
 * keys) and the answers it read through the basis (`reads`). With effects, the producer read each callee's
 * exported signature (`imported`: module, local, answer text) and the collection roster by name.
 * The same input and the same answers give the same unit, effects and collection reads.
 */
export interface InterpretedUnitReadsV1 {
  readonly unit: Extract<NfUnitResult, { readonly ok: true }>;
  readonly reads: readonly BasisReadV1[];
  readonly imported:
    | readonly (readonly [modulePath: string, localName: string, answer: string])[]
    | null;
  readonly effects: LinkedUnitEffectsResult | null;
  /** Null when the producer tracks no collection reads. */
  readonly collectionReads: CollectionReadsV1 | null;
}

/**
 * Recorded unit preparations by content: one key per projection context (the digest of the
 * configuration, server partition, projection, profile, ABI and shape keys and partition), module
 * path and input key digest, each with up to 4 entries, most recently used first. A dirty unit
 * takes the first entry whose recorded answers hold now. At most 4,096 keys, least recently used
 * out. In memory only; an owner provider keeps one, so a candidate, an opening or a recovery in the
 * process finds what another prepared.
 */
export interface InterpretedUnitStoreV1 {
  /** The first entry under `key` that `holds`, moved to the front; undefined on a miss. */
  take(
    key: string,
    holds: (entry: InterpretedUnitReadsV1) => boolean,
  ): InterpretedUnitReadsV1 | undefined;
  /** Record a preparation under `key`, first. */
  record(key: string, entry: InterpretedUnitReadsV1): void;
  /** Every key and its entries, least recently used key first. */
  entries(): IterableIterator<readonly [string, readonly InterpretedUnitReadsV1[]]>;
}

const KEY_ENCODER = new TextEncoder();

/** A unit's input key: the `b3:` digest of `value`'s canonical JSON. */
function inputKeyDigest(value: unknown): string {
  return hashCanonicalId("b3:", KEY_ENCODER.encode(canonicalJsonText(value)));
}

export function interpretedUnitStoreV1(): InterpretedUnitStoreV1 {
  const store = new Map<string, readonly InterpretedUnitReadsV1[]>();
  const put = (key: string, entries: readonly InterpretedUnitReadsV1[]): void => {
    store.delete(key);
    store.set(key, Object.freeze(entries.slice(0, UNIT_STORE_ENTRIES)));
    if (store.size > UNIT_STORE_KEYS) store.delete(store.keys().next().value!);
  };
  return Object.freeze({
    take: (key: string, holds: (entry: InterpretedUnitReadsV1) => boolean) => {
      const entries = store.get(key);
      const hit = entries?.find(holds);
      if (hit !== undefined) put(key, [hit, ...entries!.filter((entry) => entry !== hit)]);
      return hit;
    },
    record: (key: string, entry: InterpretedUnitReadsV1) =>
      put(key, [entry, ...(store.get(key) ?? [])]),
    entries: () => store.entries(),
  });
}

const UNIT_STORE_ENTRIES = 4;
const UNIT_STORE_KEYS = 4_096;

/** The retained preparation of one source revision (both projections). */
export interface InterpretedSuccessorBasisV1 {
  readonly configurationKey: string;
  /** Interpreted modules and their profiles. */
  readonly sources: ReadonlyMap<string, InterpreterProfile>;
  readonly sourceSet: ReadonlySet<string>;
  /** Interpreted modules the server runs compiled (see {@link InterpretedSuccessorStageV1.compiledServer}). */
  readonly compiledServer: ReadonlySet<string>;
  readonly serverPartitionId: string;
  readonly graph: NfProjectionState | null;
  /** The projections `graph` derives (ownership, server entries, cross-host rows); null with it. */
  readonly projections: NfProjections | null;
  readonly owned: { readonly client: ReadonlySet<string>; readonly server: ReadonlySet<string> };
  /** See {@link InterpretedSuccessorStageV1.serverUnits}. */
  readonly serverUnits: ReadonlySet<string>;
  /** See {@link InterpretedSuccessorStageV1.serverSeeds}. */
  readonly serverSeeds: ReadonlyMap<string, InterpretedServerSeedV1>;
  readonly client: InterpretedProjectionBasisV1 | null;
  readonly server: InterpretedProjectionBasisV1 | null;
}

// ---------------------------------------------------------------------------------------------
// Report

export type InterpretedColdReasonV1 =
  | "opening"
  | "recovery"
  | "retained-basis-missing"
  | "no-predecessor-record"
  | "execution-configuration"
  | "abi-change";

type InterpretedPreparationReasonV1 = "own" | "summary" | "ownership" | "identity" | "inputs";

export interface InterpretedPreparationReportV1 {
  readonly projection: "client" | "server";
  readonly mode:
    | { readonly kind: "none" }
    | { readonly kind: "cold"; readonly reason: InterpretedColdReasonV1 }
    /** `whole-program`: every unit was legitimately prepared again. */
    | { readonly kind: "warm"; readonly closure: "local" | "whole-program" };
  /** Units prepared, in path order. */
  readonly prepared: readonly string[];
  /** Units whose id changed, added or removed (`null` id), in path order: what a publication writes. */
  readonly changed: readonly string[];
  /** Why each warm unit was prepared (the first reason found). */
  readonly reasons: readonly {
    readonly path: string;
    readonly reason: InterpretedPreparationReasonV1;
  }[];
  readonly ownershipWalked: boolean;
  /** Issuer initializer evaluation (`incremental`, or a named whole-program step). */
  readonly initializer: { readonly mode: string; readonly evaluated: readonly string[] } | null;
}

interface InterpretedProjectionSuccessorV1 {
  readonly prepared: PreparedNfRecord;
  /** The issuer's qualification of exactly this record (host-independent; no host registry). */
  readonly execution: QualifiedSharedNfExecution;
  readonly effects: Extract<RecordEffectsResult, { readonly ok: true }> | null;
}

export interface InterpretedSuccessorInputV1 {
  readonly facts: InterpretedFactsPortV1;
  readonly predecessor:
    | { readonly kind: "opening" | "recovery" }
    | {
        readonly kind: "successor";
        /** The predecessor snapshot's basis; undefined is the `retained-basis-missing` cold reason. */
        readonly basis: InterpretedSuccessorBasisV1 | undefined;
        /** The preparer's work items for this successor, with reasons. */
        readonly workItems: readonly InvalidationWorkItemV1[];
      };
  readonly client: InterpretedProjectionProducerV1;
  readonly server: InterpretedProjectionProducerV1;
  /** Programs only: covered-fill coverage of a module's covered fill output. */
  readonly coverage?: (modulePath: string) => NfTemplateFillCoverageV1 | undefined;
}

export type InterpretedSuccessorResultV1 =
  | {
      readonly ok: true;
      readonly basis: InterpretedSuccessorBasisV1;
      readonly client: InterpretedProjectionSuccessorV1 | null;
      readonly server: InterpretedProjectionSuccessorV1 | null;
      readonly reports: readonly InterpretedPreparationReportV1[];
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly NfDiagnostic[];
      readonly reports: readonly InterpretedPreparationReportV1[];
    };

// ---------------------------------------------------------------------------------------------
// The successor

const DECLARATION_GRAIN_ABI = "nf-declaration-grain/2" as const;
/**
 * Reasons that change a module's own unit inputs. `resolution-change` and `semantic-reference`
 * are not among them: the preparer raises `resolution-change` on an importer whenever a target's
 * public contract id changes, which a variable's initializer edit does. What a unit reads of its
 * imports is its resolved import targets (in its input key and graph rows, recomputed for every
 * work-item owner) and their summaries (the cutoff), so those owners are candidates whose inputs
 * decide.
 */
const OWN_REASONS: ReadonlySet<string> = new Set(["source-content", "asset-content"]);

function compareText(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}

function canonicalDiagnostics(diagnostics: readonly NfDiagnostic[]): readonly NfDiagnostic[] {
  const unique = new Map<string, NfDiagnostic>();
  for (const diagnostic of diagnostics) {
    unique.set(
      JSON.stringify([
        diagnostic.code,
        diagnostic.modulePath ?? "",
        diagnostic.localName ?? "",
        diagnostic.reason,
        diagnostic.repair.params,
      ]),
      diagnostic,
    );
  }
  return Object.freeze(
    [...unique.values()].sort(
      (left, right) =>
        compareText(left.modulePath ?? "", right.modulePath ?? "") ||
        compareText(left.localName ?? "", right.localName ?? "") ||
        compareText(left.reason, right.reason) ||
        compareText(left.code, right.code),
    ),
  );
}

function recordProfileOf(profile: SharedNfExecutionProfile): NfRecordProfileV1 {
  return {
    id: profile.id,
    projection: profile.projection,
    sourceOwner: profile.sourceOwner,
    defaults: profile.defaults,
    programProfile: profile.programProfile,
    relaxed: profile.relaxed,
    strict: profile.strict,
  };
}

function abiKeyOf(profile: NfRecordProfileV1): string {
  return canonicalJsonText([
    profile.relaxed.interpreterAbi,
    profile.relaxed.externalCallAbi,
    profile.relaxed.liveValueAbi,
    profile.strict.interpreterAbi,
    profile.strict.workerEnvironmentAbi,
    profile.strict.externalCallAbi,
  ]);
}

/** Whether two graph rows of one module have the same nodes, node ids and references. */
function sameGraphRows(left: NfModuleGraphRowsV1, right: NfModuleGraphRowsV1): boolean {
  return (
    left.nodes.length === right.nodes.length &&
    left.compiledServer === right.compiledServer &&
    left.nodes.every((node, at) => {
      const other = right.nodes[at]!;
      return (
        node.label === other.label &&
        node.nodeId === other.nodeId &&
        node.cellKind === other.cellKind &&
        node.serverRoot === other.serverRoot &&
        node.callableServerRoot === other.callableServerRoot &&
        node.exported === other.exported &&
        node.component === other.component &&
        node.loadTime === other.loadTime &&
        node.names.join("\0") === other.names.join("\0") &&
        node.references.length === other.references.length &&
        node.references.every((reference, index) => {
          const next = other.references[index]!;
          return (
            reference.name === next.name &&
            reference.target.modulePath === next.target.modulePath &&
            reference.target.localName === next.target.localName &&
            reference.callableServerTarget === next.callableServerTarget
          );
        })
      );
    })
  );
}

const PROJECTION_OWNERS = new WeakMap<
  NfModuleProjectionV1,
  {
    readonly client: readonly OwnedRow[];
    readonly server: readonly OwnedRow[];
    readonly clientNames: ReadonlySet<string>;
    readonly serverNames: ReadonlySet<string>;
  }
>();

function ownersOf(module: NfModuleProjectionV1) {
  let known = PROJECTION_OWNERS.get(module);
  if (known === undefined) {
    const rows = (projection: "client" | "server") =>
      Object.freeze(
        module.owners
          .filter((owner) => owner.projection === projection)
          .map((owner) =>
            Object.freeze({
              modulePath: owner.modulePath,
              localName: owner.localName,
              nodeId: owner.nodeId,
              cellKind: owner.cellKind,
            }),
          ),
      );
    const client = rows("client");
    const server = rows("server");
    known = Object.freeze({
      client,
      server,
      clientNames: new Set(client.map((row) => row.localName)),
      serverNames: new Set(server.map((row) => row.localName)),
    });
    PROJECTION_OWNERS.set(module, known);
  }
  return known;
}

/** A module has a unit where it owns a declaration, or, on the server, runs a statement. */
function hasUnit(module: NfModuleProjectionV1, projection: "client" | "server"): boolean {
  return (
    ownersOf(module)[projection].length > 0 || (projection === "server" && module.serverStatements)
  );
}

/**
 * What one interpreted module's own source asks of the server besides ownership. Only modules with
 * either part have a row.
 */
export interface InterpretedServerSeedV1 {
  /** A reserved capability import (`InterpretedFactsPortV1.capabilityImports`). */
  readonly capability: boolean;
  /** The project modules it imports for their load-time effect (`import "./x"`), in statement order. */
  readonly sideEffects: readonly string[];
}

const SIDE_EFFECT_TARGETS = new WeakMap<NormNode, readonly string[]>();

/** The project modules `module` imports for their load-time effect, unique, cached by node. */
function sideEffectTargets(module: NormNode): readonly string[] {
  let known = SIDE_EFFECT_TARGETS.get(module);
  if (known === undefined) {
    const targets = new Set<string>();
    for (const statement of moduleStatements(module)) {
      if (!SideEffectImport.is(statement) || SideEffectImport.targetKind(statement) !== "project")
        continue;
      const target = SideEffectImport.target(statement);
      if (isCanonicalProjectModulePath(target)) targets.add(target);
    }
    known = Object.freeze([...targets]);
    SIDE_EFFECT_TARGETS.set(module, known);
  }
  return known;
}

/** The seed row of module `path`, or undefined when it has neither part. */
function serverSeedOf(
  port: InterpretedFactsPortV1,
  path: string,
): InterpretedServerSeedV1 | undefined {
  const module = port.module(path);
  const sideEffects = module === undefined ? [] : sideEffectTargets(module);
  const capability = port.capabilityImports?.(path) === true;
  return !capability && sideEffects.length === 0
    ? undefined
    : Object.freeze({ capability, sideEffects });
}

function sameSeed(
  left: InterpretedServerSeedV1 | undefined,
  right: InterpretedServerSeedV1 | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.capability === right.capability &&
      left.sideEffects.join("\0") === right.sideEffects.join("\0"))
  );
}

/**
 * The modules a `units: "run"` server projection issues a unit for, sorted: each module of
 * `members` (the interpreted modules the server interprets) that has a server owner or runs a
 * statement on the server (`owned`), or has a reserved capability import (its unit is that import's
 * receiver), and, closed transitively, each member one of them imports for its load-time effect.
 * Those are the only modules a server unit initializes without owning a declaration there: a value
 * import of an unowned declaration is no initialization dependency (`nfInitializationDependencies`).
 * Every other interpreted module runs nothing on the server and has no server unit.
 */
export function interpretedServerUnitPathsV1(input: {
  readonly members: ReadonlySet<string>;
  readonly owned: ReadonlySet<string>;
  readonly seeds: ReadonlyMap<string, InterpretedServerSeedV1>;
}): ReadonlySet<string> {
  const units = new Set<string>();
  const pending: string[] = [];
  const add = (path: string): void => {
    if (!input.members.has(path) || units.has(path)) return;
    units.add(path);
    pending.push(path);
  };
  for (const path of input.owned) add(path);
  for (const [path, seed] of input.seeds) if (seed.capability) add(path);
  while (pending.length > 0)
    for (const target of input.seeds.get(pending.pop()!)?.sideEffects ?? []) add(target);
  return new Set([...units].sort(compareText));
}

const ENTRIES_BY_MODULE = new WeakMap<
  NfProjectionState,
  ReadonlyMap<string, readonly NfServerEntry[]>
>();

/** The state's server entries by root module, each list by entry id. */
function entriesByModuleOf(
  state: NfProjectionState,
): ReadonlyMap<string, readonly NfServerEntry[]> {
  let known = ENTRIES_BY_MODULE.get(state);
  if (known === undefined) {
    const byModule = new Map<string, NfServerEntry[]>();
    for (const entry of state.entries.values()) {
      const rows = byModule.get(entry.modulePath);
      if (rows === undefined) byModule.set(entry.modulePath, [entry]);
      else rows.push(entry);
    }
    for (const rows of byModule.values())
      rows.sort((left, right) => compareText(left.entryId, right.entryId));
    known = byModule;
    ENTRIES_BY_MODULE.set(state, known);
  }
  return known;
}

/** The module path of a graph node label (`<modulePath>#<name>`). */
function labelModulePath(label: string): string {
  return label.slice(0, label.lastIndexOf("#"));
}

function ownershipOf(
  state: NfProjectionState,
  projection: "client" | "server",
  ownedPaths: ReadonlySet<string>,
): InterpretedProjectionOwnershipV1 {
  const module = (path: string) => {
    const row = state.modules.get(path);
    return row === undefined ? undefined : ownersOf(row);
  };
  return {
    projection,
    owned: (path) => module(path)?.[projection] ?? [],
    owns: (path, localName) =>
      (projection === "client" ? module(path)?.clientNames : module(path)?.serverNames)?.has(
        localName,
      ) === true,
    ownedPaths,
    crossHostLinks: (path) =>
      projection === "client" ? (state.modules.get(path)?.crossHostLinks ?? []) : [],
    serverEntries: (path) => entriesByModuleOf(state).get(path) ?? [],
  };
}

/**
 * The part of `unit`'s interface summary its readers observe: the summary with only the owned
 * cells its exports name. A reader binds another module's cells only through that module's
 * exports, so a module-private cell (a filled template's own component or state) changes the
 * module's own unit and never a reader's: without this, filling a template into a page re-prepared
 * every importer of the page (the whole-project `App`), each byte-identical.
 */
function readerSummaryText(unit: NfUnitV1): string {
  const exported = new Set(unit.exports.map((row) => row.localName));
  return canonicalJsonText({
    ...unit.summary,
    owned: unit.summary.owned.filter((row) => exported.has(row.localName)),
  });
}

/** The modules whose summary unit `unit` read: binding and initialization targets, cross-host and carried-import owners. */
function unitReads(unit: NfUnitV1, resolution: NfResolutionIndex): readonly string[] {
  const reads = new Set<string>();
  for (const binding of unit.bindings)
    if (binding.kind === "internal-cell") reads.add(binding.to.modulePath);
  for (const path of unit.initDependencies) reads.add(path);
  for (const row of unit.crossHost) reads.add(row.serverModulePath);
  for (const row of unit.imports) {
    if (!isProjectSpecifier(row.specifier)) continue;
    const target = resolveSpecifier(unit.path, row.specifier, { has: resolution.hasModule });
    const owner = target === null ? undefined : resolution.exportOwner(target, row.imported);
    if (owner !== undefined) reads.add(owner.modulePath);
  }
  reads.delete(unit.path);
  return Object.freeze([...reads].sort(compareText));
}

/**
 * The record row of external candidate `row`: the declaration its carried import binds. Every
 * field reads the candidate row or the resolution index, so a unit's input key holds this row for
 * each of its candidates (a target's binding kind can change while its candidate row does not).
 */
function externalTargetRowOf(
  resolution: NfResolutionIndex,
  row: ExternalPartitionDependency,
): NfExternalTargetRowV1 | undefined {
  const declared = resolution.imported(row.importingModulePath, row.localName);
  if (declared === undefined) return undefined;
  return {
    slot: row.localSlot,
    target:
      row.target.kind === "external-image"
        ? {
            kind: "external-image",
            partitionId: row.target.partitionId,
            releaseImageId: row.target.releaseImageId,
          }
        : { kind: "same-image", partitionId: row.target.partitionId },
    targetModulePath: declared.modulePath,
    exportName: row.exportName,
    bindingKind:
      resolution.declaration(declared)?.declKind === "ComponentDecl" ? "component" : "value",
    callAbi: row.callAbi,
  };
}

/** The record row of a used external slot. */
function externalTargetOf(
  resolution: NfResolutionIndex,
): (row: ExternalPartitionDependency) => NfExternalTargetRowV1 {
  return (row) => {
    const target = externalTargetRowOf(resolution, row);
    if (target === undefined)
      throw new Error(`external slot ${row.localSlot} binds no declaration`);
    return target;
  };
}

/**
 * The call grants a strict unit holds: each binding to a relaxed module's function declaration
 * (`strict-data/v1`). They name the target's node id, so a target body edit changes them.
 */
function callGrantsOfUnit(
  unit: NfUnitV1,
  port: InterpretedFactsPortV1,
  profileOf: (path: string) => InterpreterProfile | undefined,
): readonly SharedCallGrant[] {
  if (unit.profile !== "strict") return [];
  const grants: SharedCallGrant[] = [];
  for (const binding of unit.bindings) {
    if (binding.kind !== "internal-cell" || profileOf(binding.to.modulePath) !== "relaxed")
      continue;
    const module = port.module(binding.to.modulePath);
    const target =
      module === undefined
        ? undefined
        : moduleStatements(module).find((node) =>
            declarationLocalNames(node).includes(binding.to.localName),
          );
    if (target === undefined) continue;
    const init = VarDecl.is(target) ? VarDecl.init(target) : undefined;
    if (FuncDecl.is(target) || (init !== undefined && (Arrow.is(init) || FunctionExpr.is(init)))) {
      grants.push({
        from: { modulePath: unit.path, localName: binding.local },
        to: binding.to,
        targetNodeId: target.id,
        operation: "call",
        adapter: "strict-data/v1",
      });
    }
  }
  return Object.freeze(grants);
}

function samePreparedUnit(left: NfPreparedUnit, right: NfPreparedUnit): boolean {
  return (
    left.id === right.id &&
    left.node === right.node &&
    canonicalJsonEqual(left.usedExternals, right.usedExternals) &&
    canonicalJsonEqual(left.usedEnvironment, right.usedEnvironment)
  );
}

function preparedUnitOf(result: Extract<NfUnitResult, { readonly ok: true }>): NfPreparedUnit {
  return Object.freeze({
    unit: result.unit,
    bytes: result.bytes,
    id: result.id,
    node: result.node,
    sourceModuleId: result.sourceModuleId,
    usedExternals: result.usedExternals,
    usedEnvironment: result.usedEnvironment,
  });
}

/** Copy-on-write map: the base is shared until the first write. */
class Overlay<K, V> {
  #map: Map<K, V> | undefined;
  constructor(private readonly base: ReadonlyMap<K, V>) {}
  get(key: K): V | undefined {
    return (this.#map ?? this.base).get(key);
  }
  has(key: K): boolean {
    return (this.#map ?? this.base).has(key);
  }
  set(key: K, value: V): void {
    (this.#map ??= new Map(this.base)).set(key, value);
  }
  delete(key: K): void {
    if (this.has(key)) (this.#map ??= new Map(this.base)).delete(key);
  }
  get changed(): boolean {
    return this.#map !== undefined;
  }
  value(): ReadonlyMap<K, V> {
    return this.#map ?? this.base;
  }
}

const EMPTY_MAP: ReadonlyMap<never, never> = new Map<never, never>();
const EMPTY_SET: ReadonlySet<string> = new Set<string>();

/** A system invariant of the successor API was broken by its caller (not a user refusal). */
export class InterpretedSuccessorInvariantError extends Error {
  readonly fault = "system" as const;
  constructor(
    readonly invariant:
      | "projection-twice"
      | "partition-mismatch"
      | "session-refused"
      | "carried-server-cold",
    message: string,
  ) {
    super(`interpreted successor: ${message}`);
    this.name = "InterpretedSuccessorInvariantError";
  }
}

/**
 * The producer-independent part of one successor (selection, graph rows and the ownership walk),
 * shared by both projections. Each projection is then prepared (`prepareInterpretedProjectionV1`)
 * against it, and `interpretedSuccessorBasisOfV1` retains the result.
 */
export interface InterpretedSuccessorStageV1 {
  readonly port: InterpretedFactsPortV1;
  readonly resolution: NfResolutionIndex;
  readonly cold: InterpretedColdReasonV1 | undefined;
  readonly basis: InterpretedSuccessorBasisV1 | undefined;
  readonly serverPartitionId: string;
  /** Work-item owners and those with a reason of their own. */
  readonly owners: readonly string[];
  readonly own: ReadonlySet<string>;
  readonly sources: ReadonlyMap<string, InterpreterProfile>;
  readonly sourceSet: ReadonlySet<string>;
  /**
   * Interpreted modules whose server executor is ESM (`{ client: "interpreter", server: "esm" }`).
   * They are graph modules with `compiledServer` rows: the walk gives the server NF
   * record none of their code, and a client reference to one of their callable server roots is a
   * cross-host link to the ESM server image. The server projection omits them.
   */
  readonly compiledServer: ReadonlySet<string>;
  /** Interpreted modules added or removed. */
  readonly added: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
  /** Interpreted modules that stayed interpreted but joined or left {@link compiledServer}. */
  readonly serverHostChanged: ReadonlySet<string>;
  /** The walk; null exactly when there is no interpreted module. */
  readonly derived: {
    readonly graph: NfProjectionState;
    readonly projections: Extract<
      ReturnType<typeof deriveNfProjections>,
      { readonly ok: true }
    >["projections"];
    readonly changes: NfProjectionChanges;
  } | null;
  /** Modules whose graph rows changed. */
  readonly rebuilt: ReadonlySet<string>;
  readonly owned: { readonly client: ReadonlySet<string>; readonly server: ReadonlySet<string> };
  /**
   * The modules the server runs something of ({@link interpretedServerUnitPathsV1} over the
   * interpreted modules outside {@link compiledServer}): a `units: "run"` server projection's
   * record roster. The basis's set while no input of it changed.
   */
  readonly serverUnits: ReadonlySet<string>;
  /** {@link InterpretedServerSeedV1} rows of the interpreted modules, recomputed for work-item owners. */
  readonly serverSeeds: ReadonlyMap<string, InterpretedServerSeedV1>;
  readonly coverage?: (modulePath: string) => NfTemplateFillCoverageV1 | undefined;
  /** Records this successor's unit preparations and serves its dirty units; undefined: neither. */
  readonly units: InterpretedUnitStoreV1 | undefined;
}

export type InterpretedSuccessorStageResultV1 =
  | { readonly ok: true; readonly stage: InterpretedSuccessorStageV1 }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

/**
 * Prepare the successor of `input.predecessor`: both projections' units,
 * records, issuer qualification and (server) effects, re-preparing only what the cutoff loop
 * reaches. Strict and profile refusals are issuer refusals here, before acceptance.
 */
export function interpretedSuccessorV1(
  input: InterpretedSuccessorInputV1,
): InterpretedSuccessorResultV1 {
  return workTimed("service.interpreted.successor", () => {
    const staged = interpretedSuccessorStageV1({
      facts: input.facts,
      predecessor: input.predecessor,
      serverPartitionId: input.server.partitionId,
      ...(input.coverage === undefined ? {} : { coverage: input.coverage }),
    });
    if (!staged.ok) return { ok: false, diagnostics: staged.diagnostics, reports: [] };
    const reports: InterpretedPreparationReportV1[] = [];
    const bases: {
      client: InterpretedProjectionBasisV1 | null;
      server: InterpretedProjectionBasisV1 | null;
    } = { client: null, server: null };
    const successors: {
      client: InterpretedProjectionSuccessorV1 | null;
      server: InterpretedProjectionSuccessorV1 | null;
    } = { client: null, server: null };
    for (const producer of [input.client, input.server]) {
      const outcome = prepareInterpretedProjectionV1(staged.stage, producer);
      reports.push(outcome.report);
      if (!outcome.ok)
        return { ok: false, diagnostics: canonicalDiagnostics(outcome.diagnostics), reports };
      bases[producer.projection] = outcome.basis;
      successors[producer.projection] = outcome.successor;
    }
    return {
      ok: true,
      basis: interpretedSuccessorBasisOfV1(staged.stage, bases),
      client: successors.client,
      server: successors.server,
      reports: Object.freeze(reports),
    };
  });
}

/** The basis of `stage` with each projection's prepared basis. */
export function interpretedSuccessorBasisOfV1(
  stage: InterpretedSuccessorStageV1,
  projections: {
    readonly client: InterpretedProjectionBasisV1 | null;
    readonly server: InterpretedProjectionBasisV1 | null;
  },
): InterpretedSuccessorBasisV1 {
  return Object.freeze({
    configurationKey: stage.port.configurationKey,
    sources: stage.sources,
    sourceSet: stage.sourceSet,
    compiledServer: stage.compiledServer,
    serverPartitionId: stage.serverPartitionId,
    graph: stage.derived?.graph ?? null,
    projections: stage.derived?.projections ?? null,
    owned: stage.owned,
    serverUnits: stage.serverUnits,
    serverSeeds: stage.serverSeeds,
    client: projections.client,
    server: projections.server,
  });
}

/** Selection, graph rows and the ownership walk of one successor: everything before its projections. */
export function interpretedSuccessorStageV1(
  input: Omit<InterpretedSuccessorInputV1, "client" | "server"> & {
    readonly serverPartitionId: string;
    /** See {@link InterpretedSuccessorStageV1.units}. */
    readonly units?: InterpretedUnitStoreV1;
  },
): InterpretedSuccessorStageResultV1 {
  const port = input.facts;
  const resolution = interpretedResolutionOfPortV1(port);
  const predecessor = input.predecessor;
  const basis = predecessor.kind === "successor" ? predecessor.basis : undefined;
  const serverPartitionId = input.serverPartitionId;
  const cold: InterpretedColdReasonV1 | undefined =
    predecessor.kind === "opening"
      ? "opening"
      : predecessor.kind === "recovery"
        ? "recovery"
        : basis === undefined
          ? "retained-basis-missing"
          : basis.configurationKey !== port.configurationKey ||
              basis.serverPartitionId !== serverPartitionId
            ? "execution-configuration"
            : undefined;
  const refused = (diagnostics: readonly NfDiagnostic[]): InterpretedSuccessorStageResultV1 => ({
    ok: false,
    diagnostics: canonicalDiagnostics(diagnostics),
  });
  workCount(
    cold === undefined
      ? "service.interpreted.stage.warm"
      : `service.interpreted.stage.cold.${cold}`,
  );

  // Execution selection: every module cold; warm, the modules with a reason of their own.
  const owners =
    predecessor.kind === "successor" && cold === undefined
      ? predecessor.workItems.map((item) => item.owner)
      : [];
  const own = new Set(
    predecessor.kind === "successor" && cold === undefined
      ? predecessor.workItems
          .filter((item) => item.reasons.some((reason) => OWN_REASONS.has(reason.kind)))
          .map((item) => item.owner)
      : [],
  );
  const selectionDiagnostics: NfDiagnostic[] = [];
  const added = new Set<string>();
  const removed = new Set<string>();
  const sources = new Overlay<string, InterpreterProfile>(
    cold === undefined ? basis!.sources : EMPTY_MAP,
  );
  // Copy-on-write over the basis's set.
  const compiledBefore: ReadonlySet<string> =
    cold === undefined ? basis!.compiledServer : EMPTY_SET;
  let compiledNext: Set<string> | undefined;
  const serverHostChanged = new Set<string>();
  const select = (path: string): void => {
    const selection = port.module(path) === undefined ? undefined : port.selection(path);
    if (selection !== undefined && !selection.ok) {
      selectionDiagnostics.push(...selection.diagnostics);
      return;
    }
    // One graph serves both NF records. An admitted pair interprets the server only when
    // it interprets the client, so the client executor decides membership; a module whose server
    // executor is ESM is a graph module the server projection omits.
    const interpreted = selection?.client === "interpreter";
    const before = sources.has(path);
    const compiled = interpreted && selection!.server !== "interpreter";
    if (compiled !== (compiledNext ?? compiledBefore).has(path)) {
      compiledNext ??= new Set(compiledBefore);
      if (compiled) compiledNext.add(path);
      else compiledNext.delete(path);
      if (before && interpreted && cold === undefined) serverHostChanged.add(path);
    }
    if (interpreted) {
      if (sources.get(path) !== selection!.profile) sources.set(path, selection!.profile);
      if (!before && cold === undefined) added.add(path);
    } else if (before) {
      sources.delete(path);
      removed.add(path);
    }
  };
  if (cold !== undefined) for (const path of port.paths()) select(path);
  else for (const path of own) select(path);
  if (selectionDiagnostics.length > 0) return refused(selectionDiagnostics);
  const sourceMap = sources.value();
  const sourceSet: ReadonlySet<string> =
    cold === undefined && added.size === 0 && removed.size === 0
      ? basis!.sourceSet
      : new Set([...sourceMap.keys()].sort(compareText));
  const compiledServerSet: ReadonlySet<string> = compiledNext ?? compiledBefore;

  const common = {
    port,
    resolution,
    cold,
    basis,
    serverPartitionId,
    owners,
    own,
    sources: sourceMap,
    sourceSet,
    compiledServer: compiledServerSet,
    added,
    removed,
    serverHostChanged,
    ...(input.coverage === undefined ? {} : { coverage: input.coverage }),
    units: input.units,
  };
  if (sourceSet.size === 0) {
    return {
      ok: true,
      stage: Object.freeze({
        ...common,
        derived: null,
        rebuilt: new Set<string>(),
        owned: { client: new Set<string>(), server: new Set<string>() },
        serverUnits: EMPTY_SET,
        serverSeeds: EMPTY_MAP,
      }),
    };
  }

  // Declaration graph: rows of every changed or affected interpreted module, then the walk.
  const graphFacts: InterpretedGraphFactsV1 = {
    module: (path: string) => port.module(path),
    imports: (path: string) => port.imports(path),
    resolution,
    ...(port.serverOnlyModule === undefined
      ? {}
      : { serverOnlyModule: (path: string) => port.serverOnlyModule!(path) }),
    ...(port.compiledServerLinks === true ? { compiledServerLinks: true } : {}),
    ...(compiledServerSet.size === 0
      ? {}
      : { compiledServerModule: (path: string) => compiledServerSet.has(path) }),
  };
  const previousGraph = cold === undefined ? basis!.graph : null;
  const modules = new Overlay<string, NfModuleGraphRowsV1>(
    previousGraph?.graph.modules ?? EMPTY_MAP,
  );
  const rebuilt = new Set<string>();
  if (previousGraph === null) {
    for (const path of sourceSet) modules.set(path, interpretedGraphRowsV1(graphFacts, path));
  } else {
    for (const path of removed) modules.delete(path);
    for (const path of new Set([...owners, ...added, ...serverHostChanged])) {
      if (!sourceSet.has(path)) continue;
      const rows = interpretedGraphRowsV1(graphFacts, path);
      const before = modules.get(path);
      if (before !== undefined && sameGraphRows(before, rows)) continue;
      modules.set(path, rows);
      rebuilt.add(path);
    }
  }
  const graph: NfDeclarationGraph = Object.freeze({ modules: modules.value() });
  const derived = deriveNfProjections(graph, {
    serverPartitionId,
    ...(previousGraph === null ? {} : { previous: previousGraph }),
  });
  if (!derived.ok) return refused(derived.diagnostics);
  if (derived.changes.walked) workCount("service.interpreted.ownership-walks");
  const ownedPaths = (projection: "client" | "server"): ReadonlySet<string> => {
    if (previousGraph === null) {
      return new Set(
        [...derived.state.modules].flatMap(([path, module]) =>
          hasUnit(module, projection) ? [path] : [],
        ),
      );
    }
    const changed = [...derived.changes.ownership[projection], ...removed];
    if (changed.length === 0) return basis!.owned[projection];
    const next = new Set(basis!.owned[projection]);
    for (const path of changed) {
      const module = derived.state.modules.get(path);
      if (module !== undefined && hasUnit(module, projection)) next.add(path);
      else next.delete(path);
    }
    return next;
  };
  const owned = { client: ownedPaths("client"), server: ownedPaths("server") };

  // Server units: seeds read each module's own source, so a warm successor recomputes those of the
  // work-item owners and membership changes; the set is the basis's while none of its inputs changed.
  const seeds = new Overlay<string, InterpretedServerSeedV1>(
    previousGraph === null ? EMPTY_MAP : basis!.serverSeeds,
  );
  for (const path of previousGraph === null
    ? sourceSet
    : new Set([...owners, ...added, ...removed])) {
    const seed = sourceSet.has(path) ? serverSeedOf(port, path) : undefined;
    if (sameSeed(seeds.get(path), seed)) continue;
    if (seed === undefined) seeds.delete(path);
    else seeds.set(path, seed);
  }
  const serverUnits =
    previousGraph !== null &&
    !seeds.changed &&
    owned.server === basis!.owned.server &&
    added.size === 0 &&
    removed.size === 0 &&
    serverHostChanged.size === 0
      ? basis!.serverUnits
      : interpretedServerUnitPathsV1({
          members:
            compiledServerSet.size === 0
              ? sourceSet
              : new Set([...sourceSet].filter((path) => !compiledServerSet.has(path))),
          owned: owned.server,
          seeds: seeds.value(),
        });
  return {
    ok: true,
    stage: Object.freeze({
      ...common,
      derived: Object.freeze({
        graph: derived.state,
        projections: derived.projections,
        changes: derived.changes,
      }),
      rebuilt,
      owned,
      serverUnits,
      serverSeeds: seeds.value(),
    }),
  };
}

/** Where a projection's preparation refused, in the cold order. */
type InterpretedProjectionRefusalStageV1 =
  | "rows"
  | "validation"
  | "resolution"
  | "unsupported"
  | "record"
  | "admission"
  | "effects"
  | "qualification";

export type InterpretedProjectionOutcomeV1 =
  | {
      readonly ok: true;
      readonly report: InterpretedPreparationReportV1;
      readonly basis: InterpretedProjectionBasisV1 | null;
      readonly successor: InterpretedProjectionSuccessorV1 | null;
    }
  | {
      readonly ok: false;
      readonly stage: InterpretedProjectionRefusalStageV1;
      readonly report: InterpretedPreparationReportV1;
      readonly diagnostics: readonly NfDiagnostic[];
    };

type ProjectionOutcome = InterpretedProjectionOutcomeV1;

/** The canonical text of what a producer's shape decides for its basis (present inputs, edge rule). */
function producerShapeKey(producer: InterpretedProjectionProducerV1): string {
  return canonicalJsonText({
    identities: producer.identities !== undefined,
    effects: producer.effects !== undefined,
    dependencyEdges: producer.dependencyEdges,
  });
}

/**
 * The modules of `projection` that the stage alone (work items, membership, ownership, cross-host
 * links and graph rows) makes candidates, with the derived closure that made each one. Producer
 * inputs (volatile rows, issued identities) add more in `prepareInterpretedProjectionV1`.
 */
function stageCandidates(
  stage: InterpretedSuccessorStageV1,
  projection: "client" | "server",
  warm: InterpretedProjectionBasisV1,
  mark: (path: string, reason: InterpretedPreparationReasonV1) => void,
): Set<string> {
  const { sourceSet, port } = stage;
  const changes = stage.derived!.changes;
  const candidates = new Set<string>();
  for (const path of stage.owners) if (sourceSet.has(path)) candidates.add(path);
  const ownershipChanged = changes.ownership[projection];
  for (const path of [...ownershipChanged, ...stage.added, ...stage.removed]) {
    if (sourceSet.has(path)) candidates.add(path);
    if (ownershipChanged.includes(path)) mark(path, "ownership");
    // Importers read membership and ownership (candidate rows, initialization dependencies).
    for (const importer of [...port.importers(path), ...(warm.readers.get(path) ?? [])]) {
      if (!sourceSet.has(importer)) continue;
      candidates.add(importer);
      mark(importer, "inputs");
    }
  }
  if (projection === "server") {
    // A module joining or leaving the compiled server changes its importers' external rows.
    for (const path of stage.serverHostChanged) {
      for (const importer of [path, ...port.importers(path), ...(warm.readers.get(path) ?? [])]) {
        if (!sourceSet.has(importer)) continue;
        candidates.add(importer);
        mark(importer, "inputs");
      }
    }
    // A changed entry id is a row of its root module's entries and server rows.
    for (const row of changes.entries) {
      const path = labelModulePath(row.label);
      candidates.add(path);
      mark(path, "identity");
    }
  }
  if (projection === "client") {
    for (const path of changes.crossHost) {
      candidates.add(path);
      mark(path, "identity");
    }
  }
  for (const path of stage.rebuilt) mark(path, "inputs");
  for (const path of [...candidates]) if (!sourceSet.has(path)) candidates.delete(path);
  return candidates;
}

/** Client units naming an operation or query identity of the basis that `producer` no longer issues. */
function staleIdentityCallers(
  producer: InterpretedProjectionProducerV1,
  warm: InterpretedProjectionBasisV1,
): readonly string[] {
  if (producer.identities === undefined) return [];
  const stale = staleServerIdentitiesV1(
    [...warm.identities.callers.keys()].filter(
      (key) => key.startsWith("operation") || key.startsWith("query"),
    ),
    producer.identities(),
  );
  return identityCallersV1(warm.identities, stale);
}

/** Modules holding an issued identity (`holders`) whose basis unit does not name it, sorted. */
function unnamedIdentityHolders(
  producer: InterpretedProjectionProducerV1,
  warm: InterpretedProjectionBasisV1,
): readonly string[] {
  const paths = new Set<string>();
  for (const [key, holders] of producer.holders?.() ?? []) {
    const named = warm.identities.callers.get(key);
    for (const path of holders) if (named?.has(path) !== true) paths.add(path);
  }
  return [...paths].sort(compareText);
}

/**
 * Whether every unit taken from the store is also prepared afresh and compared, throwing on a
 * difference (`KARST_REUSE_ASSERT=assert`; every Vitest lane sets it).
 */
const interpretedReuseAssert = reuseAssertEnabled;

const flagText = (value: boolean): string => (value ? "1" : "0");
const declKeyText = (key: DeclKey | undefined): string =>
  key === undefined ? "" : `${key.modulePath}\0${key.localName}`;
/** Everything a unit reads of a declaration record: its key, kind, flags and node (by content id). */
const declarationText = (record: DeclRecord | undefined): string =>
  record === undefined
    ? ""
    : [
        record.key.modulePath,
        record.key.localName,
        record.declKind,
        flagText(record.exported),
        record.bindingKind,
        record.initializerClass,
        record.declaration.id,
      ].join("\0");
/** A callee signature as the effect producer read it; plain JSON, so absent fields drop out. */
const importedEffectText = (answer: LinkedImportedEffectV1 | undefined): string =>
  answer === undefined ? "" : canonicalJsonText(JSON.parse(JSON.stringify(answer)) as unknown);

/**
 * `basis`, answering as it does and recording each distinct question with its answer. `reads`
 * is undefined when the preparation touched `ownedModulePaths` other than by `has`: a unit
 * prepared so is never stored.
 */
function recordingBasis(basis: NfProjectionBasis): {
  readonly basis: NfProjectionBasis;
  readonly note: (read: BasisReadV1) => void;
  readonly reads: () => readonly BasisReadV1[] | undefined;
} {
  const reads = new Map<string, BasisReadV1>();
  let unrecorded = false;
  const note = (read: BasisReadV1): void => {
    const id = `${read[0]}\0${read[1]}\0${read[2]}`;
    if (!reads.has(id)) reads.set(id, read);
  };
  const { resolution } = basis;
  const owned = basis.ownedModulePaths;
  const has = (path: string): boolean => {
    const answer = owned.has(path);
    note(["has", path, "", flagText(answer)]);
    return answer;
  };
  const ownedModulePaths = new Proxy(owned, {
    get(target, property) {
      if (property === "has") return has;
      unrecorded = true;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  return {
    basis: {
      ...basis,
      ownedModulePaths,
      owns: (modulePath, localName) => {
        const answer = basis.owns(modulePath, localName);
        note(["owns", modulePath, localName, flagText(answer)]);
        return answer;
      },
      resolution: {
        local: (path, name) => {
          const answer = resolution.local(path, name);
          note(["local", path, name, declKeyText(answer)]);
          return answer;
        },
        imported: (path, local) => {
          const answer = resolution.imported(path, local);
          note(["imported", path, local, declKeyText(answer)]);
          return answer;
        },
        exportOwner: (path, name) => {
          const answer = resolution.exportOwner(path, name);
          note(["exportOwner", path, name, declKeyText(answer)]);
          return answer;
        },
        declaration: (key) => {
          const answer = resolution.declaration(key);
          note(["declaration", key.modulePath, key.localName, declarationText(answer), key]);
          return answer;
        },
        hasModule: (path) => {
          const answer = resolution.hasModule(path);
          note(["hasModule", path, "", flagText(answer)]);
          return answer;
        },
      },
    },
    note,
    reads: () => (unrecorded ? undefined : Object.freeze([...reads.values()])),
  };
}

/** The answer `basis` (and `moduleId`) gives now to a recorded question, as it was recorded. */
function basisAnswer(
  basis: NfProjectionBasis,
  moduleId: (path: string) => string,
  read: BasisReadV1,
): string {
  switch (read[0]) {
    case "module":
      return moduleId(read[1]);
    case "has":
      return flagText(basis.ownedModulePaths.has(read[1]));
    case "owns":
      return flagText(basis.owns(read[1], read[2]));
    case "local":
      return declKeyText(basis.resolution.local(read[1], read[2]));
    case "imported":
      return declKeyText(basis.resolution.imported(read[1], read[2]));
    case "exportOwner":
      return declKeyText(basis.resolution.exportOwner(read[1], read[2]));
    case "hasModule":
      return flagText(basis.resolution.hasModule(read[1]));
    case "declaration":
      return declarationText(basis.resolution.declaration(read[4]));
  }
}

function sameEffectsResult(left: LinkedUnitEffectsResult, right: LinkedUnitEffectsResult): boolean {
  return left.ok && right.ok
    ? sameLinkedUnitEffectsV1(left.value, right.value)
    : !left.ok &&
        !right.ok &&
        JSON.stringify(left.diagnostics) === JSON.stringify(right.diagnostics);
}

interface ModuleInput {
  readonly input: Omit<NfUnitInput, "effects">;
  readonly rows: InterpretedModuleRowsV1;
  readonly key: string;
}

const REASON_RANK: Record<InterpretedPreparationReasonV1, number> = {
  own: 0,
  ownership: 1,
  identity: 2,
  inputs: 3,
  summary: 4,
};

/**
 * Prepare one projection of `stage` with `producer`: the cutoff loop, the record update, effects
 * and the issuer's qualification. A stage without interpreted modules has no NF record.
 */
export function prepareInterpretedProjectionV1(
  stage: InterpretedSuccessorStageV1,
  producer: InterpretedProjectionProducerV1,
): ProjectionOutcome {
  if (producer.projection === "server" && producer.partitionId !== stage.serverPartitionId) {
    throw new InterpretedSuccessorInvariantError(
      "partition-mismatch",
      `the server producer's partition ${producer.partitionId} is not the stage's ${stage.serverPartitionId}`,
    );
  }
  return prepareProjection(stage, producer);
}

function prepareProjection(
  shared: InterpretedSuccessorStageV1,
  producer: InterpretedProjectionProducerV1,
): ProjectionOutcome {
  const projection = producer.projection;
  const { port, resolution, sources } = shared;
  const producerOmitted = producer.omitted?.() ?? EMPTY_SET;
  // The server projection never carries a unit for a module the server runs compiled.
  const omitted: ReadonlySet<string> =
    projection !== "server" || shared.compiledServer.size === 0
      ? producerOmitted
      : producerOmitted.size === 0
        ? shared.compiledServer
        : new Set([...producerOmitted, ...shared.compiledServer]);
  // The interpreted modules the projection carries: candidate rows bind them as internal.
  const members: ReadonlySet<string> =
    omitted.size === 0
      ? shared.sourceSet
      : new Set([...shared.sourceSet].filter((path) => !omitted.has(path)));
  // The modules with a unit: the record's roster.
  const sourceSet: ReadonlySet<string> =
    projection !== "server" || producer.units !== "run"
      ? members
      : producerOmitted.size === 0
        ? shared.serverUnits
        : new Set([...shared.serverUnits].filter((path) => !producerOmitted.has(path)));
  const previous = shared.basis?.[projection] ?? null;
  const ownedPaths: ReadonlySet<string> =
    omitted.size === 0
      ? shared.owned[projection]
      : new Set([...shared.owned[projection]].filter((path) => !omitted.has(path)));
  const recordProfile = recordProfileOf(producer.profile);
  const profileKey = canonicalJsonText(recordProfile);
  const abiKey = abiKeyOf(recordProfile);
  const shapeKey = producerShapeKey(producer);
  const report = (
    mode: InterpretedPreparationReportV1["mode"],
    fields: Partial<InterpretedPreparationReportV1> = {},
  ): InterpretedPreparationReportV1 =>
    Object.freeze({
      projection,
      mode,
      prepared: [],
      changed: [],
      reasons: [],
      ownershipWalked: shared.derived?.changes.walked ?? false,
      initializer: null,
      ...fields,
    });

  if (shared.derived === null || (ownedPaths.size === 0 && producer.record !== "always")) {
    // No owner rows: the projection has no NF record.
    return {
      ok: true,
      basis: null,
      successor: null,
      report:
        previous === null
          ? report({ kind: "none" })
          : report(
              { kind: "warm", closure: "local" },
              { changed: previous.prepared.record.units.map((row) => row.path) },
            ),
    };
  }
  const coldReason: InterpretedColdReasonV1 | undefined =
    shared.cold ??
    (previous === null
      ? "no-predecessor-record"
      : previous.abiKey !== abiKey
        ? "abi-change"
        : previous.profileKey !== profileKey || previous.shapeKey !== shapeKey
          ? "execution-configuration"
          : undefined);
  const warm = coldReason === undefined ? previous! : null;
  const derivedStage = shared.derived;

  const ownership = ownershipOf(derivedStage.graph, projection, ownedPaths);
  const linkBasis: NfProjectionBasis = {
    projection,
    partitionId: producer.partitionId,
    linkingAbi: DECLARATION_GRAIN_ABI,
    jsxTagReferences: true,
    ownedModulePaths: sourceSet,
    owns: ownership.owns,
    resolution,
  };
  const contextOf = (path: string): InterpretedModuleContextV1 => ({
    file: envelopeFileOf(port, path),
    profile: sources.get(path)!,
    ownership,
    resolution,
    sources: members,
  });

  // Per-module state, copy-on-write over the predecessor's.
  const inputs = new Overlay<string, string>(warm?.inputs ?? EMPTY_MAP);
  const summaries = new Overlay<string, string>(warm?.summaries ?? EMPTY_MAP);
  const reads = new Overlay<string, readonly string[]>(warm?.reads ?? EMPTY_MAP);
  const readers = new Overlay<string, ReadonlySet<string>>(warm?.readers ?? EMPTY_MAP);
  const entries = new Overlay<string, readonly EntryRow[]>(warm?.entries ?? EMPTY_MAP);
  const candidatePartitions = new Overlay<string, readonly string[]>(
    warm?.candidatePartitions ?? EMPTY_MAP,
  );
  const grants = new Overlay<string, readonly SharedCallGrant[]>(warm?.grants ?? EMPTY_MAP);
  const unitEffects =
    producer.effects === undefined
      ? undefined
      : new Overlay<string, LinkedUnitEffectsResult>(warm?.unitEffects ?? EMPTY_MAP);
  const collectionReads =
    producer.effects?.collectionReads === undefined
      ? undefined
      : new Overlay<string, CollectionReadsV1>(warm?.collectionReads ?? EMPTY_MAP);
  const units = new Overlay<string, NfPreparedUnit>(warm?.prepared.units ?? EMPTY_MAP);
  // With a store, each preparation is recorded under its content key, and a dirty unit may be
  // taken from an equal earlier preparation (`InterpretedUnitStoreV1`).
  const store = shared.units;
  // The context's digest: its text (the configuration, profile and ABI keys) runs to kilobytes,
  // and a store holds up to 4,096 keys.
  const storeContext =
    store === undefined
      ? ""
      : hashCanonicalId(
          "b3:",
          KEY_ENCODER.encode(
            [
              port.configurationKey,
              shared.serverPartitionId,
              projection,
              profileKey,
              abiKey,
              shapeKey,
              producer.partitionId,
            ].join("\0"),
          ),
        );
  const setReads = (path: string, next: readonly string[]): void => {
    const before = reads.get(path) ?? [];
    if (before.join("\0") === next.join("\0")) return;
    for (const target of before) {
      const set = new Set(readers.get(target));
      set.delete(path);
      if (set.size === 0) readers.delete(target);
      else readers.set(target, set);
    }
    for (const target of next) readers.set(target, new Set([...(readers.get(target) ?? []), path]));
    if (next.length === 0) reads.delete(path);
    else reads.set(path, next);
  };
  // A module that left the projection (removed, newly omitted, or no longer run on the server)
  // drops its unit.
  const removedPaths =
    warm === null ? [] : [...warm.prepared.units.keys()].filter((path) => !sourceSet.has(path));
  for (const path of removedPaths) {
    setReads(path, []);
    for (const overlay of [
      inputs,
      summaries,
      entries,
      candidatePartitions,
      grants,
      units,
    ] as Overlay<string, unknown>[])
      overlay.delete(path);
    unitEffects?.delete(path);
    collectionReads?.delete(path);
  }

  // Candidates: affected modules, derived closures and volatile producer rows.
  const reasons = new Map<string, InterpretedPreparationReasonV1>();
  const hints = new Map<string, InterpretedPreparationReasonV1>();
  const mark = (path: string, reason: InterpretedPreparationReasonV1): void => {
    if (!sourceSet.has(path)) return;
    const known = hints.get(path);
    if (known === undefined || REASON_RANK[reason] < REASON_RANK[known]) hints.set(path, reason);
  };
  // Volatile rows read facts no work item names: recomputed while volatile, and once more after,
  // so a module that stops reading them (a route removed) drops what it read.
  const volatile: ReadonlySet<string> = new Set(
    [...producer.volatile()].filter((path) => sourceSet.has(path)),
  );
  let candidates: Set<string>;
  if (warm === null) {
    candidates = new Set(sourceSet);
  } else {
    candidates = stageCandidates(shared, projection, warm, mark);
    if (projection === "client" && producer.identities !== undefined) {
      // Callers of an identity that went away, and holders of one their unit does not name yet.
      const callers = [
        ...new Set([
          ...staleIdentityCallers(producer, warm),
          ...unnamedIdentityHolders(producer, warm),
        ]),
      ];
      workCount("service.interpreted.identity-callers", callers.length);
      for (const path of callers) {
        candidates.add(path);
        mark(path, "identity");
      }
    }
    for (const path of [...volatile, ...warm.volatile]) candidates.add(path);
    const reads = producer.reads?.();
    if (reads !== undefined) {
      let changed = 0;
      for (const path of sourceSet) {
        const now = reads.get(path) ?? [];
        const was = units.get(path)?.unit.reads ?? [];
        if (now.length === 0 && was.length === 0) continue;
        if (canonicalJsonEqual(now, was)) continue;
        candidates.add(path);
        mark(path, "inputs");
        changed += 1;
      }
      workCount("service.interpreted.read-row-changes", changed);
    }
    // A module that rejoined the projection (no longer omitted, or newly run on the server) has
    // no unit yet.
    for (const path of sourceSet) if (!units.has(path)) candidates.add(path);
  }
  for (const path of [...candidates]) if (!sourceSet.has(path)) candidates.delete(path);

  // Entries first: route and query rows read the whole roster.
  for (const path of candidates) {
    const next = Object.freeze([...producer.entries(path, contextOf(path))]);
    if (!canonicalJsonEqual(next, entries.get(path) ?? [])) {
      if (next.length === 0) entries.delete(path);
      else entries.set(path, next);
    }
  }
  let entryList: readonly EntryRow[] | undefined;
  const allEntries = (): readonly EntryRow[] =>
    (entryList ??= Object.freeze(
      [...entries.value()]
        .sort(([left], [right]) => compareText(left, right))
        .flatMap(([, rows]) => rows),
    ));

  const moduleInputs = new Map<string, ModuleInput>();
  const inputOf = (path: string): ModuleInput => {
    const known = moduleInputs.get(path);
    if (known !== undefined) return known;
    const context = contextOf(path);
    const rows = producer.rows(path, context, allEntries());
    const unitInput: Omit<NfUnitInput, "effects"> = {
      file: context.file,
      moduleId: context.file.module.id,
      profile: context.profile,
      owned: ownership.owned(path),
      externalCandidates: rows.externalCandidates,
      environmentCandidates: rows.environmentCandidates,
      crossHost: rows.crossHost,
      operations: rows.operations,
      queries: rows.queries,
      actions: rows.actions ?? [],
      server: rows.server,
      sites: rows.sites,
      reads: rows.reads ?? [],
    };
    // A digest, not the text: the unit store keeps up to 4,096 keys, and a module's key text runs
    // to kilobytes (its sites and rows).
    const key = inputKeyDigest({
      moduleId: unitInput.moduleId,
      profile: unitInput.profile,
      imports: context.file.imports.map((row) => [
        row.local,
        row.imported,
        row.specifier ?? null,
        resolution.imported(path, row.local) ?? null,
      ]),
      owned: unitInput.owned,
      entries: entries.get(path) ?? [],
      externalCandidates: rows.externalCandidates,
      // What the record's external-target row of each candidate reads (`externalTargetOf`).
      externalTargets: rows.externalCandidates.map(
        (row) => externalTargetRowOf(resolution, row) ?? null,
      ),
      environmentCandidates: rows.environmentCandidates,
      crossHost: rows.crossHost,
      operations: rows.operations,
      queries: rows.queries,
      actions: rows.actions ?? [],
      server: rows.server,
      sites: rows.sites,
      reads: rows.reads ?? [],
      unsupported: [...(rows.unsupported ?? [])].sort(([left], [right]) =>
        compareText(left, right),
      ),
      diagnostics: rows.diagnostics ?? [],
      key: rows.key ?? null,
      // A unit's edges read its targets' membership and ownership, whatever its own rows use.
      initDependencies: nfInitializationDependencies(linkBasis, context.file, []),
      // As do its `import()` rows.
      dynamicImports: nfUnitDynamicImports(
        linkBasis,
        path,
        context.file.module,
        moduleStatements(context.file.module),
        [],
      ),
    });
    const value = { input: unitInput, rows, key };
    moduleInputs.set(path, value);
    const partitions = [
      ...new Set(rows.externalCandidates.map((row) => row.target.partitionId)),
    ].sort(compareText);
    if (partitions.join("\0") !== (candidatePartitions.get(path) ?? []).join("\0")) {
      if (partitions.length === 0) candidatePartitions.delete(path);
      else candidatePartitions.set(path, partitions);
    }
    return value;
  };

  // The dirty set: own reasons, changed inputs and new modules. A candidate's hint names the
  // derived closure that made it one; it is the reason only when its inputs changed.
  const dirty = new Set<string>();
  // A unit with no recorded reads (none prepared it with this producer) counts as read changed.
  const collectionReadChanged = (path: string): boolean => {
    if (collectionReads === undefined) return false;
    const recorded = collectionReads.get(path);
    return (
      recorded === undefined ||
      recorded.some(([name, text]) => producer.effects!.collectionReadNow!(name) !== text)
    );
  };
  for (const path of candidates) {
    const { key } = inputOf(path);
    if (warm === null) {
      dirty.add(path);
    } else if (shared.own.has(path) || shared.added.has(path)) {
      dirty.add(path);
      reasons.set(path, "own");
    } else if (
      shared.rebuilt.has(path) ||
      inputs.get(path) !== key ||
      !units.has(path) ||
      collectionReadChanged(path)
    ) {
      dirty.add(path);
      reasons.set(path, hints.get(path) ?? "inputs");
    }
  }

  // Prepare in the predecessor's initialization order (callees first), then path order; a unit
  // prepared before a summary it read changed is prepared again.
  const order = new Map<string, number>();
  if (warm !== null) {
    // A dirty module the predecessor did not initialize (an added module) has no position: it goes
    // just before its earliest importer, so the importer reads its summary on its first preparation
    // instead of being prepared again when that summary appears.
    const sequence = [...warm.prepared.record.initialization];
    const placed = new Set(sequence);
    const place = (path: string): void => {
      if (placed.has(path)) return;
      placed.add(path);
      const importers = port.importers(path).filter((row) => sourceSet.has(row));
      importers.forEach(place);
      const at = Math.min(
        sequence.length,
        ...importers.map((row) => sequence.indexOf(row)).filter((index) => index >= 0),
      );
      sequence.splice(at, 0, path);
    };
    for (const path of [...dirty].sort(compareText)) place(path);
    sequence.forEach((path, index) => order.set(path, index));
  } else if (producer.effects !== undefined) {
    const paths = [...sourceSet];
    nfInitializationOrder(
      paths,
      (path) =>
        nfInitializationDependencies(linkBasis, envelopeFileOf(port, path), []).filter((target) =>
          sourceSet.has(target),
        ),
      [],
    ).forEach((path, index) => order.set(path, index));
  }
  const priority = (left: string, right: string): number =>
    (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER) ||
    compareText(left, right);
  const results = new Map<string, NfUnitResult>();
  const preparedOrder: string[] = [];
  const queue = new Set(dirty);
  const limit = sourceSet.size * (sourceSet.size + 1) + 1;
  let summaryRechecks = 0;
  const importedEffect = (target: BindingRef): LinkedImportedEffectV1 | undefined => {
    const callee = unitEffects!.get(target.modulePath);
    if (callee === undefined || !callee.ok) return { kind: "unavailable" };
    const row = callee.value.exported.find((candidate) => candidate.name === target.localName);
    return row === undefined ? undefined : { kind: "signature", signature: row.signature };
  };
  /** `result` as the unit's effects; an equal result keeps the retained object. */
  const keepEffects = (path: string, result: LinkedUnitEffectsResult): LinkedUnitEffectsResult => {
    const before = unitEffects!.get(path);
    const kept =
      before !== undefined &&
      before.ok &&
      result.ok &&
      sameLinkedUnitEffectsV1(before.value, result.value)
        ? before
        : result;
    if (kept !== before) unitEffects!.set(path, kept);
    return kept;
  };
  /** The effect rows of `path`'s unit; `imported` receives each callee signature the producer read. */
  const effectsOf =
    (
      path: string,
      settle: (result: LinkedUnitEffectsResult) => LinkedUnitEffectsResult,
      imported?: (readonly [string, string, string])[],
    ) =>
    (source: NfUnitEffectsSourceV1): readonly NfSummaryEffectV1[] => {
      const kept = settle(
        producer.effects!.unit(source, {
          entries: entries.get(path) ?? [],
          imported:
            imported === undefined
              ? importedEffect
              : (target) => {
                  const answer = importedEffect(target);
                  imported.push([target.modulePath, target.localName, importedEffectText(answer)]);
                  return answer;
                },
        }),
      );
      // The unit's canonical JSON holds plain JSON: no absent-valued fields.
      return kept.ok
        ? kept.value.exported.map((row) => ({
            name: row.name,
            signature: JSON.parse(JSON.stringify(row.signature)) as NfSummaryEffectV1["signature"],
          }))
        : [];
    };
  /**
   * Whether every answer `entry` recorded is the same now (basis questions, callee signatures read
   * so far in this loop, collection reads): preparing the unit now would ask the same questions and
   * return the same unit and effects.
   */
  const holdsNow = (entry: InterpretedUnitReadsV1): boolean =>
    (unitEffects === undefined || (entry.effects !== null && entry.imported !== null)) &&
    (collectionReads === undefined ||
      (entry.collectionReads !== null &&
        entry.collectionReads.every(
          ([name, text]) => producer.effects!.collectionReadNow!(name) === text,
        ))) &&
    entry.reads.every((read) => basisAnswer(linkBasis, moduleIdOf, read) === read[3]) &&
    (unitEffects === undefined ||
      entry.imported!.every(
        ([modulePath, localName, answer]) =>
          importedEffectText(importedEffect({ modulePath, localName })) === answer,
      ));
  /** The audit of a stored unit: prepare it afresh (no state is written) and compare. */
  const auditStoredUnit = (
    path: string,
    input: Omit<NfUnitInput, "effects">,
    stored: InterpretedUnitReadsV1,
  ): void => {
    let effects: LinkedUnitEffectsResult | undefined;
    const fresh = prepareNfUnit(
      linkBasis,
      producer.effects === undefined
        ? input
        : { ...input, effects: effectsOf(path, (result) => (effects = result)) },
    );
    const read =
      collectionReads === undefined ? undefined : producer.effects!.collectionReads!(path);
    const unit = stored.unit;
    if (
      !fresh.ok ||
      fresh.id !== unit.id ||
      fresh.node.id !== unit.node.id ||
      fresh.sourceModuleId !== unit.sourceModuleId ||
      !canonicalJsonEqual(fresh.usedExternals, unit.usedExternals) ||
      !canonicalJsonEqual(fresh.usedEnvironment, unit.usedEnvironment) ||
      (effects === undefined
        ? stored.effects !== null
        : stored.effects === null || !sameEffectsResult(effects, stored.effects)) ||
      (collectionReads !== undefined && !canonicalJsonEqual(read ?? null, stored.collectionReads))
    )
      throw new Error(
        `interpreted successor: the unit of ${path} taken from the unit store differs from its preparation (KARST_REUSE_ASSERT)`,
      );
  };
  const moduleIdOf = (path: string): string => port.module(path)?.id ?? "";
  let reusedUnits = 0;
  while (queue.size > 0) {
    const path = [...queue].sort(priority)[0]!;
    queue.delete(path);
    if (preparedOrder.length >= limit)
      throw new Error("interpreted successor: the cutoff loop does not converge");
    const { input, key } = inputOf(path);
    const keyed = store === undefined ? undefined : `${storeContext}\0${path}\0${key}`;
    const stored = keyed === undefined ? undefined : store!.take(keyed, holdsNow);
    let result: NfUnitResult;
    if (stored !== undefined) {
      if (interpretedReuseAssert()) auditStoredUnit(path, input, stored);
      result = stored.unit;
      if (unitEffects !== undefined) keepEffects(path, stored.effects!);
      if (collectionReads !== undefined) collectionReads.set(path, stored.collectionReads!);
      reusedUnits += 1;
    } else {
      const recorder = keyed === undefined ? undefined : recordingBasis(linkBasis);
      const imported: (readonly [string, string, string])[] | undefined =
        recorder === undefined || producer.effects === undefined ? undefined : [];
      result = prepareNfUnit(
        recorder?.basis ?? linkBasis,
        producer.effects === undefined
          ? input
          : {
              ...input,
              effects: effectsOf(path, (effects) => keepEffects(path, effects), imported),
            },
      );
      let read: CollectionReadsV1 | undefined;
      if (collectionReads !== undefined) {
        read = producer.effects!.collectionReads!(path);
        if (read === undefined) collectionReads.delete(path);
        else collectionReads.set(path, read);
      }
      if (recorder !== undefined) {
        if (result.ok && producer.effects !== undefined)
          for (const binding of result.unit.bindings)
            if (binding.kind === "internal-cell" && binding.to.modulePath !== path)
              recorder.note([
                "module",
                binding.to.modulePath,
                "",
                moduleIdOf(binding.to.modulePath),
              ]);
        const reads = recorder.reads();
        // A unit whose collection reads are tracked but unnamed is never taken: it is not stored.
        if (
          result.ok &&
          reads !== undefined &&
          (collectionReads === undefined || read !== undefined)
        )
          store!.record(
            keyed!,
            Object.freeze({
              unit: result,
              reads,
              imported: imported === undefined ? null : Object.freeze(imported),
              effects: unitEffects?.get(path) ?? null,
              collectionReads: read ?? null,
            }),
          );
      }
    }
    results.set(path, result);
    preparedOrder.push(path);
    let summaryChanged = true;
    if (result.ok) {
      const summary = readerSummaryText(result.unit);
      summaryChanged = summaries.get(path) !== summary;
      summaries.set(path, summary);
      setReads(path, unitReads(result.unit, resolution));
    } else {
      summaries.delete(path);
      unitEffects?.delete(path);
    }
    if (!summaryChanged || warm === null) continue;
    for (const reader of new Set([...(readers.get(path) ?? []), ...port.importers(path)])) {
      if (reader === path || !sourceSet.has(reader) || queue.has(reader)) continue;
      // A reader prepared before this summary changed is prepared again.
      queue.add(reader);
      summaryRechecks += 1;
      if (!reasons.has(reader)) reasons.set(reader, "summary");
    }
  }
  workCount("service.interpreted.summary-rechecks", summaryRechecks);
  // Units settled, prepared or taken from the store; the reused ones also count on their own.
  workCount(`service.interpreted.units-prepared.${projection}`, preparedOrder.length);
  if (reusedUnits > 0) workCount(`service.interpreted.units-reused.${projection}`, reusedUnits);
  const preparedPaths = Object.freeze([...new Set(preparedOrder)].sort(compareText));
  const reasonRows =
    warm === null
      ? []
      : preparedPaths.map((path) => Object.freeze({ path, reason: reasons.get(path) ?? "inputs" }));
  const mode: InterpretedPreparationReportV1["mode"] =
    coldReason !== undefined
      ? { kind: "cold", reason: coldReason }
      : {
          kind: "warm",
          closure: preparedPaths.length === sourceSet.size ? "whole-program" : "local",
        };
  const failedReport = () => report(mode, { prepared: preparedPaths, reasons: reasonRows });

  // Refusals in the cold order: module rows, then manifest and unit validation, then resolution
  // with the cycle check, then used rows the producer refuses.
  const moduleDiagnostics = preparedPaths.flatMap((path) => inputOf(path).rows.diagnostics ?? []);
  if (moduleDiagnostics.length > 0)
    return {
      ok: false,
      stage: "rows",
      report: failedReport(),
      diagnostics: canonicalDiagnostics(moduleDiagnostics),
    };
  const validation: NfDiagnostic[] = [];
  if (warm === null) {
    validateNfRecordTables(
      linkBasis,
      {
        entries: allEntries(),
        externalCandidates: [...sourceSet].flatMap((path) => inputOf(path).rows.externalCandidates),
        // The candidate manifest's edges: every candidate row's partition (the record keeps `dependencyEdges`).
        partitionDependencyEdges: dependencyEdges("candidates"),
      },
      validation,
    );
  }
  for (const result of results.values())
    if (!result.ok && result.stage === "validation") validation.push(...result.diagnostics);
  if (validation.length > 0)
    return {
      ok: false,
      stage: "validation",
      report: failedReport(),
      diagnostics: canonicalDiagnostics(validation),
    };
  const resolutionDiagnostics = [...results.values()].flatMap((result) =>
    result.ok ? [] : result.diagnostics,
  );
  if (resolutionDiagnostics.length > 0) {
    nfInitializationOrder(
      [...sourceSet],
      (path) => {
        const result = results.get(path);
        return result === undefined
          ? (units.get(path)?.unit.initDependencies ?? [])
          : result.ok
            ? result.unit.initDependencies
            : (result.initDependencies ?? []);
      },
      resolutionDiagnostics,
    );
    return {
      ok: false,
      stage: "resolution",
      report: failedReport(),
      diagnostics: canonicalDiagnostics(resolutionDiagnostics),
    };
  }
  const unsupported = preparedPaths.flatMap((path) => {
    const rows = inputOf(path).rows;
    const result = results.get(path) as Extract<NfUnitResult, { ok: true }>;
    return rows.unsupported === undefined
      ? []
      : result.usedExternals.flatMap((row) => rows.unsupported!.get(row.localSlot) ?? []);
  });
  if (unsupported.length > 0)
    return {
      ok: false,
      stage: "unsupported",
      report: failedReport(),
      diagnostics: canonicalDiagnostics(unsupported),
    };

  // Units: an unchanged prepared unit keeps its retained object (claims keep their identity).
  const changedUnits = new Map<string, NfPreparedUnit | null>();
  const changedIds: string[] = [];
  for (const path of removedPaths) {
    changedUnits.set(path, null);
    changedIds.push(path);
  }
  for (const path of preparedPaths) {
    const next = preparedUnitOf(results.get(path) as Extract<NfUnitResult, { ok: true }>);
    const before = units.get(path);
    const kept = before !== undefined && samePreparedUnit(before, next) ? before : next;
    if (kept !== before) units.set(path, kept);
    if (before === undefined || before.id !== kept.id) changedIds.push(path);
    changedUnits.set(path, kept);
    inputs.set(path, inputOf(path).key);
  }
  for (const path of candidates) inputs.set(path, inputOf(path).key);
  // A changed installed library or host binding rewrites the rows of unchanged units too.
  const tablesKey = producer.tables?.(units.value()) ?? producer.tablesKey;
  if (warm !== null && warm.tablesKey !== tablesKey) {
    for (const [path, unit] of units.value())
      if (unit.usedEnvironment.length > 0 && !changedUnits.has(path)) changedUnits.set(path, unit);
  }

  // Grants: prepared strict units, and strict readers of prepared units (target node ids).
  let grantsChanged = warm === null;
  const regrant = new Set(preparedPaths);
  for (const path of [...preparedPaths, ...removedPaths])
    for (const reader of readers.get(path) ?? []) regrant.add(reader);
  for (const path of regrant) {
    const unit = units.get(path)?.unit;
    if (unit === undefined) continue;
    const next = callGrantsOfUnit(unit, port, (target) => sources.get(target));
    if (canonicalJsonEqual(next, grants.get(path) ?? [])) continue;
    grantsChanged = true;
    if (next.length === 0) grants.delete(path);
    else grants.set(path, next);
    if (!changedUnits.has(path)) changedUnits.set(path, units.get(path)!);
  }
  for (const path of removedPaths) if (warm!.grants.has(path)) grantsChanged = true;
  const callGrants = (): readonly SharedCallGrant[] =>
    [...grants.value()]
      .sort(([left], [right]) => compareText(left, right))
      .flatMap(([, rows]) => rows);

  function dependencyEdges(
    rule = producer.dependencyEdges,
  ): PartitionManifest["partitionDependencyEdges"] {
    const partitions = new Set<string>();
    if (rule === "candidates") {
      for (const rows of candidatePartitions.value().values())
        for (const partition of rows) partitions.add(partition);
    } else {
      for (const unit of units.value().values())
        for (const row of unit.usedExternals) partitions.add(row.target.partitionId);
      for (const result of results.values())
        if (result.ok)
          for (const row of result.usedExternals) partitions.add(row.target.partitionId);
    }
    return [...partitions]
      .sort(compareText)
      .map((toPartitionId) => ({ fromPartitionId: producer.partitionId, toPartitionId }));
  }

  // The record: cold over every unit, warm by changed keys.
  const externalTarget = externalTargetOf(resolution);
  const hostBindings = (used: readonly EnvironmentBindingRequirement[]) =>
    producer.hostBindings(used, (path) => sources.get(path)!);
  const siteRosterId = producer.siteRosterId?.([...units.value().keys()]) ?? null;
  let recordResult:
    | {
        readonly ok: true;
        readonly record: PreparedNfRecord["record"];
        readonly bytes: Uint8Array;
        readonly parts: PreparedNfRecord["recordParts"];
        readonly id: PreparedNfRecord["id"];
        readonly slots: ReadonlyMap<string, string>;
      }
    | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };
  if (warm === null) {
    recordResult = prepareNfRecord({
      basis: linkBasis,
      profile: recordProfile,
      entries: allEntries(),
      partitionDependencyEdges: dependencyEdges(),
      units: units.value(),
      externalTarget,
      hostBindings,
      callGrants: callGrants(),
      siteRosterId,
      ...(producer.commit === undefined ? {} : { commit: producer.commit }),
      ...(producer.attachmentHooks === true ? { attachmentHooks: true as const } : {}),
    });
  } else {
    const entriesChanged = !canonicalJsonEqual(
      [...allEntries()].sort((left, right) => compareText(left.entryId, right.entryId)),
      warm.prepared.record.entries,
    );
    const edges = dependencyEdges();
    const edgesChanged = !canonicalJsonEqual(edges, warm.prepared.record.partitionDependencyEdges);
    recordResult = updateNfRecord({
      basis: linkBasis,
      previous: {
        record: warm.prepared.record,
        units: warm.prepared.units,
        slots: warm.prepared.slots,
      },
      units: changedUnits,
      ...(entriesChanged ? { entries: allEntries() } : {}),
      ...(edgesChanged ? { partitionDependencyEdges: edges } : {}),
      externalTarget,
      hostBindings,
      ...(grantsChanged ? { callGrants: callGrants() } : {}),
      siteRosterId,
      ...(producer.commit === undefined ? {} : { commit: producer.commit }),
      ...(producer.attachmentHooks === true ? { attachmentHooks: true as const } : {}),
    });
  }
  if (!recordResult.ok)
    return {
      ok: false,
      stage: "record",
      report: failedReport(),
      diagnostics: canonicalDiagnostics(recordResult.diagnostics),
    };
  const record = recordResult.record;

  // The view by reference, then effects and the issuer's qualification.
  const orderedUnits = new Map(record.units.map(({ path }) => [path, units.get(path)!] as const));
  const slots = recordResult.slots;
  const admitted = admitNfRecordView({
    record,
    id: recordResult.id,
    units: new Map(
      [...orderedUnits].map(([path, unit]) => [path, { unit: unit.unit, node: unit.node }]),
    ),
  });
  if (!admitted.ok)
    return {
      ok: false,
      stage: "admission",
      report: failedReport(),
      diagnostics: canonicalDiagnostics(admitted.diagnostics),
    };
  const view = admittedNfClaimOwnerV1(admitted.record)!.view;
  let effects: Extract<RecordEffectsResult, { readonly ok: true }> | null = null;
  if (unitEffects !== undefined) {
    const composed = composeRecordEffects(view, unitEffects.value());
    if (!composed.ok)
      return {
        ok: false,
        stage: "effects",
        report: failedReport(),
        diagnostics: canonicalDiagnostics(composed.diagnostics),
      };
    effects = composed;
  }
  const prepared: PreparedNfRecord = Object.freeze({
    record,
    recordBytes: recordResult.bytes,
    recordParts: recordResult.parts,
    id: recordResult.id,
    units: orderedUnits,
    slots,
    admitted: admitted.record,
    view,
    manifest: view.partition,
  });
  const sourcePaths =
    previous !== null &&
    previous.sourcePaths.length === sourceSet.size &&
    previous.sourcePaths.every((path) => sourceSet.has(path))
      ? previous.sourcePaths
      : Object.freeze([...sourceSet]);
  const qualified = qualifyNfRecordAtIssuer({
    prepared,
    sourceModulePaths: sourcePaths,
    projections: derivedStage.projections,
    ...(warm === null ? {} : { previous: warm.qualification }),
    ...(shared.coverage === undefined ? {} : { coverage: shared.coverage }),
  });
  const initializer =
    qualified.work === undefined
      ? null
      : Object.freeze({
          mode:
            qualified.work.initializer.reason === undefined
              ? qualified.work.initializer.mode
              : `${qualified.work.initializer.mode}:${qualified.work.initializer.reason}`,
          evaluated: qualified.work.initializer.evaluated,
        });
  workCount("service.interpreted.initializer-reevaluations", initializer?.evaluated.length ?? 0);
  const finalReport = report(mode, {
    prepared: preparedPaths,
    changed: Object.freeze([...new Set(changedIds)].sort(compareText)),
    reasons: reasonRows,
    initializer,
  });
  if (!qualified.ok)
    return {
      ok: false,
      stage: "qualification",
      report: finalReport,
      diagnostics: canonicalDiagnostics(qualified.diagnostics),
    };

  const identities =
    projection !== "client"
      ? EMPTY_SERVER_IDENTITY_INDEX_V1
      : updateServerIdentityIndexV1(warm?.identities ?? EMPTY_SERVER_IDENTITY_INDEX_V1, [
          ...removedPaths.map((path) => [path, null] as const),
          ...preparedPaths.map((path) => [path, units.get(path)!.unit] as const),
        ]);
  const nextBasis: InterpretedProjectionBasisV1 = Object.freeze({
    projection,
    prepared,
    execution: qualified.execution,
    qualification: qualified.state,
    effects,
    profileKey,
    abiKey,
    shapeKey,
    tablesKey,
    volatile,
    inputs: inputs.value(),
    summaries: summaries.value(),
    reads: reads.value(),
    readers: readers.value(),
    entries: entries.value(),
    candidatePartitions: candidatePartitions.value(),
    grants: grants.value(),
    unitEffects: unitEffects?.value() ?? null,
    collectionReads: collectionReads?.value() ?? null,
    identities,
    sourcePaths,
  });
  return {
    ok: true,
    report: finalReport,
    basis: nextBasis,
    successor: Object.freeze({ prepared, execution: qualified.execution, effects }),
  };
}
