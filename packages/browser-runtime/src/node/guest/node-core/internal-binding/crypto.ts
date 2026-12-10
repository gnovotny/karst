// JS-side `internalBinding('crypto')`, in pure JavaScript on @noble/hashes. The
// real upstream `node_core/lib/crypto.js` + `internal/crypto/*.js` run on top of
// this, so option validation, KeyObject and job semantics are node's.
//
// Implemented: hashes and HMAC over the digests below, timingSafeEqual,
// randomness from the browser CSPRNG, secret keys and async Argon2 over
// hash-wasm's WebAssembly. The modules that drive the other KDFs, asymmetric
// keys, signatures, ciphers, Diffie-Hellman, X.509 and MACs are cut from the
// build (scripts/browser-node-build-options.mjs), so this binding has none of
// their members. What a kept module still reaches (primes, cSHAKE,
// node:crypto CryptoKeys, cipher/curve queries) refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE
// `member-unavailable` (`docs/specs/browser-runtime.md#node-layer`).
// Members left `undefined` are feature flags the JS layer guards on (KmacJob,
// ...), which cleanly disables those algorithms.
// `crypto.subtle` is the browser's own (lib/internal/crypto/webcrypto.js).

import { md5, ripemd160, sha1 } from "@noble/hashes/legacy.js";
import { sha224, sha256, sha384, sha512, sha512_224, sha512_256 } from "@noble/hashes/sha2.js";
import { sha3_224, sha3_256, sha3_384, sha3_512, shake128, shake256 } from "@noble/hashes/sha3.js";
import { blake2b, blake2s } from "@noble/hashes/blake2.js";
import { hmac } from "@noble/hashes/hmac.js";
import type { CHash } from "@noble/hashes/utils.js";
import { argon2d, argon2i, argon2id } from "hash-wasm";
// @ts-ignore — relative reach into the runtime buffer shim (Buffer isn't a
// global in the worker; crypto digests must return real node Buffers).
import nodeBuffer from "../../builtins/buffer";
import { layerRefusal } from "../../layer-refusal";
import { unavailableMember } from "../../builtins/unavailable-builtin";

const Buffer = nodeBuffer.Buffer;

// Fill `view` from the browser CSPRNG. getRandomValues caps at 65536 bytes per
// call and refuses views over a SharedArrayBuffer, which a staged copy fills.
function fillRandom(view: Uint8Array): void {
  const target = (
    typeof SharedArrayBuffer !== "undefined" && view.buffer instanceof SharedArrayBuffer
      ? new Uint8Array(view.length)
      : view
  ) as Uint8Array<ArrayBuffer>;
  for (let off = 0; off < target.length; off += 65536) {
    globalThis.crypto.getRandomValues(target.subarray(off, off + 65536));
  }
  if (target !== view) view.set(target);
}

// --- errors -----------------------------------------------------------------

function coded<E extends Error>(error: E, code: string): E & { code: string } {
  return Object.assign(error, { code });
}
const invalidDigest = (message: string) =>
  coded(new TypeError(message), "ERR_CRYPTO_INVALID_DIGEST");
// What OpenSSL reports for a key it cannot use.
const unsupportedKey = () =>
  coded(new Error("error:1E08010C:DECODER routines::unsupported"), "ERR_OSSL_UNSUPPORTED");

// --- data -------------------------------------------------------------------

// Coerce node's update(data, encoding) inputs to bytes.
function dataToU8(data: any, encoding?: string): Uint8Array {
  if (typeof data === "string") {
    const enc =
      encoding && encoding !== "buffer" && Buffer.isEncoding(encoding) ? encoding : "utf8";
    return new Uint8Array(Buffer.from(data, enc as BufferEncoding));
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (
    data instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== "undefined" && data instanceof SharedArrayBuffer)
  ) {
    return new Uint8Array(data);
  }
  throw new TypeError("crypto: expected string, ArrayBuffer, or ArrayBufferView");
}

// A secret key handle's bytes, or a buffer's.
const secretOrData = (value: any): Uint8Array =>
  value instanceof KeyObjectHandle ? value.secretBytes() : dataToU8(value);

// A digest result as node's binding returns it: a Buffer, or a string in a
// known encoding.
function encodeOutput(bytes: Uint8Array, encoding?: string): Buffer | string {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return encoding && encoding !== "buffer" && Buffer.isEncoding(encoding)
    ? buf.toString(encoding as BufferEncoding)
    : buf;
}

// --- digests ----------------------------------------------------------------

// Each digest with the names node's getHashes() lists for it, then the other
// OpenSSL spellings createHash() also accepts.
const DIGESTS: [CHash<any, any>, readonly string[], readonly string[]][] = [
  [md5, ["md5", "RSA-MD5", "md5WithRSAEncryption", "ssl3-md5"], []],
  [sha1, ["sha1", "RSA-SHA1", "RSA-SHA1-2", "sha1WithRSAEncryption", "ssl3-sha1"], ["SHA-1"]],
  [
    ripemd160,
    ["ripemd160", "RSA-RIPEMD160", "ripemd", "ripemd160WithRSA", "rmd160"],
    ["RIPEMD-160"],
  ],
  [sha224, ["sha224", "RSA-SHA224", "sha224WithRSAEncryption"], ["SHA-224", "SHA2-224"]],
  [sha256, ["sha256", "RSA-SHA256", "sha256WithRSAEncryption"], ["SHA-256", "SHA2-256"]],
  [sha384, ["sha384", "RSA-SHA384", "sha384WithRSAEncryption"], ["SHA-384", "SHA2-384"]],
  [sha512, ["sha512", "RSA-SHA512", "sha512WithRSAEncryption"], ["SHA-512", "SHA2-512"]],
  [
    sha512_224,
    ["sha512-224", "RSA-SHA512/224", "sha512-224WithRSAEncryption"],
    ["SHA-512/224", "SHA2-512/224"],
  ],
  [
    sha512_256,
    ["sha512-256", "RSA-SHA512/256", "sha512-256WithRSAEncryption"],
    ["SHA-512/256", "SHA2-512/256"],
  ],
  [sha3_224, ["sha3-224", "RSA-SHA3-224", "id-rsassa-pkcs1-v1_5-with-sha3-224"], []],
  [sha3_256, ["sha3-256", "RSA-SHA3-256", "id-rsassa-pkcs1-v1_5-with-sha3-256"], []],
  [sha3_384, ["sha3-384", "RSA-SHA3-384", "id-rsassa-pkcs1-v1_5-with-sha3-384"], []],
  [sha3_512, ["sha3-512", "RSA-SHA3-512", "id-rsassa-pkcs1-v1_5-with-sha3-512"], []],
  [shake128, ["shake128"], ["SHAKE-128"]],
  [shake256, ["shake256"], ["SHAKE-256"]],
  [blake2b, ["blake2b512"], ["BLAKE2B-512"]],
  [blake2s, ["blake2s256"], ["BLAKE2S-256"]],
];

// OpenSSL resolves digest names case-insensitively.
const digestsByName = new Map<string, CHash<any, any>>();
for (const [hash, listed, also] of DIGESTS) {
  for (const name of [...listed, ...also]) digestsByName.set(name.toLowerCase(), hash);
}
const digestNamed = (name: unknown) =>
  typeof name === "string" ? digestsByName.get(name.toLowerCase()) : undefined;

// The digest for HMAC. OpenSSL refuses XOFs there.
function macDigest(name: unknown): CHash<any, any> {
  const hash = digestNamed(name);
  if (!hash) throw invalidDigest(`Invalid digest: ${String(name)}`);
  return hash;
}

// --- Hash -------------------------------------------------------------------

class Hash {
  #hash: CHash<any, any>;
  #state: any;
  #outputLength: number | undefined;
  #digest: Uint8Array | undefined;

  constructor(
    algorithm: string | Hash,
    xofLen?: number,
    _algorithmId?: number,
    _cache?: any,
    functionName?: unknown,
    customization?: unknown,
  ) {
    if (functionName !== undefined || customization !== undefined) throw refused("crypto cSHAKE");
    const hash = algorithm instanceof Hash ? algorithm.#hash : digestNamed(algorithm);
    if (!hash) throw new Error("Digest method not supported");
    if (xofLen !== undefined && xofLen !== hash.outputLen && !hash.canXOF) {
      throw coded(
        new Error("error:030000B2:digital envelope routines::not XOF or invalid length"),
        "ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH",
      );
    }
    this.#hash = hash;
    // A copy takes its own output length, as node's does.
    this.#state = algorithm instanceof Hash ? algorithm.#state.clone() : hash.create();
    this.#outputLength = xofLen;
  }

  update(data: any, encoding?: string): boolean {
    this.#state.update(dataToU8(data, encoding));
    return true;
  }

  digest(encoding?: string): Buffer | string {
    this.#digest ??=
      this.#hash.canXOF && this.#outputLength !== undefined
        ? this.#state.xof(this.#outputLength)
        : this.#state.digest();
    return encodeOutput(this.#digest!, encoding);
  }
}

function oneShotDigest(
  algorithm: string,
  _hashId: number,
  _cache: any,
  input: any,
  normalizedEncoding: string,
  _encId: number,
  outputLength?: number,
  functionName?: unknown,
  customization?: unknown,
): Buffer | string {
  if (!digestNamed(algorithm)) throw new Error(`Digest method ${algorithm} is not supported`);
  const hash = new Hash(algorithm, outputLength, undefined, undefined, functionName, customization);
  hash.update(input);
  return hash.digest(normalizedEncoding);
}

// --- HMAC -------------------------------------------------------------------

class Hmac {
  #state: any;
  #digest: Uint8Array | undefined;

  init(algorithm: string, key: any): void {
    const hash = macDigest(algorithm);
    // OpenSSL's HMAC init fails without a reason of its own.
    if (hash.canXOF) throw new Error("error:00000000:lib(0)::reason(0)");
    this.#state = hmac.create(hash, secretOrData(key));
  }

  update(data: any, encoding?: string): boolean {
    this.#state.update(dataToU8(data, encoding));
    return true;
  }

  digest(encoding?: string): Buffer | string {
    this.#digest ??= this.#state.digest();
    return encodeOutput(this.#digest!, encoding);
  }
}

// --- key objects ------------------------------------------------------------

const kKeyTypeSecret = 0;
const kKeyTypePublic = 1;
const kKeyTypePrivate = 2;

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let difference = a.length ^ b.length;
  for (let i = 0; i < a.length && i < b.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

// Secret keys only (`createSecretKey`, HMAC keys). `createPrivateKey` and
// `createPublicKey` refuse before they reach a handle (guest/builtins/crypto.ts).
class KeyObjectHandle {
  #secret: Uint8Array | null = null;

  init(type: number, data: any): void {
    if (type !== kKeyTypeSecret) throw refused("crypto asymmetric keys");
    this.#secret = dataToU8(data).slice();
  }

  secretBytes(): Uint8Array {
    if (!this.#secret) throw unsupportedKey();
    return this.#secret;
  }

  getKeyType(): number {
    return kKeyTypeSecret;
  }

  getSymmetricKeySize(): number {
    return this.secretBytes().length;
  }

  export(): Buffer {
    return Buffer.from(this.secretBytes());
  }

  exportJwk(jwk: Record<string, string>): Record<string, string> {
    jwk.kty = "oct";
    jwk.k = Buffer.from(this.secretBytes()).toString("base64url");
    return jwk;
  }

  equals(other: KeyObjectHandle): boolean {
    return constantTimeEqual(this.secretBytes(), other.secretBytes());
  }
}

// Node keeps a KeyObject's handle in a native base class and reads it back as
// the slot tuple [key type, handle]; here the base class records it in a WeakMap.
const keyObjectHandles = new WeakMap<object, KeyObjectHandle>();
function createNativeKeyObjectClass(callback: (base: any) => any): any {
  class NativeKeyObject {
    constructor(handle: KeyObjectHandle) {
      keyObjectHandles.set(this, handle);
    }
  }
  return callback(NativeKeyObject);
}
function getKeyObjectSlots(key: object): [number, KeyObjectHandle] {
  const handle = keyObjectHandles.get(key);
  if (!handle)
    throw coded(new TypeError('Value of "this" must be of type KeyObject'), "ERR_INVALID_THIS");
  return [handle.getKeyType(), handle];
}

// node:crypto's own CryptoKey class is defined at load; constructing it
// refuses. `crypto.subtle` is the browser's, whose keys are not node:crypto
// CryptoKeys.
function createCryptoKeyClass(callback: (base: any) => any): any {
  return callback(unavailableMember("crypto CryptoKey"));
}

// --- async/sync job base ----------------------------------------------------

const kCryptoJobAsync = 0;
const kCryptoJobSync = 1;

// node's CryptoJob: run() returns [error, result] for a sync job; an async one
// reports the same pair to `ondone` later.
abstract class CryptoJob {
  ondone?: (...args: any[]) => void;
  #mode: number;
  constructor(mode: number) {
    this.#mode = mode;
  }
  protected abstract exec(): any[];
  #result(): any[] {
    try {
      return this.exec();
    } catch (error) {
      return [error];
    }
  }
  run(): any[] | undefined {
    if (this.#mode === kCryptoJobSync) {
      return this.#result();
    }
    queueMicrotask(() => {
      const result = this.#result();
      this.ondone?.(result[0], result[1]);
    });
    return undefined;
  }
}

// randomBytes, randomFill(Sync), randomUUID and randomInt all fill through this
// job, straight from the browser CSPRNG.
class RandomBytesJob extends CryptoJob {
  #buf: any;
  #offset: number;
  #size: number;
  constructor(mode: number, buf: any, offset: number, size: number) {
    super(mode);
    this.#buf = buf;
    this.#offset = offset;
    this.#size = size;
  }
  protected exec(): any[] {
    fillRandom(dataToU8(this.#buf).subarray(this.#offset, this.#offset + this.#size));
    return [undefined];
  }
}

// --- Argon2 -----------------------------------------------------------------

const kTypeArgon2d = 0;
const kTypeArgon2i = 1;
const kTypeArgon2id = 2;
const ARGON2 = [argon2d, argon2i, argon2id] as const;

// `crypto.argon2` on hash-wasm, whose WebAssembly compiles at the first call. Async only: hash-wasm
// answers by promise, so `argon2Sync` (and Node's own WebCrypto, which browser-node replaces)
// refuses. hash-wasm takes no associated data, so a nonempty one refuses too.
class Argon2Job {
  ondone?: (error: unknown, result?: Uint8Array) => void;
  readonly #mode: number;
  readonly #run: () => Promise<Uint8Array>;
  constructor(
    mode: number,
    message: any,
    nonce: any,
    parallelism: number,
    tagLength: number,
    memory: number,
    passes: number,
    secret: any,
    associatedData: any,
    type: number,
  ) {
    this.#mode = mode;
    const ad = dataToU8(associatedData);
    const secretBytes = dataToU8(secret);
    this.#run = () => {
      if (ad.byteLength !== 0) throw refused("crypto.argon2 associatedData");
      return ARGON2[type]!({
        password: dataToU8(message),
        salt: dataToU8(nonce),
        ...(secretBytes.byteLength === 0 ? {} : { secret: secretBytes }),
        parallelism,
        iterations: passes,
        memorySize: memory,
        hashLength: tagLength,
        outputType: "binary",
      });
    };
  }
  run(): any[] | undefined {
    if (this.#mode !== kCryptoJobAsync) return [refused("crypto.argon2Sync")];
    new Promise<Uint8Array>((resolve) => resolve(this.#run())).then(
      (tag) => this.ondone?.(undefined, tag),
      (error) => this.ondone?.(error),
    );
    return undefined;
  }
}

// --- unavailable ------------------------------------------------------------

/** KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `member-unavailable` for an algorithm, key type or encoding no Karst run uses. */
function refused(subject: string): Error {
  return layerRefusal("member-unavailable", subject);
}

// --- capabilities -----------------------------------------------------------

function getHashes(): string[] {
  return DIGESTS.flatMap(([, listed]) => listed);
}

function bufferSource(value: unknown, name: string): Uint8Array {
  if (
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer)
  ) {
    return dataToU8(value);
  }
  throw coded(
    new TypeError(
      `The "${name}" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.`,
    ),
    "ERR_INVALID_ARG_TYPE",
  );
}

function timingSafeEqual(a: unknown, b: unknown): boolean {
  const av = bufferSource(a, "buf1");
  const bv = bufferSource(b, "buf2");
  if (av.byteLength !== bv.byteLength) {
    throw coded(
      new RangeError("Input buffers must have the same byte length"),
      "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH",
    );
  }
  return constantTimeEqual(av, bv);
}

function randomFillSync(buf: any, offset: number, size: number): void {
  fillRandom(dataToU8(buf).subarray(offset, offset + size));
}

function secureBuffer(size: number): Buffer {
  return Buffer.alloc(size);
}

// --- binding export ---------------------------------------------------------

export default {
  // CryptoJobMode
  kCryptoJobAsync,
  kCryptoJobSync,
  kCryptoJobWebCrypto: 2,

  // hashing
  Hash,
  Hmac,
  oneShotDigest,

  // random
  RandomBytesJob,
  randomFillSync,
  secureBuffer,
  RandomPrimeJob: unavailableMember("crypto prime generation"),
  Argon2Job,
  kTypeArgon2d,
  kTypeArgon2i,
  kTypeArgon2id,
  CheckPrimeJob: unavailableMember("crypto prime checking"),

  // keys
  KeyObjectHandle,
  createNativeKeyObjectClass,
  getKeyObjectSlots,
  isKeyObject: (value: unknown) => keyObjectHandles.has(value as object),
  createCryptoKeyClass,
  getCryptoKeySlots: unavailableMember("crypto CryptoKey"),
  isCryptoKey: () => false,
  parsePKCS12: unavailableMember("crypto.parsePKCS12"),

  // capabilities
  getCiphers: unavailableMember("crypto.getCiphers"),
  getHashes,
  getCurves: unavailableMember("crypto.getCurves"),
  getCachedAliases: () => ({}),
  getMacs: unavailableMember("crypto.getMacs"),
  getCachedMacAliases: () => ({}),
  isKeyAlgorithmAvailable: unavailableMember("crypto key algorithm queries"),
  getOpenSSLSecLevelCrypto: unavailableMember("crypto.getOpenSSLSecLevel"),
  secureHeapUsed: unavailableMember("crypto.secureHeapUsed"),
  timingSafeEqual,
  // `internal/crypto/util` reads the FIPS state lazily; never FIPS here.
  getFipsCrypto: () => 0,
  getFipsCryptoGeneration: () => 0,
  setFipsCrypto: unavailableMember("crypto.setFips"),

  // key type / format / encoding constants
  kKeyTypeSecret,
  kKeyTypePublic,
  kKeyTypePrivate,
  // keys.js reads the format and encoding enums at load; secret keys use none of them.
  kKeyFormatDER: 0,
  kKeyFormatPEM: 1,
  kKeyFormatJWK: 2,
  kKeyFormatRawPublic: 3,
  kKeyFormatRawPrivate: 4,
  kKeyFormatRawSeed: 5,
  kKeyFormatStore: 6,
  kKeyEncodingPKCS1: 0,
  kKeyEncodingPKCS8: 1,
  kKeyEncodingSPKI: 2,
  kKeyEncodingSEC1: 3,

  // Note: KmacJob, kKeyVariantAES_OCB_128, TurboShakeJob,
  // KangarooTwelveJob and HashJob are left undefined on purpose: the kept JS
  // layer treats their absence as "unsupported", and only Node's own WebCrypto,
  // which browser-node replaces, constructs them.
};
