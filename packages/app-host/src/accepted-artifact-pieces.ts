import { contentIdBoundTo, type NativeSolidDataOperationsPieceV1 } from "@karst/atlas";
import { bytesToHex, hashCanonicalId, hexToBytes, isCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import { isIssuedContentAddressedNode, type NormNode } from "@karst/nf-core";
import { Module } from "@karst/nf-core/nodes";
import { knownDeepFrozenData, recordDecodedDeepFrozenData } from "./frozen-artifact.js";

/**
 * Canonical JSON of the accepted server artifact, and its out-of-line pieces.
 *
 * Each top-level statement of a module of an artifact's `canonicalProject` and each of its assets
 * is one piece: its canonical JSON text, stored beside the artifact under its content id and
 * referenced from the artifact as `{"$piece":"b3:<hex>"}`. A module itself stays in the artifact:
 * its root's fields with one reference per statement. A large byte field (the UI carrier, the
 * native data operations) is a piece of its raw bytes, referenced as `{"$blob":"b3:<hex>"}`. The
 * artifact id (a hash of the artifact bytes) therefore binds every part through its piece id, while
 * an edit stores only the pieces it changed: an edit to one declaration of a module encodes,
 * stores, delivers and decodes that statement's piece, not the module. A whole-project list (the
 * operation rows, the canonical project's files and exports) is `{"$chunks":["b3:<hex>",…]}`:
 * content-defined runs of its element texts, each run a piece holding the canonical JSON array of
 * those texts, so an edit that adds or changes a few elements stores the runs holding them. A piece
 * id is the plain content id `hashCanonicalId("b3:", bytes)`, which is also its served-image entry
 * digest.
 */

/** One out-of-line part of an accepted server artifact. */
export interface AcceptedServerArtifactPiece {
  /** `hashCanonicalId("b3:", bytes)`. */
  readonly id: `b3:${string}`;
  /**
   * UTF-8 canonical JSON of a module statement or asset, or the raw bytes of a byte field. Never written
   * after it is created or verified.
   */
  readonly bytes: Uint8Array;
}

const ARTIFACT_BYTES_KEY = "$bytes";
export const ARTIFACT_PIECE_KEY = "$piece";
export const ARTIFACT_BLOB_KEY = "$blob";
export const ARTIFACT_TEXT_KEY = "$text";
export const ARTIFACT_CHUNKS_KEY = "$chunks";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Canonical encodings of artifact parts the caller already holds, by identity. A string is spliced
 * in place of encoding that value again and must be {@link canonicalArtifactJson} of the same
 * immutable value (or, for a byte array, its blob reference); a piece is the value's out-of-line
 * piece.
 */
export type AcceptedServerArtifactPieces = ReadonlyMap<
  object,
  string | AcceptedServerArtifactPiece
>;

/** Canonical JSON used only after bytes have been represented by a marker. */
export function canonicalArtifactJson(
  value: unknown,
  pieces?: AcceptedServerArtifactPieces,
  seen = new Set<object>(),
): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value) || Object.is(value, -0)) {
        throw new TypeError("accepted server artifact contains a noncanonical number");
      }
      return JSON.stringify(value);
    case "undefined":
    case "bigint":
    case "function":
    case "symbol":
      throw new TypeError("accepted server artifact contains a noncanonical value");
    default:
      break;
  }
  const piece = pieces?.get(value);
  if (typeof piece === "string") return piece;
  if (value instanceof Uint8Array) {
    return `{${JSON.stringify(ARTIFACT_BYTES_KEY)}:"${bytesToHex(value)}"}`;
  }
  if (seen.has(value)) throw new TypeError("accepted server artifact is cyclic");
  seen.add(value);
  let result: string;
  if (Array.isArray(value)) {
    result = `[${value.map((entry) => canonicalArtifactJson(entry, pieces, seen)).join(",")}]`;
  } else {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    result = `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalArtifactJson(entry, pieces, seen)}`)
      .join(",")}}`;
  }
  seen.delete(value);
  return result;
}

/** The reference text of a piece inside the artifact's canonical JSON. */
export function artifactPieceReferenceJson(piece: AcceptedServerArtifactPiece): string {
  return `{${JSON.stringify(ARTIFACT_PIECE_KEY)}:${JSON.stringify(piece.id)}}`;
}

/** The reference text of a byte field kept out of line as the piece of its raw bytes. */
export function artifactBlobReferenceJson(piece: AcceptedServerArtifactPiece): string {
  return `{${JSON.stringify(ARTIFACT_BLOB_KEY)}:${JSON.stringify(piece.id)}}`;
}

/** Resolves a piece id to the bytes stored under it, or undefined when they are absent. */
export type AcceptedServerArtifactPieceSource = (id: `b3:${string}`) => Uint8Array | undefined;

/** A piece the artifact names is absent from its source. */
export class AcceptedServerArtifactPieceMissingError extends TypeError {
  readonly pieceId: string;
  constructor(pieceId: string) {
    super(`accepted server artifact piece ${pieceId} is absent`);
    this.name = "AcceptedServerArtifactPieceMissingError";
    this.pieceId = pieceId;
  }
}

function bytesOfHex(value: unknown): Uint8Array {
  if (typeof value === "string") {
    try {
      return hexToBytes(value);
    } catch {
      /* refused below */
    }
  }
  throw new TypeError("accepted server artifact byte marker is not lowercase hex");
}

/**
 * Decode parsed canonical JSON into frozen data. `{"$bytes": hex}` becomes bytes; a
 * `{"$piece": id}` reference becomes the piece's decoded value from `pieceOf` and a
 * `{"$blob": id}` reference the piece's verified bytes themselves. A piece referenced from `value`
 * (a canonical-project file piece) may hold `{"$piece"}` references to its statements, resolved
 * from the same `pieceOf`; a piece referenced from a piece holds no reference.
 */
export function decodeArtifactJsonValue(
  value: unknown,
  pieceOf?: AcceptedServerArtifactPieceSource,
): unknown {
  return decodeJsonValue(value, pieceOf, pieceOf);
}

/** `nestedPieceOf` resolves references inside a piece `value` references; undefined refuses them. */
function decodeJsonValue(
  value: unknown,
  pieceOf: AcceptedServerArtifactPieceSource | undefined,
  nestedPieceOf: AcceptedServerArtifactPieceSource | undefined,
): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      throw new TypeError("accepted server artifact contains a noncanonical number");
    }
    return value;
  }
  if (Array.isArray(value)) {
    let deepFrozen = true;
    const decoded = value.map((entry) => {
      const child = decodeJsonValue(entry, pieceOf, nestedPieceOf);
      if (deepFrozen && !decodedChildDeepFrozen(child)) deepFrozen = false;
      return child;
    });
    Object.freeze(decoded);
    if (deepFrozen) recordDecodedDeepFrozenData(decoded);
    return decoded;
  }
  if (typeof value !== "object")
    throw new TypeError("accepted server artifact JSON value is invalid");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 1 && keys[0] === ARTIFACT_BYTES_KEY) {
    return bytesOfHex(record[ARTIFACT_BYTES_KEY]);
  }
  if (keys.length === 1 && keys[0] === ARTIFACT_PIECE_KEY) {
    const id = record[ARTIFACT_PIECE_KEY];
    if (pieceOf === undefined || typeof id !== "string" || !isCanonicalId("b3:", id)) {
      throw new TypeError("accepted server artifact piece reference is invalid");
    }
    const bytes = pieceOf(id as `b3:${string}`);
    if (bytes === undefined) throw new AcceptedServerArtifactPieceMissingError(id);
    return artifactPieceValue(id as `b3:${string}`, bytes, nestedPieceOf);
  }
  if (keys.length === 1 && keys[0] === ARTIFACT_TEXT_KEY) {
    const id = record[ARTIFACT_TEXT_KEY];
    if (pieceOf === undefined || typeof id !== "string" || !isCanonicalId("b3:", id)) {
      throw new TypeError("accepted server artifact piece reference is invalid");
    }
    const bytes = pieceOf(id as `b3:${string}`);
    if (bytes === undefined) throw new AcceptedServerArtifactPieceMissingError(id);
    verifyArtifactPieceBytes(id as `b3:${string}`, bytes);
    return artifactTextValue(id as `b3:${string}`, bytes);
  }
  if (keys.length === 1 && keys[0] === ARTIFACT_CHUNKS_KEY) {
    const ids = record[ARTIFACT_CHUNKS_KEY];
    if (
      pieceOf === undefined ||
      !Array.isArray(ids) ||
      !ids.every((id) => typeof id === "string" && isCanonicalId("b3:", id))
    ) {
      throw new TypeError("accepted server artifact chunk reference is invalid");
    }
    const elements = (ids as `b3:${string}`[]).flatMap((id) => {
      const bytes = pieceOf(id);
      if (bytes === undefined) throw new AcceptedServerArtifactPieceMissingError(id);
      return artifactChunkElements(id, bytes);
    });
    return decodeJsonValue(elements, pieceOf, nestedPieceOf);
  }
  if (keys.length === 1 && keys[0] === ARTIFACT_BLOB_KEY) {
    const id = record[ARTIFACT_BLOB_KEY];
    if (pieceOf === undefined || typeof id !== "string" || !isCanonicalId("b3:", id)) {
      throw new TypeError("accepted server artifact piece reference is invalid");
    }
    const bytes = pieceOf(id as `b3:${string}`);
    if (bytes === undefined) throw new AcceptedServerArtifactPieceMissingError(id);
    verifyArtifactPieceBytes(id as `b3:${string}`, bytes);
    const field = plainBytesOf(bytes);
    if (!PIECE_OF_VALUE.has(field))
      PIECE_OF_VALUE.set(field, Object.freeze({ id: id as `b3:${string}`, bytes }));
    return field;
  }
  // Keep ordinary object prototypes because several existing artifact
  // admission checks use structural deep equality against owner-package
  // records. Define properties explicitly so a serialized `__proto__` key is
  // still data and cannot mutate the decoder's prototype.
  const decoded: Record<string, unknown> = {};
  let deepFrozen = true;
  for (const key of keys) {
    const child = decodeJsonValue(record[key], pieceOf, nestedPieceOf);
    if (deepFrozen && !decodedChildDeepFrozen(child)) deepFrozen = false;
    Object.defineProperty(decoded, key, {
      configurable: true,
      enumerable: true,
      value: child,
      writable: true,
    });
  }
  Object.freeze(decoded);
  // A decoded container is frozen and holds only data properties, so one holding no byte array at
  // any depth is deeply frozen by construction: freeze checks (`isDeepFrozenData`) skip its walk.
  if (deepFrozen) recordDecodedDeepFrozenData(decoded);
  return decoded;
}

/**
 * True when a decoded child is a primitive or a container recorded deeply frozen. A byte array
 * cannot be frozen, so a container holding one, or a piece value holding one, is never recorded.
 */
function decodedChildDeepFrozen(child: unknown): boolean {
  return child === null || typeof child !== "object" || knownDeepFrozenData(child);
}

/**
 * The piece of each value encoded or decoded as one in this process, by the value's identity. A
 * byte array kept out of line is its own piece's bytes.
 */
const PIECE_OF_VALUE = new WeakMap<object, AcceptedServerArtifactPiece>();
/** The id each piece byte array was hashed to in this process. */
const ID_OF_PIECE_BYTES = new WeakMap<Uint8Array, string>();
/** The plain view of each piece byte array that is a `Uint8Array` subclass. */
const PLAIN_BYTES = new WeakMap<Uint8Array, Uint8Array>();

/**
 * `bytes` as a plain `Uint8Array`, which serving admission requires of every byte field. Bytes
 * read from a file arrive as a `Buffer`; they get one plain view of the same memory, not a copy.
 */
function plainBytesOf(bytes: Uint8Array): Uint8Array {
  if (Object.getPrototypeOf(bytes) === Uint8Array.prototype) return bytes;
  let plain = PLAIN_BYTES.get(bytes);
  if (plain === undefined) {
    plain = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    PLAIN_BYTES.set(bytes, plain);
  }
  return plain;
}
/** The decoded value of each piece byte array this process encoded or verified. */
const VALUE_OF_PIECE_BYTES = new WeakMap<Uint8Array, Readonly<{ id: string; value: object }>>();

// Strings are immutable values. Equal emitted module text keeps its piece across fresh records.
const TEXT_PIECES = new Map<string, AcceptedServerArtifactPiece>();
const TEXT_VALUES = new WeakMap<Uint8Array, string>();
function rememberText(text: string, piece: AcceptedServerArtifactPiece): void {
  TEXT_PIECES.delete(text);
  TEXT_PIECES.set(text, piece);
  if (TEXT_PIECES.size > 2048) TEXT_PIECES.delete(TEXT_PIECES.keys().next().value!);
  TEXT_VALUES.set(piece.bytes, text);
}
export function artifactTextPieceOf(text: string): AcceptedServerArtifactPiece {
  if (typeof text !== "string" || /[\uD800-\uDFFF]/u.test(text))
    throw new TypeError("accepted server artifact text must be well-formed Unicode");
  const known = TEXT_PIECES.get(text);
  if (known !== undefined) return known;
  const bytes = encoder.encode(text);
  workCount("server-host.artifact-piece-encode.bytes", bytes.byteLength);
  const piece = Object.freeze({ id: hashCanonicalId("b3:", bytes) as `b3:${string}`, bytes });
  ID_OF_PIECE_BYTES.set(bytes, piece.id);
  rememberText(text, piece);
  return piece;
}
function artifactTextValue(id: `b3:${string}`, bytes: Uint8Array): string {
  const known = TEXT_VALUES.get(bytes);
  if (known !== undefined) return known;
  const text = decoder.decode(bytes);
  // Fatal UTF-8 decoding preserves exact emitted text; JSON canonicalization binds the reference.
  rememberText(text, Object.freeze({ id, bytes }));
  return text;
}

/** About one element in 16 ends a chunk; a run of 256 elements without a boundary ends one. */
const CHUNK_SPAN = 16;
const CHUNK_MAX_ELEMENTS = 256;
/**
 * Chunks encoded or decoded recently, by their text: an unchanged run keeps its piece without
 * hashing it again. A decoded chunk is entered under its verified bytes' text, so re-deriving the
 * same text names the same id. Bounded by count; an evicted chunk is hashed again at its next use.
 */
const CHUNK_PIECES = new Map<string, AcceptedServerArtifactPiece>();
const CHUNK_PIECES_LIMIT = 2048;
function rememberChunk(text: string, piece: AcceptedServerArtifactPiece): void {
  CHUNK_PIECES.delete(text);
  CHUNK_PIECES.set(text, piece);
  if (CHUNK_PIECES.size > CHUNK_PIECES_LIMIT)
    CHUNK_PIECES.delete(CHUNK_PIECES.keys().next().value!);
}

/** FNV-1a over UTF-16 code units, then the murmur3 finalizer so the low bits mix. */
function textHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * `texts` cut into content-defined runs: a run ends after each text whose hash is a boundary
 * (about one in `CHUNK_SPAN`), after `CHUNK_MAX_ELEMENTS` texts, and at the end. A cut depends only
 * on the texts, so a changed, added or removed element changes the run that holds it (and its
 * neighbour when it was or becomes a boundary); every other run keeps its bytes and id.
 */
function chunkRuns(texts: readonly string[]): string[][] {
  const runs: string[][] = [];
  let start = 0;
  for (let at = 0; at < texts.length; at += 1) {
    if (
      at + 1 < texts.length &&
      at + 1 - start < CHUNK_MAX_ELEMENTS &&
      (textHash(texts[at]!) & (CHUNK_SPAN - 1)) !== 0
    )
      continue;
    runs.push(texts.slice(start, at + 1));
    start = at + 1;
  }
  return runs;
}

/**
 * The `{"$chunks"}` reference text of an array whose element texts (each element's canonical JSON
 * or piece reference) are `texts`, and its chunk pieces in order.
 */
export function artifactChunksOf(texts: readonly string[]): Readonly<{
  text: string;
  pieces: readonly AcceptedServerArtifactPiece[];
}> {
  const pieces = chunkRuns(texts).map((run) => {
    const text = `[${run.join(",")}]`;
    let piece = CHUNK_PIECES.get(text);
    if (piece === undefined) {
      piece = newPiece(encoder.encode(text));
      workCount("server-host.artifact-chunk.encoded");
    } else workCount("server-host.artifact-chunk.reused");
    rememberChunk(text, piece);
    return piece;
  });
  return Object.freeze({
    text: `{${JSON.stringify(ARTIFACT_CHUNKS_KEY)}:[${pieces.map((piece) => JSON.stringify(piece.id)).join(",")}]}`,
    pieces: Object.freeze(pieces),
  });
}

/** The parsed elements of chunk `bytes` stored under `id`, verified against it. */
function artifactChunkElements(id: `b3:${string}`, bytes: Uint8Array): readonly unknown[] {
  verifyArtifactPieceBytes(id, bytes);
  let text: string;
  let parsed: unknown;
  try {
    text = decoder.decode(bytes);
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new TypeError(`accepted server artifact chunk ${id} is not canonical JSON`, {
      cause: error,
    });
  }
  if (!Array.isArray(parsed) || parsed.length === 0)
    throw new TypeError(`accepted server artifact chunk ${id} is not canonical`);
  // The re-encoding check of the enclosing artifact re-derives each chunk's text: equal text
  // finds this piece, other text hashes to another id and refuses there.
  rememberChunk(text, Object.freeze({ id, bytes }));
  return parsed;
}

const IMMUTABLE_JSON = new WeakSet<object>();
function immutableJson(value: object, visiting = new WeakSet<object>()): boolean {
  if (IMMUTABLE_JSON.has(value)) return true;
  if (!Object.isFrozen(value) || value instanceof Uint8Array || visiting.has(value)) return false;
  visiting.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (!("value" in descriptor)) return false;
    const child: unknown = descriptor.value;
    if (child !== null && typeof child === "object" && !immutableJson(child, visiting))
      return false;
  }
  visiting.delete(value);
  IMMUTABLE_JSON.add(value);
  return true;
}

/**
 * The pieces of issued trees (in practice top-level statements), by content id, least recently
 * used first. Normalization issues new nodes on every derivation, so without this an edit to one
 * declaration of a module encodes and hashes every statement of the module again.
 *
 * An issued node's canonical JSON is a function of its content id and export flags: its own
 * properties are exactly `kind`, `atoms`, `children`, `id` and the flags, its descendants are
 * issued nodes too, and the id hashes the kind, the atoms and each child's id. The flags are in the
 * key because the id hashes them as trailing atoms, which an atom list could also end with.
 * Bounded by bytes; an evicted statement is encoded again at its next use.
 */
const ISSUED_PIECES = new Map<string, AcceptedServerArtifactPiece>();
const ISSUED_PIECES_LIMIT_BYTES = 16 * 1024 * 1024;
let issuedPieceBytes = 0;

function issuedPieceOf(node: NormNode): AcceptedServerArtifactPiece {
  const key =
    node.exported === true || node.defaultExport === true
      ? `${node.id}\0${node.exported === true ? "e" : ""}${node.defaultExport === true ? "d" : ""}`
      : node.id;
  const known = ISSUED_PIECES.get(key);
  if (known !== undefined) {
    ISSUED_PIECES.delete(key);
    ISSUED_PIECES.set(key, known);
    workCount("server-host.artifact-piece-statement.reused");
    return known;
  }
  const piece = newPiece(encoder.encode(canonicalArtifactJson(node)));
  workCount("server-host.artifact-piece-statement.encoded");
  ISSUED_PIECES.set(key, piece);
  issuedPieceBytes += piece.bytes.byteLength;
  while (issuedPieceBytes > ISSUED_PIECES_LIMIT_BYTES) {
    const [oldest, evicted] = ISSUED_PIECES.entries().next().value!;
    ISSUED_PIECES.delete(oldest);
    issuedPieceBytes -= evicted.bytes.byteLength;
  }
  return piece;
}

function newPiece(bytes: Uint8Array): AcceptedServerArtifactPiece {
  workCount("server-host.artifact-piece-encode.bytes", bytes.length);
  const piece = Object.freeze({ id: hashCanonicalId("b3:", bytes) as `b3:${string}`, bytes });
  ID_OF_PIECE_BYTES.set(bytes, piece.id);
  return piece;
}

/**
 * The piece of `value`: the one recorded for it, else its canonical JSON, encoded and hashed once
 * and recorded. The recorded bytes decode back to `value` itself. A tree `assignContentIds` issued
 * is immutable JSON by construction, so it is not walked to prove it, and its piece is found by
 * its content id.
 */
export function artifactPieceOf(value: object): AcceptedServerArtifactPiece {
  const issued = isIssuedContentAddressedNode(value);
  const immutable = issued || immutableJson(value);
  const known = immutable ? PIECE_OF_VALUE.get(value) : undefined;
  if (known !== undefined) return known;
  const piece = issued
    ? issuedPieceOf(value as NormNode)
    : newPiece(encoder.encode(canonicalArtifactJson(value)));
  if (immutable) PIECE_OF_VALUE.set(value, piece);
  return piece;
}

/**
 * The values of a canonical-project module that are pieces of their own: its top-level
 * statements. The rest of the module stays inline in the artifact.
 */
export function moduleStatementPieceValues(module: NormNode): readonly object[] {
  return Module.is(module) ? Module.statements(module) : [];
}

/**
 * The newest file piece per module path, by its canonical text. A file object is new on every
 * derivation; one whose text (imports, module root and statement references) is unchanged keeps
 * its piece without hashing it again.
 */
const FILE_PIECES = new Map<
  string,
  Readonly<{ text: string; piece: AcceptedServerArtifactPiece }>
>();
const FILE_PIECES_LIMIT = 1024;

/**
 * The piece of a canonical-project file `{ imports, module, path }`: its canonical JSON with each
 * top-level statement of its module as the reference to that statement's piece (`statementOf`),
 * so an edit to one module stores that file's piece and its changed statements only.
 */
export function canonicalProjectFilePieceOf(
  file: object,
  statementOf: (value: object) => AcceptedServerArtifactPiece,
): AcceptedServerArtifactPiece {
  const module = (file as { readonly module?: unknown }).module;
  const statements =
    module !== null && typeof module === "object"
      ? moduleStatementPieceValues(module as NormNode)
      : [];
  const immutable = immutableJson(file);
  const recorded = immutable ? PIECE_OF_VALUE.get(file) : undefined;
  if (recorded !== undefined) return recorded;
  const references = new Map<object, string>();
  for (const statement of statements)
    references.set(statement, artifactPieceReferenceJson(statementOf(statement)));
  const text = canonicalArtifactJson(file, references);
  const decoded = NESTED_PIECE_OF_VALUE.get(file);
  if (decoded !== undefined && decoded.text === text) {
    if (immutable) PIECE_OF_VALUE.set(file, decoded.piece);
    return decoded.piece;
  }
  const path = (file as { readonly path?: unknown }).path;
  const key = typeof path === "string" ? path : "";
  const known = FILE_PIECES.get(key);
  let piece: AcceptedServerArtifactPiece;
  if (known !== undefined && known.text === text) {
    workCount("server-host.artifact-piece-file.reused");
    piece = known.piece;
  } else {
    piece = newPiece(encoder.encode(text));
    workCount("server-host.artifact-piece-file.encoded");
  }
  FILE_PIECES.delete(key);
  FILE_PIECES.set(key, Object.freeze({ text, piece }));
  if (FILE_PIECES.size > FILE_PIECES_LIMIT) FILE_PIECES.delete(FILE_PIECES.keys().next().value!);
  if (immutable) PIECE_OF_VALUE.set(file, piece);
  return piece;
}

/**
 * The reference text of each piece value directly inside `value` that was decoded from a
 * `{"$piece"}` reference (a file piece's statements), for the canonical check of `value`.
 */
function nestedPieceReferences(value: unknown): Map<object, string> {
  const references = new Map<object, string>();
  const visit = (node: unknown, top: boolean): void => {
    if (node === null || typeof node !== "object" || node instanceof Uint8Array) return;
    const piece = top ? undefined : PIECE_OF_VALUE.get(node);
    if (piece !== undefined) {
      references.set(node, artifactPieceReferenceJson(piece));
      return;
    }
    for (const child of Array.isArray(node) ? node : Object.values(node)) visit(child, false);
  };
  visit(value, true);
  return references;
}

/** The ids a JSON piece references with `{"$piece"}`: a file piece's statements; else none. */
export function artifactPieceNestedIds(bytes: Uint8Array): readonly `b3:${string}`[] {
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return [];
  }
  if (!text.includes(`{"${ARTIFACT_PIECE_KEY}":`)) return [];
  const ids = new Set<`b3:${string}`>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    const row = node as Record<string, unknown>;
    const keys = Object.keys(row);
    if (keys.length === 1 && keys[0] === ARTIFACT_PIECE_KEY) {
      const id = row[ARTIFACT_PIECE_KEY];
      if (typeof id !== "string" || !isCanonicalId("b3:", id))
        throw new TypeError("accepted server artifact piece reference is invalid");
      ids.add(id as `b3:${string}`);
      return;
    }
    for (const child of Object.values(row)) visit(child);
  };
  try {
    visit(JSON.parse(text) as unknown);
  } catch (error) {
    if (error instanceof TypeError && error.message.startsWith("accepted server artifact"))
      throw error;
    return [];
  }
  return Object.freeze([...ids]);
}

/**
 * The piece of a byte field kept out of line: `bytes` themselves under their content id, hashed
 * once per array. The array must never be written afterwards.
 */
export function artifactBlobPieceOf(bytes: Uint8Array): AcceptedServerArtifactPiece {
  const known = PIECE_OF_VALUE.get(bytes);
  if (known !== undefined) return known;
  workCount("server-host.artifact-blob-hash.bytes", bytes.length);
  const piece = Object.freeze({ id: hashCanonicalId("b3:", bytes) as `b3:${string}`, bytes });
  PIECE_OF_VALUE.set(bytes, piece);
  ID_OF_PIECE_BYTES.set(bytes, piece.id);
  return piece;
}

/**
 * Verify piece `bytes` against `id`. An array this process already hashed to `id`, here or under
 * `bindContentIdToBytes` (an accepted history sidecar), is not hashed again.
 */
export function verifyArtifactPieceBytes(id: `b3:${string}`, bytes: Uint8Array): void {
  if (ID_OF_PIECE_BYTES.get(bytes) === id) return;
  if (contentIdBoundTo(bytes) === id) {
    ID_OF_PIECE_BYTES.set(bytes, id);
    return;
  }
  workCount("server-host.artifact-piece-verify");
  workCount("server-host.artifact-piece-verify.bytes", bytes.length);
  if (hashCanonicalId("b3:", bytes) !== id) {
    throw new TypeError(`accepted server artifact piece ${id} differs from its bytes`);
  }
  ID_OF_PIECE_BYTES.set(bytes, id);
}

/**
 * Record `piece` as the encoding of `value`, when the caller produced both together in this
 * process (the producer's retained module encodings).
 */
export function retainArtifactPiece(value: object, piece: AcceptedServerArtifactPiece): void {
  PIECE_OF_VALUE.set(value, piece);
}

/**
 * The frozen decoded value of the JSON piece `bytes` stored under `id`. Bytes this process already
 * encoded or decoded under `id` return their value without hashing or parsing; other bytes are
 * hashed (unless already verified), parsed and canonically checked once and
 * retained with the array. A file piece's statement references resolve from `pieceOf`, and the
 * canonical check names each statement by its reference; a statement's own references refuse.
 */
function artifactPieceValue(
  id: `b3:${string}`,
  bytes: Uint8Array,
  pieceOf?: AcceptedServerArtifactPieceSource,
): object {
  const known = VALUE_OF_PIECE_BYTES.get(bytes);
  // A piece that holds references is reused only where references may resolve.
  if (
    known !== undefined &&
    known.id === id &&
    (pieceOf !== undefined || !NESTED_PIECE_OF_VALUE.has(known.value))
  )
    return known.value;
  verifyArtifactPieceBytes(id, bytes);
  let text: string;
  let parsed: unknown;
  try {
    text = decoder.decode(bytes);
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new TypeError(`accepted server artifact piece ${id} is not canonical JSON`, {
      cause: error,
    });
  }
  const nested = text.includes(`{"${ARTIFACT_PIECE_KEY}":`);
  const value = decodeJsonValue(parsed, pieceOf, undefined);
  const references = nested ? nestedPieceReferences(value) : undefined;
  if (
    value === null ||
    typeof value !== "object" ||
    value instanceof Uint8Array ||
    canonicalArtifactJson(value, references) !== text
  ) {
    throw new TypeError(`accepted server artifact piece ${id} is not canonical`);
  }
  const piece = Object.freeze({ id, bytes });
  if (references === undefined) {
    rememberDecodedImmutable(text, value, piece);
    PIECE_OF_VALUE.set(value, piece);
  } else {
    // Which values a piece must name by reference is the encoder's rule, not this decoder's: the
    // reader re-derives the piece (`canonicalProjectFilePieceOf`) and takes it only on equal text.
    // Its id still commits to its statements' ids, so it names the decoded value.
    if ([...references.keys()].every((child) => immutableJson(child)))
      rememberDecodedImmutable(text, value, piece);
    NESTED_PIECE_OF_VALUE.set(value, Object.freeze({ text, piece }));
  }
  VALUE_OF_PIECE_BYTES.set(bytes, Object.freeze({ id, value }));
  return value;
}

/** Decoded pieces that hold references, with their verified text; never trusted without it. */
const NESTED_PIECE_OF_VALUE = new WeakMap<
  object,
  Readonly<{ text: string; piece: AcceptedServerArtifactPiece }>
>();

/**
 * Record `value`, decoded from the canonical JSON `text`, as immutable JSON without walking it.
 * Decoding freezes every object and array; only a byte array, decoded from a `{"$bytes":…}`
 * marker, stays mutable, and canonical JSON escapes the quotes of any string that contains that
 * text.
 */
function rememberDecodedImmutable(
  text: string,
  value: object,
  piece: AcceptedServerArtifactPiece,
): void {
  if (text.includes(`{"${ARTIFACT_BYTES_KEY}":`)) return;
  IMMUTABLE_JSON.add(value);
  DECODED_IMMUTABLE_PIECES.set(value, piece);
}

/** The piece each deeply frozen decoded piece value was decoded from. */
const DECODED_IMMUTABLE_PIECES = new WeakMap<object, AcceptedServerArtifactPiece>();

/**
 * The piece `value` was decoded from, when the decoder produced it from that piece's bytes and it
 * holds no byte array: then it is deeply frozen, and every value decoded from bytes of an equal id
 * is equal to it, prototypes included. Undefined for any other value, such as one a caller built
 * and encoded.
 */
export function decodedArtifactPieceOf(value: object): AcceptedServerArtifactPiece | undefined {
  return DECODED_IMMUTABLE_PIECES.get(value);
}

/**
 * The decoded value of a piece this process encoded: its own decoded copy, parsed once per array.
 * Precondition: `piece.id` is the hash of `piece.bytes` (row admission reuse trusts it).
 */
export function encodedArtifactPieceValue(
  piece: AcceptedServerArtifactPiece,
  pieceOf?: AcceptedServerArtifactPieceSource,
): object {
  const known = VALUE_OF_PIECE_BYTES.get(piece.bytes);
  if (known !== undefined && known.id === piece.id) return known.value;
  // Encoded here from a value whose canonical JSON these bytes are, under the id hashed then.
  const text = decoder.decode(piece.bytes);
  const nested = text.includes(`{"${ARTIFACT_PIECE_KEY}":`);
  const value = decodeJsonValue(JSON.parse(text) as unknown, pieceOf, undefined) as object;
  if (!nested) rememberDecodedImmutable(text, value, piece);
  else {
    if ([...nestedPieceReferences(value).keys()].every((child) => immutableJson(child)))
      rememberDecodedImmutable(text, value, piece);
    NESTED_PIECE_OF_VALUE.set(value, Object.freeze({ text, piece }));
  }
  PIECE_OF_VALUE.set(value, piece);
  VALUE_OF_PIECE_BYTES.set(piece.bytes, Object.freeze({ id: piece.id, value }));
  return value;
}

/** The piece recorded for exactly `value`, if any. */
export function recordedArtifactPieceOf(value: object): AcceptedServerArtifactPiece | undefined {
  return PIECE_OF_VALUE.get(value);
}

/** Own a public byte array before reuse; mutation selects a new piece without altering old images. */
const OWNED_BLOB_PIECES = new WeakMap<Uint8Array, AcceptedServerArtifactPiece>();
export function ownedArtifactBlobPieceOf(bytes: Uint8Array): AcceptedServerArtifactPiece {
  const known = OWNED_BLOB_PIECES.get(bytes);
  if (
    known !== undefined &&
    known.bytes.length === bytes.length &&
    known.bytes.every((byte, index) => byte === bytes[index])
  )
    return known;
  const piece = artifactBlobPieceOf(Uint8Array.from(bytes));
  OWNED_BLOB_PIECES.set(bytes, piece);
  return piece;
}

// Native tokens expose copy-returning byte getters. Own their bytes once when joining the
// accepted-artifact lifetime, so publication and history reuse the same private sidecar array.
const NATIVE_PIECES = new WeakMap<NativeSolidDataOperationsPieceV1, AcceptedServerArtifactPiece>();
export function ownedNativeArtifactPieceOf(
  piece: NativeSolidDataOperationsPieceV1,
): AcceptedServerArtifactPiece {
  let owned = NATIVE_PIECES.get(piece);
  if (owned === undefined) {
    const bytes = piece.bytes;
    workCount("server-host.native-piece-copy.bytes", bytes.length);
    owned = Object.freeze({ id: piece.id, bytes });
    NATIVE_PIECES.set(piece, owned);
  }
  return owned;
}
