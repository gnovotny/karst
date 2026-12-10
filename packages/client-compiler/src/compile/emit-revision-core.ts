import {
  ecosystemLibraryIdsFromBytes,
  libraryLinkLimitsFromBytes,
  libraryLinkRootUrls,
  libraryLinkWildcardFromBytes,
} from "@karst/atlas";
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { PUBLIC_ENVIRONMENT_GLOBAL } from "@karst/nf-core/public-environment";
import {
  reuseAssertEnabled,
  workCount,
  workMark,
  workObserved,
  workTimed,
} from "@karst/crypto/work";
import {
  TraceMap,
  originalPositionFor as traceOriginalPositionFor,
} from "@jridgewell/trace-mapping";
import {
  bindSourceMapOriginsV1,
  materializeSourceMapDebugArtifactsV1,
  mergeSourceMapFragmentsV1,
} from "./source-map";
import type { ClientSourceOriginsV1, ClientSourceMapWarningV1 } from "./contracts";
import type { AttachmentSupportTableV1 } from "./attachment-hooks";

import {
  authoredSiteRefKey,
  clientModuleUrl,
  isClientModuleUrlOf,
  encodeAuthoredSiteRef,
  mintAuthoredImportTableId,
  validateAuthoredSiteRef,
  validateAuthoredSiteRoster,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
  type CurrentClientRuntimeLinkV1,
  type CurrentClientRuntimePathV1,
  type SiteTable,
  type SlotId,
} from "@karst/atlas";

import {
  CLIENT_ATTACHMENT_BINDING,
  CLIENT_SIGNAL_ORIGIN_BINDING,
  CLIENT_TRACKING_BINDING,
  ClientCompileError,
  ClientEmissionCancelledError,
  ClientHeldExportError,
  MANAGED_QUERY_FACTORIES_BINDING,
} from "./contracts";
import {
  clientAuthoredSitesByDeclarationV1,
  clientAuthoredStatementsByDeclarationV1,
  clientClaimPartitionInputAtPathV1,
  compareAdmittedServerOperationStubs,
  linkSourceOfDeclaration,
  clientAttachmentHostBindingsV1,
  moduleScopeEmissionForDeclaration,
  slotOfCallExportV1,
} from "./client-input";
import { isModuleScopeSlot, moduleScopeSlot } from "@karst/client-runtime/image-shared";
import { foreignDefinedNamesV1 } from "./module-closure";
import type {
  AdmittedServerOperationStub,
  AuthoredSiteTokenBindingV1,
  ClientSiteTreeNodeV1,
  ClientCompiledLinkChunkV1,
  ClientCompiledOwnerV1,
  ClientLinkCompositionAuthorityV1,
  EmitRevisionInput,
  EmitRevisionOutput,
  EmittedModule,
  EmittedSignalFactsV1,
  NativeRouterQueryStub,
  NativeSingleFlightPublicationPlan,
} from "./contracts";
import {
  ADMITTED_SERVER_OPERATION_BINDER,
  ADMITTED_SERVER_OPERATION_BINDER_REFUSAL,
  HELM_ROOT_SLOT_NAME,
  GENERATED_ROOT_CLIENT_ONLY,
  GENERATED_ROOT_FAULT_PORT,
  MANAGED_ROUTER_ACTION_BINDER,
  MANAGED_QUERY_READ_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
} from "@karst/client-runtime/image-shared";
import { NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT } from "@karst/client-runtime/image-shared";
import { revisionKeyedCallbacksAreClosed, type SiteObservation } from "./site-observation";
import { clientTransformPort } from "./client-transform-port";
import { emittedModuleMatchesHashV1, retainVerifiedEmittedModuleV1 } from "./verified-module";
import type { InstalledLibraryIdOf } from "./application-interpreter";
import {
  ClientAnalysisRestoreRejectedError,
  clientCompileJobKeyV1,
  clientCompileJobLinkKeyV1,
  clientCompileJobSlotReadsKeyV1,
  clientCompileOutputTextV1,
  encodeClientChunkScanUnitV1,
  encodeClientCompileUnitV1,
  restoredClientClosureFactsV1,
  type ClientClosureFactsV1,
  type ClientCompileJobRecordV1,
  type ClientCompileJobRestoreV1,
} from "./compile-job-restore";
import {
  compileDeclarationJob,
  nfIdTableOf,
  type CompileDeclarationJobV1,
  type CompiledDeclarationJobOutputV1,
  type ObserveDeclarationJobV1,
} from "./declaration-job";
import { ecosystemSpecifiers, SOLID_CORE } from "./ecosystem-specifiers";
import {
  mergeImports,
  clientChunkScanSessionV1,
  promoteClientChunkScansV1,
  clientChunkScanCacheEpochV1,
  type ClientChunkScanSessionV1,
  type MergePlacement,
} from "./import-merge";
import {
  compareEmittedChainLinks,
  compareEmittedOrigins,
  canonicalUntaggedCreations,
} from "./identity-transform";
import { assertManagedQueryReadsForRevision } from "./managed-query-census";
import { assertNativeRouterActionUsesForRevision } from "./native-action-census";

const ENC = new TextEncoder();

const EMPTY_SIGNAL_FACTS: EmittedSignalFactsV1 = Object.freeze({
  origins: Object.freeze([]),
  links: Object.freeze([]),
  untagged: Object.freeze([]),
});

export interface ClientRevisionEmissionOriginV1 {
  readonly sourceRosterId: string | null;
  readonly sourceInputId: string;
  readonly entry: SlotId;
  readonly declarationSlots: readonly SlotId[];
  readonly coldHash: string;
  readonly libraryHash: string;
  /** Declaration-local templates also cover components outside today's entry walk. */
  readonly authoredOccurrences: readonly (AuthoredSiteTokenBindingV1 & {
    readonly kind: ClientSiteTreeNodeV1["kind"];
  })[];
}

/** Browser modules a UI plan binds; only an owner composition registers their origin. */
export interface ClientUiBrowserEmissionV1 {
  readonly cold: EmittedModule;
  readonly library: EmittedModule;
  readonly ecosystem: EmittedModule | undefined;
  readonly dynamicModules: readonly EmittedModule[];
}
const REVISION_EMISSION_ORIGINS = new WeakMap<
  ClientUiBrowserEmissionV1,
  ClientRevisionEmissionOriginV1
>();

/** Package-private: bind a browser emission view to origin facts derived from compiler output. */
export function registerClientUiBrowserEmissionOriginV1(
  value: ClientUiBrowserEmissionV1,
  origin: ClientRevisionEmissionOriginV1,
): void {
  if (REVISION_EMISSION_ORIGINS.has(value))
    throw new TypeError("browser UI emission origin is already bound");
  REVISION_EMISSION_ORIGINS.set(value, Object.freeze(origin));
}

/** One declaration row of the common compiler source selection. */
export type UiCompilerSourceRowV1 = readonly [SlotId, string, string];

export function uiCompilerSourceRowV1(
  declaration: EmitRevisionInput["declarations"][number],
): UiCompilerSourceRowV1 {
  return Object.freeze([
    declaration.def,
    declaration.source,
    declaration.placement ?? "entry",
  ] as const);
}

/** Common source selection over declaration rows; cold and owner-composed callers share it. */
export function uiCompilerSourceInputIdOfRowsV1(input: {
  readonly projectId: string;
  readonly sourceRosterId: string | null;
  readonly entry: SlotId;
  readonly libraryHash: string;
  readonly rows: readonly UiCompilerSourceRowV1[];
}): string {
  return hashCanonicalId(
    "b3:",
    ENC.encode(
      JSON.stringify([
        "ui-compiler-source-input-v1",
        input.projectId,
        input.sourceRosterId,
        input.entry,
        input.libraryHash,
        [...input.rows].sort((a, b) => canonicalBytewiseCompare(a[0], b[0])),
      ]),
    ),
  );
}

/** Declaration-local occurrence tokens of compiled DOM chunks. */
export function clientUiAuthoredOccurrencesV1(
  chunks: readonly ClientCompiledLinkChunkV1[],
): ClientRevisionEmissionOriginV1["authoredOccurrences"] {
  return Object.freeze(
    chunks.flatMap((chunk) => {
      const flatten = (nodes: readonly ClientSiteTreeNodeV1[]): ClientSiteTreeNodeV1[] =>
        nodes.flatMap((node) => [node, ...flatten(node.children)]);
      return flatten(chunk.siteTree ?? []).map((node) => {
        const token = chunk.authoredSiteBindings.find((item) => item.siteId === node.siteId);
        if (token === undefined)
          throw new ClientCompileError(
            chunk.slot,
            "transform",
            "UI occurrence lacks its source token",
          );
        return Object.freeze({ ...token, kind: node.kind });
      });
    }),
  );
}

/** The UI supplier consumes compiler facts, never caller-authored module/export claims. */
export function clientRevisionEmissionOriginV1(
  value: ClientUiBrowserEmissionV1,
): ClientRevisionEmissionOriginV1 {
  const origin = REVISION_EMISSION_ORIGINS.get(value);
  if (
    origin === undefined ||
    value.cold.hash !== origin.coldHash ||
    !emittedModuleMatchesHashV1(value.cold) ||
    value.library.hash !== origin.libraryHash ||
    !emittedModuleMatchesHashV1(value.library)
  ) {
    throw new ClientCompileError(
      "<ui-plan>",
      "closure",
      "browser projection lacks exact compiler provenance",
    );
  }
  return origin;
}

/** Canonical union of the compiler's per-declaration signal-origin and placement facts. */
function mergeEmittedSignalFactsV1(facts: readonly EmittedSignalFactsV1[]): EmittedSignalFactsV1 {
  return Object.freeze({
    origins: Object.freeze(facts.flatMap((row) => [...row.origins]).sort(compareEmittedOrigins)),
    links: Object.freeze(facts.flatMap((row) => [...row.links]).sort(compareEmittedChainLinks)),
    untagged: canonicalUntaggedCreations(facts.flatMap((row) => [...row.untagged])),
  });
}

/** Encode the exact deterministic linker recipe. These bytes are data, never an ES module. */
export function emitClientClaimAuthorityArtifactV1(input: {
  readonly partitionRoot: `b3:${string}` | null;
  readonly entry: SlotId;
  readonly runtimeHash: string;
  readonly ecosystemHash: string | null;
  readonly interpretedRecordId?: string;
}): ClientLinkCompositionAuthorityV1 {
  const bytes = ENC.encode(
    JSON.stringify({
      revision: 1,
      composer: "client-link-composer-v2",
      interpretedRecordId: input.interpretedRecordId ?? null,
      partitionRoot: input.partitionRoot,
      entry: input.entry,
      runtimeHash: input.runtimeHash,
      ecosystemHash: input.ecosystemHash,
    }),
  );
  const authorityId = hashCanonicalId("b3:", bytes);
  return Object.freeze({
    revision: 1,
    get bytes() {
      return Uint8Array.from(bytes);
    },
    authorityId,
  });
}

export interface BuildEcosystemOptions {
  /**
   * The link follows these only through their requested roster
   * (`sourceOnlyRequestedEcosystemSpecifiers`): an edit links a grown roster by change from it.
   */
  readonly specifiers: readonly string[];
  readonly dev: boolean;
  readonly libraryUrl?: string;
  /** Content identity of the exact base library whose URL is rewritten into the bundle. */
  readonly libraryHash?: string;
  /**
   * The imports whose wildcard-reached specifiers select the extension's roots; `specifiers` when
   * absent. A link for part of a revision passes the revision link's
   * (`libraryLinkWildcardFromBytes`), so both bind one extension.
   */
  readonly extensionImports?: readonly string[];
}

export interface EcosystemCandidateIdentityV1 {
  readonly revision: 1;
  readonly ecosystemCandidateDigest: `b3:${string}`;
  readonly installedGraphIdentity: `b3:${string}`;
  readonly sortedRequestedSpecifiers: readonly string[];
  readonly baseClientLibraryHash: `b3:${string}`;
  readonly ecosystemModuleHash: `b3:${string}`;
  readonly ecosystemModuleUrl: string;
}

export type EcosystemBundleBuilder = ((
  options: BuildEcosystemOptions,
) => Promise<EmittedModule>) & {
  /** Explicit base-library authority for Session compilation. */
  readonly library?: EmittedModule;
  /** The library partition's barrel table: client inputs compiled for this builder read it. */
  readonly barrels?: EmitRevisionInput["barrels"];
  readonly installedGraphIdentity?: `b3:${string}`;
  /** Exact admitted modules of a stable library link, including each specifier's namespace root. */
  readonly libraryModulesOf?: (link: EmittedModule) => Promise<readonly EmittedModule[]>;
  /** Exact lazy namespace entries and static closures for the SSR asset manifest. */
  readonly uiAssetsOf?: (
    link: EmittedModule,
  ) => Promise<Readonly<Record<string, readonly string[]>>>;
  /** Exact identity persisted by the composed builder before it returned the module. */
  readonly candidateFor?: (
    options: BuildEcosystemOptions,
    module: EmittedModule,
  ) => EcosystemCandidateIdentityV1 | undefined;
};

function encodeMap(map: unknown): Uint8Array {
  if (map == null) return new Uint8Array();
  return ENC.encode(JSON.stringify(map));
}

async function emitBytes(code: string, map: unknown): Promise<EmittedModule> {
  const bytes = ENC.encode(code);
  const hash = hashCanonicalId("b3:", bytes);
  return { bytes, hash, url: clientModuleUrl(hash), map: encodeMap(map) };
}

function filePathOf(def: SlotId): string {
  const hash = def.lastIndexOf("#");
  return hash >= 0 ? def.slice(0, hash) : def;
}

function ownerPathOfDecl(decl: EmitRevisionInput["declarations"][number]): string {
  return filePathOf(decl.ownerAuthoredSlot ?? decl.def);
}

/**
 * A declaration compile is a pure function of its job, and an edit recompiles every declaration of
 * each file it reaches through imports, although most of those jobs are unchanged. Successful
 * outputs are kept by a digest of the job without the entry slot set and the specifier maps (its
 * own key), plus each question its output asked of the slot set with the set's answer, plus the
 * URLs and limits of the specifiers its output read. The questions and specifiers of the last
 * output compiled for an own key are kept by it: a lookup answers them against the job's own set
 * and maps and finds an output only when one was compiled with those questions, answers, URLs and
 * limits, which fix the compile's path and so its output. A complete emission and a partition's
 * emission, whose slot sets differ, thus share the outputs of a declaration whose questions they
 * answer alike, and a library URL change misses only the jobs that import that library. Least
 * recently used first out; failures are not kept. The stores share the test-reset lifetime of the
 * scan and check caches.
 */
const COMPILED_JOB_LIMIT = 4096;
const COMPILED_BY_JOB = new Map<string, CompiledDeclarationJobOutputV1>();
const READS_BY_JOB = new Map<
  string,
  Pick<CompiledDeclarationJobOutputV1, "specifiers" | "slotReads">
>();
let COMPILED_BY_JOB_EPOCH = clientChunkScanCacheEpochV1();

function compiledJobStoresForEpoch(): void {
  if (COMPILED_BY_JOB_EPOCH === clientChunkScanCacheEpochV1()) return;
  COMPILED_BY_JOB.clear();
  READS_BY_JOB.clear();
  COMPILED_BY_JOB_EPOCH = clientChunkScanCacheEpochV1();
}

function rememberLeastRecent<V>(store: Map<string, V>, key: string, value: V): void {
  store.delete(key);
  store.set(key, value);
  if (store.size > COMPILED_JOB_LIMIT) store.delete(store.keys().next().value!);
}

/**
 * Per restore: the restored outputs its compiles used and the restored scan sessions its links
 * read. Neither enters the process stores before `acceptRestoredClientCompileJobsV1`, so a rejected
 * restore leaves nothing behind for the cold retry or a later edit.
 */
const PENDING_RESTORED_OUTPUTS = new WeakMap<
  ClientCompileJobRestoreV1,
  {
    readonly jobKey: string;
    readonly job: CompileDeclarationJobV1;
    readonly output: CompiledDeclarationJobOutputV1;
  }[]
>();
const PENDING_RESTORED_SESSIONS = new WeakMap<
  ClientCompileJobRestoreV1,
  ClientChunkScanSessionV1[]
>();

/**
 * A link session over `restore`'s stored scans, promoted with `restore`'s outputs. Without stored
 * scans it is a cold session.
 */
export function restoredClientScanSessionOfV1(
  restore: ClientCompileJobRestoreV1,
): ClientChunkScanSessionV1 {
  if (restore.scans.size === 0) return clientChunkScanSessionV1();
  const session = clientChunkScanSessionV1(restore.scans);
  const sessions = PENDING_RESTORED_SESSIONS.get(restore) ?? [];
  sessions.push(session);
  PENDING_RESTORED_SESSIONS.set(restore, sessions);
  return session;
}

/**
 * The step that admits the restored outputs and link sessions `restore` served into the process
 * stores, as a cold compile and link would have left them, or undefined when it served none. Run
 * only after recovery reproduced the accepted client and server artifact ids from them.
 */
export function restoredClientCompileJobsAcceptanceV1(
  restore: ClientCompileJobRestoreV1,
): (() => void) | undefined {
  const outputs = PENDING_RESTORED_OUTPUTS.get(restore) ?? [];
  const sessions = PENDING_RESTORED_SESSIONS.get(restore) ?? [];
  PENDING_RESTORED_OUTPUTS.delete(restore);
  PENDING_RESTORED_SESSIONS.delete(restore);
  if (outputs.length === 0 && sessions.length === 0) return undefined;
  return () => {
    workCount("client-executor.compile-jobs.promoted", outputs.length);
    for (const { jobKey, job, output } of outputs) rememberCompiledJobOutput(jobKey, job, output);
    for (const session of sessions) acceptRestoredClientScanSessionV1(session);
  };
}

function compiledJobStoreKey(
  jobKey: string,
  job: CompileDeclarationJobV1,
  reads: Pick<CompiledDeclarationJobOutputV1, "specifiers" | "slotReads">,
): string {
  return `${jobKey}${clientCompileJobSlotReadsKeyV1(reads.slotReads, job.slotIds)}${clientCompileJobLinkKeyV1(reads.specifiers, job)}`;
}

/** The kept output of `job`, whose own key is `jobKey`, under the job's slot set and URLs. */
function compiledJobOutput(
  jobKey: string,
  job: CompileDeclarationJobV1,
): CompiledDeclarationJobOutputV1 | undefined {
  compiledJobStoresForEpoch();
  const reads = READS_BY_JOB.get(jobKey);
  return reads === undefined
    ? undefined
    : COMPILED_BY_JOB.get(compiledJobStoreKey(jobKey, job, reads));
}

function rememberCompiledJobOutput(
  jobKey: string,
  job: CompileDeclarationJobV1,
  output: CompiledDeclarationJobOutputV1,
): void {
  compiledJobStoresForEpoch();
  const known = READS_BY_JOB.get(jobKey);
  rememberLeastRecent(
    READS_BY_JOB,
    jobKey,
    known?.specifiers === output.specifiers && known.slotReads === output.slotReads
      ? known
      : Object.freeze({ specifiers: output.specifiers, slotReads: output.slotReads }),
  );
  rememberLeastRecent(COMPILED_BY_JOB, compiledJobStoreKey(jobKey, job, output), output);
}

/** Identity-transform facts of a module-scope or entry job; their absence is a job contract fault. */
function transformFactsOf(
  compiled: CompiledDeclarationJobOutputV1,
  slot: SlotId,
): NonNullable<CompiledDeclarationJobOutputV1["facts"]> {
  if (compiled.facts === undefined) {
    throw new ClientCompileError(slot, "transform", "declaration job returned no identity facts");
  }
  return compiled.facts;
}

function stubsNeededByDecl(
  decl: EmitRevisionInput["declarations"][number],
): readonly AdmittedServerOperationStub[] {
  return decl.admittedServerUses ?? Object.freeze([]);
}

function nativeQueryStubsNeededByDecl(
  decl: EmitRevisionInput["declarations"][number],
): readonly NativeRouterQueryStub[] {
  return Object.freeze([
    ...(decl.nativeRouterQueryStub === undefined ? [] : [decl.nativeRouterQueryStub]),
    ...(decl.nativeRouterQueryUses ?? []),
  ]);
}

function uniqueNeededStubs(
  chunks: readonly CompiledDeclarationChunk[],
  diagnosticSlot: SlotId,
): AdmittedServerOperationStub[] {
  const byId = new Map<string, AdmittedServerOperationStub>();
  for (const chunk of chunks) {
    for (const stub of chunk.admittedServerStubs) {
      const key =
        "actionProjectionId" in stub.binding
          ? `action:${stub.binding.actionProjectionId}`
          : `operation:${stub.callableKey}`;
      const existing = byId.get(key);
      if (existing !== undefined && existing.emittedName !== stub.emittedName) {
        throw new ClientCompileError(
          diagnosticSlot,
          "imports",
          `admitted operation ${JSON.stringify(stub.callableKey)} has conflicting emitted names`,
        );
      }
      byId.set(key, stub);
    }
  }
  return [...byId.values()].sort(compareAdmittedServerOperationStubs);
}

function uniqueNativeRouterQueryStubs(
  chunks: readonly CompiledDeclarationChunk[],
  diagnosticSlot: SlotId,
): NativeRouterQueryStub[] {
  const byId = new Map<string, NativeRouterQueryStub>();
  for (const chunk of chunks) {
    for (const stub of chunk.nativeRouterQueryStubs) {
      const prior = byId.get(stub.queryId);
      if (prior !== undefined && JSON.stringify(prior) !== JSON.stringify(stub)) {
        throw new ClientCompileError(
          diagnosticSlot,
          "imports",
          `native Router query ${JSON.stringify(stub.queryId)} has conflicting emitted bindings`,
        );
      }
      byId.set(stub.queryId, stub);
    }
  }
  return [...byId.values()].sort((left, right) =>
    left.queryId < right.queryId ? -1 : left.queryId > right.queryId ? 1 : 0,
  );
}

/**
 * The foreign specifiers the installed library links: every one except a URL the host
 * authenticated as a module of its own (`authenticatedModules`). Any other URL is vendored
 * and links like a package.
 */
function installedForeignSpecifiers(
  input: Pick<EmitRevisionInput, "foreignSpecifiers" | "authenticatedModules">,
): readonly string[] {
  const authenticated = input.authenticatedModules;
  return authenticated === undefined
    ? input.foreignSpecifiers
    : input.foreignSpecifiers.filter((specifier) => !authenticated.has(specifier));
}

function specifierUrls(
  library: EmittedModule,
  ecosystem: EmittedModule | undefined,
  foreign: readonly string[],
): Map<string, string> {
  const urls = new Map<string, string>();
  for (const spec of SOLID_CORE) urls.set(spec, library.url);
  const eco = ecosystemSpecifiers(foreign);
  if (ecosystem !== undefined) {
    // A link's specifiers bind their roots, so another roster's link leaves these chunks unchanged.
    const roots = libraryLinkRootUrls(ecosystem.bytes);
    for (const spec of eco) {
      const root = roots === undefined ? ecosystem.url : roots.get(spec);
      if (root === undefined) {
        throw new ClientCompileError(
          "<ecosystem>",
          "closure",
          `library link does not link ${JSON.stringify(spec)}`,
        );
      }
      urls.set(spec, root);
    }
  }
  return urls;
}

/**
 * Each link module's limits line, by the module. A module's bytes never change, and a successor
 * owner keeps its predecessor's link module while the roster is unchanged, so the line is read once
 * per link, not once per edit or chunk compile. Keyed by the module, not its bytes: an
 * authenticated module's `bytes` is a fresh copy on every read. A link no longer held drops its entry.
 */
const LINK_LIMITS = new WeakMap<EmittedModule, ReadonlyMap<string, ReadonlySet<string>>>();

function linkLimitsByUrl(ecosystem: EmittedModule): ReadonlyMap<string, ReadonlySet<string>> {
  let byUrl = LINK_LIMITS.get(ecosystem);
  if (byUrl === undefined) {
    byUrl = libraryLinkLimitsFromBytes(ecosystem.bytes);
    LINK_LIMITS.set(ecosystem, byUrl);
  }
  return byUrl;
}

/** Specifier to the only names an import of it may take, for the link's held roots; undefined when none. */
function specifierLimits(
  ecosystem: EmittedModule | undefined,
  urls: ReadonlyMap<string, string>,
): ReadonlyMap<string, readonly string[]> | undefined {
  if (ecosystem === undefined) return undefined;
  const byUrl = linkLimitsByUrl(ecosystem);
  if (byUrl.size === 0) return undefined;
  const limits = new Map(
    [...urls].flatMap(([specifier, url]) => {
      const names = byUrl.get(url);
      return names === undefined ? [] : [[specifier, Object.freeze([...names].sort())] as const];
    }),
  );
  return limits.size === 0 ? undefined : limits;
}

/**
 * What an installed-library table reads from a library link: each specifier's library id, and
 * each held root's only importable names (sorted; undefined when the link limits no root).
 */
export interface LibraryLinkTableV1 {
  readonly ids: Readonly<Record<string, string>>;
  readonly heldRootExports: ReadonlyMap<string, readonly string[]> | undefined;
}

/** {@link LibraryLinkTableV1} of each link module: read once per link, like its limits. */
const LINK_TABLES = new WeakMap<EmittedModule, LibraryLinkTableV1>();

/** `ecosystem`'s {@link LibraryLinkTableV1}, read from its bytes on first use. */
export function libraryLinkTableV1(ecosystem: EmittedModule): LibraryLinkTableV1 {
  let table = LINK_TABLES.get(ecosystem);
  if (table === undefined) {
    const bytes = ecosystem.bytes;
    table = Object.freeze({
      ids: ecosystemLibraryIdsFromBytes(bytes),
      heldRootExports: specifierLimits(ecosystem, libraryLinkRootUrls(bytes) ?? new Map()),
    });
    LINK_TABLES.set(ecosystem, table);
  }
  return table;
}

const NO_LINK_TABLE: LibraryLinkTableV1 = Object.freeze({ ids: {}, heldRootExports: undefined });

const EMPTY_CLIENT_MODULE = "export default (client) => {};";

/** The served library module that installs `specifier`, by content id; else undefined. */
function installedLibraryIdOf(
  library: EmittedModule,
  ecosystem: EmittedModule | undefined,
  foreign: readonly string[],
  barrels: EmitRevisionInput["barrels"],
): InstalledLibraryIdOf {
  const served = new Set(ecosystem === undefined ? [] : ecosystemSpecifiers(foreign));
  const { ids, heldRootExports: limits } =
    ecosystem === undefined ? NO_LINK_TABLE : libraryLinkTableV1(ecosystem);
  return Object.assign(
    (specifier: string) =>
      SOLID_CORE.has(specifier) ? library.hash : served.has(specifier) ? ids[specifier] : undefined,
    {
      exportsOf: (specifier: string) =>
        served.has(specifier) ? limits?.get(specifier) : undefined,
      ...(barrels === undefined
        ? {}
        : { barrelOf: (specifier: string, name: string) => barrels.get(specifier)?.get(name) }),
    },
  );
}

/** Place only surviving half-open fragments; sources and names retain their full indexes. */
export function remapMapToFinal(
  isolated: unknown,
  isolatedCode: string,
  finalCode: string,
  placements: readonly MergePlacement[],
): unknown {
  const map =
    isolated != null && typeof isolated === "object"
      ? { version: 3, sources: ["<fixture>"], names: [], ...isolated }
      : isolated;
  return mergeSourceMapFragmentsV1(finalCode, [{ code: isolatedCode, map, placements }]);
}

/** Existing declaration-map lookup; the standards consumer owns VLQ and unmapped semantics. */
export function originalPositionFor(
  mapBytes: Uint8Array,
  line: number,
  column: number,
): { readonly line: number; readonly column: number } | undefined {
  if (mapBytes.byteLength === 0) return undefined;
  try {
    const raw = JSON.parse(new TextDecoder().decode(mapBytes));
    // Some existing isolated-coordinate fixtures provide only mappings.
    const trace = new TraceMap({ version: 3, sources: ["<fixture>"], names: [], ...raw });
    const original = traceOriginalPositionFor(trace, { line, column });
    return original.line === null || original.column === null
      ? undefined
      : { line: original.line, column: original.column };
  } catch {
    return undefined;
  }
}

export interface CompiledDeclarationChunk extends ClientCompiledLinkChunkV1 {
  readonly sourceMapWarnings?: readonly ClientSourceMapWarningV1[];
}

const AUTHENTIC_CLIENT_COMPILED_OWNERS = new WeakSet<ClientCompiledOwnerV1>();

export interface ClientCompiledOwnerLinkInputsV1 {
  readonly chunks: readonly CompiledDeclarationChunk[];
  readonly scopeSources: readonly (readonly [SlotId, string])[];
  /** Each declaration that reads a module scope, with the scope slots it reads directly. */
  readonly scopeReads: readonly (readonly [SlotId, readonly SlotId[]])[];
  /** The module scopes that declare a class (`classScopesOfV1`). */
  readonly classScopes: readonly SlotId[];
  readonly droppedNames: EmitRevisionInput["droppedNames"];
  readonly projectNamespaces: NonNullable<EmitRevisionInput["projectNamespaces"]>;
  readonly managedQueryReads: NonNullable<EmitRevisionInput["managedQueryReads"]>;
  readonly nativeSingleFlightPublication?: NativeSingleFlightPublicationPlan;
  readonly authoredImportTables: EmitRevisionOutput["authoredImportTables"];
}

const CLIENT_COMPILED_OWNER_LINK_INPUTS = new WeakMap<
  ClientCompiledOwnerV1,
  ClientCompiledOwnerLinkInputsV1
>();

/**
 * Compiler invocation identity. An owner retains only this token and its own
 * per-owner compile input, never the complete invocation input.
 */
const CLIENT_COMPILE_INVOCATIONS = new WeakMap<EmitRevisionInput, object>();

/** Package-private: the identity token of one complete compiler invocation input. */
export function clientCompileInvocationV1(revision: EmitRevisionInput): object {
  let token = CLIENT_COMPILE_INVOCATIONS.get(revision);
  if (token === undefined) {
    token = Object.freeze({});
    CLIENT_COMPILE_INVOCATIONS.set(revision, token);
  }
  return token;
}

/** The compile jobs whose outputs are an owner's chunks, for the restart snapshot. */
const CLIENT_COMPILED_OWNER_COMPILE_JOBS = new WeakMap<
  ClientCompiledOwnerV1,
  readonly ClientCompileJobRecordV1[]
>();
const CLIENT_COMPILED_OWNER_COMPILE_UNITS = new WeakMap<ClientCompiledOwnerV1, Uint8Array | null>();

/**
 * Package-private: the restart snapshot unit of an authenticated owner (its
 * compile jobs and outputs), or undefined when it cannot be restored.
 */
export function clientCompiledOwnerCompileUnitV1(
  owner: ClientCompiledOwnerV1,
): Uint8Array | undefined {
  let unit = CLIENT_COMPILED_OWNER_COMPILE_UNITS.get(owner);
  if (unit === undefined) {
    const jobs = CLIENT_COMPILED_OWNER_COMPILE_JOBS.get(owner);
    const facts = CLIENT_COMPILED_OWNER_CLOSURE_FACTS.get(owner);
    unit =
      jobs === undefined
        ? null
        : (encodeClientCompileUnitV1(jobs, (record) => {
            const fact = facts?.get(record.job.def);
            // One field order, so equal facts encode to equal bytes.
            return fact === undefined
              ? undefined
              : {
                  ...(fact.slotRefs === undefined ? {} : { slotRefs: fact.slotRefs }),
                  ...(fact.source === undefined ? {} : { source: fact.source }),
                };
          }) ?? null);
    CLIENT_COMPILED_OWNER_COMPILE_UNITS.set(owner, unit);
  }
  return unit ?? undefined;
}

/**
 * Island closure facts of an owner's declarations by slot: what UI composition parsed from the
 * owner's chunks and declarations, or read from the snapshot during the restore attempt that
 * checked them. Each is a function of the owner's compile input, which the owner never changes.
 */
const CLIENT_COMPILED_OWNER_CLOSURE_FACTS = new WeakMap<
  ClientCompiledOwnerV1,
  Map<SlotId, ClientClosureFactsV1>
>();

/**
 * Package-private: one closure fact of an owner's declaration, derived once per owner. While the
 * restore attempt that built the owner runs, a fact the snapshot stored with its output is read
 * instead (`restored`); the caller admits what composes from it only when the accepted server
 * artifact is reproduced. Every fact used is added to the owner's next snapshot unit.
 */
export function clientCompiledOwnerClosureFactV1<K extends keyof ClientClosureFactsV1>(
  owner: ClientCompiledOwnerV1,
  slot: SlotId,
  kind: K,
  derive: () => NonNullable<ClientClosureFactsV1[K]>,
): Readonly<{
  value: NonNullable<ClientClosureFactsV1[K]>;
  from: "derived" | "reused" | "restored";
}> {
  let derived = CLIENT_COMPILED_OWNER_CLOSURE_FACTS.get(owner);
  const known = derived?.get(slot)?.[kind];
  if (known !== undefined) return { value: known, from: "reused" };
  const output = CLIENT_COMPILED_OWNER_COMPILE_JOBS.get(owner)?.find(
    (record) => record.job.def === slot,
  )?.output;
  const restored = output === undefined ? undefined : restoredClientClosureFactsV1(output)?.[kind];
  const value = restored ?? derive();
  if (derived === undefined) CLIENT_COMPILED_OWNER_CLOSURE_FACTS.set(owner, (derived = new Map()));
  derived.set(slot, Object.freeze({ ...derived.get(slot), [kind]: value }));
  CLIENT_COMPILED_OWNER_COMPILE_UNITS.delete(owner);
  return { value, from: restored === undefined ? "derived" : "restored" };
}

/** Invocation token and per-owner compile input that produced an authenticated owner. */
const CLIENT_COMPILED_OWNER_COMPILE_INPUTS = new WeakMap<
  ClientCompiledOwnerV1,
  Readonly<{ invocation: object; compileInput: EmitRevisionInput }>
>();

/** Package-private: retained link inputs of an authenticated owner. */
export function clientCompiledOwnerLinkInputsV1(
  owner: ClientCompiledOwnerV1,
): ClientCompiledOwnerLinkInputsV1 {
  const link = CLIENT_COMPILED_OWNER_LINK_INPUTS.get(owner);
  if (link === undefined || !AUTHENTIC_CLIENT_COMPILED_OWNERS.has(owner)) {
    throw new TypeError("client compiled owner lacks retained compiler inputs");
  }
  return link;
}

/** Package-private: the compiler invocation token and per-owner input of an authenticated owner. */
export function clientCompiledOwnerCompileInputV1(
  owner: ClientCompiledOwnerV1,
): Readonly<{ invocation: object; compileInput: EmitRevisionInput }> | undefined {
  return CLIENT_COMPILED_OWNER_COMPILE_INPUTS.get(owner);
}

/**
 * Attachment support tables of authenticated owners by declaration slot.
 * They are part of each owner's executable authority, so they are exactly what the witness covers.
 */
export function clientAttachmentSupportV1(
  owners: readonly ClientCompiledOwnerV1[],
): ReadonlyMap<SlotId, AttachmentSupportTableV1> {
  const tables = new Map<SlotId, AttachmentSupportTableV1>();
  for (const owner of owners) {
    for (const chunk of clientCompiledOwnerLinkInputsV1(owner).chunks) {
      if (chunk.attachmentSupport !== undefined) tables.set(chunk.slot, chunk.attachmentSupport);
    }
  }
  return tables;
}

/** Each owner's chunk names, collected once per owner object; an unchanged partition keeps its owner. */
const OWNER_ENVIRONMENT_NAMES = new WeakMap<ClientCompiledOwnerV1, readonly string[]>();

/**
 * The names authenticated owners' chunks read from `import.meta.env` with a literal key, sorted
 * and unique. Each chunk's names are a function of its code, which the owner authority covers.
 */
export function clientEnvironmentNamesV1(
  owners: readonly ClientCompiledOwnerV1[],
): readonly string[] {
  const names = new Set<string>();
  for (const owner of owners) {
    let ownerNames = OWNER_ENVIRONMENT_NAMES.get(owner);
    if (ownerNames === undefined) {
      const collected = new Set<string>();
      for (const chunk of clientCompiledOwnerLinkInputsV1(owner).chunks)
        for (const name of chunk.environmentNames) collected.add(name);
      ownerNames = Object.freeze([...collected]);
      OWNER_ENVIRONMENT_NAMES.set(owner, ownerNames);
    }
    for (const name of ownerNames) names.add(name);
  }
  return Object.freeze([...names].sort());
}

function detachedLinkValueV1<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Deterministic link recipe over owners in canonical path order. The DOM
 * materializer and the native SSR linker share it, so a composition from
 * retained owners equals a cold composition of the same owners.
 */
export function composeClientOwnerLinkInputsV1(
  links: readonly ClientCompiledOwnerLinkInputsV1[],
  entry: SlotId,
): Readonly<{
  chunks: readonly CompiledDeclarationChunk[];
  emissionChunks: readonly CompiledDeclarationChunk[];
  droppedNames: NonNullable<EmitRevisionInput["droppedNames"]>;
  projectNamespaces: NonNullable<EmitRevisionInput["projectNamespaces"]>;
  managedQueryReads: NonNullable<EmitRevisionInput["managedQueryReads"]>;
  publication: NativeSingleFlightPublicationPlan | undefined;
}> {
  const namespaces = new Map<string, NonNullable<EmitRevisionInput["projectNamespaces"]>[number]>();
  const publications: NativeSingleFlightPublicationPlan[] = [];
  for (const link of links) {
    for (const namespace of link.projectNamespaces) {
      const prior = namespaces.get(namespace.namespaceId);
      if (prior !== undefined && JSON.stringify(prior) !== JSON.stringify(namespace)) {
        throw new ClientCompileError(
          entry,
          "imports",
          "conflicting current project namespace plans",
        );
      }
      namespaces.set(namespace.namespaceId, namespace);
    }
    if (link.nativeSingleFlightPublication !== undefined) {
      publications.push(link.nativeSingleFlightPublication);
    }
  }
  if (
    publications.length > 1 &&
    publications.some((row) => JSON.stringify(row) !== JSON.stringify(publications[0]))
  ) {
    throw new ClientCompileError(entry, "imports", "conflicting current native publication plans");
  }
  const chunks = links.flatMap((link) => link.chunks);
  if (new Set(chunks.map((chunk) => chunk.slot)).size !== chunks.length) {
    throw new ClientCompileError(
      entry,
      "transform",
      "client link composition repeats a declaration slot",
    );
  }
  // Scope units only register here; their bodies run on the first store read. Register every
  // scope before any component initializer can read one from another source file.
  const emissionChunks = [
    ...chunks.filter((chunk) => isModuleScopeSlot(chunk.slot)),
    ...chunks.filter((chunk) => !isModuleScopeSlot(chunk.slot)),
  ];
  return Object.freeze({
    chunks,
    emissionChunks,
    droppedNames: links.flatMap((link) => link.droppedNames ?? []),
    projectNamespaces: [...namespaces.values()].sort((left, right) =>
      canonicalBytewiseCompare(left.namespaceId, right.namespaceId),
    ),
    managedQueryReads: links.flatMap((link) => link.managedQueryReads),
    publication: publications[0],
  });
}

export function compiledOwnerLinkInputsV1(input: {
  readonly chunks: readonly CompiledDeclarationChunk[];
  readonly compileInput: EmitRevisionInput;
  readonly authoredImportTables: EmitRevisionOutput["authoredImportTables"];
  /**
   * The interpreted client's slots. An interpreted owner's reads bind through its unit's read
   * rows, so no compiled code opens them: the owner link plans none.
   */
  readonly interpretedSlots?: ReadonlySet<string>;
}): ClientCompiledOwnerLinkInputsV1 {
  const chunks = input.chunks.map((chunk) => ({
    slot: chunk.slot,
    ownerPath: chunk.ownerPath,
    ...(chunk.registersSlot === false ? { registersSlot: false as const } : {}),
    code: chunk.code,
    map: detachedLinkValueV1(chunk.map),
    ...(chunk.sourceMapWarnings === undefined
      ? {}
      : {
          sourceMapWarnings: detachedLinkValueV1(chunk.sourceMapWarnings),
        }),
    sites: detachedLinkValueV1(chunk.sites),
    authoredSiteBindings: detachedLinkValueV1(chunk.authoredSiteBindings),
    // Refs become snapshots, whose keys and encodings every later reader of these rows reuses.
    authoredSiteAttributes: detachedLinkValueV1(chunk.authoredSiteAttributes).map((row, index) => ({
      ...row,
      ref: validateAuthoredSiteRef(chunk.authoredSiteAttributes[index]!.ref),
    })),
    signalFacts: detachedLinkValueV1(chunk.signalFacts),
    signalOriginTags: chunk.signalOriginTags,
    siteTree: chunk.siteTree === undefined ? undefined : detachedLinkValueV1(chunk.siteTree),
    admittedServerStubs: detachedLinkValueV1(chunk.admittedServerStubs),
    declaredAdmittedNames: detachedLinkValueV1(chunk.declaredAdmittedNames),
    nativeRouterQueryStubs: detachedLinkValueV1(chunk.nativeRouterQueryStubs),
    declaredNativeRouterQueryNames: detachedLinkValueV1(chunk.declaredNativeRouterQueryNames),
    environmentNames: Object.freeze([...chunk.environmentNames]),
    ...(chunk.attachmentSupport === undefined
      ? {}
      : {
          attachmentSupport: detachedLinkValueV1(chunk.attachmentSupport),
        }),
    ...(chunk.runtimeTracking === true ? { runtimeTracking: true as const } : {}),
  }));
  return {
    chunks,
    scopeSources: detachedLinkValueV1(
      linkSourcesOfV1(input.compileInput.declarations, input.authoredImportTables, input.chunks),
    ),
    scopeReads: detachedLinkValueV1(scopeReadsOfV1(input.compileInput.declarations)),
    classScopes: Object.freeze(classScopesOfV1(input.compileInput.declarations)),
    droppedNames: detachedLinkValueV1(input.compileInput.droppedNames ?? []),
    projectNamespaces: detachedLinkValueV1(input.compileInput.projectNamespaces ?? []),
    managedQueryReads: detachedLinkValueV1(
      (input.compileInput.managedQueryReads ?? []).filter(
        (plan) => input.interpretedSlots?.has(plan.ownerSlot) !== true,
      ),
    ),
    ...(input.compileInput.nativeSingleFlightPublication === undefined
      ? {}
      : {
          nativeSingleFlightPublication: detachedLinkValueV1(
            input.compileInput.nativeSingleFlightPublication,
          ),
        }),
    authoredImportTables: detachedLinkValueV1(input.authoredImportTables),
  };
}

function executableOwnerAuthorityBytes(input: {
  readonly path: string;
  readonly link: ClientCompiledOwnerLinkInputsV1;
}): Uint8Array {
  return ENC.encode(
    JSON.stringify({
      revision: 1,
      path: input.path,
      chunks: input.link.chunks.map((chunk) => ({
        slot: chunk.slot,
        ownerPath: chunk.ownerPath,
        ...(chunk.registersSlot === false ? { registersSlot: false } : {}),
        code: chunk.code,
        authoredSiteBindings: chunk.authoredSiteBindings,
        authoredSiteAttributes: chunk.authoredSiteAttributes,
        signalFacts: chunk.signalFacts,
        siteTree: chunk.siteTree,
        admittedServerStubs: chunk.admittedServerStubs,
        declaredAdmittedNames: chunk.declaredAdmittedNames,
        nativeRouterQueryStubs: chunk.nativeRouterQueryStubs,
        declaredNativeRouterQueryNames: chunk.declaredNativeRouterQueryNames,
        // The base executable witness covers the support facts.
        ...(chunk.attachmentSupport === undefined
          ? {}
          : { attachmentSupport: chunk.attachmentSupport }),
      })),
      scopeSources: input.link.scopeSources,
      scopeReads: input.link.scopeReads,
      classScopes: input.link.classScopes,
      authoredImportTables: input.link.authoredImportTables,
      droppedNames: input.link.droppedNames,
      projectNamespaces: input.link.projectNamespaces,
      managedQueryReads: input.link.managedQueryReads,
      nativeSingleFlightPublication: input.link.nativeSingleFlightPublication ?? null,
    }),
  );
}

function compiledClientOwnerV1(input: {
  readonly path: string;
  readonly chunks: readonly CompiledDeclarationChunk[];
  /** Complete input of the compiler invocation; `compileInput` is its per-owner projection. */
  readonly revision: EmitRevisionInput;
  readonly compileInput: EmitRevisionInput;
  readonly authoredImportTables: EmitRevisionOutput["authoredImportTables"];
  readonly compileJobs: CompiledRevisionChunks["compileJobs"];
}): ClientCompiledOwnerV1 {
  const interpretedSlots = input.revision.interpretedClient?.slots;
  const link = compiledOwnerLinkInputsV1(
    interpretedSlots === undefined ? input : { ...input, interpretedSlots },
  );
  const authorityBytes = executableOwnerAuthorityBytes({ path: input.path, link });
  const owner = Object.freeze({
    revision: 1 as const,
    path: input.path,
    get authorityBytes() {
      return Uint8Array.from(authorityBytes);
    },
    authorityId: hashCanonicalId("b3:", authorityBytes),
  });
  AUTHENTIC_CLIENT_COMPILED_OWNERS.add(owner);
  CLIENT_COMPILED_OWNER_LINK_INPUTS.set(owner, link);
  const jobs = input.chunks.map((chunk) => input.compileJobs.get(chunk.slot));
  if (jobs.every((job) => job !== undefined)) {
    CLIENT_COMPILED_OWNER_COMPILE_JOBS.set(owner, Object.freeze(jobs));
  }
  CLIENT_COMPILED_OWNER_COMPILE_INPUTS.set(
    owner,
    Object.freeze({
      invocation: clientCompileInvocationV1(input.revision),
      compileInput: input.compileInput,
    }),
  );
  return owner;
}

export function isAuthenticClientCompiledOwnerV1(value: ClientCompiledOwnerV1): boolean {
  return AUTHENTIC_CLIENT_COMPILED_OWNERS.has(value);
}

export interface CompiledRevisionChunks {
  readonly library: EmittedModule;
  readonly ecosystem: EmittedModule | undefined;
  readonly chunks: readonly CompiledDeclarationChunk[];
  readonly sites: ReadonlyMap<SlotId, SiteTable>;
  readonly siteObservations: ReadonlyMap<SlotId, SiteObservation>;
  readonly dynamicModules: readonly EmittedModule[];
  readonly authoredImportTables: EmitRevisionOutput["authoredImportTables"];
  /** The compile job and output of each compiled declaration. */
  readonly compileJobs: ReadonlyMap<SlotId, ClientCompileJobRecordV1>;
}

async function resolveAuthoredImportPlans(
  input: EmitRevisionInput,
  library: EmittedModule,
  buildEcosystemBundle: EcosystemBundleBuilder,
  ecosystemOverride?: EmittedModule,
): Promise<{
  readonly dynamicModules: readonly EmittedModule[];
  readonly tables: EmitRevisionOutput["authoredImportTables"];
}> {
  const dynamicBySpecifier = new Map<string, EmittedModule>();
  const modulesByLink = new Map<EmittedModule, Promise<ReadonlyMap<string, EmittedModule>>>();
  const namespaceModule = async (
    specifier: string,
    link: EmittedModule,
  ): Promise<EmittedModule> => {
    const roots = libraryLinkRootUrls(link.bytes);
    if (roots === undefined) return link;
    const url = roots.get(specifier);
    if (url === undefined) {
      throw new ClientCompileError(
        input.entry,
        "closure",
        `library link does not link ${JSON.stringify(specifier)}`,
      );
    }
    // The namespace of a held root can be read by any name, so it cannot be checked.
    const limited = libraryLinkLimitsFromBytes(link.bytes).get(url);
    if (limited !== undefined)
      throw new ClientHeldExportError(input.entry, specifier, "*", [...limited].sort());
    let module = input.authenticatedModules?.get(url);
    if (module === undefined) {
      let modules = modulesByLink.get(link);
      if (modules === undefined) {
        modules = Promise.resolve(buildEcosystemBundle.libraryModulesOf?.(link) ?? []).then(
          (rows) => new Map(rows.map((row) => [row.url, row])),
        );
        modulesByLink.set(link, modules);
      }
      module = (await modules).get(url);
    }
    if (module === undefined || module.url !== url || !isClientModuleUrlOf(url, module.hash)) {
      throw new ClientCompileError(
        input.entry,
        "closure",
        `dynamic library ${JSON.stringify(specifier)} lacks its admitted namespace module`,
      );
    }
    return module;
  };
  for (const table of input.authoredImportTables ?? []) {
    for (const entry of table.entries) {
      if (entry.target.kind !== "module") continue;
      const specifier = entry.target.specifier;
      if (dynamicBySpecifier.has(specifier)) continue;
      if (SOLID_CORE.has(specifier)) {
        dynamicBySpecifier.set(specifier, library);
      } else if (specifier.startsWith("/") || input.authenticatedModules?.has(specifier) === true) {
        // A served path, or a URL the host authenticated; any other URL is vendored.
        const authenticated = input.authenticatedModules?.get(specifier);
        if (authenticated === undefined) {
          throw new ClientCompileError(
            input.entry,
            "specifier",
            `dynamic URL ${JSON.stringify(specifier)} has no authenticated module ref`,
          );
        }
        dynamicBySpecifier.set(specifier, authenticated);
      } else if (
        ecosystemOverride !== undefined &&
        ecosystemSpecifiers(installedForeignSpecifiers(input)).includes(specifier)
      ) {
        dynamicBySpecifier.set(specifier, await namespaceModule(specifier, ecosystemOverride));
      } else {
        // A specifier outside the roster (an `import type` statement's target) binds the
        // revision's extension, as its link names it: one selected by this specifier would be a
        // second build and a second instance of the package. One that extension lacks refuses.
        const linked = await buildEcosystemBundle({
          specifiers: [specifier],
          dev: false,
          libraryUrl: library.url,
          libraryHash: library.hash,
          extensionImports:
            ecosystemOverride === undefined
              ? installedForeignSpecifiers(input)
              : libraryLinkWildcardFromBytes(ecosystemOverride.bytes),
        });
        dynamicBySpecifier.set(specifier, await namespaceModule(specifier, linked));
      }
    }
  }
  const tables = (input.authoredImportTables ?? []).map((table) => {
    const entries = Object.freeze(
      table.entries.map((entry) =>
        Object.freeze({
          authoredSpecifier: entry.authoredSpecifier,
          target:
            entry.target.kind === "project-namespace"
              ? Object.freeze({ ...entry.target })
              : Object.freeze({
                  kind: "module" as const,
                  ref: Object.freeze({
                    url: dynamicBySpecifier.get(entry.target.specifier)!.url,
                    hash: dynamicBySpecifier.get(entry.target.specifier)!.hash,
                    kind: "authored-dynamic" as const,
                  }),
                }),
        }),
      ),
    );
    const contents = Object.freeze({
      compilerProjectId: input.projectId,
      importer: table.importer,
      importerIdentity: table.importerIdentity,
      entries,
    });
    return Object.freeze({
      tableId: mintAuthoredImportTableId(contents),
      ...contents,
    });
  });
  return {
    dynamicModules: Object.freeze([
      ...new Map([...dynamicBySpecifier.values()].map((module) => [module.hash, module])).values(),
    ]),
    tables: Object.freeze(tables),
  };
}

type AuthoredRosterIndex = Readonly<{
  rowsByRef: ReadonlyMap<string, AuthoredSiteRosterRow>;
  sitesByDeclaration: ReadonlyMap<SlotId, ReadonlySet<string>>;
  statementsByDeclaration: ReadonlyMap<SlotId, ReadonlySet<string>>;
}>;
/**
 * By the rows of a validated (canonical, deeply frozen) roster, which its copies share. Callers
 * pass only `validateAuthoredSiteRoster` output.
 */
const AUTHORED_ROSTER_INDEXES = new WeakMap<
  readonly AuthoredSiteRosterRow[],
  AuthoredRosterIndex
>();

function authoredRosterIndex(roster: AuthoredSiteRoster): AuthoredRosterIndex {
  const known = AUTHORED_ROSTER_INDEXES.get(roster.rows);
  if (known !== undefined) return known;
  // Keyed by canonical ref encoding so each check is one lookup, not a roster scan.
  const rowsByRef = new Map<string, AuthoredSiteRosterRow>();
  for (const row of roster.rows) {
    const key = authoredSiteRefKey(row.ref);
    if (!rowsByRef.has(key)) rowsByRef.set(key, row);
  }
  const refKeysByDeclaration = (
    rows: ReadonlyMap<SlotId, readonly { readonly ref: AuthoredSiteRosterRow["ref"] }[]>,
  ): Map<SlotId, Set<string>> =>
    new Map(
      [...rows].map(([def, owned]) => [
        def,
        new Set(owned.map((row) => authoredSiteRefKey(row.ref))),
      ]),
    );
  const index = Object.freeze({
    rowsByRef,
    sitesByDeclaration: refKeysByDeclaration(clientAuthoredSitesByDeclarationV1(roster)),
    statementsByDeclaration: refKeysByDeclaration(clientAuthoredStatementsByDeclarationV1(roster)),
  });
  AUTHORED_ROSTER_INDEXES.set(roster.rows, index);
  return index;
}

/**
 * A generated stub declaration (a query, action or server function stub, or an empty server
 * declaration carrier) of a module whose module-scope slot is interpreted. Nothing in the browser
 * reads it: the module's interpreted unit binds its server calls through its own transport rows,
 * every importer reads the module-scope slot, and a `"use esm"` importer of a server function
 * declares and binds that stub in its own prelude. It is compiled nowhere, cold or warm.
 */
export function isInterpretedClientStubDeclarationV1(
  decl: EmitRevisionInput["declarations"][number],
  slots: ReadonlySet<string>,
): boolean {
  return (
    (decl.admittedServerStub !== undefined ||
      decl.nativeRouterQueryStub !== undefined ||
      decl.admittedServerDeclarationCarrier === true) &&
    slots.has(moduleScopeSlot(ownerPathOfDecl(decl)))
  );
}

/** What a complete emission's caller passes besides its input. */
export interface ClientEmissionControlV1 {
  /** Read after each await (`throwIfEmissionCancelledV1`); an abort stops the emission. */
  readonly signal?: AbortSignal;
  /**
   * Called once, when every compile job of the emission is sent and before any reply is read,
   * so a caller can run other main-thread work while the transform Worker compiles.
   */
  readonly jobsIssued?: () => void;
}

/**
 * Stop a complete emission whose caller's signal aborted. Called only right after an await
 * returns, so every write before it is whole; replies issued and not yet read settle unread.
 */
function throwIfEmissionCancelledV1(
  control: ClientEmissionControlV1 | undefined,
  step: string,
): void {
  if (control?.signal?.aborted !== true) return;
  workMark("client-executor.emit.cancelled", { step });
  throw new ClientEmissionCancelledError();
}

/** Compile the canonical pre-merge chunks of every non-interpreted declaration. */
export async function compileRevisionChunks(
  input: EmitRevisionInput,
  library: EmittedModule,
  buildEcosystemBundle: EcosystemBundleBuilder,
  ecosystemOverride?: EmittedModule,
  serverCodegen?: Readonly<{ target: "ssr"; specifierUrls: ReadonlyMap<string, string> }>,
  /** Restart snapshot outputs; a job whose exact input has one is not compiled. */
  restored?: ClientCompileJobRestoreV1,
  control?: ClientEmissionControlV1,
): Promise<CompiledRevisionChunks> {
  const hasAuthoredSiteBindings = input.declarations.some(
    (declaration) =>
      (declaration.authoredSites?.length ?? 0) > 0 ||
      (declaration.authoredStatements?.length ?? 0) > 0,
  );
  if (hasAuthoredSiteBindings && input.authoredSiteRoster === undefined) {
    throw new ClientCompileError(
      input.entry,
      "transform",
      "authored site bindings require the complete verified compiler roster",
    );
  }
  if (input.authoredSiteRoster !== undefined) {
    const { rowsByRef, sitesByDeclaration, statementsByDeclaration } = authoredRosterIndex(
      validateAuthoredSiteRoster(input.authoredSiteRoster),
    );
    for (const declaration of input.declarations) {
      for (const authoredSite of declaration.authoredSites ?? []) {
        const refKey = authoredSiteRefKey(authoredSite.ref);
        const belongsToDeclaration = isModuleScopeSlot(declaration.def)
          ? (authoredSite.ref.container.kind === "module"
              ? authoredSite.ref.container.modulePath
              : authoredSite.ref.container.declaration.modulePath) ===
            declaration.def.slice(0, declaration.def.lastIndexOf("#"))
          : sitesByDeclaration.get(declaration.def)?.has(refKey) === true;
        if (!belongsToDeclaration) {
          throw new ClientCompileError(
            declaration.def,
            "transform",
            "authored site binding differs from its compiler declaration owner",
          );
        }
        const row = rowsByRef.get(refKey);
        if (
          row?.kind !== "element" ||
          row.contentId !== authoredSite.contentId ||
          JSON.stringify(row.head) !== JSON.stringify(authoredSite.head)
        ) {
          throw new ClientCompileError(
            declaration.def,
            "transform",
            "authored site binding differs from the verified compiler roster",
          );
        }
      }
      for (const statement of declaration.authoredStatements ?? []) {
        const refKey = authoredSiteRefKey(statement.ref);
        const belongsToDeclaration = isModuleScopeSlot(declaration.def)
          ? (statement.ref.container.kind === "module"
              ? statement.ref.container.modulePath
              : statement.ref.container.declaration.modulePath) ===
            declaration.def.slice(0, declaration.def.lastIndexOf("#"))
          : statementsByDeclaration.get(declaration.def)?.has(refKey) === true;
        if (!belongsToDeclaration) {
          throw new ClientCompileError(
            declaration.def,
            "transform",
            "authored statement differs from its compiler declaration owner",
          );
        }
        const row = rowsByRef.get(refKey);
        if (row?.kind !== statement.kind || row.contentId !== statement.contentId) {
          throw new ClientCompileError(
            declaration.def,
            "transform",
            "authored statement differs from the verified compiler roster",
          );
        }
      }
    }
  }
  assertManagedQueryReadsForRevision(input);
  assertNativeRouterActionUsesForRevision(input);
  const ecoSpecs = ecosystemSpecifiers(installedForeignSpecifiers(input));
  // A stable partition's empty link still initializes its fixed eager Router. Retained
  // source-only emission must also keep that exact link even when no library is authored.
  const ecosystem =
    ecosystemOverride ??
    (ecoSpecs.length === 0 && buildEcosystemBundle.libraryModulesOf === undefined
      ? undefined
      : await buildEcosystemBundle({
          specifiers: installedForeignSpecifiers(input),
          dev: false,
          libraryUrl: library.url,
          libraryHash: library.hash,
        }));
  throwIfEmissionCancelledV1(control, "ecosystem");
  const resolvedImports = await resolveAuthoredImportPlans(
    input,
    library,
    buildEcosystemBundle,
    ecosystem,
  );
  throwIfEmissionCancelledV1(control, "import-plans");
  const urls =
    serverCodegen?.specifierUrls ??
    specifierUrls(library, ecosystem, installedForeignSpecifiers(input));
  // The server runs the installed package itself, so only browser imports are limited.
  const limits = serverCodegen === undefined ? specifierLimits(ecosystem, urls) : undefined;
  const tableIdByPath = new Map(
    resolvedImports.tables.map((table) => [table.importer, table.tableId]),
  );

  const chunks: CompiledDeclarationChunk[] = [];
  const sites = new Map<SlotId, SiteTable>();
  const siteObservations = new Map<SlotId, SiteObservation>();
  const entrySlotIds = new Set([
    ...(input.resolvedProjectEntrySlots ?? []),
    ...input.declarations
      .filter((d) => d.placement !== "scope" && d.placement !== "initializer")
      .map((d) => d.def),
  ]);
  const observeJobOf = (
    decl: EmitRevisionInput["declarations"][number],
  ): ObserveDeclarationJobV1 => {
    const ownerPath = ownerPathOfDecl(decl);
    const managedQueryReads = input.managedQueryReads?.filter(
      (plan) => plan.ownerSlot === decl.def,
    );
    const componentRefs = input.componentRefs?.get(ownerPath);
    const functionRefs = input.functionRefs?.get(ownerPath);
    return {
      def: decl.def,
      source: decl.source,
      placement: decl.placement,
      nfIdTable: nfIdTableOf(decl.nfIdOf) ?? decl.nfIdOf,
      authoredSites: decl.authoredSites,
      authoredStatements: decl.authoredStatements,
      slotIds: entrySlotIds,
      fileRemap: input.fileRemaps?.get(ownerPath),
      wrapRemap: input.wrapRemaps?.get(ownerPath),
      // Present only for a file that names a component or function slot body, so other job keys
      // stay exact.
      ...(componentRefs === undefined ? {} : { componentRefs }),
      ...(functionRefs === undefined ? {} : { functionRefs }),
      ...(managedQueryReads === undefined || managedQueryReads.length === 0
        ? {}
        : { managedQueryReads }),
      moduleScope: moduleScopeEmissionForDeclaration(decl),
    };
  };
  const compileJobOf = (
    decl: EmitRevisionInput["declarations"][number],
  ): CompileDeclarationJobV1 => {
    const ownerPath = ownerPathOfDecl(decl);
    return {
      ...observeJobOf(decl),
      nativeRouterQueryStubs: nativeQueryStubsNeededByDecl(decl),
      fileDrops: (input.droppedNames ?? []).filter((d) => d.from === ownerPath),
      urls,
      ...(limits === undefined ? {} : { limits }),
      authoredImportTableId: tableIdByPath.get(ownerPath),
      target: serverCodegen?.target,
      // DOM jobs only, and only when on, so other job keys stay exact.
      ...(input.attachmentHooks === true && serverCodegen === undefined
        ? { attachmentHooks: true as const }
        : {}),
      ...(input.runtimeTracking === false ? { runtimeTracking: false as const } : {}),
    };
  };
  // Every Babel pass of a declaration is one pure job. All jobs are sent
  // before any is awaited; results are taken in declaration
  // order, so the first failure thrown is the one the sequential loop threw.
  // Interpreted slots are installed from the published units and record: they never
  // enter a compile job, in either projection, and neither do their modules' stubs.
  const interpretedSlots = input.interpretedClient?.slots;
  const compiledDeclarations =
    interpretedSlots === undefined
      ? input.declarations
      : input.declarations.filter(
          (decl) =>
            !interpretedSlots.has(decl.def) &&
            !isInterpretedClientStubDeclarationV1(decl, interpretedSlots),
        );
  const compileJobs = compiledDeclarations.map(compileJobOf);
  const jobKeys = compileJobs.map(clientCompileJobKeyV1);
  // A restored output stays out of the store until recovery accepts the restore
  // (`acceptRestoredClientCompileJobsV1`).
  const fromSnapshot = jobKeys.map((key) =>
    key === undefined ? undefined : restored?.outputs.get(key),
  );
  const restoredOutputs = compileJobs.map(
    (job, index) =>
      fromSnapshot[index] ??
      (jobKeys[index] === undefined ? undefined : compiledJobOutput(jobKeys[index]!, job)),
  );
  const issuedJobs: CompileDeclarationJobV1[] = [];
  // Only a job that compiles needs the NF binding facts of its attachment hosts (entry
  // placements with hooks on); they are a function of its keyed input.
  const withAttachmentBindings = (
    job: CompileDeclarationJobV1,
    index: number,
    timed: boolean,
  ): CompileDeclarationJobV1 => {
    if (
      job.attachmentHooks !== true ||
      job.placement === "scope" ||
      job.placement === "initializer"
    )
      return job;
    const bindingsOf = () => clientAttachmentHostBindingsV1(compiledDeclarations[index]!);
    return {
      ...job,
      attachmentBindings: timed
        ? workTimed("client-executor.compile-jobs.attachment-facts", bindingsOf)
        : bindingsOf(),
    };
  };
  const audit = reuseAssertEnabled();
  const compiledReplies = compileJobs.map((job, index) => {
    const kept = restoredOutputs[index];
    if (kept !== undefined) {
      // `KARST_REUSE_ASSERT`: an output the store kept is the job's fresh compile, run in process
      // so that no counted port job or fact derivation records it.
      if (audit && fromSnapshot[index] === undefined) {
        const fresh = compileDeclarationJob(withAttachmentBindings(job, index, false));
        if (clientCompileOutputTextV1(fresh) !== clientCompileOutputTextV1(kept)) {
          throw new TypeError(
            `the kept compile output of ${job.def} differs from a fresh compile (KARST_REUSE_ASSERT)`,
          );
        }
      }
      return Promise.resolve(kept);
    }
    const jobKey = jobKeys[index];
    const sent = withAttachmentBindings(job, index, true);
    issuedJobs.push(sent);
    // Each output is kept when it arrives, read or not, so the jobs of a stopped compile serve a
    // later one.
    const reply =
      jobKey === undefined
        ? clientTransformPort().run("compileDeclaration", sent)
        : clientTransformPort()
            .run("compileDeclaration", sent)
            .then((compiled) => {
              rememberCompiledJobOutput(jobKey, job, compiled);
              return compiled;
            });
    // A reply nobody reads any more still settles; its rejection is handled here.
    reply.catch(() => undefined);
    return reply;
  });
  control?.jobsIssued?.();
  workCount("client-executor.compile-jobs.declarations", compileJobs.length);
  workCount("client-executor.compile-jobs.issued", issuedJobs.length);
  workCount(
    "client-executor.compile-jobs.reused",
    compileJobs.filter(
      (_, index) => restoredOutputs[index] !== undefined && fromSnapshot[index] === undefined,
    ).length,
  );
  workCount(
    "client-executor.compile-jobs.restored",
    fromSnapshot.filter((output) => output !== undefined).length,
  );
  if (workObserved()) {
    workCount(
      "client-executor.compile-jobs.issued.source-bytes",
      issuedJobs.reduce((sum, job) => sum + job.source.length, 0),
    );
  }
  const jobRecords = new Map<SlotId, ClientCompileJobRecordV1>();
  for (const [index, decl] of compiledDeclarations.entries()) {
    const compiled = await compiledReplies[index]!;
    throwIfEmissionCancelledV1(control, "compile-reply");
    if (jobKeys[index] === undefined) {
      // Neither kept nor restorable.
    } else if (fromSnapshot[index] === undefined) {
      // A sent output was kept on arrival; a reused one is touched so it stays the most recent.
      if (restoredOutputs[index] !== undefined)
        rememberCompiledJobOutput(jobKeys[index]!, compileJobs[index]!, compiled);
    } else {
      const pending = PENDING_RESTORED_OUTPUTS.get(restored!) ?? [];
      pending.push({ jobKey: jobKeys[index]!, job: compileJobs[index]!, output: compiled });
      PENDING_RESTORED_OUTPUTS.set(restored!, pending);
    }
    jobRecords.set(decl.def, Object.freeze({ job: compileJobs[index]!, output: compiled }));
    const ownerPath = ownerPathOfDecl(decl);
    if (isModuleScopeSlot(decl.def)) {
      const facts = transformFactsOf(compiled, decl.def);
      chunks.push({
        slot: decl.def,
        ownerPath,
        code: compiled.code,
        map: compiled.map,
        ...(compiled.sourceMapWarnings === undefined
          ? {}
          : { sourceMapWarnings: compiled.sourceMapWarnings }),
        sites: facts.sites,
        authoredSiteBindings: facts.authoredSiteBindings,
        authoredSiteAttributes: facts.authoredSiteAttributes,
        signalFacts: facts.signalFacts,
        signalOriginTags: facts.signalOriginTags,
        siteTree: undefined,
        admittedServerStubs: stubsNeededByDecl(decl),
        declaredAdmittedNames: [],
        nativeRouterQueryStubs: nativeQueryStubsNeededByDecl(decl),
        declaredNativeRouterQueryNames: [],
        environmentNames: compiled.environmentNames,
        ...(compiled.runtimeTracking === true ? { runtimeTracking: true as const } : {}),
      });
      siteObservations.set(decl.def, compiled.observation);
      continue;
    }
    if (decl.placement === "scope" || decl.placement === "initializer") {
      chunks.push({
        slot: decl.def,
        ownerPath,
        ...(decl.placement === "scope" ? { registersSlot: false as const } : {}),
        code: compiled.code,
        map: compiled.map,
        ...(compiled.sourceMapWarnings === undefined
          ? {}
          : { sourceMapWarnings: compiled.sourceMapWarnings }),
        sites: {},
        authoredSiteBindings: Object.freeze([]),
        authoredSiteAttributes: Object.freeze([]),
        signalFacts: EMPTY_SIGNAL_FACTS,
        signalOriginTags: 0,
        siteTree: undefined,
        admittedServerStubs: stubsNeededByDecl(decl),
        declaredAdmittedNames:
          decl.admittedServerStub === undefined || decl.admittedServerDeclarationCarrier === true
            ? []
            : [decl.admittedServerStub.emittedName],
        nativeRouterQueryStubs: nativeQueryStubsNeededByDecl(decl),
        declaredNativeRouterQueryNames:
          decl.nativeRouterQueryStub === undefined ? [] : [decl.nativeRouterQueryStub.emittedName],
        environmentNames: compiled.environmentNames,
      });
      siteObservations.set(decl.def, compiled.observation);
      continue;
    }
    const facts = transformFactsOf(compiled, decl.def);
    chunks.push({
      slot: decl.def,
      ownerPath,
      code: compiled.code,
      map: compiled.map,
      ...(compiled.sourceMapWarnings === undefined
        ? {}
        : { sourceMapWarnings: compiled.sourceMapWarnings }),
      sites: facts.sites,
      authoredSiteBindings: facts.authoredSiteBindings,
      authoredSiteAttributes: facts.authoredSiteAttributes,
      signalFacts: facts.signalFacts,
      signalOriginTags: facts.signalOriginTags,
      siteTree: compiled.observation.siteTree,
      admittedServerStubs: stubsNeededByDecl(decl),
      declaredAdmittedNames: [],
      nativeRouterQueryStubs: nativeQueryStubsNeededByDecl(decl),
      declaredNativeRouterQueryNames: [],
      environmentNames: compiled.environmentNames,
      ...(compiled.attachmentSupport === undefined
        ? {}
        : { attachmentSupport: compiled.attachmentSupport }),
      ...(compiled.runtimeTracking === true ? { runtimeTracking: true as const } : {}),
    });
    sites.set(decl.def, facts.sites);
    siteObservations.set(decl.def, compiled.observation);
  }

  return {
    library,
    ecosystem,
    chunks,
    sites,
    siteObservations,
    dynamicModules: resolvedImports.dynamicModules,
    authoredImportTables: resolvedImports.tables,
    compileJobs: jobRecords,
  };
}

const WRAP_DESTRUCTURE =
  "  const { _$at, _$define, _$ref, _$sites, _$import, _$namespace } = client;";

const BINDER_REFUSAL_LITERAL = JSON.stringify(ADMITTED_SERVER_OPERATION_BINDER_REFUSAL);
const MANAGED_QUERY_BINDER_REFUSAL_LITERAL = JSON.stringify(
  Object.freeze({
    code: "KST_QUERY_CAPABILITY_INVALID",
    fault: "system",
    message: "managed Router query capability refused: missing-capability",
    params: Object.freeze({ reason: "missing-capability" }),
    repairId: "report-system-fault",
  }),
);

function emitAdmittedBindAssignment(
  stub: AdmittedServerOperationStub,
  contextBinding: string,
): readonly string[] {
  const binding = JSON.stringify(stub.binding);
  const managedAction = "actionProjectionId" in stub.binding;
  const binder = managedAction ? MANAGED_ROUTER_ACTION_BINDER : ADMITTED_SERVER_OPERATION_BINDER;
  return [
    `  ${managedAction ? `${stub.emittedName}._$target` : stub.emittedName} = (function (bind) {`,
    `    if (typeof bind !== "function") {`,
    `      throw ${BINDER_REFUSAL_LITERAL};`,
    `    }`,
    `    const op = bind(${binding});`,
    `    if (typeof op !== "function") {`,
    `      throw ${BINDER_REFUSAL_LITERAL};`,
    `    }`,
    `    return op;`,
    `  })(${contextBinding}.${binder});`,
  ];
}

function admittedServerOperationScopeChunk(
  stubs: readonly AdmittedServerOperationStub[],
  declaredNames: ReadonlySet<string>,
  libraryUrl: string,
): string {
  const declarations = stubs
    .filter((stub) => "actionProjectionId" in stub.binding || !declaredNames.has(stub.emittedName))
    .map((stub) =>
      "actionProjectionId" in stub.binding
        ? `var ${stub.emittedName} = _$createGeneratedSolidServerReference(${JSON.stringify(stub.callableKey)}, "operation", function (...args) {\n` +
          `  const op = ${stub.emittedName}._$target;\n` +
          `  if (typeof op !== "function") throw ${BINDER_REFUSAL_LITERAL};\n` +
          `  return op(...args);\n` +
          `});`
        : `var ${stub.emittedName};`,
    )
    .join("\n");
  return declarations.length === 0
    ? ""
    : `import { _$createGeneratedSolidServerReference } from ${JSON.stringify(libraryUrl)};\n${declarations}`;
}

function nativeRouterQueryScopeChunk(
  stubs: readonly NativeRouterQueryStub[],
  libraryUrl: string,
  perInstallation = false,
): string {
  const declarations = stubs
    .map(
      (stub) =>
        `var ${stub.emittedName} = _$createGeneratedSolidServerReference(${JSON.stringify(stub.sourceCallableKey)}, "query", function (...args) {\n` +
        `  const source = ${stub.emittedName}._$target;\n` +
        `  if (typeof source !== "function") throw ${MANAGED_QUERY_BINDER_REFUSAL_LITERAL};\n` +
        `  return source(...args);\n` +
        `});\n${stub.emittedName}._$queryFactory = ${perInstallation ? "client._$createTransportQuery" : "_$createTransportQuery"};`,
    )
    .join("\n");
  return declarations.length === 0
    ? ""
    : `import { _$createGeneratedSolidServerReference${perInstallation ? "" : ", _$createTransportQuery"} } from ${JSON.stringify(libraryUrl)};\n${declarations}`;
}

function emitNativeRouterQueryBindAssignment(
  stub: NativeRouterQueryStub,
  contextBinding: string,
): readonly string[] {
  const plan = JSON.stringify({
    ownerSlot: stub.ownerSlot,
    querySiteId: stub.querySiteId,
    queryId: stub.queryId,
    sourceCallableKey: stub.sourceCallableKey,
    routerKey: stub.routerKey,
    arguments: stub.contract.arguments,
    result: stub.contract.result,
  });
  return [
    `  ${stub.emittedName}._$correlate = (function (bind) {`,
    `    if (typeof bind !== "function") throw ${MANAGED_QUERY_BINDER_REFUSAL_LITERAL};`,
    `    const reference = bind(${plan});`,
    `    if (typeof reference !== "function") throw ${MANAGED_QUERY_BINDER_REFUSAL_LITERAL};`,
    `    return reference;`,
    `  })(${contextBinding}.${NATIVE_ROUTER_QUERY_BINDER});`,
  ];
}

/**
 * Emit the single-flight publication as data, not executable authored code: source-derived facts
 * only. The roster's server references and query versions are per-release data the runtime reads
 * from its release's carrier, so a server body edit leaves these bytes alone.
 */
function nativeSingleFlightPublicationSource(
  publication: NativeSingleFlightPublicationPlan,
): string {
  return `export const ${NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT} = Object.freeze({
  revision: ${publication.revision},
  routerSlot: ${JSON.stringify(publication.routerSlot)},${
    publication.renderedBy === undefined
      ? ""
      : `\n  renderedBy: ${JSON.stringify(publication.renderedBy)},`
  }
});`;
}

interface ClientEmissionLayoutV1 {
  readonly epoch: number;
  readonly chunks: readonly CompiledDeclarationChunk[];
  readonly code: string;
  readonly placements: readonly MergePlacement[];
  readonly allocated: readonly { readonly code: string; readonly map: unknown }[];
  readonly records: ReadonlyMap<string, import("./compile-job-restore").ClientChunkScanRecordV1>;
}

interface ClientEmissionSourceBindingV1 {
  readonly slot: SlotId | undefined;
  readonly origin: ClientSourceOriginsV1 | undefined;
  readonly generated: boolean;
}

interface ClientEmissionMapV1 {
  readonly map: ReturnType<typeof mergeSourceMapFragmentsV1>;
  readonly warnings: readonly ClientSourceMapWarningV1[];
  readonly sourceSlots: readonly (SlotId | undefined)[];
  latest?: Readonly<{
    code: string;
    projectId: string;
    bindings: readonly ClientEmissionSourceBindingV1[];
    module: EmittedModule;
  }>;
}

/**
 * Freeze an `emitBytes` result, whose bytes this module just hashed to `hash`, and register it as
 * verified: its consumers read `hash` instead of hashing the bytes again. Every
 * module `emitCompiledChunks` returns passes through here.
 */
function immutableClientEmissionV1(module: EmittedModule): EmittedModule {
  const bytes = Uint8Array.from(module.bytes),
    map = Uint8Array.from(module.map);
  const warnings =
    module.sourceMapWarnings === undefined
      ? undefined
      : Object.freeze(
          module.sourceMapWarnings.map((warning) =>
            Object.freeze({
              ...warning,
              params: Object.freeze({ ...warning.params }),
              repair: Object.freeze({
                ...warning.repair,
                params: Object.freeze({ ...warning.repair.params }),
              }),
            }),
          ),
        );
  const issued = Object.freeze({
    ...module,
    get bytes() {
      return Uint8Array.from(bytes);
    },
    get map() {
      return Uint8Array.from(map);
    },
    ...(warnings === undefined ? {} : { sourceMapWarnings: warnings }),
    // Emitter descriptors are immutable snapshots; the list holding them is frozen here.
    ...(module.debugArtifacts === undefined
      ? {}
      : { debugArtifacts: Object.freeze([...module.debugArtifacts]) }),
  });
  retainVerifiedEmittedModuleV1(issued, bytes);
  return issued;
}

/**
 * A module without a source map is a function of its code alone. An edit links every unchanged
 * chunk's delta again to the same code; returning that code's issued immutable module keeps its
 * identity, so downstream authentication reuses its verified copy instead of hashing it again.
 * Only deltas use it: a linked cold module also keys its composition by identity.
 */
const PLAIN_EMISSION_LIMIT = 2048;
const PLAIN_EMISSIONS = new Map<string, EmittedModule>();
let PLAIN_EMISSIONS_EPOCH = clientChunkScanCacheEpochV1();

async function emittedPlainModuleV1(code: string): Promise<EmittedModule> {
  if (PLAIN_EMISSIONS_EPOCH !== clientChunkScanCacheEpochV1()) {
    PLAIN_EMISSIONS.clear();
    PLAIN_EMISSIONS_EPOCH = clientChunkScanCacheEpochV1();
  }
  let module = PLAIN_EMISSIONS.get(code);
  if (module !== undefined) PLAIN_EMISSIONS.delete(code);
  else module = immutableClientEmissionV1(await emitBytes(code, null));
  PLAIN_EMISSIONS.set(code, module);
  if (PLAIN_EMISSIONS.size > PLAIN_EMISSION_LIMIT)
    PLAIN_EMISSIONS.delete(PLAIN_EMISSIONS.keys().next().value!);
  return module;
}

function clientEmissionSourceSlotV1(source: string | null): SlotId | undefined {
  if (source === null || !source.startsWith("host-input:")) return undefined;
  try {
    return decodeURIComponent(source.slice("host-input:".length));
  } catch {
    return undefined;
  }
}

// A source-only link uses the same authenticated chunks and executable recipe. Debug metadata
// then changes without repeating allocation, merge scans or successful executable checks.
type ClientEmissionLayoutsV1 = WeakMap<
  CompiledDeclarationChunk,
  Map<string, ClientEmissionLayoutV1>
>;
const CLIENT_EMISSION_LAYOUTS: ClientEmissionLayoutsV1 = new WeakMap();
/**
 * A restored scan session's layouts. Its links read only its scans, so a layout one of them made
 * holds for its other links of the same chunks; it reaches `CLIENT_EMISSION_LAYOUTS` only when
 * the session is accepted (`acceptRestoredClientScanSessionV1`).
 */
const RESTORED_CLIENT_EMISSION_LAYOUTS = new WeakMap<
  ClientChunkScanSessionV1,
  ClientEmissionLayoutsV1
>();
const PENDING_CLIENT_EMISSION_LAYOUTS = new WeakMap<ClientChunkScanSessionV1, (() => void)[]>();

function clientEmissionLayoutsOfV1(scans: ClientChunkScanSessionV1 | undefined) {
  if (scans?.restored === undefined) return CLIENT_EMISSION_LAYOUTS;
  let layouts = RESTORED_CLIENT_EMISSION_LAYOUTS.get(scans);
  if (layouts === undefined) {
    layouts = new WeakMap();
    RESTORED_CLIENT_EMISSION_LAYOUTS.set(scans, layouts);
  }
  return layouts;
}
const CLIENT_EMISSION_MAPS = new WeakMap<readonly MergePlacement[], ClientEmissionMapV1>();

/** Each declaration that reads a module scope, with the scope slots it reads directly. */
function scopeReadsOfV1(
  declarations: EmitRevisionInput["declarations"],
): readonly (readonly [SlotId, readonly SlotId[]])[] {
  return declarations.flatMap((declaration) => {
    const emission = moduleScopeEmissionForDeclaration(declaration);
    // A directly called component is linked like a scope read: see `scopeLinkSaltsV1`.
    const linked = [
      // A load read takes no value, so its reader has nothing to re-run for.
      ...(emission?.reads ?? []).flatMap((read) => (read.load === true ? [] : [read.slot])),
      ...(emission?.calls ?? []),
    ];
    return linked.length === 0 ? [] : [[declaration.def, linked] as const];
  });
}

/**
 * The module-scope slots whose scope declares a class, in canonical order. Each run of such a
 * scope mints a new class while signals may hold instances of the old one, so a patch that
 * recreates or removes one, here or in the installed image, reloads the document (Reload continuity).
 */
function classScopesOfV1(declarations: EmitRevisionInput["declarations"]): readonly SlotId[] {
  return declarations
    .filter((declaration) => moduleScopeEmissionForDeclaration(declaration)?.declaresClass === true)
    .map((declaration) => declaration.def)
    .sort(canonicalBytewiseCompare);
}

/**
 * Whether a page running the image can follow a replaced public environment (`import.meta.env`)
 * in place. Such a page updates its interpreted code and re-runs no compiled code, so the answer
 * is true only when no compiled code of the image can hold a value read from the object; any
 * other image reloads the document. `chunks` are every compiled chunk of the image,
 * slot-registering or not, and `scopeReads` every owner's scope links (`scopeReadsOfV1`).
 * Compiled code may hold such a value, and the answer is false, when either holds:
 *
 * - a chunk's code spells the environment object's key. The rewrite puts it in place of every
 *   `import.meta.env` expression, whatever reads it (a computed key, an alias, a destructuring);
 * - a compiled declaration reads a module scope, or directly calls a component, that has no chunk:
 *   it is interpreted, and its values are re-evaluated by the in-place update, after the compiled
 *   reader took them. A compiled scope or callee is a chunk of its own, covered by the first rule.
 *
 * A compiled declaration that only renders interpreted components through their entry slots holds
 * none of their values (the generated Router of an interpreted image). A dynamic `import()` of a
 * project module is a call, not a link: what its caller keeps is state a call wrote, which an
 * equal source edit leaves too.
 */
function environmentFollowsInPlaceV1(
  chunks: readonly Pick<CompiledDeclarationChunk, "slot" | "code">[],
  scopeReads: readonly (readonly [SlotId, readonly SlotId[]])[],
): boolean {
  const compiled = new Set(chunks.map((chunk) => chunk.slot));
  return (
    chunks.every((chunk) => !chunk.code.includes(PUBLIC_ENVIRONMENT_KEY)) &&
    scopeReads.every(
      ([reader, linked]) => !compiled.has(reader) || linked.every((slot) => compiled.has(slot)),
    )
  );
}

/** The text of the environment object's key in the compiled read (`PUBLIC_ENVIRONMENT_READ`). */
const PUBLIC_ENVIRONMENT_KEY = PUBLIC_ENVIRONMENT_GLOBAL.description!;

/**
 * What each linked declaration contributes to a reader's salt (`linkSourceOfDeclaration`).
 *
 * A module scope that holds an `import()` also contributes its file's import table id: the id is
 * in the scope's emitted bytes, so a table change recreates the scope although its source text is
 * the same, and every reader has to re-run with it. `tables` are the minted tables of the same
 * declarations.
 *
 * A component contributes the hash of its compiled code, read from `chunks`: a direct caller
 * re-runs exactly when the callee's emitted module changes. An edit that compiles to the same
 * code (a type annotation) changes no caller's salt, and an edit outside the callee's text that
 * changes its code (an import it names now resolves elsewhere) does. A component with no chunk in
 * `chunks` is interpreted and keeps its normalized content id.
 */
function linkSourcesOfV1(
  declarations: EmitRevisionInput["declarations"],
  tables: EmitRevisionOutput["authoredImportTables"],
  chunks: readonly Pick<CompiledDeclarationChunk, "slot" | "code">[],
): readonly (readonly [SlotId, string])[] {
  const tableIdByPath = new Map(tables.map((table) => [table.importer, table.tableId]));
  const codeBySlot = new Map(chunks.map((chunk) => [chunk.slot, chunk.code]));
  return declarations.flatMap((declaration) => {
    const source = linkSourceOfDeclaration(declaration);
    if (source === undefined) return [];
    if (!isModuleScopeSlot(declaration.def)) {
      const code = codeBySlot.get(declaration.def);
      return [
        [
          declaration.def,
          code === undefined ? source : hashCanonicalId("b3:", ENC.encode(code)),
        ] as const,
      ];
    }
    const emission = moduleScopeEmissionForDeclaration(declaration);
    const tableId =
      emission?.namesImportTable === true
        ? tableIdByPath.get(ownerPathOfDecl(declaration))
        : undefined;
    // An effect import is not in the scope's printed source, yet editing it recreates the record.
    const loads = (emission?.reads ?? []).flatMap((read) =>
      read.load === true ? [read.slot] : [],
    );
    return [
      [
        declaration.def,
        [source, ...(tableId === undefined ? [] : [tableId]), ...loads].join("\n"),
      ] as const,
    ];
  });
}

/**
 * The scope salt of each scope reader: the sources of the module scopes it reads,
 * directly or through a scope that reads another. A reader destructures a scope record once per
 * body run, so it re-runs exactly when one of those records is recreated; an edit of a scope it
 * does not reach leaves its delta hash, and the loader does not select it.
 *
 * A component a declaration calls directly (`Row(props)`) is linked the same way, by the
 * component's compiled code (`linkSourcesOfV1`): the callee's body ran inside the caller's run,
 * so the caller re-runs when the callee, or anything the callee links, changes.
 */
function scopeLinkSaltsV1(
  scopeSources: readonly (readonly [SlotId, string])[],
  scopeReads: readonly (readonly [SlotId, readonly SlotId[]])[],
): ReadonlyMap<SlotId, string> {
  const sourceOf = new Map(scopeSources);
  const readsOf = new Map(scopeReads);
  const salts = new Map<SlotId, string>();
  for (const [reader, direct] of scopeReads) {
    const reached = new Set<SlotId>();
    const pending = [...direct];
    while (pending.length > 0) {
      const scope = pending.pop()!;
      if (reached.has(scope)) continue;
      reached.add(scope);
      pending.push(...(readsOf.get(scope) ?? []));
    }
    const rows = [...reached]
      .sort(canonicalBytewiseCompare)
      .map((scope) => [scope, sourceOf.get(scope) ?? null]);
    salts.set(reader, hashCanonicalId("b3:", ENC.encode(JSON.stringify(rows))));
  }
  return salts;
}

/** Merge and content-address one or more already-compiled declaration chunks. */
export async function emitCompiledChunks(
  chunks: readonly CompiledDeclarationChunk[],
  diagnosticSlot: SlotId,
  libraryUrl: string,
  droppedNames: EmitRevisionInput["droppedNames"] = [],
  projectNamespaces: readonly import("./contracts").ProjectNamespacePlan[] = [],
  managedQueryReads: readonly import("./contracts").ManagedQueryReadPlan[] = [],
  nativeSingleFlightPublication?: NativeSingleFlightPublicationPlan,
  scopeLinkSalt?: string,
  uiRenderContext = false,
  pruneUnreferencedImports = false,
  scans?: ClientChunkScanSessionV1,
  sourceOrigins?: ReadonlyMap<SlotId, ClientSourceOriginsV1>,
  projectId?: string,
  generatedSourceSlots?: ReadonlySet<SlotId>,
  syntheticSuffix = "",
  authoredSourceMaps = false,
  ownerFactory = false,
  /** Names other chunks bind that `chunks` spell, for a module that does not share their scope. */
  foreignNames: readonly string[] = [],
  /** A delta keyed by nothing but its content may reuse the module issued for the same code. */
  reusePlainModule = false,
): Promise<{
  readonly module: EmittedModule;
  /** The scans and checks the merge consumed, or the reused layout's merge consumed. */
  readonly records: ReadonlyMap<string, import("./compile-job-restore").ClientChunkScanRecordV1>;
}> {
  let merged: string;
  let placements: readonly MergePlacement[];
  let records: ReadonlyMap<string, import("./compile-job-restore").ClientChunkScanRecordV1>;
  let allocated: readonly { readonly code: string; readonly map: unknown }[];
  const neededStubs = uniqueNeededStubs(chunks, diagnosticSlot);
  const neededQueryStubs = uniqueNativeRouterQueryStubs(chunks, diagnosticSlot);
  const ownedQueryStubs = neededQueryStubs.filter((stub) =>
    chunks.some((chunk) => chunk.slot === stub.ownerSlot),
  );
  const declaredNames = new Set(chunks.flatMap((chunk) => chunk.declaredAdmittedNames));
  const admittedScope = admittedServerOperationScopeChunk(neededStubs, declaredNames, libraryUrl);
  const queryScope = nativeRouterQueryScopeChunk(neededQueryStubs, libraryUrl, ownerFactory);
  const prefix = [
    ...(uiRenderContext
      ? [`import { _$uiRenderContext } from ${JSON.stringify(libraryUrl)};`]
      : []),
    admittedScope,
    queryScope,
  ].filter((source) => source.length > 0);
  try {
    const namespaceChunk =
      projectNamespaces.length === 0
        ? undefined
        : `export default (client) => {\n${WRAP_DESTRUCTURE}\n${projectNamespaces
            .map((namespace) => {
              const scopeSlot = `${namespace.path}#<module-scope>`;
              const properties = namespace.exports
                // A component export's row names its slot (`ProjectNamespacePlan`): the export is
                // the slot handle, the value every other read of the component has. A function slot
                // body's row names its call handle, which every other read of it also has. Other
                // authored module exports live in the file's scope record. Reuse the same
                // slot read as a component body, including for a dynamic import.
                .map(
                  (entry) =>
                    `${JSON.stringify(entry.authored)}: ` +
                    (slotOfCallExportV1(entry.emitted) !== undefined
                      ? `_$ref(${JSON.stringify(slotOfCallExportV1(entry.emitted))}, "call")`
                      : entry.emitted.includes("#")
                        ? `_$ref(${JSON.stringify(entry.emitted)})`
                        : `(typeof ${entry.emitted} === "undefined" ` +
                          `? _$ref(${JSON.stringify(scopeSlot)})({})().${entry.emitted} ` +
                          `: ${entry.emitted})`),
                )
                .join(", ");
              return `  _$namespace(${JSON.stringify(namespace.namespaceId)}, () => Object.freeze({ ${properties} }));`;
            })
            .join("\n")}\n};`;
    const managedClosedPlans = managedQueryReads.map((plan) => ({
      admission: {
        queryId: plan.queryId,
        arguments: plan.contract.arguments,
        result: plan.contract.result,
      },
      options: {
        owner: plan.ownerSlot,
        occurrence: plan.queryUseSiteId,
        ...(plan.delivery === undefined
          ? {}
          : {
              delivery: {
                settlement: plan.delivery.settlement,
                activeLeafRouteIds: plan.delivery.activeLeafRouteIds,
              },
            }),
        target: { queryId: plan.queryId },
      },
    }));
    const managedFactories = managedQueryReads.map(
      (plan, index) => `[${JSON.stringify(plan.queryUseSiteId)}, openers[${index}]]`,
    );
    // The `_$origin` port reaches the merged register only when a chunk
    // actually wrapped a native creation, so a module without signals keeps its
    // exact predecessor bytes. The count, not `signalFacts.origins`, decides:
    // provenance alone wraps a call, and a wrapped call that no roster row
    // addresses still needs the port.
    const signalOriginBindings = chunks.some((chunk) => chunk.signalOriginTags > 0)
      ? (contextBinding: string) => [
          {
            parameter: CLIENT_SIGNAL_ORIGIN_BINDING,
            argument: `${contextBinding}.${CLIENT_SIGNAL_ORIGIN_BINDING}`,
          },
        ]
      : undefined;
    // Likewise the dormant attachment port: only a chunk that kept a host registration needs it.
    const attachmentBindings = chunks.some(
      (chunk) => chunk.attachmentSupport?.anchors.some((row) => row.host !== null) === true,
    )
      ? (contextBinding: string) => [
          {
            parameter: CLIENT_ATTACHMENT_BINDING,
            argument: `${contextBinding}.${CLIENT_ATTACHMENT_BINDING}`,
          },
        ]
      : undefined;
    // Likewise the runtime tracking port: only a chunk that emitted a table needs it.
    const trackingBindings = chunks.some((chunk) => chunk.runtimeTracking === true)
      ? (contextBinding: string) => [
          {
            parameter: CLIENT_TRACKING_BINDING,
            argument: `${contextBinding}.${CLIENT_TRACKING_BINDING}`,
          },
        ]
      : undefined;
    // The generated Helm root receives the runtime's fault port and
    // the library's client-only primitive.
    const rootFaultBindings = chunks.some((chunk) => chunk.slot.endsWith(`#${HELM_ROOT_SLOT_NAME}`))
      ? (contextBinding: string) =>
          [GENERATED_ROOT_FAULT_PORT, GENERATED_ROOT_CLIENT_ONLY].map((parameter) => ({
            parameter,
            argument: `${contextBinding}.${parameter}`,
          }))
      : undefined;
    const layoutKey = JSON.stringify([
      diagnosticSlot,
      libraryUrl,
      droppedNames,
      projectNamespaces,
      managedQueryReads,
      nativeSingleFlightPublication ?? null,
      uiRenderContext,
      pruneUnreferencedImports,
      authoredSourceMaps,
      ownerFactory,
      foreignNames,
    ]);
    const layouts =
      chunks.length === 0 ? undefined : clientEmissionLayoutsOfV1(scans).get(chunks[0]!);
    const retained = layouts?.get(layoutKey);
    const reused =
      retained !== undefined &&
      retained.epoch === clientChunkScanCacheEpochV1() &&
      retained.chunks.length === chunks.length &&
      retained.chunks.every((chunk, index) => chunk === chunks[index]);
    const joined = reused
      ? retained
      : await mergeImports(
          [
            ...prefix,
            ...chunks.map((c) => c.code),
            ...(namespaceChunk === undefined ? [] : [namespaceChunk]),
            // An entirely interpreted image compiles no declaration: its cold module
            // registers nothing and names the NF record only.
            ...(prefix.length === 0 && chunks.length === 0 && namespaceChunk === undefined
              ? [EMPTY_CLIENT_MODULE]
              : []),
          ],
          neededStubs.length === 0 &&
            neededQueryStubs.length === 0 &&
            managedQueryReads.length === 0 &&
            signalOriginBindings === undefined &&
            rootFaultBindings === undefined &&
            !uiRenderContext &&
            attachmentBindings === undefined &&
            trackingBindings === undefined
            ? undefined
            : {
                statements: (contextBinding) => [
                  ...(uiRenderContext
                    ? [`${contextBinding} = _$uiRenderContext(${contextBinding});`]
                    : []),
                  ...neededStubs.flatMap((stub) =>
                    emitAdmittedBindAssignment(stub, contextBinding),
                  ),
                  ...ownedQueryStubs.flatMap((stub) =>
                    emitNativeRouterQueryBindAssignment(stub, contextBinding),
                  ),
                ],
                ...(managedQueryReads.length === 0 &&
                signalOriginBindings === undefined &&
                rootFaultBindings === undefined &&
                attachmentBindings === undefined &&
                trackingBindings === undefined
                  ? {}
                  : {
                      registerBindings: (contextBinding) => [
                        ...(signalOriginBindings?.(contextBinding) ?? []),
                        ...(attachmentBindings?.(contextBinding) ?? []),
                        ...(trackingBindings?.(contextBinding) ?? []),
                        ...(rootFaultBindings?.(contextBinding) ?? []),
                        ...(managedQueryReads.length === 0
                          ? []
                          : [
                              {
                                parameter: MANAGED_QUERY_FACTORIES_BINDING,
                                argument:
                                  `(function (bind) {\n` +
                                  `    if (typeof bind !== "function") throw ${MANAGED_QUERY_BINDER_REFUSAL_LITERAL};\n` +
                                  `    const openers = bind(${JSON.stringify(managedClosedPlans)});\n` +
                                  `    if (!Array.isArray(openers) || openers.length !== ${managedQueryReads.length} || openers.some((open) => typeof open !== "function")) throw ${MANAGED_QUERY_BINDER_REFUSAL_LITERAL};\n` +
                                  `    return Object.freeze(Object.fromEntries([${managedFactories.join(", ")}]))\n` +
                                  `  })(${contextBinding}.${MANAGED_QUERY_READ_BINDER})`,
                              },
                            ]),
                      ],
                    }),
              },
          {
            scans,
            ...(ownerFactory
              ? {
                  ownerScopeChunks: new Set(
                    chunks.flatMap((chunk, index) =>
                      isModuleScopeSlot(chunk.slot) ? [prefix.length + index] : [],
                    ),
                  ),
                }
              : {}),
            sourceMaps: authoredSourceMaps,
            maps: !authoredSourceMaps
              ? undefined
              : [
                  ...prefix.map(() => null),
                  ...chunks.map((chunk) => chunk.map),
                  ...(namespaceChunk === undefined ? [] : [null]),
                ],
            pruneUnreferencedImports,
            // The merged module always ends in a newline, so the publication
            // follows it directly.
            ...(nativeSingleFlightPublication === undefined
              ? {}
              : {
                  trailer: () =>
                    `${nativeSingleFlightPublicationSource(nativeSingleFlightPublication)}\n`,
                }),
            droppedNames,
            foreignNames,
            diagnosticSlot,
          },
        );
    merged = joined.code;
    placements = joined.placements;
    allocated = joined.allocated;
    records = joined.records;
    if (reused) {
      for (const [key, record] of retained.records) scans?.records.set(key, record);
    } else if (chunks.length > 0) {
      const layout: ClientEmissionLayoutV1 = {
        chunks: [...chunks],
        code: joined.code,
        placements: joined.placements,
        allocated: joined.allocated,
        records: joined.records,
        epoch: clientChunkScanCacheEpochV1(),
      };
      const promote = (store: ClientEmissionLayoutsV1) => {
        const next = store.get(chunks[0]!) ?? new Map<string, ClientEmissionLayoutV1>();
        next.set(layoutKey, layout);
        if (next.size > 64) next.delete(next.keys().next().value!);
        store.set(chunks[0]!, next);
      };
      promote(clientEmissionLayoutsOfV1(scans));
      if (scans?.restored !== undefined) {
        const pending = PENDING_CLIENT_EMISSION_LAYOUTS.get(scans) ?? [];
        pending.push(() => promote(CLIENT_EMISSION_LAYOUTS));
        PENDING_CLIENT_EMISSION_LAYOUTS.set(scans, pending);
      }
    }
  } catch (e) {
    if (e instanceof ClientCompileError || e instanceof ClientAnalysisRestoreRejectedError) throw e;
    throw new ClientCompileError(
      diagnosticSlot,
      "imports",
      e instanceof Error ? e.message : String(e),
      e,
    );
  }

  // Keep a selected reader's delta URL sensitive to the scope census even
  // when its authored component source is byte-identical. The comment is
  // added after linking, so it affects the existing content hash without
  // introducing a runtime statement or changing source-map placements.
  const scoped =
    scopeLinkSalt === undefined
      ? merged
      : `${merged}${merged.endsWith("\n") ? "" : "\n"}// scope:${scopeLinkSalt}\n`;
  const bytes =
    syntheticSuffix === ""
      ? scoped
      : `${scoped}${scoped.endsWith("\n") ? "" : "\n"}${syntheticSuffix}`;
  if (!authoredSourceMaps)
    return {
      module: reusePlainModule
        ? await emittedPlainModuleV1(bytes)
        : immutableClientEmissionV1(await emitBytes(bytes, null)),
      records,
    };

  const retainedMaps = CLIENT_EMISSION_MAPS.get(placements);
  const warnings = [
    ...(retainedMaps?.warnings ?? chunks.flatMap((chunk) => chunk.sourceMapWarnings ?? [])),
  ];
  const warn = (warning: ClientSourceMapWarningV1) => {
    if (
      !warnings.some((prior) => JSON.stringify(prior.params) === JSON.stringify(warning.params))
    ) {
      warnings.push(warning);
    }
  };
  const prefixCount = prefix.length;
  const fragments = [];
  for (let i = 0; retainedMaps === undefined && i < chunks.length; i++) {
    const emittedChunk = allocated[i + prefixCount]!;
    const owned = placements.filter((p) => p.chunkIndex === i + prefixCount);
    const fragment = { ...emittedChunk, placements: owned };
    fragments.push(fragment);
  }

  const map = retainedMaps?.map ?? mergeSourceMapFragmentsV1(merged, fragments, warn);
  const mapEntry: ClientEmissionMapV1 = retainedMaps ?? {
    map,
    warnings: [...warnings],
    sourceSlots: map.sources.map(clientEmissionSourceSlotV1),
  };
  if (retainedMaps === undefined) CLIENT_EMISSION_MAPS.set(placements, mapEntry);
  if (sourceOrigins === undefined || projectId === undefined) {
    return {
      module: immutableClientEmissionV1({
        ...(await emitBytes(bytes, map)),
        ...(warnings.length === 0 ? {} : { sourceMapWarnings: warnings }),
      }),
      records,
    };
  }
  // A new revision origin table retains the immutable entries of unchanged owners. Only sources
  // used by this canonical map affect its binding; unrelated edits must not rematerialize deltas.
  // Keep just the latest binding per layout, independently of executable owner authority.
  const bindings = mapEntry.sourceSlots.map((slot) => ({
    slot,
    origin: slot === undefined ? undefined : sourceOrigins.get(slot),
    generated: slot !== undefined && generatedSourceSlots?.has(slot) === true,
  }));
  const latest = mapEntry.latest;
  if (
    latest !== undefined &&
    latest.code === bytes &&
    latest.projectId === projectId &&
    latest.bindings.every(
      (prior, index) =>
        prior.origin === bindings[index]!.origin && prior.generated === bindings[index]!.generated,
    )
  ) {
    return { module: latest.module, records };
  }
  const bound = await bindSourceMapOriginsV1(
    bytes,
    map,
    sourceOrigins,
    projectId,
    undefined,
    generatedSourceSlots,
  );
  for (const warning of bound.warnings) warn(warning);
  const debug = await materializeSourceMapDebugArtifactsV1(projectId, bytes, {
    ...bound,
    warnings,
  });
  const emitted = await emitBytes(debug.code, null);
  const module = immutableClientEmissionV1({
    ...emitted,
    map: debug.map,
    debugArtifacts: debug.debugArtifacts,
    sourceMapWarnings: debug.sourceMapWarnings,
  });
  mapEntry.latest = { code: bytes, projectId, bindings, module };
  return { module, records };
}

/**
 * One canonical static-attribute row per authored element across every chunk.
 *
 * An authored element belongs to exactly one declaration, so two chunks can
 * only name one ref if the linker was handed the same declaration twice.
 * That is a wiring contradiction rather than a bigger project, so it throws.
 */
function mergeAuthoredSiteAttributesV1(
  chunks: readonly ClientCompiledLinkChunkV1[],
): EmitRevisionOutput["authoredSiteAttributes"] {
  const byAddress = new Map<string, EmitRevisionOutput["authoredSiteAttributes"][number]>();
  for (const chunk of chunks) {
    for (const row of chunk.authoredSiteAttributes) {
      const key = JSON.stringify(row.ref);
      const prior = byAddress.get(key);
      if (
        prior !== undefined &&
        (prior.staticAttributes !== row.staticAttributes ||
          prior.contentId !== row.contentId ||
          JSON.stringify(prior.head) !== JSON.stringify(row.head))
      ) {
        throw new ClientCompileError(
          chunk.slot,
          "transform",
          "two chunks disagree on one authored site's static attributes",
        );
      }
      byAddress.set(key, row);
    }
  }
  // Encode each ref once; sorting by those bytes is `compareAuthoredSiteRefs` order.
  return Object.freeze(
    [...byAddress.values()]
      .map((row) => ({ row, bytes: encodeAuthoredSiteRef(row.ref) }))
      .sort((left, right) => compareBytes(left.bytes, right.bytes))
      .map(({ row }) => row),
  );
}

function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const length = Math.min(left.byteLength, right.byteLength);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.byteLength - right.byteLength;
}

/** Linked browser modules and the exact owner set whose chunks produced them. */
const LINKED_CLIENT_COMPOSITIONS = new WeakMap<
  EmittedModule,
  Readonly<{
    owners: ReadonlySet<ClientCompiledOwnerV1>;
    entry: SlotId;
    entryCarrier: SlotId;
    libraryUrl: string;
    authoredSourceMaps: boolean;
    sourceOrigins?: ReadonlyMap<SlotId, ClientSourceOriginsV1>;
    projectId?: string;
    generatedSourceSlots?: ReadonlySet<SlotId>;
  }>
>();

/** Package-private: the owner composition that linked `module`, if this linker produced it. */
export function linkedClientCompositionV1(module: EmittedModule) {
  return LINKED_CLIENT_COMPOSITIONS.get(module);
}

export interface AcceptedClientLinkV1 {
  readonly hash: string;
  /** The project service first checks partition/fact correspondence before accepting the staged link. */
  readonly deferAcceptance?: true;
}

export interface ClientLinkCompositionInputV1 {
  readonly authoredSourceMaps?: boolean;
  readonly restoredScans?: ReadonlyMap<string, unknown>;
  readonly acceptedClient?: AcceptedClientLinkV1;
  readonly owners: readonly ClientCompiledOwnerV1[];
  readonly entry: SlotId;
  /** Authored component reached through a generated executable entry, if any. */
  readonly entryCarrier?: SlotId;
  readonly libraryUrl: string;
  /** The revision being linked supplies debug origins separately from retained compiler owners. */
  readonly sourceOrigins?: ReadonlyMap<SlotId, ClientSourceOriginsV1>;
  readonly projectId?: string;
  readonly generatedSourceSlots?: ReadonlySet<SlotId>;
}

export interface ClientLinkMaterializationV1 {
  readonly module: EmittedModule;
  /** Each registering slot's delta module; empty for an island UI projection's metadata. */
  readonly deltas: ReadonlyMap<SlotId, EmittedModule>;
  /** Every slot a delta module registers, in canonical order, whether or not deltas are linked. */
  readonly registeredSlots: ReadonlySet<SlotId>;
  readonly authoredImportTables: EmitRevisionOutput["authoredImportTables"];
  readonly projectNamespaces: EmitRevisionOutput["projectNamespaces"];
  /** The module-scope slots whose scope declares a class (`classScopesOfV1`). */
  readonly classScopes: readonly SlotId[];
  /** No compiled code can hold a public environment value (`environmentFollowsInPlaceV1`). */
  readonly environmentFollowsInPlace: boolean;
  readonly authoredSiteBindings: EmitRevisionOutput["authoredSiteBindings"];
  readonly authoredSiteAttributes: EmitRevisionOutput["authoredSiteAttributes"];
  readonly signalFacts: EmitRevisionOutput["signalFacts"];
  /**
   * The composition's single-flight publication. Delivery carries it in the revision manifest; the
   * linked whole-root module does not export it.
   */
  readonly singleFlightPublication?: NativeSingleFlightPublicationPlan;
}

const LINKED_CLIENT_SCAN_SESSIONS = new WeakMap<EmittedModule, ClientChunkScanSessionV1>();
const LINKED_CLIENT_SCAN_UNITS = new WeakMap<EmittedModule, Uint8Array>();

/** Only the scans consumed by this materialization, through the compile-unit snapshot mechanism. */
export function clientLinkScanCompileUnitV1(module: EmittedModule): Uint8Array | undefined {
  let unit = LINKED_CLIENT_SCAN_UNITS.get(module);
  if (unit === undefined) {
    const session = LINKED_CLIENT_SCAN_SESSIONS.get(module);
    if (session === undefined) return undefined;
    unit = encodeClientChunkScanUnitV1(session.records.values());
    LINKED_CLIENT_SCAN_UNITS.set(module, unit);
  }
  return unit;
}

/**
 * Bind the complete served module to independently loaded accepted history.
 * Restore trusts the saved pure producer results for other link contexts;
 * producer correctness and delta parity are covered by equivalence tests.
 */
export function acceptClientLinkedModuleV1(module: EmittedModule, expectedHash: string): void {
  const session = LINKED_CLIENT_SCAN_SESSIONS.get(module);
  if (module.hash !== expectedHash) {
    if (session?.restored !== undefined) {
      throw new ClientAnalysisRestoreRejectedError(
        "restored scans linked a different accepted client module",
      );
    }
    throw new TypeError("cold link differs from the accepted client module");
  }
  if (session?.restored !== undefined) acceptRestoredClientScanSessionV1(session);
}

/**
 * Admit a restored session's scans and layouts into the process caches, once the modules its
 * links made are proven the accepted ones.
 */
export function acceptRestoredClientScanSessionV1(session: ClientChunkScanSessionV1): void {
  promoteClientChunkScansV1(session);
  for (const promote of PENDING_CLIENT_EMISSION_LAYOUTS.get(session) ?? []) promote();
  PENDING_CLIENT_EMISSION_LAYOUTS.delete(session);
}

/** Complete materializations by the module they linked. */
const LINKED_CLIENT_MATERIALIZATIONS = new WeakMap<EmittedModule, ClientLinkMaterializationV1>();

/**
 * The materialization that linked `module`, when it linked exactly `input`.
 * Linking is a deterministic function of the authenticated owners, entry,
 * carrier and library URL, so an owner built from a link (a cold emit) reuses
 * it instead of linking the same composition again. Source origins and generated
 * slots reach only source maps: without them the link ignores both.
 */
export function retainedClientLinkMaterializationV1(
  module: EmittedModule,
  input: ClientLinkCompositionInputV1,
): ClientLinkMaterializationV1 | undefined {
  const linked = LINKED_CLIENT_COMPOSITIONS.get(module);
  const materialized = LINKED_CLIENT_MATERIALIZATIONS.get(module);
  if (linked === undefined || materialized === undefined) return undefined;
  const owners = new Set(input.owners);
  if (
    linked.authoredSourceMaps !== (input.authoredSourceMaps === true) ||
    linked.entry !== input.entry ||
    linked.entryCarrier !== (input.entryCarrier ?? input.entry) ||
    linked.libraryUrl !== input.libraryUrl ||
    (linked.authoredSourceMaps &&
      input.sourceOrigins !== undefined &&
      linked.sourceOrigins !== input.sourceOrigins) ||
    (input.projectId !== undefined && linked.projectId !== input.projectId) ||
    (linked.authoredSourceMaps &&
      input.generatedSourceSlots !== undefined &&
      linked.generatedSourceSlots !== input.generatedSourceSlots) ||
    owners.size !== linked.owners.size ||
    [...owners].some((owner) => !linked.owners.has(owner))
  )
    return undefined;
  return materialized;
}

/** Deterministically flatten authenticated current owner chunks into the served module. */
export async function materializeClientLinkCompositionV1(
  input: ClientLinkCompositionInputV1,
): Promise<ClientLinkMaterializationV1> {
  const result = await materializeRestorableClientLinkV1(input);
  if (result.module === undefined) throw new TypeError("client link lacks its emitted module");
  return { ...result, module: result.module };
}

/** A link that consumes restored scans rejects the restore on any failure, so recovery links cold. */
async function materializeRestorableClientLinkV1(
  input: ClientLinkCompositionInputV1,
  island = false,
): ReturnType<typeof materializeClientLinkCompositionCoreV1> {
  try {
    return await materializeClientLinkCompositionCoreV1(input, island);
  } catch (cause) {
    if (input.acceptedClient !== undefined && input.restoredScans !== undefined) {
      if (cause instanceof ClientAnalysisRestoreRejectedError) throw cause;
      throw new ClientAnalysisRestoreRejectedError(
        "restored scans could not link the accepted client module",
        { cause },
      );
    }
    throw cause;
  }
}

/**
 * Publication metadata of an island UI projection, without linking a module: its browser module
 * is the projected selection, and a UI projection publishes no delta modules.
 */
export async function materializeClientIslandLinkMetadataV1(
  input: ClientLinkCompositionInputV1,
): Promise<Omit<ClientLinkMaterializationV1, "module">> {
  return materializeClientLinkCompositionCoreV1(input, true);
}

async function materializeClientLinkCompositionCoreV1(
  input: ClientLinkCompositionInputV1,
  /** An island UI projection links neither the whole module nor delta modules. */
  island = false,
): Promise<Omit<ClientLinkMaterializationV1, "module"> & { readonly module?: EmittedModule }> {
  if (input.owners.some((owner) => !isAuthenticClientCompiledOwnerV1(owner))) {
    throw new TypeError("client link materialization requires authenticated compiled owners");
  }
  const scans = clientChunkScanSessionV1(
    input.acceptedClient === undefined ? undefined : input.restoredScans,
  );
  const owners = [...input.owners].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  );
  const sourceOrigins =
    input.authoredSourceMaps !== true
      ? undefined
      : (input.sourceOrigins ??
        new Map(
          owners.flatMap((owner) => [
            ...(CLIENT_COMPILED_OWNER_COMPILE_INPUTS.get(owner)?.compileInput.sourceOrigins ?? []),
          ]),
        ));
  const projectId =
    input.projectId ?? CLIENT_COMPILED_OWNER_COMPILE_INPUTS.get(owners[0]!)?.compileInput.projectId;
  const generatedSourceSlots =
    input.authoredSourceMaps !== true
      ? undefined
      : (input.generatedSourceSlots ??
        new Set(
          owners.flatMap((owner) => [
            ...(CLIENT_COMPILED_OWNER_COMPILE_INPUTS.get(owner)?.compileInput
              .generatedSourceSlots ?? []),
          ]),
        ));
  const composition = composeClientOwnerLinkInputsV1(
    owners.map((owner) => {
      const link = CLIENT_COMPILED_OWNER_LINK_INPUTS.get(owner);
      if (link === undefined) {
        throw new TypeError("client link materialization lacks retained compiler inputs");
      }
      return link;
    }),
    input.entry,
  );
  const { chunks, projectNamespaces } = composition;
  const scopeSources = owners
    .flatMap((owner) => CLIENT_COMPILED_OWNER_LINK_INPUTS.get(owner)!.scopeSources)
    .sort(([left], [right]) => canonicalBytewiseCompare(left, right));
  const scopeReads = owners.flatMap(
    (owner) => CLIENT_COMPILED_OWNER_LINK_INPUTS.get(owner)!.scopeReads,
  );
  const scopeLinkSalts = scopeLinkSaltsV1(scopeSources, scopeReads);
  const chunkBySlot = new Map(chunks.map((chunk) => [chunk.slot, chunk]));
  const authoredSiteBindings: EmitRevisionOutput["authoredSiteBindings"][number][] = [];
  let bindingBudget = 4096;
  const patternsOf = (
    node: NonNullable<(typeof chunks)[number]["siteTree"]>[number],
  ): readonly CurrentClientRuntimeLinkV1[] => {
    if (node.kind === "site") return [{ kind: "site", site: node.siteId }];
    if (node.kind === "show")
      return [
        { kind: "show", site: node.siteId, branch: true },
        { kind: "show", site: node.siteId, branch: false },
      ];
    return [
      { kind: node.kind, site: node.siteId },
      { kind: "site", site: node.siteId },
    ];
  };
  const childBase = (
    base: CurrentClientRuntimePathV1,
    node: NonNullable<(typeof chunks)[number]["siteTree"]>[number],
    role: NonNullable<(typeof chunks)[number]["siteTree"]>[number]["edgeRole"],
  ): CurrentClientRuntimePathV1 => {
    if (node.kind === "site") return Object.freeze([...base, { kind: "site", site: node.siteId }]);
    if (role === "unlinked" || role === "root") return base;
    if (node.kind === "show") {
      return Object.freeze([
        ...base,
        { kind: "show", site: node.siteId, branch: role === "children" },
      ]);
    }
    return Object.freeze([
      ...base,
      role === "fallback"
        ? { kind: "site", site: node.siteId }
        : { kind: node.kind, site: node.siteId },
    ]);
  };
  const walkDeclaration = (
    slot: SlotId,
    base: CurrentClientRuntimePathV1,
    stack: readonly SlotId[],
  ): void => {
    if (stack.includes(slot))
      throw new ClientCompileError(slot, "transform", "authored runtime path is recursive");
    const chunk = chunkBySlot.get(slot);
    if (chunk?.siteTree === undefined) return;
    const tokenBySite = new Map(chunk.authoredSiteBindings.map((row) => [row.siteId, row]));
    const walkNode = (
      node: NonNullable<typeof chunk.siteTree>[number],
      nodeBase: CurrentClientRuntimePathV1,
    ): void => {
      bindingBudget -= 1;
      if (bindingBudget < 0)
        throw new ClientCompileError(
          slot,
          "transform",
          "authored runtime paths exceed the walk bound",
        );
      const token = tokenBySite.get(node.siteId);
      if (token === undefined)
        throw new ClientCompileError(
          slot,
          "transform",
          "emitted site lacks canonical authored binding",
        );
      for (const pattern of patternsOf(node)) {
        authoredSiteBindings.push(
          Object.freeze({
            ref: token.ref,
            contentId: token.contentId,
            head: token.head,
            declarationSlot: slot,
            runtimePath: Object.freeze([...nodeBase, pattern]),
            declarationBase: base,
          }),
        );
      }
      for (const child of node.children) walkNode(child, childBase(nodeBase, node, child.edgeRole));
      if (node.targetSlot !== undefined) {
        walkDeclaration(
          node.targetSlot,
          node.kind === "site"
            ? Object.freeze([...nodeBase, { kind: "site", site: node.siteId }])
            : nodeBase,
          [...stack, slot],
        );
      }
    };
    for (const node of chunk.siteTree) walkNode(node, base);
  };
  // A synthesized native Router entry has no authored sites of its own. Its
  // selected authored component is the root of the runtime site graph, while
  // `entry` remains the executable router slot used by boot.
  walkDeclaration(input.entryCarrier ?? input.entry, Object.freeze([]), Object.freeze([]));
  const { droppedNames, managedQueryReads } = composition;
  if (!island) workCount("client-executor.client-whole-link.linked");
  const emitted = island
    ? undefined
    : await emitCompiledChunks(
        composition.emissionChunks,
        input.entry,
        input.libraryUrl,
        droppedNames,
        projectNamespaces,
        managedQueryReads,
        undefined,
        undefined,
        false,
        false,
        scans,
        sourceOrigins,
        projectId,
        generatedSourceSlots,
        "",
        input.authoredSourceMaps === true,
      );
  if (emitted !== undefined)
    LINKED_CLIENT_COMPOSITIONS.set(
      emitted.module,
      Object.freeze({
        owners: new Set(owners),
        authoredSourceMaps: input.authoredSourceMaps === true,
        entry: input.entry,
        entryCarrier: input.entryCarrier ?? input.entry,
        libraryUrl: input.libraryUrl,
        sourceOrigins: input.sourceOrigins,
        projectId: input.projectId,
        generatedSourceSlots: input.generatedSourceSlots,
      }),
    );
  // Lexical preludes remain in cold emission and owner authority. A delta
  // must register its addressed slot, which those preludes do not do.
  // Issue every executable delta before awaiting any, then take them in
  // canonical slot order, so the first failure in that order throws.
  // Each delta reads its own owner's dropped names and its own slot's query reads, in list order.
  const dropsByOwner = new Map<string, (typeof droppedNames)[number][]>();
  for (const drop of droppedNames) {
    const rows = dropsByOwner.get(drop.from) ?? [];
    rows.push(drop);
    dropsByOwner.set(drop.from, rows);
  }
  const readsBySlot = new Map<SlotId, (typeof managedQueryReads)[number][]>();
  for (const plan of managedQueryReads) {
    const rows = readsBySlot.get(plan.ownerSlot) ?? [];
    rows.push(plan);
    readsBySlot.set(plan.ownerSlot, rows);
  }
  const registering = [...chunks]
    .filter((chunk) => chunk.registersSlot !== false)
    .sort((left, right) => canonicalBytewiseCompare(left.slot, right.slot));
  const deltaReplies = (island ? [] : registering).map((chunk) => {
    const reply = emitCompiledChunks(
      [chunk],
      chunk.slot,
      input.libraryUrl,
      dropsByOwner.get(chunk.ownerPath) ?? [],
      [],
      readsBySlot.get(chunk.slot) ?? [],
      undefined,
      scopeLinkSalts.get(chunk.slot),
      false,
      false,
      scans,
      sourceOrigins,
      projectId,
      generatedSourceSlots,
      "",
      input.authoredSourceMaps === true,
      false,
      foreignDefinedNamesV1([chunk], chunks),
      true,
    );
    reply.catch(() => undefined);
    return [chunk.slot, reply] as const;
  });
  const deltas = new Map<SlotId, EmittedModule>();
  for (const [slot, reply] of deltaReplies) deltas.set(slot, (await reply).module);
  const materialized = Object.freeze({
    ...(emitted === undefined ? {} : emitted),
    deltas,
    registeredSlots: new Set(registering.map((chunk) => chunk.slot)),
    authoredSiteBindings: Object.freeze(authoredSiteBindings),
    authoredSiteAttributes: mergeAuthoredSiteAttributesV1(chunks),
    signalFacts: mergeEmittedSignalFactsV1(chunks.map((chunk) => chunk.signalFacts)),
    authoredImportTables: Object.freeze(
      owners.flatMap((owner) => CLIENT_COMPILED_OWNER_LINK_INPUTS.get(owner)!.authoredImportTables),
    ),
    projectNamespaces: Object.freeze(projectNamespaces),
    classScopes: Object.freeze(
      owners
        .flatMap((owner) => CLIENT_COMPILED_OWNER_LINK_INPUTS.get(owner)!.classScopes)
        .sort(canonicalBytewiseCompare),
    ),
    environmentFollowsInPlace: environmentFollowsInPlaceV1(chunks, scopeReads),
    ...(composition.publication === undefined
      ? {}
      : { singleFlightPublication: composition.publication }),
  });
  if (emitted !== undefined) {
    LINKED_CLIENT_MATERIALIZATIONS.set(emitted.module, { ...materialized, module: emitted.module });
    LINKED_CLIENT_SCAN_SESSIONS.set(emitted.module, scans);
    if (input.acceptedClient !== undefined && input.acceptedClient.deferAcceptance !== true) {
      acceptClientLinkedModuleV1(emitted.module, input.acceptedClient.hash);
    }
  }
  return materialized;
}

export async function emitRevision(
  input: EmitRevisionInput,
  library: EmittedModule,
  buildEcosystemBundle: EcosystemBundleBuilder,
  ecosystemOverride?: EmittedModule,
  restored?: ClientCompileJobRestoreV1,
  acceptedClient?: AcceptedClientLinkV1,
  control?: ClientEmissionControlV1,
): Promise<EmitRevisionOutput> {
  const result = await emitRevisionCoreV1(
    input,
    library,
    buildEcosystemBundle,
    ecosystemOverride,
    restored,
    acceptedClient,
    false,
    control,
  );
  if (result.cold === undefined) throw new TypeError("complete emission lacks its module");
  return { ...result, cold: result.cold };
}
export async function emitRevisionUnlinked(
  input: EmitRevisionInput,
  library: EmittedModule,
  buildEcosystemBundle: EcosystemBundleBuilder,
  ecosystemOverride?: EmittedModule,
  restored?: ClientCompileJobRestoreV1,
  control?: ClientEmissionControlV1,
): Promise<Omit<EmitRevisionOutput, "cold">> {
  return emitRevisionCoreV1(
    input,
    library,
    buildEcosystemBundle,
    ecosystemOverride,
    restored,
    undefined,
    true,
    control,
  );
}

async function emitRevisionCoreV1(
  input: EmitRevisionInput,
  library: EmittedModule,
  buildEcosystemBundle: EcosystemBundleBuilder,
  ecosystemOverride?: EmittedModule,
  restored?: ClientCompileJobRestoreV1,
  acceptedClient?: AcceptedClientLinkV1,
  island = false,
  control?: ClientEmissionControlV1,
): Promise<Omit<EmitRevisionOutput, "cold"> & { readonly cold?: EmittedModule }> {
  const compiled = await compileRevisionChunks(
    input,
    library,
    buildEcosystemBundle,
    ecosystemOverride,
    undefined,
    restored,
    control,
  );
  const chunksByPath = new Map<string, CompiledDeclarationChunk[]>();
  for (const chunk of compiled.chunks) {
    const path = chunk.ownerPath;
    const rows = chunksByPath.get(path) ?? [];
    rows.push(chunk);
    chunksByPath.set(path, rows);
  }
  const linkOwners = [...chunksByPath]
    .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
    .map(([path, chunks]) => {
      const compileInput = clientClaimPartitionInputAtPathV1(input, path);
      if (compileInput === undefined) {
        throw new ClientCompileError(
          chunks[0]!.slot,
          "transform",
          `client claim partition ${JSON.stringify(path)} lacks retained compiler input`,
        );
      }
      return compiledClientOwnerV1({
        path,
        chunks,
        revision: input,
        compileInput,
        authoredImportTables: compiled.authoredImportTables.filter(
          (table) => table.importer === path,
        ),
        compileJobs: compiled.compileJobs,
      });
    });
  // The NF record, prepared once now that the served library modules are known.
  const interpreted = input.interpretedClient?.prepare(
    installedLibraryIdOf(
      compiled.library,
      compiled.ecosystem,
      installedForeignSpecifiers(input),
      input.barrels,
    ),
  );
  const emitted = await materializeRestorableClientLinkV1(
    {
      owners: linkOwners,
      authoredSourceMaps: input.authoredSourceMaps,
      entry: input.entry,
      ...(input.entryCarrier === undefined ? {} : { entryCarrier: input.entryCarrier }),
      libraryUrl: compiled.library.url,
      sourceOrigins: input.sourceOrigins,
      projectId: input.projectId,
      generatedSourceSlots: input.generatedSourceSlots,
      ...(acceptedClient === undefined ? {} : { acceptedClient, restoredScans: restored?.scans }),
    },
    island,
  );
  const result = {
    ...(emitted.module === undefined ? {} : { cold: emitted.module }),
    ...(interpreted === undefined ? {} : { interpreted }),
    linkOwners: Object.freeze(linkOwners),
    library: compiled.library,
    ecosystem: compiled.ecosystem,
    sites: compiled.sites,
    authoredSiteBindings: emitted.authoredSiteBindings,
    authoredSiteAttributes: emitted.authoredSiteAttributes,
    signalFacts: emitted.signalFacts,
    ecosystemTouched: [...input.foreignSpecifiers].sort(),
    dynamicModules: compiled.dynamicModules,
    authoredImportTables: compiled.authoredImportTables,
    projectNamespaces: Object.freeze([...(input.projectNamespaces ?? [])]),
    keyedCallbacksClosed: revisionKeyedCallbacksAreClosed(compiled.siteObservations),
    ...(input.managedRouterActions === undefined
      ? {}
      : { managedRouterActionEmission: input.managedRouterActions.emission }),
    ...(input.nativeRouterTree === undefined
      ? {}
      : { nativeRouterTreeEmission: input.nativeRouterTree }),
    ...(input.nativeActiveKeyDelivery === undefined
      ? {}
      : { nativeActiveKeyDeliveryEmission: input.nativeActiveKeyDelivery }),
    ...(input.nativeSingleFlightPublication === undefined
      ? {}
      : { nativeSingleFlightPublicationEmission: input.nativeSingleFlightPublication }),
    ...(input.attachmentHooks === true
      ? { attachmentSupport: clientAttachmentSupportV1(linkOwners) }
      : {}),
  };
  return result;
}

/** Compile and emit one retained source-owner partition exactly once. */
export async function emitClaimPartition(
  input: EmitRevisionInput,
  sourceOwnerPath: string,
  library: EmittedModule,
  buildEcosystemBundle: EcosystemBundleBuilder,
  ecosystemOverride?: EmittedModule,
  observe?: (operation: "compile" | "emit", path: string) => void,
): Promise<import("./contracts").ClientCompiledOwnerEmissionV1> {
  const paths = new Set(input.declarations.map(ownerPathOfDecl));
  if (!paths.has(sourceOwnerPath)) {
    throw new ClientCompileError(
      input.entry,
      "transform",
      "client claim partition input omitted its current source owner",
    );
  }
  observe?.("compile", sourceOwnerPath);
  const compiled = await compileRevisionChunks(
    input,
    library,
    buildEcosystemBundle,
    ecosystemOverride,
  );
  observe?.("emit", sourceOwnerPath);
  const chunksByPath = new Map<string, CompiledDeclarationChunk[]>();
  for (const chunk of compiled.chunks) {
    const rows = chunksByPath.get(chunk.ownerPath) ?? [];
    rows.push(chunk);
    chunksByPath.set(chunk.ownerPath, rows);
  }
  const owners = [...chunksByPath]
    .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
    .map(([path, chunks]) =>
      compiledClientOwnerV1({
        path,
        chunks,
        revision: input,
        compileInput: clientClaimPartitionInputAtPathV1(input, path) ?? input,
        authoredImportTables: compiled.authoredImportTables.filter(
          (table) => table.importer === path,
        ),
        compileJobs: compiled.compileJobs,
      }),
    );
  return Object.freeze({
    owners: Object.freeze(owners),
    entry: input.entry,
    entryPath: (input.entryCarrier ?? input.entry).slice(
      0,
      (input.entryCarrier ?? input.entry).lastIndexOf("#"),
    ),
    ecosystem: compiled.ecosystem,
    dynamicModules: compiled.dynamicModules,
  });
}
