import {
  uiArtifactPiecesV1,
  bindUiArtifactPiecesV1,
  type UiArtifactPieceV1,
  nativeSolidDataOperationsPiecesV1,
  nativeSolidDataOperationsPieceIdsV1,
  bindNativeSolidDataOperationsPiecesV1,
  type NativeSolidDataOperationsPieceV1,
} from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import { workCount, workTimed } from "@karst/crypto/work";
import { isEntityDecl } from "@karst/nf-transform/decl-shape";
import { entityStatementFromNorm } from "@karst/nf-transform/statement-termination";
import { decode, type NormNode, moduleStatements } from "@karst/nf-core";

import {
  admitFileRoutePagesV1,
  admitHttpEntryTableV1,
  admitPreviewArtifact,
  recordPreviewAdmission,
  type ArtifactAdmissionFailure,
  type VersionArtifact,
} from "./artifact.js";
import { recordCanonicalDecode } from "./frozen-artifact.js";
import { admitServerModuleFactsV1 } from "./server-module-facts.js";
import { serializeServedArtifactLayout } from "./artifact-image.js";
import {
  AcceptedServerArtifactPieceMissingError,
  artifactBlobPieceOf,
  artifactChunksOf,
  ownedArtifactBlobPieceOf,
  ownedNativeArtifactPieceOf,
  artifactTextPieceOf,
  ARTIFACT_TEXT_KEY,
  artifactBlobReferenceJson,
  artifactPieceOf,
  artifactPieceReferenceJson,
  canonicalArtifactJson,
  decodeArtifactJsonValue,
  encodedArtifactPieceValue,
  moduleStatementPieceValues,
  canonicalProjectFilePieceOf,
  verifyArtifactPieceBytes,
  type AcceptedServerArtifactPiece,
  type AcceptedServerArtifactPieces,
  type AcceptedServerArtifactPieceSource,
} from "./accepted-artifact-pieces.js";

export {
  AcceptedServerArtifactPieceMissingError,
  artifactPieceOf as acceptedServerArtifactPieceOf,
  type AcceptedServerArtifactPiece,
  type AcceptedServerArtifactPieces,
  type AcceptedServerArtifactPieceSource,
} from "./accepted-artifact-pieces.js";

/**
 * The accepted-history delivery member for the server/replay image.
 *
 * The history object store deliberately treats artifact bytes as opaque. This
 * codec is the boundary that gives `serverArtifactId` a stable meaning: the
 * complete admitted VersionArtifact, including routes, executable partitions and every served
 * layout input. Revision 18 keeps each canonical-project file, each top-level statement of its
 * module, and owner-row, asset and text bodies, in content-addressed pieces (an operation row names
 * no carrier version, so it keeps its piece across carrier edits); a file piece holds its module
 * root with one reference per statement. The operation rows and the canonical project's files and
 * exports are chunked lists (`{"$chunks"}`), so an edit stores the chunks holding the rows it
 * changed. Server module re-import facts are inline. UI and native-data fields are indexes; the UI
 * carrier's part closure is listed in the envelope, the native index names its own. The small
 * artifact envelope and all named pieces travel and are retained together. Decoding does not re-run admission, so a change that
 * makes admission refuse an artifact it admitted before also bumps this revision; the corpus test
 * (`test/accepted-artifacts-corpus.test.ts`) fails until it does.
 */
export const ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION = 18 as const;
export const ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH =
  "/__karst/internal/server/accepted-artifact.json";

const encoder = new TextEncoder();

/** The artifact failed preview admission while being encoded; `failures` are coded. */
export class AcceptedServerArtifactAdmissionError extends TypeError {
  readonly failures: readonly ArtifactAdmissionFailure[];
  constructor(failures: readonly ArtifactAdmissionFailure[]) {
    super("accepted server artifact failed admission");
    this.name = "AcceptedServerArtifactAdmissionError";
    this.failures = failures;
  }
}

/**
 * The admitted decoded artifact of each byte array this process encoded. Decoding those exact
 * bytes again in this process returns it instead of parsing and checking them again.
 */
const ENCODED_ARTIFACTS = new WeakMap<Uint8Array, VersionArtifact>();
/**
 * The deploy decoder's accepted artifacts by the content id of their bytes, while anything else
 * holds them: a later decode of equal bytes in the host (its predecessor read) reuses one instead
 * of decoding again. Other decodes are not registered: their readers key further work by the
 * identity of decoded values, which an artifact from another read would not share. The map never
 * keeps an artifact alive.
 */
const DECODED_ARTIFACTS = new Map<`b3:${string}`, WeakRef<VersionArtifact>>();
/** The piece ids of each registered artifact, in reference order. */
const PIECE_IDS_OF_DECODED = new WeakMap<VersionArtifact, readonly `b3:${string}`[]>();
/** The pieces of each artifact byte array this process encoded or decoded, in reference order. */
const ARTIFACT_PIECES = new WeakMap<Uint8Array, readonly AcceptedServerArtifactPiece[]>();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function ownString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${label} must be non-empty`);
  return value;
}

function ownRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function ownArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value;
}

const ARTIFACT_REQUIRED_KEYS = [
  "emitterAbi",
  "nfProto",
  "residue",
  "routes",
  "tenantId",
  "v",
] as const;
const ARTIFACT_OPTIONAL_KEYS = [
  "assets",
  "canonicalProject",
  "carrier",
  "effectsAnalysis",
  "entities",
  "environmentNames",
  "filePages",
  "httpEntries",
  "nativeSolidDataOperations",
  "operationPins",
  "serverModuleFacts",
  "serverModules",
  "serverOperations",
  "serverCollectionFacts",
  "serverPackageIdentity",
  "serverPackages",
  "serverRecordId",
  "serverTableEntities",
  "uiArtifact",
] as const;

function ownArtifact(value: unknown): VersionArtifact {
  const record = ownRecord(value, "accepted server artifact");
  const allowed = new Set<string>([...ARTIFACT_REQUIRED_KEYS, ...ARTIFACT_OPTIONAL_KEYS]);
  if (
    Object.keys(record).some((key) => !allowed.has(key)) ||
    ARTIFACT_REQUIRED_KEYS.some((key) => !Object.hasOwn(record, key))
  ) {
    throw new TypeError("accepted server artifact has an invalid field set");
  }
  ownString(record.v, "accepted server artifact.v");
  ownString(record.tenantId, "accepted server artifact.tenantId");
  ownString(record.emitterAbi, "accepted server artifact.emitterAbi");
  if (!(record.nfProto instanceof Uint8Array))
    throw new TypeError("accepted server artifact.nfProto must be bytes");
  ownArray(record.routes, "accepted server artifact.routes");
  ownArray(record.residue, "accepted server artifact.residue");
  if (record.carrier !== undefined) {
    const carrier = ownRecord(record.carrier, "accepted server artifact.carrier");
    if (Object.keys(carrier).sort().join(",") !== "moduleId,path") {
      throw new TypeError("accepted server artifact.carrier has an invalid field set");
    }
    ownString(carrier.path, "accepted server artifact.carrier.path");
    ownString(carrier.moduleId, "accepted server artifact.carrier.moduleId");
  }
  if (record.serverModules !== undefined) {
    const modules = ownRecord(record.serverModules, "accepted server artifact.serverModules");
    for (const [path, source] of Object.entries(modules)) {
      ownString(path, "accepted server artifact.serverModules path");
      if (typeof source !== "string") {
        throw new TypeError("accepted server artifact.serverModules values must be strings");
      }
    }
  }
  if (record.serverModuleFacts !== undefined) {
    admitServerModuleFactsV1(
      record.serverModuleFacts,
      record.serverModules as Readonly<Record<string, string>> | undefined,
      "accepted server artifact.serverModuleFacts",
    );
  }
  if (record.environmentNames !== undefined) {
    const names = ownArray(record.environmentNames, "accepted server artifact.environmentNames");
    names.forEach((name, index) => {
      if (typeof name !== "string" || (index > 0 && (names[index - 1] as string) >= name))
        throw new TypeError(
          "accepted server artifact.environmentNames must be sorted unique strings",
        );
    });
  }
  let linkedPackages = 0;
  if (record.serverPackages !== undefined) {
    const packages = ownArray(record.serverPackages, "accepted server artifact.serverPackages");
    for (const packageName of packages)
      ownString(packageName, "accepted server artifact.serverPackages entry");
    linkedPackages = packages.length;
  }
  // The dependency identity of the linked packages is present exactly when packages are linked.
  if (linkedPackages > 0 !== (record.serverPackageIdentity !== undefined)) {
    throw new TypeError(
      "accepted server artifact.serverPackageIdentity must be present exactly when serverPackages is non-empty",
    );
  }
  if (record.serverPackageIdentity !== undefined) {
    ownString(record.serverPackageIdentity, "accepted server artifact.serverPackageIdentity");
  }
  if (record.serverTableEntities !== undefined) {
    const tables = ownRecord(
      record.serverTableEntities,
      "accepted server artifact.serverTableEntities",
    );
    for (const [physical, entity] of Object.entries(tables)) {
      ownString(physical, "accepted server artifact.serverTableEntities key");
      ownString(entity, "accepted server artifact.serverTableEntities value");
    }
  }
  if (record.serverCollectionFacts !== undefined) {
    const facts = ownRecord(
      record.serverCollectionFacts,
      "accepted server artifact.serverCollectionFacts",
    );
    ownString(facts.generation, "accepted server artifact.serverCollectionFacts.generation");
    ownRecord(facts.collections, "accepted server artifact.serverCollectionFacts.collections");
  }
  if (
    (record.serverModules === undefined) !== (record.serverPackages === undefined) ||
    (record.serverModules === undefined) !== (record.serverTableEntities === undefined) ||
    (record.serverModules === undefined) !== (record.serverCollectionFacts === undefined)
  ) {
    throw new TypeError(
      "accepted server artifact server-module fields must be present or absent together",
    );
  }
  if (
    record.nativeSolidDataOperations !== undefined &&
    !(record.nativeSolidDataOperations instanceof Uint8Array)
  ) {
    throw new TypeError("accepted server artifact.nativeSolidDataOperations must be bytes");
  }
  if (record.uiArtifact !== undefined && !(record.uiArtifact instanceof Uint8Array)) {
    throw new TypeError("accepted server artifact.uiArtifact must be bytes");
  }
  if (record.serverRecordId !== undefined) {
    ownString(record.serverRecordId, "accepted server artifact.serverRecordId");
  }
  if (record.effectsAnalysis !== undefined && record.effectsAnalysis !== false) {
    throw new TypeError("accepted server artifact.effectsAnalysis must be false when present");
  }
  if (record.filePages !== undefined)
    admitFileRoutePagesV1(record.filePages, "accepted server artifact.filePages");
  if (record.httpEntries !== undefined) {
    admitHttpEntryTableV1(
      record.httpEntries,
      record.serverModules as Readonly<Record<string, string>> | undefined,
      "accepted server artifact.httpEntries",
      record.serverRecordId as string | undefined,
    );
  }
  return record as unknown as VersionArtifact;
}

/**
 * Preview admission and serving-layout serialization of an artifact being encoded: the one
 * admission of accepted bytes. It validates routes, assets, NF partition/profile/targets,
 * and every path that contributes to the serving layout. It is pure and does not admit a runtime
 * or grant any request authority.
 */
function admitEncodedArtifact(artifact: VersionArtifact): void {
  try {
    const failures = admitPreviewArtifact(artifact);
    if (failures.length > 0) throw new AcceptedServerArtifactAdmissionError(failures);
    serializeServedArtifactLayout(artifact);
  } catch (error) {
    if (error instanceof AcceptedServerArtifactAdmissionError) throw error;
    throw new TypeError("accepted server artifact is not a canonical admitted serving image", {
      cause: error,
    });
  }
}

function artifactWithTextReferences(artifact: VersionArtifact): Record<string, unknown> {
  return {
    ...artifact,
    ...(artifact.serverModules === undefined
      ? {}
      : {
          serverModules: Object.fromEntries(
            Object.entries(artifact.serverModules).map(([path, source]) => {
              if (typeof source !== "string")
                throw new TypeError(
                  "accepted server artifact.serverModules values must be strings",
                );
              return [path, { [ARTIFACT_TEXT_KEY]: artifactTextPieceOf(source).id }];
            }),
          ),
        }),
  };
}

function envelopeFor(artifact: VersionArtifact): unknown {
  return {
    artifact: artifactWithTextReferences(artifact),
    revision: ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION,
    uiPieces:
      artifact.uiArtifact === undefined
        ? []
        : uiArtifactPiecesV1(artifact.uiArtifact).map((piece) => piece.id),
  };
}

function parsedArtifact(bytes: Uint8Array): Readonly<{ text: string; parsed: unknown }> {
  try {
    const text = decoder.decode(bytes);
    return Object.freeze({ text, parsed: JSON.parse(text) as unknown });
  } catch (error) {
    throw new TypeError("accepted server artifact bytes are not canonical JSON", { cause: error });
  }
}

/** Independent statement, asset and owner-row bodies; field/array order stays in the index. */
function pieceValuesOf(artifact: VersionArtifact): readonly object[] {
  return [
    ...(artifact.canonicalProject?.files ?? []).flatMap((file) =>
      moduleStatementPieceValues(file.module),
    ),
    ...(artifact.assets ?? []),
    ...artifact.routes,
    ...artifact.residue,
    ...(artifact.serverOperations ?? []),
    ...(artifact.entities ?? []),
    ...Object.values(artifact.serverCollectionFacts?.collections ?? {}),
    ...(artifact.serverCollectionFacts?.relationPaths ?? []),
    ...(artifact.serverCollectionFacts?.nativeExports ?? []),
  ];
}

/** The whole-project lists an artifact keeps as chunked lists. */
function chunkedListsOf(artifact: VersionArtifact): readonly (readonly unknown[])[] {
  return [
    artifact.serverOperations,
    artifact.canonicalProject?.files,
    artifact.canonicalProject?.exports,
  ].filter((list) => list !== undefined);
}

/** The byte fields an artifact keeps out of line whole, in reference order. */
const BLOB_FIELDS = ["nativeSolidDataOperations", "uiArtifact", "nfProto"] as const;

function blobValuesOf(artifact: VersionArtifact): readonly Uint8Array[] {
  return BLOB_FIELDS.flatMap((field) => {
    const bytes = artifact[field];
    return bytes instanceof Uint8Array ? [bytes] : [];
  });
}

/**
 * The out-of-line piece of each module statement, asset, owner row and byte field, with its
 * reference text. `pieces` lists them once each in reference order; `parsed` are those holding
 * canonical JSON.
 */
function pieceReferences(
  artifact: VersionArtifact,
  pieceOf: (value: object) => AcceptedServerArtifactPiece,
): {
  readonly references: Map<object, string>;
  readonly pieces: readonly AcceptedServerArtifactPiece[];
  readonly parsed: readonly AcceptedServerArtifactPiece[];
} {
  const references = new Map<object, string>();
  const pieces = new Map<string, AcceptedServerArtifactPiece>();
  const parsed: AcceptedServerArtifactPiece[] = [];
  for (const value of pieceValuesOf(artifact)) {
    const piece = pieceOf(value);
    references.set(value, artifactPieceReferenceJson(piece));
    if (!pieces.has(piece.id)) {
      pieces.set(piece.id, piece);
      parsed.push(piece);
    }
  }
  // Each file is a piece whose text names its statements' pieces; the artifact names the file.
  for (const file of artifact.canonicalProject?.files ?? []) {
    const piece = canonicalProjectFilePieceOf(file, pieceOf);
    references.set(file, artifactPieceReferenceJson(piece));
    if (!pieces.has(piece.id)) {
      pieces.set(piece.id, piece);
      parsed.push(piece);
    }
  }
  // Each chunked list is the reference to its runs of element texts.
  for (const list of chunkedListsOf(artifact)) {
    const chunks = artifactChunksOf(
      list.map((element) => canonicalArtifactJson(element, references)),
    );
    references.set(list, chunks.text);
    for (const piece of chunks.pieces) if (!pieces.has(piece.id)) pieces.set(piece.id, piece);
  }
  for (const field of BLOB_FIELDS)
    if (artifact[field] !== undefined && !(artifact[field] instanceof Uint8Array)) {
      throw new TypeError(`accepted server artifact.${field} must be bytes`);
    }
  for (const bytes of blobValuesOf(artifact)) {
    const piece =
      bytes === artifact.nfProto ? ownedArtifactBlobPieceOf(bytes) : artifactBlobPieceOf(bytes);
    references.set(bytes, artifactBlobReferenceJson(piece));
    if (!pieces.has(piece.id)) pieces.set(piece.id, piece);
  }
  for (const source of Object.values(artifact.serverModules ?? {})) {
    if (typeof source !== "string")
      throw new TypeError("accepted server artifact.serverModules values must be strings");
    const piece = artifactTextPieceOf(source);
    pieces.set(piece.id, piece);
  }
  if (artifact.nativeSolidDataOperations !== undefined) {
    for (const piece of nativeSolidDataOperationsPiecesV1(artifact.nativeSolidDataOperations)) {
      pieces.set(piece.id, ownedNativeArtifactPieceOf(piece));
    }
  }
  if (artifact.uiArtifact !== undefined) {
    for (const piece of uiArtifactPiecesV1(artifact.uiArtifact)) pieces.set(piece.id, piece);
  }
  return { references, pieces: Object.freeze([...pieces.values()]), parsed };
}

type ArtifactAsset = NonNullable<VersionArtifact["assets"]>[number];

/**
 * The piece of each recently encoded asset, by its declared identity. An asset is megabytes of
 * base64 that recurs in every revision as a new object, so its piece is found here instead of
 * encoded and hashed again. A hit must hold the same base64 text: the declared `contentId` is only
 * verified by admission, after encoding. Only an asset of exactly the four key fields is held: one
 * with debug descriptors is another value under the same key.
 */
const ASSET_PIECES = new Map<
  string,
  Readonly<{ bytesBase64: string; piece: AcceptedServerArtifactPiece }>
>();
const ASSET_PIECE_LIMIT = 64;

function assetPieceOf(asset: ArtifactAsset): AcceptedServerArtifactPiece {
  if (Object.keys(asset).length !== 4) return artifactPieceOf(asset);
  const key = `${asset.contentId}\0${asset.path}\0${asset.contentType}`;
  const known = ASSET_PIECES.get(key);
  if (known !== undefined && known.bytesBase64 === asset.bytesBase64) {
    ASSET_PIECES.delete(key);
    ASSET_PIECES.set(key, known);
    return known.piece;
  }
  const piece = artifactPieceOf(asset);
  ASSET_PIECES.delete(key);
  ASSET_PIECES.set(key, Object.freeze({ bytesBase64: asset.bytesBase64, piece }));
  if (ASSET_PIECES.size > ASSET_PIECE_LIMIT) ASSET_PIECES.delete(ASSET_PIECES.keys().next().value!);
  return piece;
}

/** The ids of the pieces `artifact` names: what a publication must carry beside its bytes. */
export function acceptedServerArtifactPieceIdsOfArtifact(
  artifact: VersionArtifact,
): ReadonlySet<`b3:${string}`> {
  return new Set(pieceReferences(artifact, artifactPieceOf).pieces.map((piece) => piece.id));
}

function decodeEnvelope(
  bytes: Uint8Array,
  pieceOf: AcceptedServerArtifactPieceSource | undefined,
  uiPieceOf?: (id: `b3:${string}`) => UiArtifactPieceV1,
  nativePieceOf?: (id: `b3:${string}`) => NativeSolidDataOperationsPieceV1,
): VersionArtifact {
  const { text, parsed } = parsedArtifact(bytes);
  supportedEnvelope(parsed);
  const decoded = decodeArtifactJsonValue(parsed, pieceOf);
  const envelope = ownRecord(decoded, "accepted server artifact envelope");
  const rawArtifact = envelope.artifact as VersionArtifact;
  if (rawArtifact.nativeSolidDataOperations !== undefined) {
    // The native index names its parts.
    bindNativeSolidDataOperationsPiecesV1(
      rawArtifact.nativeSolidDataOperations,
      nativeSolidDataOperationsPieceIdsV1(rawArtifact.nativeSolidDataOperations).map((id) => {
        if (nativePieceOf !== undefined) return nativePieceOf(id);
        const bytes = pieceOf?.(id);
        if (bytes === undefined) throw new AcceptedServerArtifactPieceMissingError(id);
        return { id, bytes };
      }),
    );
  }
  const uiIds = ownArray(envelope.uiPieces, "accepted server artifact UI pieces");
  if (rawArtifact.uiArtifact === undefined && uiIds.length !== 0)
    throw new TypeError("UI pieces lack their carrier");
  if (rawArtifact.uiArtifact !== undefined)
    bindUiArtifactPiecesV1(
      rawArtifact.uiArtifact,
      uiIds.map((value) => {
        const id = ownString(value, "UI piece id") as `b3:${string}`;
        if (uiPieceOf !== undefined) return uiPieceOf(id);
        const bytes = pieceOf?.(id);
        if (bytes === undefined) throw new AcceptedServerArtifactPieceMissingError(id);
        return { id, bytes };
      }),
    );
  const artifact = ownArtifact(rawArtifact);
  // Every decoded statement, asset, row and byte field was recorded with the piece it was read
  // from, so the check names each by reference without encoding or hashing it again.
  const { references, pieces } = pieceReferences(artifact, artifactPieceOf);
  // `text` is the fatal UTF-8 decoding of `bytes`, so equal text means equal bytes.
  if (
    workTimed("server-host.artifact-codec-canonical-check", () =>
      canonicalArtifactJson(envelopeFor(artifact), references),
    ) !== text
  ) {
    throw new TypeError("accepted server artifact bytes are not canonical");
  }
  ARTIFACT_PIECES.set(bytes, pieces);
  // Canonical bytes equal the encoding of an artifact that passed admission when it was encoded,
  // so the decoded artifact is admitted without running admission again.
  recordPreviewAdmission(artifact, "rederived");
  recordCanonicalDecode(artifact);
  return artifact;
}

/** The canonical encoding of one part of an artifact, for {@link AcceptedServerArtifactPieces}. */
export function canonicalAcceptedServerArtifactPieceJson(value: object): string {
  return canonicalArtifactJson(value);
}

/**
 * The pieces of artifact bytes this process encoded or decoded, in reference order: what must be
 * stored or delivered beside the bytes.
 */
export function acceptedServerArtifactPiecesOf(
  bytes: Uint8Array,
): readonly AcceptedServerArtifactPiece[] {
  const pieces = ARTIFACT_PIECES.get(bytes);
  if (pieces === undefined)
    throw new TypeError("accepted server artifact bytes were not encoded or decoded here");
  return pieces;
}

/** A piece source over `pieces`, by id. */
export function acceptedServerArtifactPieceSource(
  pieces: Iterable<Readonly<{ id: string; bytes: Uint8Array }>>,
): AcceptedServerArtifactPieceSource {
  const byId = new Map<string, Uint8Array>();
  for (const piece of pieces) byId.set(piece.id, piece.bytes);
  return (id) => byId.get(id);
}

/**
 * Encode a complete VersionArtifact for accepted-history retention. The canonical text is parsed
 * and the decoded copy admitted once, unless a guarded restore's bytes equal the accepted record's
 * ({@link encodeAcceptedServerArtifactWithId}); a refused artifact throws
 * {@link AcceptedServerArtifactAdmissionError}. The decoded copy is retained for the returned
 * bytes (see {@link decodeAcceptedServerArtifact}).
 */
export function encodeAcceptedServerArtifact(
  artifact: VersionArtifact,
  pieces?: AcceptedServerArtifactPieces,
): Uint8Array {
  return encodeArtifact(artifact, pieces, () => false);
}

/**
 * {@link encodeAcceptedServerArtifact} that also returns the bytes' content id, hashed once here.
 * Bytes whose id is `acceptedId`, an accepted record's server artifact id, skip admission: a decode
 * of those bytes does not admit them either (the codec revision rule), and these are those bytes.
 * A caller passes `acceptedId` only from an accepted record; bytes with any other id are admitted.
 */
export function encodeAcceptedServerArtifactWithId(
  artifact: VersionArtifact,
  pieces: AcceptedServerArtifactPieces | undefined,
  acceptedId?: `b3:${string}`,
): Readonly<{ bytes: Uint8Array; id: `b3:${string}` }> {
  let id: `b3:${string}` | undefined;
  const bytes = encodeArtifact(artifact, pieces, (encoded) => {
    id = workTimed("server-host.artifact-codec-hash", () => hashCanonicalId("b3:", encoded));
    return id === acceptedId;
  });
  return Object.freeze({ bytes, id: id! });
}

function encodeArtifact(
  artifact: VersionArtifact,
  pieces: AcceptedServerArtifactPieces | undefined,
  alreadyAccepted: (bytes: Uint8Array) => boolean,
): Uint8Array {
  workCount("server-host.artifact-codec-encode");
  let decoded: VersionArtifact | undefined;
  let referenced: readonly AcceptedServerArtifactPiece[] = [];
  const bytes = workTimed("server-host.artifact-codec-encode", () => {
    if (artifact.nativeSolidDataOperations instanceof Uint8Array) {
      // The accepted field is the index, never the self-contained browser transport.
      bindNativeSolidDataOperationsPiecesV1(
        artifact.nativeSolidDataOperations,
        nativeSolidDataOperationsPiecesV1(artifact.nativeSolidDataOperations),
      );
    }
    const assets = new Set<object>(artifact.assets ?? []);
    const {
      references,
      pieces: all,
      parsed,
    } = pieceReferences(artifact, (value) => {
      const known = pieces?.get(value);
      if (typeof known === "object") return known;
      return assets.has(value) ? assetPieceOf(value as ArtifactAsset) : artifactPieceOf(value);
    });
    referenced = all;
    const splices = new Map<object, string>(references);
    for (const [value, text] of pieces ?? [])
      if (typeof text === "string" && !references.has(value)) splices.set(value, text);
    const text = canonicalArtifactJson(artifactWithTextReferences(artifact), splices);
    // Admission validates the decoded copy. Decoding canonical JSON and encoding it again reproduces `text`, so the envelope embeds `text` instead of a second pass.
    // Each statement and asset piece decodes to its own copy, parsed once per piece byte array; a
    // byte field decodes to its piece's bytes, the caller's own array.
    const parsedById = new Map(parsed.map((piece) => [piece.id, piece.bytes] as const));
    for (const piece of parsed) encodedArtifactPieceValue(piece, (id) => parsedById.get(id));
    // Each piece's bytes are read once, on its first lookup: `bytes` may copy, and the text
    // references only some of the pieces.
    const byId = new Map(all.map((piece) => [piece.id, piece] as const));
    const bytesById = new Map<string, Uint8Array>();
    const copied = decodeArtifactJsonValue(JSON.parse(text), (id) => {
      let bytes = bytesById.get(id);
      if (bytes === undefined) {
        bytes = byId.get(id)?.bytes;
        if (bytes !== undefined) bytesById.set(id, bytes);
      }
      return bytes;
    }) as VersionArtifact;
    const uiPieces =
      artifact.uiArtifact === undefined ? [] : uiArtifactPiecesV1(artifact.uiArtifact);
    // Blob decoding preserves the exact issued UI carrier array and its admitted pieces.
    decoded = ownArtifact(copied);
    const encoded = encoder.encode(
      `{"artifact":${text},"revision":${ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION},"uiPieces":${JSON.stringify(uiPieces.map((piece) => piece.id))}}`,
    );
    // As a decode of the same bytes records it (`decodeEnvelope`).
    if (alreadyAccepted(encoded)) recordPreviewAdmission(decoded, "rederived");
    else admitEncodedArtifact(decoded);
    return encoded;
  });
  ENCODED_ARTIFACTS.set(bytes, decoded!);
  ARTIFACT_PIECES.set(bytes, referenced);
  workCount("server-host.artifact-codec-encode.bytes", bytes.length);
  return bytes;
}

/**
 * Decode the complete server/replay image from history bytes, reading the pieces they reference
 * from `pieceOf`. Admission runs once, when the bytes are encoded; decoding parses them and checks
 * that they are the canonical encoding of the decoded artifact, which then counts as admitted.
 * Bytes this process encoded return the copy admitted at encoding. Bytes equal to those of a live
 * artifact the deploy decoder decoded return it once every piece it names verifies from
 * `pieceOf`. A referenced piece `pieceOf` lacks refuses with
 * {@link AcceptedServerArtifactPieceMissingError}.
 */
export function decodeAcceptedServerArtifact(
  bytes: Uint8Array,
  pieceOf?: AcceptedServerArtifactPieceSource,
): VersionArtifact {
  const encoded = ENCODED_ARTIFACTS.get(bytes);
  if (encoded !== undefined) {
    workCount("server-host.artifact-codec-decode.reused");
    return encoded;
  }
  const known =
    DECODED_ARTIFACTS.size === 0
      ? undefined
      : DECODED_ARTIFACTS.get(hashCanonicalId("b3:", bytes))?.deref();
  if (known === undefined) return decodeFresh(bytes, pieceOf);
  // The caller's pieces must hold what a decode would read, so missing or substituted pieces
  // refuse as they would without the reuse. These bytes are then the pieces of `bytes`.
  const pieces = PIECE_IDS_OF_DECODED.get(known)!.map((id) => {
    const held = pieceOf?.(id);
    if (held === undefined) throw new AcceptedServerArtifactPieceMissingError(id);
    verifyArtifactPieceBytes(id, held);
    return Object.freeze({ id, bytes: held });
  });
  workCount("server-host.artifact-codec-decode.reused");
  ARTIFACT_PIECES.set(bytes, pieces);
  return known;
}

/** Each piece's verified byte array a deploy decode read, by id. Weak: it keeps no content. */
const STORE_READS_OF_DECODED = new WeakMap<
  VersionArtifact,
  ReadonlyMap<`b3:${string}`, WeakRef<Uint8Array>>
>();

/** True when the store still answers every read of `reads` with the identical byte array. */
function storeReadsUnchanged(
  reads: ReadonlyMap<`b3:${string}`, WeakRef<Uint8Array>>,
  pieceOf: AcceptedServerArtifactPieceSource,
): boolean {
  try {
    for (const [id, ref] of reads) {
      // A collected array is not identical to anything the store answers now.
      const then = ref.deref();
      if (then === undefined || pieceOf(id) !== then) return false;
    }
    return true;
  } catch {
    // A piece the store does not answer: the full decode refuses it as it always did.
    return false;
  }
}

/**
 * {@link decodeAcceptedServerArtifact} for the deploy decoder, which reads every piece, UI and
 * native-data pieces through `uiPieceOf` and `nativePieceOf`, from its content store, which owns
 * the pieces' lifetime and admits one token per held byte array. Bytes equal (by their content id,
 * hashed here) to those of a live artifact this decoder decoded return that artifact when the store
 * still answers every piece that decode read, a UI or native-data piece's included, with the
 * identical verified byte array: the inputs a decode would read, so the artifact it would build.
 * Anything else decodes. The result is also reused by later decodes of equal bytes while it lives
 * (see `DECODED_ARTIFACTS`). Package-private.
 */
export function decodeAcceptedServerArtifactFromContent(
  bytes: Uint8Array,
  pieceOf: AcceptedServerArtifactPieceSource,
  uiPieceOf: (id: `b3:${string}`) => UiArtifactPieceV1,
  nativePieceOf: (id: `b3:${string}`) => NativeSolidDataOperationsPieceV1,
): VersionArtifact {
  const id = hashCanonicalId("b3:", bytes);
  const known = DECODED_ARTIFACTS.get(id)?.deref();
  if (known !== undefined && storeReadsUnchanged(STORE_READS_OF_DECODED.get(known)!, pieceOf)) {
    workCount("server-host.artifact-codec-decode.reused");
    return known;
  }
  const reads = new Map<`b3:${string}`, WeakRef<Uint8Array>>();
  const read: AcceptedServerArtifactPieceSource = (piece) => {
    const held = pieceOf(piece);
    if (held !== undefined && !reads.has(piece)) reads.set(piece, new WeakRef(held));
    return held;
  };
  const artifact = decodeFresh(
    bytes,
    read,
    (piece) => {
      read(piece);
      return uiPieceOf(piece);
    },
    (piece) => {
      read(piece);
      return nativePieceOf(piece);
    },
  );
  for (const [decoded, ref] of DECODED_ARTIFACTS)
    if (ref.deref() === undefined) DECODED_ARTIFACTS.delete(decoded);
  PIECE_IDS_OF_DECODED.set(
    artifact,
    ARTIFACT_PIECES.get(bytes)!.map((piece) => piece.id),
  );
  STORE_READS_OF_DECODED.set(artifact, reads);
  DECODED_ARTIFACTS.set(id, new WeakRef(artifact));
  return artifact;
}

function decodeFresh(
  bytes: Uint8Array,
  pieceOf: AcceptedServerArtifactPieceSource | undefined,
  uiPieceOf?: (id: `b3:${string}`) => UiArtifactPieceV1,
  nativePieceOf?: (id: `b3:${string}`) => NativeSolidDataOperationsPieceV1,
): VersionArtifact {
  workCount("server-host.artifact-codec-decode");
  workCount("server-host.artifact-codec-decode.bytes", bytes.length);
  return workTimed("server-host.artifact-codec-decode", () =>
    decodeEnvelope(bytes, pieceOf, uiPieceOf, nativePieceOf),
  );
}

/**
 * The names of the fields accepted server artifact `bytes` carry, read from the envelope without
 * decoding it: for a reader of verified accepted bytes (bytes equal to their accepted id) that
 * needs only which optional fields are present.
 */
export function acceptedServerArtifactFieldsOf(bytes: Uint8Array): ReadonlySet<string> {
  const header = supportedEnvelope(parsedArtifact(bytes).parsed);
  return new Set(Object.keys(ownRecord(header.artifact, "accepted server artifact")));
}

function supportedEnvelope(parsed: unknown): Readonly<Record<string, unknown>> {
  const header = ownRecord(parsed, "accepted server artifact envelope");
  if (
    Object.keys(header).sort().join(",") !== "artifact,revision,uiPieces" ||
    header.revision !== ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION
  ) {
    throw new TypeError("accepted server artifact envelope is unsupported");
  }
  return header;
}

function isEntityDeclaration(node: NormNode): boolean {
  return isEntityDecl(node);
}

/** Exact entity-name to NF declaration identity projection from an admitted artifact. */
export function entityContentIdsFromArtifact(
  artifact: VersionArtifact,
): ReadonlyMap<string, string> {
  const modules = artifact.canonicalProject?.files.map((file) => file.module) ?? [
    decode(new TextDecoder().decode(artifact.nfProto)),
  ];
  const result = new Map<string, string>();
  for (const module of modules) {
    for (const node of moduleStatements(module)) {
      if (!isEntityDeclaration(node)) continue;
      const name = entityStatementFromNorm(node)?.name;
      if (typeof name !== "string" || name.length === 0) continue;
      if (result.has(name))
        throw new TypeError("accepted server artifact has duplicate entity declarations");
      result.set(name, node.id);
    }
  }
  return result;
}
