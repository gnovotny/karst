import { workCount, workEnd, workStart } from "@karst/crypto/work";
import { uiClientSelectionV1 } from "./ui-plan-emission";
import type { PreparedUiPlacementV1 } from "./ui-placement-projection";
import {
  libraryBindingFromBytes,
  libraryLinkLimitsFromBytes,
  libraryLinkRootUrls,
} from "@karst/atlas";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId, uvarint } from "@karst/crypto";
/** Authority-narrow client revision implementation used by project Session composition. */
import type { ServerAnalysisFrameV1 } from "./server-analysis-retention.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "./project-revision-codecs.js";
import {
  canonicalBytewiseCompare,
  fileRouteClientProjectV1,
  nativeRouteAuthoredRouterSlotV1,
  nativeRouteProjectionV1,
  unitEnvironmentReadNamesV1,
  type NativeFactsViewV1,
  type NormFile,
  type NormProject,
  type ProjectSource,
} from "@karst/nf-transform";
import {
  uniformHostExecutorsV1,
  type AdmissionConfigurationV1,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import {
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  runtimeSignalPlanV1,
  decodeCurrentClientApplicationPlanV1,
  decodeCertifiedSourceTargetV1,
  encodeCurrentClientApplicationPlanV1,
  encodeCertifiedSourceTargetV1,
  moduleScopeSlot,
  type AdmittedNativeSolidDataOperationsArtifact,
  type AuthoredSiteRoster,
  type AuthoredSiteBatchRowsV1,
  type AuthoredSiteOperationPairV1,
  type CatalogSourceCorrespondenceV1,
  type CertifiedSourceTargetV1,
  type CurrentClientApplicationPlanV1,
  type InterpreterDeclarationBreakV1,
  type NativeSingleFlightPublicationPlan,
  type NfRecordId,
  type PatchManifest,
  type ReleaseImageId,
  type RevisionManifest,
  type RuntimeSignalPlanV1,
  type SlotId,
} from "@karst/atlas";
import {
  analyzeSignalContinuityFacts,
  type SignalContinuityDefinitionFacts,
} from "@karst/nf-effects";
import {
  planApplicationClient,
  attachNativeUiServerUnitsV1,
  composeNativeUiEmissionV1,
  startNativeUiServerLinkV1,
  hasNativeUiServerUnitV1,
  nativeUiServerCompileUnitV1,
  nativeUiServerLinkScanUnitV1,
  nativeUiIslandLinkScanUnitV1,
  emitClientClaimAuthorityArtifactV1,
  emitClaimPartition,
  emitRevision,
  emitRevisionUnlinked,
  ClientCompileError,
  claimPartitionNativeInputsTextV1,
  claimPartitionNativeInputsV1,
  clientClaimPartitionInputForCurrentFileV1,
  clientCompiledProjectV1,
  clientCompiledOwnerCompileUnitV1,
  clientLinkScanCompileUnitV1,
  acceptClientLinkedModuleV1,
  clientInputForRevision,
  isAuthenticClientCompiledOwnerV1,
  isInterpretedClientStubDeclarationV1,
  materializeClientLinkCompositionV1,
  materializeClientIslandLinkMetadataV1,
  retainedClientLinkMaterializationV1,
  type AdmittedServerReferences,
  type ClientCompileJobRestoreV1,
  type ClientCompiledOwnerEmissionV1,
  type ClientRestoreGuardV1,
  type ClientCompiledOwnerV1,
  type ClientUiBrowserEmissionV1,
  type NativeUiServerEmissionV1,
  type ClientLinkCompositionAuthorityV1,
  type ClientOwnerCompilationFactsV1,
  type ClaimPartitionNativeInputsV1,
  type EcosystemBundleBuilder,
  type EcosystemCandidateIdentityV1,
  type EmitRevisionInput,
  type EmitRevisionOutput,
  type EmittedModule,
  type ClientSourceOriginsV1,
  type ClientSourceMapWarningV1,
  type ClientDebugArtifactV1,
  type NativeRouterActionEmissionProjectionInput,
  type NativeRouterActionProjectionInput,
  type NativeRouterQueryCensusInput,
  type NativeRouterTreeProjectionInput,
  resolveClientEntry,
  rebindClientSourceOriginsV1,
  clientAttachmentSupportV1,
  clientEnvironmentNamesV1,
  libraryLinkTableV1,
  retainVerifiedEmittedModuleV1,
  verifiedEmittedModuleBytesV1,
  interpretedClientTransportOfLaneInputV1,
  interpretedClientTransportV1,
  type ClientModulePlansV1,
  type InterpretedClientContributionsV1,
  type InstalledLibraryIdOf,
  type InterpretedClientTransportV1,
} from "@karst/client-compiler/session-compile";
import {
  SOURCE_ONLY_LIBRARY_SPECIFIERS,
  sourceOnlyRequestedEcosystemSpecifiers,
} from "@karst/client-compiler/source-only";

import {
  admitNativeSolidDataCompileWitness,
  admitNativeSolidDataCompileWitnessCorrespondenceV1,
  deepFrozenV1,
  deriveNativeRouterQueryCensus,
  nativeQueryRecordBindingIdV1,
  type NativeQueryServerReferenceAuthority,
  type NativeSolidDataCompileWitness,
} from "./native-router-query-census";
import {
  deriveNativeRouterActionCensus,
  type RouterActionEmissionProjection,
} from "./native-router-action-census";
import type { NativeDataEvidenceV1 } from "./native-owner-evidence";
import type { ServerOperationArtifactRow } from "./server-operation-derive";
import {
  deriveNativeRouterConstructionClosure,
  deriveNativeRouterTreeFromWitness,
  nativeRouterWitnessOwnerKindV1,
  queryReferenceEmissionPlans,
  type NativeRouterQueryReferenceEmissionPlan,
} from "./native-router-tree";
import { assembleNativeSolidDataOperations } from "./native-solid-data-artifact";
import {
  CanonicalReader,
  concatBytes,
  immutableByteRecord,
  lengthPrefixedBytes,
  lengthPrefixedText,
  sameBytes,
} from "./project-preparation-codec-internal.js";

/** The published image's identity. The assembler reads `imageId` off it; it never recomputes one. */
export interface PublishedClientImage {
  readonly imageId: ReleaseImageId;
}

/** Package-private evidence retained from the successful client emitter invocation. */
export interface ClientRevisionClaimOwnerV1 {
  readonly manifest: ClientRevisionClaimManifestV1;
  readonly entry: SlotId;
  readonly entryPath: string;
  readonly sourcePaths: readonly string[];
  readonly sourceModules: readonly {
    readonly path: string;
    readonly moduleId: string;
  }[];
  readonly serverPins?: {
    readonly programId: string;
    readonly activationId: string;
  };
  readonly admittedServerReferences?: AdmittedServerReferences;
  readonly nativeSolidDataProjection?: NativeSolidDataCompileWitness;
  readonly nativeRouterActions?: NativeRouterActionProjectionInput;
  readonly artifact: ClientLinkCompositionAuthorityV1;
  readonly artifactAuthorityId: `b3:${string}`;
  readonly runtime: EmittedModule;
  readonly publishedModule?: EmittedModule;
  readonly ecosystem?: {
    readonly identity: EcosystemCandidateIdentityV1;
    readonly module: EmittedModule;
    readonly library: EmittedModule;
  };
}

export interface ClientRevisionClaimManifestV1 {
  readonly revision: 1;
  readonly artifactAuthorityId: `b3:${string}`;
  readonly bytes: Uint8Array;
  readonly authorityId: `b3:${string}`;
}

/**
 * Post-accept successor to the compiler's pre-accept V1 claim. The V1 bytes are
 * retained in this canonical preimage, then bound once to the accepted source
 * target and its exact current-executor application plan.
 */
export interface ClientRevisionClaimManifestV2 {
  readonly revision: 2;
  /** Source-independent link recipe already authenticated by the V1 preimage. */
  readonly compilerExecutionId: `b3:${string}`;
  readonly preacceptAuthorityId: `b3:${string}`;
  readonly preaccept: ClientRevisionClaimManifestV1;
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly applicationPlan: CurrentClientApplicationPlanV1;
  readonly bytes: Uint8Array;
  readonly authorityId: `b3:${string}`;
}

type ClientRevisionClaimTransitionValueV1<T> =
  | Readonly<{ readonly kind: "unchanged" }>
  | Readonly<{ readonly kind: "current"; readonly value: T }>;

export interface ClientRevisionSourceMapUpdateV1 {
  readonly path: string;
  readonly sourceOrigins: ReadonlyMap<SlotId, ClientSourceOriginsV1>;
  readonly generatedSourceSlots?: ReadonlySet<SlotId>;
}

export interface ClientRevisionClaimTransitionMetadataV1 {
  /** Debug binding follows current source bytes, independently of executable partitions. */
  readonly sourceMaps?: ClientRevisionClaimTransitionValueV1<
    readonly ClientRevisionSourceMapUpdateV1[]
  >;
  readonly server: ClientRevisionClaimTransitionValueV1<
    Readonly<{
      serverPins?: ClientRevisionClaimOwnerV1["serverPins"];
      admittedServerReferences?: AdmittedServerReferences;
    }>
  >;
  readonly native: ClientRevisionClaimTransitionValueV1<
    Readonly<{
      nativeSolidDataProjection?: NativeSolidDataCompileWitness;
      nativeRouterActions?: NativeRouterActionProjectionInput;
    }>
  >;
  readonly ecosystem: ClientRevisionClaimTransitionValueV1<
    ClientRevisionClaimOwnerV1["ecosystem"] | undefined
  >;
  readonly compiler: ClientRevisionClaimTransitionValueV1<
    Readonly<{
      authenticatedModules?: CompileRevisionInput["authenticatedModules"];
    }>
  >;
  /**
   * The successor's client NF record: it replaces the
   * predecessor's in the linked module. `prepared` absent: no module is interpreted on the
   * client. Absent or unchanged, the predecessor's record carries over.
   */
  readonly interpreted?: ClientRevisionClaimTransitionValueV1<
    Readonly<{
      prepared?: PreparedNfRecord;
      transition?: ClientInterpretedTransitionV1;
    }>
  >;
}

const CLIENT_REVISION_CLAIM_OWNERS = new WeakMap<object, ClientRevisionClaimOwnerV1>();
const AUTHENTIC_CLIENT_REVISION_CLAIM_OWNERS = new WeakSet<ClientRevisionClaimOwnerV1>();
const AUTHENTIC_CLIENT_EMITTED_MODULES = new WeakSet<EmittedModule>();
const OWNED_CLIENT_EMITTED_MODULES = new WeakMap<EmittedModule, EmittedModule>();
const OWNED_CLIENT_DEBUG_ARTIFACTS = new WeakMap<ClientDebugArtifactV1, ClientDebugArtifactV1>();
const OWNED_CLIENT_DEBUG_BYTES = new WeakMap<Uint8Array, Map<string, ClientDebugArtifactV1>>();
const CLIENT_SOURCE_MAP_BINDINGS = new WeakMap<
  ClientRevisionClaimOwnerV1,
  Readonly<{
    authoredSourceMaps: boolean;
    projectId: string;
    sourceOrigins: ReadonlyMap<SlotId, ClientSourceOriginsV1>;
    generatedSourceSlots: ReadonlySet<SlotId>;
  }>
>();
const CLIENT_UI_BROWSER_MODULES = new WeakMap<
  ClientRevisionClaimOwnerV1,
  readonly EmittedModule[]
>();
/** The owner's latest UI composition, whose island link scans (if it linked one) the snapshot stores. */
const CLIENT_UI_ISLAND_BROWSERS = new WeakMap<
  ClientRevisionClaimOwnerV1,
  ClientUiBrowserEmissionV1
>();
const CLIENT_REVISION_ENTRY_CARRIERS = new WeakMap<ClientRevisionClaimOwnerV1, SlotId>();
/** The compiler's linked module of this owner, whose materialization it retains. */
const CLIENT_REVISION_LINKED_MODULES = new WeakMap<ClientRevisionClaimOwnerV1, EmittedModule>();
const CLIENT_REVISION_ACCEPTED_HASHES = new WeakMap<ClientRevisionClaimOwnerV1, string>();
/** The accepted served module a restart link with restored scans must reproduce. */
const CLIENT_REVISION_ACCEPTED_MODULE_HASHES = new WeakMap<ClientRevisionClaimOwnerV1, string>();

/** Recovery calls this after the partition authority matches accepted history. */
export function acceptClientRevisionAcceptedModuleV1(owner: ClientRevisionClaimOwnerV1): void {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("accepted module verification requires authenticated compiler output");
  }
  const hash = CLIENT_REVISION_ACCEPTED_HASHES.get(owner);
  if (hash === undefined) return;
  if (owner.artifactAuthorityId !== hash) {
    throw new TypeError("restored client compiler authority differs from accepted history");
  }
  const moduleHash = CLIENT_REVISION_ACCEPTED_MODULE_HASHES.get(owner);
  if (moduleHash === undefined) return;
  const module = CLIENT_REVISION_LINKED_MODULES.get(owner);
  if (module === undefined) throw new TypeError("accepted client owner lacks its linked module");
  acceptClientLinkedModuleV1(module, moduleHash);
}

interface ClientArtifactPartitionLeafV1 {
  readonly kind: "leaf";
  readonly route: string;
  readonly path: string;
  readonly moduleId: `b3:${string}`;
  readonly module: ClientCompiledOwnerV1;
  readonly authoredSource: boolean;
  readonly partitionId: `b3:${string}`;
  readonly root: `b3:${string}`;
  readonly metadataRoot: `b3:${string}`;
  readonly size: 1;
}

interface ClientArtifactPartitionBranchV1 {
  readonly kind: "branch";
  readonly children: readonly (ClientArtifactPartitionNodeV1 | undefined)[];
  readonly root: `b3:${string}`;
  readonly metadataRoot: `b3:${string}`;
  readonly size: number;
}

type ClientArtifactPartitionNodeV1 =
  | ClientArtifactPartitionLeafV1
  | ClientArtifactPartitionBranchV1;

interface ClientArtifactPartitionStateV1 {
  readonly root?: ClientArtifactPartitionNodeV1;
}

const CLIENT_ARTIFACT_PARTITIONS = new WeakMap<
  ClientRevisionClaimOwnerV1,
  ClientArtifactPartitionStateV1
>();

interface ClientSourceIdentityLeafV1 {
  readonly kind: "leaf";
  readonly route: string;
  readonly path: string;
  readonly moduleId: `b3:${string}`;
  readonly root: `b3:${string}`;
  readonly size: 1;
}

interface ClientSourceIdentityBranchV1 {
  readonly kind: "branch";
  readonly children: readonly (ClientSourceIdentityNodeV1 | undefined)[];
  readonly root: `b3:${string}`;
  readonly size: number;
}

type ClientSourceIdentityNodeV1 = ClientSourceIdentityLeafV1 | ClientSourceIdentityBranchV1;

interface ClientSourceIdentityStateV1 {
  readonly root?: ClientSourceIdentityNodeV1;
}

// Executable partitions omit server/entity-only modules. This separate private
// index retains every compiler-observed authored NF identity for exact warm
// correspondence without enumerating the project on an addressed lookup.
const CLIENT_SOURCE_IDENTITIES = new WeakMap<
  ClientRevisionClaimOwnerV1,
  ClientSourceIdentityStateV1
>();
const CLIENT_ECOSYSTEM_SPECIFIERS = new WeakMap<ClientRevisionClaimOwnerV1, ReadonlySet<string>>();
const CLIENT_REQUESTED_ECOSYSTEM_SPECIFIERS = new WeakMap<
  ClientRevisionClaimOwnerV1,
  readonly string[]
>();
const CLIENT_COMPILED_OWNER_EMISSIONS = new WeakMap<
  ClientCompiledOwnerV1 | ClientGeneratedOwnersEmissionV1,
  Readonly<{
    emission: ClientCompiledOwnerEmissionV1;
    entryCarrier: SlotId;
    removedGeneratedPaths: readonly string[];
    updatesGeneratedOwners: boolean;
    updatesEntry: boolean;
    sourceOrigins: ReadonlyMap<SlotId, ClientSourceOriginsV1>;
    generatedSourceSlots: ReadonlySet<SlotId>;
    /** The key a carrier's preparation read (`clientClaimPartitionCarrierKeyV1`). */
    carrierKey?: ClientClaimPartitionCarrierKeyV1;
  }>
>();
const CLIENT_GENERATED_OWNER_PATHS = new WeakMap<ClientRevisionClaimOwnerV1, ReadonlySet<string>>();
/**
 * Each client owner's carrier keys by path: the key of the carrier whose emission produced its
 * current leaf and generated owners. Set when such an emission enters the owner; a transition
 * carries a key for a path it does not replace and drops every key when another emission replaces
 * the generated owners. A complete pass stores its carrier's key as a thunk, derived when an
 * attempt edit first reads it (`deferClientRevisionCarrierPartitionKeyV1`); the read stores the
 * derived key in its place on the reading pass's predecessor.
 */
export type StoredCarrierKeyV1 =
  | ClientClaimPartitionCarrierKeyV1
  | (() => Promise<ClientClaimPartitionCarrierKeyV1 | undefined>);
const CLIENT_CARRIER_PARTITION_KEYS = new WeakMap<
  ClientRevisionClaimOwnerV1,
  ReadonlyMap<string, StoredCarrierKeyV1>
>();

/**
 * What a carrier's claim partition reads (carrier partition reuse, H1): `native` hashes its native
 * inputs (`claimPartitionNativeInputsV1`), `rows` the other keyed rows. Equal keys mean an equal
 * lane input, so equal emitted partitions.
 */
export interface ClientClaimPartitionCarrierKeyV1 {
  readonly native: string;
  readonly rows: string;
}

/**
 * Package-private: the key stored for `path` on `owner`, when its carrier may be retained; a
 * function while a complete pass's key is not yet derived.
 */
export function clientRevisionCarrierPartitionKeyV1(
  owner: ClientRevisionClaimOwnerV1,
  path: string,
): StoredCarrierKeyV1 | undefined {
  return CLIENT_CARRIER_PARTITION_KEYS.get(owner)?.get(path);
}
const CLIENT_CLAIM_COMPILE_CONTEXT = new WeakMap<
  ClientRevisionClaimOwnerV1,
  Readonly<{
    projectId: string;
    compilerBase: Pick<
      EmitRevisionInput,
      | "projectId"
      | "authenticatedModules"
      | "authoredSourceMaps"
      | "attachmentHooks"
      | "runtimeTracking"
      | "barrels"
    >;
    /** The complete compile wrapped its entry in the generated Helm root. */
    helmRoot: boolean;
    preferredModule?: string;
    /** The admission configuration's `routing` the complete compile read; a change recompiles completely. */
    routing: RoutingConfigurationV1 | undefined;
    authenticatedModules?: CompileRevisionInput["authenticatedModules"];
    clientEcosystemBuilder?: EcosystemBundleBuilder;
    ecosystemOverride?: EmittedModule;
  }>
>();

/**
 * The client NF record (units and record) the compile that created this owner
 * prepared once, cold, from its exact lane input. Absent when no module is interpreted.
 */
const CLIENT_APPLICATION_CLIENTS = new WeakMap<ClientRevisionClaimOwnerV1, PreparedNfRecord>();
/** The accepted transition into the owner's record, when its compile named a predecessor. */
const CLIENT_APPLICATION_TRANSITIONS = new WeakMap<
  ClientRevisionClaimOwnerV1,
  ClientInterpretedTransitionV1
>();

/**
 * Authored-state evidence of one accepted interpreted successor: the predecessor's NF
 * record and the authoring transition's breaks and catalog evidence. The issuer derives the
 * record-keyed correspondence from it; without it every interpreted state primitive resets.
 */
export interface ClientInterpretedTransitionV1 {
  readonly predecessor: NfRecordId;
  readonly breaks: readonly InterpreterDeclarationBreakV1[];
  readonly catalog?: Pick<CatalogSourceCorrespondenceV1, "catalogPairs" | "catalogResets">;
  /** Rows the transition's NF operations kept (`AuthoredSiteOperationPairV1`). */
  readonly sitePairs?: readonly AuthoredSiteOperationPairV1[];
  /** Rows the transition's NF operations removed or made (`authoredSiteBatchRowsV1`). */
  readonly batchRows?: AuthoredSiteBatchRowsV1;
}

/** The accepted transition into `owner`'s interpreted record, if its compile carried one. */
export function clientRevisionApplicationTransitionV1(
  owner: ClientRevisionClaimOwnerV1,
): ClientInterpretedTransitionV1 | undefined {
  return isAuthenticClientRevisionClaimOwnerV1(owner)
    ? CLIENT_APPLICATION_TRANSITIONS.get(owner)
    : undefined;
}

/**
 * Installed binding identities in `owner`'s image: the runtime library hash for Solid
 * core, and each requested ecosystem library's own identity, as in cold emission, with the
 * compile's barrel table and each held root's export limit (`libraryLinkTableV1`, read once per link). Adding an
 * unrelated ecosystem import changes delivery bytes without changing existing library bindings.
 */
export function clientRevisionInstalledLibraryIdOfV1(
  owner: ClientRevisionClaimOwnerV1,
  /** A successor's grown link (`clientRevisionGrownLinkV1`), read in place of `owner`'s. */
  grown?: ClientRevisionEcosystemV1,
): InstalledLibraryIdOf {
  const ecosystem = grown?.module ?? clientRevisionLibraryLinkV1(owner)?.module;
  const served = new Set(
    grown?.identity.sortedRequestedSpecifiers ??
      (ecosystem === undefined ? [] : (CLIENT_REQUESTED_ECOSYSTEM_SPECIFIERS.get(owner) ?? [])),
  );
  const core = new Set(SOURCE_ONLY_LIBRARY_SPECIFIERS);
  const table = ecosystem === undefined ? undefined : libraryLinkTableV1(ecosystem);
  const ids = table?.ids ?? {};
  const limits = table?.heldRootExports;
  const barrels = CLIENT_CLAIM_COMPILE_CONTEXT.get(owner)?.compilerBase.barrels;
  return Object.assign(
    (specifier: string) =>
      core.has(specifier) ? owner.runtime.hash : served.has(specifier) ? ids[specifier] : undefined,
    {
      exportsOf: (specifier: string) =>
        served.has(specifier) ? limits?.get(specifier) : undefined,
      ...(barrels === undefined
        ? {}
        : { barrelOf: (specifier: string, name: string) => barrels.get(specifier)?.get(name) }),
    },
  );
}

/** A client owner's library link with its candidate identity and base runtime library. */
export type ClientRevisionEcosystemV1 = NonNullable<ClientRevisionClaimOwnerV1["ecosystem"]>;

/**
 * Whether `grown` serves every root `before` serves at the same URL with the same export limit:
 * retained chunks import each root by the URL their link served and were checked against its
 * limit. False when either link has no root table (its chunks then name the link itself).
 */
function linkKeepsRootsV1(before: Uint8Array, grown: Uint8Array): boolean {
  const roots = libraryLinkRootUrls(before);
  const grownRoots = libraryLinkRootUrls(grown);
  if (roots === undefined || grownRoots === undefined) return false;
  const limits = libraryLinkLimitsFromBytes(before);
  const grownLimits = libraryLinkLimitsFromBytes(grown);
  for (const [specifier, url] of roots) {
    if (grownRoots.get(specifier) !== url) return false;
    const limit = limits.get(url);
    const grownLimit = grownLimits.get(url);
    if (limit === undefined || grownLimit === undefined) {
      if (limit !== grownLimit) return false;
    } else if (limit.size !== grownLimit.size || [...limit].some((name) => !grownLimit.has(name)))
      return false;
  }
  return true;
}

/**
 * The library link of `owner`'s roster grown to `specifiers` (its requested roster with the added
 * roots, sorted as `sourceOnlyRequestedEcosystemSpecifiers` sorts), built by the owner's compile
 * ecosystem builder from the specifiers and base runtime a complete emission passes for that
 * roster, with the builder's candidate identity. Retained chunks bind each specifier's root URL
 * from the link's root table (`libraryLinkRootUrls`). Undefined, so the edit takes the complete
 * pass, when the compile retained no builder that names candidate identities, when the builder
 * refuses the roster (cold reports a server-analysis refusal first), or when the grown link does
 * not keep every root of `owner`'s at its URL and export limit (`linkKeepsRootsV1`).
 */
export async function clientRevisionGrownLinkV1(
  owner: ClientRevisionClaimOwnerV1,
  specifiers: readonly string[],
): Promise<ClientRevisionEcosystemV1 | undefined> {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("a grown library link requires authenticated compiler output");
  }
  const builder = CLIENT_CLAIM_COMPILE_CONTEXT.get(owner)?.clientEcosystemBuilder;
  const before = owner.ecosystem?.module;
  if (builder?.candidateFor === undefined || before === undefined) return undefined;
  const options = Object.freeze({
    specifiers,
    dev: false,
    libraryUrl: owner.runtime.url,
    libraryHash: owner.runtime.hash,
  });
  let built: EmittedModule;
  try {
    built = await builder(options);
  } catch {
    return undefined;
  }
  const identity = builder.candidateFor(options, built);
  const module = frozenAuthenticEmittedModule(built);
  if (module !== undefined && !linkKeepsRootsV1(before.bytes, module.bytes)) return undefined;
  if (
    identity === undefined ||
    module === undefined ||
    identity.ecosystemModuleHash !== module.hash ||
    identity.baseClientLibraryHash !== owner.runtime.hash ||
    identity.sortedRequestedSpecifiers.length !== specifiers.length ||
    identity.sortedRequestedSpecifiers.some((specifier, at) => specifier !== specifiers[at])
  ) {
    throw new ClientCompileError(
      "<ecosystem>",
      "transpile",
      "persisted ecosystem candidate does not match the exact compiler request",
    );
  }
  return Object.freeze({
    identity: Object.freeze({
      ...identity,
      sortedRequestedSpecifiers: Object.freeze([...identity.sortedRequestedSpecifiers]),
    }),
    module,
    library: owner.runtime,
  });
}

/**
 * The library link an authentic owner's installed library ids resolve through, with its closure
 * (the partition and extension modules it loads) from the compile's ecosystem builder; `closure`
 * is absent when the compile retained no builder that derives it. Undefined: no link.
 */
export function clientRevisionLibraryLinkV1(owner: ClientRevisionClaimOwnerV1):
  | Readonly<{
      module: EmittedModule;
      closure?: () => Promise<readonly EmittedModule[]>;
    }>
  | undefined {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("installed library identity requires authenticated compiler output");
  }
  const context = CLIENT_CLAIM_COMPILE_CONTEXT.get(owner);
  const module = owner.ecosystem?.module ?? context?.ecosystemOverride;
  if (module === undefined) return undefined;
  const libraryModulesOf = context?.clientEcosystemBuilder?.libraryModulesOf;
  return Object.freeze(
    libraryModulesOf === undefined
      ? { module }
      : { module, closure: () => libraryModulesOf(module) },
  );
}

/** The retained NF record of an authentic owner, or undefined when it has none. */
export function clientRevisionApplicationClientV1(
  owner: ClientRevisionClaimOwnerV1,
): PreparedNfRecord | undefined {
  return isAuthenticClientRevisionClaimOwnerV1(owner)
    ? CLIENT_APPLICATION_CLIENTS.get(owner)
    : undefined;
}

const CLIENT_REVISION_PUBLICATION_OWNERS = new WeakMap<
  ClientRevisionPublicationOwnerV1,
  ClientRevisionClaimOwnerV1
>();

/**
 * One materialization per authenticated owner. Delivery materializes the
 * accepted predecessor again on the next edit; the owner and its partition
 * inputs are immutable, so the retained publication is the exact result.
 *
 * The work is reported exactly once. When the materializing call had no
 * observer (UI plan composition during preparation), its events are held and
 * replayed to the first later observer, so delivery still reports the work.
 */
const MATERIALIZED_CLIENT_REVISION_PUBLICATIONS = new WeakMap<
  ClientRevisionClaimOwnerV1,
  {
    readonly publication: Promise<ClientRevisionPublicationOwnerV1>;
    unobserved: ClientRevisionMaterializationEventV1[] | null;
  }
>();

/**
 * Receiver single-shot facts per client declaration slot.
 *
 * The client compiler reads printed declaration text, not NF, so it cannot run
 * `@karst/nf-effects` itself. The project service holds the exact NF that produced each
 * executable partition: the whole normalized project at a cold compile, and the
 * one changed `NormFile` at each warm partition compile. Facts are therefore
 * derived here, attached to the compiled owner, and carried forward by the same
 * bounded transition that carries partitions. A slot with no entry is unproved.
 */
type ClientReceiverContinuityFactsV1 = ReadonlyMap<SlotId, SignalContinuityDefinitionFacts>;
const CLIENT_RECEIVER_CONTINUITY_FACTS = new WeakMap<
  ClientRevisionClaimOwnerV1,
  ClientReceiverContinuityFactsV1
>();
const CLIENT_COMPILED_OWNER_RECEIVER_FACTS = new WeakMap<
  ClientCompiledOwnerV1,
  ClientReceiverContinuityFactsV1
>();

/** Fails closed: unproved means "not read once". */
function clientReceiverContinuityFactsV1(
  files: readonly NormFile[],
): ClientReceiverContinuityFactsV1 {
  const rows = new Map<SlotId, SignalContinuityDefinitionFacts>();
  for (const file of files) {
    for (const [localName, facts] of Object.entries(analyzeSignalContinuityFacts(file.nf))) {
      rows.set(
        `${file.path}#${localName}`,
        Object.freeze({
          childrenReadOnce: facts.childrenReadOnce === true,
        }),
      );
    }
  }
  return rows;
}

function clientSlotModulePath(slot: SlotId): string {
  const cut = slot.lastIndexOf("#");
  return cut <= 0 ? slot : slot.slice(0, cut);
}
function clientPartitionRoute(path: string): string {
  return hashCanonicalId(
    "b3:",
    concatBytes([
      lengthPrefixedText("client-artifact-partition-route-v1"),
      lengthPrefixedText(path),
    ]),
  ).slice(3);
}

function clientSourceIdentityRoute(path: string): string {
  return hashCanonicalId(
    "b3:",
    concatBytes([lengthPrefixedText("client-source-identity-route-v1"), lengthPrefixedText(path)]),
  ).slice(3);
}

function clientSourceIdentityLeaf(input: {
  readonly path: string;
  readonly moduleId: `b3:${string}`;
  readonly route?: string;
}): ClientSourceIdentityLeafV1 {
  return Object.freeze({
    ...input,
    kind: "leaf" as const,
    route: input.route ?? clientSourceIdentityRoute(input.path),
    root: hashCanonicalId(
      "b3:",
      concatBytes([
        lengthPrefixedText("client-source-identity-leaf-v1"),
        lengthPrefixedText(input.path),
        lengthPrefixedText(input.moduleId),
      ]),
    ),
    size: 1 as const,
  });
}

function clientSourceIdentityChild(
  node: ClientSourceIdentityNodeV1 | undefined,
  slot: number,
  depth: number,
): ClientSourceIdentityNodeV1 | undefined {
  if (node === undefined) return undefined;
  return node.kind === "branch"
    ? node.children[slot]
    : Number.parseInt(node.route[depth]!, 16) === slot
      ? node
      : undefined;
}

function clientSourceIdentityBranch(
  children: readonly (ClientSourceIdentityNodeV1 | undefined)[],
): ClientSourceIdentityNodeV1 | undefined {
  const present = children.filter((node): node is ClientSourceIdentityNodeV1 => node !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1 && present[0]!.kind === "leaf") return present[0];
  return Object.freeze({
    kind: "branch" as const,
    children: Object.freeze(children),
    root: hashCanonicalId(
      "b3:",
      concatBytes([
        lengthPrefixedText("client-source-identity-branch-v1"),
        ...children.map((node) => lengthPrefixedText(node?.root ?? "")),
      ]),
    ),
    size: present.reduce((sum, node) => sum + node.size, 0),
  });
}

function buildClientSourceIdentities(
  rows: readonly { readonly path: string; readonly moduleId: `b3:${string}` }[],
): ClientSourceIdentityNodeV1 | undefined {
  const leaves = rows.map((row) => clientSourceIdentityLeaf(row));
  const build = (
    candidates: readonly ClientSourceIdentityLeafV1[],
    depth: number,
  ): ClientSourceIdentityNodeV1 | undefined => {
    if (candidates.length === 0) return undefined;
    if (candidates.length === 1) return candidates[0];
    if (depth === candidates[0]!.route.length) {
      throw new TypeError("client source identity path hash collision");
    }
    const groups = Array.from({ length: 16 }, (): ClientSourceIdentityLeafV1[] => []);
    for (const candidate of candidates) {
      groups[Number.parseInt(candidate.route[depth]!, 16)]!.push(candidate);
    }
    return clientSourceIdentityBranch(groups.map((group) => build(group, depth + 1)));
  };
  return build(leaves, 0);
}

function replaceClientSourceIdentity(
  node: ClientSourceIdentityNodeV1 | undefined,
  path: string,
  moduleId: `b3:${string}` | null,
  observe?: (operation: "read" | "write", path: string) => void,
): ClientSourceIdentityNodeV1 | undefined {
  const route = clientSourceIdentityRoute(path);
  const visit = (
    current: ClientSourceIdentityNodeV1 | undefined,
    depth: number,
  ): ClientSourceIdentityNodeV1 | undefined => {
    if (current === undefined) {
      if (moduleId === null) return undefined;
      observe?.("write", path);
      return clientSourceIdentityLeaf({ path, route, moduleId });
    }
    if (current.kind === "leaf") {
      observe?.("read", current.path);
      if (current.path === path) {
        if (moduleId === null) return undefined;
        if (current.moduleId === moduleId) return current;
        observe?.("write", path);
        return clientSourceIdentityLeaf({ path, route, moduleId });
      }
      if (moduleId === null) return current;
      if (depth === route.length) {
        throw new TypeError("client source identity path hash collision");
      }
    }
    const slot = Number.parseInt(route[depth]!, 16);
    const children = Array.from({ length: 16 }, (_, index) =>
      clientSourceIdentityChild(current, index, depth),
    );
    const before = children[slot];
    children[slot] = visit(before, depth + 1);
    if (children[slot] === before) return current;
    observe?.("write", path);
    return clientSourceIdentityBranch(children);
  };
  return visit(node, 0);
}

function clientSourceIdentityRows(
  root: ClientSourceIdentityNodeV1 | undefined,
): readonly { readonly path: string; readonly moduleId: string }[] {
  const rows: { path: string; moduleId: string }[] = [];
  const visit = (node: ClientSourceIdentityNodeV1 | undefined): void => {
    if (node === undefined) return;
    if (node.kind === "leaf") {
      rows.push({ path: node.path, moduleId: node.moduleId });
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return Object.freeze(
    rows
      .sort((left, right) => canonicalBytewiseCompare(left.path, right.path))
      .map((row) => Object.freeze(row)),
  );
}

function clientRevisionMetadataRootV1(
  partitionRoot: ClientArtifactPartitionNodeV1 | undefined,
  sourceRoot: ClientSourceIdentityNodeV1 | undefined,
): `b3:${string}` {
  return hashCanonicalId(
    "b3:",
    concatBytes([
      lengthPrefixedText("client-revision-metadata-root-v1"),
      lengthPrefixedText(partitionRoot?.metadataRoot ?? ""),
      lengthPrefixedText(sourceRoot?.root ?? ""),
    ]),
  );
}

function clientPartitionLeaf(input: {
  readonly path: string;
  readonly moduleId: `b3:${string}`;
  readonly module: ClientCompiledOwnerV1;
  readonly partitionId: `b3:${string}`;
  readonly authoredSource: boolean;
  readonly route?: string;
}): ClientArtifactPartitionLeafV1 {
  return Object.freeze({
    ...input,
    kind: "leaf" as const,
    route: input.route ?? clientPartitionRoute(input.path),
    root: hashCanonicalId(
      "b3:",
      concatBytes([
        lengthPrefixedText("client-artifact-partition-leaf-v1"),
        lengthPrefixedText(input.path),
        lengthPrefixedText(input.partitionId),
      ]),
    ),
    metadataRoot: hashCanonicalId(
      "b3:",
      concatBytes([
        lengthPrefixedText("client-artifact-partition-metadata-leaf-v1"),
        lengthPrefixedText(input.path),
        lengthPrefixedText(input.moduleId),
        lengthPrefixedText(input.authoredSource ? "authored" : "generated"),
      ]),
    ),
    size: 1 as const,
  });
}

function clientPartitionChild(
  node: ClientArtifactPartitionNodeV1 | undefined,
  slot: number,
  depth: number,
): ClientArtifactPartitionNodeV1 | undefined {
  if (node === undefined) return undefined;
  return node.kind === "branch"
    ? node.children[slot]
    : Number.parseInt(node.route[depth]!, 16) === slot
      ? node
      : undefined;
}

function clientPartitionBranch(
  children: readonly (ClientArtifactPartitionNodeV1 | undefined)[],
): ClientArtifactPartitionNodeV1 | undefined {
  const present = children.filter(
    (node): node is ClientArtifactPartitionNodeV1 => node !== undefined,
  );
  if (present.length === 0) return undefined;
  if (present.length === 1 && present[0]!.kind === "leaf") return present[0];
  return Object.freeze({
    kind: "branch" as const,
    children: Object.freeze(children),
    root: hashCanonicalId(
      "b3:",
      concatBytes([
        lengthPrefixedText("client-artifact-partition-branch-v1"),
        ...children.map((node) => lengthPrefixedText(node?.root ?? "")),
      ]),
    ),
    metadataRoot: hashCanonicalId(
      "b3:",
      concatBytes([
        lengthPrefixedText("client-artifact-partition-metadata-branch-v1"),
        ...children.map((node) => lengthPrefixedText(node?.metadataRoot ?? "")),
      ]),
    ),
    size: present.reduce((sum, node) => sum + node.size, 0),
  });
}

function buildClientPartitions(
  rows: readonly {
    readonly path: string;
    readonly moduleId: `b3:${string}`;
    readonly module: ClientCompiledOwnerV1;
    readonly authoredSource: boolean;
  }[],
): ClientArtifactPartitionNodeV1 | undefined {
  const leaves = rows.map((row) =>
    clientPartitionLeaf({
      ...row,
      partitionId: row.module.authorityId,
    }),
  );
  const build = (
    candidates: readonly ClientArtifactPartitionLeafV1[],
    depth: number,
  ): ClientArtifactPartitionNodeV1 | undefined => {
    if (candidates.length === 0) return undefined;
    if (candidates.length === 1) return candidates[0];
    if (depth === candidates[0]!.route.length) {
      throw new TypeError("client artifact partition path hash collision");
    }
    const groups = Array.from({ length: 16 }, (): ClientArtifactPartitionLeafV1[] => []);
    for (const candidate of candidates) {
      groups[Number.parseInt(candidate.route[depth]!, 16)]!.push(candidate);
    }
    return clientPartitionBranch(groups.map((group) => build(group, depth + 1)));
  };
  return build(leaves, 0);
}

function replaceClientPartition(
  node: ClientArtifactPartitionNodeV1 | undefined,
  path: string,
  replacement: Readonly<{
    readonly moduleId: `b3:${string}`;
    readonly module: ClientCompiledOwnerV1;
    readonly authoredSource: boolean;
  }> | null,
  observe?: (operation: "read" | "write", path: string) => void,
): ClientArtifactPartitionNodeV1 | undefined {
  const route = clientPartitionRoute(path);
  const visit = (
    current: ClientArtifactPartitionNodeV1 | undefined,
    depth: number,
  ): ClientArtifactPartitionNodeV1 | undefined => {
    if (current === undefined) {
      if (replacement === null) return undefined;
      observe?.("write", path);
      return clientPartitionLeaf({
        path,
        route,
        ...replacement,
        partitionId: replacement.module.authorityId,
      });
    }
    if (current.kind === "leaf") {
      observe?.("read", current.path);
      if (current.path === path) {
        if (replacement === null) return undefined;
        const partitionId = replacement.module.authorityId;
        if (
          current.partitionId === partitionId &&
          current.moduleId === replacement.moduleId &&
          current.module === replacement.module
        )
          return current;
        observe?.("write", path);
        return clientPartitionLeaf({ path, route, ...replacement, partitionId });
      }
      if (replacement === null) return current;
      if (depth === route.length) {
        throw new TypeError("client artifact partition path hash collision");
      }
    }
    const slot = Number.parseInt(route[depth]!, 16);
    const children = Array.from({ length: 16 }, (_, index) =>
      clientPartitionChild(current, index, depth),
    );
    const before = children[slot];
    children[slot] = visit(before, depth + 1);
    if (children[slot] === before) return current;
    observe?.("write", path);
    return clientPartitionBranch(children);
  };
  return visit(node, 0);
}

function clientClaimArtifactV1(
  root: `b3:${string}` | undefined,
  entry: SlotId,
  runtime: EmittedModule,
  ecosystem?: ClientRevisionClaimOwnerV1["ecosystem"],
  interpretedRecordId?: string,
): ClientLinkCompositionAuthorityV1 {
  return emitClientClaimAuthorityArtifactV1({
    partitionRoot: root ?? null,
    entry,
    runtimeHash: runtime.hash,
    ecosystemHash: ecosystem?.module.hash ?? null,
    interpretedRecordId,
  });
}

export function clientRevisionClaimManifestV1(input: {
  readonly artifactAuthorityId: `b3:${string}`;
  readonly entry: SlotId;
  readonly entryPath: string;
  readonly metadataRoot: `b3:${string}` | null;
}): ClientRevisionClaimManifestV1 {
  const canonicalB3 = new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u");
  if (
    !canonicalB3.test(input.artifactAuthorityId) ||
    input.entry.length === 0 ||
    input.entryPath.length === 0 ||
    (input.metadataRoot !== null && !canonicalB3.test(input.metadataRoot))
  ) {
    throw new TypeError("client revision pre-accept claim fields are invalid");
  }
  const bytes = concatBytes([
    lengthPrefixedText("client-revision-claim-manifest-v1"),
    uvarint(1),
    lengthPrefixedText(input.artifactAuthorityId),
    lengthPrefixedText(input.entry),
    lengthPrefixedText(input.entryPath),
    lengthPrefixedText(input.metadataRoot ?? ""),
  ]);
  return Object.freeze({
    revision: 1 as const,
    artifactAuthorityId: input.artifactAuthorityId,
    get bytes() {
      return Uint8Array.from(bytes);
    },
    authorityId: hashCanonicalId("b3:", bytes),
  });
}

function decodeClientRevisionClaimManifestV1(
  bytesValue: Uint8Array,
): ClientRevisionClaimManifestV1 {
  if (!(bytesValue instanceof Uint8Array)) {
    throw new TypeError("client revision pre-accept claim manifest must be Uint8Array");
  }
  const bytes = Uint8Array.from(bytesValue);
  const reader = new CanonicalReader(bytes, "client revision pre-accept claim manifest");
  if (reader.readText("domain") !== "client-revision-claim-manifest-v1") {
    throw new TypeError("client revision pre-accept claim manifest domain is invalid");
  }
  if (reader.readUvarint("revision", 1) !== 1) {
    throw new TypeError("client revision pre-accept claim manifest must use revision 1");
  }
  const admitted = clientRevisionClaimManifestV1({
    artifactAuthorityId: reader.readText("artifactAuthorityId") as `b3:${string}`,
    entry: reader.readText("entry") as SlotId,
    entryPath: reader.readText("entryPath"),
    metadataRoot: (() => {
      const value = reader.readText("metadataRoot");
      return value === "" ? null : (value as `b3:${string}`);
    })(),
  });
  reader.finish();
  if (!sameBytes(admitted.bytes, bytes)) {
    throw new TypeError("client revision pre-accept claim manifest bytes are noncanonical");
  }
  return admitted;
}

/** Canonically bind a pre-accept compiler claim to its accepted source identity. */
export function clientRevisionClaimManifestV2(input: {
  readonly preaccept: Pick<ClientRevisionClaimManifestV1, "revision" | "bytes" | "authorityId">;
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly applicationPlan: CurrentClientApplicationPlanV1;
}): ClientRevisionClaimManifestV2 {
  const preaccept = decodeClientRevisionClaimManifestV1(input.preaccept.bytes);
  if (input.preaccept.revision !== 1 || preaccept.authorityId !== input.preaccept.authorityId) {
    throw new TypeError("client revision pre-accept claim differs from its authority identity");
  }
  const sourceTarget = certifiedSourceTargetV1(input.sourceTarget);
  const applicationPlan = currentClientApplicationPlanV1(input.applicationPlan);
  if (
    !sameBytes(
      encodeCertifiedSourceTargetV1(applicationPlan.sourceTarget),
      encodeCertifiedSourceTargetV1(sourceTarget),
    )
  ) {
    throw new TypeError("client revision claim application plan names a different source target");
  }
  const preacceptBytes = preaccept.bytes;
  const bytes = concatBytes([
    lengthPrefixedText("client-revision-claim-manifest-v2"),
    uvarint(2),
    lengthPrefixedText(preaccept.authorityId),
    lengthPrefixedBytes(preacceptBytes),
    lengthPrefixedBytes(encodeCertifiedSourceTargetV1(sourceTarget)),
    lengthPrefixedBytes(encodeCurrentClientApplicationPlanV1(applicationPlan)),
  ]);
  return immutableByteRecord(
    {
      revision: 2 as const,
      compilerExecutionId: preaccept.artifactAuthorityId,
      preacceptAuthorityId: preaccept.authorityId,
      preaccept,
      sourceTarget,
      applicationPlan,
      authorityId: hashCanonicalId("b3:", bytes),
    },
    bytes,
  );
}

/** Admit only the V2 canonical claim domain; V1 remains an in-memory pre-accept value. */
export function decodeClientRevisionClaimManifestV2(
  bytesValue: Uint8Array,
): ClientRevisionClaimManifestV2 {
  if (!(bytesValue instanceof Uint8Array)) {
    throw new TypeError("client revision claim manifest must be Uint8Array");
  }
  const bytes = Uint8Array.from(bytesValue);
  const reader = new CanonicalReader(bytes, "client revision claim manifest");
  if (reader.readText("domain") !== "client-revision-claim-manifest-v2") {
    throw new TypeError("client revision claim manifest domain is invalid");
  }
  if (reader.readUvarint("revision", 2) !== 2) {
    throw new TypeError("client revision claim manifest must use revision 2");
  }
  const preacceptAuthorityId = reader.readText("preacceptAuthorityId") as `b3:${string}`;
  const preacceptBytes = reader.readBytes("preacceptBytes");
  const sourceTarget = decodeCertifiedSourceTargetV1(reader.readBytes("sourceTarget"));
  const applicationPlan = decodeCurrentClientApplicationPlanV1(reader.readBytes("applicationPlan"));
  reader.finish();
  const admitted = clientRevisionClaimManifestV2({
    preaccept: Object.freeze({
      revision: 1 as const,
      get bytes() {
        return Uint8Array.from(preacceptBytes);
      },
      authorityId: preacceptAuthorityId,
    }),
    sourceTarget,
    applicationPlan,
  });
  if (!sameBytes(admitted.bytes, bytes)) {
    throw new TypeError("client revision claim manifest bytes are noncanonical");
  }
  return admitted;
}

// Shared source descriptors must not retain the containing module's bytes/map context.
function ownedClientDebugArtifact(
  kind: ClientDebugArtifactV1["kind"],
  url: string,
  hash: string,
  debugBytes: Uint8Array,
): ClientDebugArtifactV1 {
  return Object.freeze({
    kind,
    url,
    hash,
    get bytes() {
      return Uint8Array.from(debugBytes);
    },
  });
}

function frozenAuthenticEmittedModule(value: EmittedModule): EmittedModule | undefined {
  if (AUTHENTIC_CLIENT_EMITTED_MODULES.has(value)) return value;
  const retained = OWNED_CLIENT_EMITTED_MODULES.get(value);
  if (retained !== undefined) return retained;
  const hash = value.hash;
  // A registered module's private bytes, which its issuer hashed to `hash`, are shared.
  // Any other module is copied, then the copy is hashed.
  const verified = verifiedEmittedModuleBytesV1(value);
  const bytes = verified ?? Uint8Array.from(value.bytes);
  if (verified === undefined && hashCanonicalId("b3:", bytes) !== hash) return undefined;
  const map = Uint8Array.from(value.map);
  const debugArtifacts: ClientDebugArtifactV1[] = [];
  for (const artifact of value.debugArtifacts ?? []) {
    let owned = OWNED_CLIENT_DEBUG_ARTIFACTS.get(artifact);
    if (owned === undefined) {
      // Different declaration modules share the exact source snapshot's byte carrier.
      const inputBytes = artifact.bytes;
      const key = JSON.stringify([artifact.kind, artifact.url, artifact.hash]);
      let byDescriptor = OWNED_CLIENT_DEBUG_BYTES.get(inputBytes);
      owned = byDescriptor?.get(key);
      if (owned === undefined) {
        const debugBytes = Uint8Array.from(inputBytes);
        if (hashCanonicalId("b3:", debugBytes) !== artifact.hash) return undefined;
        owned = ownedClientDebugArtifact(artifact.kind, artifact.url, artifact.hash, debugBytes);
        if (byDescriptor === undefined)
          OWNED_CLIENT_DEBUG_BYTES.set(inputBytes, (byDescriptor = new Map()));
        byDescriptor.set(key, owned);
      }
      OWNED_CLIENT_DEBUG_ARTIFACTS.set(artifact, owned);
    }
    debugArtifacts.push(owned);
  }
  const sourceMapWarnings = value.sourceMapWarnings?.map((warning) => {
    const params = Object.freeze({ ...warning.params });
    return Object.freeze({
      ...warning,
      params,
      repair: Object.freeze({ id: warning.repair.id, params }),
    });
  });
  const owned = Object.freeze({
    hash,
    url: value.url,
    get bytes() {
      return Uint8Array.from(bytes);
    },
    get map() {
      return Uint8Array.from(map);
    },
    ...(value.debugArtifacts === undefined
      ? {}
      : { debugArtifacts: Object.freeze(debugArtifacts) }),
    ...(sourceMapWarnings === undefined
      ? {}
      : { sourceMapWarnings: Object.freeze(sourceMapWarnings) }),
  });
  AUTHENTIC_CLIENT_EMITTED_MODULES.add(owned);
  retainVerifiedEmittedModuleV1(owned, bytes);
  OWNED_CLIENT_EMITTED_MODULES.set(value, owned);
  return owned;
}

function requireAuthenticEmittedModule(value: EmittedModule): EmittedModule {
  const owned = frozenAuthenticEmittedModule(value);
  if (owned === undefined)
    throw new TypeError("client emission bytes differ from their content identity");
  return owned;
}

/** Rebind unchanged canonical declarations from one changed, authenticated source file. */
export function clientRevisionSourceMapUpdateV1(
  owner: ClientRevisionClaimOwnerV1,
  file: NormFile,
): ClientRevisionSourceMapUpdateV1 {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("client source mapping requires authenticated compiler output");
  }
  const origins = rebindClientSourceOriginsV1(
    file,
    CLIENT_SOURCE_MAP_BINDINGS.get(owner)?.sourceOrigins ?? new Map(),
  );
  return Object.freeze({ path: file.path, sourceOrigins: origins });
}

/** Evidence for exact immutable module bytes already verified by the client compiler owner. */
export function isAuthenticClientEmittedModuleV1(value: EmittedModule): boolean {
  return AUTHENTIC_CLIENT_EMITTED_MODULES.has(value);
}

/** Returns evidence only for the exact manifest object produced by this compiler invocation. */
export function clientRevisionClaimOwnerV1(
  manifest: RevisionManifest | PatchManifest,
): ClientRevisionClaimOwnerV1 | undefined {
  return CLIENT_REVISION_CLAIM_OWNERS.get(manifest);
}

export function isAuthenticClientRevisionClaimOwnerV1(owner: ClientRevisionClaimOwnerV1): boolean {
  return AUTHENTIC_CLIENT_REVISION_CLAIM_OWNERS.has(owner);
}

/** Indexed membership in the exact ecosystem roster retained by this compiler output. */
export function clientEcosystemIncludesSpecifierV1(
  owner: ClientRevisionClaimOwnerV1,
  specifier: string,
  observe?: (operation: "read", specifier: string) => void,
): boolean {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("client ecosystem lookup requires authenticated compiler output");
  }
  observe?.("read", specifier);
  return CLIENT_ECOSYSTEM_SPECIFIERS.get(owner)?.has(specifier) ?? false;
}

/** Exact ecosystem roster requested by the compiler that created this owner. */
export function clientRevisionRequestedEcosystemSpecifiersV1(
  owner: ClientRevisionClaimOwnerV1,
): readonly string[] | undefined {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) return undefined;
  return CLIENT_REQUESTED_ECOSYSTEM_SPECIFIERS.get(owner);
}

/** Rendering mode retained by the authentic compiler owner, independently of current config. */
export function clientRevisionAuthoredSourceMapsV1(
  owner: ClientRevisionClaimOwnerV1,
): boolean | undefined {
  return CLIENT_SOURCE_MAP_BINDINGS.get(owner)?.authoredSourceMaps;
}

/**
 * Whether the compile that created this owner emitted dormant attachment hooks;
 * undefined when the owner retains no compile context.
 */
export function clientRevisionAttachmentHooksV1(
  owner: ClientRevisionClaimOwnerV1,
): boolean | undefined {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) return undefined;
  const context = CLIENT_CLAIM_COMPILE_CONTEXT.get(owner);
  return context === undefined ? undefined : context.compilerBase.attachmentHooks === true;
}

/**
 * Whether the compile that created this owner had `execution.runtimeTracking` on; undefined when
 * the owner retains no compile context.
 */
export function clientRevisionRuntimeTrackingV1(
  owner: ClientRevisionClaimOwnerV1,
): boolean | undefined {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) return undefined;
  const context = CLIENT_CLAIM_COMPILE_CONTEXT.get(owner);
  return context === undefined ? undefined : context.compilerBase.runtimeTracking !== false;
}

/** Whether the complete compile that created this owner wrapped its entry in Helm root. */
export function clientRevisionHelmRootV1(owner: ClientRevisionClaimOwnerV1): boolean | undefined {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) return undefined;
  return CLIENT_CLAIM_COMPILE_CONTEXT.get(owner)?.helmRoot;
}

/** Bounded lookup of one current executable partition retained by the compiler owner. */
export function clientRevisionPartitionAuthorityV1(
  owner: ClientRevisionClaimOwnerV1,
  path: string,
  observe?: (operation: "read", path: string) => void,
): `b3:${string}` | undefined {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("client partition lookup requires authenticated compiler output");
  }
  const route = clientPartitionRoute(path);
  let depth = 0;
  let node = CLIENT_ARTIFACT_PARTITIONS.get(owner)?.root;
  while (node !== undefined) {
    if (node.kind === "leaf") {
      observe?.("read", node.path);
      return node.path === path ? node.partitionId : undefined;
    }
    observe?.("read", path);
    node = node.children[Number.parseInt(route[depth]!, 16)];
    depth += 1;
  }
  return undefined;
}

/** Bounded lookup of one current authored source identity. */
export function clientRevisionSourceModuleIdV1(
  owner: ClientRevisionClaimOwnerV1,
  path: string,
  observe?: (operation: "read", path: string) => void,
): string | undefined {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("client source lookup requires authenticated compiler output");
  }
  const route = clientSourceIdentityRoute(path);
  let depth = 0;
  let node = CLIENT_SOURCE_IDENTITIES.get(owner)?.root;
  while (node !== undefined) {
    if (node.kind === "leaf") {
      observe?.("read", node.path);
      return node.path === path ? node.moduleId : undefined;
    }
    observe?.("read", path);
    node = node.children[Number.parseInt(route[depth]!, 16)];
    depth += 1;
  }
  return undefined;
}

/** Exact preferred-module input retained by the authenticated client compiler owner. */
export function clientRevisionPreferredModuleV1(
  owner: ClientRevisionClaimOwnerV1,
): string | undefined {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("client entry selection requires authenticated compiler output");
  }
  const context = CLIENT_CLAIM_COMPILE_CONTEXT.get(owner);
  if (context === undefined) {
    throw new TypeError("client entry selection requires retained compiler context");
  }
  return context.preferredModule;
}

/** Exact authored carrier selected by the authenticated client compiler owner. */
export function clientRevisionEntryCarrierV1(owner: ClientRevisionClaimOwnerV1): SlotId {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("client entry carrier requires authenticated compiler output");
  }
  const entry = CLIENT_REVISION_ENTRY_CARRIERS.get(owner);
  if (entry === undefined) {
    throw new TypeError("client entry carrier is unavailable");
  }
  return entry;
}

/** Exact retained executable bytes for one authenticated source partition. */
export function clientRevisionClaimPartitionV1(
  owner: ClientRevisionClaimOwnerV1,
  path: string,
): ClientCompiledOwnerV1 | undefined {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("client partition lookup requires authenticated compiler output");
  }
  const route = clientPartitionRoute(path);
  let depth = 0;
  let node = CLIENT_ARTIFACT_PARTITIONS.get(owner)?.root;
  while (node !== undefined) {
    if (node.kind === "leaf") {
      return node.path === path && isAuthenticClientCompiledOwnerV1(node.module)
        ? node.module
        : undefined;
    }
    node = node.children[Number.parseInt(route[depth]!, 16)];
    depth += 1;
  }
  return undefined;
}

export interface CurrentClientCompilerFactsV1 {
  /** Exact current normalized owner. No dependency declaration is recompiled. */
  readonly ownerProject: NormProject;
  /** Current normalized native/reference closure used only for correspondence checks. */
  readonly verificationProject: NormProject;
  /** Complete current native closure used only when replacing global generated owners. */
  readonly generatedVerificationProject?: NormProject;
  readonly ownerCompilation: ClientOwnerCompilationFactsV1;
  /** Exact admitted entity declarations visible to this current owner compile. */
  readonly admittedEntityNames: readonly string[];
  readonly sources: ProjectSource;
  /** Router evidence of the owner's native modules (`currentOwnerCompilerFactsV1`). */
  readonly nativeEvidence: NativeDataEvidenceV1;
  /** The native-fact view of the current project version (it reads every project module's NF). */
  readonly view: NativeFactsViewV1;
  readonly nativeRouterTree?: NativeRouterTreeProjectionInput;
  readonly nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
  readonly nativeRouterActions?: NativeRouterActionProjectionInput;
  readonly nativeAuthority?: Readonly<{
    readonly pins: NativeSolidDataCompileWitness["pins"];
    readonly sourceAuthorities: readonly NativeQueryServerReferenceAuthority[];
    readonly serverReferences: NativeSolidDataCompileWitness["serverReferences"];
    readonly serverOperations: readonly ServerOperationArtifactRow[];
    readonly queryCensus: NativeRouterQueryCensusInput;
    readonly actionEmission: RouterActionEmissionProjection;
    /** The witness's routing input; a partition census projects its own modules under it. */
    readonly routing: NativeSolidDataCompileWitness["routing"];
    /** `admission.effectsAnalysis`, for the partition census. */
    readonly effectsAnalysis: boolean;
  }>;
}

async function currentNativeCompilerProjectionV1(
  current: CurrentClientCompilerFactsV1,
  project: NormProject,
  generatedOwners: "unchanged" | "current",
): Promise<
  Readonly<{
    queries: NativeRouterQueryCensusInput;
    /** A route-less owner's rows for its own query declarations (the tree carries them otherwise). */
    queryReferences?: readonly NativeRouterQueryReferenceEmissionPlan[];
    actions: RouterActionEmissionProjection;
    managedActions?: NativeRouterActionProjectionInput;
  }>
> {
  const evidence = current.nativeEvidence;
  const hasQueries = evidence.queries;
  const hasActions = evidence.actions;
  if (hasQueries && current.nativeAuthority === undefined) {
    throw new TypeError("current query compilation requires exact current producer authority");
  }
  if (evidence.routes && current.nativeRouterTree === undefined) {
    throw new TypeError("current Router syntax requires exact current tree projection");
  }
  if (hasQueries && current.nativeSolidDataOperations === undefined) {
    throw new TypeError("current query compilation requires exact current operation projection");
  }
  if (hasActions && current.nativeRouterActions === undefined) {
    throw new TypeError("current Router actions require exact current action projection");
  }
  if (generatedOwners === "current") {
    if (current.nativeAuthority === undefined) {
      throw new TypeError("current generated owners require exact current native projection");
    }
    return Object.freeze({
      queries: current.nativeAuthority.queryCensus,
      actions: current.nativeAuthority.actionEmission,
      ...(current.nativeRouterActions === undefined
        ? {}
        : { managedActions: current.nativeRouterActions }),
    });
  }
  // The Router tree names every project query and read, and the client admits it against this
  // census and settles every read it names: an owner carrying the tree (an authored `createRouter`
  // table outside the entry) takes the complete census, as the generated-owner carrier does. Its
  // own closure misses a query declared in a module only a route component renders.
  let ownerQueries: NativeRouterQueryCensusInput =
    current.nativeRouterTree !== undefined && current.nativeAuthority !== undefined
      ? current.nativeAuthority.queryCensus
      : !hasQueries
        ? Object.freeze({
            queries: Object.freeze([]),
            sources: Object.freeze([]),
            bindings: Object.freeze([]),
            uses: Object.freeze([]),
          })
        : await deriveNativeRouterQueryCensus({
            view: current.view,
            project,
            serverReferences: current.nativeAuthority!.serverReferences,
            serverOperations: current.nativeAuthority!.serverOperations,
            sourceAuthorities: current.nativeAuthority!.sourceAuthorities,
            pins: current.nativeAuthority!.pins,
            routing: current.nativeAuthority!.routing,
            routes: nativeRouteProjectionV1({
              view: current.view,
              paths: project.files.map((file) => file.path),
              ...current.nativeAuthority!.routing,
            }),
            effectsAnalysis: current.nativeAuthority!.effectsAnalysis,
          });
  // A query declared in another module can still own a server source in this
  // partition. Retain that projection so cold and incremental compilation omit
  // the same source declaration, without copying the other module's read uses.
  const localSourceIds = new Set(
    current.nativeAuthority?.queryCensus.sources
      .filter((source) =>
        current.ownerProject.files.some((file) => file.path === source.modulePath),
      )
      .map((source) => source.serverReferenceId),
  );
  const existingQueryIds = new Set(ownerQueries.queries.map((query) => query.queryId));
  const sourceQueries =
    current.nativeAuthority?.queryCensus.queries.filter(
      (query) =>
        localSourceIds.has(query.sourceServerReferenceId) && !existingQueryIds.has(query.queryId),
    ) ?? [];
  if (sourceQueries.length > 0) {
    const sourceIds = new Set(sourceQueries.map((query) => query.sourceServerReferenceId));
    const existingSourceIds = new Set(
      ownerQueries.sources.map((source) => source.serverReferenceId),
    );
    ownerQueries = Object.freeze({
      queries: Object.freeze([...ownerQueries.queries, ...sourceQueries]),
      sources: Object.freeze([
        ...ownerQueries.sources,
        ...current.nativeAuthority!.queryCensus.sources.filter(
          (source) =>
            sourceIds.has(source.serverReferenceId) &&
            !existingSourceIds.has(source.serverReferenceId),
        ),
      ]),
      bindings: Object.freeze([
        ...ownerQueries.bindings,
        ...sourceQueries.map((query) =>
          Object.freeze({
            bindingId: nativeQueryRecordBindingIdV1(query),
            queryId: query.queryId,
            references: Object.freeze([]),
          }),
        ),
      ]),
      uses: ownerQueries.uses,
    });
  }
  const ownerActionUses = current.nativeAuthority?.actionEmission.uses.filter((row) =>
    current.ownerProject.files.some((file) => row.sourceUse.path === file.path),
  );
  const ownerActions: RouterActionEmissionProjection =
    ownerActionUses === undefined
      ? Object.freeze({ occurrenceIds: Object.freeze([]), uses: Object.freeze([]) })
      : Object.freeze({
          occurrenceIds: Object.freeze(ownerActionUses.map((row) => row.emissionOccurrenceId)),
          uses: Object.freeze(ownerActionUses),
        });
  const ownerActionCensus =
    hasActions && current.nativeAuthority === undefined
      ? await deriveNativeRouterActionCensus({
          sources: current.sources,
          view: current.view,
          project,
        })
      : undefined;
  const selectedActionProjection =
    current.nativeRouterActions === undefined
      ? undefined
      : (() => {
          const projection = current.nativeRouterActions!;
          const verificationPaths = new Set(project.files.map((file) => file.path));
          const roots = projection.roots.filter((row) => verificationPaths.has(row.modulePath));
          const projectionIds = new Set(roots.map((row) => row.actionProjectionId));
          const inlineReferenceIds = new Set(
            roots.flatMap((row) => (row.sourceKind === "inline" ? [row.serverReferenceId] : [])),
          );
          const actions = projection.actions.filter((row) =>
            projectionIds.has(row.actionProjectionId),
          );
          if (actions.length !== projectionIds.size) {
            throw new TypeError("current owner actions lack exact current executable projection");
          }
          return Object.freeze({
            actions: Object.freeze(actions),
            roots: Object.freeze(roots),
            emission: Object.freeze(
              projection.emission.filter(
                (row) =>
                  projectionIds.has(row.projectionId) || inlineReferenceIds.has(row.projectionId),
              ),
            ),
          });
        })();
  const managedActions =
    ownerActionCensus === undefined
      ? selectedActionProjection
      : (() => {
          const projection = current.nativeRouterActions!;
          const rootIds = new Set(ownerActionCensus.roots.map((row) => row.actionRootId));
          const roots = projection.roots.filter((row) => rootIds.has(row.actionRootId));
          if (roots.length !== rootIds.size) {
            throw new TypeError("current owner actions lack exact current root projection");
          }
          const projectionIds = new Set(roots.map((row) => row.actionProjectionId));
          const inlineReferenceIds = new Set(
            roots.flatMap((row) => (row.sourceKind === "inline" ? [row.serverReferenceId] : [])),
          );
          const actions = projection.actions.filter((row) =>
            projectionIds.has(row.actionProjectionId),
          );
          if (actions.length !== projectionIds.size) {
            throw new TypeError("current owner actions lack exact current executable projection");
          }
          return Object.freeze({
            actions: Object.freeze(actions),
            roots: Object.freeze(roots),
            emission: Object.freeze(
              projection.emission.filter(
                (row) =>
                  projectionIds.has(row.projectionId) || inlineReferenceIds.has(row.projectionId),
              ),
            ),
          });
        })();
  // Rows come from the project census; the client admits them against the
  // owner census minted from the verification project, as it admits the tree's.
  // Either census naming an owner query supplies the rows, so a disagreement refuses.
  const ownerPaths = new Set(current.ownerProject.files.map((file) => file.path));
  const declaredQueries =
    current.nativeRouterTree === undefined && current.nativeAuthority !== undefined
      ? current.nativeAuthority.queryCensus.queries.filter((query) =>
          ownerPaths.has(query.modulePath),
        )
      : [];
  const ownerDeclaresQueries =
    current.nativeRouterTree === undefined &&
    ownerQueries.queries.some((query) => ownerPaths.has(query.modulePath));
  return Object.freeze({
    queries: ownerQueries,
    ...(declaredQueries.length === 0 && !ownerDeclaresQueries
      ? {}
      : {
          queryReferences: queryReferenceEmissionPlans({
            queryCensus: { queries: declaredQueries },
            serverReferences: current.nativeAuthority!.serverReferences,
            serverOperations: current.nativeAuthority!.serverOperations,
          }),
        }),
    actions: ownerActionCensus?.emission ?? ownerActions,
    ...(managedActions === undefined ? {} : { managedActions }),
  });
}

interface CompileClientRevisionClaimPartitionInputV1 {
  readonly before: ClientRevisionClaimOwnerV1;
  readonly file: NormFile;
  readonly currentAdmittedServerReferences?: AdmittedServerReferences;
  readonly currentCompilerFacts: CurrentClientCompilerFactsV1;
  readonly authoredSiteRoster?: AuthoredSiteRoster;
  readonly generatedOwners: "unchanged" | "current";
  readonly entryOwner: "unchanged" | "current";
  /** Authenticated membership in the ecosystem retained by `before`, or in `currentEcosystem`. */
  readonly retainedEcosystemIncludesSpecifier?: (specifier: string) => boolean;
  /** The successor's grown library link (`clientRevisionGrownLinkV1`): compiled against in place of `before`'s. */
  readonly currentEcosystem?: EmittedModule;
  /** Also compile this owner with the native SSR backend from the same compiler input. */
  readonly compileUiServer?: boolean;
  /**
   * Set for the carrier of a CSR edit that takes the server attempt: its preparation keys the
   * partition (`clientClaimPartitionCarrierKeyV1`), and its emission stores the key. When
   * `sourceUnchanged`, it returns `retained` if `before` stores an equal key for the path.
   * `nativeTargetPaths` is the provider's row for the path (`CurrentOwnerCompilerFactsV1`).
   */
  readonly carrier?: Readonly<{
    nativeTargetPaths: readonly string[];
    sourceUnchanged: boolean;
  }>;
  /**
   * The interpreted slots of an interpreted owner (its client entries and module scope):
   * installed from the record, they never enter a compile job, as in the cold image.
   */
  readonly interpretedSlots?: ReadonlySet<string>;
  readonly observe?: (operation: "read" | "compile" | "emit" | "ui-compile", path: string) => void;
}

/**
 * Exact lane input for one current source owner, prepared before emission.
 * Emission consumes the retained input; it never re-derives the partition.
 */
export interface PreparedClientRevisionClaimPartitionV1 {
  readonly path: string;
  /** Exact sorted ecosystem specifiers this partition requests from the retained bundle. */
  readonly requestedEcosystemSpecifiers: readonly string[];
}

export type ClientRevisionClaimPartitionPreparationV1 =
  | Readonly<{
      readonly kind: "prepared";
      readonly partition: PreparedClientRevisionClaimPartitionV1;
    }>
  | Readonly<{ readonly kind: "removed" }>
  /**
   * The carrier's key equals the one `before` stores for its path: its leaf, generated owners and
   * entry stay `before`'s, and the caller files no change for the path.
   */
  | Readonly<{ readonly kind: "retained" }>
  | Readonly<{ readonly kind: "needs-ecosystem"; readonly specifiers: readonly string[] }>
  /** The addressed owner cannot re-emit the generated roots it would have to rewrap. */
  | Readonly<{ readonly kind: "needs-complete" }>;

/**
 * Module-level on purpose. The emitted module keeps this function, and a closure written inside the
 * partition's preparation would share that call's scope, whose `input` reaches the predecessor
 * revision's client owner: every accepted revision would then stay reachable from the current one.
 */
const clientClaimPartitionPreparesNoRecordV1 = (): never => {
  throw new TypeError("a client claim partition prepares no NF record");
};

const PREPARED_CLIENT_CLAIM_PARTITIONS = new WeakMap<
  PreparedClientRevisionClaimPartitionV1,
  Readonly<{
    input: CompileClientRevisionClaimPartitionInputV1;
    compileInput: EmitRevisionInput;
    clientEcosystemBuilder?: EcosystemBundleBuilder;
    ecosystemOverride?: EmittedModule;
    carrierKey?: ClientClaimPartitionCarrierKeyV1;
  }>
>();

/**
 * The key of a carrier's claim partition: what its lane input reads (carrier partition reuse, H1).
 *
 * `native` hashes `claimPartitionNativeInputsV1` over exactly the inputs the lane receives: the
 * lane reads the Router tree, the delivery and publication rows and every owner-scoped native row
 * through that projection. `rows` hashes the other rows the lane reads: the carrier's NF id, its
 * compilation facts (entry; each resolved project import with its export target slots and
 * placements), the admitted entity names, its native evidence and target paths, its interpreted
 * slots and this preparation's selections.
 *
 * Not keyed, each because no lane output reads it:
 * - The generated verification project beyond its path set: the lane checks route
 *   correspondence and admits references and actions against it (`clientInputForRevision` lists
 *   its checks), and reads only its paths into the projection.
 * - The compile witness's correspondences: they never reach the lane; the server attempt admits
 *   the witness against the current project on every attempt edit.
 * - `pins.programId`: the reference admission checks it is present; no row reads it. Reference
 *   ids hash `pins.activationId`, and the reference rows the projection reads carry them.
 * - `sources` and `view`: read only to derive a partition census or action census; a carrier with
 *   current generated owners takes both complete from the attempt (`nativeAuthority`).
 * - The authored site roster beyond the carrier's NF id: the rows the lane binds to the carrier's
 *   declarations are its own, derived from its NF.
 * - The compile context (`CLIENT_CLAIM_COMPILE_CONTEXT`): constant across addressed passes; only
 *   a complete pass changes it, and that pass's carrier key is derived under its own context.
 *
 * The projection is returned with the key: a carrier whose key changed compiles its lane from it.
 * Its read plans, delivery and publication are kept on the census and data operations objects
 * (`keepDataRows`): the frame hands on an equal census by reference, so a `client` or `page` edit
 * re-derives none of them. The census must be deeply frozen for that; the artifact is a detached
 * frozen copy by admission.
 */
function clientClaimPartitionCarrierKeyV1(
  input: CompileClientRevisionClaimPartitionInputV1,
  context: NonNullable<ReturnType<typeof CLIENT_CLAIM_COMPILE_CONTEXT.get>>,
  verificationProject: NormProject,
  currentNative: Awaited<ReturnType<typeof currentNativeCompilerProjectionV1>>,
  keyed: Readonly<{
    admittedServerReferences?: AdmittedServerReferences;
    nativeTargetPaths: readonly string[];
  }>,
): { key: ClientClaimPartitionCarrierKeyV1; native: ClaimPartitionNativeInputsV1 } {
  const started = workStart();
  const facts = input.currentCompilerFacts;
  const native = claimPartitionNativeInputsV1(
    {
      project: clientCompiledProjectV1(
        facts.ownerProject,
        context.routing,
        context.compilerBase.barrels,
      ),
      verificationProject,
      compilationFacts: facts.ownerCompilation,
      projectId: context.compilerBase.projectId,
      routing: context.routing,
      ...(keyed.admittedServerReferences === undefined
        ? {}
        : { admittedServerReferences: keyed.admittedServerReferences }),
      nativeRouterQueries: currentNative.queries,
      ...(facts.nativeRouterTree === undefined ? {} : { nativeRouterTree: facts.nativeRouterTree }),
      ...(currentNative.queryReferences === undefined
        ? {}
        : { nativeQueryReferences: currentNative.queryReferences }),
      ...(facts.nativeSolidDataOperations === undefined
        ? {}
        : { nativeSolidDataOperations: facts.nativeSolidDataOperations }),
      nativeRouterActionEmission: currentNative.actions,
      ...(currentNative.managedActions === undefined
        ? {}
        : { nativeRouterActions: currentNative.managedActions }),
      admittedEntityNames: facts.admittedEntityNames,
    },
    input.file.path,
    deepFrozenV1(currentNative.queries),
  );
  const key = carrierPartitionKeyOfV1(native, {
    nfId: input.file.nf.id,
    entry: facts.ownerCompilation.entry,
    resolvedProjectSpecifiers: facts.ownerCompilation.resolvedProjectSpecifiers,
    admittedEntityNames: facts.admittedEntityNames,
    nativeEvidence: facts.nativeEvidence,
    nativeTargetPaths: keyed.nativeTargetPaths,
    interpretedSlots: input.interpretedSlots,
    generatedOwners: input.generatedOwners,
    entryOwner: input.entryOwner,
    compileUiServer: input.compileUiServer === true,
  });
  workEnd("gate.affected.carrier-key", started);
  return { key, native };
}

/** The rows a carrier key reads besides its native projection (`clientClaimPartitionCarrierKeyV1`). */
export interface CarrierKeyRowsV1 {
  readonly nfId: string;
  readonly entry: SlotId;
  readonly resolvedProjectSpecifiers: ClientOwnerCompilationFactsV1["resolvedProjectSpecifiers"];
  readonly admittedEntityNames: readonly string[];
  readonly nativeEvidence: NativeDataEvidenceV1;
  readonly nativeTargetPaths: readonly string[];
  readonly interpretedSlots: ReadonlySet<string> | undefined;
  readonly generatedOwners: CompileClientRevisionClaimPartitionInputV1["generatedOwners"];
  readonly entryOwner: CompileClientRevisionClaimPartitionInputV1["entryOwner"];
  readonly compileUiServer: boolean;
}

const CARRIER_KEY_ENCODER = new TextEncoder();

/**
 * Package-private: the carrier key of `native` and `rows`. Every field of both enters the key; a
 * resolved import's target module id does not (an edit of an imported page keeps it).
 */
export function carrierPartitionKeyOfV1(
  native: ClaimPartitionNativeInputsV1,
  rows: CarrierKeyRowsV1,
): ClientClaimPartitionCarrierKeyV1 {
  const text = JSON.stringify([
    rows.nfId,
    rows.entry,
    rows.resolvedProjectSpecifiers.map((resolution) => [
      resolution.importerPath,
      resolution.routedSpecifier,
      resolution.targetPath,
      resolution.exports,
      resolution.computedImportTarget === true,
    ]),
    rows.admittedEntityNames,
    rows.nativeEvidence,
    rows.nativeTargetPaths,
    rows.interpretedSlots === undefined
      ? null
      : [...rows.interpretedSlots].sort(canonicalBytewiseCompare),
    rows.generatedOwners,
    rows.entryOwner,
    rows.compileUiServer,
  ]);
  return Object.freeze({
    native: hashCanonicalId(
      "b3:",
      CARRIER_KEY_ENCODER.encode(claimPartitionNativeInputsTextV1(native)),
    ),
    rows: hashCanonicalId("b3:", CARRIER_KEY_ENCODER.encode(text)),
  });
}

/**
 * The native rows and verified references one owner's lane input reads, and a carrier's key over
 * them (`clientClaimPartitionCarrierKeyV1`).
 */
async function claimPartitionCurrentV1(
  input: CompileClientRevisionClaimPartitionInputV1,
  context: NonNullable<ReturnType<typeof CLIENT_CLAIM_COMPILE_CONTEXT.get>>,
) {
  const verificationProject =
    input.generatedOwners === "current"
      ? input.currentCompilerFacts.generatedVerificationProject
      : input.currentCompilerFacts.verificationProject;
  if (verificationProject === undefined) {
    throw new TypeError("current generated owners require exact current verification project");
  }
  const currentNative = await currentNativeCompilerProjectionV1(
    input.currentCompilerFacts,
    verificationProject,
    input.generatedOwners,
  );
  if (
    input.currentCompilerFacts.nativeEvidence.serverFunctions &&
    input.currentAdmittedServerReferences === undefined
  ) {
    throw new TypeError("current server references require exact current producer authority");
  }
  // The current owner verifies its native dependencies, not unrelated modules. Keep the
  // reference roster on that same boundary; the client still checks every selected row exactly.
  const verificationPaths = new Set(verificationProject.files.map((file) => file.path));
  const referenceRoster = input.currentAdmittedServerReferences;
  const references =
    referenceRoster?.references.filter((row) => verificationPaths.has(row.modulePath)) ?? [];
  const referenceIds = new Set(references.map((row) => row.serverReferenceId));
  const admittedServerReferences =
    referenceRoster === undefined
      ? undefined
      : Object.freeze({
          pins: referenceRoster.pins,
          references: Object.freeze(references),
          bindings: Object.freeze(
            referenceRoster.bindings.filter(
              (row) =>
                verificationPaths.has(row.modulePath) && referenceIds.has(row.serverReferenceId),
            ),
          ),
          occurrences: Object.freeze(
            referenceRoster.occurrences.filter((row) => referenceIds.has(row.ownerId)),
          ),
        });
  const carrier =
    input.carrier === undefined || input.generatedOwners !== "current"
      ? undefined
      : clientClaimPartitionCarrierKeyV1(input, context, verificationProject, currentNative, {
          ...(admittedServerReferences === undefined ? {} : { admittedServerReferences }),
          nativeTargetPaths: input.carrier.nativeTargetPaths,
        });
  return {
    verificationProject,
    currentNative,
    admittedServerReferences,
    carrierKey: carrier?.key,
    carrierNative: carrier?.native,
  };
}

/**
 * Package-private: `owner`, a complete pass's, keys its carrier at `path` as the emission of an
 * attempt edit would. `input` is the partition input such an edit prepares for the carrier, from
 * the pass's own analysis; it is read, and the key derived, only when an attempt edit first looks
 * the key up. A carrier with neither a compiled partition nor generated owners is not keyed, as an
 * attempt edit's `removed` outcome stores none.
 */
export function deferClientRevisionCarrierPartitionKeyV1(
  owner: ClientRevisionClaimOwnerV1,
  path: string,
  input: () => Omit<CompileClientRevisionClaimPartitionInputV1, "before"> | undefined,
): void {
  if (
    clientRevisionClaimPartitionV1(owner, path) === undefined &&
    (CLIENT_GENERATED_OWNER_PATHS.get(owner)?.size ?? 0) === 0
  )
    return;
  let key: Promise<ClientClaimPartitionCarrierKeyV1 | undefined> | undefined;
  const derive = async () => {
    const context = CLIENT_CLAIM_COMPILE_CONTEXT.get(owner);
    const current = input();
    if (context === undefined || current === undefined) return undefined;
    return (await claimPartitionCurrentV1(Object.freeze({ ...current, before: owner }), context))
      .carrierKey;
  };
  // A failed derivation leaves no key: the carrier is compiled.
  CLIENT_CARRIER_PARTITION_KEYS.set(
    owner,
    new Map([[path, () => (key ??= derive().catch(() => undefined))]]),
  );
}

/**
 * Compiler preparation for one current source owner: retained-partition lookup,
 * native projection, lane input and retained-ecosystem coverage. No Babel or
 * esbuild work runs here.
 */
export async function prepareClientRevisionClaimPartitionV1(
  input: CompileClientRevisionClaimPartitionInputV1,
): Promise<ClientRevisionClaimPartitionPreparationV1> {
  if (!isAuthenticClientRevisionClaimOwnerV1(input.before)) {
    throw new TypeError("client claim partition compile requires authenticated retained output");
  }
  const context = CLIENT_CLAIM_COMPILE_CONTEXT.get(input.before);
  if (context === undefined) throw new TypeError("client claim compiler context is unavailable");
  const currentFile = input.currentCompilerFacts.ownerProject.files[0];
  if (
    input.currentCompilerFacts.ownerProject.files.length !== 1 ||
    currentFile !== input.file ||
    input.currentCompilerFacts.ownerCompilation.resolvedProjectSpecifiers.some(
      (row) => row.importerPath !== input.file.path,
    )
  ) {
    throw new TypeError("current client compiler facts do not name the exact owner");
  }
  const route = clientPartitionRoute(input.file.path);
  let depth = 0;
  let retained = CLIENT_ARTIFACT_PARTITIONS.get(input.before)?.root;
  while (retained !== undefined && retained.kind === "branch") {
    input.observe?.("read", input.file.path);
    retained = retained.children[Number.parseInt(route[depth]!, 16)];
    depth += 1;
  }
  if (retained !== undefined) input.observe?.("read", retained.path);
  if (retained !== undefined && retained.path !== input.file.path) retained = undefined;
  // Helm root wraps the routed entry and lives in the generated owner partition. A new
  // entry needs a rewrapped root, which only a pass that replaces generated owners can emit.
  if (context.helmRoot && input.entryOwner === "current" && input.generatedOwners === "unchanged") {
    return Object.freeze({ kind: "needs-complete" as const });
  }
  // An interpreted module compiles the Router initializer it owns and the generated owners a
  // carrier emits; its stubs are compiled nowhere (`isInterpretedClientStubDeclarationV1`). The
  // cold emission compiles one more declaration: a non-component function that holds a dynamic
  // `import()` is its own entry slot (`client-input.ts`, "Only a function can be a slot body"),
  // which the record's slot set does not name (`src/loader.ts#loadCfg`). Nothing runs that chunk:
  // interpreted importers call the unit's own function. This branch keeps no partition for it.
  // Any other interpreted owner has no compiled partition, as in the cold image: decide before
  // building its lane input.
  if (
    input.interpretedSlots?.has(moduleScopeSlot(input.file.path)) === true &&
    input.generatedOwners !== "current" &&
    nativeRouteAuthoredRouterSlotV1(
      input.currentCompilerFacts.nativeRouterTree?.emission.owner,
    )?.startsWith(`${input.file.path}#`) !== true
  ) {
    workCount("client-revision.claim-partition.interpreted");
    return Object.freeze({ kind: "removed" as const });
  }
  const {
    verificationProject,
    currentNative,
    admittedServerReferences,
    carrierKey,
    carrierNative,
  } = await claimPartitionCurrentV1(input, context);
  if (carrierKey !== undefined && input.carrier!.sourceUnchanged) {
    const keys = CLIENT_CARRIER_PARTITION_KEYS.get(input.before);
    let stored = keys?.get(input.file.path);
    if (typeof stored === "function") {
      stored = await stored();
      if (stored !== undefined) {
        CLIENT_CARRIER_PARTITION_KEYS.set(
          input.before,
          new Map([...keys!, [input.file.path, stored]]),
        );
      }
    }
    if (
      stored !== undefined &&
      stored.native === carrierKey.native &&
      stored.rows === carrierKey.rows
    ) {
      workCount("client-revision.claim-partition.retained");
      return Object.freeze({ kind: "retained" as const });
    }
  }
  workCount("client-revision.partition-lane-input");
  const laneInput = clientClaimPartitionInputForCurrentFileV1(context.compilerBase, currentFile, {
    project: input.currentCompilerFacts.ownerProject,
    ...(context.preferredModule === undefined ? {} : { preferredModule: context.preferredModule }),
    routing: context.routing,
    authoredSiteRoster: input.authoredSiteRoster,
    verificationProject,
    ownerCompilationFacts: input.currentCompilerFacts.ownerCompilation,
    admittedEntityNames: input.currentCompilerFacts.admittedEntityNames,
    ...(admittedServerReferences === undefined ? {} : { admittedServerReferences }),
    nativeRouterQueries: currentNative.queries,
    ...(input.currentCompilerFacts.nativeRouterTree === undefined
      ? {}
      : { nativeRouterTree: input.currentCompilerFacts.nativeRouterTree }),
    ...(currentNative.queryReferences === undefined
      ? {}
      : { nativeQueryReferences: currentNative.queryReferences }),
    ...(input.currentCompilerFacts.nativeSolidDataOperations === undefined
      ? {}
      : { nativeSolidDataOperations: input.currentCompilerFacts.nativeSolidDataOperations }),
    nativeRouterActionEmission: currentNative.actions,
    ...(currentNative.managedActions === undefined
      ? {}
      : { nativeRouterActions: currentNative.managedActions }),
    ...(context.helmRoot && input.generatedOwners === "current" ? { helmRoot: true } : {}),
    ...(carrierNative === undefined ? {} : { claimPartitionNative: carrierNative }),
  });
  if (laneInput === undefined) {
    workCount("client-revision.claim-partition.no-client");
    return Object.freeze({ kind: "removed" as const });
  }
  const slots = input.interpretedSlots;
  let compileInput = laneInput;
  if (slots !== undefined && slots.size > 0) {
    const pathOf = (def: string) => def.slice(0, def.lastIndexOf("#"));
    const own = laneInput.declarations.filter((decl) => pathOf(decl.def) === input.file.path);
    // Every authored declaration is interpreted (its stubs are compiled nowhere): the owner has
    // no compiled partition, as in the cold image. A carrier still emits its current generated
    // owners (below, without a primary).
    if (
      own.every(
        (decl) => slots.has(decl.def) || isInterpretedClientStubDeclarationV1(decl, slots),
      ) &&
      (own.length === laneInput.declarations.length || input.generatedOwners !== "current")
    ) {
      workCount("client-revision.claim-partition.interpreted");
      return Object.freeze({ kind: "removed" as const });
    }
    compileInput = Object.freeze({
      ...laneInput,
      interpretedClient: Object.freeze({
        slots,
        prepare: clientClaimPartitionPreparesNoRecordV1,
      }),
    });
  }
  const requestedEcosystemSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(
    compileInput.foreignSpecifiers,
  );
  const retainedEcosystemIncludesSpecifier = input.retainedEcosystemIncludesSpecifier;
  if (retainedEcosystemIncludesSpecifier !== undefined) {
    const missing = requestedEcosystemSpecifiers.filter(
      (specifier) => !retainedEcosystemIncludesSpecifier(specifier),
    );
    if (missing.length !== 0) {
      return Object.freeze({
        kind: "needs-ecosystem" as const,
        specifiers: Object.freeze([...missing]),
      });
    }
  }
  input.observe?.("compile", input.file.path);
  workCount("client-revision.claim-partition.prepared");
  const partition = Object.freeze({
    path: input.file.path,
    requestedEcosystemSpecifiers,
  });
  PREPARED_CLIENT_CLAIM_PARTITIONS.set(
    partition,
    Object.freeze({
      input,
      compileInput,
      ...(context.clientEcosystemBuilder === undefined
        ? {}
        : { clientEcosystemBuilder: context.clientEcosystemBuilder }),
      ...((input.currentEcosystem ?? context.ecosystemOverride) === undefined
        ? {}
        : { ecosystemOverride: input.currentEcosystem ?? context.ecosystemOverride }),
      ...(carrierKey === undefined ? {} : { carrierKey }),
    }),
  );
  return Object.freeze({ kind: "prepared" as const, partition });
}

/**
 * The current generated owners of a carrier whose authored declarations are all interpreted:
 * the carrier has no compiled partition of its own, so a transition change names
 * this emission in place of a module.
 */
export interface ClientGeneratedOwnersEmissionV1 {
  readonly kind: "generated-owners";
  readonly path: string;
}

/** Emit exactly the partition lane input retained by preparation. */
export async function emitPreparedClientRevisionClaimPartitionV1(
  partition: PreparedClientRevisionClaimPartitionV1,
  observe?: (operation: "read" | "compile" | "emit" | "ui-compile", path: string) => void,
): Promise<ClientCompiledOwnerV1 | ClientGeneratedOwnersEmissionV1> {
  const prepared = PREPARED_CLIENT_CLAIM_PARTITIONS.get(partition);
  if (prepared === undefined) {
    throw new TypeError("client claim partition emission requires its exact compiler preparation");
  }
  const { input, compileInput } = prepared;
  const emitted = await emitClaimPartition(
    compileInput,
    input.file.path,
    prepared.clientEcosystemBuilder,
    prepared.ecosystemOverride,
    // Preparation reported the compile step; emitter work is emission only.
    (operation, path) => {
      if (operation === "emit") observe?.("emit", path);
    },
  );
  const found = emitted.owners.find((owner) => owner.path === input.file.path);
  // Preparation selected interpreted slots only for a carrier with current generated owners.
  const generatedOnly =
    found === undefined &&
    compileInput.interpretedClient !== undefined &&
    input.generatedOwners === "current";
  if (!generatedOnly && (found === undefined || !isAuthenticClientCompiledOwnerV1(found))) {
    throw new TypeError(`client compiler omitted exact claim partition for ${input.file.path}`);
  }
  const primary: ClientCompiledOwnerV1 | undefined = found;
  const anchor: ClientCompiledOwnerV1 | ClientGeneratedOwnersEmissionV1 =
    primary ?? Object.freeze({ kind: "generated-owners" as const, path: input.file.path });
  if (emitted.owners.some((owner) => !isAuthenticClientCompiledOwnerV1(owner))) {
    throw new TypeError("client compiler emitted an unauthenticated related partition");
  }
  if (input.compileUiServer === true) {
    const builder = prepared.clientEcosystemBuilder;
    if (builder === undefined)
      throw new TypeError("SSR partition compile requires the installed compiler library");
    observe?.("ui-compile", input.file.path);
    await attachNativeUiServerUnitsV1({
      revision: compileInput,
      owners: emitted.owners,
      ecosystemBuilder: builder,
      ...(emitted.ecosystem === undefined ? {} : { ecosystem: emitted.ecosystem }),
    });
  }
  const currentGeneratedPaths = new Set(
    emitted.owners.flatMap((owner) => (owner.path === input.file.path ? [] : [owner.path])),
  );
  if (input.generatedOwners === "unchanged" && currentGeneratedPaths.size > 0) {
    throw new TypeError("unchanged generated owners cannot carry current generated partitions");
  }
  const removedGeneratedPaths =
    input.generatedOwners === "unchanged"
      ? Object.freeze([] as string[])
      : Object.freeze(
          [...(CLIENT_GENERATED_OWNER_PATHS.get(input.before) ?? new Set<string>())]
            .filter((path) => !currentGeneratedPaths.has(path))
            .sort(canonicalBytewiseCompare),
        );
  CLIENT_COMPILED_OWNER_EMISSIONS.set(
    anchor,
    Object.freeze({
      emission:
        input.generatedOwners === "unchanged"
          ? Object.freeze({ ...emitted, owners: Object.freeze([primary!]) })
          : emitted,
      entryCarrier: compileInput.entryCarrier ?? compileInput.entry,
      removedGeneratedPaths,
      updatesGeneratedOwners: input.generatedOwners === "current",
      updatesEntry: input.generatedOwners === "current" || input.entryOwner === "current",
      sourceOrigins: compileInput.sourceOrigins ?? new Map(),
      generatedSourceSlots: compileInput.generatedSourceSlots ?? new Set(),
      ...(prepared.carrierKey === undefined ? {} : { carrierKey: prepared.carrierKey }),
    }),
  );
  if (primary === undefined) return anchor;
  CLIENT_COMPILED_OWNER_RECEIVER_FACTS.set(primary, clientReceiverContinuityFactsV1([input.file]));
  return primary;
}

/** Prepare and emit one current source owner's exact executable claim partition. */
export async function compileClientRevisionClaimPartitionV1(
  input: Omit<CompileClientRevisionClaimPartitionInputV1, "retainedEcosystemIncludesSpecifier">,
): Promise<ClientCompiledOwnerV1> {
  const result = await prepareClientRevisionClaimPartitionV1(input);
  if (result.kind === "removed") {
    throw new ClientCompileError(
      input.file.path as SlotId,
      "transform",
      "current owner compiler construction omitted its exact partition",
    );
  }
  if (result.kind === "needs-ecosystem") {
    throw new TypeError(
      "strict client partition compile unexpectedly requested ecosystem expansion",
    );
  }
  if (result.kind === "needs-complete") {
    throw new TypeError("strict client partition compile cannot rewrap the generated Helm root");
  }
  if (result.kind === "retained") {
    throw new TypeError("strict client partition compile has no retained partition");
  }
  const emitted = await emitPreparedClientRevisionClaimPartitionV1(result.partition, input.observe);
  if ("kind" in emitted)
    throw new TypeError(`client claim partition ${input.file.path} has no compiled owner`);
  return emitted;
}

/**
 * Re-address the retained compiler output after a bounded set of source-owner
 * transitions. The persistent partition tree is the compiler's complete
 * executable authority; only search paths for changed owners are read.
 */
export function transitionClientRevisionClaimOwnerV1(input: {
  readonly before: ClientRevisionClaimOwnerV1;
  readonly current: ClientRevisionClaimTransitionMetadataV1;
  readonly changes: readonly {
    readonly path: string;
    readonly moduleId: `b3:${string}` | null;
    readonly module?: ClientCompiledOwnerV1;
    /** An interpreted carrier's current generated owners (no `module`). */
    readonly generated?: ClientGeneratedOwnersEmissionV1;
  }[];
  readonly observe?: (operation: "read" | "write", path: string) => void;
}): ClientRevisionClaimOwnerV1 {
  const retained = CLIENT_ARTIFACT_PARTITIONS.get(input.before);
  const retainedSources = CLIENT_SOURCE_IDENTITIES.get(input.before);
  if (
    retained === undefined ||
    retainedSources === undefined ||
    !isAuthenticClientRevisionClaimOwnerV1(input.before)
  ) {
    throw new TypeError("client artifact transition requires authenticated retained partitions");
  }
  const replacements = new Map<
    string,
    Readonly<{
      path: string;
      moduleId: `b3:${string}` | null;
      module?: ClientCompiledOwnerV1;
      authoredSource: boolean;
    }>
  >();
  const sourceReplacements = new Map<string, `b3:${string}` | null>();
  let currentGeneratedEntry: SlotId | undefined;
  let currentGeneratedEntryPath: string | undefined;
  let currentEntryCarrier: SlotId | undefined;
  const setReplacement = (
    change: Readonly<{
      path: string;
      moduleId: `b3:${string}` | null;
      module?: ClientCompiledOwnerV1;
      authoredSource: boolean;
    }>,
  ): void => {
    const prior = replacements.get(change.path);
    if (
      prior !== undefined &&
      (prior.moduleId !== change.moduleId ||
        prior.module?.authorityId !== change.module?.authorityId)
    ) {
      throw new TypeError(`conflicting current client partitions for ${change.path}`);
    }
    if (prior !== undefined) return;
    replacements.set(change.path, change);
  };
  for (const change of input.changes) {
    if (change.moduleId === null && change.module !== undefined) {
      throw new TypeError(`removed client source cannot carry a partition for ${change.path}`);
    }
    const priorSource = sourceReplacements.get(change.path);
    if (priorSource !== undefined && priorSource !== change.moduleId) {
      throw new TypeError(`conflicting current client source identities for ${change.path}`);
    }
    sourceReplacements.set(change.path, change.moduleId);
    setReplacement({
      path: change.path,
      ...(change.module === undefined ? {} : { module: change.module }),
      moduleId: change.module === undefined ? null : change.moduleId,
      authoredSource: true,
    });
    if (
      change.generated !== undefined &&
      (change.module !== undefined || change.generated.path !== change.path)
    ) {
      throw new TypeError(`client generated-owner emission does not belong to ${change.path}`);
    }
    const anchorOf = change.module ?? change.generated;
    if (anchorOf === undefined) continue;
    const related = CLIENT_COMPILED_OWNER_EMISSIONS.get(anchorOf);
    if (related === undefined) continue;
    if (related.updatesEntry) {
      if (
        currentGeneratedEntry !== undefined &&
        (currentGeneratedEntry !== related.emission.entry ||
          currentGeneratedEntryPath !== related.emission.entryPath)
      ) {
        throw new TypeError("conflicting current generated client entries");
      }
      currentGeneratedEntry = related.emission.entry;
      currentGeneratedEntryPath = related.emission.entryPath;
      currentEntryCarrier = related.entryCarrier;
    }
    for (const owner of related.emission.owners) {
      if (owner === change.module) continue;
      setReplacement({
        path: owner.path,
        moduleId: owner.authorityId,
        module: owner,
        authoredSource: false,
      });
    }
    for (const path of related.removedGeneratedPaths) {
      setReplacement({ path, moduleId: null, authoredSource: false });
    }
  }
  let root = retained.root;
  let sourceRoot = retainedSources.root;
  for (const [path, moduleId] of [...sourceReplacements].sort(([left], [right]) =>
    canonicalBytewiseCompare(left, right),
  )) {
    sourceRoot = replaceClientSourceIdentity(sourceRoot, path, moduleId, input.observe);
  }
  for (const change of [...replacements.values()].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  )) {
    if (change.moduleId !== null && change.module === undefined) {
      throw new TypeError("client artifact transition requires exact emitted partition bytes");
    }
    root = replaceClientPartition(
      root,
      change.path,
      change.moduleId === null
        ? null
        : {
            moduleId: change.moduleId,
            module: isAuthenticClientCompiledOwnerV1(change.module!)
              ? change.module!
              : (() => {
                  throw new TypeError(
                    "client artifact transition partition lacks compiler provenance",
                  );
                })(),
            authoredSource: change.authoredSource,
          },
      input.observe,
    );
  }
  let sourcePaths: readonly string[] | undefined;
  let sourceModules: readonly { readonly path: string; readonly moduleId: string }[] | undefined;
  const rows = (): readonly { readonly path: string; readonly moduleId: string }[] => {
    if (sourceModules !== undefined) return sourceModules;
    return (sourceModules = clientSourceIdentityRows(sourceRoot));
  };
  const currentValue = <T>(before: T, transition: ClientRevisionClaimTransitionValueV1<T>): T =>
    transition.kind === "current" ? transition.value : before;
  const entry = currentGeneratedEntry ?? input.before.entry;
  const entryPath =
    currentGeneratedEntry === undefined ? input.before.entryPath : currentGeneratedEntryPath!;
  const server = currentValue(
    Object.freeze({
      ...(input.before.serverPins === undefined ? {} : { serverPins: input.before.serverPins }),
      ...(input.before.admittedServerReferences === undefined
        ? {}
        : { admittedServerReferences: input.before.admittedServerReferences }),
    }),
    input.current.server,
  );
  const native = currentValue(
    Object.freeze({
      ...(input.before.nativeSolidDataProjection === undefined
        ? {}
        : { nativeSolidDataProjection: input.before.nativeSolidDataProjection }),
      ...(input.before.nativeRouterActions === undefined
        ? {}
        : { nativeRouterActions: input.before.nativeRouterActions }),
    }),
    input.current.native,
  );
  const ecosystem = currentValue(input.before.ecosystem, input.current.ecosystem);
  const artifact = clientClaimArtifactV1(
    root?.root,
    entry,
    input.before.runtime,
    ecosystem,
    (input.current.interpreted?.kind === "current"
      ? input.current.interpreted.value.prepared
      : CLIENT_APPLICATION_CLIENTS.get(input.before)
    )?.id,
  );
  const manifest = clientRevisionClaimManifestV1({
    artifactAuthorityId: artifact.authorityId,
    entry,
    entryPath,
    metadataRoot: clientRevisionMetadataRootV1(root, sourceRoot),
  });
  const owner = Object.freeze({
    manifest,
    entry,
    entryPath,
    get sourcePaths() {
      return (sourcePaths ??= Object.freeze(rows().map((row) => row.path)));
    },
    get sourceModules() {
      return rows();
    },
    ...(server.serverPins === undefined ? {} : { serverPins: server.serverPins }),
    ...(server.admittedServerReferences === undefined
      ? {}
      : { admittedServerReferences: server.admittedServerReferences }),
    ...(native.nativeSolidDataProjection === undefined
      ? {}
      : { nativeSolidDataProjection: native.nativeSolidDataProjection }),
    ...(native.nativeRouterActions === undefined
      ? {}
      : { nativeRouterActions: native.nativeRouterActions }),
    artifact,
    artifactAuthorityId: artifact.authorityId,
    runtime: input.before.runtime,
    ...(ecosystem === undefined ? {} : { ecosystem }),
  });
  AUTHENTIC_CLIENT_REVISION_CLAIM_OWNERS.add(owner);
  // The interpreted record is the successor's when the transition names one, else the
  // predecessor's; its record id enters the linked module, never a compile job.
  if (input.current.interpreted?.kind === "current") {
    const { prepared: preparedRecord, transition } = input.current.interpreted.value;
    if (preparedRecord !== undefined) CLIENT_APPLICATION_CLIENTS.set(owner, preparedRecord);
    if (preparedRecord !== undefined && transition !== undefined)
      CLIENT_APPLICATION_TRANSITIONS.set(owner, transition);
  } else {
    const priorRecord = CLIENT_APPLICATION_CLIENTS.get(input.before);
    if (priorRecord !== undefined) CLIENT_APPLICATION_CLIENTS.set(owner, priorRecord);
  }
  const priorBinding = CLIENT_SOURCE_MAP_BINDINGS.get(input.before);
  if (priorBinding !== undefined) {
    const sourceOrigins = new Map(priorBinding.sourceOrigins);
    const generatedSourceSlots = new Set(priorBinding.generatedSourceSlots);
    const updates = new Map<string, ClientRevisionSourceMapUpdateV1>();
    for (const change of input.changes) {
      const anchor = change.module ?? change.generated;
      const compiled =
        anchor === undefined ? undefined : CLIENT_COMPILED_OWNER_EMISSIONS.get(anchor);
      updates.set(change.path, {
        path: change.path,
        sourceOrigins: compiled?.sourceOrigins ?? new Map(),
        ...(compiled === undefined ? {} : { generatedSourceSlots: compiled.generatedSourceSlots }),
      });
      if (compiled?.updatesGeneratedOwners) {
        for (const path of [
          ...compiled.emission.owners.map((module) => module.path),
          ...compiled.removedGeneratedPaths,
        ])
          updates.set(path, {
            path,
            sourceOrigins: compiled.sourceOrigins,
            generatedSourceSlots: compiled.generatedSourceSlots,
          });
      }
    }
    if (input.current.sourceMaps?.kind === "current") {
      for (const update of input.current.sourceMaps.value) updates.set(update.path, update);
    }
    for (const [slot] of sourceOrigins)
      if (updates.has(clientSlotModulePath(slot))) sourceOrigins.delete(slot);
    for (const slot of generatedSourceSlots)
      if (updates.has(clientSlotModulePath(slot))) generatedSourceSlots.delete(slot);
    for (const update of updates.values()) {
      for (const [slot, origins] of update.sourceOrigins) {
        if (clientSlotModulePath(slot) === update.path) sourceOrigins.set(slot, origins);
      }
      for (const slot of update.generatedSourceSlots ?? priorBinding.generatedSourceSlots) {
        if (clientSlotModulePath(slot) === update.path) generatedSourceSlots.add(slot);
      }
    }
    CLIENT_SOURCE_MAP_BINDINGS.set(
      owner,
      Object.freeze({
        projectId: priorBinding.projectId,
        authoredSourceMaps: priorBinding.authoredSourceMaps,
        sourceOrigins,
        generatedSourceSlots,
      }),
    );
  }
  CLIENT_REVISION_ENTRY_CARRIERS.set(
    owner,
    currentEntryCarrier ?? clientRevisionEntryCarrierV1(input.before),
  );
  CLIENT_ARTIFACT_PARTITIONS.set(owner, Object.freeze({ root }));
  CLIENT_SOURCE_IDENTITIES.set(owner, Object.freeze({ root: sourceRoot }));
  const retainedReceiverFacts = CLIENT_RECEIVER_CONTINUITY_FACTS.get(input.before);
  if (retainedReceiverFacts === undefined) {
    throw new TypeError("client artifact transition requires retained receiver continuity facts");
  }
  // Only changed source paths lose their retained facts; an unchanged module's
  // NF, and therefore its facts, are unchanged. A removed path keeps nothing.
  const touchedSourcePaths = new Set(input.changes.map((change) => change.path));
  const receiverFacts = new Map<SlotId, SignalContinuityDefinitionFacts>();
  for (const [slot, row] of retainedReceiverFacts) {
    if (!touchedSourcePaths.has(clientSlotModulePath(slot))) receiverFacts.set(slot, row);
  }
  for (const change of input.changes) {
    if (change.module === undefined) continue;
    for (const [slot, row] of CLIENT_COMPILED_OWNER_RECEIVER_FACTS.get(change.module) ?? []) {
      receiverFacts.set(slot, row);
    }
  }
  CLIENT_RECEIVER_CONTINUITY_FACTS.set(owner, receiverFacts);
  const generatedPaths = new Set(CLIENT_GENERATED_OWNER_PATHS.get(input.before) ?? []);
  for (const replacement of replacements.values()) {
    if (replacement.authoredSource) continue;
    if (replacement.moduleId === null) generatedPaths.delete(replacement.path);
    else generatedPaths.add(replacement.path);
  }
  CLIENT_GENERATED_OWNER_PATHS.set(owner, generatedPaths);
  // A carrier key holds while the leaf, generated owners and entry of its emission stay: an
  // emission that replaces the generated owners or the entry keeps only its own key, and a
  // replaced path loses its key.
  const relatedOf = (change: (typeof input.changes)[number]) => {
    const anchor = change.module ?? change.generated;
    return anchor === undefined ? undefined : CLIENT_COMPILED_OWNER_EMISSIONS.get(anchor);
  };
  const carrierKeys = input.changes.some((change) => {
    const related = relatedOf(change);
    return related?.updatesGeneratedOwners === true || related?.updatesEntry === true;
  })
    ? new Map<string, StoredCarrierKeyV1>()
    : new Map(CLIENT_CARRIER_PARTITION_KEYS.get(input.before) ?? []);
  for (const path of replacements.keys()) carrierKeys.delete(path);
  for (const change of input.changes) {
    const key = relatedOf(change)?.carrierKey;
    if (key !== undefined) carrierKeys.set(change.path, key);
  }
  if (carrierKeys.size > 0) CLIENT_CARRIER_PARTITION_KEYS.set(owner, carrierKeys);
  const compileContext = CLIENT_CLAIM_COMPILE_CONTEXT.get(input.before);
  if (compileContext !== undefined) {
    const compiler = currentValue(
      Object.freeze({
        authenticatedModules: compileContext.compilerBase.authenticatedModules,
      }),
      input.current.compiler,
    );
    CLIENT_CLAIM_COMPILE_CONTEXT.set(
      owner,
      Object.freeze({
        ...compileContext,
        compilerBase: Object.freeze({
          projectId: compileContext.projectId,
          authoredSourceMaps: compileContext.compilerBase.authoredSourceMaps,
          ...(compileContext.compilerBase.attachmentHooks === true
            ? { attachmentHooks: true as const }
            : {}),
          ...(compileContext.compilerBase.runtimeTracking === false
            ? { runtimeTracking: false as const }
            : {}),
          ...(compileContext.compilerBase.barrels === undefined
            ? {}
            : { barrels: compileContext.compilerBase.barrels }),
          authenticatedModules: compiler.authenticatedModules,
        }),
        ecosystemOverride:
          input.current.ecosystem.kind === "current"
            ? ecosystem?.module
            : compileContext.ecosystemOverride,
      }),
    );
  }
  if (input.current.ecosystem.kind === "unchanged") {
    const prior = CLIENT_ECOSYSTEM_SPECIFIERS.get(input.before);
    if (prior !== undefined) CLIENT_ECOSYSTEM_SPECIFIERS.set(owner, prior);
    const requested = CLIENT_REQUESTED_ECOSYSTEM_SPECIFIERS.get(input.before);
    if (requested !== undefined) CLIENT_REQUESTED_ECOSYSTEM_SPECIFIERS.set(owner, requested);
  } else {
    CLIENT_ECOSYSTEM_SPECIFIERS.set(
      owner,
      new Set(ecosystem?.identity.sortedRequestedSpecifiers ?? []),
    );
    CLIENT_REQUESTED_ECOSYSTEM_SPECIFIERS.set(
      owner,
      ecosystem?.identity.sortedRequestedSpecifiers ?? Object.freeze([]),
    );
  }
  return owner;
}

/** Materialize the exact served ESM from a cold or warm authenticated link composition. */
export type ClientRevisionMaterializationEventV1 =
  | Readonly<{
      readonly kind: "partition-node";
      readonly nodeKind: ClientArtifactPartitionNodeV1["kind"];
    }>
  | Readonly<{
      readonly kind: "input-owner";
      readonly path: string;
      readonly byteLength: number;
    }>;

export interface ClientRevisionPublicationOwnerV1 {
  /** Exact compiler link authority; debug snapshot/map bindings do not enter it. */
  readonly compilerExecutionId: `b3:${string}`;
  /** Present only when a whole-root document serves this module. */
  readonly cold: EmittedModule | undefined;
  /**
   * The client NF record: its units and record, published as client
   * data, and the accepted transition into it when its compile named a predecessor. The
   * compiler execution id names the record; `cold` does not.
   */
  readonly interpreted?: Readonly<{
    prepared: PreparedNfRecord;
    transition?: ClientInterpretedTransitionV1;
  }>;
  /** Exact projected client islands retained by UI composition. */
  readonly uiBrowserModules?: readonly EmittedModule[];
  readonly sourceMapWarnings?: readonly ClientSourceMapWarningV1[];
  /**
   * Complete, authenticated current slot modules; no successor recompile is needed. An island UI
   * projection links none: a UI projection publishes no deltas.
   */
  readonly deltas: ReadonlyMap<SlotId, EmittedModule>;
  /** Every slot a delta module registers, linked or not; removed slots are computed from these. */
  readonly registeredSlots: ReadonlySet<SlotId>;
  readonly library: EmittedModule;
  readonly ecosystem?: EmittedModule;
  readonly ecosystemIdentity?: EcosystemCandidateIdentityV1;
  readonly dynamicModules: readonly EmittedModule[];
  readonly ecosystemTouched: readonly string[];
  readonly authoredImportTables: EmitRevisionOutput["authoredImportTables"];
  readonly projectNamespaces: EmitRevisionOutput["projectNamespaces"];
  /** The module-scope slots whose scope declares a class; a patch that recreates one reloads. */
  readonly classScopes: readonly SlotId[];
  /**
   * No compiled client code can hold a value read from the public environment: a page follows
   * changed `PUBLIC_` values in place; otherwise it reloads (the compiler's link fact).
   */
  readonly environmentFollowsInPlace: boolean;
  /** The image's single-flight publication; the revision manifest carries it, not the cold module. */
  readonly singleFlightPublication?: NativeSingleFlightPublicationPlan;
  readonly entry: SlotId;
  readonly entryPath: string;
  readonly sourceModules: ClientRevisionClaimOwnerV1["sourceModules"];
  readonly authoredSiteBindings: EmitRevisionOutput["authoredSiteBindings"];
  /** Static-attribute digests per authored element, canonical order. */
  readonly authoredSiteAttributes: EmitRevisionOutput["authoredSiteAttributes"];
  /** Compiler half of `RuntimeSignalPlanV1`: facts from actual emitted output. */
  readonly signalFacts: EmitRevisionOutput["signalFacts"];
  /** Receiver single-shot facts per client declaration slot; a missing slot is unproved. */
  readonly receiverFacts: ClientReceiverContinuityFactsV1;
  /**
   * Attachment support tables by declaration slot, present exactly when the owner was compiled
   * with `execution.attachmentHooks`.
   * The page resolves attachment anchors against the tables of the image it runs.
   */
  readonly attachmentSupport?: ReturnType<typeof clientAttachmentSupportV1>;
  /** Present only as `false`: the owner was compiled with `execution.runtimeTracking` off. */
  readonly runtimeTracking?: false;
  /**
   * The environment names client code reads with a literal key, sorted and unique: the
   * `import.meta.env` reads of the compiled partitions' chunks and the `process.env` and
   * `import.meta.env` reads of the client NF units' kept statements. Unfiltered by `.env` grammar.
   */
  readonly environmentNames: readonly string[];
}

export interface CertifiedClientRevisionPublicationOwnerV2 extends ClientRevisionPublicationOwnerV1 {
  readonly claimManifest: ClientRevisionClaimManifestV2;
}

async function materializeClientRevisionLinkOwnerV1(
  owner: ClientRevisionClaimOwnerV1,
  observe?: (event: ClientRevisionMaterializationEventV1) => void,
): Promise<Awaited<ReturnType<typeof materializeClientLinkCompositionV1>>> {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("client link materialization requires authenticated compiler output");
  }
  const owners: ClientCompiledOwnerV1[] = [];
  const visit = (node: ClientArtifactPartitionNodeV1 | undefined): void => {
    if (node === undefined) return;
    observe?.(Object.freeze({ kind: "partition-node", nodeKind: node.kind }));
    if (node.kind === "leaf") {
      observe?.(
        Object.freeze({
          kind: "input-owner",
          path: node.path,
          byteLength: node.module.authorityBytes.byteLength,
        }),
      );
      owners.push(node.module);
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(CLIENT_ARTIFACT_PARTITIONS.get(owner)?.root);
  const composition = {
    owners,
    entry: owner.entry,
    entryCarrier: clientRevisionEntryCarrierV1(owner),
    libraryUrl: owner.runtime.url,
    ...CLIENT_SOURCE_MAP_BINDINGS.get(owner),
  };
  const linked = CLIENT_REVISION_LINKED_MODULES.get(owner);
  const materialized =
    (linked === undefined ? undefined : retainedClientLinkMaterializationV1(linked, composition)) ??
    (await materializeClientLinkCompositionV1(composition));
  if (
    owner.publishedModule !== undefined &&
    owner.publishedModule.hash !== materialized.module.hash
  ) {
    throw new TypeError("published client module does not match its compiler link composition");
  }
  CLIENT_REVISION_LINKED_MODULES.set(owner, materialized.module);
  return materialized;
}

/**
 * Materialize the complete browser-publication owner without parsing source or
 * invoking a compiler. Every metadata row comes from the same authenticated
 * partition inputs consumed by the deterministic linker. A repeated request for
 * the same owner returns the retained publication and observes no work.
 */
export function materializeClientRevisionPublicationOwnerV1(
  owner: ClientRevisionClaimOwnerV1,
  observe?: (event: ClientRevisionMaterializationEventV1) => void,
): Promise<ClientRevisionPublicationOwnerV1> {
  const retained = MATERIALIZED_CLIENT_REVISION_PUBLICATIONS.get(owner);
  if (retained !== undefined) {
    if (observe === undefined || retained.unobserved === null) return retained.publication;
    return retained.publication.then((publication) => {
      const events = retained.unobserved;
      retained.unobserved = null;
      for (const event of events ?? []) observe(event);
      return publication;
    });
  }
  const unobserved: ClientRevisionMaterializationEventV1[] | null =
    observe === undefined ? [] : null;
  const pending = materializeClientRevisionPublicationOwnerOnce(
    owner,
    observe ?? ((event) => unobserved!.push(event)),
  );
  const entry = { publication: pending, unobserved };
  MATERIALIZED_CLIENT_REVISION_PUBLICATIONS.set(owner, entry);
  pending.catch(() => {
    if (MATERIALIZED_CLIENT_REVISION_PUBLICATIONS.get(owner) === entry) {
      MATERIALIZED_CLIENT_REVISION_PUBLICATIONS.delete(owner);
    }
  });
  return pending;
}

const ISLAND_PUBLICATIONS = new WeakSet<ClientRevisionClaimOwnerV1>();

async function materializeClientRevisionPublicationOwnerOnce(
  owner: ClientRevisionClaimOwnerV1,
  observe?: (event: ClientRevisionMaterializationEventV1) => void,
): Promise<ClientRevisionPublicationOwnerV1> {
  const materialized = ISLAND_PUBLICATIONS.has(owner)
    ? {
        ...(await materializeClientIslandLinkMetadataV1({
          owners: clientRevisionPartitionOwnersV1(owner),
          entry: owner.entry,
          entryCarrier: clientRevisionEntryCarrierV1(owner),
          libraryUrl: owner.runtime.url,
          ...CLIENT_SOURCE_MAP_BINDINGS.get(owner),
        })),
        module: undefined,
      }
    : await materializeClientRevisionLinkOwnerV1(owner, observe);
  const requested = clientRevisionRequestedEcosystemSpecifiersV1(owner);
  if (requested === undefined) {
    throw new TypeError("client publication material lacks its exact ecosystem roster");
  }
  const receiverFacts = CLIENT_RECEIVER_CONTINUITY_FACTS.get(owner);
  if (receiverFacts === undefined) {
    throw new TypeError("client publication material lacks its receiver continuity facts");
  }
  const context = CLIENT_CLAIM_COMPILE_CONTEXT.get(owner);
  const ecosystem = owner.ecosystem?.module ?? context?.ecosystemOverride;
  const dynamicModules = new Map<string, EmittedModule>();
  let libraryModules: ReadonlyMap<string, EmittedModule> | undefined;
  for (const table of materialized.authoredImportTables) {
    for (const entry of table.entries) {
      if (entry.target.kind !== "module") continue;
      const ref = entry.target.ref;
      let module =
        owner.runtime.hash === ref.hash
          ? owner.runtime
          : ecosystem?.hash === ref.hash
            ? ecosystem
            : context?.compilerBase.authenticatedModules?.get(ref.url);
      if (
        module === undefined &&
        ecosystem !== undefined &&
        context?.clientEcosystemBuilder?.libraryModulesOf !== undefined
      ) {
        libraryModules ??= new Map(
          (await context.clientEcosystemBuilder.libraryModulesOf(ecosystem)).map((row) => [
            row.url,
            row,
          ]),
        );
        module = libraryModules.get(ref.url);
      }
      if (module === undefined || module.hash !== ref.hash || module.url !== ref.url) {
        throw new TypeError(
          "client publication lacks retained bytes for an authored dynamic module",
        );
      }
      dynamicModules.set(module.hash, module);
    }
  }
  const publication = Object.freeze({
    compilerExecutionId: owner.artifactAuthorityId,
    cold:
      materialized.module === undefined
        ? undefined
        : requireAuthenticEmittedModule(materialized.module),
    ...(CLIENT_APPLICATION_CLIENTS.get(owner) === undefined
      ? {}
      : {
          interpreted: Object.freeze({
            prepared: CLIENT_APPLICATION_CLIENTS.get(owner)!,
            ...(CLIENT_APPLICATION_TRANSITIONS.get(owner) === undefined
              ? {}
              : { transition: CLIENT_APPLICATION_TRANSITIONS.get(owner)! }),
          }),
        }),
    deltas: new Map(
      [...materialized.deltas].map(([slot, module]) => [
        slot,
        requireAuthenticEmittedModule(module),
      ]),
    ),
    registeredSlots: materialized.registeredSlots,
    get uiBrowserModules() {
      return CLIENT_UI_BROWSER_MODULES.get(owner);
    },
    get sourceMapWarnings() {
      const warnings = new Map<string, ClientSourceMapWarningV1>();
      for (const module of [
        ...(materialized.module === undefined ? [] : [materialized.module]),
        ...materialized.deltas.values(),
        ...dynamicModules.values(),
        ...(CLIENT_UI_BROWSER_MODULES.get(owner) ?? []),
      ]) {
        for (const warning of requireAuthenticEmittedModule(module).sourceMapWarnings ?? [])
          warnings.set(JSON.stringify(warning.params), warning);
      }
      return Object.freeze([...warnings.values()]);
    },
    library: owner.runtime,
    ...(owner.ecosystem === undefined ? {} : { ecosystem: owner.ecosystem.module }),
    ...(owner.ecosystem === undefined ? {} : { ecosystemIdentity: owner.ecosystem.identity }),
    dynamicModules: Object.freeze([...dynamicModules.values()].map(requireAuthenticEmittedModule)),
    ecosystemTouched: Object.freeze([...requested]),
    authoredImportTables: materialized.authoredImportTables,
    projectNamespaces: materialized.projectNamespaces,
    classScopes: materialized.classScopes,
    environmentFollowsInPlace: materialized.environmentFollowsInPlace,
    ...(materialized.singleFlightPublication === undefined
      ? {}
      : { singleFlightPublication: materialized.singleFlightPublication }),
    entry: owner.entry,
    entryPath: owner.entryPath,
    sourceModules: owner.sourceModules,
    authoredSiteBindings: materialized.authoredSiteBindings,
    authoredSiteAttributes: materialized.authoredSiteAttributes,
    signalFacts: materialized.signalFacts,
    receiverFacts,
    ...(clientRevisionAttachmentHooksV1(owner) === true
      ? { attachmentSupport: clientRevisionAttachmentSupportV1(owner) }
      : {}),
    ...(clientRevisionRuntimeTrackingV1(owner) === false
      ? { runtimeTracking: false as const }
      : {}),
    environmentNames: clientRevisionEnvironmentNamesV1(owner),
  });
  CLIENT_REVISION_PUBLICATION_OWNERS.set(publication, owner);
  return publication;
}

/**
 * Finalize an authenticated materialization after acceptance. This is the one
 * seam allowed to mint a V2 claim: it proves that the supplied publication is
 * the exact materialization of the supplied pre-accept compiler owner before
 * binding accepted target/plan bytes.
 */
export function certifyClientRevisionPublicationOwnerV2(input: {
  readonly owner: ClientRevisionClaimOwnerV1;
  readonly publication: ClientRevisionPublicationOwnerV1;
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly applicationPlan: CurrentClientApplicationPlanV1;
}): CertifiedClientRevisionPublicationOwnerV2 {
  if (
    !isAuthenticClientRevisionClaimOwnerV1(input.owner) ||
    CLIENT_REVISION_PUBLICATION_OWNERS.get(input.publication) !== input.owner
  ) {
    throw new TypeError(
      "client revision certification requires its exact compiler materialization",
    );
  }
  const sourceTarget = certifiedSourceTargetV1(input.sourceTarget);
  const applicationPlan = currentClientApplicationPlanV1(input.applicationPlan);
  const context = CLIENT_CLAIM_COMPILE_CONTEXT.get(input.owner);
  if (context === undefined || applicationPlan.imageId !== input.publication.compilerExecutionId) {
    throw new TypeError("client revision certification differs from its compiled publication");
  }
  return Object.freeze({
    ...input.publication,
    claimManifest: clientRevisionClaimManifestV2({
      preaccept: input.owner.manifest,
      sourceTarget,
      applicationPlan,
    }),
  });
}

export async function materializeClientRevisionClaimOwnerV1(
  owner: ClientRevisionClaimOwnerV1,
  observe?: (event: ClientRevisionMaterializationEventV1) => void,
): Promise<EmittedModule> {
  return (await materializeClientRevisionLinkOwnerV1(owner, observe)).module;
}

function clientRevisionPartitionOwnersV1(
  owner: ClientRevisionClaimOwnerV1,
): readonly ClientCompiledOwnerV1[] {
  const owners: ClientCompiledOwnerV1[] = [];
  const visit = (node: ClientArtifactPartitionNodeV1 | undefined): void => {
    if (node === undefined) return;
    if (node.kind === "leaf") owners.push(node.module);
    else for (const child of node.children) visit(child);
  };
  visit(CLIENT_ARTIFACT_PARTITIONS.get(owner)?.root);
  return owners;
}

/**
 * Attachment support tables of a client owner's compiled partitions by declaration slot.
 * Empty when the owner was
 * compiled without `execution.attachmentHooks`. The executable owner authority covers them.
 */
export function clientRevisionAttachmentSupportV1(
  owner: ClientRevisionClaimOwnerV1,
): ReturnType<typeof clientAttachmentSupportV1> {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("attachment support requires authenticated compiler output");
  }
  return clientAttachmentSupportV1(clientRevisionPartitionOwnersV1(owner));
}

/**
 * The environment names a client owner's code reads with a literal key, sorted and unique: its
 * compiled partitions' chunks ({@link clientEnvironmentNamesV1}) and its client NF record's units
 * ({@link unitEnvironmentReadNamesV1}). Both are facts the compile produced; nothing is parsed.
 */
function clientRevisionEnvironmentNamesV1(owner: ClientRevisionClaimOwnerV1): readonly string[] {
  const compiled = clientEnvironmentNamesV1(clientRevisionPartitionOwnersV1(owner));
  const record = CLIENT_APPLICATION_CLIENTS.get(owner);
  if (record === undefined) return compiled;
  return Object.freeze(
    [...new Set([...compiled, ...unitEnvironmentReadNamesV1(record.units.values())])].sort(),
  );
}

/**
 * Restart snapshot units of a client owner's compiled partitions: each partition's browser
 * compile unit, each partition's native SSR compile unit when it carries SSR output, the scans
 * each partition's SSR owner link consumed, and the scans of the browser links: the whole-root link
 * and the projected island link. An SSR project whose App renders the Router has both. A partition
 * without a unit is compiled at restart; a link without scans scans again.
 */
export function clientRevisionCompileUnitsV1(
  owner: ClientRevisionClaimOwnerV1,
): readonly Uint8Array[] {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("client compile units require authenticated compiler output");
  }
  const partitions = clientRevisionPartitionOwnersV1(owner);
  const units = [
    ...partitions.map(clientCompiledOwnerCompileUnitV1),
    ...partitions.map(nativeUiServerCompileUnitV1),
    ...partitions.map(nativeUiServerLinkScanUnitV1),
  ].filter((unit) => unit !== undefined);
  const linked = CLIENT_REVISION_LINKED_MODULES.get(owner);
  const island = CLIENT_UI_ISLAND_BROWSERS.get(owner);
  const wholeScans = linked === undefined ? undefined : clientLinkScanCompileUnitV1(linked);
  if (wholeScans !== undefined) units.push(wholeScans);
  const islandScans = island === undefined ? undefined : nativeUiIslandLinkScanUnitV1(island);
  if (islandScans !== undefined) units.push(islandScans);
  return units;
}

/** Whether every current partition retains its native SSR compiler output. */
export function clientRevisionHasUiServerUnitsV1(owner: ClientRevisionClaimOwnerV1): boolean {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("UI server unit lookup requires authenticated compiler output");
  }
  const owners = clientRevisionPartitionOwnersV1(owner);
  return owners.length > 0 && owners.every(hasNativeUiServerUnitV1);
}

/**
 * Both UI projections of one client claim owner, composed only from its
 * retained partitions: the browser publication materialization and the linked
 * native SSR units. Cold and affected owners take this same path.
 */
export async function composeClientRevisionUiEmissionV1(
  owner: ClientRevisionClaimOwnerV1,
  input: Readonly<{
    sourceRoster: AuthoredSiteRoster;
    runtimeSpecifier: string;
    clientDeclarationSlots?: readonly string[];
    serverOwnedDeclarationSlots?: readonly string[];
    /** A restart restore attempt's guard (`composeNativeUiEmissionV1`). */
    restoreGuard?: ClientRestoreGuardV1;
    /** The attempt's stored chunk scans, which the island link reads under `restoreGuard`. */
    restoredScans?: ReadonlyMap<string, unknown>;
  }>,
): Promise<Readonly<{ browser: ClientUiBrowserEmissionV1; server: NativeUiServerEmissionV1 }>> {
  if (!isAuthenticClientRevisionClaimOwnerV1(owner)) {
    throw new TypeError("UI composition requires authenticated compiler output");
  }
  const owners = clientRevisionPartitionOwnersV1(owner);
  // The SSR link reads only the owners' retained units, so it runs while the browser module links.
  // Composition awaits it after the browser link and its own checks, which keep their precedence.
  const serverLink = startNativeUiServerLinkV1({
    owners,
    entry: owner.entry,
    runtimeSpecifier: input.runtimeSpecifier,
    sourceRosterId: input.sourceRoster.rosterId,
  });
  serverLink.catch(() => undefined);
  if (
    input.clientDeclarationSlots !== undefined &&
    !input.clientDeclarationSlots.includes(owner.entry)
  ) {
    ISLAND_PUBLICATIONS.add(owner);
  }
  const publication = await materializeClientRevisionPublicationOwnerV1(owner);
  const linked =
    publication.cold === undefined ? undefined : await materializeClientRevisionLinkOwnerV1(owner);
  const emitted = await composeNativeUiEmissionV1({
    ...CLIENT_SOURCE_MAP_BINDINGS.get(owner),
    owners,
    ...(CLIENT_CLAIM_COMPILE_CONTEXT.get(owner)?.clientEcosystemBuilder === undefined
      ? {}
      : {
          ecosystemBuilder: CLIENT_CLAIM_COMPILE_CONTEXT.get(owner)!.clientEcosystemBuilder,
        }),
    serverLink,
    entry: owner.entry,
    entryCarrier: clientRevisionEntryCarrierV1(owner),
    sourceRoster: input.sourceRoster,
    browser: Object.freeze({
      cold: linked?.module,
      library: publication.library,
      ecosystem: publication.ecosystem,
      dynamicModules: publication.dynamicModules,
    }),
    runtimeSpecifier: input.runtimeSpecifier,
    ...(input.clientDeclarationSlots === undefined
      ? {}
      : {
          clientDeclarationSlots: input.clientDeclarationSlots,
          serverOwnedDeclarationSlots: input.serverOwnedDeclarationSlots ?? [],
        }),
    ...(input.restoreGuard === undefined ? {} : { restoreGuard: input.restoreGuard }),
    ...(input.restoreGuard === undefined || input.restoredScans === undefined
      ? {}
      : { restoredScans: input.restoredScans }),
  });
  const browser = emitted.browser;
  CLIENT_UI_ISLAND_BROWSERS.set(owner, browser);
  CLIENT_UI_BROWSER_MODULES.set(
    owner,
    Object.freeze(
      [
        browser.cold,
        browser.library,
        ...(browser.ecosystem === undefined ? [] : [browser.ecosystem]),
        ...browser.dynamicModules,
      ].map(requireAuthenticEmittedModule),
    ),
  );
  return emitted;
}

/** Whitespace and empty string are absent, never a tenant identity. */
export function injectedTenantId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export interface AssembleRevisionInput {
  readonly emit: EmitRevisionOutput;
  readonly image: PublishedClientImage;
  readonly projectId: string;
  readonly entry: SlotId;
  readonly ecosystemTouched?: readonly string[];
  readonly patch?: {
    readonly compilerExecutionId: `b3:${string}`;
    readonly predecessorImageId: ReleaseImageId;
    readonly retryOfImageId?: ReleaseImageId;
    readonly deltas: readonly {
      readonly slot: SlotId;
      readonly module: EmittedModule;
      readonly retryOf?: string;
    }[];
    readonly removed: readonly SlotId[];
    readonly ecosystemTouched?: readonly string[];
    readonly sourceTarget?: CertifiedSourceTargetV1;
    readonly applicationPlan?: CurrentClientApplicationPlanV1;
    readonly signalPlan?: RuntimeSignalPlanV1;
  };
}

function moduleRef(mod: EmittedModule): { readonly url: string; readonly hash: string } {
  return { url: mod.url, hash: mod.hash };
}

/**
 * Assemble a `RevisionManifest` from an emit result and a published image.
 *
 * There is no `executor` field. It used to be
 * `partition.executorFor(projectId)` — deliberately not inferred from the emit,
 * because a solid-shaped emit for an unlisted project was still
 * `"interpreter"`. With one client backend there is no unlisted project and
 * nothing left to discriminate, so the field is removed rather than pinned to a
 * constant `"solid"`.
 */
export function assembleRevisionManifest(
  input: AssembleRevisionInput,
): RevisionManifest | PatchManifest {
  const library = [moduleRef(input.emit.library)];
  if (input.emit.ecosystem !== undefined) library.push(moduleRef(input.emit.ecosystem));
  const libraryBinding =
    input.emit.ecosystem === undefined
      ? undefined
      : libraryBindingFromBytes(input.emit.ecosystem.bytes);
  const base: RevisionManifest = {
    imageId: input.image.imageId,
    projectId: input.projectId,
    library: Object.freeze(library.map((ref) => Object.freeze(ref))),
    cold: Object.freeze(moduleRef(input.emit.cold)),
    entry: input.entry,
    ecosystemTouched: Object.freeze([
      ...(input.ecosystemTouched ?? input.patch?.ecosystemTouched ?? input.emit.ecosystemTouched),
    ]),
    authoredImportTables: input.emit.authoredImportTables,
    projectNamespaces: input.emit.projectNamespaces,
    ...(libraryBinding === undefined ? {} : { libraryBinding }),
    ...(input.emit.nativeSingleFlightPublicationEmission === undefined
      ? {}
      : { singleFlightPublication: input.emit.nativeSingleFlightPublicationEmission }),
  };
  if (
    input.patch === undefined ||
    input.patch.sourceTarget === undefined ||
    input.patch.applicationPlan === undefined ||
    input.patch.signalPlan === undefined
  )
    return Object.freeze(base);

  // ANNOTATED, not inferred. `Object.freeze(<literal>)` infers its own type parameter, so an
  // unannotated literal gets no excess/missing property check and is then checked against the
  // `RevisionManifest | PatchManifest` union - which it satisfies as a `RevisionManifest` no matter
  // which patch fields it omits. Missing certified application facts must fail here rather than
  // was refused by `admitPatchManifest` at RUNTIME instead. The annotation is the chokepoint.
  const patch: PatchManifest = {
    ...base,
    compilerExecutionId: input.patch.compilerExecutionId,
    predecessorImageId: input.patch.predecessorImageId,
    ...(input.patch.retryOfImageId === undefined
      ? {}
      : { retryOfImageId: input.patch.retryOfImageId }),
    deltas: Object.freeze(
      input.patch.deltas.map(({ slot, module, retryOf }) =>
        Object.freeze({
          slot,
          ...moduleRef(module),
          ...(retryOf === undefined ? {} : { retryOf }),
        }),
      ),
    ),
    removed: Object.freeze([...input.patch.removed]),
    sourceTarget: input.patch.sourceTarget,
    applicationPlan: currentClientApplicationPlanV1(input.patch.applicationPlan),
    signalPlan: runtimeSignalPlanV1(input.patch.signalPlan),
  };
  return Object.freeze(patch);
}

export interface CompileRevisionPorts {
  readonly publish: (
    modules: readonly EmittedModule[],
    nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact,
  ) => Promise<PublishedClientImage>;
}

interface CompileRevisionPredecessorBase {
  readonly imageId: ReleaseImageId;
  /** Absent means attribution was not proven complete and forces a cold revision. */
  readonly changed?: readonly SlotId[];
  readonly departed: readonly SlotId[];
  readonly ecosystemTouched?: readonly string[];
  readonly nativeSolidDataProjection?: NativeSolidDataCompileWitness;
  readonly nativeRouterActions?: NativeRouterActionProjectionInput;
}

type CompileRevisionPredecessor = CompileRevisionPredecessorBase & {
  readonly project?: NormProject;
  readonly retryOfImageId?: ReleaseImageId;
  readonly retryAttempts?: ReadonlyMap<SlotId, number>;
};

export interface CompileRevisionInput {
  readonly admissionConfiguration?: AdmissionConfigurationV1;
  readonly project: NormProject;
  readonly authoredSiteRoster?: AuthoredSiteRoster;
  /** Authored-state evidence of an accepted interpreted successor. */
  readonly interpretedTransition?: ClientInterpretedTransitionV1;
  /**
   * The owner phase's interpreted client successor: prepares the record at emission from
   * the served library identity and this revision's transport, projected from its lane input.
   * Absent, the plan prepares cold.
   */
  readonly interpretedClientRecord?: (
    installedLibraryIdOf: InstalledLibraryIdOf,
    transport: InterpretedClientTransportV1,
  ) => PreparedNfRecord;
  readonly projectId: string;
  /** The configured entry module, the entry resolver's preferred module. */
  readonly preferredModule?: string;
  /** Exact authenticated bytes for URL targets admitted into this revision image. */
  readonly authenticatedModules?: ReadonlyMap<string, EmittedModule>;
  readonly ports: CompileRevisionPorts;
  readonly predecessor?: CompileRevisionPredecessor;
  /** Exact server references admitted against this project before client emission. */
  readonly admittedServerReferences?: AdmittedServerReferences;
  readonly predecessorAdmittedServerReferences?: AdmittedServerReferences;
  /** Exact entity names carried by the corresponding admitted server artifact. */
  readonly admittedEntityNames?: readonly string[];
  /**
   * Exact immutable source-fact → NF occurrence → server-reference proof. Compilation re-admits the
   * witness against `project` before any query census reaches the client lane;
   * a raw prederived census is not a compile authority.
   */
  readonly nativeSolidDataProjection?: NativeSolidDataCompileWitness;
  /** Router-action/reference candidates admitted independently from ReleaseImage. */
  readonly nativeRouterActions?: NativeRouterActionProjectionInput;
  /** Wrap the executable entry in the generated `karst/helm` root. */
  readonly helmRoot?: boolean;
  readonly authoredSourceMaps?: boolean;
  /** Explicit compile authority; absent refuses only when an ecosystem bundle is actually needed. */
  readonly clientEcosystemBuilder?: EcosystemBundleBuilder;
  /** Exact accepted material supplied by recovery; using it never invokes the ecosystem builder. */
  readonly ecosystemOverride?: EmittedModule;
  /** Acceptance captures only a candidate that its composed builder already persisted. */
  readonly onEcosystemCandidate?: (identity: EcosystemCandidateIdentityV1 | undefined) => void;
  /** Also compile every owner with the native SSR backend from the same compiler invocation. */
  readonly compileUiServer?: boolean;
}

/**
 * Runtime operation closures are per cold boot. A warm patch may reuse them
 * only when the predecessor and successor admit the exact same operation
 * roster. A Router tree/query projection is executable compile input too, so a
 * changed projection must cold-boot instead of reusing predecessor bindings.
 */
function nativeRouterTreeRostersMatch(
  current: NativeRouterTreeProjectionInput | undefined,
  predecessor: NativeRouterTreeProjectionInput | undefined,
): boolean {
  return JSON.stringify(current ?? null) === JSON.stringify(predecessor ?? null);
}

/** Reuse an authored Router only while its exact construction inputs are unchanged. */
export function nativeRouterTreeAllowsWarmPatch(
  current: NativeRouterTreeProjectionInput | undefined,
  predecessor: NativeRouterTreeProjectionInput | undefined,
  changed: readonly SlotId[] | undefined,
  currentConstruction: readonly SlotId[],
  predecessorConstruction: readonly SlotId[],
): boolean {
  if (!nativeRouterTreeRostersMatch(current, predecessor)) return false;
  if (JSON.stringify(currentConstruction) !== JSON.stringify(predecessorConstruction)) return false;
  const coldOwners = new Set<SlotId>([...currentConstruction, ...predecessorConstruction]);
  return !(changed ?? []).some((slot) => coldOwners.has(slot));
}

function laneClientInput(input: {
  readonly project: NormProject;
  readonly serverRenderedIslands: boolean;
  /** The complete project when `project` omits server-only modules; verified, not compiled. */
  readonly verificationProject?: NormProject;
  readonly authoredSiteRoster?: AuthoredSiteRoster;
  readonly projectId: string;
  readonly preferredModule?: string;
  /** The admission configuration's `routing`; every caller states it. */
  readonly routing: RoutingConfigurationV1 | undefined;
  readonly authenticatedModules?: CompileRevisionInput["authenticatedModules"];
  readonly admittedServerReferences?: AdmittedServerReferences;
  readonly nativeRouterQueries?: NativeRouterQueryCensusInput;
  readonly nativeRouterTree?: NativeRouterTreeProjectionInput;
  readonly nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
  readonly nativeRouterActionEmission?: NativeRouterActionEmissionProjectionInput;
  readonly nativeRouterActions?: NativeRouterActionProjectionInput;
  readonly admittedEntityNames?: readonly string[];
  readonly helmRoot?: boolean;
  readonly authoredSourceMaps?: boolean;
  readonly attachmentHooks?: boolean;
  readonly runtimeTracking?: boolean;
  readonly barrels?: EmitRevisionInput["barrels"];
  readonly restoreGuard?: ClientRestoreGuardV1;
  readonly modulePlans?: (plans: ClientModulePlansV1) => void;
}): EmitRevisionInput {
  return clientInputForRevision({
    project: input.project,
    ...(input.serverRenderedIslands ? { serverRenderedIslands: true } : {}),
    ...(input.barrels === undefined ? {} : { barrels: input.barrels }),
    ...(input.verificationProject === undefined
      ? {}
      : { verificationProject: input.verificationProject }),
    authoredSiteRoster: input.authoredSiteRoster,
    projectId: input.projectId,
    authoredSourceMaps: input.authoredSourceMaps,
    ...(input.attachmentHooks === true ? { attachmentHooks: true } : {}),
    ...(input.runtimeTracking === false ? { runtimeTracking: false } : {}),
    ...(input.preferredModule === undefined ? {} : { preferredModule: input.preferredModule }),
    routing: input.routing,
    authenticatedModules: input.authenticatedModules,
    ...(input.admittedServerReferences === undefined
      ? {}
      : { admittedServerReferences: input.admittedServerReferences }),
    ...(input.nativeRouterQueries === undefined
      ? {}
      : { nativeRouterQueries: input.nativeRouterQueries }),
    ...(input.nativeRouterTree === undefined ? {} : { nativeRouterTree: input.nativeRouterTree }),
    ...(input.nativeSolidDataOperations === undefined
      ? {}
      : { nativeSolidDataOperations: input.nativeSolidDataOperations }),
    ...(input.nativeRouterActionEmission === undefined
      ? {}
      : { nativeRouterActionEmission: input.nativeRouterActionEmission }),
    ...(input.nativeRouterActions === undefined
      ? {}
      : { nativeRouterActions: input.nativeRouterActions }),
    ...(input.admittedEntityNames === undefined
      ? {}
      : { admittedEntityNames: input.admittedEntityNames }),
    ...(input.helmRoot === true ? { helmRoot: true } : {}),
    ...(input.restoreGuard === undefined ? {} : { restoreGuard: input.restoreGuard }),
    ...(input.modulePlans === undefined ? {} : { modulePlans: input.modulePlans }),
  });
}

export interface AdmittedNativeClientInput {
  readonly revision: EmitRevisionInput;
  readonly nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
}

/**
 * Re-admit the complete native source projection and derive its one client input/artifact pair,
 * through the production lane (`revisionLaneInputV1`) under the default admission configuration.
 */
export async function admittedNativeClientInput(input: {
  readonly project: NormProject;
  readonly authoredSiteRoster?: AuthoredSiteRoster;
  readonly projectId: string;
  readonly preferredModule?: string;
  readonly admittedServerReferences?: AdmittedServerReferences;
  readonly nativeSolidDataProjection?: NativeSolidDataCompileWitness;
  readonly nativeRouterActions?: NativeRouterActionProjectionInput;
  readonly admittedEntityNames?: readonly string[];
  /** Wrap the executable entry in the generated `karst/helm` root. */
  readonly helmRoot?: boolean;
  readonly authoredSourceMaps?: boolean;
  readonly attachmentHooks?: boolean;
  readonly runtimeTracking?: boolean;
  readonly barrels?: EmitRevisionInput["barrels"];
}): Promise<AdmittedNativeClientInput> {
  const routing = input.nativeSolidDataProjection?.routing.routing;
  const lane = await revisionLaneInputV1({
    project: input.project,
    admissionConfiguration: Object.freeze({
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ...(routing === undefined ? {} : { routing }),
      ...(input.attachmentHooks === true ? { attachmentHooks: true } : {}),
      ...(input.runtimeTracking === false ? { runtimeTracking: false as const } : {}),
    }),
    ...(input.authoredSiteRoster === undefined
      ? {}
      : { authoredSiteRoster: input.authoredSiteRoster }),
    projectId: input.projectId,
    ...(input.preferredModule === undefined ? {} : { preferredModule: input.preferredModule }),
    ...(input.admittedServerReferences === undefined
      ? {}
      : { admittedServerReferences: input.admittedServerReferences }),
    ...(input.nativeSolidDataProjection === undefined
      ? {}
      : { nativeSolidDataProjection: input.nativeSolidDataProjection }),
    ...(input.nativeRouterActions === undefined
      ? {}
      : { nativeRouterActions: input.nativeRouterActions }),
    ...(input.admittedEntityNames === undefined
      ? {}
      : { admittedEntityNames: input.admittedEntityNames }),
    ...(input.helmRoot === true ? { helmRoot: true } : {}),
    ...(input.authoredSourceMaps === undefined
      ? {}
      : { authoredSourceMaps: input.authoredSourceMaps }),
    ...(input.barrels === undefined ? {} : { barrels: input.barrels }),
  });
  return Object.freeze({
    revision: lane.clientInput,
    ...(lane.nativeSolidDataOperations === undefined
      ? {}
      : { nativeSolidDataOperations: lane.nativeSolidDataOperations }),
  });
}

/**
 * Compile chain: lane input → emit → admit the three modules as an image id →
 * assemble the revision manifest. The caller publishes the manifest after WAL
 * append.
 *
 * This ALWAYS compiles. It used to resolve an executor first and
 * `return undefined` for an interpreter project, and then resolve a second
 * partition lookup whose miss returned `undefined` again. Both were "success
 * with no compiled image" — the first honestly, the second by accident (a
 * fixture-name/`prj_`-hash key miss looked exactly like an interpreter). The
 * return type is now non-optional, so neither shape is representable: every
 * admitted client project produces a manifest or throws a coded
 * `ClientCompileError`.
 */
export async function compileRevisionImage(input: CompileRevisionInput): Promise<RevisionManifest> {
  const barrels = input.clientEcosystemBuilder?.barrels;
  return emitPreparedRevisionImageV1(
    await prepareRevisionImageV1(barrels === undefined ? input : { ...input, barrels }),
    input,
  );
}

/** Inputs that decide one complete client revision's exact lane input. */
export type PrepareRevisionImageInputV1 = Pick<
  CompileRevisionInput,
  | "project"
  | "admissionConfiguration"
  | "authoredSiteRoster"
  | "interpretedTransition"
  | "interpretedClientRecord"
  | "projectId"
  | "preferredModule"
  | "authenticatedModules"
  | "admittedServerReferences"
  | "admittedEntityNames"
  | "nativeSolidDataProjection"
  | "nativeRouterActions"
  | "helmRoot"
  | "authoredSourceMaps"
> & {
  readonly serverAnalysisFrame?: ServerAnalysisFrameV1;
  /**
   * Modules the client compile omits: HTTP handler modules and the modules only they reach.
   * Source identities still name them; no partition does.
   */
  readonly serverOnlyPaths?: readonly string[];
  /** The library partition's barrel table: the client binds each mapped import to its defining root. */
  readonly barrels?: EmitRevisionInput["barrels"];
  /**
   * A restart restore attempt's guard: the Router route correspondence check is skipped
   * (`clientInputForRevision`).
   */
  readonly restoreGuard?: ClientRestoreGuardV1;
  /**
   * The provider's retained interpreted transport contributions: they adopt the lane input's module
   * plans, so the next edit's transport reuses them (`InterpretedClientContributionsV1.adoptPlans`).
   */
  readonly interpretedContributions?: InterpretedClientContributionsV1;
};

/** Emission-only authority; none of these fields may change the prepared lane input. */
export type EmitPreparedRevisionImageInputV1 = Pick<
  CompileRevisionInput,
  | "ports"
  | "clientEcosystemBuilder"
  | "ecosystemOverride"
  | "onEcosystemCandidate"
  | "compileUiServer"
> & {
  /**
   * Restart snapshot compile outputs of both projections; the caller checks the resulting client
   * and server artifacts.
   */
  readonly restoredCompileJobs?: ClientCompileJobRestoreV1;
  /** Exact compiler recipe authority loaded from accepted delivery material. */
  readonly acceptedClientHash?: string;
  /** The accepted publication's full client module hash; restored link scans are promoted only on a match. */
  readonly acceptedClientModuleHash?: string;
  /**
   * The preparation's signal. The client compile reads it after each awaited step and rejects with
   * `ClientEmissionCancelledError` once it aborted.
   */
  readonly signal?: AbortSignal;
  /** Called once every compile job is sent to the transform Worker, before any reply is read. */
  readonly jobsIssued?: () => void;
};

/**
 * Exact complete client compiler input, prepared before any emission. The
 * roster names authored library requests. An empty roster can still build the
 * stable partition link for its fixed eager runtime core.
 */
export interface PreparedRevisionImageV1 {
  readonly projectId: string;
  readonly nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
  readonly requestedEcosystemSpecifiers: readonly string[];
}

const PREPARED_REVISION_IMAGES = new WeakMap<
  PreparedRevisionImageV1,
  Readonly<{
    input: PrepareRevisionImageInputV1;
    clientInput: EmitRevisionInput;
  }>
>();

/**
 * Compiler preparation for a complete revision: witness admission, Router tree,
 * native operation assembly, lane input and ecosystem roster. No Babel,
 * esbuild, bundling or publication work runs here.
 */
export async function prepareRevisionImageV1(
  inputValue: PrepareRevisionImageInputV1,
): Promise<PreparedRevisionImageV1> {
  const input: PrepareRevisionImageInputV1 = Object.freeze({
    project: inputValue.project,
    ...(inputValue.barrels === undefined ? {} : { barrels: inputValue.barrels }),
    ...(inputValue.serverAnalysisFrame === undefined
      ? {}
      : { serverAnalysisFrame: inputValue.serverAnalysisFrame }),
    ...(inputValue.serverOnlyPaths === undefined || inputValue.serverOnlyPaths.length === 0
      ? {}
      : { serverOnlyPaths: inputValue.serverOnlyPaths }),
    ...(inputValue.admissionConfiguration === undefined
      ? {}
      : { admissionConfiguration: inputValue.admissionConfiguration }),
    projectId: inputValue.projectId,
    authoredSourceMaps:
      inputValue.authoredSourceMaps ??
      inputValue.admissionConfiguration?.authoredSourceMaps ??
      false,
    ...(inputValue.interpretedTransition === undefined
      ? {}
      : { interpretedTransition: inputValue.interpretedTransition }),
    ...(inputValue.interpretedClientRecord === undefined
      ? {}
      : { interpretedClientRecord: inputValue.interpretedClientRecord }),
    ...(inputValue.authoredSiteRoster === undefined
      ? {}
      : { authoredSiteRoster: inputValue.authoredSiteRoster }),
    ...(inputValue.preferredModule === undefined
      ? {}
      : { preferredModule: inputValue.preferredModule }),
    ...(inputValue.authenticatedModules === undefined
      ? {}
      : { authenticatedModules: inputValue.authenticatedModules }),
    ...(inputValue.admittedServerReferences === undefined
      ? {}
      : { admittedServerReferences: inputValue.admittedServerReferences }),
    ...(inputValue.admittedEntityNames === undefined
      ? {}
      : { admittedEntityNames: inputValue.admittedEntityNames }),
    ...(inputValue.nativeSolidDataProjection === undefined
      ? {}
      : { nativeSolidDataProjection: inputValue.nativeSolidDataProjection }),
    ...(inputValue.nativeRouterActions === undefined
      ? {}
      : { nativeRouterActions: inputValue.nativeRouterActions }),
    ...(inputValue.helmRoot === true ? { helmRoot: true } : {}),
    ...(inputValue.restoreGuard === undefined ? {} : { restoreGuard: inputValue.restoreGuard }),
  });
  // Reinstated deliberately. `createExecutorPartition([input.projectId])`
  // rejected an empty id with a `RangeError`, and the removed try/catch around
  // it wrapped that as a coded `ClientCompileError` — so deleting the partition
  // deleted a validation nothing else performed, and an empty id would have
  // assembled a manifest with `projectId: ""`. That is not cosmetic: the
  // manifest's projectId is identity-bearing, it names the project every live
  // cell key is scoped under, and an empty one would be accepted by both wire
  // admissions (`stringValue(..., false)` guards the OBJECT wire's projectId,
  // but the byte codec's `lp()` happily encodes an empty string). Refuse here,
  // which is where the check belongs now that there is no partition to borrow
  // it from. The `RangeError` cause is preserved so the failure still reports
  // as a range violation rather than as an anonymous transform error.
  if (input.projectId.trim() === "") {
    throw new ClientCompileError(
      "<projectId>",
      "transform",
      "revision projectId is empty",
      new RangeError("revision projectId must be a non-empty id"),
    );
  }
  const contributions = inputValue.interpretedContributions;
  const { clientInput, nativeSolidDataOperations } = await revisionLaneInputV1(
    input,
    contributions === undefined ? undefined : (plans) => contributions.adoptPlans(plans),
  );
  // Interpreted modules are planned now (coded admission refusals) and prepared at emission, once
  // the served library modules they bind are known. They never enter a compile job.
  // The client NF record omits the server-only modules the compiled client omits:
  // HTTP route files and the modules only their handlers reach.
  const plan = planApplicationClient({
    project: fileRouteClientProjectV1(
      input.project,
      input.admissionConfiguration?.routing,
      new Set(input.serverOnlyPaths),
    ),
    defaults: input.admissionConfiguration ?? {
      defaultExecutor: uniformHostExecutorsV1("esm"),
      interpreterProfile: "relaxed",
    },
    ssr: input.admissionConfiguration?.ssr ?? false,
    entry: clientInput.entryCarrier ?? clientInput.entry,
  });
  const applicationInput: EmitRevisionInput =
    plan === undefined
      ? clientInput
      : Object.freeze({
          ...clientInput,
          interpretedClient: Object.freeze({
            slots: plan.slots,
            prepare: (ids: InstalledLibraryIdOf) => {
              const transport = interpretedClientTransportOfLaneInputV1(clientInput);
              return input.interpretedClientRecord === undefined
                ? plan.prepare(ids, transport)
                : input.interpretedClientRecord(ids, transport);
            },
          }),
        });
  const requestedEcosystemSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(
    clientInput.foreignSpecifiers,
  );
  const prepared = Object.freeze({
    projectId: input.projectId,
    ...(nativeSolidDataOperations === undefined ? {} : { nativeSolidDataOperations }),
    requestedEcosystemSpecifiers,
  });
  PREPARED_REVISION_IMAGES.set(prepared, Object.freeze({ input, clientInput: applicationInput }));
  return prepared;
}

/** The complete revision's lane input and native data operations (cold image and warm transport). */
async function revisionLaneInputV1(
  input: PrepareRevisionImageInputV1,
  modulePlans?: (plans: ClientModulePlansV1) => void,
): Promise<
  Readonly<{
    clientInput: EmitRevisionInput;
    nativeSolidDataOperations: AdmittedNativeSolidDataOperationsArtifact | undefined;
  }>
> {
  const nativeSolidData =
    input.nativeSolidDataProjection === undefined
      ? undefined
      : await admitNativeSolidDataCompileWitness(input.nativeSolidDataProjection, input.project);
  const nativeRouterTree =
    input.nativeSolidDataProjection === undefined || nativeSolidData === undefined
      ? undefined
      : deriveNativeRouterTreeFromWitness({
          witness: input.nativeSolidDataProjection,
          ...(input.serverAnalysisFrame === undefined ? {} : { frame: input.serverAnalysisFrame }),
          ...(nativeRouterWitnessOwnerKindV1(input.nativeSolidDataProjection) === "generated-root"
            ? {
                generatedRootEntrySlot: resolveClientEntry(
                  input.project,
                  input.preferredModule,
                  input.nativeSolidDataProjection.routing.routing,
                ).slot,
              }
            : {}),
        });
  // Refuses a Router tree whose construction closure is not admissible.
  if (nativeRouterTree !== undefined) {
    deriveNativeRouterConstructionClosure(input.project, nativeRouterTree);
  }
  const nativeSolidDataOperations =
    nativeSolidData === undefined || nativeRouterTree === undefined
      ? undefined
      : assembleNativeSolidDataOperations({
          operationReferences: input.admittedServerReferences!,
          queryReferences: nativeSolidData.serverReferences,
          queryCensus: nativeSolidData.queryCensus,
          routerTree: nativeRouterTree,
          routerActions: input.nativeRouterActions!,
          optimisticMappings: nativeSolidData.optimisticMappings,
          ...(input.serverAnalysisFrame === undefined ? {} : { frame: input.serverAnalysisFrame }),
        });
  const clientProject = fileRouteClientProjectV1(
    input.project,
    input.admissionConfiguration?.routing,
    new Set(input.serverOnlyPaths),
  );
  const clientInput = laneClientInput({
    project: clientProject,
    serverRenderedIslands:
      input.admissionConfiguration?.ssr === true &&
      input.admissionConfiguration.defaultExecutor.client === "esm",
    ...(input.barrels === undefined ? {} : { barrels: input.barrels }),
    ...(clientProject === input.project ? {} : { verificationProject: input.project }),
    authoredSiteRoster: input.authoredSiteRoster,
    projectId: input.projectId,
    authoredSourceMaps: input.authoredSourceMaps,
    ...(input.admissionConfiguration?.attachmentHooks === true ? { attachmentHooks: true } : {}),
    ...(input.admissionConfiguration?.runtimeTracking === false ? { runtimeTracking: false } : {}),
    ...(input.preferredModule === undefined ? {} : { preferredModule: input.preferredModule }),
    routing: input.admissionConfiguration?.routing,
    authenticatedModules: input.authenticatedModules,
    ...(input.admittedServerReferences === undefined
      ? {}
      : { admittedServerReferences: input.admittedServerReferences }),
    ...(input.nativeRouterActions === undefined
      ? {}
      : { nativeRouterActions: input.nativeRouterActions }),
    ...(input.admittedEntityNames === undefined
      ? {}
      : { admittedEntityNames: input.admittedEntityNames }),
    ...(input.helmRoot === true ? { helmRoot: true } : {}),
    ...(input.restoreGuard === undefined ? {} : { restoreGuard: input.restoreGuard }),
    ...(modulePlans === undefined ? {} : { modulePlans }),
    ...(nativeSolidData === undefined
      ? {}
      : {
          nativeRouterQueries: nativeSolidData.queryCensus,
          nativeRouterTree,
          ...(nativeSolidDataOperations === undefined ? {} : { nativeSolidDataOperations }),
          nativeRouterActionEmission: nativeSolidData.actionEmission,
        }),
  });
  return Object.freeze({ clientInput, nativeSolidDataOperations });
}

/**
 * The interpreted client transport of one complete revision, through its lane input: the cold
 * image's. An edit builds it without the lane (`interpretedClientTransportOfAttemptV1`); the
 * differential check compares the two (`interpretedTransportCheck`).
 */
export async function laneInterpretedClientTransportV1(
  input: PrepareRevisionImageInputV1,
): Promise<InterpretedClientTransportV1> {
  const { clientInput } = await revisionLaneInputV1(input);
  return interpretedClientTransportOfLaneInputV1(clientInput);
}

/**
 * The interpreted client transport of one edit, from the admitted rows of its prepared server
 * attempt, or of the predecessor when the edit skipped the attempt, and no lane input. The compile
 * witness is admitted against the modules it read in the complete current project on every edit
 * (KST_COMPILE_WITNESS_INVALID): each server row then names current source, so a check of a server row against client
 * source repeats the derivation that read it. The Router tree, its construction closure and the
 * data assembly are the given authority's, not derived again.
 */
export async function interpretedClientTransportOfAttemptV1(input: {
  /** The complete current project. */
  readonly project: NormProject;
  readonly serverOnlyPaths: readonly string[];
  readonly routing: RoutingConfigurationV1 | undefined;
  readonly authoredSiteRoster: AuthoredSiteRoster | undefined;
  readonly witness: NativeSolidDataCompileWitness;
  readonly admittedServerReferences: AdmittedServerReferences;
  readonly nativeRouterActions: NativeRouterActionProjectionInput;
  readonly nativeRouterTree: NativeRouterTreeProjectionInput;
  readonly nativeSolidDataOperations: AdmittedNativeSolidDataOperationsArtifact;
  readonly admittedEntityNames: readonly string[];
  readonly barrels?: EmitRevisionInput["barrels"];
  /** The provider's retained module contributions; without them every module is derived. */
  readonly contributions?: InterpretedClientContributionsV1;
}): Promise<InterpretedClientTransportV1> {
  await admitNativeSolidDataCompileWitnessCorrespondenceV1(input.witness, input.project);
  workCount("client-revision.interpreted-transport");
  return interpretedClientTransportV1({
    project: input.project,
    serverOnlyPaths: input.serverOnlyPaths,
    routing: input.routing,
    authoredSiteRoster: input.authoredSiteRoster,
    admittedServerReferences: input.admittedServerReferences,
    census: input.witness.census,
    nativeRouterTree: input.nativeRouterTree,
    nativeSolidDataOperations: input.nativeSolidDataOperations,
    nativeRouterActions: input.nativeRouterActions,
    admittedEntityNames: input.admittedEntityNames,
    ...(input.barrels === undefined ? {} : { barrels: input.barrels }),
    ...(input.contributions === undefined ? {} : { contributions: input.contributions }),
  });
}

/**
 * The module path of the client entry carrier of `preparedImage`: the `entryPath` of the claim
 * owner its emission produces, known before that emission runs.
 */
export function preparedRevisionImageEntryPathV1(preparedImage: PreparedRevisionImageV1): string {
  const retained = PREPARED_REVISION_IMAGES.get(preparedImage);
  if (retained === undefined) {
    throw new TypeError("client entry path requires its exact compiler preparation");
  }
  return entryPathOfLaneInputV1(retained.clientInput);
}

/** The interpreted client transport `preparedImage`'s lane input carries (the cold image's). */
export function preparedRevisionImageInterpretedTransportV1(
  preparedImage: PreparedRevisionImageV1,
): InterpretedClientTransportV1 {
  const retained = PREPARED_REVISION_IMAGES.get(preparedImage);
  if (retained === undefined) {
    throw new TypeError("client transport requires its exact compiler preparation");
  }
  return interpretedClientTransportOfLaneInputV1(retained.clientInput);
}

function entryPathOfLaneInputV1(clientInput: EmitRevisionInput): string {
  const entrySlot = clientInput.entryCarrier ?? clientInput.entry;
  return entrySlot.slice(0, entrySlot.lastIndexOf("#"));
}

/** Emit, publish and seal exactly the lane input retained by `prepareRevisionImageV1`. */
export async function emitPreparedRevisionImageV1(
  preparedImage: PreparedRevisionImageV1,
  emission: EmitPreparedRevisionImageInputV1,
): Promise<RevisionManifest> {
  // No placement selects no island, so the whole root is linked and the manifest exists.
  return (await emitPreparedRevisionV1(preparedImage, emission)).manifest!;
}

/**
 * Emit the claim owner of exactly the lane input retained by `prepareRevisionImageV1`. With a
 * `uiPlacement` whose selection leaves the entry on the server the owner is an island publication:
 * its caller seals the UI plan (`composeClientRevisionUiEmissionV1`), which links the island
 * module, so this emission links no browser module and publishes no image.
 */
export async function emitPreparedClientRevisionClaimOwnerV1(
  preparedImage: PreparedRevisionImageV1,
  emission: EmitPreparedRevisionImageInputV1,
  uiPlacement: PreparedUiPlacementV1 | undefined,
): Promise<ClientRevisionClaimOwnerV1 | undefined> {
  return (await emitPreparedRevisionV1(preparedImage, emission, uiPlacement)).owner;
}

async function emitPreparedRevisionV1(
  preparedImage: PreparedRevisionImageV1,
  emission: EmitPreparedRevisionImageInputV1,
  uiPlacement?: PreparedUiPlacementV1,
): Promise<
  Readonly<{
    /** Absent for an island publication, which serves the UI plan's module. */
    manifest: RevisionManifest | undefined;
    owner: ClientRevisionClaimOwnerV1 | undefined;
  }>
> {
  const retained = PREPARED_REVISION_IMAGES.get(preparedImage);
  if (retained === undefined) {
    throw new TypeError("client revision emission requires its exact compiler preparation");
  }
  const { clientInput } = retained;
  const input = Object.freeze({
    ...retained.input,
    ports: emission.ports,
    ...(emission.clientEcosystemBuilder === undefined
      ? {}
      : { clientEcosystemBuilder: emission.clientEcosystemBuilder }),
    ...(emission.ecosystemOverride === undefined
      ? {}
      : { ecosystemOverride: emission.ecosystemOverride }),
    ...(emission.onEcosystemCandidate === undefined
      ? {}
      : { onEcosystemCandidate: emission.onEcosystemCandidate }),
  });
  const nativeSolidDataOperations = preparedImage.nativeSolidDataOperations;
  const requestedEcosystemSpecifiers = preparedImage.requestedEcosystemSpecifiers;

  const selection =
    uiPlacement === undefined || nativeSolidDataOperations === undefined
      ? undefined
      : uiClientSelectionV1(
          uiPlacement,
          nativeSolidDataOperations,
          clientInput.entry,
          clientInput.entryCarrier ?? clientInput.entry,
        );
  const island =
    selection !== undefined && !selection.clientDeclarationSlots.includes(clientInput.entry);
  if (island && emission.compileUiServer !== true) {
    throw new TypeError("an island publication requires the UI plan that links its module");
  }
  const compiled = island
    ? await emitRevisionUnlinked(
        clientInput,
        input.clientEcosystemBuilder,
        input.ecosystemOverride,
        emission.restoredCompileJobs,
        emission,
      )
    : await emitRevision(
        clientInput,
        input.clientEcosystemBuilder,
        input.ecosystemOverride,
        emission.restoredCompileJobs,
        emission.restoredCompileJobs === undefined ||
          emission.acceptedClientModuleHash === undefined
          ? undefined
          : { hash: emission.acceptedClientModuleHash, deferAcceptance: true },
        emission,
      );
  if (emission.compileUiServer === true) {
    if (input.clientEcosystemBuilder === undefined) {
      throw new TypeError("SSR compilation requires the installed compiler library");
    }
    await attachNativeUiServerUnitsV1({
      revision: clientInput,
      owners: compiled.linkOwners,
      ecosystemBuilder: input.clientEcosystemBuilder,
      ...(compiled.ecosystem === undefined ? {} : { ecosystem: compiled.ecosystem }),
      ...(emission.restoredCompileJobs === undefined
        ? {}
        : { restored: emission.restoredCompileJobs }),
    });
  }
  // An island publication has no `cold`: the UI plan links its module. The authored owner keeps its
  // complete library identity; only the served projection selects fewer roots.
  const emit: Omit<EmitRevisionOutput, "cold"> & { readonly cold?: EmittedModule } = compiled;
  let ecosystemIdentity: EcosystemCandidateIdentityV1 | undefined;
  if (input.onEcosystemCandidate !== undefined) {
    if (emit.ecosystem === undefined) {
      input.onEcosystemCandidate(undefined);
    } else {
      const options = Object.freeze({
        specifiers: clientInput.foreignSpecifiers,
        dev: false,
        libraryUrl: emit.library.url,
        libraryHash: emit.library.hash,
      });
      const identity = input.clientEcosystemBuilder?.candidateFor?.(options, emit.ecosystem);
      if (identity === undefined) {
        throw new ClientCompileError(
          "<ecosystem>",
          "transpile",
          "ecosystem candidate was not persisted before acceptance",
        );
      }
      ecosystemIdentity = identity;
      input.onEcosystemCandidate(identity);
    }
  }
  if (
    ecosystemIdentity === undefined &&
    emit.ecosystem !== undefined &&
    input.clientEcosystemBuilder?.candidateFor !== undefined
  ) {
    ecosystemIdentity = input.clientEcosystemBuilder.candidateFor(
      Object.freeze({
        specifiers: clientInput.foreignSpecifiers,
        dev: false,
        libraryUrl: emit.library.url,
        libraryHash: emit.library.hash,
      }),
      emit.ecosystem,
    );
  }
  if (
    ecosystemIdentity !== undefined &&
    (ecosystemIdentity.sortedRequestedSpecifiers.length !== requestedEcosystemSpecifiers.length ||
      ecosystemIdentity.sortedRequestedSpecifiers.some(
        (specifier, index) => specifier !== requestedEcosystemSpecifiers[index],
      ))
  ) {
    throw new ClientCompileError(
      "<ecosystem>",
      "transpile",
      "persisted ecosystem candidate does not match the exact compiler request",
    );
  }
  // Final source certification and runtime correspondence exist only after acceptance. The
  // pre-accept compiler therefore publishes a complete cold image (an island publication's comes
  // from its UI plan seal) and never rematches authored sites or manufactures patch authority from
  // predecessor compiler observations.
  const manifest =
    emit.cold === undefined
      ? undefined
      : assembleRevisionManifest({
          emit: { ...emit, cold: emit.cold },
          image: await input.ports.publish(
            [
              ...new Map(
                [
                  emit.cold,
                  emit.library,
                  ...(emit.ecosystem === undefined ? [] : [emit.ecosystem]),
                  ...emit.dynamicModules,
                ].map((module) => [module.hash, module]),
              ).values(),
            ],
            nativeSolidDataOperations,
          ),
          projectId: clientInput.projectId,
          entry: clientInput.entry,
        });
  const coldArtifact =
    emit.cold === undefined ? undefined : frozenAuthenticEmittedModule(emit.cold);
  const runtime = frozenAuthenticEmittedModule(emit.library);
  const ecosystemModule =
    emit.ecosystem === undefined ? undefined : frozenAuthenticEmittedModule(emit.ecosystem);
  const ecosystem =
    ecosystemIdentity === undefined ||
    ecosystemModule === undefined ||
    runtime === undefined ||
    ecosystemIdentity.ecosystemModuleHash !== ecosystemModule.hash ||
    ecosystemIdentity.baseClientLibraryHash !== runtime.hash
      ? undefined
      : Object.freeze({
          identity: Object.freeze({
            ...ecosystemIdentity,
            sortedRequestedSpecifiers: Object.freeze([
              ...ecosystemIdentity.sortedRequestedSpecifiers,
            ]),
          }),
          module: ecosystemModule,
          library: runtime,
        });
  let claimOwner: ClientRevisionClaimOwnerV1 | undefined;
  if ((island || coldArtifact !== undefined) && runtime !== undefined) {
    const entrySlot = clientInput.entryCarrier ?? clientInput.entry;
    const sourceModules = Object.freeze(
      input.project.files
        .map((file) => Object.freeze({ path: file.path, moduleId: file.nf.id as `b3:${string}` }))
        .sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
    );
    const sourceModuleIdByPath = new Map(sourceModules.map((row) => [row.path, row.moduleId]));
    const sourceRoot = buildClientSourceIdentities(
      sourceModules as readonly {
        readonly path: string;
        readonly moduleId: `b3:${string}`;
      }[],
    );
    const partitionRoot = buildClientPartitions(
      emit.linkOwners.map((linkOwner) => ({
        path: linkOwner.path,
        moduleId: (sourceModuleIdByPath.get(linkOwner.path) ??
          linkOwner.authorityId) as `b3:${string}`,
        module: linkOwner,
        authoredSource: sourceModuleIdByPath.has(linkOwner.path),
      })),
    );
    const artifact = clientClaimArtifactV1(
      partitionRoot?.root,
      clientInput.entry,
      runtime,
      ecosystem,
      emit.interpreted?.id,
    );
    const entryPath = entryPathOfLaneInputV1(clientInput);
    const claimManifest = clientRevisionClaimManifestV1({
      artifactAuthorityId: artifact.authorityId,
      entry: clientInput.entry,
      entryPath,
      metadataRoot: clientRevisionMetadataRootV1(partitionRoot, sourceRoot),
    });
    const owner = Object.freeze({
      manifest: claimManifest,
      entry: clientInput.entry,
      entryPath,
      sourcePaths: Object.freeze(
        input.project.files.map((file) => file.path).sort(canonicalBytewiseCompare),
      ),
      sourceModules,
      ...(input.admittedServerReferences === undefined
        ? {}
        : { serverPins: Object.freeze({ ...input.admittedServerReferences.pins }) }),
      ...(input.admittedServerReferences === undefined
        ? {}
        : {
            admittedServerReferences: input.admittedServerReferences,
          }),
      ...(input.nativeSolidDataProjection === undefined
        ? {}
        : {
            nativeSolidDataProjection: input.nativeSolidDataProjection,
          }),
      ...(input.nativeRouterActions === undefined
        ? {}
        : {
            nativeRouterActions: input.nativeRouterActions,
          }),
      artifact,
      artifactAuthorityId: artifact.authorityId,
      runtime,
      ...(coldArtifact === undefined ? {} : { publishedModule: coldArtifact }),
      ...(ecosystem === undefined ? {} : { ecosystem }),
    });
    CLIENT_SOURCE_MAP_BINDINGS.set(
      owner,
      Object.freeze({
        projectId: clientInput.projectId,
        authoredSourceMaps: clientInput.authoredSourceMaps === true,
        sourceOrigins: clientInput.sourceOrigins ?? new Map(),
        generatedSourceSlots: clientInput.generatedSourceSlots ?? new Set(),
      }),
    );
    if (manifest !== undefined) CLIENT_REVISION_CLAIM_OWNERS.set(manifest, owner);
    AUTHENTIC_CLIENT_REVISION_CLAIM_OWNERS.add(owner);
    if (emit.interpreted !== undefined) {
      CLIENT_APPLICATION_CLIENTS.set(owner, emit.interpreted);
      if (retained.input.interpretedTransition !== undefined) {
        CLIENT_APPLICATION_TRANSITIONS.set(owner, retained.input.interpretedTransition);
      }
    }
    // Authored client partitions only: a generated owner has no authored NF,
    // and a server-tier module never receives client JSX children.
    const authoredClientPaths = new Set(
      emit.linkOwners
        .map((linkOwner) => linkOwner.path)
        .filter((path) => sourceModuleIdByPath.has(path)),
    );
    CLIENT_RECEIVER_CONTINUITY_FACTS.set(
      owner,
      clientReceiverContinuityFactsV1(
        input.project.files.filter((file) => authoredClientPaths.has(file.path)),
      ),
    );
    CLIENT_REVISION_ENTRY_CARRIERS.set(owner, entrySlot);
    if (island) ISLAND_PUBLICATIONS.add(owner);
    else CLIENT_REVISION_LINKED_MODULES.set(owner, emit.cold!);
    if (emission.acceptedClientHash !== undefined) {
      CLIENT_REVISION_ACCEPTED_HASHES.set(owner, emission.acceptedClientHash);
    }
    if (
      !island &&
      emission.restoredCompileJobs !== undefined &&
      emission.acceptedClientModuleHash !== undefined
    ) {
      CLIENT_REVISION_ACCEPTED_MODULE_HASHES.set(owner, emission.acceptedClientModuleHash);
    }
    CLIENT_ARTIFACT_PARTITIONS.set(owner, Object.freeze({ root: partitionRoot }));
    CLIENT_SOURCE_IDENTITIES.set(owner, Object.freeze({ root: sourceRoot }));
    CLIENT_GENERATED_OWNER_PATHS.set(
      owner,
      new Set(
        emit.linkOwners.flatMap((linkOwner) =>
          sourceModuleIdByPath.has(linkOwner.path) ? [] : [linkOwner.path],
        ),
      ),
    );
    CLIENT_ECOSYSTEM_SPECIFIERS.set(
      owner,
      new Set(ecosystem?.identity.sortedRequestedSpecifiers ?? []),
    );
    CLIENT_REQUESTED_ECOSYSTEM_SPECIFIERS.set(owner, requestedEcosystemSpecifiers);
    CLIENT_CLAIM_COMPILE_CONTEXT.set(
      owner,
      Object.freeze({
        projectId: input.projectId,
        compilerBase: Object.freeze({
          projectId: clientInput.projectId,
          authoredSourceMaps: clientInput.authoredSourceMaps,
          ...(clientInput.attachmentHooks === true ? { attachmentHooks: true as const } : {}),
          ...(clientInput.runtimeTracking === false ? { runtimeTracking: false as const } : {}),
          ...(clientInput.barrels === undefined ? {} : { barrels: clientInput.barrels }),
          authenticatedModules: clientInput.authenticatedModules,
        }),
        helmRoot: input.helmRoot === true,
        routing: input.admissionConfiguration?.routing,
        ...(input.preferredModule === undefined ? {} : { preferredModule: input.preferredModule }),
        ...(input.authenticatedModules === undefined
          ? {}
          : {
              authenticatedModules: input.authenticatedModules,
            }),
        ...(input.clientEcosystemBuilder === undefined
          ? {}
          : {
              clientEcosystemBuilder: input.clientEcosystemBuilder,
            }),
        ...(ecosystemModule === undefined ? {} : { ecosystemOverride: ecosystemModule }),
      }),
    );
    claimOwner = owner;
  }
  return Object.freeze({ manifest, owner: claimOwner });
}
