// The pure-JS `internalBinding('crypto')`, driven the way node's
// lib/internal/crypto/* drives it and checked against the host's node:crypto.
import * as nodeCrypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";

// The worker's Buffer shim resolves through the worker build; tests use node's.
vi.mock("../src/node/guest/builtins/buffer", async () => ({
  default: await import("node:buffer"),
}));

// Driven untyped, as node's lib drives it.
const binding: any = (await import("../src/node/guest/node-core/internal-binding/crypto.js"))
  .default;

const {
  Hash,
  Hmac,
  KeyObjectHandle,
  RandomBytesJob,
  kCryptoJobSync,
  kCryptoJobAsync,
  kKeyTypeSecret,
  kKeyTypePrivate,
} = binding;

const message = Buffer.from("The quick brown fox jumps over the lazy dog");
const hex = (value: unknown) => Buffer.from(value as Uint8Array).toString("hex");

function rejection(run: () => unknown): {
  code?: string;
  name: string;
  message: string;
  params?: { reason?: string; subject?: string };
} {
  try {
    run();
  } catch (error) {
    return error as {
      code?: string;
      name: string;
      message: string;
      params?: { reason?: string; subject?: string };
    };
  }
  throw new Error("expected a throw");
}

/** A KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `member-unavailable` refusal's code and subject. */
function refusal(run: () => unknown): [string | undefined, string | undefined] {
  const error = rejection(run);
  expect(error.params?.reason).toBe("member-unavailable");
  return [error.code, error.params?.subject];
}

const fixedLength = (name: string) => !/^shake/i.test(name);

function digestOf(name: string, outputLength?: number): string {
  const hash = new Hash(name, outputLength);
  hash.update(message);
  return hash.digest("hex");
}

describe("crypto binding hashes", () => {
  it("lists only digests the host also lists", () => {
    const host = new Set(nodeCrypto.getHashes());
    expect(binding.getHashes().filter((name: string) => !host.has(name))).toEqual([]);
    for (const name of ["md5", "sha1", "sha224", "sha256", "sha384", "sha512"]) {
      expect(binding.getHashes()).toContain(name);
    }
  });

  it("digests every listed name, streamed, as the host does", () => {
    const parts = [message.subarray(0, 7), message.subarray(7, 30), message.subarray(30)];
    for (const name of binding.getHashes().filter(fixedLength)) {
      const hash = new Hash(name);
      for (const part of parts) expect(hash.update(part)).toBe(true);
      expect(hash.digest("hex"), name).toBe(
        nodeCrypto.createHash(name).update(message).digest("hex"),
      );
    }
  });

  it("accepts OpenSSL's other spellings", () => {
    for (const name of [
      "SHA256",
      "sha-256",
      "SHA2-256",
      "sha-1",
      "SHA-512/256",
      "RIPEMD-160",
      "BLAKE2B-512",
      "rmd160",
    ]) {
      expect(digestOf(name), name).toBe(nodeCrypto.createHash(name).update(message).digest("hex"));
    }
    expect(rejection(() => new Hash("sha512/256")).message).toBe("Digest method not supported");
    expect(rejection(() => new Hash("keccak-256")).message).toBe("Digest method not supported");
  });

  it("copies the running state", () => {
    const hash = new Hash("sha256");
    hash.update("abc");
    const copy = new Hash(hash);
    hash.update("def");
    copy.update("xyz");
    expect(hash.digest("hex")).toBe(nodeCrypto.createHash("sha256").update("abcdef").digest("hex"));
    expect(copy.digest("hex")).toBe(nodeCrypto.createHash("sha256").update("abcxyz").digest("hex"));
  });

  it("takes string input in its encoding and returns each output encoding", () => {
    const expected = nodeCrypto.createHash("sha512").update("ff00", "hex").digest();
    const hash = new Hash("sha512");
    hash.update("ff00", "hex");
    const digest = hash.digest("undefined");
    expect(Buffer.isBuffer(digest)).toBe(true);
    expect(hex(digest)).toBe(expected.toString("hex"));
    expect(hash.digest("base64")).toBe(expected.toString("base64"));
    expect(hash.digest("latin1")).toBe(expected.toString("latin1"));
  });

  it("sizes XOF output and refuses an output length for a fixed digest", () => {
    for (const [name, length] of [
      ["shake128", 64],
      ["shake256", 7],
      ["shake256", 0],
    ] as const) {
      expect(digestOf(name, length)).toBe(
        nodeCrypto.createHash(name, { outputLength: length }).update(message).digest("hex"),
      );
    }
    expect(hex(new Hash("shake128").digest())).toBe(
      nodeCrypto.createHash("shake128", { outputLength: 16 }).digest("hex"),
    );
    expect(hex(new Hash("shake256").digest())).toBe(
      nodeCrypto.createHash("shake256", { outputLength: 32 }).digest("hex"),
    );
    expect(new Hash("sha256", 32).update(message)).toBe(true);
    const error = rejection(() => new Hash("sha256", 16));
    expect(error.code).toBe("ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH");
    expect(error.message).toBe(
      nodeErrorMessage(() => nodeCrypto.createHash("sha256", { outputLength: 16 })),
    );
  });

  it("digests in one shot", () => {
    expect(binding.oneShotDigest("sha1", 0, undefined, message, "hex", 0)).toBe(
      nodeCrypto.hash("sha1", message, "hex"),
    );
    expect(hex(binding.oneShotDigest("sha256", 0, undefined, "abc", "buffer", 0))).toBe(
      nodeCrypto.hash("sha256", "abc", "hex"),
    );
    expect(
      rejection(() => binding.oneShotDigest("foo", 0, undefined, message, "hex", 0)).message,
    ).toBe(nodeErrorMessage(() => nodeCrypto.hash("foo", message)));
  });
});

function nodeErrorMessage(run: () => unknown): string {
  return rejection(run).message;
}

describe("crypto binding HMAC", () => {
  it("matches the host's HMAC for every fixed-length digest and key size", () => {
    for (const name of binding.getHashes().filter(fixedLength)) {
      for (const key of [Buffer.alloc(0), Buffer.from("key"), Buffer.alloc(200, 7)]) {
        const hmac = new Hmac();
        hmac.init(name, key);
        hmac.update(message.subarray(0, 10));
        hmac.update(message.subarray(10));
        expect(hmac.digest("hex"), name).toBe(
          nodeCrypto.createHmac(name, key).update(message).digest("hex"),
        );
      }
    }
  });

  it("keys HMAC from a secret key handle and refuses unknown and XOF digests", () => {
    const key = new KeyObjectHandle();
    key.init(kKeyTypeSecret, Buffer.from("secret"));
    const hmac = new Hmac();
    hmac.init("sha256", key);
    hmac.update("data");
    expect(hmac.digest("base64")).toBe(
      nodeCrypto.createHmac("sha256", "secret").update("data").digest("base64"),
    );

    const unknown = rejection(() => new Hmac().init("foo", Buffer.from("k")));
    expect([unknown.name, unknown.code, unknown.message]).toEqual([
      "TypeError",
      "ERR_CRYPTO_INVALID_DIGEST",
      "Invalid digest: foo",
    ]);
    expect(rejection(() => new Hmac().init("shake128", Buffer.from("k"))).message).toBe(
      nodeErrorMessage(() => nodeCrypto.createHmac("shake128", "k")),
    );
  });
});

describe("crypto binding utilities", () => {
  it("compares in constant time with node's errors", () => {
    expect(binding.timingSafeEqual(Buffer.from("abc"), Buffer.from("abc"))).toBe(true);
    expect(binding.timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    const error = rejection(() => binding.timingSafeEqual(Buffer.from("a"), Buffer.from("ab")));
    expect([error.name, error.code]).toEqual(["RangeError", "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH"]);
  });

  it("fills random bytes in range", () => {
    const buffer = new Uint8Array(70000);
    expect(new RandomBytesJob(kCryptoJobSync, buffer, 10, 69980).run()).toEqual([undefined]);
    expect(buffer.subarray(0, 10).every((byte) => byte === 0)).toBe(true);
    expect(buffer.subarray(69990).every((byte) => byte === 0)).toBe(true);
    expect(buffer.subarray(10, 69990).some((byte) => byte !== 0)).toBe(true);
  });

  it("runs an async job to ondone", async () => {
    const buffer = new Uint8Array(32);
    const job = new RandomBytesJob(kCryptoJobAsync, buffer, 0, 32);
    const error = await new Promise<unknown>((resolve) => {
      job.ondone = resolve;
      expect(job.run()).toBeUndefined();
    });
    expect(error).toBeUndefined();
    expect(buffer.some((byte) => byte !== 0)).toBe(true);
  });
});

describe("crypto binding Argon2", () => {
  const { Argon2Job, kTypeArgon2d, kTypeArgon2i, kTypeArgon2id } = binding;
  const variants = [
    [kTypeArgon2d, "argon2d"],
    [kTypeArgon2i, "argon2i"],
    [kTypeArgon2id, "argon2id"],
  ] as const;

  interface Argon2Input {
    readonly message: Uint8Array;
    readonly nonce: Uint8Array;
    readonly parallelism: number;
    readonly tagLength: number;
    readonly memory: number;
    readonly passes: number;
    readonly secret?: Uint8Array;
  }

  /** The guest's tag, through the job as node's lib/internal/crypto/argon2.js runs it. */
  function guestTag(type: number, input: Argon2Input): Promise<Buffer> {
    const job = new Argon2Job(
      kCryptoJobAsync,
      input.message,
      input.nonce,
      input.parallelism,
      input.tagLength,
      input.memory,
      input.passes,
      input.secret ?? new Uint8Array(0),
      new Uint8Array(0),
      type,
    );
    return new Promise((resolve, reject) => {
      job.ondone = (error: unknown, tag: Uint8Array) =>
        error === undefined ? resolve(Buffer.from(tag)) : reject(error);
      expect(job.run()).toBeUndefined();
    });
  }

  it("derives the host's tag for each variant, with and without a secret", async () => {
    const base = {
      message: Buffer.from("correct horse battery staple"),
      nonce: Buffer.from("0123456789abcdef"),
      parallelism: 2,
      tagLength: 32,
      memory: 64,
      passes: 3,
    };
    for (const [type, name] of variants) {
      for (const input of [base, { ...base, secret: Buffer.from("pepper") }]) {
        expect(hex(await guestTag(type, input))).toBe(hex(nodeCrypto.argon2Sync(name, input)));
      }
    }
  });

  it("verifies a password hash the host made, and the host verifies one the guest made", async () => {
    const { hashPassword, verifyPassword } = await import("../../auth/src/password-hash.js");
    const password = "correct horse battery staple";
    // `$argon2id$v=19$m=<memory>,t=<passes>,p=<parallelism>$<salt>$<tag>`, unpadded base64.
    const native = (await hashPassword(password)).split("$");
    const [memory, passes, parallelism] = native[3]!
      .split(",")
      .map((pair) => Number(pair.slice(2)));
    const cost = { memory: memory!, passes: passes!, parallelism: parallelism! };
    const expected = Buffer.from(native[5]!, "base64");
    const derived = await guestTag(kTypeArgon2id, {
      message: Buffer.from(password),
      nonce: Buffer.from(native[4]!, "base64"),
      tagLength: expected.length,
      ...cost,
    });
    expect(hex(derived)).toBe(hex(expected));

    const unpadded = (bytes: Uint8Array) =>
      Buffer.from(bytes).toString("base64").replace(/=+$/u, "");
    const salt = Buffer.from("guest-made salt!");
    const tag = await guestTag(kTypeArgon2id, {
      message: Buffer.from(password),
      nonce: salt,
      tagLength: 32,
      ...cost,
    });
    const guestHash = [...native.slice(0, 4), unpadded(salt), unpadded(tag)].join("$");
    expect(await verifyPassword({ hash: guestHash, password })).toBe(true);
    expect(await verifyPassword({ hash: guestHash, password: "wrong" })).toBe(false);
  });

  it("refuses the synchronous job and associated data", async () => {
    const job = (mode: number, associatedData: Uint8Array) =>
      new Argon2Job(
        mode,
        Buffer.from("m"),
        Buffer.alloc(16),
        1,
        32,
        64,
        1,
        new Uint8Array(0),
        associatedData,
        kTypeArgon2id,
      );
    expect(job(kCryptoJobSync, new Uint8Array(0)).run()[0].params.subject).toBe(
      "crypto.argon2Sync",
    );
    const withData = job(kCryptoJobAsync, Buffer.from("ad"));
    const error = await new Promise<any>((resolve) => {
      withData.ondone = resolve;
      withData.run();
    });
    expect([error.code, error.params.subject]).toEqual([
      "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      "crypto.argon2 associatedData",
    ]);
  });
});

describe("crypto binding unavailable surface", () => {
  it("refuses members no Karst run reaches with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE member-unavailable", () => {
    for (const [run, subject] of [
      [() => new (binding.createCryptoKeyClass((base: any) => base))(), "crypto CryptoKey"],
      [() => new Hash("shake128", 16, -1, undefined, Buffer.from("f")), "crypto cSHAKE"],
      [
        () => new KeyObjectHandle().init(kKeyTypePrivate, Buffer.alloc(32)),
        "crypto asymmetric keys",
      ],
      [() => new binding.RandomPrimeJob(), "crypto prime generation"],
      [() => binding.getCiphers(), "crypto.getCiphers"],
      [() => binding.getMacs(), "crypto.getMacs"],
    ] as const) {
      expect(refusal(run)).toEqual(["KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE", subject]);
    }
  });
});

describe("crypto binding key object slots", () => {
  it("keeps a KeyObject's handle and reports its type as Node's native base class does", () => {
    const KeyObject = binding.createNativeKeyObjectClass((base: any) => class extends base {});
    const handle = new KeyObjectHandle();
    handle.init(kKeyTypeSecret, Buffer.from("secret"));
    const key = new KeyObject(handle);
    expect(binding.isKeyObject(key)).toBe(true);
    expect(binding.isKeyObject({})).toBe(false);
    expect(binding.getKeyObjectSlots(key)).toEqual([kKeyTypeSecret, handle]);
    expect(rejection(() => binding.getKeyObjectSlots({})).code).toBe("ERR_INVALID_THIS");
  });

  it("fills a byte range from the CSPRNG", () => {
    const buffer = new Uint8Array(64);
    binding.randomFillSync(buffer.buffer, 8, 48);
    expect(buffer.subarray(0, 8).every((byte) => byte === 0)).toBe(true);
    expect(buffer.subarray(56).every((byte) => byte === 0)).toBe(true);
    expect(buffer.subarray(8, 56).some((byte) => byte !== 0)).toBe(true);
  });
});
