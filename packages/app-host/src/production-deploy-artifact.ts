import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import { workCount, workMark, workTimed, workTimedAsync } from "@karst/crypto/work";
import {
  admitUiArtifactPieceV1,
  admitNativeSolidDataOperationsPieceV1,
  releaseImageIdOf,
  type ReleaseImageId,
  type UiArtifactPieceV1,
  type NativeSolidDataOperationsPieceV1,
} from "@karst/atlas";
import {
  admitArtifactAssets,
  recordPreviewAdmission,
  type AssetEntry,
  type VersionArtifact,
} from "./artifact.js";
import { recordCanonicalDecode } from "./frozen-artifact.js";
import {
  releaseImageManifestOf,
  retainVerifiedAssetBytes,
  type ServedArtifactLayoutEntry,
} from "./artifact-image.js";
import {
  acceptedServerArtifactPiecesOf,
  decodeAcceptedServerArtifact,
  decodeAcceptedServerArtifactFromContent,
  encodeAcceptedServerArtifact,
} from "./accepted-artifact-codec.js";
import { verifyArtifactPieceBytes } from "./accepted-artifact-pieces.js";

/**
 * Record the bytes a deeply frozen serving asset was built from, when its `contentId` is the
 * issuer's id of exactly those bytes (the issuer's serving assets). Layout serialization then uses
 * them, and that id as their image-entry digest, instead of decoding `bytesBase64` again.
 */
export const retainIssuedServingAssetBytes: (
  entry: AssetEntry,
  bytes: Uint8Array,
  digest: `b3:${string}`,
) => void = retainVerifiedAssetBytes;

export interface ProductionDeployArtifactWireV1 {
  readonly revision: 1;
  readonly v: string;
  readonly tenantId: string;
  readonly emitterAbi: string;
  readonly routes: VersionArtifact["routes"];
  readonly residue: VersionArtifact["residue"];
  readonly nfProtoBase64: string;
  readonly assets?: VersionArtifact["assets"];
  readonly entities?: VersionArtifact["entities"];
}

export interface ProductionDeployArtifactWireV2 {
  readonly revision: 2;
  readonly artifactBase64: string;
  /** The artifact's pieces (accepted-artifact-pieces.ts), base64 by piece id. */
  readonly piecesBase64: Readonly<Record<string, string>>;
}

/** A revision-4 piece or asset: its bytes inline, or only its id, which the host retains. */
export interface ProductionDeployContentEntryV4 {
  readonly id: `b3:${string}`;
  readonly bytesBase64?: string;
}

/** A serving asset of a revision-4 wire, at its path and type. */
export interface ProductionDeployAssetEntryV4 extends ProductionDeployContentEntryV4 {
  readonly path: string;
  readonly contentType: AssetEntry["contentType"];
}

/**
 * Local activation wire. The accepted artifact travels inline; each of its pieces and each serving
 * asset is inline or named by id only, when the issuer knows the host retains it (the line's base).
 * Every id is a plain content id of its bytes, so inline bytes are verified against it once and a
 * retained id resolves to bytes already verified.
 */
export interface ProductionDeployArtifactWireV4 {
  readonly revision: 4;
  /** The accepted server artifact's exact accepted-history bytes. */
  readonly artifactBase64: string;
  /** The accepted artifact's pieces, its whole closure. */
  readonly pieces: readonly ProductionDeployContentEntryV4[];
  /** The serving assets the publication adds (see {@link servingArtifactWithAssets}). */
  readonly assets: readonly ProductionDeployAssetEntryV4[];
}

/**
 * The serving artifact of an accepted artifact and the publication's serving assets: an asset
 * replaces the accepted asset of its path in place, and new paths follow in order.
 */
export function servingArtifactWithAssets(
  accepted: VersionArtifact,
  assets: readonly AssetEntry[],
): VersionArtifact {
  const byPath = new Map((accepted.assets ?? []).map((asset) => [asset.path, asset]));
  for (const asset of assets) byPath.set(asset.path, asset);
  return Object.freeze({ ...accepted, assets: Object.freeze([...byPath.values()]) });
}

const CONTENT_ID = new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u");

function exactRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("production deploy artifact must be an object");
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  if (
    required.some((key) => !Object.hasOwn(record, key)) ||
    Object.keys(record).some((key) => !allowed.has(key))
  ) {
    throw new TypeError("production deploy artifact has wrong exact keys");
  }
  return record;
}

function canonical(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === undefined || typeof value !== "object")
    throw new TypeError("deploy artifact is not canonical JSON");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.some((key) => record[key] === undefined))
    throw new TypeError("deploy artifact is not canonical JSON");
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

export function productionDeployArtifactWire(
  artifact: VersionArtifact,
): ProductionDeployArtifactWireV1 | ProductionDeployArtifactWireV2 {
  const sourceOnlyKeys = new Set([
    "v",
    "tenantId",
    "emitterAbi",
    "routes",
    "residue",
    "nfProto",
    "assets",
    "entities",
  ]);
  if (Object.keys(artifact).some((key) => !sourceOnlyKeys.has(key))) {
    const bytes = encodeAcceptedServerArtifact(artifact);
    return Object.freeze({
      revision: 2 as const,
      artifactBase64: Buffer.from(bytes).toString("base64"),
      piecesBase64: Object.freeze(
        Object.fromEntries(
          acceptedServerArtifactPiecesOf(bytes).map((piece) => [
            piece.id,
            Buffer.from(piece.bytes).toString("base64"),
          ]),
        ),
      ),
    });
  }
  return Object.freeze({
    revision: 1 as const,
    v: artifact.v,
    tenantId: artifact.tenantId,
    emitterAbi: artifact.emitterAbi,
    routes: artifact.routes,
    residue: artifact.residue,
    nfProtoBase64: Buffer.from(artifact.nfProto).toString("base64"),
    ...(artifact.assets === undefined ? {} : { assets: artifact.assets }),
    ...(artifact.entities === undefined ? {} : { entities: artifact.entities }),
  });
}

export function encodeProductionDeployArtifact(artifact: VersionArtifact): Uint8Array {
  return Buffer.from(`${canonical(productionDeployArtifactWire(artifact))}\n`, "utf8");
}

/**
 * The revision-4 wire from the accepted artifact's exact bytes (`acceptedBase64`, which the
 * publication already holds), its pieces and the publication's serving assets; the accepted
 * artifact is not encoded again. An id in `base` (ids the host retains) travels without its bytes,
 * as does an id already inline earlier on the line. Returns the wire, which a channel line carries
 * as a JSON value of its own, and the ids it references, inline or not: exactly what the host
 * retains for it.
 */
export function encodeProductionDeployArtifactReferences(
  acceptedBase64: string,
  pieces: readonly { readonly id: `b3:${string}`; readonly bytesBase64: () => string }[],
  assets: readonly AssetEntry[],
  base: ReadonlySet<string>,
): { readonly wire: ProductionDeployArtifactWireV4; readonly ids: ReadonlySet<string> } {
  const ids = new Set<string>();
  const entry = (id: `b3:${string}`, bytesBase64: () => string): ProductionDeployContentEntryV4 => {
    const inline = !base.has(id) && !ids.has(id);
    ids.add(id);
    return inline ? { id, bytesBase64: bytesBase64() } : { id };
  };
  const wire: ProductionDeployArtifactWireV4 = {
    revision: 4,
    artifactBase64: acceptedBase64,
    pieces: pieces.map((piece) => entry(piece.id, piece.bytesBase64)),
    assets: assets.map((asset) => ({
      path: asset.path,
      contentType: asset.contentType,
      ...entry(asset.contentId as `b3:${string}`, () => asset.bytesBase64),
    })),
  };
  return { wire, ids };
}

/** One content id's verified bytes, shared by every piece and asset entry naming it. */
interface HeldContent {
  readonly bytes: Uint8Array;
  /** Live or pending revisions that reference this content. */
  readonly revisions: Set<string>;
  uiPiece?: UiArtifactPieceV1;
  nativePiece?: NativeSolidDataOperationsPieceV1;
  /** Frozen asset entries by (path, contentType). */
  readonly entries: Map<string, AssetEntry>;
}

/**
 * The content a host process holds by content id, one map for pieces and assets (one `b3:` space),
 * retained while a live or pending revision references it. Inline bytes are verified against their
 * id once, when the id is not already held; held content is not decoded, hashed or parsed again.
 * An entry naming an id neither inline nor held refuses KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN `candidate-failed`. Each content
 * keeps one frozen asset entry per (path, contentType), so admission and image hashing reuse their
 * results by identity.
 */
export class HostContent {
  readonly #held = new Map<string, HeldContent>();
  readonly #revisions = new Map<string, Set<string>>();

  /** Number of content ids currently retained. */
  get retainedCount(): number {
    return this.#held.size;
  }

  /** The verified bytes of entry `id` (inline when `bytesBase64` is given), held for `revision`. */
  take(id: `b3:${string}`, bytesBase64: string | undefined, revision: string): HeldContent {
    let held = this.#held.get(id);
    if (held === undefined) {
      if (bytesBase64 === undefined)
        throw candidateContentFailure(`deploy content ${id} is neither inline nor retained`);
      workCount("server-host.deploy-piece-cache.miss");
      const buffer = Buffer.from(bytesBase64, "base64");
      const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      try {
        verifyArtifactPieceBytes(id, bytes);
      } catch (error) {
        throw candidateContentFailure(`deploy content ${id} differs from its bytes`, error);
      }
      held = { bytes, revisions: new Set(), entries: new Map() };
      this.#held.set(id, held);
    } else {
      workCount("server-host.deploy-piece-cache.hit");
    }
    if (bytesBase64 === undefined) workCount("server-host.retained-content.ids");
    else {
      workCount("server-host.inline-content.ids");
      workCount("server-host.inline-content.bytes", held.bytes.byteLength);
    }
    held.revisions.add(revision);
    let members = this.#revisions.get(revision);
    if (members === undefined) {
      members = new Set();
      this.#revisions.set(revision, members);
    }
    members.add(id);
    return held;
  }

  /** UI admission belongs to the retained piece, released with its last revision. */
  retainedUiPiece(id: `b3:${string}`): UiArtifactPieceV1 {
    const held = this.#required(id);
    return (held.uiPiece ??= admitUiArtifactPieceV1({ id, bytes: held.bytes }));
  }

  /** Native module admission shares the exact retained piece's revision lifetime. */
  retainedNativePiece(id: `b3:${string}`): NativeSolidDataOperationsPieceV1 {
    const held = this.#required(id);
    return (held.nativePiece ??= admitNativeSolidDataOperationsPieceV1({ id, bytes: held.bytes }));
  }

  #required(id: string): HeldContent {
    const held = this.#held.get(id);
    if (held === undefined) throw new TypeError(`deploy content ${id} is not retained`);
    return held;
  }

  /**
   * The image a successor is taking content for now. A draining generation of that same image may
   * retire meanwhile; its {@link retire} then keeps the holds the successor took under the image's
   * key, which a refused successor releases itself.
   */
  admitting: string | undefined;

  /** Release a retired image's references, unless a successor of that image is being admitted. */
  retire(image: string): void {
    if (image !== this.admitting) this.release(image);
  }

  /**
   * Release `revision`'s references; content no live or pending revision references is dropped.
   * Marks the number of ids still retained (`server-host.content.retained`).
   */
  release(revision: string): void {
    const members = this.#revisions.get(revision);
    if (members === undefined) return;
    this.#revisions.delete(revision);
    for (const id of members) {
      const held = this.#held.get(id);
      if (held === undefined) continue;
      held.revisions.delete(revision);
      if (held.revisions.size === 0) this.#held.delete(id);
    }
    workMark("server-host.content.retained", { ids: this.#held.size });
  }
}

/**
 * Content a line names that the host neither receives nor holds, or inline bytes that differ from
 * their id: the candidate fails as KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN `candidate-failed`, and the coded fields cross the
 * child's failure row.
 */
function candidateContentFailure(detail: string, cause?: unknown): Error {
  return Object.assign(new Error(detail, cause === undefined ? undefined : { cause }), {
    code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
    fault: "system",
    repair: {
      id: "report-system-fault",
      params: { phase: "transition", reason: "candidate-failed", evidence: detail },
    },
  });
}

/**
 * Decode the deploy wire bytes the issuer signed. The content id of exactly these bytes must equal the
 * signed digest; the decoded artifact is then the issuer's data, recorded as preview-admitted so
 * that selected-image admission does not re-derive its operation rows. A revision-4 wire takes its
 * content into `content` for `revision`.
 */
export function decodeSignedProductionDeployArtifact(
  bytes: Uint8Array,
  expectedDigest: string,
  content: HostContent,
  revision: string,
): VersionArtifact {
  workCount("server-host.deploy-envelope-hash.bytes", bytes.length);
  if (productionDeployArtifactDigest(bytes) !== expectedDigest) {
    throw new TypeError("project-service deploy artifact digest mismatch");
  }
  const wire = workTimed(
    "project-service.deploy-envelope-parse",
    () =>
      JSON.parse(
        Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"),
      ) as unknown,
  );
  return decodeIssuerProductionDeployArtifact(wire, content, revision);
}

/** Decode issuer data from the private activation channel, without a storage envelope hash. */
export function decodeIssuerProductionDeployArtifact(
  wire: unknown,
  content: HostContent,
  revision: string,
): VersionArtifact {
  return (wire as { readonly revision?: unknown } | null)?.revision === 4
    ? workTimed("server-host.deploy-wire-decode", () => decodeHostWire(wire, content, revision))
    : decodeDeploy(wire, true);
}

/** A revision-4 entry: an exact `{ id }` or `{ id, bytesBase64 }`, plus `extra` keys. */
function contentEntry(value: unknown, extra: readonly string[] = []): Record<string, unknown> {
  const row = exactRecord(value, ["id", ...extra], ["bytesBase64"]);
  if (
    typeof row.id !== "string" ||
    !CONTENT_ID.test(row.id) ||
    (row.bytesBase64 !== undefined && typeof row.bytesBase64 !== "string")
  ) {
    throw new TypeError("production deploy artifact content entry is invalid");
  }
  return row;
}

function hostWireRow(value: unknown): Record<string, unknown> {
  const row = exactRecord(value, ["revision", "artifactBase64", "pieces", "assets"]);
  if (
    row.revision !== 4 ||
    typeof row.artifactBase64 !== "string" ||
    !Array.isArray(row.pieces) ||
    !Array.isArray(row.assets)
  ) {
    throw new TypeError("production deploy artifact identity is invalid");
  }
  return row;
}

/**
 * Hold the content a revision-4 line names for `revision`, without decoding its artifact: an early
 * preparation's adopting successor takes its own line's content this way.
 */
export function retainProductionDeployArtifactContent(
  wire: unknown,
  content: HostContent,
  revision: string,
): void {
  takeHostWireContent(hostWireRow(wire), content, revision);
}

/** The line's pieces by id and its asset entries, each taken into `content` for `revision`. */
function takeHostWireContent(
  row: Record<string, unknown>,
  content: HostContent,
  revision: string,
): { readonly pieces: ReadonlyMap<string, Uint8Array>; readonly assets: readonly AssetEntry[] } {
  // In wire order, so an id inline earlier on the line is held for a later entry naming it.
  const pieces = new Map<string, Uint8Array>();
  for (const value of row.pieces as unknown[]) {
    const piece = contentEntry(value);
    const id = piece.id as `b3:${string}`;
    pieces.set(id, content.take(id, piece.bytesBase64 as string | undefined, revision).bytes);
  }
  const assets = (row.assets as unknown[]).map((value) => {
    const asset = contentEntry(value, ["path", "contentType"]);
    if (typeof asset.path !== "string" || typeof asset.contentType !== "string") {
      throw new TypeError("production deploy artifact asset is invalid");
    }
    const id = asset.id as `b3:${string}`;
    const held = content.take(id, asset.bytesBase64 as string | undefined, revision);
    const key = `${asset.path}\0${asset.contentType}`;
    const retained = held.entries.get(key);
    if (retained !== undefined) return retained;
    // Property order matches the canonical decoded entry; it reaches routes.json.
    const entry: AssetEntry = Object.freeze({
      path: asset.path,
      contentType: asset.contentType as AssetEntry["contentType"],
      bytesBase64: Buffer.from(
        held.bytes.buffer,
        held.bytes.byteOffset,
        held.bytes.byteLength,
      ).toString("base64"),
      contentId: id,
    });
    // The intake verified these bytes against the id, so admission and image construction reuse it.
    retainVerifiedAssetBytes(entry, held.bytes, id);
    held.entries.set(key, entry);
    return entry;
  });
  return { pieces, assets };
}

function decodeHostWire(value: unknown, content: HostContent, revision: string): VersionArtifact {
  const row = hostWireRow(value);
  const { pieces, assets } = takeHostWireContent(row, content, revision);
  const nested = workTimed("server-host.deploy-nested-artifact-base64-decode", () =>
    Buffer.from(row.artifactBase64 as string, "base64"),
  );
  workCount("server-host.deploy-nested-artifact-base64-decode.bytes", nested.length);
  // The artifact decodes only from pieces this line names.
  const onLine = (id: `b3:${string}`): `b3:${string}` => {
    if (!pieces.has(id))
      throw candidateContentFailure(`deploy artifact piece ${id} is not on the line`);
    return id;
  };
  // The accepted artifact was admitted when its bytes were encoded; only the serving assets the
  // publication adds are admitted here.
  const artifact = decodeAcceptedServerArtifactFromContent(
    nested,
    (id) => pieces.get(onLine(id)),
    (id) => content.retainedUiPiece(onLine(id)),
    (id) => content.retainedNativePiece(onLine(id)),
  );
  const full = servingArtifactWithAssets(artifact, assets);
  // The accepted artifact the decoder returned again, with the same asset entries: the serving
  // artifact built, admitted and recorded for it then.
  const served = SERVING_OF_ACCEPTED.get(artifact)?.deref();
  if (
    served !== undefined &&
    served.assets!.length === full.assets!.length &&
    served.assets!.every((entry, index) => entry === full.assets![index])
  ) {
    workCount("server-host.deploy-serving-artifact.reused");
    return served;
  }
  const refusals = admitArtifactAssets(full);
  if (refusals.length > 0) {
    // The admission refusal is the cause; the deploy error names it instead of hiding it.
    const cause = refusals[0]!;
    throw new TypeError(
      `production deploy artifact failed admission: ${cause.code} ${cause.message}`,
    );
  }
  recordPreviewAdmission(full, "issuer-signed");
  recordCanonicalDecode(full);
  SERVING_OF_ACCEPTED.set(artifact, new WeakRef(full));
  ACCEPTED_OF_SERVING.set(full, artifact);
  return full;
}

/**
 * The last serving artifact `decodeHostWire` built from each decoded accepted artifact, while a
 * preview, an early slot or an image holds it. A line that decodes to the same accepted artifact
 * with the same asset entries is that serving artifact, so the image id and selected-image
 * admission computed for it are reused by identity.
 */
const SERVING_OF_ACCEPTED = new WeakMap<VersionArtifact, WeakRef<VersionArtifact>>();
/**
 * The accepted artifact each serving artifact was built from. A serving artifact copies its
 * fields, so without this the accepted one is unreachable once the decode returns and the
 * decoder's weak record of it (`decodeAcceptedServerArtifactFromContent`) ends at the next
 * collection. It lives as long as a serving artifact built from it: a preview, an early slot or an
 * image the host holds.
 */
const ACCEPTED_OF_SERVING = new WeakMap<VersionArtifact, VersionArtifact>();

function normalizeDeployArtifactAssets(artifact: VersionArtifact): VersionArtifact {
  if (artifact.assets === undefined) return artifact;
  // Asset property order contributes to routes.json and therefore ReleaseImage.
  // Restore the established serving-layout order after canonical wire decoding.
  return Object.freeze({
    ...artifact,
    assets: Object.freeze(
      artifact.assets.map((asset) =>
        Object.freeze({
          path: asset.path,
          contentType: asset.contentType,
          bytesBase64: asset.bytesBase64,
          contentId: asset.contentId,
        }),
      ),
    ),
  });
}

export function decodeProductionDeployArtifact(value: unknown): VersionArtifact {
  return decodeDeploy(value, false);
}

function decodeDeploy(value: unknown, issuerSigned: boolean): VersionArtifact {
  if (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { readonly revision?: unknown }).revision === 4
  ) {
    throw new TypeError("production deploy artifact revision 4 needs its host content");
  }
  if (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { readonly revision?: unknown }).revision === 2
  ) {
    const row = exactRecord(value, ["revision", "artifactBase64", "piecesBase64"]);
    const pieces = row.piecesBase64;
    if (
      typeof row.artifactBase64 !== "string" ||
      pieces === null ||
      typeof pieces !== "object" ||
      Array.isArray(pieces) ||
      Object.values(pieces).some((piece) => typeof piece !== "string")
    ) {
      throw new TypeError("production deploy artifact identity is invalid");
    }
    const pieceBytes = new Map(
      Object.entries(pieces as Record<string, string>).map(
        ([id, base64]) => [id, new Uint8Array(Buffer.from(base64, "base64"))] as const,
      ),
    );
    // The whole serving artifact was admitted when the issuer encoded these bytes. Unsigned
    // bytes are bound to no id, so they are not marked and their reader admits them.
    const artifact = normalizeDeployArtifactAssets(
      decodeAcceptedServerArtifact(Buffer.from(row.artifactBase64, "base64"), (id) =>
        pieceBytes.get(id),
      ),
    );
    if (issuerSigned) recordPreviewAdmission(artifact, "issuer-signed");
    recordCanonicalDecode(artifact);
    return artifact;
  }
  const row = exactRecord(
    value,
    ["revision", "v", "tenantId", "emitterAbi", "routes", "residue", "nfProtoBase64"],
    ["assets", "entities"],
  );
  if (
    row.revision !== 1 ||
    typeof row.v !== "string" ||
    row.v.length === 0 ||
    typeof row.tenantId !== "string" ||
    row.tenantId.length === 0 ||
    typeof row.emitterAbi !== "string" ||
    row.emitterAbi.length === 0 ||
    !Array.isArray(row.routes) ||
    !Array.isArray(row.residue) ||
    typeof row.nfProtoBase64 !== "string" ||
    (row.assets !== undefined && !Array.isArray(row.assets)) ||
    (row.entities !== undefined && !Array.isArray(row.entities))
  ) {
    throw new TypeError("production deploy artifact identity is invalid");
  }
  const assets =
    row.assets === undefined
      ? undefined
      : Object.freeze(
          row.assets.map((value) => {
            const asset = exactRecord(value, ["path", "contentType", "bytesBase64", "contentId"]);
            if (
              typeof asset.path !== "string" ||
              typeof asset.contentType !== "string" ||
              typeof asset.bytesBase64 !== "string" ||
              typeof asset.contentId !== "string" ||
              !CONTENT_ID.test(asset.contentId)
            ) {
              throw new TypeError("production deploy artifact asset is invalid");
            }
            return Object.freeze({
              path: asset.path,
              contentType: asset.contentType,
              bytesBase64: asset.bytesBase64,
              contentId: asset.contentId,
            }) as NonNullable<VersionArtifact["assets"]>[number];
          }),
        );
  return Object.freeze({
    v: row.v,
    tenantId: row.tenantId,
    emitterAbi: row.emitterAbi,
    routes: row.routes as VersionArtifact["routes"],
    residue: row.residue as VersionArtifact["residue"],
    nfProto: new Uint8Array(Buffer.from(row.nfProtoBase64, "base64")),
    ...(assets === undefined ? {} : { assets }),
    ...(row.entities === undefined
      ? {}
      : { entities: row.entities as VersionArtifact["entities"] }),
  });
}

/** The signed `artifactDigest` of deploy wire bytes: their canonical BLAKE3 id. */
export function productionDeployArtifactDigest(bytes: Uint8Array): `b3:${string}` {
  return hashCanonicalId("b3:", bytes);
}

export async function productionDeployReleaseImageId(
  artifact: VersionArtifact,
  moduleExecutorEnvironmentAbi: string,
  entries?: readonly ServedArtifactLayoutEntry[],
): Promise<ReleaseImageId> {
  const manifest = await releaseImageManifestOf(artifact, entries, moduleExecutorEnvironmentAbi);
  return workTimedAsync("server-host.manifest-hash", () => releaseImageIdOf(manifest));
}
