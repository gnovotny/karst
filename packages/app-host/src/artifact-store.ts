import { constants } from "node:fs";
import { lstat, rename as renameFs } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { nodeOwnedDirectory } from "@karst/os/node";
import { canonicalBytewiseCompare, isCanonicalId } from "@karst/crypto";
import { workTimedAsync } from "@karst/crypto/work";
import {
  NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  bindNativeSolidDataOperationsPiecesV1,
  copyNativeSolidDataOperationsEntryV1,
  nativeSolidDataOperationsPieceIdsV1,
  nativeSolidDataOperationsPieceEntryKeyV1,
  UI_ARTIFACT_ENTRY_KEY,
  UI_ARTIFACT_PIECE_PREFIX,
  uiArtifactPieceEntryKeyV1,
  bindUiArtifactPiecesV1,
  uiArtifactImageEntriesFromBytesV1,
  releaseImageIdOf,
  type ReleaseImageId,
  type ReleaseImageManifest,
} from "@karst/atlas";
import { admitFileRoutePagesV1, admitHttpEntryTableV1, type VersionArtifact } from "./artifact.js";
import { admitServerModuleFactsV1 } from "./server-module-facts.js";
import {
  ArtifactImageError,
  assertArtifactRelativePath,
  assertPathSegment,
  releaseImageManifestOf,
  rememberComputedReleaseImage,
  serializeServedArtifactLayout,
  type Manifest,
  type ServedArtifactLayoutEntry,
} from "./artifact-image.js";
import { MODULE_EXECUTOR_ENVIRONMENT_ABI } from "./module-executor-contract.js";
import { witnessCurrentArtifactBytes } from "./frozen-artifact.js";
import { decodeServedManifest, servedManifestPieceKey } from "./served-manifest-pieces.js";
import { canonicalPolicyJson, policyRefOfJson, type PinPolicy } from "./pin-policy.js";
import { productionHostBootFault } from "./production-host-boot.js";
import {
  openOwnedDirectory,
  openOwnedChildDirectory,
  writeOwnedImmutableFile,
} from "./owned-filesystem.js";

export { serializeServedArtifactLayout, type ServedArtifactLayoutEntry } from "./artifact-image.js";

export const IMAGE_RECORD_KEY = "image.json";
export const IMAGE_POINTER_KEY = "IMAGE";

/** Held-parent traversal keeps publication reads inside exact directories. */
export const openArtifactDirectory = openOwnedDirectory;

export function readArtifactRegularFile(path: string): Promise<Buffer>;
export function readArtifactRegularFile(path: string, encoding: "utf8"): Promise<string>;
export async function readArtifactRegularFile(
  path: string,
  encoding?: "utf8",
): Promise<Buffer | string> {
  const directory = await openArtifactDirectory(dirname(path));
  try {
    const file = await nodeOwnedDirectory.open(
      directory,
      basename(path),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      if (!(await file.stat()).isFile())
        throw new TypeError("artifact input is not a regular file");
      return encoding === undefined ? await file.readFile() : await file.readFile(encoding);
    } finally {
      await file.close();
    }
  } finally {
    await directory.close();
  }
}

const readFile = readArtifactRegularFile;

async function mkdir(path: string, durable = true): Promise<void> {
  await (await openArtifactDirectory(path, true, durable)).close();
}

async function writeFile(path: string, bytes: string | Uint8Array, durable = true): Promise<void> {
  const directory = await openArtifactDirectory(dirname(path));
  try {
    const file = await nodeOwnedDirectory.open(
      directory,
      basename(path),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(bytes);
      if (durable) await file.sync();
    } finally {
      await file.close();
    }
  } finally {
    await directory.close();
  }
}

async function rename(source: string, destination: string, durable = true): Promise<void> {
  const from = await openArtifactDirectory(dirname(source));
  try {
    const to = await openArtifactDirectory(dirname(destination));
    try {
      await renameFs(
        nodeOwnedDirectory.pathWithin(from, basename(source)),
        nodeOwnedDirectory.pathWithin(to, basename(destination)),
      );
      if (!durable) return;
      await from.sync();
      await to.sync();
    } finally {
      await to.close();
    }
  } finally {
    await from.close();
  }
}

export interface FsArtifactStoreEnvironment {
  /** Exact executor environment the published image is intended to run under. */
  readonly moduleExecutorEnvironmentAbi?: string;
  /**
   * `false` for a root that lives only as long as one process (the project-service host child's
   * `.host-<token>` root): images and `ACTIVE` are written without fsync, because no later
   * process reads them. Receipts and occurrence records are written by their owners.
   */
  readonly durable?: boolean;
}

/**
 * Version unknown (fault system) — the served-surface store was asked for a
 * `(tenantId, v)` it never published. Shaped like the house coded diagnostics
 * (see `@karst/nf-interpreter/evaluator` InterpError, `@karst/ts-checker` VerdictDiagnostic):
 * a stable `code` plus a `fault` classification carried on the thrown Error.
 */
export class ArtifactStoreError extends Error {
  readonly code = "KST_VERSION_NOT_FOUND" as const;
  readonly fault = "system" as const;
  constructor(message: string) {
    super(`KST_VERSION_NOT_FOUND: ${message}`);
    this.name = "ArtifactStoreError";
  }
}

interface ImageRecord {
  readonly releaseImageId: string;
  readonly manifest: ReleaseImageManifest;
}

function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "ENOENT";
}

function isPathSegmentError(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith("FsArtifactStore: invalid ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Internal parse/shape failure. `get` maps to KST_SERVED_IMAGE_IDENTITY_UNREADABLE; `publish` maps to KST_SERVED_IMAGE_IDENTITY_MISMATCH. */
class ImageShapeError extends Error {
  constructor(
    message: string,
    readonly kind: "identity-inputs-missing" | "record-mismatch",
  ) {
    super(message);
    this.name = "ImageShapeError";
  }
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ImageShapeError(`${label} is not JSON`, "record-mismatch");
  }
}

function asRoutesManifest(value: unknown): Manifest {
  if (!isRecord(value)) {
    throw new ImageShapeError("routes.json is not an object", "record-mismatch");
  }
  if (
    !Array.isArray(value.residueModules) ||
    value.residueModules.some((m) => typeof m !== "string")
  ) {
    throw new ImageShapeError(
      "routes.json.residueModules is not a string array",
      "record-mismatch",
    );
  }
  const serverModulePaths = value.serverModulePaths;
  if (
    serverModulePaths !== undefined &&
    (!Array.isArray(serverModulePaths) ||
      serverModulePaths.some((path) => typeof path !== "string"))
  ) {
    throw new ImageShapeError(
      "routes.json.serverModulePaths is not a string array",
      "record-mismatch",
    );
  }
  const serverPackages = value.serverPackages;
  const serverTableEntities = value.serverTableEntities;
  const serverCollectionFacts = value.serverCollectionFacts;
  if (
    serverModulePaths !== undefined &&
    (!Array.isArray(serverPackages) || serverPackages.some((name) => typeof name !== "string"))
  ) {
    throw new ImageShapeError(
      "routes.json.serverPackages is missing from a server-module artifact",
      "record-mismatch",
    );
  }
  if (serverModulePaths === undefined && serverPackages !== undefined) {
    throw new ImageShapeError(
      "routes.json.serverPackages is present without serverModulePaths",
      "record-mismatch",
    );
  }
  if (serverModulePaths !== undefined && !isRecord(serverTableEntities)) {
    throw new ImageShapeError(
      "routes.json.serverTableEntities is missing from a server-module artifact",
      "record-mismatch",
    );
  }
  if (serverModulePaths === undefined && serverTableEntities !== undefined) {
    throw new ImageShapeError(
      "routes.json.serverTableEntities is present without serverModulePaths",
      "record-mismatch",
    );
  }
  if (
    serverModulePaths !== undefined &&
    (!isRecord(serverCollectionFacts) ||
      typeof serverCollectionFacts.generation !== "string" ||
      !isRecord(serverCollectionFacts.collections))
  ) {
    throw new ImageShapeError(
      "routes.json.serverCollectionFacts is missing or malformed",
      "record-mismatch",
    );
  }
  if (serverModulePaths === undefined && serverCollectionFacts !== undefined) {
    throw new ImageShapeError(
      "routes.json.serverCollectionFacts is present without serverModulePaths",
      "record-mismatch",
    );
  }
  if (value.serverModuleFacts !== undefined) {
    try {
      admitServerModuleFactsV1(
        value.serverModuleFacts,
        serverModulePaths === undefined
          ? undefined
          : Object.fromEntries((serverModulePaths as string[]).map((path) => [path, ""])),
        "routes.json.serverModuleFacts",
      );
    } catch (error) {
      throw new ImageShapeError((error as Error).message, "record-mismatch");
    }
  }
  if (
    (Array.isArray(serverPackages) && serverPackages.length > 0) !==
      (value.serverPackageIdentity !== undefined) ||
    (value.serverPackageIdentity !== undefined &&
      (typeof value.serverPackageIdentity !== "string" || value.serverPackageIdentity.length === 0))
  ) {
    throw new ImageShapeError(
      "routes.json.serverPackageIdentity must be present exactly when serverPackages is non-empty",
      "record-mismatch",
    );
  }
  if (value.serverRecordId !== undefined && typeof value.serverRecordId !== "string") {
    throw new ImageShapeError("routes.json.serverRecordId is not a string", "record-mismatch");
  }
  if (value.effectsAnalysis !== undefined && value.effectsAnalysis !== false) {
    throw new ImageShapeError("routes.json.effectsAnalysis is not false", "record-mismatch");
  }
  const routes = value.routes;
  if (!Array.isArray(routes)) {
    throw new ImageShapeError("routes.json.routes is not an array", "record-mismatch");
  }
  if (
    routes.some(
      (route) => isRecord(route) && isRecord(route.handler) && route.handler.kind === "nf",
    )
  ) {
    // Interpreted routes are rows of the server NF record the image names.
    throw new ImageShapeError("routes.json carries an interpreted route", "record-mismatch");
  }
  if (
    value.assets !== undefined &&
    (!Array.isArray(value.assets) ||
      value.assets.some(
        (asset) =>
          !isRecord(asset) ||
          Object.keys(asset).sort().join(",") !== "contentId,contentType,path" ||
          typeof asset.path !== "string" ||
          typeof asset.contentType !== "string" ||
          !isCanonicalId("b3:", asset.contentId),
      ))
  ) {
    throw new ImageShapeError(
      "routes.json.assets is not an asset metadata array",
      "record-mismatch",
    );
  }
  if (serverModulePaths !== undefined) {
    const sortedPaths = [...serverModulePaths].sort(canonicalBytewiseCompare);
    const sortedPackages = [...(serverPackages as string[])].sort(canonicalBytewiseCompare);
    const tableEntries = Object.entries(serverTableEntities as Record<string, unknown>);
    const sortedTableNames = tableEntries
      .map(([physical]) => physical)
      .sort(canonicalBytewiseCompare);
    if (
      new Set(serverModulePaths).size !== serverModulePaths.length ||
      serverModulePaths.some((path, index) => path !== sortedPaths[index]) ||
      new Set(serverPackages as string[]).size !== (serverPackages as string[]).length ||
      (serverPackages as string[]).some(
        (name, index) => name === "" || name !== sortedPackages[index],
      ) ||
      tableEntries.some(
        ([physical, entity], index) =>
          physical !== sortedTableNames[index] ||
          !physical.startsWith("public.") ||
          physical.length === "public.".length ||
          typeof entity !== "string" ||
          entity.length === 0,
      )
    ) {
      throw new ImageShapeError(
        "routes.json server-module paths/packages/tables are not canonical rosters",
        "record-mismatch",
      );
    }
  }
  if (
    routes.some(
      (route) => isRecord(route) && isRecord(route.handler) && route.handler.kind === "module",
    ) &&
    serverModulePaths === undefined
  ) {
    throw new ImageShapeError(
      "routes.json carries a module route but drops serverModulePaths",
      "record-mismatch",
    );
  }
  for (const route of routes) {
    if (!isRecord(route) || !isRecord(route.handler) || route.handler.kind !== "module") {
      continue;
    }
    if (
      typeof route.handler.module !== "string" ||
      !serverModulePaths!.includes(route.handler.module)
    ) {
      throw new ImageShapeError(
        "routes.json module route names a missing server module",
        "record-mismatch",
      );
    }
  }
  if (typeof value.emitterAbi !== "string" || value.emitterAbi.length === 0) {
    throw new ImageShapeError("routes.json.emitterAbi is missing", "identity-inputs-missing");
  }
  return value as unknown as Manifest;
}

function asImageRecord(value: unknown): ImageRecord {
  if (!isRecord(value)) {
    throw new ImageShapeError("image.json is not an object", "record-mismatch");
  }
  if (typeof value.releaseImageId !== "string") {
    throw new ImageShapeError("image.json.releaseImageId is not a string", "record-mismatch");
  }
  if (!isRecord(value.manifest)) {
    throw new ImageShapeError("image.json.manifest is not an object", "record-mismatch");
  }
  const abi = value.manifest.abi;
  if (!isRecord(abi)) {
    throw new ImageShapeError("image.json.manifest.abi is not an object", "record-mismatch");
  }
  if (typeof abi.emitter !== "string" || abi.emitter.length === 0) {
    throw new ImageShapeError(
      "image.json.manifest.abi.emitter is missing",
      "identity-inputs-missing",
    );
  }
  return value as unknown as ImageRecord;
}

function refuseGet(err: unknown, tenantId: string, v: string, pointed: string): never {
  if (err instanceof ArtifactImageError) throw err;
  if (isPathSegmentError(err)) throw err;
  if (isEnoent(err)) {
    throw new ArtifactImageError(
      "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      "IMAGE names an image that is not on disk (interrupted wipe or partial restore) — republish this version",
      { tenantId, v, reason: "record-mismatch", pointed },
    );
  }
  const reason = err instanceof ImageShapeError ? err.kind : "record-mismatch";
  throw new ArtifactImageError(
    "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
    reason === "identity-inputs-missing"
      ? "served image has no emitter identity (pre-mechanism artifact or malformed publish) — wipe the artifact root and republish"
      : "served image identity unreadable: IMAGE, image.json or layout bytes are malformed — republish this version",
    { tenantId, v, reason, pointed },
  );
}

function refusePublish(err: unknown, tenantId: string, v: string, imageId: string): never {
  if (err instanceof ArtifactImageError) throw err;
  if (isPathSegmentError(err)) throw err;
  // The cause names what refused the write: bytes already present that differ, or a
  // filesystem failure that left the image incomplete.
  throw new ArtifactImageError(
    "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
    `image directory could not hold the approved image: ${err instanceof Error ? err.message : String(err)}`,
    { tenantId, v, imageId, recomputed: "" },
    { cause: err },
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    const parent = await openArtifactDirectory(dirname(path));
    try {
      await lstat(nodeOwnedDirectory.pathWithin(parent, basename(path)));
      return true;
    } finally {
      await parent.close();
    }
  } catch (err) {
    if (isEnoent(err)) return false;
    throw err;
  }
}

function asUint8Array(buf: Uint8Array): Uint8Array {
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
}

/**
 * Durable, content-addressed store for {@link VersionArtifact}s.
 *
 * Layout:
 *   <root>/<tenantId>/<v>/IMAGE                         — pointer to the one served ReleaseImageId
 *   <root>/<tenantId>/<v>/images/<ReleaseImageId>/      — one immutable image
 *     routes.json, nf.bin, residue/<module>.js, image.json
 *   <root>/<tenantId>/ACTIVE                            — the currently-served v (atomic pointer)
 *
 * Publish-once is per version: identical bytes under the same v are an idempotent
 * no-op; a different image under the same v is refused. IMAGE is installed with
 * a no-replace hard link, never an overwriting rename. Pre-mechanism flat
 * <v>/routes.json layouts (no IMAGE) are refused
 * KST_SERVED_IMAGE_IDENTITY_UNREADABLE at publish and get — wipe the artifact root and republish.
 * local-launcher's published-bootstrap-artifact.ts swallows that read as
 * `published-bootstrap-artifact-read-failed`, so the boot failure is silent.
 */
export class FsArtifactStore {
  readonly #moduleExecutorEnvironmentAbi: string;
  readonly #durable: boolean;

  constructor(
    private readonly root: string,
    environment?: FsArtifactStoreEnvironment,
  ) {
    this.#moduleExecutorEnvironmentAbi =
      environment?.moduleExecutorEnvironmentAbi ?? MODULE_EXECUTOR_ENVIRONMENT_ABI;
    this.#durable = environment?.durable !== false;
  }

  private versionDir(tenantId: string, v: string): string {
    return join(this.root, tenantId, v);
  }

  private imageDir(tenantId: string, v: string, id: string): string {
    return join(this.versionDir(tenantId, v), "images", id);
  }

  async publish(
    a: VersionArtifact,
    opts?: { readonly directoryTenantId?: string },
  ): Promise<ReleaseImageId> {
    const directoryTenantId = opts?.directoryTenantId ?? a.tenantId;
    assertPathSegment(directoryTenantId, "tenantId");
    assertPathSegment(a.v, "v");
    const versionRoot = this.versionDir(directoryTenantId, a.v);
    if (
      (await exists(join(versionRoot, "routes.json"))) &&
      !(await exists(join(versionRoot, IMAGE_POINTER_KEY)))
    ) {
      throw new ArtifactImageError(
        "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
        "pre-mechanism artifact layout (no IMAGE pointer) — wipe the artifact root and republish",
        { tenantId: directoryTenantId, v: a.v, reason: "identity-inputs-missing" },
      );
    }
    const witnessed = witnessCurrentArtifactBytes(a);
    const entries = serializeServedArtifactLayout(a);
    const manifest = await releaseImageManifestOf(a, entries, this.#moduleExecutorEnvironmentAbi);
    const id = await workTimedAsync("server-host.manifest-hash", () => releaseImageIdOf(manifest));
    if (witnessed && this.#moduleExecutorEnvironmentAbi === MODULE_EXECUTOR_ENVIRONMENT_ABI) {
      // Admission of this exact artifact object reuses the layout, manifest and id.
      rememberComputedReleaseImage(a, { layout: entries, manifest, releaseImageId: id });
    }
    try {
      const selected = await readFile(join(versionRoot, IMAGE_POINTER_KEY), "utf8");
      if (selected !== id) {
        throw productionHostBootFault(
          "release-image-mismatch",
          "published version already owns a different immutable ReleaseImage",
        );
      }
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
    const image = await openArtifactDirectory(
      this.imageDir(directoryTenantId, a.v, id),
      true,
      this.#durable,
    );
    try {
      // No directory replacement or recovery deletion. Each complete file is
      // installed once; IMAGE is the final visibility point. Concurrent equal
      // publishers can finish an interrupted image without overwriting bytes.
      // Every write settles before the image handle closes or the refusal returns.
      const writes = await Promise.allSettled(
        [
          ...entries,
          {
            key: IMAGE_RECORD_KEY,
            bytes: Buffer.from(
              JSON.stringify({ releaseImageId: id, manifest } satisfies ImageRecord),
            ),
          },
        ].map(async (entry) => {
          let directory = image;
          try {
            for (const name of entry.key.split("/").slice(0, -1)) {
              const child = await openOwnedChildDirectory(directory, name, true, this.#durable);
              if (directory !== image) await directory.close();
              directory = child;
            }
            await writeOwnedImmutableFile(directory, basename(entry.key), entry.bytes, {
              durable: this.#durable,
            });
          } finally {
            if (directory !== image) await directory.close();
          }
        }),
      );
      const refused = writes.find((write) => write.status === "rejected");
      if (refused !== undefined) throw refused.reason;
    } catch (error) {
      refusePublish(error, directoryTenantId, a.v, id);
    } finally {
      await image.close();
    }
    // Each immutable write either installs the approved bytes or compares an
    // existing file with them. Reading the complete image again adds no proof.
    await this.#pointImage(directoryTenantId, a.v, id);
    return id;
  }

  async get(tenantId: string, v: string): Promise<VersionArtifact> {
    return (await this.#resolve(tenantId, v)).artifact;
  }

  /**
   * Read and verify the pointed image as one value. Activation must retain this
   * id beside the artifact; separate `get()` and `imageOf()` calls would permit
   * an IMAGE-pointer flip between the two reads.
   */
  async getImage(
    tenantId: string,
    v: string,
  ): Promise<{ readonly artifact: VersionArtifact; readonly releaseImageId: ReleaseImageId }> {
    const resolved = await this.#resolve(tenantId, v);
    return Object.freeze({
      artifact: resolved.artifact,
      releaseImageId: resolved.id,
    });
  }

  async imageOf(tenantId: string, v: string): Promise<ReleaseImageId> {
    return (await this.#resolve(tenantId, v)).id;
  }

  /**
   * Persist a pin-policy artifact content-addressed beside the
   * version artifacts — `<root>/<tenantId>/pin-policy/<policyRef>.json`.
   * Returns the policyRef. Re-publish is idempotent (same bytes, same ref);
   * the write is atomic (tmp + rename, the ACTIVE-pointer discipline).
   */
  async publishPinPolicy(tenantId: string, p: PinPolicy): Promise<string> {
    assertPathSegment(tenantId, "tenantId");
    const json = canonicalPolicyJson(p);
    const ref = await policyRefOfJson(json);
    const dir = join(this.root, tenantId, "pin-policy");
    await mkdir(dir, this.#durable);
    const tmp = join(
      dir,
      `${ref}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await writeFile(tmp, json, this.#durable);
    await rename(tmp, join(dir, `${ref}.json`), this.#durable);
    return ref;
  }

  /**
   * Read a pin-policy artifact by ref; `null` when unknown (getActive
   * precedent). Content is RE-VERIFIED against the ref — a corrupted or
   * tampered file is a store-integrity invariant break and throws loudly
   * (system fault), never returns silently-wrong routing weights.
   */
  async getPinPolicy(tenantId: string, ref: string): Promise<PinPolicy | null> {
    assertPathSegment(tenantId, "tenantId");
    assertPathSegment(ref, "policyRef");
    let raw: string;
    try {
      raw = await readFile(join(this.root, tenantId, "pin-policy", `${ref}.json`), "utf8");
    } catch (err) {
      if (isEnoent(err)) return null;
      throw err;
    }
    if ((await policyRefOfJson(raw)) !== ref) {
      throw new Error(
        `FsArtifactStore.getPinPolicy: content/ref mismatch for ${tenantId}/${ref} — store integrity broken`,
      );
    }
    return JSON.parse(raw) as PinPolicy;
  }

  async setActive(tenantId: string, v: string): Promise<void> {
    assertPathSegment(tenantId, "tenantId");
    assertPathSegment(v, "v");
    const tenantDir = join(this.root, tenantId);
    await mkdir(tenantDir, this.#durable);
    const tmp = join(
      tenantDir,
      `ACTIVE.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await writeFile(tmp, v, this.#durable);
    await rename(tmp, join(tenantDir, "ACTIVE"), this.#durable);
  }

  async getActive(tenantId: string): Promise<string | null> {
    assertPathSegment(tenantId, "tenantId");
    const requireSettledPointer = async () => {
      try {
        await readFile(join(this.root, tenantId, "ACTIVE_WRITE.json"));
      } catch (error) {
        if (isEnoent(error)) return;
        throw error;
      }
      // The deployment owner recovers this journal. Boot must not interpret
      // its interrupted detach/install gap as a new, empty tenant.
      throw productionHostBootFault(
        "boot-record-unreadable",
        "ACTIVE transition requires deployment-owner recovery",
      );
    };
    await requireSettledPointer();
    try {
      const raw = await readFile(join(this.root, tenantId, "ACTIVE"), "utf8");
      const active = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
      assertPathSegment(active, "ACTIVE version");
      if (active.includes("\n") || active.includes("\r") || active !== active.trim()) {
        throw new TypeError("ACTIVE must contain one exact version");
      }
      return active;
    } catch (err) {
      if (isEnoent(err)) return null;
      throw err;
    } finally {
      await requireSettledPointer();
    }
  }

  async #resolve(
    tenantId: string,
    v: string,
  ): Promise<{ artifact: VersionArtifact; id: ReleaseImageId }> {
    assertPathSegment(tenantId, "tenantId");
    assertPathSegment(v, "v");
    const pointer = join(this.versionDir(tenantId, v), IMAGE_POINTER_KEY);
    if (!(await exists(pointer))) {
      if (!(await exists(join(this.versionDir(tenantId, v), "routes.json")))) {
        return this.#unknownVersion(tenantId, v);
      }
      throw new ArtifactImageError(
        "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
        "pre-mechanism artifact layout (no IMAGE pointer) — wipe the artifact root and republish",
        { tenantId, v, reason: "identity-inputs-missing" },
      );
    }
    const id = await readFile(pointer, "utf8");
    if (id.length === 0 || id !== id.trim()) {
      throw new ArtifactImageError(
        "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
        "IMAGE names an image that is not on disk (interrupted wipe or partial restore) — republish this version",
        { tenantId, v, reason: "record-mismatch", pointed: id },
      );
    }
    try {
      const { artifact, entries, rec } = await this.#readVerified(tenantId, v, id);
      if (artifact.v !== v) {
        throw new ArtifactImageError(
          "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
          "served image artifact coordinate disagrees with its version directory",
          { tenantId, v, reason: "record-mismatch", artifactVersion: artifact.v },
        );
      }
      const expectedManifest = await releaseImageManifestOf(
        artifact,
        entries,
        this.#moduleExecutorEnvironmentAbi,
      );
      if (!isDeepStrictEqual(rec.manifest, expectedManifest)) {
        throw new ArtifactImageError(
          "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
          "served image identity unreadable: pointer, image.json and bytes disagree",
          {
            tenantId,
            v,
            reason: "record-mismatch",
            pointed: id,
            recorded: rec.releaseImageId,
          },
        );
      }
      const recomputed = await workTimedAsync("server-host.manifest-hash", () =>
        releaseImageIdOf(expectedManifest),
      );
      if (recomputed !== id || rec.releaseImageId !== id) {
        throw new ArtifactImageError(
          "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
          "served image identity unreadable: pointer, image.json and bytes disagree",
          {
            tenantId,
            v,
            reason: "record-mismatch",
            pointed: id,
            recorded: rec.releaseImageId,
            recomputed,
          },
        );
      }
      return { artifact, id: rec.releaseImageId as ReleaseImageId };
    } catch (err) {
      return refuseGet(err, tenantId, v, id);
    }
  }

  async #pointImage(tenantId: string, v: string, id: string): Promise<void> {
    const parent = await openArtifactDirectory(this.versionDir(tenantId, v));
    try {
      await writeOwnedImmutableFile(parent, IMAGE_POINTER_KEY, id, { durable: this.#durable });
    } catch (error) {
      throw productionHostBootFault(
        "release-image-mismatch",
        "immutable ReleaseImage selection refused",
        error,
      );
    } finally {
      await parent.close();
    }
  }

  async #readVerified(
    tenantId: string,
    v: string,
    id: string,
  ): Promise<{
    artifact: VersionArtifact;
    entries: readonly ServedArtifactLayoutEntry[];
    rec: ImageRecord;
  }> {
    const rec = asImageRecord(
      parseJson(
        await readFile(join(this.imageDir(tenantId, v, id), IMAGE_RECORD_KEY), "utf8"),
        "image.json",
      ),
    );
    const { artifact, entries } = await this.#readImageDirBytes(tenantId, v, id, rec.manifest);
    return { artifact, entries, rec };
  }

  async #readImageDirBytes(
    tenantId: string,
    v: string,
    id: string,
    imageManifest: ReleaseImageManifest,
  ): Promise<{ artifact: VersionArtifact; entries: readonly ServedArtifactLayoutEntry[] }> {
    const dir = this.imageDir(tenantId, v, id);
    const routesBuf = await readFile(join(dir, "routes.json"));
    const routesBytes = asUint8Array(routesBuf);
    const manifestParts = await decodeServedManifest(routesBytes, async (key) =>
      asUint8Array(await readFile(join(dir, key))),
    );
    const manifest = asRoutesManifest(manifestParts.value);
    const nfBuf = await readFile(join(dir, "nf.bin"));
    const nfProto = asUint8Array(nfBuf);
    for (const module of manifest.residueModules) assertPathSegment(module, "residue module");
    const residueFiles = await Promise.all(
      manifest.residueModules.map(async (module) => {
        const bytes = asUint8Array(await readFile(join(dir, "residue", `${module}.js`)));
        return { module, bytes };
      }),
    );
    const serverModulePaths = manifest.serverModulePaths;
    for (const path of serverModulePaths ?? []) {
      assertArtifactRelativePath(path, "server module");
    }
    const serverModuleFiles = await Promise.all(
      (serverModulePaths ?? []).map(async (path) => ({
        path,
        bytes: asUint8Array(await readFile(join(dir, "serverModules", path))),
      })),
    );
    const assetFiles = await Promise.all(
      (manifest.assets ?? []).map(async (asset) => {
        assertArtifactRelativePath(asset.path, "asset");
        return { asset, bytes: asUint8Array(await readFile(join(dir, "assets", asset.path))) };
      }),
    );
    const entries: ServedArtifactLayoutEntry[] = [
      { key: "routes.json", bytes: routesBytes },
      { key: "nf.bin", bytes: nfProto.slice() },
      ...residueFiles.map((r) => ({
        key: `residue/${r.module}.js`,
        bytes: r.bytes,
      })),
      ...serverModuleFiles.map((module) => ({
        key: `serverModules/${module.path}`,
        bytes: module.bytes,
      })),
      ...manifestParts.pieces.map(({ id, bytes }) => ({ key: servedManifestPieceKey(id), bytes })),
      ...assetFiles.map(({ asset, bytes }) => ({ key: `assets/${asset.path}`, bytes })),
    ];
    const nativeSolidDataOperationsPath = join(dir, NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY);
    const nativeSolidDataOperations = (await exists(nativeSolidDataOperationsPath))
      ? asUint8Array(await readFile(nativeSolidDataOperationsPath))
      : undefined;
    if (nativeSolidDataOperations !== undefined) {
      const pieces = await Promise.all(
        nativeSolidDataOperationsPieceIdsV1(nativeSolidDataOperations).map(async (id) => ({
          id,
          bytes: asUint8Array(
            await readFile(join(dir, nativeSolidDataOperationsPieceEntryKeyV1(id))),
          ),
        })),
      );
      bindNativeSolidDataOperationsPiecesV1(nativeSolidDataOperations, pieces);
      entries.push(
        { key: NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY, bytes: nativeSolidDataOperations },
        ...pieces.map(({ id, bytes }) => ({
          key: nativeSolidDataOperationsPieceEntryKeyV1(id),
          bytes,
        })),
      );
    }
    let uiArtifact: VersionArtifact["uiArtifact"];
    if (await exists(join(dir, UI_ARTIFACT_ENTRY_KEY))) {
      uiArtifact = asUint8Array(await readFile(join(dir, UI_ARTIFACT_ENTRY_KEY)));
      const pieces = await Promise.all(
        imageManifest.entries
          .filter((entry) => entry.key.startsWith(UI_ARTIFACT_PIECE_PREFIX))
          .map(async (entry) => {
            const hex = entry.key.slice(UI_ARTIFACT_PIECE_PREFIX.length, -4);
            const id = `b3:${hex}` as const;
            if (uiArtifactPieceEntryKeyV1(id) !== entry.key)
              throw new TypeError("invalid UI piece entry");
            return { id, bytes: asUint8Array(await readFile(join(dir, entry.key))) };
          }),
      );
      bindUiArtifactPiecesV1(uiArtifact, pieces);
      const loadedPieces = new Map(
        pieces.map((piece) => [uiArtifactPieceEntryKeyV1(piece.id), piece.bytes]),
      );
      for (const expected of uiArtifactImageEntriesFromBytesV1(uiArtifact)) {
        const bytes =
          expected.key === UI_ARTIFACT_ENTRY_KEY
            ? uiArtifact
            : (loadedPieces.get(expected.key) ??
              asUint8Array(await readFile(join(dir, expected.key))));
        if (
          bytes.length !== expected.bytes.length ||
          bytes.some((byte, index) => byte !== expected.bytes[index])
        ) {
          throw new TypeError(`UI layout entry differs from its carrier: ${expected.key}`);
        }
        entries.push({ key: expected.key, bytes });
      }
    }
    const artifact: VersionArtifact = {
      v: manifest.v,
      ...(manifest.carrier === undefined ? {} : { carrier: manifest.carrier }),
      tenantId: manifest.tenantId,
      emitterAbi: manifest.emitterAbi,
      routes: manifest.routes,
      residue: residueFiles.map((r) => ({
        module: r.module,
        source: new TextDecoder().decode(r.bytes),
      })),
      ...(serverModulePaths === undefined
        ? {}
        : {
            serverModules: Object.fromEntries(
              serverModuleFiles.map((module) => [
                module.path,
                new TextDecoder().decode(module.bytes),
              ]),
            ),
            ...(manifest.serverModuleFacts === undefined
              ? {}
              : { serverModuleFacts: manifest.serverModuleFacts }),
            serverPackages: manifest.serverPackages ?? [],
            ...(manifest.serverPackageIdentity === undefined
              ? {}
              : { serverPackageIdentity: manifest.serverPackageIdentity }),
            serverTableEntities: manifest.serverTableEntities ?? {},
            serverCollectionFacts: manifest.serverCollectionFacts!,
          }),
      nfProto,
      ...(manifest.assets !== undefined
        ? {
            assets: assetFiles.map(({ asset, bytes }) => ({
              ...asset,
              bytesBase64: Buffer.from(bytes).toString("base64"),
            })),
          }
        : {}),
      ...(manifest.entities !== undefined ? { entities: manifest.entities } : {}),
      ...(manifest.canonicalProject !== undefined
        ? { canonicalProject: manifest.canonicalProject }
        : {}),
      ...(manifest.serverOperations !== undefined
        ? { serverOperations: manifest.serverOperations }
        : {}),
      ...(manifest.operationPins === undefined ? {} : { operationPins: manifest.operationPins }),
      ...(nativeSolidDataOperations === undefined
        ? {}
        : {
            nativeSolidDataOperations:
              copyNativeSolidDataOperationsEntryV1(nativeSolidDataOperations),
          }),
      ...(uiArtifact === undefined ? {} : { uiArtifact }),
      ...(manifest.serverRecordId === undefined ? {} : { serverRecordId: manifest.serverRecordId }),
      ...(manifest.effectsAnalysis === undefined
        ? {}
        : { effectsAnalysis: manifest.effectsAnalysis }),
      ...(manifest.filePages === undefined
        ? {}
        : { filePages: admitFileRoutePagesV1(manifest.filePages, "routes.json.filePages") }),
      ...(manifest.httpEntries === undefined ? {} : { httpEntries: manifest.httpEntries }),
    };
    if (artifact.httpEntries !== undefined) {
      admitHttpEntryTableV1(
        artifact.httpEntries,
        artifact.serverModules,
        "routes.json.httpEntries",
        artifact.serverRecordId,
      );
    }
    return { artifact, entries };
  }

  #unknownVersion(tenantId: string, v: string): never {
    throw new ArtifactStoreError(`version unknown: ${tenantId}/${v}`);
  }
}
