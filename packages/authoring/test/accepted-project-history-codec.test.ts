import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import {
  createFinalAcceptedHistoryWalEntryV3,
  decodeFinalAcceptedHistoryWalEntryV3,
} from "../src/accepted-project-history/codec.js";
import {
  createAcceptedHistoryObject,
  decodeAcceptedHistoryObject,
  encodeAcceptedHistoryObject,
} from "../src/accepted-project-history/objects.js";
import {
  createDeterministicEmptyAcceptedHistoryCommit,
  suppliedHistoryObjects,
} from "./accepted-project-history-fixture.js";

describe("schema-3 accepted-history codec", () => {
  it("names the record, transition and assessment objects instead of embedding them", async () => {
    const commit = await createDeterministicEmptyAcceptedHistoryCommit();
    const read = suppliedHistoryObjects(commit);
    const entry = decodeFinalAcceptedHistoryWalEntryV3(commit.entry.entryBytes, read);

    expect(createFinalAcceptedHistoryWalEntryV3(entry)).toEqual(entry);
    expect(read(entry.recordObjectId).kind).toBe("accepted-record");
    // Object ids and the entry envelope only: no record, transition or assessment bytes.
    expect(commit.entry.entryBytes.byteLength).toBeLessThan(400);
    expect(() =>
      decodeFinalAcceptedHistoryWalEntryV3(commit.entry.entryBytes, (objectId) =>
        read(objectId === entry.transitionObjectId ? entry.assessmentObjectId : objectId),
      ),
    ).toThrow("final WAL accepted-transition object has another kind");
  });

  it("accepts only the canonical history object envelope, even under a matching hash", () => {
    const utf8 = (value: string) => new TextEncoder().encode(value);
    const u32 = (value: number) => {
      const bytes = new Uint8Array(4);
      new DataView(bytes.buffer).setUint32(0, value, false);
      return bytes;
    };
    const join = (parts: readonly Uint8Array[]) => {
      const out = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
      let offset = 0;
      for (const part of parts) {
        out.set(part, offset);
        offset += part.byteLength;
      }
      return out;
    };
    const field = (value: string | Uint8Array) => {
      const bytes = typeof value === "string" ? utf8(value) : value;
      return join([u32(bytes.byteLength), bytes]);
    };
    // A root is its digest's 16 bytes, without a length.
    const root = (id: string) => Uint8Array.from(Buffer.from(id.slice("aho1_b3:".length), "hex"));
    const envelope = (
      kind: string | Uint8Array,
      roots: readonly string[],
      trailing: readonly number[] = [],
    ) =>
      join([
        utf8("accepted-history-object-v2\0"),
        field(kind),
        u32(roots.length),
        ...roots.map(root),
        field(new Uint8Array([1, 2, 3])),
        new Uint8Array(trailing),
      ]);
    const decode = (bytes: Uint8Array) =>
      decodeAcceptedHistoryObject(hashCanonicalId("aho1_b3:", bytes), bytes);
    const [first, second] = [
      hashCanonicalId("aho1_b3:", new Uint8Array([1])),
      hashCanonicalId("aho1_b3:", new Uint8Array([2])),
    ].sort();
    const bom = new Uint8Array([0xef, 0xbb, 0xbf]);

    const canonical = envelope("source", [first!, second!]);
    const decoded = decode(canonical);
    expect(decoded.kind).toBe("source");
    expect(decoded.roots).toEqual([first, second]);
    expect(decoded.bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(encodeAcceptedHistoryObject(decoded)).toEqual(canonical);

    // Encoding sorts roots by byte order; a root that is not a canonical id is refused.
    expect(
      encodeAcceptedHistoryObject({
        kind: "source",
        roots: [second!, first!],
        bytes: new Uint8Array([1, 2, 3]),
      }),
    ).toEqual(canonical);
    expect(() =>
      encodeAcceptedHistoryObject({
        kind: "source",
        roots: [first!.toUpperCase()],
        bytes: new Uint8Array([1]),
      }),
    ).toThrow("canonical object ids");
    expect(() => decode(envelope("source", [second!, first!]))).toThrow("roots are not canonical");
    expect(() => decode(envelope("source", [first!, first!]))).toThrow("roots are not canonical");
    expect(() => decode(envelope("source", [first!], [0]))).toThrow("trailing bytes");
    expect(() => decode(envelope(join([bom, utf8("source")]), [first!]))).toThrow("kind");
    // A root list shorter than its count: the missing root reads past the envelope's end.
    expect(() =>
      decode(
        join([
          utf8("accepted-history-object-v2\0"),
          field("source"),
          u32(2),
          root(first!),
          field(new Uint8Array([1, 2, 3])),
        ]),
      ),
    ).toThrow("truncated");
    expect(canonical.byteLength).toBe(27 + 4 + "source".length + 4 + 2 * 16 + 4 + 3);
    // Fixed ids on both sides of the 9/a digit boundary pin the hex mapping and the order.
    const low = `aho1_b3:09${"0".repeat(29)}f`;
    const high = `aho1_b3:a0${"f".repeat(29)}0`;
    const pinned = encodeAcceptedHistoryObject({
      kind: "source",
      roots: [high, low],
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect([...pinned.subarray(41, 57)]).toEqual([0x09, ...Array(14).fill(0), 0x0f]);
    expect([...pinned.subarray(57, 73)]).toEqual([0xa0, ...Array(14).fill(0xff), 0xf0]);
    expect(decode(pinned).roots).toEqual([low, high]);
    expect(() => decode(envelope(new Uint8Array([0xff]), [first!]))).toThrow();
  });

  it("names an artifact object by its piece id and header, never by hashing its envelope", () => {
    const utf8 = (value: string) => new TextEncoder().encode(value);
    const u32 = (value: number) => {
      const bytes = new Uint8Array(4);
      new DataView(bytes.buffer).setUint32(0, value, false);
      return bytes;
    };
    const digest = (id: string) => Buffer.from(id.slice(id.indexOf(":") + 1), "hex");
    const root = `aho1_b3:09${"0".repeat(29)}f`;
    const otherRoot = `aho1_b3:a0${"f".repeat(29)}0`;
    const bytes = utf8("export const pinned = 1;\n");
    const pieceId = hashCanonicalId("b3:", bytes);
    // The rule spelled out: BLAKE3 over its own domain, the roots, the payload length and the
    // piece digest, which stands in for the payload.
    const expected = hashCanonicalId(
      "aho1_b3:",
      Buffer.concat([
        utf8("accepted-history-artifact-object-v1\0"),
        u32(1),
        digest(root),
        u32(bytes.byteLength),
        digest(pieceId),
      ]),
    );
    const input = { kind: "artifact" as const, roots: [root], bytes };
    const object = createAcceptedHistoryObject(input);
    expect(object.objectId).toBe(expected);
    // Fixed across processes: the id is a function of the input alone.
    expect(object.objectId).toBe("aho1_b3:12148c801ef0b83374b266eeaff19493");
    expect(pieceId).toBe("b3:190048ef6a22655fa066703f84c23f86");
    // The envelope's own hash, the old rule, names no artifact object.
    const envelope = encodeAcceptedHistoryObject(input);
    expect(object.objectId).not.toBe(hashCanonicalId("aho1_b3:", envelope));
    // A writer that bound the piece id passes it; the id is the same.
    expect(createAcceptedHistoryObject(input, pieceId).objectId).toBe(expected);
    // Every byte of the payload and every field of the header reaches the id.
    const flipped = Uint8Array.from(bytes);
    flipped[3]! ^= 1;
    const ids = [
      expected,
      createAcceptedHistoryObject({ ...input, bytes: flipped }).objectId,
      createAcceptedHistoryObject({ ...input, bytes: utf8("export const pinned = 1;\n ") })
        .objectId,
      createAcceptedHistoryObject({ ...input, roots: [] }).objectId,
      createAcceptedHistoryObject({ ...input, roots: [otherRoot] }).objectId,
      createAcceptedHistoryObject({ ...input, roots: [root, otherRoot] }).objectId,
      createAcceptedHistoryObject({ ...input, kind: "source" }).objectId,
    ];
    expect(new Set(ids).size).toBe(ids.length);
    // Other kinds keep the envelope hash.
    expect(createAcceptedHistoryObject({ ...input, kind: "source" }).objectId).toBe(
      hashCanonicalId("aho1_b3:", encodeAcceptedHistoryObject({ ...input, kind: "source" })),
    );
    // A piece id is accepted only for an artifact, and only as a piece id.
    expect(() => createAcceptedHistoryObject({ ...input, kind: "source" }, pieceId)).toThrow(
      "piece id",
    );
    expect(() => createAcceptedHistoryObject(input, `aho1_b3:${pieceId.slice(3)}`)).toThrow(
      "piece id",
    );
    // Supplied bytes are checked against the rule: the piece digest is recomputed from the payload.
    expect(decodeAcceptedHistoryObject(expected, envelope)).toMatchObject({
      objectId: expected,
      kind: "artifact",
      roots: [root],
      bytes,
    });
    expect(() =>
      decodeAcceptedHistoryObject(hashCanonicalId("aho1_b3:", envelope), envelope),
    ).toThrow("digest mismatch");
    const tampered = Uint8Array.from(envelope);
    tampered[tampered.byteLength - 1]! ^= 1;
    expect(() => decodeAcceptedHistoryObject(expected, tampered)).toThrow("digest mismatch");
  });
});
