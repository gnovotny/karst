import { isDeepStrictEqual } from "node:util";
import { isProxy } from "node:util/types";
import { hashCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";
import { workCount, workTimed, workTimedAsync } from "@karst/crypto/work";

import {
  resolveCollectionOperationImports,
  resolveDatabaseImports,
  type GeneratedTableExport,
} from "@karst/db";
import {
  analyzeProjectCallables,
  closureReachableIds,
  openProjectCallables,
  type ForeignImport,
  type OpenProjectCallableFile,
  type ProjectCallableClosure,
  type ProjectCallableFile,
} from "@karst/nf-effects";
import {
  nativeDirectiveFunctionId,
  nativeOperationVersion,
} from "@karst/server-operation/query/native-identity";
import {
  entityStatementFromNorm,
  isEntityDecl,
  reifyServerFunctionTransport,
} from "@karst/nf-transform";
import {
  AS_SYSTEM_CAPABILITY_PATH,
  isReservedCapabilitySpecifier,
  RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER,
  RESERVED_CAPABILITY_PATH_BY_SPECIFIER,
  isReservedCapabilityBinding,
} from "@karst/nf-transform/project";
import {
  moduleCodeStatementsV1,
  projectPathSet,
  resolveSpecifier,
  moduleStatements,
  serverRoutePathOf,
  NODE_ESM_INTRINSICS,
} from "@karst/nf-core";
import {
  admittedCallableOccurrencesForModule,
  buildDeclIndex,
  canonicalDeclKey,
  collectInlineServerFunctionSites,
  compiledServerCallableParts,
  nodeAtPath,
  deriveRetainedCallableFacts,
  retainedServerCallableParts,
  type DeclIndex,
  type DeclNode,
  type DeclRecord,
  type EntityStatement,
  type InlineServerFunctionSite,
  type NfProjectEnvelope,
  type NormNode,
  validateCollectionRoster,
} from "@karst/nf-core";
import { InlineServerFunction } from "@karst/nf-core/nodes";
import {
  bindNativeSolidDataOperations,
  copyNativeSolidDataOperationsEntryV1,
  bindUiPlanV1,
  UiPlanError,
  decodeUiArtifactV1,
  decodeNativeSolidDataOperations,
  nativeDirectiveBindingName,
  nativeServerReferenceIdOf,
  type BoundNativeSolidDataOperations,
  type BoundUiPlanV1,
  type NativeServerReferenceRecord,
  type NativeSolidDataOperations,
  type ReleaseImageId,
  type ReleaseImageManifest,
} from "@karst/atlas";
import { encodeTransportValue, type ServerCallableContract } from "@karst/server-operation";

import {
  ArtifactAdmissionError,
  admitPreviewArtifact,
  operationPinsOf,
  previewAdmissionOf,
  type ArtifactPins,
  type ServerOperationArtifactRow,
  type VersionArtifact,
} from "./artifact.js";
import {
  ArtifactImageError,
  computeReleaseImage,
  computedReleaseImageOf,
  type ServedArtifactLayoutEntry,
} from "./artifact-image.js";
import { decodedArtifactPieceOf } from "./accepted-artifact-pieces.js";
import { canonicallyDecoded } from "./frozen-artifact.js";
import {
  serverModuleOutputPathOf,
  serverModuleRouteHandlerIdOf,
  serverModuleRouteSourcePathOf,
} from "./server-module-artifact-digest.js";
import {
  MODULE_EXECUTOR_ENVIRONMENT_ABI,
  moduleExecutorEnvironmentAbiForContext,
  moduleInvocationContextModeForEmitter,
} from "./module-executor-contract.js";

const OPERATION_NARROWING = Object.freeze([
  "activation",
  "anonymous-session",
  "callable-version",
  "program",
  "tenant",
]);
const EXECUTION = Object.freeze({
  vehicle: "interpreted-rpc-shell" as const,
  meteringPolicy: "tenant-default",
});
const ARRAY_BUFFER_IS_VIEW = ArrayBuffer.isView;
const UINT8_ARRAY = Uint8Array;
const UINT8_ARRAY_PROTOTYPE = Uint8Array.prototype;
const TYPED_ARRAY_LENGTH_GETTER = (() => {
  const descriptor = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(UINT8_ARRAY_PROTOTYPE) as object,
    "length",
  );
  if (typeof descriptor?.get !== "function") {
    throw new Error("Uint8Array length intrinsic is unavailable");
  }
  return descriptor.get;
})();
const TYPED_ARRAY_SET = (Object.getPrototypeOf(UINT8_ARRAY_PROTOTYPE) as Uint8Array).set;
const SELECTED_ARTIFACT = Symbol("karst.selected-artifact-admission");
const selectedSlots = new WeakMap<AdmittedSelectedArtifact, SelectedArtifactExecutionSlot>();

export interface SelectedArtifactAuthority {
  /** Exact image identity returned by FsArtifactStore.getImage for this read. */
  readonly releaseImageId: ReleaseImageId;
  /** Host-configured authoring epoch; never inferred from carried rows. */
  readonly artifactPins?: ArtifactPins;
  readonly runtimePackageMaterialIdentity?: string;
}

/**
 * The only operation-capable serving value. Its operation catalog was derived
 * from the same authenticated contributor project and exact store-selected
 * image. Interpreted server code is the record the image names; the Worker
 * installs and qualifies it.
 */
export interface AdmittedSelectedArtifact {
  /**
   * Read view of the retained snapshot: its frozen structured fields, and
   * fresh copies of its byte fields on each read.
   */
  readonly artifact: SelectedArtifactView;
  readonly releaseImageId: ReleaseImageId;
  readonly operationCatalog: ReadonlyMap<
    string,
    ServerOperationArtifactRow<ServerCallableContract>
  >;
  /** Exact T4D entry decoded and bound to this selected ReleaseImage. */
  readonly nativeSolidDataOperations?: BoundNativeSolidDataOperations;
  /** Correspondence only; request/render activation happens at host activation. */
  readonly uiPlan?: BoundUiPlanV1;
  readonly [SELECTED_ARTIFACT]: true;
}

export interface SelectedArtifactExecutionSlot {
  readonly artifact: VersionArtifact;
  readonly layout: readonly ServedArtifactLayoutEntry[];
  readonly imageRecordBytes: Uint8Array;
  /** The admitted image manifest `imageRecordBytes` serializes; its entry digests are host-verified. */
  readonly manifest: ReleaseImageManifest;
  readonly serverExecutionManifest: ServerExecutionManifestV1;
  readonly serverExecutionImageId: ServerExecutionImageId;
}

/** Internal correspondence key for one Worker/linked-instance initialization. */
export type ServerExecutionImageId = `sei1_b3:${string}`;

/**
 * Canonical execution-only projection of the ESM server execution. Full-image
 * and request policy fields are deliberately absent: those remain on the exact
 * ReleaseImage alias. Interpreted server code is not part of it: the record the
 * image names commits it, and Worker reuse also
 * requires an equal record.
 */
export interface ServerExecutionManifestV1 {
  readonly revision: 1;
  readonly emitterAbi: string;
  readonly executorEnvironmentAbi: string;
  readonly serverModuleEntries: readonly Readonly<{
    readonly key: string;
    readonly digest: string;
  }>[];
  readonly serverPackages: readonly string[];
  /** The dependency identity {@link serverPackages} link under; absent when it is empty. */
  readonly serverPackageIdentity?: string;
  readonly collectionGeneration: string;
  readonly runtimePackageMaterialIdentity: string;
  readonly routes: readonly Readonly<{
    readonly path: string;
    readonly handler: RouteExecutionHandlerV1;
    readonly envelope: VersionArtifact["routes"][number]["envelope"];
  }>[];
  readonly queries: readonly Readonly<{
    readonly modulePath: string;
    readonly exportName: string;
    readonly routerKey: unknown;
    readonly source: Readonly<{
      readonly callableId: string;
      readonly declarationId: string;
      readonly modulePath: string;
      readonly exportName: string;
    }>;
  }>[];
  /**
   * The image's HTTP entries. The Worker loads an `esm` entry's module export at boot; an
   * `interpreter` entry is the installed server record's entry of the same id, and `module` is
   * its route file's project path. Absent when there are none.
   */
  readonly httpEntries?: readonly Readonly<{
    readonly entryId: string;
    readonly executor: "esm" | "interpreter";
    readonly module: string;
    readonly export: string;
  }>[];
}

type RouteExecutionHandlerV1 = Readonly<{
  readonly kind: "module";
  readonly module: string;
  readonly export: string;
  readonly id: string;
}>;

/** Byte carriers the read view exposes as fresh copies per read; bytes cannot be frozen. */
const PUBLIC_VIEW_BYTE_FIELDS = ["nfProto", "nativeSolidDataOperations", "uiArtifact"] as const;

/** Byte fields stay bytes, copied per read. */
type ImmutableSelectedData<T> = T extends Uint8Array
  ? Uint8Array
  : T extends (...args: never[]) => unknown
    ? never
    : T extends string | number | boolean | null
      ? T
      : T extends readonly (infer Element)[]
        ? readonly ImmutableSelectedData<Element>[]
        : T extends object
          ? { readonly [Key in keyof T]: ImmutableSelectedData<T[Key]> }
          : T;

export type SelectedArtifactView = ImmutableSelectedData<VersionArtifact>;

/**
 * The selected boundary's top-level schema is kept in lockstep with the
 * canonical VersionArtifact interface. `satisfies` makes an added or removed
 * artifact field a compile-time change here instead of a silently incomplete
 * runtime whitelist.
 */
const VERSION_ARTIFACT_KEYS = Object.freeze({
  v: true,
  carrier: true,
  tenantId: true,
  emitterAbi: true,
  routes: true,
  residue: true,
  serverModules: true,
  serverModuleFacts: true,
  environmentNames: true,
  serverPackages: true,
  serverPackageIdentity: true,
  serverTableEntities: true,
  serverCollectionFacts: true,
  nfProto: true,
  assets: true,
  entities: true,
  canonicalProject: true,
  serverOperations: true,
  operationPins: true,
  nativeSolidDataOperations: true,
  uiArtifact: true,
  serverRecordId: true,
  effectsAnalysis: true,
  filePages: true,
  httpEntries: true,
} satisfies Readonly<Record<keyof VersionArtifact, true>>);

const SELECTED_AUTHORITY_KEYS = Object.freeze({
  releaseImageId: true,
  artifactPins: true,
  runtimePackageMaterialIdentity: true,
} satisfies Readonly<Record<keyof SelectedArtifactAuthority, true>>);

function hasOnlySchemaKeys(value: unknown, schema: Readonly<Record<string, true>>): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Reflect.ownKeys(value);
  return keys.every((key) => typeof key === "string" && Object.hasOwn(schema, key));
}

function hasOnlyDenseIndexedDataDescriptors(
  descriptors: PropertyDescriptorMap,
  length: number,
  includesLength: boolean,
): boolean {
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== length + (includesLength ? 1 : 0)) return false;
  for (const key of keys) {
    if (includesLength && key === "length") continue;
    if (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/.test(key)) return false;
    const index = Number(key);
    const descriptor = descriptors[key];
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= length ||
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Deeply frozen own-data subtrees this module already validated. A frozen subtree cannot change,
 * so a later snapshot shares it instead of copying it; the identity-keyed asset
 * caches then hit for the same entries.
 */
const CLOSED_FROZEN = new WeakSet<object>();

function immutableDataClone(
  value: unknown,
  ancestors = new Set<object>(),
  nativeEntry = false,
): unknown {
  if (typeof value === "function") throw new Error("callable artifact value");
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      throw new Error("non-canonical artifact number");
    }
    return value;
  }
  if (typeof value !== "object") throw new Error("non-data artifact value");
  if (isProxy(value)) throw new Error("proxy artifact value");
  if (ARRAY_BUFFER_IS_VIEW(value)) {
    if (Object.getPrototypeOf(value) !== UINT8_ARRAY_PROTOTYPE) {
      throw new Error("non-canonical artifact bytes");
    }
    // The copy holds only the element bytes, read through the intrinsic length
    // and set, so it is closed whatever named or symbol keys the input carries.
    // Enumerating own keys to refuse those would walk every byte.
    if (nativeEntry) return copyNativeSolidDataOperationsEntryV1(value as Uint8Array);
    const length = Reflect.apply(TYPED_ARRAY_LENGTH_GETTER, value, []) as number;
    const copy = new UINT8_ARRAY(length);
    Reflect.apply(TYPED_ARRAY_SET, copy, [value]);
    return copy;
  }
  if (CLOSED_FROZEN.has(value)) return value;
  if (ancestors.has(value)) throw new Error("cyclic artifact value");
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(value);
  let descriptors: PropertyDescriptorMap;
  let prototype: object | null;
  let array: boolean;
  let frozen: boolean;
  try {
    array = Array.isArray(value);
    prototype = Object.getPrototypeOf(value);
    descriptors = Object.getOwnPropertyDescriptors(value);
    frozen = Object.isFrozen(value);
  } catch {
    throw new Error("hostile artifact value");
  }
  // A frozen value whose every child is shared as-is is itself shared.
  let shared = frozen;
  if (array) {
    if (prototype !== Array.prototype) throw new Error("non-canonical artifact array");
    const lengthDescriptor = descriptors.length;
    const length = lengthDescriptor?.value;
    if (
      lengthDescriptor === undefined ||
      !("value" in lengthDescriptor) ||
      lengthDescriptor.enumerable ||
      !Number.isSafeInteger(length) ||
      length < 0
    ) {
      throw new Error("malformed artifact array");
    }
    if (!hasOnlyDenseIndexedDataDescriptors(descriptors, length, true)) {
      throw new Error("sparse or non-closed artifact array");
    }
    const result: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const element = descriptors[String(index)]!.value;
      const cloned = immutableDataClone(element, nextAncestors);
      if (cloned !== element) shared = false;
      result.push(cloned);
    }
    if (shared) {
      CLOSED_FROZEN.add(value);
      return value;
    }
    return Object.freeze(result);
  }
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error("non-canonical artifact record");
  }
  const result: Record<string, unknown> = Object.create(prototype);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== "string") throw new Error("symbol artifact field");
    const descriptor = descriptors[key];
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      throw new Error("accessor artifact field");
    }
    const cloned = immutableDataClone(
      descriptor.value,
      nextAncestors,
      ancestors.size === 0 && key === "nativeSolidDataOperations",
    );
    if (cloned !== descriptor.value) shared = false;
    Object.defineProperty(result, key, {
      value: cloned,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  if (shared) {
    CLOSED_FROZEN.add(value);
    return value;
  }
  return Object.freeze(result);
}

/** Frozen serving projection of an already detached, closed snapshot. */
function projectVersionArtifactForServing(artifact: VersionArtifact): VersionArtifact {
  return Object.freeze({
    v: artifact.v,
    ...(artifact.carrier === undefined ? {} : { carrier: artifact.carrier }),
    tenantId: artifact.tenantId,
    emitterAbi: artifact.emitterAbi,
    routes: artifact.routes,
    residue: Object.freeze(
      artifact.residue.map(({ module, source }) => Object.freeze({ module, source })),
    ),
    ...(artifact.serverModules === undefined ? {} : { serverModules: artifact.serverModules }),
    ...(artifact.serverModuleFacts === undefined
      ? {}
      : { serverModuleFacts: artifact.serverModuleFacts }),
    ...(artifact.serverPackages === undefined ? {} : { serverPackages: artifact.serverPackages }),
    ...(artifact.serverPackageIdentity === undefined
      ? {}
      : { serverPackageIdentity: artifact.serverPackageIdentity }),
    ...(artifact.serverTableEntities === undefined
      ? {}
      : { serverTableEntities: artifact.serverTableEntities }),
    ...(artifact.serverCollectionFacts === undefined
      ? {}
      : { serverCollectionFacts: artifact.serverCollectionFacts }),
    nfProto: artifact.nfProto,
    ...(artifact.assets === undefined ? {} : { assets: artifact.assets }),
    ...(artifact.entities === undefined ? {} : { entities: artifact.entities }),
    ...(artifact.canonicalProject === undefined
      ? {}
      : { canonicalProject: artifact.canonicalProject }),
    ...(artifact.serverOperations === undefined
      ? {}
      : { serverOperations: artifact.serverOperations }),
    ...(artifact.operationPins === undefined ? {} : { operationPins: artifact.operationPins }),
    ...(artifact.nativeSolidDataOperations === undefined
      ? {}
      : { nativeSolidDataOperations: artifact.nativeSolidDataOperations }),
    ...(artifact.uiArtifact === undefined ? {} : { uiArtifact: artifact.uiArtifact }),
    ...(artifact.serverRecordId === undefined ? {} : { serverRecordId: artifact.serverRecordId }),
    ...(artifact.effectsAnalysis === undefined
      ? {}
      : { effectsAnalysis: artifact.effectsAnalysis }),
    ...(artifact.filePages === undefined ? {} : { filePages: artifact.filePages }),
    ...(artifact.httpEntries === undefined ? {} : { httpEntries: artifact.httpEntries }),
  });
}

/**
 * Snapshots produced below. Each is already detached, schema-closed and frozen
 * apart from its byte fields (`nfProto`, `nativeSolidDataOperations`,
 * `uiArtifact`), and is reachable only through package-private serving paths,
 * so snapshotting one again returns it instead of copying every byte.
 */
const RETAINED_SERVING_SNAPSHOTS = new WeakSet<VersionArtifact>();

/**
 * The clone of a canonical decode (`canonicallyDecoded`): its data is canonical and deeply frozen
 * apart from its byte fields, so the clone would share every other field as it is. Only the byte
 * fields are copied, as the clone copies them; anything else takes the clone.
 */
function byteFieldsDetached(value: VersionArtifact): Record<string, unknown> | undefined {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const field = (value as unknown as Record<string, unknown>)[key];
    if (ARRAY_BUFFER_IS_VIEW(field)) {
      if (Object.getPrototypeOf(field) !== UINT8_ARRAY_PROTOTYPE) return undefined;
      result[key] =
        key === "nativeSolidDataOperations"
          ? copyNativeSolidDataOperationsEntryV1(field as Uint8Array)
          : new UINT8_ARRAY(field as Uint8Array);
    } else {
      result[key] = field;
    }
  }
  return result;
}

/**
 * Package-private detached, schema-closed snapshot used by serving ownership gates. One pass
 * copies the byte fields and every unfrozen subtree; deeply frozen subtrees, such as verified
 * asset entries, are shared. A canonical decode is already canonical and deeply frozen apart from
 * its byte fields, so only those are copied.
 */
export function snapshotVersionArtifactForServing(value: VersionArtifact): VersionArtifact {
  if (RETAINED_SERVING_SNAPSHOTS.has(value)) {
    workCount("server-host.artifact-snapshot.reused");
    return value;
  }
  const decoded = canonicallyDecoded(value) ? byteFieldsDetached(value) : undefined;
  const snapshot =
    decoded ?? workTimed("server-host.artifact-deep-clone", () => immutableDataClone(value));
  if (!hasOnlySchemaKeys(snapshot, VERSION_ARTIFACT_KEYS)) {
    throw new Error("non-closed selected artifact");
  }
  const retained = projectVersionArtifactForServing(snapshot as VersionArtifact);
  RETAINED_SERVING_SNAPSHOTS.add(retained);
  return retained;
}

/** One read view per retained snapshot and interpreted route list (by identity). */
const READ_VIEWS = new WeakMap<VersionArtifact, WeakMap<object, VersionArtifact>>();
const NO_INTERPRETED_ROUTES: readonly VersionArtifact["routes"][number][] = Object.freeze([]);

/**
 * Package-private VersionArtifact-compatible view for read-only consumers.
 * Structured fields share the retained snapshot's frozen data. Byte fields
 * cannot be frozen, so each read returns a fresh copy.
 */
export function versionArtifactReadViewForServing(
  value: VersionArtifact,
  /** The image's interpreted server routes (record rows), composed after its module routes. */
  interpretedRoutes: readonly VersionArtifact["routes"][number][] = [],
): VersionArtifact {
  const snapshot = snapshotVersionArtifactForServing(value);
  const routesKey = interpretedRoutes.length === 0 ? NO_INTERPRETED_ROUTES : interpretedRoutes;
  let views = READ_VIEWS.get(snapshot);
  if (views === undefined) {
    views = new WeakMap();
    READ_VIEWS.set(snapshot, views);
  }
  const known = views.get(routesKey);
  if (known !== undefined) return known;
  const view = Object.create(Object.getPrototypeOf(snapshot)) as Record<string, unknown>;
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(snapshot))) {
    if ((PUBLIC_VIEW_BYTE_FIELDS as readonly string[]).includes(key)) continue;
    if (!("value" in descriptor)) throw new Error("snapshot artifact field is not data");
    Object.defineProperty(view, key, {
      value:
        key === "routes" && interpretedRoutes.length > 0
          ? Object.freeze([
              ...(descriptor.value as VersionArtifact["routes"]),
              ...interpretedRoutes,
            ])
          : descriptor.value,
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
  for (const key of PUBLIC_VIEW_BYTE_FIELDS) {
    const bytes = snapshot[key];
    if (bytes === undefined) continue;
    Object.defineProperty(view, key, {
      get: (): Uint8Array =>
        key === "nativeSolidDataOperations"
          ? copyNativeSolidDataOperationsEntryV1(bytes)
          : bytes.slice(),
      enumerable: true,
      configurable: false,
    });
  }
  const frozen = Object.freeze(view) as unknown as VersionArtifact;
  views.set(routesKey, frozen);
  return frozen;
}

function authoritySnapshot(value: SelectedArtifactAuthority): SelectedArtifactAuthority {
  const snapshot = immutableDataClone(value);
  if (!hasOnlySchemaKeys(snapshot, SELECTED_AUTHORITY_KEYS)) {
    throw new Error("non-closed selected authority");
  }
  return snapshot as SelectedArtifactAuthority;
}

function encoded(value: unknown): string | null {
  const result = encodeTransportValue(value);
  return result.ok ? result.encoded : null;
}

/** JSON-canonical transport equality; ignores object-prototype identity. */
function transportShapesCorrespond(left: unknown, right: unknown): boolean {
  const encodedLeft = encoded(left);
  const encodedRight = encoded(right);
  return encodedLeft !== null && encodedLeft === encodedRight;
}

async function canonicalOperationVersionForAdmission(
  declaration: DeclNode,
  contract: ServerCallableContract,
  reachableDeclarationIds: readonly string[],
  pins: ArtifactPins,
): Promise<string | null> {
  if (declaration.id === undefined) return null;
  try {
    return await nativeOperationVersion(
      {
        declarationId: declaration.id,
        transport: { args: contract.args, result: contract.result },
        effects: contract.effects,
        reachableDeclarationIds,
        ...(contract.execution.commit === undefined ? {} : { commit: contract.execution.commit }),
      },
      pins,
    );
  } catch {
    return null;
  }
}

function immutableMap<K, V>(entries: Iterable<readonly [K, V]>): ReadonlyMap<K, V> {
  const owned = new Map(entries);
  let facade: ReadonlyMap<K, V>;
  facade = Object.freeze({
    get size(): number {
      return owned.size;
    },
    has: (key: K): boolean => owned.has(key),
    get: (key: K): V | undefined => owned.get(key),
    entries: (): MapIterator<[K, V]> => owned.entries(),
    keys: (): MapIterator<K> => owned.keys(),
    values: (): MapIterator<V> => owned.values(),
    forEach: (
      callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void,
      thisArg?: unknown,
    ): void => {
      for (const [key, value] of owned) callback.call(thisArg, value, key, facade);
    },
    [Symbol.iterator]: (): MapIterator<[K, V]> => owned[Symbol.iterator](),
    [Symbol.toStringTag]: "ReadonlyMap",
  });
  return facade;
}

/** The execution-only projection of one admitted image and its `sei1` id. */
export function deriveServerExecutionManifest(
  artifact: VersionArtifact,
  layout: readonly ServedArtifactLayoutEntry[],
  imageManifest: ReleaseImageManifest,
  nativeOperations: NativeSolidDataOperations | undefined,
  runtimePackageMaterialIdentity: string,
): Readonly<{
  readonly manifest: ServerExecutionManifestV1;
  readonly imageId: ServerExecutionImageId;
}> {
  // Server modules are hashed once, for the image manifest; their execution entries reuse it.
  const digests = new Map(imageManifest.entries.map((entry) => [entry.key, entry.digest]));
  const serverModuleEntries = layout
    .filter((entry) => entry.key.startsWith("serverModules/"))
    .map((entry) => {
      const digest = digests.get(entry.key);
      if (digest === undefined) throw new TypeError("server module has no image entry digest");
      return Object.freeze({ key: entry.key, digest });
    });
  const routes: ServerExecutionManifestV1["routes"][number][] = [];
  for (const route of artifact.routes) {
    if (route.handler.kind === "module") {
      routes.push(
        Object.freeze({
          path: route.path,
          envelope: route.envelope,
          handler: Object.freeze({
            kind: "module" as const,
            module: route.handler.module,
            export: route.handler.export,
            id: route.handler.id,
          }),
        }),
      );
      continue;
    }
  }
  const httpEntries = (artifact.httpEntries?.entries ?? []).map((entry) =>
    Object.freeze({
      entryId: entry.entryId,
      executor: entry.binding.executor,
      module: entry.binding.module,
      export: entry.binding.export,
    }),
  );
  const references = new Map(
    (nativeOperations?.serverReferences ?? []).map((reference) => [
      reference.serverReferenceId,
      reference,
    ]),
  );
  // A query whose source or declaring module is interpreted is a row of its source entry's server
  // unit (interpreted modules are never emitted as ESM; publication refuses the overlap).
  const emitted = (modulePath: string): boolean =>
    Object.hasOwn(artifact.serverModules ?? {}, serverModuleOutputPathOf(modulePath));
  // A component-scoped query is a component local: no server module binds it.
  const esmQuery = (query: {
    readonly modulePath: string;
    readonly sourceServerReferenceId: string;
    readonly declarationOccurrencePath?: string;
  }): boolean => {
    const source = references.get(query.sourceServerReferenceId);
    return (
      query.declarationOccurrencePath === undefined &&
      emitted(query.modulePath) &&
      (source === undefined || emitted(source.modulePath))
    );
  };
  const queries = (nativeOperations?.queries ?? []).filter(esmQuery).map((query) => {
    const source = references.get(query.sourceServerReferenceId);
    if (source === undefined) {
      throw new TypeError("admitted native query has no source execution projection");
    }
    return Object.freeze({
      modulePath: query.modulePath,
      exportName: query.exportName,
      routerKey: query.routerKey,
      source: Object.freeze({
        callableId: source.callableId,
        declarationId: source.declarationId,
        modulePath: source.modulePath,
        exportName: source.exportName,
      }),
    });
  });
  const manifest: ServerExecutionManifestV1 = Object.freeze({
    revision: 1,
    emitterAbi: artifact.emitterAbi,
    executorEnvironmentAbi: moduleExecutorEnvironmentAbiForContext(
      moduleInvocationContextModeForEmitter(artifact.emitterAbi),
    ),
    serverModuleEntries: Object.freeze(serverModuleEntries),
    serverPackages: Object.freeze([...(artifact.serverPackages ?? [])]),
    ...(artifact.serverPackageIdentity === undefined
      ? {}
      : { serverPackageIdentity: artifact.serverPackageIdentity }),
    collectionGeneration: artifact.serverCollectionFacts?.generation ?? "",
    runtimePackageMaterialIdentity,
    routes: Object.freeze(routes),
    queries: Object.freeze(queries),
    ...(httpEntries.length === 0 ? {} : { httpEntries: Object.freeze(httpEntries) }),
  });
  const bytes = new TextEncoder().encode(JSON.stringify(manifest));
  workCount("server-host.server-execution-manifest-hash.bytes", bytes.length);
  return Object.freeze({
    manifest,
    imageId: hashCanonicalId("sei1_b3:", bytes) as ServerExecutionImageId,
  });
}

function isEntityDeclaration(node: DeclNode): boolean {
  return isEntityDecl(node);
}

/** Independently reconstruct serialized entity identity from selected raw NF and imports. */
function selectedProjectEntityStatements(project: NfProjectEnvelope): readonly EntityStatement[] {
  return workTimed("server-host.entity-roster-derive", () =>
    selectedProjectEntityStatementsUntimed(project),
  );
}

function selectedProjectEntityStatementsUntimed(
  project: NfProjectEnvelope,
): readonly EntityStatement[] {
  const statements: EntityStatement[] = [];
  for (const file of project.files) {
    for (const node of moduleStatements(file.module)) {
      if (!isEntityDeclaration(node)) continue;
      const statement = entityStatementFromNorm(node);
      if (statement === null)
        throw new Error("selected canonical project has a malformed collection declaration");
      statements.push(statement);
    }
  }
  return Object.freeze(
    [...validateCollectionRoster(statements).values()].sort((left, right) =>
      canonicalBytewiseCompare(left.name, right.name),
    ),
  );
}

function generatedTablesOf(collections: readonly EntityStatement[]): GeneratedTableExport[] {
  return collections.map((statement) => ({
    specifier: "karst/db/schema",
    exported: statement.name,
    entity: statement.name,
  }));
}

/** A module's table imports and Drizzle operator imports, as the service resolves them. */
function selectedDatabaseImports(
  file: NfProjectEnvelope["files"][number],
  generatedTables: readonly GeneratedTableExport[],
) {
  const database = resolveDatabaseImports(file.imports, generatedTables);
  return Object.freeze({
    tableImports: database.tables,
    drizzleOperatorImports: database.operators,
  });
}

/** Off mode's reach inputs: each module with its table and Drizzle operator imports. */
export function selectedOpenCallableFiles(
  project: NfProjectEnvelope,
): readonly OpenProjectCallableFile[] {
  const generatedTables = generatedTablesOf(selectedProjectEntityStatements(project));
  return project.files.map((file) =>
    Object.freeze({
      path: file.path,
      module: file.module,
      imports: file.imports,
      ...selectedDatabaseImports(file, generatedTables),
    }),
  );
}

/**
 * Independently reconstruct analyzer inputs from the selected canonical image: each module's
 * callable input and the project's collection roster.
 */
export function selectedProjectCallableInputs(project: NfProjectEnvelope): Readonly<{
  files: readonly ProjectCallableFile[];
  collections: readonly EntityStatement[];
}> {
  const paths = projectPathSet(project.files);
  const index = workTimed("server-host.build-decl-index", () => buildDeclIndex(project.files));
  const callableFacts = workTimed("server-host.derive-retained-callable-facts", () =>
    deriveRetainedCallableFacts({ files: project.files, index }),
  );
  const collections = selectedProjectEntityStatements(project);
  const generatedTables = generatedTablesOf(collections);
  if (callableFacts.status === "refused") {
    throw new Error(
      `selected canonical callable facts refused ${callableFacts.refusal.diagnostic.code}`,
    );
  }
  const projectedByModule = new Map<string, Set<NormNode>>();
  for (const closure of callableFacts.projectedClosures.values()) {
    if (closure.occurrence.role !== "callable") continue;
    const record = index.decls.get(closure.occurrence.owner);
    const callable =
      record === undefined
        ? undefined
        : nodeAtPath(record.declaration, closure.occurrence.occurrencePath);
    if (callable === undefined) {
      throw new Error("selected projected callable occurrence is absent");
    }
    const nodes = projectedByModule.get(closure.occurrence.owner.modulePath) ?? new Set();
    nodes.add(callable as NormNode);
    projectedByModule.set(closure.occurrence.owner.modulePath, nodes);
  }

  const files = Object.freeze(
    project.files.map((file) => {
      const database = selectedDatabaseImports(file, generatedTables);
      const capabilityImports = file.imports.flatMap((binding) => {
        if (
          binding.specifier === "karst/db" &&
          (binding.imported === "drizzle" ||
            resolveCollectionOperationImports([binding]).length === 1)
        ) {
          return [{ local: binding.local, path: Object.freeze(["db"]) }];
        }
        if (binding.specifier === "karst/auth" && binding.imported === "asSystem") {
          return [{ local: binding.local, path: AS_SYSTEM_CAPABILITY_PATH }];
        }
        const namespaceExport = RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER.get(binding.specifier);
        const path = RESERVED_CAPABILITY_PATH_BY_SPECIFIER.get(binding.specifier);
        if (namespaceExport === undefined || path === undefined) return [];
        if (!isReservedCapabilityBinding(binding.specifier, binding.imported)) return [];
        return [
          {
            local: binding.local,
            path,
            ...(binding.imported === "*" ? { namespaceExport } : {}),
          },
        ];
      });
      const foreignImports = file.imports.flatMap((binding): ForeignImport[] =>
        resolveSpecifier(file.path, binding.specifier, paths) === null &&
        !isReservedCapabilitySpecifier(binding.specifier) &&
        binding.specifier !== "karst/db/schema"
          ? [{ local: binding.local, imported: binding.imported, specifier: binding.specifier }]
          : [],
      );
      return Object.freeze({
        path: file.path,
        module: file.module,
        imports: file.imports,
        authority: Object.freeze({
          capabilityImports: Object.freeze(capabilityImports),
          tableImports: database.tableImports,
          drizzleOperatorImports: database.drizzleOperatorImports,
          collectionOperationImports: resolveCollectionOperationImports(file.imports),
          foreignImports: Object.freeze(foreignImports),
          ...(foreignImports.length === 0
            ? {}
            : { grants: Object.freeze([Object.freeze({ grant: "*" })]) }),
          liftedHandlerNodes: projectedByModule.get(file.path) ?? new Set(),
          admittedCallableOccurrences: admittedCallableOccurrencesForModule(
            callableFacts,
            file.path,
          ).facts,
          plainGlobals: NODE_ESM_INTRINSICS,
          // Match service server-callable analysis of this same canonical project.
          freeCallRoots: "runtime",
        }),
      });
    }),
  );
  return Object.freeze({ files, collections });
}

function operationFailure(
  token: string,
  detail: string,
  phase: "shape" | "identity" | "rederive",
  row?: ServerOperationArtifactRow<ServerCallableContract>,
) {
  return Object.freeze({
    code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH" as const,
    fault: "system" as const,
    message: `${token}: ${detail}`,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        phase,
        ...(row === undefined
          ? {}
          : {
              callable: row.callableId,
              operationVersion: row.operationVersion,
            }),
      }),
    }),
  });
}

/** Source modules by path and routes by route path, indexed once per admission. */
interface RouteCorrespondenceIndex {
  readonly sourceModules: ReadonlyMap<string, NfProjectEnvelope["files"][number]["module"]>;
  readonly routesByPath: ReadonlyMap<string, readonly VersionArtifact["routes"][number][]>;
}

function routeCorrespondenceIndex(
  artifact: VersionArtifact,
  project: NfProjectEnvelope,
): RouteCorrespondenceIndex {
  const sourceModules = new Map<string, NfProjectEnvelope["files"][number]["module"]>();
  // `find` took the first file at a path.
  for (const file of project.files)
    if (!sourceModules.has(file.path)) sourceModules.set(file.path, file.module);
  const routesByPath = new Map<string, VersionArtifact["routes"][number][]>();
  for (const route of artifact.routes) {
    const routes = routesByPath.get(route.path);
    if (routes === undefined) routesByPath.set(route.path, [route]);
    else routes.push(route);
  }
  return { sourceModules, routesByPath };
}

/**
 * The row's callable has exactly one executable route bound to its reference. With `analysis`
 * (store paths) the route's authority must also equal the host's re-derivation; the signed
 * successor path passes none.
 */
function exactRouteCorrespondence(
  index: RouteCorrespondenceIndex,
  reference: NativeServerReferenceRecord,
  row: ServerOperationArtifactRow<ServerCallableContract>,
  analysis: ProjectCallableClosure | undefined,
): boolean {
  const routeAuthorityMatches = (route: VersionArtifact["routes"][number]): boolean =>
    analysis === undefined ||
    (isDeepStrictEqual(route.envelope, analysis.envelope) &&
      isDeepStrictEqual(route.capabilityImports ?? [], analysis.capabilityImports) &&
      isDeepStrictEqual(route.tableImports ?? [], analysis.tableImports) &&
      isDeepStrictEqual(route.drizzleOperatorImports ?? [], analysis.drizzleOperatorImports));
  const compiledModule = serverModuleOutputPathOf(reference.modulePath);
  if (!index.sourceModules.has(reference.modulePath)) return false;
  const compiledRoutes = (index.routesByPath.get(serverRoutePathOf(row.callableId)) ?? []).filter(
    (route) =>
      route.handler.kind === "module" &&
      route.handler.module === compiledModule &&
      route.handler.export === reference.exportName &&
      route.handler.id ===
        serverModuleRouteHandlerIdOf(reference.modulePath, reference.exportName) &&
      routeAuthorityMatches(route),
  );
  return compiledRoutes.length === 1;
}

/**
 * The first compiled module route that is not at the route path of the callable its handler names.
 * `exactRouteCorrespondence` binds each operation row to its route; a route
 * with no row (a server function no client references) has only this check. Without it two
 * routes could share a path, and the host serves the first. A declared function's callable id is
 * `<module path>#<export>`; a function-level directive's export name encodes its callable id,
 * which is its own route path.
 */
function misplacedModuleRoute(
  artifact: VersionArtifact,
): VersionArtifact["routes"][number] | undefined {
  return artifact.routes.find((route) => {
    if (route.handler.kind !== "module") return false;
    const sourcePath = serverModuleRouteSourcePathOf(route.handler);
    if (sourcePath === undefined) return false;
    return (
      route.path !== serverRoutePathOf(`${sourcePath}#${route.handler.export}`) &&
      route.handler.export !== nativeDirectiveBindingName(route.path)
    );
  });
}

interface SelectedInlineDirectiveSite {
  readonly analysisName: string;
  readonly declaration: NormNode;
  readonly subject: Readonly<{
    readonly modulePath: string;
    readonly ownerName: string;
    readonly slot: string;
  }>;
}

/** One module's inline server function sites by callable id, collected on its first lookup. */
type InlineDirectiveSites = (modulePath: string) =>
  | Readonly<{
      file: NfProjectEnvelope["files"][number];
      byCallable: ReadonlyMap<string, readonly InlineServerFunctionSite[]>;
    }>
  | undefined;

/** Each module of `project` is walked at most once, however many references name it. */
function inlineDirectiveSitesOf(project: NfProjectEnvelope): InlineDirectiveSites {
  const files = new Map<string, NfProjectEnvelope["files"][number]>();
  // The first file of a path, as a search of the list finds it.
  for (const file of project.files) if (!files.has(file.path)) files.set(file.path, file);
  const collected = new Map<string, ReturnType<InlineDirectiveSites>>();
  return (modulePath) => {
    if (collected.has(modulePath)) return collected.get(modulePath);
    const file = files.get(modulePath);
    let sites: ReturnType<InlineDirectiveSites>;
    if (file !== undefined) {
      const byCallable = new Map<string, InlineServerFunctionSite[]>();
      for (const site of collectInlineServerFunctionSites(file.module, file.path)) {
        const callableId = nativeDirectiveFunctionId(site.subject);
        const known = byCallable.get(callableId);
        if (known === undefined) byCallable.set(callableId, [site]);
        else known.push(site);
      }
      sites = Object.freeze({ file, byCallable });
    }
    collected.set(modulePath, sites);
    return sites;
  };
}

function selectedInlineDirectiveSite(
  sitesOf: InlineDirectiveSites,
  reference: NativeServerReferenceRecord,
): SelectedInlineDirectiveSite | undefined {
  if (reference.exportName !== nativeDirectiveBindingName(reference.callableId)) return undefined;
  const sites = sitesOf(reference.modulePath);
  if (sites === undefined) return undefined;
  const { file } = sites;
  const matches = (sites.byCallable.get(reference.callableId) ?? []).filter(
    (site) => site.declarationId === reference.declarationId,
  );
  if (matches.length !== 1) return undefined;
  const declaration = nodeAtPath(file.module, matches[0]!.nodePath);
  if (
    declaration === undefined ||
    !InlineServerFunction.is(declaration) ||
    declaration.id !== reference.declarationId
  ) {
    return undefined;
  }
  return Object.freeze({
    analysisName: `#karst-inline:${reference.callableId}`,
    declaration,
    subject: matches[0]!.subject,
  });
}

/**
 * Keys of issuer-signed operation rows an earlier admission admitted, least recently admitted
 * first. A row's per-row checks read only the inputs its key names, so a row with a recorded key
 * passes them again; a key is recorded once every row of its admission passed them.
 */
const ADMITTED_OPERATION_ROWS = new Set<string>();
const ADMITTED_OPERATION_ROWS_LIMIT = 1024;

/**
 * The reuse key of each issuer-signed operation row: every input of its per-row checks, by
 * content. The row, each route at its route path and each canonical-project file its native
 * references name are named by the piece they were decoded from (`decodedArtifactPieceOf`): a
 * piece id is the content id of its bytes, verified when they are read, and values decoded from
 * bytes of one id are equal and deeply frozen. A file piece's id commits to its path, imports,
 * module root and the piece id of each statement, which is every module field the checks read;
 * it is known only when each statement was decoded frozen. The references, the operation pins'
 * activation id, whether the image names a server record and whether each referenced module is
 * emitted as ESM are named by value. A row with an input not decoded from a piece has no key and
 * is checked. The checks that read the whole image run on every admission: the row and reference
 * callable sets, the pins, and the declaration index (module paths and import resolution).
 */
function operationRowKeys(
  artifact: VersionArtifact,
  project: NfProjectEnvelope,
  references: readonly NativeServerReferenceRecord[],
  pins: ArtifactPins,
): (row: ServerOperationArtifactRow) => string | undefined {
  const referencesByCallable = new Map<string, NativeServerReferenceRecord[]>();
  for (const reference of references) {
    const known = referencesByCallable.get(reference.callableId);
    if (known === undefined) referencesByCallable.set(reference.callableId, [reference]);
    else known.push(reference);
  }
  // The first file of a path, as the per-row checks find it; the index build refuses duplicates.
  // A path no file has is keyed "absent"; a file not decoded from its piece has no key.
  const moduleKeys = new Map<string, string | undefined>();
  for (const file of project.files)
    if (!moduleKeys.has(file.path)) moduleKeys.set(file.path, decodedArtifactPieceOf(file)?.id);
  const moduleKey = (path: string): string | undefined =>
    moduleKeys.has(path) ? moduleKeys.get(path) : "absent";
  const routesByPath = new Map<string, VersionArtifact["routes"][number][]>();
  for (const route of artifact.routes) {
    const known = routesByPath.get(route.path);
    if (known === undefined) routesByPath.set(route.path, [route]);
    else known.push(route);
  }
  const serverModules = artifact.serverModules ?? {};
  const head = JSON.stringify([pins.activationId, artifact.serverRecordId !== undefined]);
  return (row) => {
    const piece = decodedArtifactPieceOf(row);
    if (piece === undefined) return undefined;
    const parts: string[] = [head, piece.id];
    for (const reference of referencesByCallable.get(row.callableId) ?? []) {
      const module = moduleKey(reference.modulePath);
      if (module === undefined) return undefined;
      parts.push(
        JSON.stringify([
          reference.serverReferenceId,
          reference.transport,
          reference.callableId,
          reference.declarationId,
          reference.callableVersion,
          reference.modulePath,
          reference.exportName,
          module,
          Object.hasOwn(serverModules, serverModuleOutputPathOf(reference.modulePath)),
        ]),
      );
    }
    for (const route of routesByPath.get(serverRoutePathOf(row.callableId)) ?? []) {
      const routePiece = decodedArtifactPieceOf(route);
      if (routePiece === undefined) return undefined;
      parts.push(routePiece.id);
    }
    return parts.join("\n");
  };
}

function admitOperations(
  artifact: VersionArtifact,
  authority: SelectedArtifactAuthority,
  project: NfProjectEnvelope | undefined,
  nativeOperations: NativeSolidDataOperations | undefined,
  rederive: boolean,
): Promise<ReadonlyMap<string, ServerOperationArtifactRow<ServerCallableContract>>> {
  return workTimedAsync("server-host.admit-operations", () =>
    admitOperationsUntimed(artifact, authority, project, nativeOperations, rederive),
  );
}

/**
 * An operation whose declaring module is interpreted: its route, effects and version are rows of
 * the server NF record the image names, issuer facts the host does not re-derive.
 * Interpreted modules are never emitted as ESM.
 */
function interpretedReference(
  artifact: VersionArtifact,
  reference: NativeServerReferenceRecord,
): boolean {
  return (
    artifact.serverRecordId !== undefined &&
    !Object.hasOwn(artifact.serverModules ?? {}, serverModuleOutputPathOf(reference.modulePath))
  );
}

/** The host's own re-derivation of issuer operation facts; store paths only. */
interface OperationRederivation {
  readonly analysisIndex: DeclIndex;
  readonly analyses: ReadonlyMap<string, ProjectCallableClosure>;
}

type DeclarationLookup = (
  modulePath: string,
  declarationId: string,
  localName?: string,
) => DeclRecord | undefined;

function rederiveOperations(
  artifact: VersionArtifact,
  project: NfProjectEnvelope,
  references: readonly NativeServerReferenceRecord[],
  inline: ReadonlyMap<string, SelectedInlineDirectiveSite>,
  declarationOf: DeclarationLookup,
): OperationRederivation {
  // Off mode records itself on the artifact: the open twin over reference reach, no analysis.
  const open = artifact.effectsAnalysis === false;
  const inputs = open ? undefined : selectedProjectCallableInputs(project);
  const callableFiles = (inputs?.files ?? selectedOpenCallableFiles(project)).map((file) => {
    const additions = [...inline.values()].filter((site) => site.subject.modulePath === file.path);
    if (additions.length === 0) return file;
    return Object.freeze({
      ...file,
      module: Object.freeze({
        ...file.module,
        // An analysis view: the module's assembly record, which must stay last, is left out.
        children: Object.freeze([
          ...moduleCodeStatementsV1(file.module),
          // The inline function joins the index as a named declaration; both kinds share one child layout.
          ...additions.map((site) =>
            Object.freeze({
              ...site.declaration,
              kind: "InlineServerCallableDecl" as const,
              atoms: Object.freeze([site.analysisName]),
            }),
          ),
        ]),
      }),
    });
  });
  const analysisIndex = workTimed("server-host.build-decl-index", () =>
    buildDeclIndex(
      callableFiles.map((file) => ({
        path: file.path,
        module: file.module,
        imports: file.imports,
      })),
    ),
  );
  const roots = references.flatMap((reference) => {
    if (interpretedReference(artifact, reference)) return [];
    const inlineSite = inline.get(reference.serverReferenceId);
    if (inlineSite !== undefined) {
      return [{ modulePath: reference.modulePath, localName: inlineSite.analysisName }];
    }
    const record = declarationOf(
      reference.modulePath,
      reference.declarationId,
      reference.exportName,
    );
    return record === undefined
      ? []
      : [{ modulePath: record.ownerPath, localName: record.localName }];
  });
  const uniqueRoots = [...new Map(roots.map((root) => [canonicalDeclKey(root), root])).values()];
  const callableAnalysis = open
    ? workTimed("server-host.open-project-callables", () =>
        openProjectCallables({ files: callableFiles, roots: uniqueRoots }),
      )
    : workTimed("server-host.analyze-project-callables", () =>
        analyzeProjectCallables({
          files: callableFiles as readonly ProjectCallableFile[],
          roots: uniqueRoots,
          collections: inputs!.collections,
        }),
      );
  return {
    analysisIndex,
    analyses: new Map(
      callableAnalysis.closures.map(
        (closure) => [canonicalDeclKey(closure.root), closure] as const,
      ),
    ),
  };
}

async function admitOperationsUntimed(
  artifact: VersionArtifact,
  authority: SelectedArtifactAuthority,
  project: NfProjectEnvelope | undefined,
  nativeOperations: NativeSolidDataOperations | undefined,
  rederive: boolean,
): Promise<ReadonlyMap<string, ServerOperationArtifactRow<ServerCallableContract>>> {
  const rows = artifact.serverOperations ?? [];
  const references = nativeOperations?.serverReferences ?? [];
  const rowCallableIds = new Set(rows.map((row) => row.callableId));
  const referenceCallableIds = new Set(references.map((reference) => reference.callableId));
  if (
    rows.some((row) => !referenceCallableIds.has(row.callableId)) ||
    references.some((reference) => !rowCallableIds.has(reference.callableId))
  ) {
    throw new ArtifactAdmissionError([
      operationFailure(
        "operation-native-reference-missing",
        "operation rows and native server references do not cover the same callables",
        "identity",
      ),
    ]);
  }
  if (rows.length === 0) return immutableMap([]);
  if (authority.artifactPins === undefined) {
    throw new ArtifactAdmissionError([
      operationFailure(
        "operation-authority-pins-missing",
        "operation-bearing selected image has no host-injected artifact pins",
        "identity",
      ),
    ]);
  }
  // The one check tying the artifact's operations to host-supplied pins. Every
  // reference id is derived from these pins once, below.
  const pins = operationPinsOf(artifact);
  if (
    pins === undefined ||
    pins.programId !== authority.artifactPins.programId ||
    pins.activationId !== authority.artifactPins.activationId
  ) {
    throw new ArtifactAdmissionError([
      operationFailure(
        "operation-pins-mismatch",
        "the artifact's operation pins differ from the host-supplied artifact pins",
        "identity",
      ),
    ]);
  }
  if (project === undefined) {
    throw new ArtifactAdmissionError([
      operationFailure(
        "operation-canonical-project-missing",
        "operation-bearing selected image has no canonical server contributor project witness",
        "identity",
      ),
    ]);
  }
  // Issuer-signed rows whose every per-row input equals that of a row admitted before skip the
  // per-row checks; the image-wide checks above and the index build below always run.
  const rowKeys = rederive ? undefined : operationRowKeys(artifact, project, references, pins);
  const keyOfRow = new Map<ServerOperationArtifactRow, string>();
  const reused = new Set<ServerOperationArtifactRow>();
  if (rowKeys !== undefined) {
    for (const row of rows) {
      const key = rowKeys(row);
      if (key === undefined) continue;
      keyOfRow.set(row, key);
      if (ADMITTED_OPERATION_ROWS.has(key)) reused.add(row);
    }
  }
  workCount("server-host.admit-operations.rows-reused", reused.size);
  const checkedCallables = new Set(
    rows.filter((row) => !reused.has(row)).map((row) => row.callableId),
  );
  const checkedReferences =
    reused.size === 0
      ? references
      : references.filter((reference) => checkedCallables.has(reference.callableId));
  const referenceIdHolds = new Set(
    checkedReferences.filter(
      (reference) =>
        nativeServerReferenceIdOf({
          callableId: reference.callableId,
          callableVersion: reference.callableVersion,
          transport: reference.transport,
          activationId: pins.activationId,
        }) === reference.serverReferenceId,
    ),
  );
  let declarationOf: DeclarationLookup;
  let inlineByReferenceId: ReadonlyMap<string, SelectedInlineDirectiveSite>;
  let rederivation: OperationRederivation | undefined;
  try {
    const index = workTimed("server-host.build-decl-index", () => buildDeclIndex(project.files));
    // One pass over the declarations; each row then looks its declaration up directly.
    const byOwnerAndId = new Map<string, DeclRecord[]>();
    for (const record of index.decls.values()) {
      const key = `${record.ownerPath}\0${record.declaration.id}`;
      const records = byOwnerAndId.get(key);
      if (records === undefined) byOwnerAndId.set(key, [record]);
      else records.push(record);
    }
    declarationOf = (modulePath, declarationId, localName) =>
      byOwnerAndId
        .get(`${modulePath}\0${declarationId}`)
        ?.find((record) => localName === undefined || record.localName === localName);
    const inline = new Map<string, SelectedInlineDirectiveSite>();
    const sitesOf = inlineDirectiveSitesOf(project);
    for (const reference of checkedReferences) {
      const site = selectedInlineDirectiveSite(sitesOf, reference);
      if (site !== undefined) inline.set(reference.serverReferenceId, site);
    }
    inlineByReferenceId = inline;
    rederivation = rederive
      ? rederiveOperations(artifact, project, references, inline, declarationOf)
      : undefined;
  } catch {
    throw new ArtifactAdmissionError([
      operationFailure(
        "operation-rederive-failed",
        "admitted server contributor project could not be indexed",
        "rederive",
      ),
    ]);
  }
  workCount("server-host.admit-operations.rows", rows.length);
  const routeIndex = routeCorrespondenceIndex(artifact, project);
  const referencesByCallable = new Map<string, NativeServerReferenceRecord[]>();
  for (const reference of references) {
    const candidates = referencesByCallable.get(reference.callableId);
    if (candidates === undefined) referencesByCallable.set(reference.callableId, [reference]);
    else candidates.push(reference);
  }
  const catalog = new Map<string, ServerOperationArtifactRow<ServerCallableContract>>();
  for (const row of rows) {
    if (reused.has(row)) {
      catalog.set(row.callableId, row as ServerOperationArtifactRow<ServerCallableContract>);
      continue;
    }
    const contract = row.contract as ServerCallableContract;
    const candidates = referencesByCallable.get(row.callableId) ?? [];
    const reference = candidates.find(
      (candidate) =>
        inlineByReferenceId.has(candidate.serverReferenceId) ||
        declarationOf(candidate.modulePath, candidate.declarationId, candidate.exportName) !==
          undefined,
    );
    const inlineSite =
      reference === undefined ? undefined : inlineByReferenceId.get(reference.serverReferenceId);
    const namedRecord =
      reference === undefined || inlineSite !== undefined
        ? undefined
        : declarationOf(reference.modulePath, reference.declarationId);
    const declaration = inlineSite?.declaration ?? namedRecord?.declaration;
    const interpreted = reference !== undefined && interpretedReference(artifact, reference);
    const transport = declaration === undefined ? null : reifyServerFunctionTransport(declaration);
    const parts =
      declaration === undefined
        ? null
        : (retainedServerCallableParts(declaration) ?? compiledServerCallableParts(declaration));
    const expectedMeaning = inlineSite?.subject.ownerName ?? parts?.name;
    // Store paths only: the host's own effect closure, reachable declarations and version.
    let analysis: ProjectCallableClosure | undefined;
    let rederivedDisagrees = false;
    if (rederivation !== undefined && !interpreted) {
      const analysisRecord =
        reference === undefined
          ? undefined
          : inlineSite === undefined
            ? namedRecord
            : [...rederivation.analysisIndex.decls.values()].find(
                (candidate) =>
                  candidate.ownerPath === reference.modulePath &&
                  candidate.localName === inlineSite.analysisName,
              );
      analysis =
        analysisRecord === undefined
          ? undefined
          : rederivation.analyses.get(canonicalDeclKey(analysisRecord.key));
      const expectedVersion =
        declaration === undefined || analysis === undefined || analysisRecord === undefined
          ? null
          : await canonicalOperationVersionForAdmission(
              declaration,
              {
                ...contract,
                effects: analysis.effects,
              },
              closureReachableIds(analysis),
              pins,
            );
      rederivedDisagrees =
        analysis === undefined ||
        expectedVersion === null ||
        row.operationVersion !== expectedVersion ||
        !isDeepStrictEqual(contract.effects, analysis.effects) ||
        !isDeepStrictEqual(row.capabilityImports, analysis.capabilityImports);
    }
    if (
      reference === undefined ||
      declaration === undefined ||
      rederivedDisagrees ||
      transport === null ||
      parts === null ||
      // Private authored callables receive an exact generated module export.
      // Canonical identity and route correspondence, rather than authored
      // exportedness, prove the selected executable binding below.
      (inlineSite === undefined &&
        (namedRecord === undefined ||
          reference.exportName !== namedRecord.localName ||
          namedRecord.runtimeIdentity !== row.callableId)) ||
      (inlineSite !== undefined &&
        (reference.exportName !== nativeDirectiveBindingName(row.callableId) ||
          nativeDirectiveFunctionId(inlineSite.subject) !== row.callableId)) ||
      row.declarationId !== declaration.id ||
      contract.callableId !== row.callableId ||
      contract.meaning !== expectedMeaning ||
      contract.version !== row.operationVersion ||
      reference.callableVersion !== row.operationVersion ||
      reference.declarationId !== row.declarationId ||
      // `reference` is one of `candidates`.
      candidates.some(
        (candidate) =>
          candidate.declarationId !== reference.declarationId ||
          candidate.modulePath !== reference.modulePath ||
          candidate.callableVersion !== reference.callableVersion ||
          !referenceIdHolds.has(candidate),
      ) ||
      !transportShapesCorrespond(contract.args, transport.args) ||
      !transportShapesCorrespond(contract.result, transport.result) ||
      !isDeepStrictEqual(contract.authorization, { narrowing: OPERATION_NARROWING }) ||
      (!isDeepStrictEqual(contract.execution, EXECUTION) &&
        !isDeepStrictEqual(contract.execution, { ...EXECUTION, commit: "autocommit" })) ||
      row.projection.kind !== "server-function-ref" ||
      row.projection.callableId !== row.callableId ||
      (!interpreted &&
        !exactRouteCorrespondence(
          routeIndex,
          reference,
          row as ServerOperationArtifactRow<ServerCallableContract>,
          analysis === undefined || inlineSite === undefined
            ? analysis
            : Object.freeze({
                ...analysis,
                envelope: Object.freeze({ ...analysis.envelope, name: reference.exportName }),
              }),
        ))
    ) {
      throw new ArtifactAdmissionError([
        operationFailure(
          "operation-row-forged",
          "operation row, native reference, linked declaration, effect closure, version, or executable route disagrees",
          "rederive",
          row as ServerOperationArtifactRow<ServerCallableContract>,
        ),
      ]);
    }
    catalog.set(row.callableId, row as ServerOperationArtifactRow<ServerCallableContract>);
  }
  // Recorded once every row passed its checks (per-row results depend only on the key), most
  // recent last.
  for (const key of keyOfRow.values()) {
    ADMITTED_OPERATION_ROWS.delete(key);
    ADMITTED_OPERATION_ROWS.add(key);
  }
  while (ADMITTED_OPERATION_ROWS.size > ADMITTED_OPERATION_ROWS_LIMIT)
    ADMITTED_OPERATION_ROWS.delete(ADMITTED_OPERATION_ROWS.values().next().value!);
  return immutableMap(catalog);
}

/**
 * Deep serving admission for the exact image selected by the store. Structural
 * admission remains available for publish previews, but operation-capable
 * serving consumes only this selected-image result.
 */
export function admitSelectedArtifactForServing(
  input: SelectedArtifactServingInput,
): Promise<AdmittedSelectedArtifact> {
  return workTimedAsync("server-host.admit-selected-artifact", () =>
    admitSelectedArtifactForServingUntimed(input),
  );
}

interface SelectedArtifactServingInput {
  readonly artifact: VersionArtifact;
  readonly authority: SelectedArtifactAuthority;
  /** Server UI delivery opts in; the current product serves CSR by default. */
  readonly enableUiPlanBinding?: boolean;
}

async function admitSelectedArtifactForServingUntimed(
  input: SelectedArtifactServingInput,
): Promise<AdmittedSelectedArtifact> {
  let artifact: VersionArtifact;
  let authority: SelectedArtifactAuthority;
  try {
    artifact = snapshotVersionArtifactForServing(input.artifact);
    authority = authoritySnapshot(input.authority);
  } catch {
    throw new ArtifactAdmissionError([
      operationFailure(
        "selected-artifact-malformed",
        "selected artifact or authority is not a detached closed own-data snapshot",
        "shape",
      ),
    ]);
  }
  // Results this process already holds for this exact artifact object: its preview admission and
  // its image (layout, manifest, id), each reused only while the snapshot's byte fields equal the
  // bytes that result was derived from. An artifact decoded from canonical accepted bytes counts as
  // preview-admitted; the project-service child records the successor it bound to the signed
  // digest as issuer-signed data.
  const previewed = previewAdmissionOf(input.artifact, artifact);
  const issuerSigned = previewed === "issuer-signed";
  const computed = computedReleaseImageOf(input.artifact, artifact);
  if (previewed === undefined) {
    let failures: ReturnType<typeof admitPreviewArtifact>;
    try {
      failures = admitPreviewArtifact(artifact);
    } catch {
      throw new ArtifactAdmissionError([
        operationFailure(
          "selected-artifact-malformed",
          "selected artifact or authority is not a detached closed own-data snapshot",
          "shape",
        ),
      ]);
    }
    if (failures.length > 0) throw new ArtifactAdmissionError(failures);
  }
  let recomputed: ReleaseImageId;
  let layout: readonly ServedArtifactLayoutEntry[];
  let manifest: ReleaseImageManifest;
  try {
    if (computed !== undefined) {
      // The one image computation of the process that read or received this artifact.
      layout = computed.layout;
      manifest = computed.manifest;
      recomputed = computed.releaseImageId;
    } else {
      ({ layout, manifest, releaseImageId: recomputed } = await computeReleaseImage(artifact));
    }
  } catch (error) {
    if (error instanceof ArtifactImageError) throw error;
    throw new ArtifactImageError(
      "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      "selected served image could not be recomputed",
      {
        tenantId: artifact.tenantId,
        v: artifact.v,
        reason: "record-mismatch",
      },
    );
  }
  // The host's own loader ABI enters the manifest (rule 3): an image computed under another
  // executor environment is not this host's image.
  if (
    recomputed !== authority.releaseImageId ||
    manifest.abi.loader !== MODULE_EXECUTOR_ENVIRONMENT_ABI
  ) {
    throw new ArtifactImageError(
      "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
      "selected served image bytes disagree with the store-selected identity",
      {
        tenantId: artifact.tenantId,
        v: artifact.v,
        imageId: authority.releaseImageId,
        recomputed,
      },
    );
  }
  if (artifact.routes.some((route) => route.handler.kind === "nf")) {
    throw new ArtifactAdmissionError([
      operationFailure(
        "interpreted-route-in-image",
        "interpreted routes are rows of the server NF record, not image routes",
        "shape",
      ),
    ]);
  }
  const selectedProject = artifact.canonicalProject;
  const decodedNativeSolidDataOperations =
    artifact.nativeSolidDataOperations === undefined
      ? undefined
      : workTimed("server-host.native-data-decode", () =>
          decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!),
        );
  workCount(
    "server-host.native-data-decode.bytes",
    artifact.nativeSolidDataOperations?.length ?? 0,
  );
  if (
    (artifact.serverPackages?.length ?? 0) > 0 &&
    authority.runtimePackageMaterialIdentity === undefined
  ) {
    throw new ArtifactAdmissionError([
      operationFailure(
        "runtime-package-material-identity-missing",
        "admitted server packages require an exact installed runtime material identity",
        "identity",
      ),
    ]);
  }
  const serverExecution = deriveServerExecutionManifest(
    artifact,
    layout,
    manifest,
    decodedNativeSolidDataOperations,
    authority.runtimePackageMaterialIdentity ??
      moduleExecutorEnvironmentAbiForContext(
        moduleInvocationContextModeForEmitter(artifact.emitterAbi),
      ),
  );
  const operationCatalog = await admitOperations(
    artifact,
    authority,
    selectedProject,
    decodedNativeSolidDataOperations,
    // Store paths bind bytes only to a manifest in the same writable tree and keep re-deriving.
    !issuerSigned,
  );
  const misplaced = misplacedModuleRoute(artifact);
  if (misplaced !== undefined) {
    throw new ArtifactAdmissionError([
      operationFailure(
        "module-route-path-mismatch",
        `module route ${JSON.stringify(misplaced.path)} is not the route path of the callable its handler names`,
        "identity",
      ),
    ]);
  }
  const nativeSolidDataOperations =
    decodedNativeSolidDataOperations === undefined
      ? undefined
      : // Atlas-side: checks the frozen manifest's id (hashed once) and re-encodes and hashes the
        // native data.
        await workTimedAsync("server-host.bind-native-data", () =>
          bindNativeSolidDataOperations({
            operations: decodedNativeSolidDataOperations,
            imageManifest: manifest,
            releaseImageId: authority.releaseImageId,
          }),
        );
  const exposedArtifact = versionArtifactReadViewForServing(
    artifact,
  ) as unknown as SelectedArtifactView;
  const ui =
    input.enableUiPlanBinding !== true || artifact.uiArtifact === undefined
      ? undefined
      : decodeUiArtifactV1(artifact.uiArtifact);
  const uiNativeData = layout.find((entry) => entry.key === "native-solid/data-operations.bin");
  if (ui !== undefined && uiNativeData === undefined)
    throw new UiPlanError("image-binding", "nativeDataDigest");
  // Atlas-side: checks the frozen manifest's id (hashed once), re-encodes and hashes the UI plan,
  // and hashes the native data, reusing its one decode.
  const uiPlan =
    ui === undefined
      ? undefined
      : await workTimedAsync("server-host.bind-ui-plan", () =>
          bindUiPlanV1({
            plan: ui.plan,
            manifest,
            imageId: authority.releaseImageId,
            nativeDataBytes: uiNativeData!.bytes,
            ...(decodedNativeSolidDataOperations === undefined
              ? {}
              : { nativeData: decodedNativeSolidDataOperations }),
            runtimePackageMaterialIdentity: authority.runtimePackageMaterialIdentity,
          }),
        );
  const selected = Object.freeze({
    artifact: exposedArtifact,
    releaseImageId: authority.releaseImageId,
    operationCatalog,
    ...(nativeSolidDataOperations === undefined ? {} : { nativeSolidDataOperations }),
    ...(uiPlan === undefined ? {} : { uiPlan }),
    [SELECTED_ARTIFACT]: true as const,
  }) as AdmittedSelectedArtifact;
  selectedSlots.set(
    selected,
    Object.freeze({
      artifact,
      // Host-owned layout bytes, shared with the image computation; nothing mutates them.
      layout,
      imageRecordBytes: new TextEncoder().encode(
        JSON.stringify({
          releaseImageId: authority.releaseImageId,
          manifest,
        }),
      ),
      manifest,
      serverExecutionManifest: serverExecution.manifest,
      serverExecutionImageId: serverExecution.imageId,
    }),
  );
  return selected;
}

export function isAdmittedSelectedArtifact(value: unknown): value is AdmittedSelectedArtifact {
  if (typeof value !== "object" || value === null || isProxy(value)) return false;
  const selected = value as AdmittedSelectedArtifact;
  return selectedSlots.has(selected) && selected[SELECTED_ARTIFACT] === true;
}

/** Package-private bridge: serving consumes only the retained admitted bytes. */
export function selectedArtifactExecutionSlotOf(
  selected: AdmittedSelectedArtifact,
): SelectedArtifactExecutionSlot | undefined {
  return selectedSlots.get(selected);
}
