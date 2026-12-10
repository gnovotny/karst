/**
 * Evidence that the two crypto bindings are one surface: the browser binding (`@noble/*`) and the
 * Node binding (`node:crypto`) agree with each other, with `node:crypto` called directly, and
 * with the published NIST, RFC 4231 and RFC 8032 vectors.
 */
import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import * as browserBinding from "../src/browser.js";
import type { CryptoSurface } from "../src/contract.js";
import * as nodeBinding from "../src/node.js";

// Both bindings are checked against the one contract here, at compile time.
const browser: CryptoSurface = browserBinding;
const node: CryptoSurface = nodeBinding;
const BINDINGS: readonly (readonly [string, CryptoSurface])[] = [
  ["browser", browser],
  ["node", node],
];

function fromHex(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, "hex"));
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/** Deterministic bytes — a fixed seed keeps a failure reproducible. */
function bytes(length: number, seed: number): Uint8Array {
  let state = seed >>> 0 || 1;
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    out[i] = state & 0xff;
  }
  return out;
}

const SHA256_VECTORS = [
  ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
] as const;

const SHA384_VECTORS = [
  [
    "",
    "38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b",
  ],
  [
    "abc",
    "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
  ],
] as const;

const SHA512_VECTORS = [
  [
    "",
    "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e",
  ],
  [
    "abc",
    "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
  ],
] as const;

const AA_131 = "aa".repeat(131);
/** RFC 4231 §4 test cases 1-4, 6 and 7 (case 5 is a truncated output): key, data, HMAC-SHA-256. */
const HMAC_VECTORS = [
  [
    "0b".repeat(20),
    Buffer.from("Hi There").toString("hex"),
    "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
  ],
  [
    Buffer.from("Jefe").toString("hex"),
    Buffer.from("what do ya want for nothing?").toString("hex"),
    "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
  ],
  [
    "aa".repeat(20),
    "dd".repeat(50),
    "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe",
  ],
  [
    "0102030405060708090a0b0c0d0e0f10111213141516171819",
    "cd".repeat(50),
    "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b",
  ],
  [
    AA_131,
    Buffer.from("Test Using Larger Than Block-Size Key - Hash Key First").toString("hex"),
    "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54",
  ],
  [
    AA_131,
    Buffer.from(
      "This is a test using a larger than block-size key and a larger than block-size data. " +
        "The key needs to be hashed before being used by the HMAC algorithm.",
    ).toString("hex"),
    "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2",
  ],
] as const;

/** RFC 8032 §7.1 tests 1-3: secret key (seed), public key, message, signature. */
const ED25519_VECTORS = [
  [
    "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
    "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    "",
    "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
  ],
  [
    "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
    "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
    "72",
    "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
  ],
  [
    "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
    "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
    "af82",
    "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
  ],
] as const;

/** Inputs both bindings and `node:crypto` must hash alike, including multi-block and non-ASCII. */
/** draft-irtf-cfrg-xchacha-03 Appendix A.3.1: key, nonce, AAD, plaintext, ciphertext followed by the tag. */
const XCHACHA_VECTOR = [
  "808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f",
  "404142434445464748494a4b4c4d4e4f5051525354555657",
  "50515253c0c1c2c3c4c5c6c7",
  "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
  "bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb731c7f1b0b4aa6440bf3a82f4eda7e39" +
    "ae64c6708c54c216cb96b72e1213b4522f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff9" +
    "21f9664c97637da9768812f615c68b13b52e" +
    "c0875924c1c7987947deafd8780acf49",
] as const;

const CORPUS: readonly (Uint8Array | string)[] = [
  new Uint8Array(0),
  "",
  "a",
  "abc",
  "héllo wörld ✓ 𝄞",
  "\ud800 lone surrogate",
  bytes(55, 1),
  bytes(56, 2),
  bytes(64, 3),
  bytes(65, 4),
  bytes(127, 5),
  bytes(128, 6),
  bytes(1000, 7),
  bytes(70_000, 8),
];

describe("both crypto bindings are one surface", () => {
  it("reports the binding each entry resolves to", () => {
    expect(browserBinding.HASH_BINDING).toBe("browser");
    expect(nodeBinding.HASH_BINDING).toBe("node");
  });

  for (const [name, crypto] of BINDINGS) {
    describe(name, () => {
      it("matches the NIST SHA-256 vectors, as bytes and hex, for string and bytes input", () => {
        for (const [message, digest] of SHA256_VECTORS) {
          expect(crypto.sha256Hex(message)).toBe(digest);
          expect(crypto.sha256Hex(Buffer.from(message))).toBe(digest);
          expect(hex(crypto.sha256(message))).toBe(digest);
          expect(crypto.sha256(message).constructor).toBe(Uint8Array);
        }
      });

      it("matches the NIST SHA-384 vectors as SRI values", () => {
        for (const [message, digest] of SHA384_VECTORS) {
          const sri = `sha384-${Buffer.from(digest, "hex").toString("base64")}`;
          expect(crypto.sha384Sri(message)).toBe(sri);
          expect(crypto.sha384Sri(new TextEncoder().encode(message))).toBe(sri);
        }
      });

      it("matches the NIST SHA-512 vectors as integrity values", () => {
        for (const [message, digest] of SHA512_VECTORS) {
          const integrity = `sha512-${Buffer.from(digest, "hex").toString("base64")}`;
          expect(crypto.sha512Integrity(message)).toBe(integrity);
          expect(crypto.sha512Integrity(new TextEncoder().encode(message))).toBe(integrity);
        }
      });

      it("matches the RFC 4231 HMAC-SHA256 vectors", () => {
        for (const [key, data, mac] of HMAC_VECTORS) {
          expect(hex(crypto.hmacSha256(fromHex(key), fromHex(data)))).toBe(mac);
        }
        expect(hex(crypto.hmacSha256("Jefe", "what do ya want for nothing?"))).toBe(
          HMAC_VECTORS[1][2],
        );
        expect(crypto.hmacSha256("k", "d").constructor).toBe(Uint8Array);
      });

      it("hashes every corpus input as node:crypto does", () => {
        for (const input of CORPUS) {
          expect(crypto.sha256Hex(input)).toBe(createHash("sha256").update(input).digest("hex"));
          expect(crypto.sha384Sri(input)).toBe(
            `sha384-${createHash("sha384").update(input).digest("base64")}`,
          );
          expect(crypto.sha512Integrity(input)).toBe(
            `sha512-${createHash("sha512").update(input).digest("base64")}`,
          );
          expect(hex(crypto.hmacSha256(input, input))).toBe(
            createHmac("sha256", input).update(input).digest("hex"),
          );
          expect(hex(crypto.hmacSha256("", input))).toBe(
            createHmac("sha256", "").update(input).digest("hex"),
          );
        }
      });

      it("streams SHA-256 as node:crypto hashes the whole input, across update splits and init", () => {
        const stream = crypto.createSha256Stream();
        for (const input of CORPUS) {
          const whole = typeof input === "string" ? new TextEncoder().encode(input) : input;
          for (const step of [1, 63, 64, 1000, 70_000]) {
            stream.init();
            for (let at = 0; at < whole.length; at += step)
              stream.update(whole.subarray(at, at + step));
            expect(stream.digest()).toBe(createHash("sha256").update(whole).digest("hex"));
          }
        }
        // `init` discards a partial digest.
        stream.init();
        stream.update(bytes(10, 12));
        stream.init();
        stream.update(fromHex(""));
        expect(stream.digest()).toBe(SHA256_VECTORS[0][1]);
      });

      it("hashes a string as its UTF-8 bytes", () => {
        for (const input of CORPUS) {
          if (typeof input !== "string") continue;
          const utf8 = new TextEncoder().encode(input);
          expect(crypto.sha256(input)).toEqual(crypto.sha256(utf8));
          expect(crypto.hmacSha256(input, input)).toEqual(crypto.hmacSha256(utf8, utf8));
        }
      });

      it("compares in constant time, false on any length or content difference", () => {
        const a = bytes(32, 9);
        expect(crypto.constantTimeEqual(a, a.slice())).toBe(true);
        expect(crypto.constantTimeEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true);
        expect(crypto.constantTimeEqual(a, a.subarray(0, 31))).toBe(false);
        expect(crypto.constantTimeEqual(a.subarray(0, 31), a)).toBe(false);
        expect(crypto.constantTimeEqual(new Uint8Array(0), a)).toBe(false);
        for (const at of [0, 15, 31]) {
          const b = a.slice();
          b[at]! ^= 1;
          expect(crypto.constantTimeEqual(a, b)).toBe(false);
        }
      });

      it("makes random tokens of the requested length and encoding", () => {
        for (const count of [0, 1, 2, 3, 16, 32, 65_536, 65_537, 200_000]) {
          const hexToken = crypto.randomToken(count, "hex");
          expect(hexToken).toMatch(/^[0-9a-f]*$/);
          expect(hexToken.length).toBe(count * 2);
          const urlToken = crypto.randomToken(count, "base64url");
          expect(urlToken).toMatch(/^[A-Za-z0-9_-]*$/);
          expect(Buffer.from(urlToken, "base64url").length).toBe(count);
          expect(urlToken).toBe(Buffer.from(urlToken, "base64url").toString("base64url"));
        }
        // Past one getRandomValues call, the tail is filled too.
        expect(crypto.randomToken(200_000, "hex").slice(-64)).not.toBe("0".repeat(64));
        expect(crypto.randomToken(32, "hex")).not.toBe(crypto.randomToken(32, "hex"));
        expect(() => crypto.randomToken(-1, "hex")).toThrow(RangeError);
        expect(() => crypto.randomToken(1.5, "hex")).toThrow(RangeError);
        expect(() => crypto.randomToken(4, "base64" as "hex")).toThrow(TypeError);
      });

      it("matches the RFC 8032 ed25519 vectors 1-3", () => {
        for (const [secret, pub, message, signature] of ED25519_VECTORS) {
          expect(hex(crypto.ed25519Sign(fromHex(secret), fromHex(message)))).toBe(signature);
          expect(crypto.ed25519Verify(fromHex(pub), fromHex(message), fromHex(signature))).toBe(
            true,
          );
          expect(hex(crypto.ed25519PublicKey(fromHex(secret)))).toBe(pub);
          expect(crypto.ed25519PublicKey(fromHex(secret)).constructor).toBe(Uint8Array);
          expect(crypto.ed25519Sign(fromHex(secret), fromHex(message)).constructor).toBe(
            Uint8Array,
          );
        }
      });

      it("refuses wrong signatures, and malformed keys and signatures, with false", () => {
        const [, pubHex, messageHex, signatureHex] = ED25519_VECTORS[1];
        const pub = fromHex(pubHex);
        const message = fromHex(messageHex);
        const signature = fromHex(signatureHex);
        expect(crypto.ed25519Verify(pub, fromHex("73"), signature)).toBe(false);
        const flipped = signature.slice();
        flipped[0]! ^= 1;
        expect(crypto.ed25519Verify(pub, message, flipped)).toBe(false);
        expect(crypto.ed25519Verify(pub, message, signature.subarray(0, 63))).toBe(false);
        expect(crypto.ed25519Verify(pub, message, new Uint8Array(65))).toBe(false);
        expect(crypto.ed25519Verify(pub.subarray(0, 31), message, signature)).toBe(false);
        expect(crypto.ed25519Verify(new Uint8Array(33), message, signature)).toBe(false);
        // y = 2^255 - 1 is not a canonical field element: not a point encoding.
        expect(crypto.ed25519Verify(fromHex("ff".repeat(31) + "7f"), message, signature)).toBe(
          false,
        );
        // S >= L (the group order) is a non-canonical scalar.
        const highS = signature.slice();
        highS.set(fromHex("ff".repeat(31) + "1f"), 32);
        expect(crypto.ed25519Verify(pub, message, highS)).toBe(false);
        expect(() => crypto.ed25519Sign(new Uint8Array(31), message)).toThrow(RangeError);
        expect(() => crypto.ed25519PublicKey(new Uint8Array(33))).toThrow(RangeError);
      });

      it("generates raw key pairs that sign and verify", () => {
        const { secretKey, publicKey } = crypto.ed25519Generate();
        expect(secretKey.length).toBe(32);
        expect(publicKey.length).toBe(32);
        expect(crypto.ed25519PublicKey(secretKey)).toEqual(publicKey);
        expect(crypto.ed25519Generate().secretKey).not.toEqual(secretKey);
        const signature = crypto.ed25519Sign(secretKey, "activation");
        expect(signature.length).toBe(64);
        expect(crypto.ed25519Verify(publicKey, "activation", signature)).toBe(true);
        expect(
          crypto.ed25519Verify(publicKey, new TextEncoder().encode("activation"), signature),
        ).toBe(true);
        expect(crypto.ed25519Verify(publicKey, "activation!", signature)).toBe(false);
      });

      it("writes keys as ed25519:<base64url> and parses back only that spelling", () => {
        for (const [secret, pub] of ED25519_VECTORS) {
          for (const key of [fromHex(secret), fromHex(pub)]) {
            const text = crypto.formatEd25519Key(key);
            expect(text).toBe(`ed25519:${Buffer.from(key).toString("base64url")}`);
            expect(text.length).toBe(8 + 43);
            expect(crypto.parseEd25519Key(text)).toEqual(key);
          }
        }
        const text = crypto.formatEd25519Key(fromHex(ED25519_VECTORS[0][1]));
        const body = text.slice("ed25519:".length);
        const lastValue =
          "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".indexOf(body.at(-1)!);
        const refused = [
          `${text}=`,
          text.slice(0, -1),
          `${text}A`,
          `Ed25519:${body}`,
          `ed25519-spki:${body}`,
          `x25519:${body}`,
          ` ${text}`,
          `${text.slice(0, -2)}+${body.at(-1)}`,
          `${text.slice(0, -2)}/${body.at(-1)}`,
          // The same 32 bytes with a nonzero unused low bit in the last character.
          `${text.slice(0, -1)}${"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[lastValue | 1]}`,
          `ed25519:${Buffer.from(fromHex(ED25519_VECTORS[0][1])).toString("base64")}`,
          "ed25519:",
          "",
        ];
        for (const spelling of refused) {
          expect(() => crypto.parseEd25519Key(spelling), spelling).toThrow(RangeError);
          // The text form also holds secret seeds: a refusal never echoes the input.
          try {
            crypto.parseEd25519Key(spelling);
          } catch (error) {
            if (body.length > 0) expect((error as Error).message).not.toContain(body.slice(0, 20));
          }
        }
        expect(() => crypto.formatEd25519Key(new Uint8Array(31))).toThrow(RangeError);
        expect(() => crypto.formatEd25519Key(new Uint8Array(64))).toThrow(RangeError);
      });

      it("matches the draft-irtf-cfrg-xchacha A.3.1 XChaCha20-Poly1305 vector", () => {
        const [key, nonce, aad, plaintext, sealed] = XCHACHA_VECTOR;
        expect(
          hex(crypto.xchacha20poly1305Seal(fromHex(key), fromHex(nonce), plaintext, fromHex(aad))),
        ).toBe(sealed);
        expect(
          new TextDecoder().decode(
            crypto.xchacha20poly1305Open(
              fromHex(key),
              fromHex(nonce),
              fromHex(sealed),
              fromHex(aad),
            ),
          ),
        ).toBe(plaintext);
      });

      it("refuses to open with a changed message, tag, AAD, key or nonce", () => {
        const [key, nonce, aad, plaintext, sealedHex] = XCHACHA_VECTOR;
        const sealed = fromHex(sealedHex);
        const flipped = (bytes: Uint8Array, at: number) => {
          const copy = bytes.slice();
          copy[at]! ^= 1;
          return copy;
        };
        const open = (k: Uint8Array, n: Uint8Array, s: Uint8Array, a?: Uint8Array) => () =>
          crypto.xchacha20poly1305Open(k, n, s, a);
        expect(open(fromHex(key), fromHex(nonce), flipped(sealed, 0), fromHex(aad))).toThrow();
        expect(
          open(fromHex(key), fromHex(nonce), flipped(sealed, sealed.length - 1), fromHex(aad)),
        ).toThrow();
        expect(open(fromHex(key), fromHex(nonce), sealed, flipped(fromHex(aad), 0))).toThrow();
        expect(open(fromHex(key), fromHex(nonce), sealed)).toThrow();
        expect(open(flipped(fromHex(key), 0), fromHex(nonce), sealed, fromHex(aad))).toThrow();
        expect(open(fromHex(key), flipped(fromHex(nonce), 23), sealed, fromHex(aad))).toThrow();
        expect(open(fromHex(key), fromHex(nonce), sealed.subarray(0, 15), fromHex(aad))).toThrow();
        expect(() =>
          crypto.xchacha20poly1305Seal(new Uint8Array(31), fromHex(nonce), plaintext),
        ).toThrow();
        expect(() =>
          crypto.xchacha20poly1305Seal(fromHex(key), new Uint8Array(12), plaintext),
        ).toThrow();
      });
    });
  }

  it("seals identically and opens the other binding's seal", () => {
    const key = bytes(32, 21);
    const nonce = bytes(24, 22);
    for (const plaintext of [new Uint8Array(0), bytes(1, 23), bytes(64, 24), bytes(4097, 25)]) {
      const sealed = browser.xchacha20poly1305Seal(key, nonce, plaintext, "aad");
      expect(node.xchacha20poly1305Seal(key, nonce, plaintext, "aad")).toEqual(sealed);
      expect(node.xchacha20poly1305Open(key, nonce, sealed, "aad")).toEqual(plaintext);
      expect(
        browser.xchacha20poly1305Open(
          key,
          nonce,
          node.xchacha20poly1305Seal(key, nonce, plaintext),
        ),
      ).toEqual(plaintext);
    }
  });

  it("agrees across bindings on every corpus input", () => {
    for (const input of CORPUS) {
      expect(browser.sha256(input)).toEqual(node.sha256(input));
      expect(browser.sha256Hex(input)).toBe(node.sha256Hex(input));
      expect(browser.sha384Sri(input)).toBe(node.sha384Sri(input));
      expect(browser.sha512Integrity(input)).toBe(node.sha512Integrity(input));
      const whole = typeof input === "string" ? new TextEncoder().encode(input) : input;
      const [browserStream, nodeStream] = [browser.createSha256Stream(), node.createSha256Stream()];
      browserStream.init();
      nodeStream.init();
      for (let at = 0; at < whole.length; at += 777) {
        browserStream.update(whole.subarray(at, at + 777));
        nodeStream.update(whole.subarray(at, at + 777));
      }
      expect(browserStream.digest()).toBe(nodeStream.digest());
      expect(browser.hmacSha256(input, "key")).toEqual(node.hmacSha256(input, "key"));
    }
  });

  it("verifies a signature made by the other binding, both directions", () => {
    for (const [signer, verifier] of [
      [browser, node],
      [node, browser],
    ] as const) {
      const { secretKey, publicKey } = signer.ed25519Generate();
      const message = bytes(300, 11);
      const signature = signer.ed25519Sign(secretKey, message);
      expect(verifier.ed25519Sign(secretKey, message)).toEqual(signature);
      expect(verifier.ed25519Verify(publicKey, message, signature)).toBe(true);
      expect(verifier.ed25519PublicKey(secretKey)).toEqual(publicKey);
      expect(verifier.parseEd25519Key(signer.formatEd25519Key(publicKey))).toEqual(publicKey);
    }
  });
});
