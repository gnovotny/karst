/**
 * Evidence that `acquireBlake3_256` is digest-identical on node (`hash-wasm`)
 * and in the browser (JS). BLAKE3 is a 1024-byte tree hash; the corpus walks
 * every chunk and subtree boundary rather than sampling around one.
 */
import { describe, expect, it } from "vitest";
import { blake3 as nobleBlake3 } from "@noble/hashes/blake3.js";
import { createBLAKE3 } from "hash-wasm";

import {
  CANONICAL_DIGEST_BYTES,
  CANONICAL_DIGEST_HEX_LENGTH,
  canonicalDigestBytes,
  canonicalDigestFromBytes,
  canonicalIdDigest,
  createSha256Stream,
  encodeCanonicalDigest,
  formatCanonicalId,
  hashCanonical,
  hashCanonicalId,
  isCanonicalId,
  jsBlake3Hasher,
  parseCanonicalId,
  blake3_256,
  sha256,
  type CanonicalDigest,
} from "../src/node.js";
import {
  acquireBlake3_256 as acquireBrowser,
  acquireCanonicalHasher as acquireCanonicalBrowser,
  canonicalDigestInto as browserCanonicalDigestInto,
  HASH_BINDING as BROWSER_BINDING,
} from "../src/browser.js";
import {
  acquireBlake3_256 as acquireNode,
  acquireCanonicalHasher as acquireCanonicalNode,
  canonicalDigestInto as nodeCanonicalDigestInto,
  canonicalHashAccelerated,
  HASH_BINDING as NODE_BINDING,
} from "../src/node.js";
import {
  blake3_256 as jsBlake3_256,
  canonicalChunkDigestInto,
  canonicalDigestInto as jsCanonicalDigestInto,
  hashCanonical as jsHashCanonical,
  jsCanonicalHasher,
} from "../src/js-primitives.js";

const CHUNK = 1024;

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

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Every length at which BLAKE3's tree shape changes, plus the payload sizes a
 * merkle walk over NF nodes actually produces (a kind string, a few atoms, and
 * zero or more 32-byte child digests).
 */
const BOUNDARY_LENGTHS: readonly number[] = Object.freeze([
  0,
  1,
  2,
  31,
  32,
  33,
  63,
  64,
  65,
  127,
  128,
  129,
  CHUNK - 1,
  CHUNK,
  CHUNK + 1,
  2 * CHUNK - 1,
  2 * CHUNK,
  2 * CHUNK + 1,
  3 * CHUNK,
  4 * CHUNK - 1,
  4 * CHUNK,
  4 * CHUNK + 1,
  8 * CHUNK - 1,
  8 * CHUNK,
  8 * CHUNK + 1,
  16 * CHUNK - 1,
  16 * CHUNK,
  16 * CHUNK + 1,
  32 * CHUNK - 1,
  32 * CHUNK,
  32 * CHUNK + 1,
  // NF merkle payload sizes: kind + atoms + n * 32-byte child digests.
  16,
  20,
  48,
  52,
  80,
  84,
  112,
  144,
  176,
  // The Node binding's JS / hash-wasm one-shot crossover.
  255,
  256,
  257,
]);

describe("the two BLAKE3 bindings are one hash", () => {
  it("agrees with hash-wasm at every chunk and subtree boundary", async () => {
    const wasm = await createBLAKE3(256);
    const js = jsBlake3Hasher();
    const disagreements: string[] = [];
    for (const length of BOUNDARY_LENGTHS) {
      const payload = bytes(length, length + 7);
      wasm.init();
      wasm.update(payload);
      const expected = hex(wasm.digest("binary") as Uint8Array);
      js.init();
      js.update(payload);
      const actual = hex(js.digest("binary"));
      if (actual !== expected) {
        disagreements.push(`len=${length} wasm=${expected} js=${actual}`);
      }
    }
    expect(disagreements).toEqual([]);
  });

  it("agrees over a pseudo-random corpus spanning the merkle payload range", async () => {
    const wasm = await createBLAKE3(256);
    const js = jsBlake3Hasher();
    const disagreements: string[] = [];
    for (let i = 0; i < 512; i++) {
      const payload = bytes((i * 37) % 5000, i + 1);
      wasm.init();
      wasm.update(payload);
      const expected = hex(wasm.digest("binary") as Uint8Array);
      js.init();
      js.update(payload);
      if (hex(js.digest("binary")) !== expected) disagreements.push(`case ${i}`);
    }
    expect(disagreements).toEqual([]);
  });

  it("agrees when the WASM binding streams and the JS one does not", async () => {
    // The mirror of the case below. Asserting only JS-multi against wasm-single
    // leaves a wasm streaming bug free to hide, which a panel pointed out.
    const wasm = await createBLAKE3(256);
    const whole = bytes(2 * CHUNK + 7, 1234);
    wasm.init();
    for (let offset = 0; offset < whole.length; offset += 257) {
      wasm.update(whole.subarray(offset, Math.min(offset + 257, whole.length)));
    }
    const streamed = hex(wasm.digest("binary") as Uint8Array);
    expect(streamed).toBe(hex(blake3_256(whole)));
  });

  it("agrees when the same bytes arrive as several updates", async () => {
    const wasm = await createBLAKE3(256);
    const js = jsBlake3Hasher();
    const whole = bytes(3 * CHUNK + 17, 99);
    wasm.init();
    wasm.update(whole);
    const expected = hex(wasm.digest("binary") as Uint8Array);

    js.init();
    for (let offset = 0; offset < whole.length; offset += 331) {
      js.update(whole.subarray(offset, Math.min(offset + 331, whole.length)));
    }
    expect(hex(js.digest("binary"))).toBe(expected);
  });

  it("resolves a hasher on both entries, and they mint the same digest", async () => {
    expect(NODE_BINDING).toBe("node");
    expect(BROWSER_BINDING).toBe("browser");
    const payload = bytes(2 * CHUNK + 3, 4242);
    const node = await acquireNode();
    const browser = await acquireBrowser();
    node.init();
    node.update(payload);
    browser.init();
    browser.update(payload);
    expect(hex(browser.digest("binary"))).toBe(hex(node.digest("binary")));
  });

  it("re-`init()` discards partial state, so one instance serves a whole walk", async () => {
    const js = jsBlake3Hasher();
    const payload = bytes(200, 5);
    js.init();
    js.update(bytes(64, 6));
    // Abandon that walk mid-way and start another on the same instance.
    js.init();
    js.update(payload);
    const reused = hex(js.digest("binary"));
    expect(reused).toBe(hex(blake3_256(payload)));
  });

  it("rejects unsupported digest encodings in both bindings", async () => {
    const node = await acquireNode();
    const browser = await acquireBrowser();
    node.init();
    browser.init();
    expect(() => node.digest("hex" as "binary")).toThrow(TypeError);
    expect(() => browser.digest("hex" as "binary")).toThrow(TypeError);
  });
});

describe("the synchronous primitives", () => {
  it("blake3_256 matches the incremental hasher", () => {
    for (const length of [0, 1, CHUNK, CHUNK + 1, 4 * CHUNK]) {
      const payload = bytes(length, length + 11);
      const js = jsBlake3Hasher();
      js.init();
      js.update(payload);
      expect(hex(blake3_256(payload))).toBe(hex(js.digest("binary")));
    }
  });

  it("sha256 matches the streaming digest, in lowercase hex", () => {
    const payload = bytes(5000, 21);
    const stream = createSha256Stream();
    stream.init();
    for (let offset = 0; offset < payload.length; offset += 512) {
      stream.update(payload.subarray(offset, offset + 512));
    }
    const streamed = stream.digest();
    expect(streamed).toBe(hex(sha256(payload)));
    expect(streamed).toMatch(/^[0-9a-f]{64}$/);
  });

  it("sha256 matches the published NIST vector for the empty input", () => {
    expect(hex(sha256(new Uint8Array(0)))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("blake3_256 matches the published BLAKE3 vector for the empty input", () => {
    expect(hex(blake3_256(new Uint8Array(0)))).toBe(
      "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262",
    );
  });
});

describe("canonical Karst identity", () => {
  it("owns one 128-bit digest width and lowercase textual spelling", () => {
    expect(CANONICAL_DIGEST_BYTES).toBe(16);
    expect(CANONICAL_DIGEST_HEX_LENGTH).toBe(32);
    expect(encodeCanonicalDigest(hashCanonical(new Uint8Array(0)))).toBe(
      "af1349b9f5f9a1a6a0404dea36dcc949",
    );
  });

  it("preserves every byte value in the canonical digest spelling", () => {
    for (let first = 0; first < 256; first += CANONICAL_DIGEST_BYTES) {
      const value = Uint8Array.from(
        { length: CANONICAL_DIGEST_BYTES },
        (_, index) => first + index,
      );
      expect(encodeCanonicalDigest(canonicalDigestFromBytes(value))).toBe(hex(value));
    }
  });

  it("formats, parses, and decodes any explicit identity-domain prefix", () => {
    const payload = bytes(128, 19);
    const digest = hashCanonical(payload);
    const projectId = formatCanonicalId("prj_", digest);
    expect(parseCanonicalId("prj_", projectId)).toBe(projectId);
    expect(encodeCanonicalDigest(canonicalIdDigest("prj_", projectId))).toBe(
      encodeCanonicalDigest(digest),
    );
    expect(hashCanonicalId("prj_", payload)).toBe(projectId);
  });

  it("formats a prefix supplied by the content-id domain", () => {
    const contentId = hashCanonicalId("b3:", bytes(17, 3));
    expect(contentId).toMatch(/^b3:[0-9a-f]{32}$/);
    expect(isCanonicalId("b3:", contentId)).toBe(true);
    expect(isCanonicalId("prj_", contentId)).toBe(false);
  });

  it("refuses wrong widths, uppercase hex, wrong prefixes, and empty prefixes", () => {
    expect(() => canonicalDigestFromBytes(new Uint8Array(15))).toThrow(RangeError);
    expect(() => parseCanonicalId("b3:", `b3:${"0".repeat(31)}`)).toThrow(TypeError);
    expect(() => parseCanonicalId("b3:", `b3:${"A".repeat(32)}`)).toThrow(TypeError);
    expect(() => parseCanonicalId("b3:", `prj_${"0".repeat(32)}`)).toThrow(TypeError);
    expect(() => formatCanonicalId("", canonicalDigestFromBytes(new Uint8Array(16)))).toThrow(
      TypeError,
    );
  });

  it("owns digest inputs and returns copies for binary framing", () => {
    const source = new Uint8Array(16).fill(0xab);
    const owned = canonicalDigestFromBytes(source);
    source[0] = 0;
    expect(encodeCanonicalDigest(owned)).toBe("ab".repeat(16));

    const exposed = canonicalDigestBytes(owned);
    exposed[0] = 0;
    expect(encodeCanonicalDigest(owned)).toBe("ab".repeat(16));

    const first = canonicalIdDigest("b3:", `b3:${"ab".repeat(16)}`);
    expect(first).not.toBe(canonicalIdDigest("b3:", `b3:${"ab".repeat(16)}`));
  });

  it("keeps Node WASM and browser JS canonical hashing identical at tree boundaries", async () => {
    const node = await acquireCanonicalNode();
    const browser = await acquireCanonicalBrowser();
    for (const length of BOUNDARY_LENGTHS) {
      const payload = bytes(length, length + 2112);
      node.init();
      node.update(payload);
      const nodeDigest = node.digest();
      browser.init();
      browser.update(payload);
      const browserDigest = browser.digest();
      expect(nodeDigest).toHaveLength(CANONICAL_DIGEST_BYTES);
      expect(encodeCanonicalDigest(browserDigest)).toBe(encodeCanonicalDigest(nodeDigest));
      expect(encodeCanonicalDigest(browserDigest)).toBe(
        encodeCanonicalDigest(hashCanonical(payload)),
      );
    }
  });

  it("keeps the accelerated one-shot Node digest identical to the JS primitive", async () => {
    expect(await canonicalHashAccelerated).toBe(true);
    const lengths = [
      ...BOUNDARY_LENGTHS,
      ...Array.from({ length: 256 }, (_, i) => (i * 37) % 5000),
    ];
    const results: CanonicalDigest[] = [];
    for (const [index, length] of lengths.entries()) {
      const payload = bytes(length, index + 4224);
      const digest = hashCanonical(payload);
      expect(encodeCanonicalDigest(digest)).toBe(encodeCanonicalDigest(jsHashCanonical(payload)));
      results.push(digest);
    }
    // Each result is owned, not a view later hashes overwrite.
    for (const [index, length] of lengths.entries()) {
      expect(encodeCanonicalDigest(results[index]!)).toBe(
        encodeCanonicalDigest(jsHashCanonical(bytes(length, index + 4224))),
      );
    }
    expect(hashCanonicalId("b3:", bytes(99, 1))).toBe(
      formatCanonicalId("b3:", jsHashCanonical(bytes(99, 1))),
    );
  });

  it("keeps canonical hashing identical across multiple updates", async () => {
    const payload = bytes(3 * CHUNK + 17, 2113);
    const node = await acquireCanonicalNode();
    const browser = await acquireCanonicalBrowser();
    node.init();
    browser.init();
    for (let offset = 0; offset < payload.length; offset += 331) {
      const part = payload.subarray(offset, Math.min(offset + 331, payload.length));
      node.update(part);
      browser.update(part);
    }
    const expected = encodeCanonicalDigest(hashCanonical(payload));
    expect(encodeCanonicalDigest(node.digest())).toBe(expected);
    expect(encodeCanonicalDigest(browser.digest())).toBe(expected);
  });

  it("reuses canonical hashers after init discards partial state", async () => {
    const payload = bytes(200, 2114);
    for (const hasher of [await acquireCanonicalNode(), await acquireCanonicalBrowser()]) {
      hasher.init();
      hasher.update(bytes(64, 2115));
      hasher.init();
      hasher.update(payload);
      expect(encodeCanonicalDigest(hasher.digest())).toBe(
        encodeCanonicalDigest(hashCanonical(payload)),
      );
    }
  });

  it("keeps the explicitly full BLAKE3 primitive at 256 bits", () => {
    expect(blake3_256(bytes(9, 4))).toHaveLength(32);
    expect(hashCanonical(bytes(9, 4))).toHaveLength(16);
  });
});

describe("the single-chunk canonical BLAKE3", () => {
  it("matches hash-wasm and @noble/hashes at every length of one chunk", async () => {
    const wasm = await createBLAKE3(128);
    const out = new Uint8Array(CANONICAL_DIGEST_BYTES + 3);
    const disagreements: string[] = [];
    for (let length = 0; length <= CHUNK; length++) {
      for (const seed of [1, 2, 3]) {
        const payload = bytes(length, length * 4 + seed);
        expect(canonicalChunkDigestInto(payload, out, 3)).toBe(true);
        wasm.init();
        wasm.update(payload);
        const expected = hex(wasm.digest("binary") as Uint8Array);
        const noble = hex(nobleBlake3(payload, { dkLen: CANONICAL_DIGEST_BYTES }));
        const actual = hex(out.subarray(3));
        if (actual !== expected || noble !== expected)
          disagreements.push(`len=${length} seed=${seed}`);
      }
    }
    expect(disagreements).toEqual([]);
  });

  it("hashes only the first `length` bytes and declines a payload past one chunk", () => {
    const buffer = bytes(CHUNK + 40, 77);
    const out = new Uint8Array(CANONICAL_DIGEST_BYTES);
    for (const length of [0, 1, 63, 64, 65, 200, CHUNK]) {
      expect(canonicalChunkDigestInto(buffer, out, 0, length)).toBe(true);
      expect(hex(out)).toBe(
        hex(nobleBlake3(buffer.subarray(0, length), { dkLen: CANONICAL_DIGEST_BYTES })),
      );
    }
    out.fill(0xee);
    expect(canonicalChunkDigestInto(buffer, out, 0)).toBe(false);
    expect(canonicalChunkDigestInto(buffer, out, 0, CHUNK + 1)).toBe(false);
    expect(hex(out)).toBe("ee".repeat(CANONICAL_DIGEST_BYTES));
  });

  it("writes the same digest as `hashCanonical` through both bindings, past one chunk too", async () => {
    expect(await canonicalHashAccelerated).toBe(true);
    const lengths = [
      ...BOUNDARY_LENGTHS,
      ...Array.from({ length: 64 }, (_, i) => (i * 211) % 5000),
    ];
    for (const [index, length] of lengths.entries()) {
      const buffer = bytes(length + 9, index + 9001);
      const expected = hex(
        nobleBlake3(buffer.subarray(0, length), { dkLen: CANONICAL_DIGEST_BYTES }),
      );
      for (const into of [nodeCanonicalDigestInto, browserCanonicalDigestInto]) {
        const out = new Uint8Array(CANONICAL_DIGEST_BYTES + 5);
        into(buffer, out, 5, length);
        expect(hex(out.subarray(5))).toBe(expected);
        into(buffer.subarray(0, length), out, 5);
        expect(hex(out.subarray(5))).toBe(expected);
      }
      expect(encodeCanonicalDigest(hashCanonical(buffer.subarray(0, length)))).toBe(expected);
      expect(encodeCanonicalDigest(jsHashCanonical(buffer.subarray(0, length)))).toBe(expected);
    }
  });
});

describe("canonical hash inputs are checked at the exported boundary", () => {
  it("hashCanonical refuses anything but unsigned bytes and reads the length from the slot", () => {
    const bytesIn = bytes(40, 5);
    const expected = hex(nobleBlake3(bytesIn, { dkLen: CANONICAL_DIGEST_BYTES }));
    for (const hash of [hashCanonical, jsHashCanonical]) {
      for (const bad of [
        new Uint16Array(20),
        new Int8Array(40),
        new Float64Array(5),
        Array.from(bytesIn),
        new DataView(bytesIn.buffer),
        { length: 40 },
      ]) {
        expect(() => hash(bad as unknown as Uint8Array)).toThrow(TypeError);
      }
      // A lying `length` either hashes the slot's bytes or is refused; it never shortens the input.
      class ShortLength extends Uint8Array {
        override get length() {
          return 8;
        }
      }
      class LongLength extends Uint8Array {
        override get length() {
          return 400;
        }
      }
      const short = new ShortLength(40);
      short.set(bytesIn);
      expect(() => hash(short)).toThrow(RangeError);
      const long = new LongLength(40);
      long.set(bytesIn);
      expect(encodeCanonicalDigest(hash(long))).toBe(expected);
      expect(encodeCanonicalDigest(hash(Buffer.from(bytesIn)))).toBe(expected);
      expect(
        encodeCanonicalDigest(hash(new Uint8ClampedArray(bytesIn) as unknown as Uint8Array)),
      ).toBe(expected);
    }
  });

  it("canonicalDigestInto refuses a length past the payload or an offset past the output", () => {
    const payload = bytes(30, 6);
    for (const into of [nodeCanonicalDigestInto, browserCanonicalDigestInto]) {
      const out = new Uint8Array(CANONICAL_DIGEST_BYTES + 2);
      expect(() => into(payload, out, 0, 31)).toThrow(RangeError);
      expect(() => into(payload, out, 0, -1)).toThrow(RangeError);
      expect(() => into(payload, out, 0, 1.5)).toThrow(RangeError);
      expect(() => into(payload, out, 3)).toThrow(RangeError);
      expect(() => into(payload, out, -1)).toThrow(RangeError);
      expect(() => into(bytes(CHUNK + 5, 7), out, 3)).toThrow(RangeError);
      into(payload, out, 2, 30);
      expect(hex(out.subarray(2))).toBe(
        hex(nobleBlake3(payload, { dkLen: CANONICAL_DIGEST_BYTES })),
      );
    }
  });
});

describe("the multi-chunk JS BLAKE3 tree", () => {
  const MiB = 1024 * CHUNK;
  /** Chunk, subtree and block boundaries, a multi-level tree, and odd sizes near 1 MiB. */
  const TREE_LENGTHS: readonly number[] = Object.freeze([
    0,
    1,
    63,
    64,
    65,
    CHUNK - 1,
    CHUNK,
    CHUNK + 1,
    2 * CHUNK - 1,
    2 * CHUNK,
    2 * CHUNK + 1,
    3 * CHUNK,
    4 * CHUNK,
    4 * CHUNK + 1,
    8 * CHUNK + 1,
    64 * CHUNK,
    64 * CHUNK + 1,
    MiB - 1,
    MiB + 1,
    MiB + 3 * CHUNK + 7,
  ]);
  /** Lengths up to 300 KB from a fixed seed. */
  const RANDOM_LENGTHS: readonly number[] = Object.freeze(
    Array.from(
      bytes(48 * 3, 31337).reduce<number[]>((out, byte, index, all) => {
        if (index % 3 === 0)
          out.push(((byte << 16) | (all[index + 1]! << 8) | all[index + 2]!) % 300_000);
        return out;
      }, []),
    ),
  );

  /** Expected 32-byte digests from both references, which must agree with each other first. */
  async function reference(): Promise<(payload: Uint8Array) => string> {
    const wasm = await createBLAKE3(256);
    return (payload) => {
      wasm.init();
      wasm.update(payload);
      const expected = hex(wasm.digest("binary") as Uint8Array);
      expect(hex(nobleBlake3(payload, { dkLen: 32 }))).toBe(expected);
      return expected;
    };
  }

  it("matches @noble/hashes and hash-wasm one-shot, aligned and unaligned, at every listed length", async () => {
    const expect256 = await reference();
    const disagreements: string[] = [];
    for (const [index, length] of [...TREE_LENGTHS, ...RANDOM_LENGTHS].entries()) {
      // Four spare leading bytes. A payload past one chunk takes the aligned word view at byte
      // offset 0 (`slice`) and 4 (`subarray(4)`: the view must start at the payload, not at the
      // buffer), and the byte-wise load at offset 1.
      const backing = bytes(length + 4, index + 501);
      for (const payload of [
        backing.slice(4),
        backing.subarray(4),
        backing.subarray(1, length + 1),
      ]) {
        const expected = expect256(payload);
        const canonical = expected.slice(0, 2 * CANONICAL_DIGEST_BYTES);
        const out = new Uint8Array(CANONICAL_DIGEST_BYTES + 1);
        jsCanonicalDigestInto(payload, out, 1);
        browserCanonicalDigestInto(payload, out, 1);
        const into = hex(out.subarray(1));
        if (
          hex(jsBlake3_256(payload)) !== expected ||
          encodeCanonicalDigest(jsHashCanonical(payload)) !== canonical ||
          into !== canonical
        ) {
          disagreements.push(`len=${length} offset=${payload.byteOffset}`);
        }
      }
    }
    expect(disagreements).toEqual([]);
  });

  it("hashes a pooled Buffer, whatever its alignment, as its bytes", async () => {
    const expect256 = await reference();
    for (const length of [CHUNK + 1, 5 * CHUNK + 3, 64 * CHUNK + 1]) {
      const payload = Buffer.from(bytes(length, length));
      expect(hex(jsBlake3_256(payload))).toBe(expect256(payload));
    }
  });

  it("matches one-shot when the incremental hashers are fed irregular pieces", async () => {
    const expect256 = await reference();
    const PIECES = [1, 63, 64, 1023, 1025, 65, 2048, 3, 4096, 17, 64 * CHUNK + 5, 0, 1024, 7, 9000];
    const blake = jsBlake3Hasher();
    const canonical = jsCanonicalHasher();
    for (const [index, length] of [...TREE_LENGTHS, ...RANDOM_LENGTHS.slice(0, 16)].entries()) {
      // Rotate the schedule so each length starts on a different piece size.
      for (const rotate of [0, 1, 4]) {
        const payload = bytes(length, index + 777);
        const expected = expect256(payload);
        blake.init();
        canonical.init();
        let at = 0;
        for (let piece = rotate; at < length; piece++) {
          const next = Math.min(length, at + PIECES[piece % PIECES.length]!);
          blake.update(payload.subarray(at, next));
          canonical.update(payload.subarray(at, next));
          at = next;
        }
        expect(hex(blake.digest("binary")), `len=${length} rotate=${rotate}`).toBe(expected);
        expect(encodeCanonicalDigest(canonical.digest())).toBe(
          expected.slice(0, 2 * CANONICAL_DIGEST_BYTES),
        );
      }
    }
  });

  it("leaves the incremental state intact across digest, so more input continues the same hash", async () => {
    const expect256 = await reference();
    const payload = bytes(3 * CHUNK + 5, 4321);
    const blake = jsBlake3Hasher();
    blake.init();
    blake.update(payload.subarray(0, 2 * CHUNK));
    expect(hex(blake.digest("binary"))).toBe(expect256(payload.subarray(0, 2 * CHUNK)));
    blake.update(payload.subarray(2 * CHUNK));
    expect(hex(blake.digest("binary"))).toBe(expect256(payload));
  });

  it("refuses inputs that are not unsigned bytes rather than hashing their elements", () => {
    const blake = jsBlake3Hasher();
    const canonical = jsCanonicalHasher();
    blake.init();
    canonical.init();
    for (const bad of [
      new Uint16Array(4),
      Array.from(bytes(4, 1)),
      new DataView(new ArrayBuffer(4)),
    ]) {
      expect(() => jsBlake3_256(bad as unknown as Uint8Array)).toThrow(TypeError);
      expect(() => blake.update(bad as unknown as Uint8Array)).toThrow(TypeError);
      expect(() => canonical.update(bad as unknown as Uint8Array)).toThrow(TypeError);
    }
  });
});
