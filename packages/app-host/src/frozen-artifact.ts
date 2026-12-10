import { workCount } from "@karst/crypto/work";
import type { VersionArtifact } from "./artifact.js";

/**
 * Identity-keyed caches (verified asset bytes, perimeter scans, shape projections, preview
 * admissions, computed images) may reuse a result only for a value that cannot change after the
 * result was recorded. `Object.isFrozen` is shallow, so these helpers walk the value once.
 */

/** Plain data subtrees already proven deeply frozen. A frozen value cannot become unfrozen. */
const DEEP_FROZEN = new WeakSet<object>();

/**
 * True when `value` is plain data whose every object and array is frozen. Byte arrays cannot be
 * frozen, so any `Uint8Array` makes the value mutable.
 */
export function isDeepFrozenData(value: unknown): boolean {
  if (value === null || typeof value !== "object") return typeof value !== "function";
  if (DEEP_FROZEN.has(value)) return true;
  if (ArrayBuffer.isView(value) || !Object.isFrozen(value)) return false;
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key)!;
    if (!("value" in descriptor) || !isDeepFrozenData(descriptor.value)) return false;
  }
  DEEP_FROZEN.add(value);
  return true;
}

/** True when `value` is already recorded as deeply frozen plain data; never walks it. */
export function knownDeepFrozenData(value: object): boolean {
  return DEEP_FROZEN.has(value);
}

/**
 * Record a value the artifact JSON decoder built as deeply frozen, so `isDeepFrozenData` answers
 * without walking it. Precondition: `value` is a frozen plain array or object whose properties are
 * all data properties holding primitives or values already recorded here. Package-private.
 */
export function recordDecodedDeepFrozenData(value: object): void {
  DEEP_FROZEN.add(value);
}

/** The artifact's byte fields. They cannot be frozen; reuse compares them byte for byte. */
const ARTIFACT_BYTE_FIELDS = ["nfProto", "nativeSolidDataOperations", "uiArtifact"] as const;

type ArtifactByteField = (typeof ARTIFACT_BYTE_FIELDS)[number];

/** Copies of one artifact's byte fields, taken when a result for it was first recorded. */
type ArtifactBytesWitness = Readonly<Partial<Record<ArtifactByteField, Uint8Array>>>;

const WITNESSES = new WeakMap<VersionArtifact, ArtifactBytesWitness>();

/**
 * The byte witness of `a`, copied once, when `a` is deeply frozen apart from its three byte fields;
 * otherwise `undefined` and nothing may be recorded for `a`.
 */
function artifactBytesWitness(a: VersionArtifact): ArtifactBytesWitness | undefined {
  const known = WITNESSES.get(a);
  if (known !== undefined) return known;
  if (!Object.isFrozen(a)) return undefined;
  const witness: Partial<Record<ArtifactByteField, Uint8Array>> = {};
  for (const key of Reflect.ownKeys(a)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(a, key)!;
    if (!("value" in descriptor)) return undefined;
    if ((ARTIFACT_BYTE_FIELDS as readonly PropertyKey[]).includes(key)) {
      if (descriptor.value === undefined) continue;
      if (!(descriptor.value instanceof Uint8Array)) return undefined;
      witness[key as ArtifactByteField] = descriptor.value.slice();
    } else if (!isDeepFrozenData(descriptor.value)) {
      return undefined;
    }
  }
  const frozen = Object.freeze(witness);
  WITNESSES.set(a, frozen);
  return frozen;
}

/**
 * Artifacts a decoder of this package built from canonical bytes, recorded only with a byte
 * witness. Such an artifact is plain JSON data (no proxy, accessor, class instance, symbol key,
 * function or non-finite number), since decoding canonical text yields nothing else, and it is
 * deeply frozen apart from its byte fields, so a snapshot may share all of it but those.
 */
const CANONICAL_DECODES = new WeakSet<VersionArtifact>();

/** Record `a` as decoded from canonical bytes when it is deeply frozen apart from its bytes. */
export function recordCanonicalDecode(a: VersionArtifact): void {
  if (artifactBytesWitness(a) !== undefined) CANONICAL_DECODES.add(a);
}

export function canonicallyDecoded(a: VersionArtifact): boolean {
  return CANONICAL_DECODES.has(a);
}

function sameBytes(left: Uint8Array | undefined, right: Uint8Array | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return Buffer.from(left.buffer, left.byteOffset, left.byteLength).equals(
    Buffer.from(right.buffer, right.byteOffset, right.byteLength),
  );
}

/**
 * True while `value`'s byte fields equal the witness recorded for `recorded` (the same object, or a
 * snapshot of it). Compares bytes; no hashing.
 */
export function artifactBytesUnchanged(recorded: VersionArtifact, value: VersionArtifact): boolean {
  const witness = WITNESSES.get(recorded);
  if (witness === undefined) return false;
  let bytes = 0;
  for (const key of ARTIFACT_BYTE_FIELDS) bytes += value[key]?.length ?? 0;
  workCount("server-host.artifact-bytes-compare.bytes", bytes);
  return ARTIFACT_BYTE_FIELDS.every((key) => sameBytes(witness[key], value[key]));
}

/**
 * Take (or confirm) the witness of `a` immediately before deriving a result from its bytes. True
 * when the result may be recorded for `a`.
 */
export function witnessCurrentArtifactBytes(a: VersionArtifact): boolean {
  return artifactBytesWitness(a) !== undefined && artifactBytesUnchanged(a, a);
}
