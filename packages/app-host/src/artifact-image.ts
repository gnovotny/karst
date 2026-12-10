import {
  CANONICAL_DIGEST_HEX_LENGTH,
  canonicalBytewiseCompare,
  hashContentBytes,
} from "@karst/crypto";
import { workCount, workEnd, workStart, workTimed, workTimedAsync } from "@karst/crypto/work";
import {
  NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  copyNativeSolidDataOperationsEntryV1,
  nativeSolidDataOperationsPiecesV1,
  nativeSolidDataOperationsPieceEntryKeyV1,
  uiArtifactImageEntriesFromBytesV1,
  releaseImageIdOf,
  type NativeFileRoutePagesV1,
  type ReleaseImageId,
  type ReleaseImageManifest,
} from "@karst/atlas";
import type { EntityStatement } from "@karst/nf-core";
import {
  SERVER_RECORD_ENTRY_KEY,
  type AssetEntry,
  type HttpEntryTableV1,
  type RouteEntry,
  type ServerOperationArtifactRow,
  type VersionArtifact,
} from "./artifact.js";
import { admitServerModuleFactsV1 } from "./server-module-facts.js";
import { MODULE_EXECUTOR_ENVIRONMENT_ABI } from "./module-executor-contract.js";
import {
  artifactBytesUnchanged,
  isDeepFrozenData,
  witnessCurrentArtifactBytes,
} from "./frozen-artifact.js";
import { encodeServedManifest, servedManifestPieceKey } from "./served-manifest-pieces.js";
import {
  artifactBlobPieceOf,
  ownedArtifactBlobPieceOf,
  ownedNativeArtifactPieceOf,
} from "./accepted-artifact-pieces.js";

export { serverModuleOutputPathOf } from "./server-module-artifact-digest.js";

/** Bumped when serializeServedArtifactLayout's field order or file set, or the image.json record shape, changes. */
export const SERVED_ARTIFACT_LAYOUT_ABI = "served-artifact-layout/21";

/** Decoded routes manifest. On disk, owner rows and matcher text are piece references. */
export interface Manifest {
  readonly v: string;
  readonly carrier?: VersionArtifact["carrier"];
  readonly tenantId: string;
  readonly emitterAbi: string;
  readonly routes: readonly RouteEntry[];
  /** Residue module names, in artifact order — each maps to residue/<module>.js. */
  readonly residueModules: readonly string[];
  /**
   * Native server-module paths, sorted bytewise. Each maps to the same nested
   * path below `serverModules/`; paths are never flattened or slash-encoded.
   * ABSENT identifies a retained pre-cut artifact; activation refuses non-empty residue.
   */
  readonly serverModulePaths?: readonly string[];
  /** Exact package roots the module worker may link. Present with serverModulePaths. */
  readonly serverPackages?: readonly string[];
  /** The dependency identity serverPackages link under; publication sets it whenever serverPackages is non-empty. */
  readonly serverPackageIdentity?: string;
  /** Per authored server module, its re-import facts. Only with serverModulePaths. */
  readonly serverModuleFacts?: VersionArtifact["serverModuleFacts"];
  /** Exact qualified physical table name to canonical entity identity. */
  readonly serverTableEntities?: Readonly<Record<string, string>>;
  readonly serverCollectionFacts?: VersionArtifact["serverCollectionFacts"];
  /**
   * Preview static asset metadata. Bytes live in separate assets/<path> image
   * entries, so client modules have their own image digests.
   * JSON.stringify drops `undefined`, so assets-free manifests omit the key
   * (same absence discipline as route `requires` / `argsSchema`).
   */
  readonly assets?: readonly Pick<AssetEntry, "path" | "contentType" | "contentId">[];
  /**
   * Entity declarations. ABSENT when the version has none
   * same absence discipline as `assets` / route `requires` / `argsSchema`.
   */
  readonly entities?: readonly EntityStatement[];
  /**
   * Analysis-only operation/entity contributor project; never an execution selector. On disk each
   * module's top-level statements are piece references, as in the accepted artifact.
   */
  readonly canonicalProject?: VersionArtifact["canonicalProject"];
  /**
   * Canonical executable operation rows. Mirrored here because this manifest is
   * the ON-DISK shape: a field missing from it is silently dropped on the
   * publish→get round trip, and a dropped row reads back as a missing projection
   * — which admission cannot distinguish from a forged partial artifact. Same
   * absence discipline as `entities`, and an EMPTY array is
   * preserved as empty (it means "derived, none declared").
   */
  readonly serverOperations?: readonly ServerOperationArtifactRow[];
  readonly operationPins?: VersionArtifact["operationPins"];
  /** {@link VersionArtifact.serverRecordId}; the image manifest commits it as an entry. */
  readonly serverRecordId?: string;
  /** {@link VersionArtifact.effectsAnalysis}: part of the image identity through this manifest. */
  readonly effectsAnalysis?: false;
  /** {@link VersionArtifact.filePages}: part of the image identity through this manifest. */
  readonly filePages?: NativeFileRoutePagesV1;
  /** {@link VersionArtifact.httpEntries}: part of the image identity through this manifest. */
  readonly httpEntries?: HttpEntryTableV1;
}

export interface ServedArtifactLayoutEntry {
  readonly key: string;
  readonly bytes: Uint8Array;
}

/**
 * Decoded bytes of deeply frozen asset entries whose contentId this process verified (preview
 * admission, or the deploy content store reading them from storage). Such an entry cannot change,
 * so its layout entry reuses these bytes instead of decoding `bytesBase64` again.
 * The bytes are host-owned and never exposed for writing.
 */
const verifiedAssetBytes = new WeakMap<AssetEntry, Uint8Array>();

/** Record verified bytes and, when already bound by the issuer, their content digest. Package-private. */
export function retainVerifiedAssetBytes(
  entry: AssetEntry,
  bytes: Uint8Array,
  digest?: `b3:${string}`,
): void {
  if (!isDeepFrozenData(entry)) return;
  verifiedAssetBytes.set(entry, bytes);
  if (digest !== undefined) entryDigests.set(bytes, digest);
}

/** Verified bytes of a deeply frozen asset entry, when this process verified them. Package-private. */
export function verifiedAssetBytesOf(entry: AssetEntry): Uint8Array | undefined {
  return verifiedAssetBytes.get(entry);
}

/**
 * Image-entry digests by the exact layout byte object hashed. Layout bytes are host-owned and never
 * mutated after serialization, so a byte object reused by a later layout (a retained asset, an
 * unchanged server module) is hashed once.
 */
const entryDigests = new WeakMap<Uint8Array, string>();

/**
 * The encoded bytes of each server module path's latest source. A later layout reuses them, and
 * their digest, only for the identical (path, source); paths absent from the latest artifact are
 * dropped.
 */
const serverModuleBytes = new Map<string, Readonly<{ source: string; bytes: Uint8Array }>>();

function serverModuleEntryBytes(
  path: string,
  source: string,
  encoder: { encode(input: string): Uint8Array },
): Uint8Array {
  const retained = serverModuleBytes.get(path);
  if (retained !== undefined && retained.source === source) return retained.bytes;
  const bytes = encoder.encode(source);
  serverModuleBytes.set(path, Object.freeze({ source, bytes }));
  return bytes;
}

function pruneServerModuleBytes(paths: readonly string[]): void {
  if (serverModuleBytes.size <= paths.length) return;
  const live = new Set(paths);
  for (const path of serverModuleBytes.keys()) if (!live.has(path)) serverModuleBytes.delete(path);
}

/** Asset key of `/m/b3-<hex>.js` or `/m/r/b3-<hex>.js` — dash, not colon (ASSET_PATH_RE). */
const CLIENT_MODULE_ASSET_PATH_RE = new RegExp(
  `^m/(?:r/)?b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}\\.js$`,
);

export function isClientModuleAssetPath(path: string): boolean {
  return CLIENT_MODULE_ASSET_PATH_RE.test(path);
}

export function isClientModuleRequestPath(url: string): boolean {
  return url === "/m" || url.startsWith("/m/");
}

/**
 * Client modules are content-addressed; their relative order in `assets` is not
 * a meaning-bearing input. Non-client assets keep author order.
 */
function layoutAssets(
  assets: readonly AssetEntry[] | undefined,
): readonly AssetEntry[] | undefined {
  if (assets === undefined) return undefined;
  const client: AssetEntry[] = [];
  const rest: AssetEntry[] = [];
  for (const entry of assets) {
    if (isClientModuleAssetPath(entry.path)) client.push(entry);
    else rest.push(entry);
  }
  if (client.length === 0) return assets;
  client.sort((a, b) => canonicalBytewiseCompare(a.path, b.path));
  return [...rest, ...client];
}

/**
 * Path-segment guard (defense-in-depth): `tenantId`, `v`, and residue `module`
 * are interpolated into filesystem paths as single segments. Reject anything
 * that could escape the artifact root. This is a producer programming-contract
 * violation, not a request-path diagnostic — a plain Error, deliberately not
 * diagnostic-coded.
 */
export function assertPathSegment(value: string, label: string): void {
  if (
    value === "" ||
    value === "." ||
    value.includes("..") ||
    value.includes("/") ||
    value.includes("\\")
  ) {
    throw new Error(
      `FsArtifactStore: invalid ${label} ${JSON.stringify(value)} — must be a single path segment (non-empty, no "/", "\\", or "..")`,
    );
  }
}

/**
 * Validate one nested artifact-relative path one segment at a time. Encoded
 * spellings are decoded and checked again so `%2E%2E` cannot evade the `..`
 * fence. The caller owns the leading layout directory (`serverModules`).
 */
export function assertArtifactRelativePath(value: string, label: string): void {
  if (value === "" || value.startsWith("/") || value.endsWith("/") || value.includes("\\")) {
    throw new Error(
      `FsArtifactStore: invalid ${label} ${JSON.stringify(value)} — must be a non-empty relative path`,
    );
  }
  for (const segment of value.split("/")) {
    assertPathSegment(segment, `${label} segment`);
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new Error(
        `FsArtifactStore: invalid ${label} segment ${JSON.stringify(segment)} — malformed percent encoding`,
      );
    }
    if (
      decoded === "" ||
      decoded === "." ||
      decoded.includes("..") ||
      decoded.includes("/") ||
      decoded.includes("\\")
    ) {
      throw new Error(
        `FsArtifactStore: invalid ${label} segment ${JSON.stringify(segment)} — decoded segment escapes its directory`,
      );
    }
  }
}

/**
 * Pure projection of one artifact into the byte-exact layout consumed by this
 * store. The routes index uses canonical key order and retains the semantic order of arrays.
 */
export function serializeServedArtifactLayout(
  a: VersionArtifact,
): readonly ServedArtifactLayoutEntry[] {
  return workTimed("server-host.served-layout-serialize", () =>
    serializeServedArtifactLayoutUntimed(a),
  );
}

function serializeServedArtifactLayoutUntimed(
  a: VersionArtifact,
): readonly ServedArtifactLayoutEntry[] {
  if (
    (a.serverModules === undefined) !== (a.serverPackages === undefined) ||
    (a.serverModules === undefined) !== (a.serverTableEntities === undefined) ||
    (a.serverModules === undefined) !== (a.serverCollectionFacts === undefined) ||
    (a.serverModules === undefined && a.serverModuleFacts !== undefined)
  ) {
    throw new Error(
      "FsArtifactStore: serverModules, serverPackages, serverTableEntities, and serverCollectionFacts must be present or absent together, and serverModuleFacts only with serverModules",
    );
  }
  for (const r of a.residue) {
    assertPathSegment(r.module, "residue module");
  }
  const serverModulePaths =
    a.serverModules === undefined
      ? undefined
      : Object.keys(a.serverModules).sort(canonicalBytewiseCompare);
  for (const path of serverModulePaths ?? []) {
    assertArtifactRelativePath(path, "server module");
  }
  // The dependency identity of the linked packages is present exactly when packages are linked.
  if (
    (a.serverPackages?.length ?? 0) > 0 !== (a.serverPackageIdentity !== undefined) ||
    (a.serverPackageIdentity !== undefined &&
      (typeof a.serverPackageIdentity !== "string" || a.serverPackageIdentity.length === 0))
  ) {
    throw new Error(
      "FsArtifactStore: serverPackageIdentity must be present exactly when serverPackages is non-empty",
    );
  }
  if (serverModulePaths !== undefined) {
    const packages = a.serverPackages!;
    const sortedPackages = [...packages].sort(canonicalBytewiseCompare);
    if (
      packages.some((name, index) => name === "" || name !== sortedPackages[index]) ||
      new Set(packages).size !== packages.length
    ) {
      throw new Error("FsArtifactStore: serverPackages must be non-empty, sorted, and unique");
    }

    for (const route of a.routes) {
      if (
        route.handler.kind === "module" &&
        !Object.hasOwn(a.serverModules!, route.handler.module)
      ) {
        throw new Error(
          `FsArtifactStore: module route ${JSON.stringify(route.path)} names missing server module ${JSON.stringify(route.handler.module)}`,
        );
      }
    }
  } else if (a.routes.some((route) => route.handler.kind === "module")) {
    throw new Error("FsArtifactStore: module route requires a serverModules projection");
  }
  let serverTableEntities: Readonly<Record<string, string>> | undefined;
  if (a.serverTableEntities !== undefined) {
    const candidate: unknown = a.serverTableEntities;
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
      throw new Error("FsArtifactStore: serverTableEntities must be an object");
    }
    const entries = Object.entries(candidate as Record<string, unknown>);
    if (
      entries.some(
        ([physical, entity]) =>
          !physical.startsWith("public.") ||
          physical.length === "public.".length ||
          typeof entity !== "string" ||
          entity.length === 0,
      )
    ) {
      throw new Error(
        "FsArtifactStore: serverTableEntities must map qualified public table names to non-empty entity names",
      );
    }
    serverTableEntities = Object.freeze(
      Object.fromEntries(entries.sort(([aKey], [bKey]) => canonicalBytewiseCompare(aKey, bKey))),
    ) as Readonly<Record<string, string>>;
  }
  const assets = layoutAssets(a.assets);
  const manifest: Manifest = {
    v: a.v,
    ...(a.carrier === undefined ? {} : { carrier: a.carrier }),
    tenantId: a.tenantId,
    emitterAbi: a.emitterAbi,
    routes: a.routes,
    residueModules: a.residue.map((r) => r.module),
    ...(serverModulePaths === undefined
      ? {}
      : {
          serverModulePaths,
          ...(a.serverModuleFacts === undefined
            ? {}
            : {
                serverModuleFacts: admitServerModuleFactsV1(
                  a.serverModuleFacts,
                  a.serverModules,
                  "FsArtifactStore: serverModuleFacts",
                ),
              }),
          serverPackages: a.serverPackages!,
          ...(a.serverPackageIdentity === undefined
            ? {}
            : { serverPackageIdentity: a.serverPackageIdentity }),
          serverTableEntities: serverTableEntities!,
          serverCollectionFacts: a.serverCollectionFacts!,
        }),
    // Absent assets stay absent (JSON.stringify drops undefined) —.
    ...(assets !== undefined
      ? {
          assets: assets.map(({ path, contentType, contentId }) => ({
            path,
            contentType,
            contentId,
          })),
        }
      : {}),
    // Absent entities stay absent (JSON.stringify drops undefined) —.
    ...(a.entities !== undefined ? { entities: a.entities } : {}),
    ...(a.canonicalProject !== undefined
      ? {
          canonicalProject: {
            exports: a.canonicalProject.exports,
            files: a.canonicalProject.files.map((file) => ({
              imports: file.imports,
              module: file.module,
              path: file.path,
            })),
          },
        }
      : {}),
    // Canonical operation rows. An EMPTY array is NOT absence here: it records "derived,
    // and the project declares none", so it must survive the round trip.
    ...(a.serverOperations !== undefined ? { serverOperations: a.serverOperations } : {}),
    // Key-sorted here: the image id must not depend on the caller's key order.
    ...(a.operationPins === undefined
      ? {}
      : {
          operationPins: {
            activationId: a.operationPins.activationId,
            programId: a.operationPins.programId,
          },
        }),
    ...(a.serverRecordId === undefined ? {} : { serverRecordId: a.serverRecordId }),
    ...(a.effectsAnalysis === undefined ? {} : { effectsAnalysis: a.effectsAnalysis }),
    ...(a.filePages === undefined ? {} : { filePages: a.filePages }),
    ...(a.httpEntries === undefined ? {} : { httpEntries: a.httpEntries }),
  };
  const encoder = new TextEncoder();
  const manifestParts = workTimed("server-host.routes-json-serialize", () =>
    encodeServedManifest(manifest),
  );
  const routesJson = manifestParts.bytes;
  const rootModule = ownedArtifactBlobPieceOf(a.nfProto);
  entryDigests.set(rootModule.bytes, rootModule.id);
  workCount("server-host.routes-json-serialize.bytes", routesJson.length);
  let assetDecodes = 0;
  let assetDecodedBytes = 0;
  const entries = [
    {
      key: "routes.json",
      bytes: routesJson,
    },
    { key: "nf.bin", bytes: rootModule.bytes },
    ...a.residue.map((r) => ({
      key: `residue/${r.module}.js`,
      bytes: encoder.encode(r.source),
    })),
    ...(serverModulePaths ?? []).map((path) => ({
      key: `serverModules/${path}`,
      bytes: serverModuleEntryBytes(path, a.serverModules![path]!, encoder),
    })),
    ...manifestParts.pieces.map((piece) => {
      entryDigests.set(piece.bytes, piece.id);
      return { key: servedManifestPieceKey(piece.id), bytes: piece.bytes };
    }),
    ...(assets ?? []).map((asset) => {
      assertArtifactRelativePath(asset.path, "asset");
      let bytes = verifiedAssetBytes.get(asset);
      if (bytes === undefined) {
        const decoded = Buffer.from(asset.bytesBase64, "base64");
        bytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
        assetDecodes += 1;
        assetDecodedBytes += bytes.length;
      }
      return { key: `assets/${asset.path}`, bytes };
    }),
    ...(a.nativeSolidDataOperations === undefined
      ? []
      : nativeDataPieceEntries(a.nativeSolidDataOperations)),
    ...(a.uiArtifact === undefined
      ? []
      : uiArtifactImageEntriesFromBytesV1(a.uiArtifact).map((entry) => {
          entryDigests.set(entry.bytes, entry.digest);
          return { key: entry.key, bytes: entry.bytes };
        })),
  ];
  if (serverModulePaths !== undefined) pruneServerModuleBytes(serverModulePaths);
  // Only assets without verified retained bytes are base64-decoded.
  workCount("server-host.served-layout-asset-decode", assetDecodes);
  workCount("server-host.served-layout-asset-decode.bytes", assetDecodedBytes);
  return entries;
}

/** The index and its complete owned module closure travel as separate image entries. */
function nativeDataPieceEntries(index: Uint8Array): ServedArtifactLayoutEntry[] {
  const owned = copyNativeSolidDataOperationsEntryV1(index);
  // The canonical artifact index already has its blob digest; retain it on the layout copy.
  entryDigests.set(owned, artifactBlobPieceOf(index).id);
  return [
    { key: NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY, bytes: owned },
    ...nativeSolidDataOperationsPiecesV1(owned).map((piece) => {
      const bytes = ownedNativeArtifactPieceOf(piece).bytes;
      entryDigests.set(bytes, piece.id);
      return { key: nativeSolidDataOperationsPieceEntryKeyV1(piece.id), bytes };
    }),
  ];
}

export async function releaseImageManifestOf(
  a: VersionArtifact,
  entries: readonly ServedArtifactLayoutEntry[] = serializeServedArtifactLayout(a),
  moduleExecutorEnvironmentAbi: string = MODULE_EXECUTOR_ENVIRONMENT_ABI,
): Promise<ReleaseImageManifest> {
  if (typeof a.emitterAbi !== "string" || a.emitterAbi.length === 0) {
    throw new ArtifactImageError(
      "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      "served image has no emitter identity (pre-mechanism artifact or malformed publish) — wipe the artifact root and republish",
      { tenantId: a.tenantId, v: a.v, reason: "identity-inputs-missing" },
    );
  }
  const start = workStart();
  let hashed = 0;
  let hashedBytes = 0;
  let serverModuleHashedBytes = 0;
  let serverModules = 0;
  let assetsHashed = 0;
  let reused = 0;
  const digests = await Promise.all(
    entries.map(async (e) => {
      let digest = entryDigests.get(e.bytes);
      if (digest === undefined) {
        hashed += 1;
        hashedBytes += e.bytes.length;
        if (e.key.startsWith("serverModules/")) {
          serverModules += 1;
          serverModuleHashedBytes += e.bytes.length;
        } else if (e.key.startsWith("assets/")) {
          assetsHashed += 1;
        } else if (e.key === "routes.json") {
          workCount("server-host.routes-json-hash.bytes", e.bytes.length);
        }
        digest = await hashContentBytes(e.bytes);
        entryDigests.set(e.bytes, digest);
      } else {
        reused += 1;
      }
      return Object.freeze({ key: e.key, digest });
    }),
  );
  workEnd("server-host.image-manifest", start);
  workCount("server-host.entry-blake3", hashed);
  workCount("server-host.entry-blake3.bytes", hashedBytes);
  workCount("server-host.entry-blake3.reused", reused);
  workCount("server-host.asset-blake3", assetsHashed);
  workCount("server-host.server-module-hash", serverModules);
  workCount("server-host.server-module-hash.bytes", serverModuleHashedBytes);
  // Interpreted server code is committed by reference: the record id is the entry digest, and
  // the record and its units are delivered beside the image.
  if (a.serverRecordId !== undefined) {
    digests.push(Object.freeze({ key: SERVER_RECORD_ENTRY_KEY, digest: a.serverRecordId }));
  }
  // Frozen, so `releaseImageIdOf` hashes this manifest once for every binder that checks it.
  return Object.freeze({
    tenantId: a.tenantId,
    v: a.v,
    carrierPath: a.carrier?.path ?? "",
    carrierModuleId: a.carrier?.moduleId ?? "",
    abi: Object.freeze({
      emitter: a.emitterAbi,
      loader: moduleExecutorEnvironmentAbi,
      layout: SERVED_ARTIFACT_LAYOUT_ABI,
    }),
    entries: Object.freeze(digests),
  });
}

/** One artifact's served layout, image manifest and the id they hash to. */
export interface ComputedReleaseImage {
  readonly layout: readonly ServedArtifactLayoutEntry[];
  readonly manifest: ReleaseImageManifest;
  readonly releaseImageId: ReleaseImageId;
}

/**
 * Images this process computed, by the exact artifact object. Selected-image admission reuses the
 * entry for the same artifact instead of serializing and hashing it again. Only artifacts deeply
 * frozen apart from their byte fields are recorded; the byte fields cannot be frozen, so every
 * reuse first compares them with the copies taken at registration.
 */
const computedImages = new WeakMap<VersionArtifact, ComputedReleaseImage>();

/**
 * Record an image computed for `a` (a store publish). The caller confirmed
 * `witnessCurrentArtifactBytes(a)` immediately before serializing it. Package-private.
 */
export function rememberComputedReleaseImage(
  a: VersionArtifact,
  image: ComputedReleaseImage,
): void {
  computedImages.set(a, Object.freeze({ ...image, layout: Object.freeze([...image.layout]) }));
}

/**
 * The image this process computed for exactly `a`, if any, provided `bytes` (`a` itself, or a
 * snapshot of it) still carries the byte fields the image was computed from. Package-private.
 */
export function computedReleaseImageOf(
  a: VersionArtifact,
  bytes: VersionArtifact = a,
): ComputedReleaseImage | undefined {
  const known = computedImages.get(a);
  if (known === undefined) return undefined;
  if (artifactBytesUnchanged(a, bytes)) return known;
  computedImages.delete(a);
  return undefined;
}

/** Serialize, manifest and hash `a` once under the host's loader ABI, and remember the result. */
export async function computeReleaseImage(a: VersionArtifact): Promise<ComputedReleaseImage> {
  const known = computedReleaseImageOf(a);
  if (known !== undefined && known.manifest.abi.loader === MODULE_EXECUTOR_ENVIRONMENT_ABI)
    return known;
  return workTimedAsync("server-host.image-id", async () => {
    // Taken before serializing: the witness holds exactly the bytes the layout is built from.
    const witnessed = witnessCurrentArtifactBytes(a);
    const layout = serializeServedArtifactLayout(a);
    const manifest = await releaseImageManifestOf(a, layout);
    const releaseImageId = await workTimedAsync("server-host.manifest-hash", () =>
      releaseImageIdOf(manifest),
    );
    const image = Object.freeze({ layout: Object.freeze(layout), manifest, releaseImageId });
    if (witnessed) computedImages.set(a, image);
    return image;
  });
}

export async function releaseImageIdOfArtifact(a: VersionArtifact): Promise<ReleaseImageId> {
  return (await computeReleaseImage(a)).releaseImageId;
}

export class ArtifactImageError extends Error {
  readonly fault = "system" as const;
  constructor(
    readonly code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH" | "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
    message: string,
    readonly params: Record<string, string>,
    options?: ErrorOptions,
  ) {
    super(`${code}: ${message}`, options);
    this.name = "ArtifactImageError";
  }
}
