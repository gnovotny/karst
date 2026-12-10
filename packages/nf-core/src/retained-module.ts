import { isCanonicalId } from "@karst/crypto";

import { decode, encodeToString } from "./codec";
import { assignContentIds, isIssuedContentAddressedNode } from "./content-address";
import { validateNode, type NormNode } from "./node";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function canonicalModule(module: NormNode): NormNode {
  if (module.kind !== "Module") throw new TypeError("retained NF root must be a Module");
  return assignContentIds(module);
}

/**
 * Encodings of issued (deeply frozen) modules that passed canonical verification. The same
 * frozen tree always yields the same verdict and bytes, so later calls return a copy.
 */
const VERIFIED_ENCODINGS = new WeakMap<NormNode, Uint8Array>();

// History verification and analysis restore read copies of the same NF bytes.
// The id selects a candidate only: every hit compares its complete private bytes.
// These are immutable structural values, not semantic admission authority.
const VERIFIED_MODULES = new Map<
  string,
  { readonly module: NormNode; readonly bytes: Uint8Array }
>();
const MAX_VERIFIED_MODULES = 128;
const MAX_VERIFIED_MODULE_BYTES = 8 * 1024 * 1024;
let verifiedModuleBytes = 0;

function rememberModule(module: NormNode, bytes: Uint8Array): void {
  if (bytes.byteLength > MAX_VERIFIED_MODULE_BYTES) return;
  const old = VERIFIED_MODULES.get(module.id);
  if (old !== undefined) {
    verifiedModuleBytes -= old.bytes.byteLength;
    VERIFIED_MODULES.delete(module.id);
  }
  VERIFIED_MODULES.set(module.id, { module, bytes });
  verifiedModuleBytes += bytes.byteLength;
  while (
    VERIFIED_MODULES.size > MAX_VERIFIED_MODULES ||
    verifiedModuleBytes > MAX_VERIFIED_MODULE_BYTES
  ) {
    const oldest = VERIFIED_MODULES.keys().next().value!;
    verifiedModuleBytes -= VERIFIED_MODULES.get(oldest)!.bytes.byteLength;
    VERIFIED_MODULES.delete(oldest);
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** The retained carrier uses the existing deterministic NF wire encoding. */
export function encodeRetainedNfModule(module: NormNode): Uint8Array {
  const verified = VERIFIED_ENCODINGS.get(module);
  if (verified !== undefined) return verified.slice();
  validateNode(module);
  const serialized = encodeToString(module);
  if (encodeToString(canonicalModule(module)) !== serialized) {
    throw new TypeError("retained NF identity or canonical bytes mismatch");
  }
  const bytes = encoder.encode(serialized);
  if (isIssuedContentAddressedNode(module)) {
    const owned = bytes.slice();
    VERIFIED_ENCODINGS.set(module, owned);
    rememberModule(module, owned);
  }
  return bytes;
}

/** Verifies retained NF identity without parsing or re-normalizing authored source. */
export function decodeRetainedNfModule(bytes: Uint8Array, expectedNfId: string): NormNode {
  if (!(bytes instanceof Uint8Array) || !isCanonicalId("b3:", expectedNfId)) {
    throw new TypeError("retained NF requires bytes and a canonical module id");
  }
  const known = VERIFIED_MODULES.get(expectedNfId);
  if (known !== undefined && sameBytes(known.bytes, bytes)) {
    VERIFIED_MODULES.delete(expectedNfId);
    VERIFIED_MODULES.set(expectedNfId, known);
    return known.module;
  }
  const serialized = decoder.decode(bytes);
  const module = decode(serialized);
  const canonical = canonicalModule(module);
  if (canonical.id !== expectedNfId || encodeToString(canonical) !== serialized) {
    throw new TypeError("retained NF identity or canonical bytes mismatch");
  }
  // The checks above prove the issued immutable module encodes to these exact bytes.
  // Copy even Buffer inputs: their slice() would retain mutable caller storage.
  const owned = Uint8Array.from(bytes);
  VERIFIED_ENCODINGS.set(canonical, owned);
  rememberModule(canonical, owned);
  return canonical;
}
