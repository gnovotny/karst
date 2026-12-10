import { describe, expect, test } from "vitest";
import {
  CANONICAL_DIGEST_BYTES,
  HASH_BYTES,
  ID_PREFIX,
  asciiBytes,
  bytesToHex,
  canonicalBytewiseCompare,
  canonicalDigestFromBytes,
  digestToId,
  digestToIdAt,
  formatCanonicalId,
  hashCanonicalFieldTuple,
  hashCanonicalFieldTupleSync,
  hashCanonicalId,
  hashContentBytes,
  hexToBytes,
  idToDigest,
  lengthPrefixedBytes,
  lengthPrefixedUtf8,
  utf8Bytes,
  uvarint,
  uvarintByteLength,
  writeUvarint,
} from "../src/node";

describe("generic graph identity", () => {
  test("publishes the identity constants", () => {
    expect({ HASH_BYTES, ID_PREFIX }).toEqual({
      HASH_BYTES: CANONICAL_DIGEST_BYTES,
      ID_PREFIX: "b3:",
    });
  });

  test.each([
    [0, [0]],
    [127, [127]],
    [128, [128, 1]],
    [16_384, [128, 128, 1]],
  ])("encodes %i as unsigned LEB128", (value, expected) => {
    expect([...uvarint(value)]).toEqual(expected);
  });

  test.each([-1, 1.5, Number.NaN])("refuses non-uvarint value %s", (value) => {
    expect(() => uvarint(value)).toThrow(RangeError);
    expect(() => uvarintByteLength(value)).toThrow(RangeError);
  });

  test("single-allocation varint and prefix helpers write the previous helpers' bytes", () => {
    const previousUvarint = (value: number): Uint8Array => {
      const out: number[] = [];
      let v = value;
      do {
        let byte = v & 0x7f;
        v = Math.floor(v / 128);
        if (v > 0) byte |= 0x80;
        out.push(byte);
      } while (v > 0);
      return Uint8Array.from(out);
    };
    const previousPrefixed = (bytes: Uint8Array): Uint8Array => {
      const head = previousUvarint(bytes.length);
      const out = new Uint8Array(head.length + bytes.length);
      out.set(head);
      out.set(bytes, head.length);
      return out;
    };
    const values = [
      0,
      1,
      127,
      128,
      129,
      255,
      16_383,
      16_384,
      2_097_151,
      2_097_152,
      2 ** 31 - 1,
      2 ** 31,
      2 ** 32 - 1,
      2 ** 32,
      2 ** 35 + 5,
      Number.MAX_SAFE_INTEGER,
      1e20,
    ];
    for (const value of values) {
      const expected = previousUvarint(value);
      expect(uvarint(value)).toEqual(expected);
      expect(uvarintByteLength(value)).toBe(expected.length);
      const target = new Uint8Array(expected.length + 2).fill(0xee);
      expect(writeUvarint(target, 1, value)).toBe(expected.length + 1);
      expect(target.subarray(1, expected.length + 1)).toEqual(expected);
      expect([target[0], target[expected.length + 1]]).toEqual([0xee, 0xee]);
    }
    const encoder = new TextEncoder();
    const texts = [
      "",
      "a",
      "x".repeat(127),
      "x".repeat(128),
      "y".repeat(20_000),
      "caf\u00e9",
      "\ud83d\ude00",
      "\ud800",
      "a\udc00b",
      "src/App.tsx",
      `${"z".repeat(130)}\u00e9`,
    ];
    for (const text of texts) {
      expect(lengthPrefixedUtf8(text)).toEqual(previousPrefixed(encoder.encode(text)));
      expect(lengthPrefixedBytes(encoder.encode(text))).toEqual(
        previousPrefixed(encoder.encode(text)),
      );
    }
  });

  test("round-trips canonical lowercase hex", () => {
    const bytes = Uint8Array.from([0, 1, 15, 16, 254, 255]);
    expect(hexToBytes(bytesToHex(bytes))).toEqual(bytes);
  });

  test("hex encoding preserves every byte, empty input and view bounds", () => {
    const all = Uint8Array.from({ length: 256 }, (_, value) => value);
    for (const value of [all, all.subarray(13, 201), new Uint8Array(0)]) {
      expect(bytesToHex(value)).toBe(Buffer.from(value).toString("hex"));
    }
  });

  test.each(["0", "GG", "abCD"])("refuses non-canonical hex %s", (hex) => {
    expect(() => hexToBytes(hex)).toThrow(RangeError);
  });

  test("round-trips a canonical digest through its id", () => {
    const digest = new Uint8Array(HASH_BYTES).fill(0xab);
    expect(idToDigest(digestToId(digest))).toEqual(digest);
  });

  test("spells every byte value at any offset exactly as the canonical formatter", () => {
    const bytes = Uint8Array.from(
      { length: 256 + 2 * HASH_BYTES },
      (_, index) => (index * 7 + 3) & 0xff,
    );
    for (let offset = 0; offset + HASH_BYTES <= bytes.length; offset += 1) {
      const digest = bytes.slice(offset, offset + HASH_BYTES);
      const expected = formatCanonicalId(ID_PREFIX, canonicalDigestFromBytes(digest));
      expect(digestToIdAt(bytes, offset)).toBe(expected);
      expect(digestToId(digest)).toBe(expected);
    }
  });

  test("refuses malformed digest identities", () => {
    expect(() => digestToId(new Uint8Array(HASH_BYTES - 1))).toThrow(RangeError);
    expect(() => digestToId(new Uint16Array(HASH_BYTES) as unknown as Uint8Array)).toThrow(
      RangeError,
    );
    expect(() => digestToId(new Int8Array(HASH_BYTES) as unknown as Uint8Array)).toThrow(
      RangeError,
    );
    expect(() =>
      digestToId(Array.from({ length: HASH_BYTES }, () => 1) as unknown as Uint8Array),
    ).toThrow(RangeError);
    class LyingByteLength extends Uint8Array {
      override get byteLength() {
        return HASH_BYTES;
      }
    }
    class LyingLength extends Uint8Array {
      override get length() {
        return HASH_BYTES;
      }
    }
    expect(() => digestToId(new LyingByteLength(HASH_BYTES - 1))).toThrow(RangeError);
    expect(() => digestToId(new LyingLength(HASH_BYTES - 1))).toThrow(RangeError);
    expect(digestToId(Buffer.alloc(HASH_BYTES, 0xab))).toBe(
      `${ID_PREFIX}${"ab".repeat(HASH_BYTES)}`,
    );
    expect(() => idToDigest("sha256:" + "00".repeat(HASH_BYTES))).toThrow(RangeError);
    expect(() => idToDigest(ID_PREFIX + "00".repeat(HASH_BYTES - 1))).toThrow(RangeError);
  });

  test("orders text by canonical UTF-8 bytes", () => {
    expect(["é", "z", "a"].sort(canonicalBytewiseCompare)).toEqual(["a", "z", "é"]);
  });

  test("hashes equal bytes identically and different bytes distinctly", async () => {
    const left = await hashContentBytes(Uint8Array.from([1, 2, 3]));
    const repeat = await hashContentBytes(Uint8Array.from([1, 2, 3]));
    const right = await hashContentBytes(Uint8Array.from([1, 2, 4]));
    expect(left).toBe(repeat);
    expect(left).not.toBe(right);
    expect(idToDigest(left)).toHaveLength(HASH_BYTES);
  });

  test("frames canonical field tuples without domain, boundary, or order collisions", async () => {
    const expected = await hashCanonicalFieldTuple("domain-a", ["ab", "c"]);
    await expect(hashCanonicalFieldTuple("domain-a", ["ab", "c"])).resolves.toBe(expected);
    await expect(hashCanonicalFieldTuple("domain-b", ["ab", "c"])).resolves.not.toBe(expected);
    await expect(hashCanonicalFieldTuple("domain-a", ["a", "bc"])).resolves.not.toBe(expected);
    await expect(hashCanonicalFieldTuple("domain-a", ["c", "ab"])).resolves.not.toBe(expected);
  });

  test("hashes a field tuple as its framed bytes: domain, field count, then each field", () => {
    const framed = (domain: string, fields: readonly string[]) => {
      const parts = [
        lengthPrefixedUtf8(domain),
        uvarint(fields.length),
        ...fields.map(lengthPrefixedUtf8),
      ];
      const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
      let offset = 0;
      for (const part of parts) {
        bytes.set(part, offset);
        offset += part.length;
      }
      return hashCanonicalId(ID_PREFIX, bytes);
    };
    const long = "x".repeat(200);
    for (const [domain, fields] of [
      ["d", []],
      ["", [""]],
      ["domain", ["a", "", "bc"]],
      ["d\u00e9", ["\u{1f600}", long, "caf\u00e9", "\ud800"]],
      [long, Array.from({ length: 130 }, (_, index) => `f${index}`)],
    ] as const)
      expect(hashCanonicalFieldTupleSync(domain, fields)).toBe(framed(domain, fields));
  });

  test("fast UTF-8 paths match the native encoder and byte order exactly", () => {
    const encoder = new TextEncoder();
    const encodedCompare = (a: string, b: string): number => {
      const left = encoder.encode(a);
      const right = encoder.encode(b);
      for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
        if (left[i] !== right[i]) return left[i]! - right[i]!;
      }
      return left.length - right.length;
    };
    const corpus = [
      "",
      "a",
      "ab",
      "abc",
      "b",
      "B",
      "~",
      "\u007f",
      "\u0080",
      "a\u00e9",
      "a\u00e9b",
      "\u00e9",
      "\u07ff",
      "\u0800",
      "\ud7ff",
      "\ue000",
      "\uffff",
      "\ud83d\ude00",
      "a\ud83d\ude00",
      "\ud800",
      "\udc00",
      "a\ud800",
      "\ud800\udc00",
      "src/App.tsx",
      "src/App.tsx\u00e9",
      "b3:0123456789abcdef0123456789abcdef",
    ];
    for (const value of corpus) {
      expect(utf8Bytes(value)).toEqual(encoder.encode(value));
      const ascii = asciiBytes(value);
      // oxlint-disable-next-line eslint/no-control-regex -- the ASCII range starts at U+0000
      if (/^[\x00-\x7f]*$/u.test(value)) expect(ascii).toEqual(encoder.encode(value));
      else expect(ascii).toBeUndefined();
      for (const other of corpus) {
        expect(canonicalBytewiseCompare(value, other)).toBe(encodedCompare(value, other));
      }
    }
  });
});
