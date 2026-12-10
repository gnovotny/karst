import {
  bytesToHex,
  CANONICAL_DIGEST_HEX_LENGTH,
  hashCanonicalId,
  isCanonicalId,
} from "@karst/crypto";
import { workCount, workObserved } from "@karst/crypto/work";
import {
  acceptedProjectCorrespondenceIdOfV1,
  decodeAcceptedProjectCorrespondence,
  decodePartTreeNodeV1,
  decodeProjectCorrespondencePartV1,
  partTreeNodeBytesV1,
  encodeProjectCorrespondencePartV1,
  decodeAuthoredSiteLineageWitness,
  decodeAuthoredSiteRosterIndexV1,
  decodeAuthoredSiteRosterPartV1,
  isIssuedAuthoredSiteRosterPartV1,
  decodeSourceAuthoredSiteRosterV1,
  encodeAcceptedProjectCorrespondence,
  encodeAuthoredSiteRosterIndexV1,
  encodeAuthoredSiteLineageWitness,
  validateAcceptedProjectCorrespondence,
  validateAuthoredSiteRoster,
  validateSourceAuthoredSiteRosterV1,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterPartV1,
  type PartTreeNodeIdV1,
  type PartTreeNodeV1,
  type SourceAuthoredSiteRosterV1,
  type ProjectCorrespondenceIndexV1,
  type ProjectCorrespondencePartV1,
} from "@karst/atlas";
import { ACCEPTED_HISTORY_OBJECT_LIMITS_V1 } from "@karst/nf-transform/project-asset-roster";
import {
  decodeAcceptedStyleStateV1,
  decodeFinalStyleArtifactV1,
  decodeFinalStyleCompileInputV2,
  decodeFinalStyleEvidenceV2,
  decodeFinalStyleSafetyCertificateV1,
  decodeStyleAccumulatorEpochV1,
  decodeStyleCandidateAccumulatorV1,
  decodeStyledProjectProjectionV3,
} from "@karst/style-engine/final-style-codecs";

import { sameBytes, writeIdDigest } from "../project-preparation-codec-internal.js";

export type AcceptedHistoryMode = "offline" | "serving";

export interface AcceptedHistoryIdentityV1 {
  readonly revision: 1;
  readonly sessionId: string;
  readonly walEpoch: string;
}

/** Revision 6: normalized material as `artifact` pieces, a chunked delivery intent, and a WAL entry
 * that names its record, transition and assessment objects. */
export interface AcceptedHistorySchemaSelection {
  readonly revision: 6;
  readonly history: "source-complete-incremental-basis+authored-sites/6";
  readonly mode: AcceptedHistoryMode;
  readonly nativeFilesystem: boolean;
}

export interface AcceptedHistoryDurableRecordV1 {
  readonly recordId: string;
  readonly bytes: Uint8Array;
}

export type AcceptedHistoryObjectKindV1 =
  | "source"
  | "source-manifest"
  | "asset"
  | "asset-manifest"
  | "derived-manifest"
  | "normalized-root"
  | "assessment"
  | "prepared-revision"
  | "admission-proof"
  | "style-object"
  | "authored-site-roster"
  | "authored-site-roster-part"
  | "part-tree-node"
  | "authored-site-lineage-witness"
  | "accepted-transition"
  | "sidecar"
  | "correspondence-part"
  | "correspondence"
  | "accepted-record"
  | "delivery-intent"
  | "delivery-intent-chunk"
  | "retention-root"
  | "artifact";

export interface AcceptedHistoryObjectV1 {
  readonly revision: 1;
  readonly kind: AcceptedHistoryObjectKindV1;
  readonly objectId: `aho1_b3:${string}`;
  readonly roots: readonly string[];
  readonly bytes: Uint8Array;
}

export interface AcceptedHistoryObjectInputV1 {
  readonly kind: AcceptedHistoryObjectKindV1;
  readonly roots: readonly string[];
  readonly bytes: Uint8Array;
}

const DURABLE_OBJECT_FAMILIES = Object.freeze([
  "artifact-piece",
  "style-object",
  "authored-site-roster",
  "authored-site-roster-part",
  "part-tree-node",
  "project-correspondence",
  "project-correspondence-part",
  "authored-site-lineage-witness",
] as const);
export type DurableObjectFamily = (typeof DURABLE_OBJECT_FAMILIES)[number];

export interface DurableCanonicalObjectV1 {
  readonly family: DurableObjectFamily;
  readonly id: string;
  readonly bytes: Uint8Array;
}

export interface AcceptedHistoryDurableReferenceV1 {
  readonly family: DurableObjectFamily;
  readonly id: string;
}

type AcceptedHistoryStyleObjectKindV1 =
  | "accepted-state"
  | "epoch"
  | "accumulator"
  | "styled-project"
  | "evidence"
  | "compile-input"
  | "artifact"
  | "safety-certificate";

export interface DecodedAcceptedHistoryStyleObjectV1 {
  readonly kind: AcceptedHistoryStyleObjectKindV1;
  readonly id: string;
  readonly value: unknown;
}

export type DurableObjectFaultReason =
  | "missing"
  | "corrupt"
  | "divergent"
  | "torn"
  | "noncanonical";

/** Coded integrity refusal for durable object bytes. */
export class DurableObjectIntegrityError extends Error {
  readonly code = "KST_HISTORY_INTEGRITY_FAILED" as const;
  readonly fault = "system" as const;

  constructor(
    readonly reason: DurableObjectFaultReason,
    readonly family: DurableObjectFamily,
    readonly objectId: string,
  ) {
    super(`accepted history ${family} object ${reason}: ${objectId}`);
    this.name = "DurableObjectIntegrityError";
  }
}

/** Adapter work counted into AcceptedProjectHistoryWorkReport. */
export interface DurableAdapterWorkV1 {
  readonly nodesRead: number;
  readonly nodesReused: number;
  readonly nodesWritten: number;
  readonly styleObjectsRead: number;
  readonly styleObjectsWritten: number;
  readonly bytesRead: number;
  readonly bytesWritten: number;
}

export class DurableOperationError extends Error {
  constructor(
    readonly reason: unknown,
    readonly work: DurableAdapterWorkV1,
  ) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "DurableOperationError";
  }
}

export const durableOperationWork = (
  input: {
    readonly nodesRead?: number;
    readonly nodesReused?: number;
    readonly nodesWritten?: number;
    readonly styleObjectsRead?: number;
    readonly styleObjectsWritten?: number;
    readonly bytesRead?: number;
    readonly bytesWritten?: number;
  } = {},
): DurableAdapterWorkV1 =>
  Object.freeze({
    nodesRead: input.nodesRead ?? 0,
    nodesReused: input.nodesReused ?? 0,
    nodesWritten: input.nodesWritten ?? 0,
    styleObjectsRead: input.styleObjectsRead ?? 0,
    styleObjectsWritten: input.styleObjectsWritten ?? 0,
    bytesRead: input.bytesRead ?? 0,
    bytesWritten: input.bytesWritten ?? 0,
  });

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAX_OBJECT_BYTES = 16 * 1024 * 1024;
const MAX_OBJECT_ENVELOPE_BYTES = ACCEPTED_HISTORY_OBJECT_LIMITS_V1.envelopeBytes;
const MAX_OBJECT_ROOTS = 512;
/** Each owned object's private envelope and the length of its payload, the final envelope field. */
const OWNED_ACCEPTED_HISTORY_OBJECT_BYTES = new WeakMap<object, Uint8Array>();
const OWNED_ACCEPTED_HISTORY_OBJECT_PAYLOAD_BYTES = new WeakMap<object, number>();

interface CanonicalAcceptedHistoryObjectEncoding {
  readonly kind: AcceptedHistoryObjectKindV1;
  readonly roots: readonly string[];
  readonly bytes: Uint8Array;
  readonly canonical: Uint8Array;
}

const canonicalAcceptedHistoryObjectEncoding = (
  input: AcceptedHistoryObjectInputV1,
): CanonicalAcceptedHistoryObjectEncoding => {
  // One read: a carrier's `bytes` may be a getter that copies.
  const payload = input.bytes;
  if (!(payload instanceof Uint8Array))
    throw new TypeError("accepted history object bytes must be Uint8Array");
  if (!OBJECT_KINDS.has(input.kind)) throw new TypeError("invalid accepted history object kind");
  if (input.roots.length > MAX_OBJECT_ROOTS) {
    throw new RangeError("accepted history object root list exceeds limit");
  }
  if (payload.byteLength > MAX_OBJECT_BYTES) {
    throw new RangeError("accepted history object exceeds limit");
  }
  const kindValue = canonicalNonEmpty(input.kind, "kind") as AcceptedHistoryObjectKindV1;
  const kind = encoder.encode(kindValue);
  const canonicalRoots = input.roots
    .map((root) => {
      if (!isCanonicalId("aho1_b3:", nonEmpty(root, "root"))) {
        throw new TypeError("accepted history object roots must be canonical object ids");
      }
      return root;
    })
    .sort(compareCanonicalIds);
  if (new Set(canonicalRoots).size !== canonicalRoots.length) {
    throw new TypeError("accepted history object roots must not contain duplicates");
  }
  const headLength = acceptedHistoryObjectEnvelopeBytesV1(kindValue, canonicalRoots.length, 0);
  if (headLength + payload.byteLength > MAX_OBJECT_ENVELOPE_BYTES) {
    throw new RangeError("accepted history object envelope exceeds limit");
  }
  // The head and payload are written once into the envelope.
  const canonical = new Uint8Array(headLength + payload.byteLength);
  const view = new DataView(canonical.buffer);
  canonical.set(OBJECT_DOMAIN);
  let offset = OBJECT_DOMAIN.byteLength;
  view.setUint32(offset, kind.byteLength, false);
  canonical.set(kind, offset + 4);
  offset += 4 + kind.byteLength;
  view.setUint32(offset, canonicalRoots.length, false);
  offset += 4;
  for (const root of canonicalRoots) {
    writeIdDigest(canonical, offset, root, ROOT_PREFIX.length);
    offset += ROOT_BYTES;
  }
  view.setUint32(offset, payload.byteLength, false);
  canonical.set(payload, headLength);
  return {
    kind: kindValue,
    roots: canonicalRoots,
    bytes: canonical.subarray(headLength),
    canonical,
  };
};

export const encodeAcceptedHistoryObject = (input: AcceptedHistoryObjectInputV1): Uint8Array => {
  const owned = OWNED_ACCEPTED_HISTORY_OBJECT_BYTES.get(input);
  return owned === undefined
    ? canonicalAcceptedHistoryObjectEncoding(input).canonical
    : new Uint8Array(owned);
};

const OBJECT_DOMAIN = encoder.encode("accepted-history-object-v2\0");
const ROOT_PREFIX = "aho1_b3:";
/**
 * A root, a canonical object id `aho1_b3:<hex>`, is stored as its digest's bytes: the prefix is
 * fixed and lowercase hex orders as its bytes do. A root list of text ids was 44 bytes per root,
 * most of a retention-tree chunk.
 */
const ROOT_BYTES = CANONICAL_DIGEST_HEX_LENGTH / 2;

/**
 * The envelope length of an object: the domain, its kind (ASCII) behind a 4-byte length, its root
 * count (4 bytes) and roots ({@link ROOT_BYTES} each), and its payload behind a 4-byte length. At
 * most `ACCEPTED_HISTORY_OBJECT_LIMITS_V1.envelopeBytes`.
 */
export function acceptedHistoryObjectEnvelopeBytesV1(
  kind: AcceptedHistoryObjectKindV1,
  rootCount: number,
  payloadBytes: number,
): number {
  return OBJECT_DOMAIN.byteLength + 4 + kind.length + 4 + 4 + rootCount * ROOT_BYTES + payloadBytes;
}
const OBJECT_KINDS = new Set<AcceptedHistoryObjectKindV1>([
  "source",
  "source-manifest",
  "asset",
  "asset-manifest",
  "derived-manifest",
  "normalized-root",
  "assessment",
  "prepared-revision",
  "admission-proof",
  "style-object",
  "authored-site-roster",
  "authored-site-roster-part",
  "part-tree-node",
  "authored-site-lineage-witness",
  "accepted-transition",
  "sidecar",
  "correspondence",
  "correspondence-part",
  "accepted-record",
  "delivery-intent",
  "delivery-intent-chunk",
  "retention-root",
  "artifact",
]);

/** `privateEnvelope` names an envelope this module just allocated and no caller can reach. */
const ownAcceptedHistoryObject = (
  input: CanonicalAcceptedHistoryObjectEncoding,
  objectId: `aho1_b3:${string}`,
  privateEnvelope = false,
): AcceptedHistoryObjectV1 => {
  const canonical = privateEnvelope ? input.canonical : new Uint8Array(input.canonical);
  // The payload is the final envelope field. Retain one private allocation for
  // both views so the verified cache's canonical-plus-decoded budget stays exact.
  const bytes = canonical.subarray(canonical.byteLength - input.bytes.byteLength);
  const object = Object.freeze({
    revision: 1 as const,
    kind: input.kind,
    objectId,
    roots: Object.freeze([...input.roots]),
    get bytes() {
      if (workObserved()) workCount(`history.object-bytes-copied.${input.kind}`, bytes.byteLength);
      return new Uint8Array(bytes);
    },
  });
  OWNED_ACCEPTED_HISTORY_OBJECT_BYTES.set(object, canonical);
  OWNED_ACCEPTED_HISTORY_OBJECT_PAYLOAD_BYTES.set(object, bytes.byteLength);
  return object;
};

/**
 * @internal The private envelope of an object this module owns, without a copy. The caller must
 * neither change nor expose it; `encodeAcceptedHistoryObject` returns a copy.
 */
export const retainedAcceptedHistoryObjectEnvelope = (
  object: AcceptedHistoryObjectV1,
): Uint8Array | undefined => OWNED_ACCEPTED_HISTORY_OBJECT_BYTES.get(object);

/** @internal The payload view of {@link retainedAcceptedHistoryObjectEnvelope}, under its rule. */
export const retainedAcceptedHistoryObjectPayload = (
  object: AcceptedHistoryObjectV1,
): Uint8Array | undefined => {
  const canonical = OWNED_ACCEPTED_HISTORY_OBJECT_BYTES.get(object);
  return canonical?.subarray(
    canonical.byteLength - OWNED_ACCEPTED_HISTORY_OBJECT_PAYLOAD_BYTES.get(object)!,
  );
};

/**
 * Create one producer-owned canonical object and retain its verified envelope. `pieceId`, for an
 * `artifact` object only, is the `b3:` id of its payload that the caller already bound to those
 * bytes (the history writer, or a reader that admitted the piece); without it the payload is
 * hashed here.
 */
export const createAcceptedHistoryObject = (
  input: AcceptedHistoryObjectInputV1,
  pieceId?: string,
): AcceptedHistoryObjectV1 => {
  if (pieceId !== undefined && (input.kind !== "artifact" || !isCanonicalId(PIECE_PREFIX, pieceId)))
    throw new TypeError("only an artifact object takes a piece id");
  const canonical = canonicalAcceptedHistoryObjectEncoding(input);
  return ownAcceptedHistoryObject(canonical, objectIdOf(canonical, pieceId), true);
};

/**
 * The object a stored history reference names, under its stored id. The writer derived the id
 * from these bytes when it committed them, so ordinary loads trust it.
 */
export const storedAcceptedHistoryReferenceObject = (
  objectId: `aho1_b3:${string}`,
  input: AcceptedHistoryObjectInputV1,
  reference: AcceptedHistoryDurableReferenceV1,
): AcceptedHistoryObjectV1 => {
  const object = ownAcceptedHistoryObject(
    canonicalAcceptedHistoryObjectEncoding(input),
    objectId,
    true,
  );
  STORED_DURABLE_REFERENCES.set(object, reference);
  return object;
};
const STORED_DURABLE_REFERENCES = new WeakMap<
  AcceptedHistoryObjectV1,
  AcceptedHistoryDurableReferenceV1
>();
/** The durable object a history object read from its stored reference row names. */
export const storedAcceptedHistoryDurableReference = (
  object: AcceptedHistoryObjectV1,
): AcceptedHistoryDurableReferenceV1 | undefined => STORED_DURABLE_REFERENCES.get(object);

/**
 * Decode externally supplied object bytes; the id must be the one its kind's rule gives the
 * envelope (an artifact's piece id is recomputed from its payload).
 */
export const decodeAcceptedHistoryObject = (
  objectId: string,
  canonical: Uint8Array,
): AcceptedHistoryObjectV1 => {
  const parsed = parseAcceptedHistoryObject(canonical);
  if (objectIdOf(parsed) !== objectId)
    throw new Error(`accepted history object digest mismatch: ${objectId}`);
  return ownAcceptedHistoryObject(parsed, objectId as `aho1_b3:${string}`);
};

/**
 * Decode object bytes read back from the store under their id. The writer derived the id from
 * these bytes when it committed them, so reads trust the stored id and only parse.
 */
export const decodeStoredAcceptedHistoryObject = (
  objectId: string,
  canonical: Uint8Array,
): AcceptedHistoryObjectV1 =>
  ownAcceptedHistoryObject(parseAcceptedHistoryObject(canonical), objectId as `aho1_b3:${string}`);

const parseAcceptedHistoryObject = (
  canonical: Uint8Array,
): CanonicalAcceptedHistoryObjectEncoding => {
  if (canonical.byteLength > MAX_OBJECT_ENVELOPE_BYTES) {
    throw new RangeError("accepted history object envelope exceeds limit");
  }
  let offset = 0;
  const take = (length: number): Uint8Array => {
    if (offset + length > canonical.byteLength)
      throw new TypeError("truncated accepted history object");
    const value = canonical.subarray(offset, offset + length);
    offset += length;
    return value;
  };
  const readU32 = (): number => {
    const bytes = take(4);
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, false);
  };
  const readBytes = (): Uint8Array => take(readU32());
  const readText = (): string => decoder.decode(readBytes());
  if (!sameBytes(take(OBJECT_DOMAIN.byteLength), OBJECT_DOMAIN)) {
    throw new TypeError("invalid accepted history object domain");
  }
  const kind = readText();
  if (!OBJECT_KINDS.has(kind as AcceptedHistoryObjectKindV1)) {
    throw new TypeError("invalid accepted history object kind");
  }
  const rootCount = readU32();
  if (rootCount > MAX_OBJECT_ROOTS)
    throw new RangeError("accepted history object root list exceeds limit");
  const roots: string[] = [];
  for (let index = 0; index < rootCount; index += 1)
    roots.push(`${ROOT_PREFIX}${bytesToHex(take(ROOT_BYTES))}`);
  const bytes = readBytes();
  if (bytes.byteLength > MAX_OBJECT_BYTES)
    throw new RangeError("accepted history object exceeds limit");
  if (offset !== canonical.byteLength)
    throw new TypeError("accepted history object has trailing bytes");
  if (roots.some((root, index) => index > 0 && compareCanonicalIds(roots[index - 1]!, root) >= 0)) {
    throw new TypeError("accepted history object roots are not canonical");
  }
  // These checks are exactly the canonical encoding's: a known kind, strictly ordered roots (any
  // 16 bytes are a canonical object id's digest), fatal UTF-8 without BOM stripping (so text
  // round-trips byte for byte), the length-prefixed layout and no trailing bytes. Re-encoding
  // would reproduce `canonical`.
  return {
    kind: kind as AcceptedHistoryObjectKindV1,
    roots: Object.freeze(roots),
    bytes,
    canonical,
  };
};

const nonEmpty = (value: string, field: string): string => {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
};

const canonicalNonEmpty = (value: string, field: string): string => {
  const checked = nonEmpty(value, field);
  if (decoder.decode(encoder.encode(checked)) !== checked) {
    throw new TypeError(`${field} is not canonical UTF-8`);
  }
  return checked;
};

// Canonical ids are ASCII, where UTF-16 code unit order is UTF-8 byte order.
const compareCanonicalIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const hashObject = (bytes: Uint8Array): `aho1_b3:${string}` =>
  hashCanonicalId("aho1_b3:", bytes) as `aho1_b3:${string}`;

const PIECE_PREFIX = "b3:";
const pieceIdOf = (payload: Uint8Array): string => hashCanonicalId(PIECE_PREFIX, payload);
/** Its own domain, so no artifact id equals the hash of any object's envelope. */
const ARTIFACT_OBJECT_DOMAIN = encoder.encode("accepted-history-artifact-object-v1\0");

/**
 * An object's id. Every kind but `artifact` is the hash of its envelope. An `artifact` object's
 * payload is the artifact piece its piece id names (`b3:`, the payload's digest), stored once
 * under that id, so its id hashes the envelope's head with the piece digest in place of the
 * payload: the domain, the root count and roots, the payload length and the piece digest. The
 * domain names the kind, and the piece digest binds every payload byte as the envelope hash did.
 */
const objectIdOf = (
  canonical: CanonicalAcceptedHistoryObjectEncoding,
  pieceId?: string,
): `aho1_b3:${string}` => {
  if (canonical.kind !== "artifact") return hashObject(canonical.canonical);
  const preimage = new Uint8Array(
    ARTIFACT_OBJECT_DOMAIN.byteLength + 4 + canonical.roots.length * ROOT_BYTES + 4 + ROOT_BYTES,
  );
  const view = new DataView(preimage.buffer);
  preimage.set(ARTIFACT_OBJECT_DOMAIN);
  let offset = ARTIFACT_OBJECT_DOMAIN.byteLength;
  view.setUint32(offset, canonical.roots.length, false);
  offset += 4;
  for (const root of canonical.roots) {
    writeIdDigest(preimage, offset, root, ROOT_PREFIX.length);
    offset += ROOT_BYTES;
  }
  view.setUint32(offset, canonical.bytes.byteLength, false);
  writeIdDigest(preimage, offset + 4, pieceId ?? pieceIdOf(canonical.bytes), PIECE_PREFIX.length);
  return hashObject(preimage);
};

/** A roster from its index bytes and its part tree's nodes and parts, each read by id. */
export const decodeRetainedAuthoredSiteRoster = (
  bytes: Uint8Array,
  load: (id: string) => Uint8Array | undefined,
): AuthoredSiteRoster => {
  const roster = decodeSourceAuthoredSiteRosterV1(bytes, load);
  if (!("head" in roster))
    throw new TypeError("accepted history roster index is not a project roster");
  return validateAuthoredSiteRoster(roster);
};

/** A correspondence index from its bytes and its part tree's nodes, each read by id. */
export const decodeRetainedAcceptedProjectCorrespondence = (
  bytes: Uint8Array,
  loadNode: (id: PartTreeNodeIdV1) => Uint8Array | undefined,
): ProjectCorrespondenceIndexV1 => decodeAcceptedProjectCorrespondence(bytes, loadNode);

export const durableObjectKey = (family: DurableObjectFamily, id: string): string =>
  `${family}\0${id}`;

export const acceptedHistoryDurableReference = (
  object: AcceptedHistoryObjectV1,
): AcceptedHistoryDurableReferenceV1 | null => {
  if (object.kind === "artifact") {
    return Object.freeze({ family: "artifact-piece", id: pieceIdOf(object.bytes) });
  }
  if (object.kind === "authored-site-roster") {
    return Object.freeze({
      family: "authored-site-roster",
      id: decodeAuthoredSiteRosterIndexV1(object.bytes).rosterId,
    });
  }
  if (object.kind === "authored-site-roster-part") {
    return Object.freeze({
      family: "authored-site-roster-part",
      id: decodeAuthoredSiteRosterPartV1(object.bytes).partId,
    });
  }
  if (object.kind === "correspondence-part") {
    return Object.freeze({
      family: "project-correspondence-part",
      id: decodeProjectCorrespondencePartV1(object.bytes).partId,
    });
  }
  if (object.kind === "part-tree-node") {
    return Object.freeze({ family: "part-tree-node", id: decodePartTreeNodeV1(object.bytes).id });
  }
  if (object.kind === "correspondence") {
    return Object.freeze({
      family: "project-correspondence",
      id: acceptedProjectCorrespondenceIdOfV1(object.bytes),
    });
  }
  if (object.kind === "authored-site-lineage-witness") {
    return Object.freeze({
      family: "authored-site-lineage-witness",
      id: decodeAuthoredSiteLineageWitness(object.bytes).witnessId,
    });
  }
  if (object.kind === "style-object") {
    const style = decodeAcceptedHistoryStyleObject(object.bytes);
    return Object.freeze({ family: "style-object", id: style.id });
  }
  return null;
};

/** Each closure-object kind whose payload belongs to a durable family, and that family. */
const SINGLE_DURABLE_FAMILY: ReadonlyMap<AcceptedHistoryObjectKindV1, DurableObjectFamily> =
  new Map<AcceptedHistoryObjectKindV1, DurableObjectFamily>([
    ["artifact", "artifact-piece"],
    ["authored-site-roster", "authored-site-roster"],
    ["authored-site-roster-part", "authored-site-roster-part"],
    ["part-tree-node", "part-tree-node"],
    ["correspondence-part", "project-correspondence-part"],
    ["correspondence", "project-correspondence"],
    ["authored-site-lineage-witness", "authored-site-lineage-witness"],
    ["style-object", "style-object"],
  ]);

/**
 * Whether `object` is the closure object of a durable object admitted under `family`, whose bytes
 * it carries: `acceptedHistoryDurableReference(object)` names that family and the admitted id.
 * Admission already derived the id from those bytes with the decoder the reference uses, and each
 * kind belongs to one family, so only the family is compared. This does not check that
 * precondition: call it only with a target admitted under `family`.
 */
export const isAcceptedHistoryReferenceOfAdmitted = (
  object: AcceptedHistoryObjectV1,
  family: DurableObjectFamily,
): boolean => SINGLE_DURABLE_FAMILY.get(object.kind) === family;

export const decodeAcceptedHistoryStyleObject = (
  bytes: Uint8Array,
): DecodedAcceptedHistoryStyleObjectV1 => {
  const variants = [
    ["accepted-state", decodeAcceptedStyleStateV1, "acceptedStyleStateId"],
    ["epoch", decodeStyleAccumulatorEpochV1, "epochId"],
    ["accumulator", decodeStyleCandidateAccumulatorV1, "accumulatorId"],
    ["styled-project", decodeStyledProjectProjectionV3, "styledProjectId"],
    ["evidence", decodeFinalStyleEvidenceV2, "evidenceId"],
    ["compile-input", decodeFinalStyleCompileInputV2, "compileInputId"],
    ["artifact", decodeFinalStyleArtifactV1, "artifactId"],
    ["safety-certificate", decodeFinalStyleSafetyCertificateV1, "certificateId"],
  ] as const;
  for (const [kind, decode, idKey] of variants) {
    try {
      const value = decode(bytes) as unknown as Record<string, unknown>;
      const id = value[idKey];
      if (typeof id === "string") return Object.freeze({ kind, id, value });
    } catch {
      // Try the next closed final-style variant.
    }
  }
  throw new DurableObjectIntegrityError("noncanonical", "style-object", "unknown");
};

export const requireDurableObjectFamily = (family: DurableObjectFamily): DurableObjectFamily => {
  if (!DURABLE_OBJECT_FAMILIES.includes(family)) {
    throw new TypeError("accepted history durable object family is invalid");
  }
  return family;
};

export const cloneDurableCanonicalObject = (
  value: DurableCanonicalObjectV1,
): DurableCanonicalObjectV1 =>
  Object.freeze({
    family: value.family,
    id: value.id,
    bytes: new Uint8Array(value.bytes),
  });

const ADMITTED_DURABLE_OBJECTS = new WeakMap<DurableCanonicalObjectV1, DurableCanonicalObjectV1>();

/**
 * Reuse only this module's unchanged semantic admission across a private handoff. The result is
 * the admission's private copy: callers read it and never mutate it.
 */
export const reuseAdmittedDurableCanonicalObject = (
  value: DurableCanonicalObjectV1,
): DurableCanonicalObjectV1 | undefined => {
  const admitted = ADMITTED_DURABLE_OBJECTS.get(value);
  if (admitted !== undefined && !sameBytes(value.bytes, admitted.bytes)) {
    durableObjectFault("divergent", admitted.family, admitted.id);
  }
  return admitted;
};

const durableObjectFault = (
  reason: DurableObjectFaultReason,
  family: DurableObjectFamily,
  id: string,
): never => {
  throw new DurableObjectIntegrityError(reason, family, id);
};

export const admitDurableCanonicalObject = (
  object: DurableCanonicalObjectV1,
): DurableCanonicalObjectV1 => {
  const family = requireDurableObjectFamily(object.family);
  if (typeof object.id !== "string" || object.id.length === 0) {
    durableObjectFault("noncanonical", family, String(object.id));
  }
  if (!(object.bytes instanceof Uint8Array)) {
    durableObjectFault("noncanonical", family, object.id);
  }
  if (object.bytes.byteLength > MAX_OBJECT_BYTES) {
    throw new RangeError("accepted history durable object exceeds limit");
  }
  const bytes = new Uint8Array(object.bytes);
  if (family === "artifact-piece") {
    if (hashCanonicalId("b3:", bytes) !== object.id)
      durableObjectFault("noncanonical", family, object.id);
    return cloneDurableCanonicalObject({ family, id: object.id, bytes });
  }
  const canonicalProgramObject = (() => {
    if (family === "authored-site-roster") {
      const value = decodeAuthoredSiteRosterIndexV1(bytes);
      return { id: value.rosterId, bytes };
    }
    if (family === "authored-site-roster-part") {
      const value = decodeAuthoredSiteRosterPartV1(bytes);
      return { id: value.partId, bytes: value.bytes };
    }
    if (family === "part-tree-node") return { id: decodePartTreeNodeV1(bytes).id, bytes };
    if (family === "project-correspondence-part") {
      const value = decodeProjectCorrespondencePartV1(bytes);
      return { id: value.partId, bytes: encodeProjectCorrespondencePartV1(value) };
    }
    if (family === "project-correspondence")
      return { id: acceptedProjectCorrespondenceIdOfV1(bytes), bytes };
    if (family === "authored-site-lineage-witness") {
      const value = decodeAuthoredSiteLineageWitness(bytes);
      return { id: value.witnessId, bytes: encodeAuthoredSiteLineageWitness(value) };
    }
    return null;
  })();
  if (canonicalProgramObject !== null) {
    if (canonicalProgramObject.id !== object.id || !sameBytes(canonicalProgramObject.bytes, bytes))
      durableObjectFault("noncanonical", family, object.id);
    return cloneDurableCanonicalObject({ family, id: object.id, bytes });
  }
  if (family === "style-object") {
    const decoded = (() => {
      try {
        return decodeAcceptedHistoryStyleObject(bytes);
      } catch {
        return durableObjectFault("noncanonical", family, object.id);
      }
    })();
    if (decoded.id !== object.id) durableObjectFault("noncanonical", family, object.id);
    return cloneDurableCanonicalObject({ family, id: object.id, bytes });
  }
  return durableObjectFault("noncanonical", family, object.id);
};

const ENCODED_PROGRAM_OBJECTS = new WeakMap<Uint8Array, DurableCanonicalObjectV1>();

/**
 * Encode a verified in-process roster or correspondence. Staging admits these exact unchanged
 * bytes without decoding them again; bytes from any other source take the full check.
 */
export const encodeDurableProgramObject = (
  input:
    | { readonly family: "authored-site-roster"; readonly value: SourceAuthoredSiteRosterV1 }
    | { readonly family: "authored-site-roster-part"; readonly value: AuthoredSiteRosterPartV1 }
    | { readonly family: "part-tree-node"; readonly value: PartTreeNodeV1 }
    | { readonly family: "project-correspondence"; readonly value: ProjectCorrespondenceIndexV1 }
    | {
        readonly family: "project-correspondence-part";
        readonly value: ProjectCorrespondencePartV1;
      },
): DurableCanonicalObjectV1 => {
  const object =
    input.family === "part-tree-node"
      ? { family: input.family, id: input.value.id, bytes: partTreeNodeBytesV1(input.value) }
      : input.family === "authored-site-roster-part"
        ? (() => {
            const part = isIssuedAuthoredSiteRosterPartV1(input.value)
              ? input.value
              : decodeAuthoredSiteRosterPartV1(input.value.bytes, input.value.partId);
            if (part.modulePath !== input.value.modulePath)
              durableObjectFault("noncanonical", input.family, input.value.partId);
            return { family: input.family, id: part.partId, bytes: part.bytes };
          })()
        : input.family === "project-correspondence-part"
          ? {
              family: input.family,
              id: input.value.partId,
              bytes: encodeProjectCorrespondencePartV1(input.value),
            }
          : input.family === "authored-site-roster"
            ? (() => {
                const roster = validateSourceAuthoredSiteRosterV1(input.value);
                return {
                  family: input.family,
                  id: roster.rosterId,
                  bytes: encodeAuthoredSiteRosterIndexV1(roster),
                };
              })()
            : (() => {
                const certificate = validateAcceptedProjectCorrespondence(input.value);
                return {
                  family: input.family,
                  id: certificate.correspondenceId,
                  bytes: encodeAcceptedProjectCorrespondence(certificate),
                };
              })();
  ENCODED_PROGRAM_OBJECTS.set(object.bytes, cloneDurableCanonicalObject(object));
  return Object.freeze(object);
};

const encodedProgramObject = (
  value: DurableCanonicalObjectV1,
): DurableCanonicalObjectV1 | undefined => {
  const encoded = ENCODED_PROGRAM_OBJECTS.get(value.bytes);
  return encoded !== undefined &&
    encoded.family === value.family &&
    encoded.id === value.id &&
    sameBytes(encoded.bytes, value.bytes)
    ? cloneDurableCanonicalObject(encoded)
    : undefined;
};

/** Admission owned by the history writer; only these values cross the SQLite fast path. */
export const admitDurableCanonicalObjectForStaging = (
  value: DurableCanonicalObjectV1,
): DurableCanonicalObjectV1 => {
  const admitted = encodedProgramObject(value) ?? admitDurableCanonicalObject(value);
  ADMITTED_DURABLE_OBJECTS.set(admitted, cloneDurableCanonicalObject(admitted));
  return admitted;
};

/** Only the history writer may call this after it binds the piece id to its admitted artifact bytes. */
export const stageVerifiedArtifactPiece = (
  value: DurableCanonicalObjectV1 & { readonly family: "artifact-piece" },
): DurableCanonicalObjectV1 => {
  const admitted = cloneDurableCanonicalObject(value);
  ADMITTED_DURABLE_OBJECTS.set(admitted, cloneDurableCanonicalObject(admitted));
  return admitted;
};

export const durableInstallWork = (
  object: DurableCanonicalObjectV1,
  outcome: "written" | "reused",
  bytesRead: number,
): DurableAdapterWorkV1 => {
  const written = outcome === "written" ? 1 : 0;
  const reused = outcome === "reused" ? 1 : 0;
  const isNode = object.family !== "style-object";
  const isStyle = object.family === "style-object";
  return Object.freeze({
    nodesRead: isNode && bytesRead > 0 ? 1 : 0,
    nodesReused: isNode ? reused : 0,
    nodesWritten: isNode ? written : 0,
    styleObjectsRead: isStyle && bytesRead > 0 ? 1 : 0,
    styleObjectsWritten: isStyle ? written : 0,
    bytesRead,
    bytesWritten: written === 1 ? object.bytes.byteLength : 0,
  });
};

export const durableLoadWork = (object: DurableCanonicalObjectV1): DurableAdapterWorkV1 => {
  const isNode = object.family !== "style-object";
  const isStyle = object.family === "style-object";
  return Object.freeze({
    nodesRead: isNode ? 1 : 0,
    nodesReused: 0,
    nodesWritten: 0,
    styleObjectsRead: isStyle ? 1 : 0,
    styleObjectsWritten: 0,
    bytesRead: object.bytes.byteLength,
    bytesWritten: 0,
  });
};

export const loadAdmittedDurableObject = (
  family: DurableObjectFamily,
  id: string,
  bytes: Uint8Array,
): DurableCanonicalObjectV1 => {
  try {
    return admitDurableCanonicalObject({ family, id, bytes });
  } catch (error) {
    if (error instanceof DurableObjectIntegrityError && error.reason === "noncanonical") {
      // Empty files are torn unless admission accepts the payload; style id is the hash of canonical bytes.
      durableObjectFault(bytes.byteLength === 0 ? "torn" : "corrupt", family, id);
    }
    throw error;
  }
};

export const compareDurableObjectBytes = (
  family: DurableObjectFamily,
  id: string,
  expected: Uint8Array,
  existing: Uint8Array,
): void => {
  if (!sameBytes(expected, existing)) {
    durableObjectFault("divergent", family, id);
  }
};
