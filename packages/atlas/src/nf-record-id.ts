import { hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";

declare const nfRecordIdBrand: unique symbol;
export type NfRecordId = string & { readonly [nfRecordIdBrand]: true };

declare const nfUnitIdBrand: unique symbol;
export type NfUnitId = string & { readonly [nfUnitIdBrand]: true };

/** Domain of an execution unit's canonical JSON bytes. */
export const NF_UNIT_ID_DOMAIN = "nf-unit/7";
/** Domain of an NF record's canonical JSON bytes. */
export const NF_RECORD_ID_DOMAIN = "nf-record/6";

const textEncoder = new TextEncoder();

/** `b3:` identity of `bytes` with `domain` and a NUL inside the preimage, so domains never collide. */
function domainSeparatedId(domain: string, bytes: Uint8Array): string {
  const prefix = textEncoder.encode(`${domain}\0`);
  const payload = new Uint8Array(prefix.length + bytes.length);
  payload.set(prefix);
  payload.set(bytes, prefix.length);
  return hashCanonicalId("b3:", payload);
}

/**
 * Issuer provenance: the id each exact byte array was hashed to in this process,
 * per domain. A later boundary in the same process (accepted history's commit) binds that id to
 * those bytes by identity instead of hashing again; bytes of any other provenance (copied, decoded,
 * read from storage or received) are not this array and are hashed.
 *
 * Contract: every array hashed or bound here must never be written while it is reachable. Accepted
 * history keeps an array bound to an artifact id by reference, as the verified bytes of that id,
 * for as long as it retains the artifact; a write would change verified bytes without a hash. An
 * array a caller may write must be copied before it is hashed or bound.
 */
const unitIds = new WeakMap<Uint8Array, NfUnitId>();
const recordIds = new WeakMap<Uint8Array, NfRecordId>();

/**
 * Identity of one execution unit: the canonical JSON bytes, which are also the stored and sent
 * bytes. Binds `bytes` to the id: they must never be written while reachable (see above).
 */
export function nfUnitIdOf(bytes: Uint8Array): NfUnitId {
  workCount("program.nf-unit-id.bytes", bytes.length);
  const id = domainSeparatedId(NF_UNIT_ID_DOMAIN, bytes) as NfUnitId;
  unitIds.set(bytes, id);
  return id;
}

/**
 * Identity of one NF record's canonical JSON bytes: the `NfRecordId`. Binds `bytes` to
 * the id: they must never be written while reachable (see above).
 */
export function nfRecordIdOf(bytes: Uint8Array): NfRecordId {
  workCount("program.nf-record-id.bytes", bytes.length);
  const id = domainSeparatedId(NF_RECORD_ID_DOMAIN, bytes) as NfRecordId;
  recordIds.set(bytes, id);
  return id;
}

/** The unit id this process last hashed exactly this array to, or undefined. Never hashes. */
export function nfUnitIdBoundTo(bytes: Uint8Array): NfUnitId | undefined {
  return unitIds.get(bytes);
}

/** The NF record id this process last hashed exactly this array to, or undefined. Never hashes. */
export function nfRecordIdBoundTo(bytes: Uint8Array): NfRecordId | undefined {
  return recordIds.get(bytes);
}

/** What an issued NF record's root names: its projection, its units and its host-binding parts. */
export interface NfRecordClosureV1 {
  readonly projection: string;
  readonly unitIds: readonly NfUnitId[];
  readonly partIds: readonly string[];
}

/**
 * Issuer lists by the exact record array the issuer encoded, under the same rule as the ids
 * above. Only the issuer binds them, from the record value it encoded; bytes of any other
 * provenance have none, and a reader decodes them.
 */
const recordClosures = new WeakMap<Uint8Array, NfRecordClosureV1>();

/** Record what the record the issuer encoded to exactly `bytes` names. */
export function bindNfRecordClosure(bytes: Uint8Array, closure: NfRecordClosureV1): void {
  recordClosures.set(bytes, closure);
}

/** The issuer's lists for exactly this record array, or undefined. Never decodes. */
export function nfRecordClosureBoundTo(bytes: Uint8Array): NfRecordClosureV1 | undefined {
  return recordClosures.get(bytes);
}

/**
 * Plain content ids (`hashCanonicalId(prefix, bytes)`) by the exact array the caller hashed, under
 * the same rule as the NF ids above: delivery artifacts this process encoded or verified
 * reach accepted history's commit as these arrays, and history binds their ids without hashing.
 */
const contentIds = new WeakMap<Uint8Array, string>();

/**
 * Record that the caller hashed exactly `bytes` to the content id `id`, or that `bytes` were
 * verified under `id` and no holder of them writes them (a verified module's shared private copy).
 * The caller must never write `bytes` afterwards, nor hand them to code that may: accepted history
 * keeps a bound array by reference as the verified bytes of `id` for as long as it retains the
 * artifact.
 */
export function bindContentIdToBytes(bytes: Uint8Array, id: string): void {
  contentIds.set(bytes, id);
}

/** The content id this process bound to exactly this array, or undefined. Never hashes. */
export function contentIdBoundTo(bytes: Uint8Array): string | undefined {
  return contentIds.get(bytes);
}
