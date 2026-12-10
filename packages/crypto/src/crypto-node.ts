/**
 * Node crypto binding: native `node:crypto`. Digest-identical to `crypto-browser.ts` and to
 * the published NIST, RFC 4231 and RFC 8032 vectors, proved in `test/crypto-identity.test.ts`.
 *
 * ed25519 keys stay raw and are imported per call as `raw-private` / `raw-public`
 * KeyObjects (Node 24.15.0, the engine floor). A raw import costs about 25-70 us against a
 * 40 us sign and a 100 us verify (Node 26); signing and verifying are per activation
 * and boot, not per request, so no KeyObject cache.
 */
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";

import type { CryptoInput, Ed25519KeyPair, Sha256Stream } from "@karst/crypto/contract";
import {
  ED25519_KEY_BYTES,
  ED25519_SIGNATURE_BYTES,
  inputBytes,
} from "@karst/crypto/crypto-common";

export {
  formatEd25519Key,
  parseEd25519Key,
  randomToken,
  xchacha20poly1305Open,
  xchacha20poly1305Seal,
} from "@karst/crypto/crypto-common";

/** A plain `Uint8Array` over a Buffer's bytes, so both bindings return the same type. */
function plainBytes(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/** SHA-256 of bytes or of a string's UTF-8. */
export function sha256(data: CryptoInput): Uint8Array {
  return plainBytes(createHash("sha256").update(data).digest());
}

/** Lowercase hex SHA-256. */
export function sha256Hex(data: CryptoInput): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Native incremental SHA-256 over a streamed body; `init` starts a new digest. */
export function createSha256Stream(): Sha256Stream {
  let state = createHash("sha256");
  return {
    init() {
      state = createHash("sha256");
    },
    update(payload) {
      state.update(payload);
    },
    digest() {
      return state.digest("hex");
    },
  };
}

/** The Subresource Integrity value `sha384-<base64>`. */
export function sha384Sri(data: CryptoInput): string {
  return `sha384-${createHash("sha384").update(data).digest("base64")}`;
}

/** The npm/SRI integrity value `sha512-<base64>`. */
export function sha512Integrity(data: CryptoInput): string {
  return `sha512-${createHash("sha512").update(data).digest("base64")}`;
}

/** HMAC-SHA256 (RFC 2104). */
export function hmacSha256(key: CryptoInput, data: CryptoInput): Uint8Array {
  return plainBytes(createHmac("sha256", key).update(data).digest());
}

/**
 * Whether `a` and `b` hold the same bytes. A length mismatch is false after still comparing the
 * shorter length, so the time depends on the lengths only.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length === b.length) return timingSafeEqual(a, b);
  const shorter = Math.min(a.length, b.length);
  timingSafeEqual(a.subarray(0, shorter), b.subarray(0, shorter));
  return false;
}

/** A fresh raw ed25519 key pair. */
export function ed25519Generate(): Ed25519KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    secretKey: plainBytes(exportRaw(privateKey, "raw-private")),
    publicKey: plainBytes(exportRaw(publicKey, "raw-public")),
  };
}

/** The 32-byte public key of the 32-byte seed `secretKey`. */
export function ed25519PublicKey(secretKey: Uint8Array): Uint8Array {
  return plainBytes(exportRaw(createPublicKey(importSecretKey(secretKey)), "raw-public"));
}

/** The 64-byte RFC 8032 signature of `message` under the 32-byte seed `secretKey`. */
export function ed25519Sign(secretKey: Uint8Array, message: CryptoInput): Uint8Array {
  return plainBytes(sign(null, inputBytes(message), importSecretKey(secretKey)));
}

function importSecretKey(secretKey: Uint8Array): KeyObject {
  if (secretKey.length !== ED25519_KEY_BYTES) {
    throw new RangeError(
      `ed25519 secret key must be ${ED25519_KEY_BYTES} bytes, not ${secretKey.length}`,
    );
  }
  return importPrivateKey({ key: secretKey, format: "raw-private", asymmetricKeyType: "ed25519" });
}

/** Whether `signature` signs `message` under `publicKey`; false for any malformed input. */
export function ed25519Verify(
  publicKey: Uint8Array,
  message: CryptoInput,
  signature: Uint8Array,
): boolean {
  if (publicKey.length !== ED25519_KEY_BYTES || signature.length !== ED25519_SIGNATURE_BYTES)
    return false;
  let key: KeyObject;
  try {
    key = importPublicKey({ key: publicKey, format: "raw-public", asymmetricKeyType: "ed25519" });
  } catch {
    // Not a point encoding OpenSSL accepts.
    return false;
  }
  return verify(null, inputBytes(message), key, signature);
}

// `@types/node` 24.13 predates the raw key formats Node 24.15.0 added (nodejs/node#62240), so
// the three calls that take them are typed here.
type RawKeyFormat = "raw-private" | "raw-public";
interface RawKeyInput {
  key: Uint8Array;
  format: RawKeyFormat;
  asymmetricKeyType: "ed25519";
}
const importPrivateKey = createPrivateKey as unknown as (input: RawKeyInput) => KeyObject;
const importPublicKey = createPublicKey as unknown as (input: RawKeyInput) => KeyObject;

function exportRaw(key: KeyObject, format: RawKeyFormat): Buffer {
  const exportKey = key.export as unknown as (
    this: KeyObject,
    options: { format: RawKeyFormat },
  ) => Buffer;
  return exportKey.call(key, { format });
}
