import { uvarint } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import {
  CanonicalReader,
  exactByteRecord,
  exactRecord,
  immutableByteRecord,
  immutableByteRecordSharing,
  lengthPrefixedText,
  observeByteCopies,
  requireText,
  sameBytes,
} from "../src/project-preparation-codec-internal.js";

describe("canonical codec byte helpers", () => {
  test("reads each canonical uvarint and refuses zero-padded encodings", () => {
    for (const value of [0, 1, 127, 128, 16_384, 2 ** 31, 2 ** 32 + 7, Number.MAX_SAFE_INTEGER]) {
      const reader = new CanonicalReader(uvarint(value), "fixture");
      expect(reader.readUvarint("value")).toBe(value);
    }
    for (const bytes of [
      [0x80, 0x00],
      [0xff, 0x80, 0x00],
      [0x81, 0x80, 0x80, 0x00],
    ]) {
      expect(() =>
        new CanonicalReader(Uint8Array.from(bytes), "fixture").readUvarint("value"),
      ).toThrow("fixture.value is a noncanonical uvarint");
    }
  });

  test("length-prefixes canonical text and compares bytes exactly", () => {
    const encoder = new TextEncoder();
    for (const text of [
      "",
      "a",
      "\u0000\u007f",
      "x".repeat(127),
      "x".repeat(128),
      "x".repeat(200),
      "café😀",
      "\ufefftext",
    ]) {
      const body = encoder.encode(text);
      const expected = new Uint8Array([...uvarint(body.length), ...body]);
      expect(lengthPrefixedText(text)).toEqual(expected);
      expect(requireText(text, "fixture")).toBe(text);
      const reader = new CanonicalReader(expected, "fixture");
      expect(reader.readText("text")).toBe(text);
    }
    expect(sameBytes(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 3))).toBe(true);
    expect(sameBytes(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 4))).toBe(false);
    expect(sameBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 2, 0))).toBe(false);
    expect(sameBytes(new Uint8Array(0), new Uint8Array(0))).toBe(true);
    // Long arrays compare natively, over exactly each view's bytes.
    const long = Uint8Array.from({ length: 1_000 }, (_, index) => index % 251);
    const backing = new Uint8Array(long.byteLength + 8);
    backing.set(long, 4);
    const view = backing.subarray(4, 4 + long.byteLength);
    expect(sameBytes(long, view)).toBe(true);
    view[999] ^= 1;
    expect(sameBytes(long, view)).toBe(false);
    expect(sameBytes(long, backing.subarray(3, 3 + long.byteLength))).toBe(false);
  });

  test("a sharing record holds its source's bytes without copying them and stays detached", () => {
    const input = Uint8Array.of(1, 2, 3);
    const source = immutableByteRecord({ id: "a", kind: "leaf" }, input);
    let copies = 0;
    const shared = observeByteCopies(
      () => {
        copies += 1;
      },
      () => immutableByteRecordSharing({ id: "a" }, source),
    );
    expect(copies).toBe(0);
    expect(Object.isFrozen(shared)).toBe(true);
    expect(shared.bytes).toEqual(Uint8Array.of(1, 2, 3));
    expect(shared.bytes).not.toBe(shared.bytes);
    input.fill(0);
    shared.bytes.fill(9);
    source.bytes.fill(9);
    expect(shared.bytes).toEqual(Uint8Array.of(1, 2, 3));
    expect(source.bytes).toEqual(Uint8Array.of(1, 2, 3));
    expect(exactByteRecord(shared, "shared", ["id", "bytes"])).toEqual({
      id: "a",
      bytes: Uint8Array.of(1, 2, 3),
    });
    expect(() => immutableByteRecordSharing({ id: "a" }, { id: "a", bytes: input })).toThrow(
      "shared bytes must come from an immutable byte record",
    );
    expect(() => immutableByteRecordSharing({ bytes: input }, source)).toThrow(
      "immutable byte record members cannot contain bytes",
    );
  });

  test("rejects non-text, unpaired surrogates and required empty text", () => {
    for (const value of [undefined, null, 7, {}, ["text"]]) {
      expect(() => requireText(value, "fixture")).toThrow("fixture must be text");
      expect(() => Reflect.apply(lengthPrefixedText, undefined, [value])).toThrow(
        "text must be text",
      );
    }
    for (const text of ["\ud800", "\udfff", "a\ud800b", "\udfff\ud800"]) {
      expect(() => requireText(text, "fixture")).toThrow("fixture must be canonical UTF-8 text");
      expect(() => lengthPrefixedText(text)).toThrow("text must be canonical UTF-8 text");
    }
    expect(() => requireText("", "fixture", { nonempty: true })).toThrow(
      "fixture must be nonempty text",
    );
    expect(requireText("a", "fixture", { nonempty: true })).toBe("a");
  });

  test("validates required and optional record fields without reading their values", () => {
    for (const value of [{ required: undefined }, { required: 1, optional: 2 }]) {
      expect(exactRecord(value, "fixture", ["required"], ["optional"])).toBe(value);
    }
    const nullPrototype = Object.assign(Object.create(null), { required: 1 });
    expect(exactRecord(nullPrototype, "fixture", ["required"])).toBe(nullPrototype);
    expect(() => exactRecord({ optional: 2 }, "fixture", ["required"], ["optional"])).toThrow(
      "fixture is missing field required",
    );
    expect(() => exactRecord({ required: 1, extra: 2 }, "fixture", ["required"])).toThrow(
      "fixture has an unexpected field extra",
    );
    expect(() =>
      exactRecord({ required: 1, [Symbol("extra")]: 2 }, "fixture", ["required"]),
    ).toThrow("fixture has an unexpected field Symbol(extra)");
    let reads = 0;
    const accessor = {
      get required() {
        reads += 1;
        return 1;
      },
    };
    expect(() => exactRecord(accessor, "fixture", ["required"])).toThrow(
      "fixture.required must be an ordinary enumerable field",
    );
    expect(reads).toBe(0);
    const hidden = Object.defineProperty({}, "required", { value: 1 });
    expect(() => exactRecord(hidden, "fixture", ["required"])).toThrow(
      "fixture.required must be an ordinary enumerable field",
    );
  });
});
