import { hashCanonicalId } from "@karst/crypto";
import { bindContentIdToBytes, nfRecordIdOf, nfUnitIdOf } from "@karst/atlas";
import { describe, expect, it } from "vitest";

import {
  artifactIdIssuedFor,
  GenerationIds,
  LARGE_OBJECT_BYTES,
  LargeObjectReuse,
  pairRetainedArtifacts,
  RecentEntries,
  VerifiedArtifactIds,
  type ArtifactIdScheme,
} from "../src/accepted-project-history/content-reuse";

const payload = (fill: number, length = LARGE_OBJECT_BYTES) => new Uint8Array(length).fill(fill);

describe("accepted history exact-content reuse", () => {
  it("hashes an artifact once while its exact bytes repeat and re-hashes changed bytes", () => {
    const ids = new VerifiedArtifactIds();
    const hashed: string[] = [];
    const expected = new Map([
      ["a", 1],
      ["b", 2],
    ]);
    const hash = (artifact: { readonly id: string; readonly bytes: Uint8Array }) => {
      hashed.push(artifact.id);
      return artifact.bytes[0] === expected.get(artifact.id);
    };
    const first = [
      { id: "a", bytes: payload(1, 8) },
      { id: "b", bytes: payload(2, 8) },
    ];
    expect(ids.verify(first, hash)).toBe(true);
    expect(hashed).toEqual(["a", "b"]);

    // The caller's array is not retained: mutating it cannot seed a false reuse.
    first[0]!.bytes[0] = 9;
    expect(
      ids.verify(
        [
          { id: "a", bytes: payload(1, 8) },
          { id: "b", bytes: payload(2, 8) },
        ],
        hash,
      ),
    ).toBe(true);
    expect(hashed).toEqual(["a", "b"]);

    // Different bytes under a known id are hashed and refused.
    expect(ids.verify([{ id: "a", bytes: payload(7, 8) }], hash)).toBe(false);
    expect(hashed).toEqual(["a", "b", "a"]);
    // A refusal keeps the previously verified set.
    expect(ids.verify([{ id: "a", bytes: payload(1, 8) }], hash)).toBe(true);
    expect(hashed).toEqual(["a", "b", "a"]);
    // Only the most recent call's artifacts are retained.
    expect(ids.verify([{ id: "b", bytes: payload(2, 8) }], hash)).toBe(true);
    expect(hashed).toEqual(["a", "b", "a", "b"]);
  });

  it("holds an unchanged artifact once across commits and keeps its own copies without copying again", () => {
    const ids = new VerifiedArtifactIds();
    const hashed: string[] = [];
    const hash = (artifact: { readonly id: string; readonly bytes: Uint8Array }) => {
      hashed.push(artifact.id);
      return true;
    };
    const callers = { a: payload(1, 8), b: payload(2, 8) };
    const first = { a: ids.retainedBytes("a", callers.a), b: ids.retainedBytes("b", callers.b) };
    expect(first.a).not.toBe(callers.a);
    expect(first.a).toEqual(callers.a);
    expect(
      ids.verify(
        [
          { id: "a", bytes: first.a },
          { id: "b", bytes: first.b },
        ],
        hash,
      ),
    ).toBe(true);
    expect(hashed).toEqual(["a", "b"]);

    // Equal bytes from a new caller array get the verified copy; changed bytes get a new one.
    const second = {
      a: ids.retainedBytes("a", payload(1, 8)),
      b: ids.retainedBytes("b", payload(3, 8)),
    };
    expect(second.a).toBe(first.a);
    expect(second.b).not.toBe(first.b);
    expect(second.b).toEqual(payload(3, 8));
    expect(
      ids.verify(
        [
          { id: "a", bytes: second.a },
          { id: "b", bytes: second.b },
        ],
        hash,
      ),
    ).toBe(true);
    expect(hashed).toEqual(["a", "b", "b"]);
    expect(ids.retainedBytes("b", payload(3, 8))).toBe(second.b);

    // A caller's own array is still copied, so changing it cannot seed a false reuse.
    const foreign = payload(4, 8);
    expect(ids.verify([{ id: "c", bytes: foreign }], hash)).toBe(true);
    foreign.fill(5);
    expect(ids.retainedBytes("c", payload(4, 8))).toEqual(payload(4, 8));
    expect(ids.retainedBytes("c", payload(4, 8))).not.toBe(foreign);
  });

  it("keeps an issuer-bound array by reference instead of copying it", () => {
    const ids = new VerifiedArtifactIds();
    const hashed: string[] = [];
    const hash = (artifact: { readonly id: string; readonly bytes: Uint8Array }) => {
      hashed.push(artifact.id);
      return true;
    };
    // A restart seeds the ids with copies of stored bytes.
    const stored = payload(1, 8);
    ids.remember([{ id: "a", bytes: stored }]);
    expect(ids.retainedBytes("a", payload(1, 8))).not.toBe(stored);

    // An issuer's bound array replaces the copy, without a hash of equal bytes.
    const bound = payload(1, 8);
    expect(ids.retainedBytes("a", bound, true)).toBe(bound);
    expect(ids.verify([{ id: "a", bytes: bound }], hash)).toBe(true);
    expect(hashed).toEqual([]);

    // Once kept, it stays: a re-encoded bound array and equal unbound bytes get it.
    expect(ids.retainedBytes("a", payload(1, 8), true)).toBe(bound);
    expect(ids.retainedBytes("a", payload(1, 8))).toBe(bound);

    // A new id takes its bound array by reference; the id check is the caller's `hashMatches`.
    const other = payload(2, 8);
    expect(ids.retainedBytes("b", other, true)).toBe(other);
    expect(
      ids.verify(
        [
          { id: "a", bytes: bound },
          { id: "b", bytes: other },
        ],
        hash,
      ),
    ).toBe(true);
    expect(hashed).toEqual(["b"]);
    expect(ids.retainedBytes("b", payload(2, 8), true)).toBe(other);

    // Unbound bytes that differ from a kept bound array are copied, not aliased, and hashed;
    // a failed hash refuses and keeps the bound array.
    const differing = payload(3, 8);
    const copied = ids.retainedBytes("b", differing);
    expect(copied).not.toBe(differing);
    expect(copied).not.toBe(other);
    expect(copied).toEqual(differing);
    expect(ids.verify([{ id: "b", bytes: copied }], () => false)).toBe(false);
    expect(ids.retainedBytes("b", payload(2, 8))).toBe(other);
    expect(other).toEqual(payload(2, 8));
  });

  it("reuses a large object only for an equal payload under the same kind and roots", () => {
    const reuse = new LargeObjectReuse<string>(2);
    const input = { kind: "artifact", roots: ["r"], bytes: payload(1) };
    reuse.remember(input, "first", payload(1));
    input.bytes[0] = 5;
    expect(reuse.get({ kind: "artifact", roots: ["r"], bytes: payload(1) })).toBe("first");
    expect(reuse.get({ kind: "artifact", roots: ["r"], bytes: payload(2) })).toBeUndefined();
    expect(reuse.get({ kind: "sidecar", roots: ["r"], bytes: payload(1) })).toBeUndefined();
    expect(reuse.get({ kind: "artifact", roots: [], bytes: payload(1) })).toBeUndefined();

    // Small payloads are never retained.
    const small = { kind: "artifact", roots: [], bytes: payload(1, LARGE_OBJECT_BYTES - 1) };
    reuse.remember(small, "small", small.bytes);
    expect(reuse.get(small)).toBeUndefined();

    // The oldest entry leaves once the limit is exceeded.
    reuse.remember({ kind: "artifact", roots: ["s"], bytes: payload(3) }, "second", payload(3));
    reuse.remember({ kind: "artifact", roots: ["t"], bytes: payload(4) }, "third", payload(4));
    expect(reuse.get({ kind: "artifact", roots: ["r"], bytes: payload(1) })).toBeUndefined();
    expect(reuse.get({ kind: "artifact", roots: ["t"], bytes: payload(4) })).toBe("third");
  });

  it("pairs retained artifacts by hash, one object with every id its bytes match, including the last", () => {
    const small = { bytes: payload(1, 8) };
    const shared = { bytes: payload(2, 16) };
    const large = { bytes: payload(3, 32) };
    const ids = new Map<string, ArtifactIdScheme>(
      [
        hashCanonicalId("b3:", small.bytes),
        hashCanonicalId("b3:", shared.bytes),
        hashCanonicalId("delivery1_b3:", shared.bytes),
        hashCanonicalId("b3:", large.bytes),
      ].map((id) => [id, "content"]),
    );
    const { paired, missing } = pairRetainedArtifacts(ids, [large, shared, small]);
    expect(missing).toEqual([]);
    expect(paired).toEqual(
      new Map<string, { bytes: Uint8Array }>([
        [hashCanonicalId("b3:", small.bytes), small],
        [hashCanonicalId("b3:", shared.bytes), shared],
        [hashCanonicalId("delivery1_b3:", shared.bytes), shared],
        [hashCanonicalId("b3:", large.bytes), large],
      ]),
    );
    // An id whose object is absent leaves the pairing incomplete and is named.
    expect(pairRetainedArtifacts(ids, [shared, small]).missing).toEqual([
      hashCanonicalId("b3:", large.bytes),
    ]);
    // Loads trust stored ids: a damaged last object is not paired by elimination.
    const damaged = { bytes: Uint8Array.from(large.bytes) };
    damaged.bytes[0]! ^= 1;
    expect(pairRetainedArtifacts(ids, [damaged, shared, small]).missing).toEqual([
      hashCanonicalId("b3:", large.bytes),
    ]);
  });

  it("pairs from the payloads it is given without reading the objects' own bytes", () => {
    const first = payload(1, 8);
    const second = payload(2, 16);
    const ids = new Map<string, ArtifactIdScheme>(
      [first, second].map((bytes) => [hashCanonicalId("b3:", bytes), "content"]),
    );
    const objects = [first, second].map((bytes) => ({
      get bytes(): Uint8Array {
        throw new Error("object bytes were read");
      },
      payload: bytes,
    }));
    const { paired, missing } = pairRetainedArtifacts(ids, objects, (object) => object.payload);
    expect(missing).toEqual([]);
    expect(paired.get(hashCanonicalId("b3:", first))).toBe(objects[0]);
    expect(paired.get(hashCanonicalId("b3:", second))).toBe(objects[1]);
  });

  it("pairs interpreted units and records under their NF domains", () => {
    const unit = { bytes: payload(5, 12) };
    const record = { bytes: payload(6, 24) };
    const plain = { bytes: payload(7, 40) };
    const ids = new Map<string, ArtifactIdScheme>([
      [nfUnitIdOf(unit.bytes), "nf-unit"],
      [nfRecordIdOf(record.bytes), "nf-record"],
      [hashCanonicalId("b3:", plain.bytes), "content"],
    ]);
    const { paired, missing } = pairRetainedArtifacts(ids, [plain, record, unit]);
    expect(missing).toEqual([]);
    expect(paired.get(nfUnitIdOf(unit.bytes))).toBe(unit);
    expect(paired.get(nfRecordIdOf(record.bytes))).toBe(record);
    // A unit's plain content hash is not its id.
    expect(hashCanonicalId("b3:", unit.bytes)).not.toBe(nfUnitIdOf(unit.bytes));
    expect(pairRetainedArtifacts(ids, [plain, record]).missing).toEqual([nfUnitIdOf(unit.bytes)]);
  });

  // Only the exact array this process hashed binds its id, under its own domain.
  it("binds an issued NF id to exactly the array hashed to it", () => {
    const unit = payload(8, 16);
    const record = payload(9, 16);
    const unitId = nfUnitIdOf(unit);
    const recordId = nfRecordIdOf(record);
    expect(artifactIdIssuedFor(unitId, "nf-unit", unit)).toBe(true);
    expect(artifactIdIssuedFor(recordId, "nf-record", record)).toBe(true);
    // A copy, another domain, another id or a content id carries no provenance.
    expect(artifactIdIssuedFor(unitId, "nf-unit", Uint8Array.from(unit))).toBe(false);
    expect(artifactIdIssuedFor(unitId, "nf-record", unit)).toBe(false);
    expect(artifactIdIssuedFor(recordId, "nf-unit", unit)).toBe(false);
    const content = hashCanonicalId("b3:", unit);
    expect(artifactIdIssuedFor(content, "content", unit)).toBe(false);
  });

  it("binds an issued content id to exactly the array its issuer bound", () => {
    const bytes = payload(10, 16);
    const id = hashCanonicalId("b3:", bytes);
    expect(artifactIdIssuedFor(id, "content", bytes)).toBe(false);
    bindContentIdToBytes(bytes, id);
    expect(artifactIdIssuedFor(id, "content", bytes)).toBe(true);
    // A copy, another prefix or another scheme is not bound.
    expect(artifactIdIssuedFor(id, "content", Uint8Array.from(bytes))).toBe(false);
    expect(artifactIdIssuedFor(hashCanonicalId("delivery1_b3:", bytes), "content", bytes)).toBe(
      false,
    );
    expect(artifactIdIssuedFor(id, "nf-unit", bytes)).toBe(false);
  });

  it("keeps the ids used in the current and the previous generation", () => {
    const ids = new GenerationIds(4);
    ids.add("a");
    ids.add("b");
    ids.advance();
    ids.add("c");
    // Reading "a" from the previous generation carries it into the current one.
    expect(ids.has("a")).toBe(true);
    ids.advance();
    expect([ids.has("a"), ids.has("b"), ids.has("c")]).toEqual([true, false, true]);
    // A generation that reaches the bound starts the next one: {a, c, d, e} fills one, then
    // {f, g, h, i} fills the next, so without a commit at most two bounds of ids are kept.
    for (const id of ["d", "e", "f", "g", "h", "i"]) ids.add(id);
    expect(["a", "e", "f", "i"].map((id) => ids.has(id))).toEqual([false, false, true, true]);
  });

  it("drops the least recently used entries after they were read, written again and cleared", () => {
    // The bound is kept by one walk over the entries, oldest first; a model checks every step.
    const entries = new RecentEntries<number>(5);
    let model: string[] = [];
    const touch = (id: string) => [...model.filter((kept) => kept !== id), id].slice(-5);
    let state = 7;
    const next = (bound: number) => (state = (state * 1103515245 + 12345) % 2147483648) % bound;
    for (let step = 0; step < 4_000; step += 1) {
      const id = `id-${next(12)}`;
      if (next(3) === 0) {
        expect(entries.get(id) !== undefined).toBe(model.includes(id));
        if (model.includes(id)) model = touch(id);
      } else {
        entries.set(id, step);
        model = touch(id);
      }
      if (step % 500 === 499) {
        entries.clear();
        model = [];
      }
    }
    const all = Array.from({ length: 12 }, (_, index) => `id-${index}`);
    expect(all.filter((id) => entries.get(id) !== undefined)).toEqual([...model].sort());
    const bounded = new RecentEntries<number>(2);
    bounded.set("a", 1);
    bounded.set("b", 2);
    expect(bounded.get("a")).toBe(1);
    bounded.set("c", 3);
    expect([bounded.get("a"), bounded.get("b"), bounded.get("c")]).toEqual([1, undefined, 3]);
  });
});
