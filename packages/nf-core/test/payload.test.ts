import { describe, expect, test } from "vitest";

import { CANONICAL_DIGEST_BYTES, uvarint } from "@karst/crypto";
import { idPayload, KINDS } from "../src/index";

// Canonical, injective payload encoding for blake3 ids.

const utf8 = (s: string) => new TextEncoder().encode(s);
const DOMAIN = "nf-v6";

function bytes(...parts: (Uint8Array | number[])[]): Uint8Array {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

test("leaf node payload has the exact documented layout", () => {
  // Ident("x"): domain 0x00 kind 0x00 uvarint(1) uvarint(1) "x" 0x00 uvarint(0)
  const expected = bytes(utf8(DOMAIN), [0], utf8("Ident"), [0], [1], [1], utf8("x"), [0], [0]);
  expect(idPayload("Ident", ["x"], [])).toEqual(expected);
});

test("child hashes are embedded as raw canonical digests", () => {
  const child = new Uint8Array(CANONICAL_DIGEST_BYTES).fill(0xab);
  const payload = idPayload("ExprStmt", [], [child]);
  const expected = bytes(utf8(DOMAIN), [0], utf8("ExprStmt"), [0], [0], [0], [1], child);
  expect(payload).toEqual(expected);
});

test("injective: atom split vs merged atoms differ", () => {
  const a = idPayload("Ident", ["ab"], []);
  const b = idPayload("Ident", ["a", "b"], []);
  expect(Buffer.from(a).toString("hex")).not.toBe(Buffer.from(b).toString("hex"));
});

test("injective: atom content vs kind content cannot collide", () => {
  const a = idPayload("Prop", ["x"], []);
  const b = idPayload("Propx", [], []);
  expect(Buffer.from(a).toString("hex")).not.toBe(Buffer.from(b).toString("hex"));
});

test("injective: empty atom is distinct from no atom", () => {
  const a = idPayload("StrLit", [""], []);
  const b = idPayload("StrLit", [], []);
  expect(Buffer.from(a).toString("hex")).not.toBe(Buffer.from(b).toString("hex"));
});

test("uvarint length prefixes handle >127-byte atoms (LEB128)", () => {
  const long = "x".repeat(300); // 300 = 0xAC 0x02 in LEB128
  const payload = idPayload("StrLit", [long], []);
  const expected = bytes(
    utf8(DOMAIN),
    [0],
    utf8("StrLit"),
    [0],
    [1],
    [0xac, 0x02],
    utf8(long),
    [0],
    [0],
  );
  expect(payload).toEqual(expected);
});

test("multi-byte UTF-8 atoms are length-prefixed by byte length", () => {
  const payload = idPayload("StrLit", ["é"], []); // é = 2 bytes UTF-8
  const expected = bytes(utf8(DOMAIN), [0], utf8("StrLit"), [0], [1], [2], utf8("é"), [0], [0]);
  expect(payload).toEqual(expected);
});

test("rejects malformed child digests", () => {
  expect(() => idPayload("ExprStmt", [], [new Uint8Array(CANONICAL_DIGEST_BYTES - 1)])).toThrow();
});

/**
 * `idPayload` hoists the constant domain encode and memoizes the kind encode
 * Content ids are derived from these bytes, so the bar is not
 * "still looks right" but **byte-identical for every input** — a single changed
 * byte is a changed id for every node of that shape ever minted.
 *
 * These are characterization tests: they were written against the pre-hoist
 * encoder and passed there first, so they pin the contract rather than the
 * optimization. Each was then mutation-proved against the hoisted encoder.
 */
describe("idPayload — the hoisted encoder is byte-identical to the spec layout", () => {
  const encoder = new TextEncoder();
  const DOMAIN_UTF8 = encoder.encode("nf-v6");

  /**
   * The layout, transcribed from the spec comment and deliberately naive:
   * concatenate freshly-encoded parts, encode the domain and the kind on every
   * call, and never reuse a buffer. This is the oracle the fast path must match,
   * and it shares no code with it.
   */
  const reference = (
    kind: string,
    atoms: readonly string[],
    childDigests: readonly Uint8Array[],
  ): number[] => {
    const leb = (n: number): number[] => {
      const out: number[] = [];
      let v = n;
      do {
        let byte = v & 0x7f;
        v = Math.floor(v / 128);
        if (v > 0) byte |= 0x80;
        out.push(byte);
      } while (v > 0);
      return out;
    };
    const out: number[] = [...DOMAIN_UTF8, 0, ...encoder.encode(kind), 0, ...leb(atoms.length)];
    for (const atom of atoms) {
      const bytes = encoder.encode(atom);
      out.push(...leb(bytes.length), ...bytes);
    }
    out.push(0, ...leb(childDigests.length));
    for (const digest of childDigests) out.push(...digest);
    return out;
  };

  const digest = (fill: number) => new Uint8Array(CANONICAL_DIGEST_BYTES).fill(fill);

  /** Atom shapes chosen for the boundaries the length prefix actually has. */
  const ATOM_SHAPES: readonly (readonly string[])[] = [
    [],
    [""],
    ["x"],
    ["", ""],
    ["a", "b", "c"],
    ["é"], // multi-byte: byte length ≠ code-unit length
    ["🙂 mixed ascii"], // surrogate pair
    ["x".repeat(127)], // last single-byte LEB128 length
    ["x".repeat(128)], // first two-byte LEB128 length
    ["x".repeat(300)],
    ["\x00embedded-nul"], // the delimiter itself, inside an atom
  ];

  const CHILD_SHAPES: readonly (readonly Uint8Array[])[] = [
    [],
    [digest(0x00)],
    [digest(0xab), digest(0xcd)],
    Array.from({ length: 130 }, (_, i) => digest(i % 256)), // past the 1-byte count
  ];

  /** A real array (so it passes the array fence) whose element 0 is a getter. */
  const arrayWithGetter = (get: () => Uint8Array): readonly Uint8Array[] => {
    const arr = [undefined as unknown as Uint8Array];
    Object.defineProperty(arr, "0", { get, configurable: true });
    return arr;
  };

  test("every kind × atom shape × child shape matches the reference encoder", () => {
    let checked = 0;
    for (const kind of KINDS) {
      for (const atoms of ATOM_SHAPES) {
        for (const children of CHILD_SHAPES) {
          expect(Array.from(idPayload(kind, atoms, children))).toEqual(
            reference(kind, atoms, children),
          );
          checked++;
        }
      }
    }
    // A silently-empty corpus would make this whole block vacuous.
    expect(checked).toBe(KINDS.length * ATOM_SHAPES.length * CHILD_SHAPES.length);
    expect(checked).toBeGreaterThan(1000);
  });

  test("kinds outside the NF vocabulary encode identically too", () => {
    // client-runtime hashes theme tokens and recipe catalogs through this same
    // primitive with its own domain tags, so the kind argument is not closed.
    for (const kind of ["token", "recipe-catalog", "", "é", "x".repeat(500)]) {
      expect(Array.from(idPayload(kind, ["a"], [digest(1)]))).toEqual(
        reference(kind, ["a"], [digest(1)]),
      );
    }
  });

  test("a memoized kind is never aliased into the output", () => {
    // If the cached kind bytes were handed out (or the buffer reused), mutating
    // one result would silently rewrite the next node's id.
    const first = idPayload("Ident", ["x"], []);
    first.fill(0xff);
    const second = idPayload("Ident", ["x"], []);
    expect(Array.from(second)).toEqual(reference("Ident", ["x"], []));
    expect(second).not.toBe(first);
  });

  test("a short child digest is refused at any position, not just the first", () => {
    // The hoisted encoder sizes the buffer from the canonical digest width before
    // writing, so a short digest that slipped through would not throw — it
    // would silently emit a misaligned payload, i.e. a wrong id.
    const good = digest(0x11);
    const short = new Uint8Array(CANONICAL_DIGEST_BYTES - 1);
    const long = new Uint8Array(CANONICAL_DIGEST_BYTES + 1);
    for (const bad of [short, long]) {
      expect(() => idPayload("ExprStmt", [], [bad])).toThrow(RangeError);
      expect(() => idPayload("ExprStmt", [], [bad, good])).toThrow(RangeError);
      expect(() => idPayload("ExprStmt", [], [good, bad])).toThrow(RangeError);
      expect(() => idPayload("ExprStmt", [], [good, bad, good])).toThrow(RangeError);
    }
  });

  /**
   * Panel finding (grok, 2026-07-28). Sizing the buffer from
   * `childDigests.length * HASH_BYTES` and validating in an EARLIER pass leaves
   * a window: the value checked need not be the value written. Anything that
   * makes a second read differ — an element getter, a Proxy, a view over a
   * resizable ArrayBuffer — then writes a short, zero-padded run into a buffer
   * sized for the canonical width, which is a WRONG CONTENT ID produced silently.
   *
   * The pre-hoist encoder could not do this: it checked and consumed the same
   * reference in one pass. So this is a regression the base did not have, and
   * the check now sits adjacent to the write it guards.
   */
  test("a digest is read once, so the value written is the value checked", () => {
    // Note what this asserts. It is NOT "a shifting digest throws" — with a
    // single read the second value is never reached, so there is nothing to
    // refuse. The property is that the check and the write see the same bytes,
    // which the two-pass version could not promise: it validated the canonical
    // first read and then wrote a short second one, zero-padded, silently.
    let reads = 0;
    const payload = idPayload(
      "ExprStmt",
      [],
      arrayWithGetter(() => {
        reads++;
        return reads === 1 ? digest(0xab) : new Uint8Array(CANONICAL_DIGEST_BYTES - 1).fill(0xab);
      }),
    );
    expect(reads).toBe(1);
    expect(Array.from(payload)).toEqual(reference("ExprStmt", [], [digest(0xab)]));
  });

  test("a view over a resizable buffer that shrinks on the way out is refused", () => {
    // Resizable ArrayBuffer is ES2024 and this package's `lib` predates it, so
    // the two calls are reached through a local shape rather than `any`. The
    // runtime has it (Node 24); only the type declarations do not.
    type ResizableBufferCtor = new (
      byteLength: number,
      options: { maxByteLength: number },
    ) => ArrayBuffer & { resize(byteLength: number): void };
    const Resizable = ArrayBuffer as unknown as ResizableBufferCtor;

    const buffer = new Resizable(CANONICAL_DIGEST_BYTES, {
      maxByteLength: CANONICAL_DIGEST_BYTES * 2,
    });
    const view = new Uint8Array(buffer);
    view.fill(0xcd);
    expect(() =>
      idPayload(
        "ExprStmt",
        [],
        arrayWithGetter(() => {
          buffer.resize(CANONICAL_DIGEST_BYTES - 1);
          return view;
        }),
      ),
    ).toThrow(RangeError);
  });

  test("a non-Uint8Array masquerading as a digest is refused", () => {
    const fake = {
      length: CANONICAL_DIGEST_BYTES,
      byteLength: CANONICAL_DIGEST_BYTES,
    } as unknown as Uint8Array;
    expect(() => idPayload("ExprStmt", [], [fake])).toThrow(RangeError);
  });

  test("a subclass cannot lie about its size through `length` or `byteLength`", () => {
    // `out.set` reads the real size from the internal slot, so a check that
    // reads the overridable getter writes a short value plus zero padding into a
    // canonical-width slot — a wrong content id, silently. Found by the panel's
    // second reviewer; `byteLength` survived the first fix and this closes it.
    class LyingLength extends Uint8Array {
      override get length() {
        return CANONICAL_DIGEST_BYTES;
      }
    }
    class LyingByteLength extends Uint8Array {
      override get byteLength() {
        return CANONICAL_DIGEST_BYTES;
      }
    }
    expect(() => idPayload("ExprStmt", [], [new LyingLength(CANONICAL_DIGEST_BYTES - 1)])).toThrow(
      RangeError,
    );
    expect(() =>
      idPayload("ExprStmt", [], [new LyingByteLength(CANONICAL_DIGEST_BYTES - 1)]),
    ).toThrow(RangeError);
    // An honest subclass still works — and Node's Buffer is a real one, so use
    // it rather than a lying class that happens to be the right size.
    const honest = Buffer.alloc(CANONICAL_DIGEST_BYTES, 0x77);
    expect(honest).toBeInstanceOf(Uint8Array);
    expect(Array.from(idPayload("ExprStmt", [], [honest]))).toEqual(
      reference("ExprStmt", [], [digest(0x77)]),
    );
  });

  test("a prototype-spoofed typed array is refused", () => {
    // `instanceof` trusts the prototype chain, so swapping it satisfies the
    // check while the data is still eight-byte elements: `out.set` copies a few
    // converted values and leaves zeros. The base refused this (it read `.length`,
    // which is 4), so accepting it was a regression, not a pre-existing gap.
    // Caught by the second reviewer on the re-review, after the first had
    // already called the branch mergeable.
    const spoofed = new Float64Array(CANONICAL_DIGEST_BYTES / Float64Array.BYTES_PER_ELEMENT);
    spoofed.fill(1);
    Object.setPrototypeOf(spoofed, Uint8Array.prototype);
    expect(spoofed instanceof Uint8Array).toBe(true);
    expect(() => idPayload("ExprStmt", [], [spoofed as unknown as Uint8Array])).toThrow(RangeError);
  });

  test("a Proxy wrapping a real digest is refused rather than half-read", () => {
    // Covers the `catch` in the size probe: a Proxy has no internal slot, so the
    // intrinsic getters throw and the value is refused. Without the catch this
    // escapes as a TypeError instead of the coded RangeError.
    const proxied = new Proxy(digest(0x33), {});
    expect(() => idPayload("ExprStmt", [], [proxied])).toThrow(RangeError);
  });

  test("a non-string kind is refused rather than memoized by identity", () => {
    // The memo is a Map, so a non-primitive kind is keyed by OBJECT IDENTITY:
    // a stateful `toString` is coerced ONCE and every later call replays the
    // first coercion, while the pre-hoist encoder re-coerced every time. Same
    // argument, different bytes — and the cache would retain the object.
    let coercions = 0;
    const stateful = {
      toString() {
        coercions++;
        return coercions === 1 ? "A" : "B";
      },
    };
    expect(() => idPayload(stateful as unknown as string, [], [])).toThrow(RangeError);
    expect(coercions).toBe(0);
  });

  test("a boxed non-integer count is refused before anything allocates", () => {
    // `new Array(...)` and the atom loop both run before the first uvarintSize,
    // so a boxed Infinity reached them and exhausted the heap rather than
    // raising. The counts are validated at capture for that reason.
    const boxed = { length: new Number(Infinity) } as unknown as readonly string[];
    expect(() => idPayload("Ident", boxed, [])).toThrow(RangeError);
    const boxedChildren = { length: new Number(Infinity) } as unknown as readonly Uint8Array[];
    expect(() => idPayload("Ident", [], boxedChildren)).toThrow(RangeError);
  });

  test("a sparse hole among the children is refused", () => {
    // Probed during the fix waves but never given a name of its own, so a later
    // simplification of the digest check could drop it without a red test.
    const sparse: Uint8Array[] = [];
    sparse.length = 2;
    sparse[0] = digest(0x11);
    expect(() => idPayload("ExprStmt", [], sparse)).toThrow(RangeError);
  });

  test("a digest whose buffer is detached on the way out is refused", () => {
    const buffer = new ArrayBuffer(CANONICAL_DIGEST_BYTES);
    const view = new Uint8Array(buffer);
    expect(() =>
      idPayload(
        "ExprStmt",
        [],
        arrayWithGetter(() => {
          structuredClone(buffer, { transfer: [buffer] });
          return view;
        }),
      ),
    ).toThrow(RangeError);
  });

  test("a non-string atom is refused rather than encoded as a phantom", () => {
    // The quietest failure in the file, and the last unvalidated value in it.
    // `TextEncoder.encode(undefined)` takes the `""` DEFAULT PARAMETER, so a
    // missing atom encodes as an EMPTY one under a count that still says two —
    // a different content id for the same input, with nothing raised. Reached by
    // a real array that shrinks while it is walked, or a plain sparse hole.
    const shrinking = ["a", "b"];
    Object.defineProperty(shrinking, "0", {
      get() {
        shrinking.length = 1;
        return "a";
      },
      configurable: true,
    });
    expect(() => idPayload("Ident", shrinking, [])).toThrow(RangeError);

    const sparse: string[] = [];
    sparse.length = 2;
    sparse[0] = "a";
    expect(() => idPayload("Ident", sparse, [])).toThrow(RangeError);

    // Coercion is refused too: the pre-hoist encoder turned 42 into "42", which
    // is an atom nobody authored. Nothing in the repo relied on it.
    expect(() => idPayload("Ident", [42 as unknown as string], [])).toThrow(RangeError);
  });

  test("a real array that shrinks itself mid-write is refused, not zero-filled", () => {
    // The array fence stops a lying `length` GETTER, but a real array can still
    // shrink during the walk if reading an element mutates it. The count is
    // therefore captured once: the write loop runs the length the buffer was
    // sized for, and the missing element fails the write-adjacent check. Re-read
    // the length instead and the loop ends early, leaving the tail of an
    // already-sized buffer as zeros — a wrong content id, silently.
    const digests = [digest(0x11), digest(0x22)];
    Object.defineProperty(digests, "0", {
      get() {
        digests.length = 1;
        return digest(0x11);
      },
      configurable: true,
    });
    expect(() => idPayload("ExprStmt", [], digests)).toThrow(RangeError);
  });

  test("only canonical arrays are accepted, so iteration cannot diverge", () => {
    // The hoisted encoder INDEXES where the pre-hoist one used `for…of`, so an
    // arraylike whose `length` and iterator disagree encodes differently under
    // the two — both returning, neither raising, which is a different content id
    // for the same argument. Rather than one guard per spelling (a lying length
    // getter, a boxed Infinity that exhausted the heap, a count that shrinks
    // after sizing), the parameters are fenced to real arrays once. They were
    // already TYPED as arrays; this makes it checked.
    const digests = [digest(0x11)];
    const arraylike = { length: 1, 0: digest(0x11) } as unknown as readonly Uint8Array[];
    expect(() => idPayload("ExprStmt", [], arraylike)).toThrow(RangeError);
    expect(() =>
      idPayload("Ident", { length: 1, 0: "x" } as unknown as readonly string[], []),
    ).toThrow(RangeError);
    // Boxed and non-integer lengths are the same refusal now, not a loop.
    expect(() =>
      idPayload("Ident", { length: new Number(Infinity) } as unknown as readonly string[], []),
    ).toThrow(RangeError);
    // A Proxy over a REAL array still passes the fence, and still works.
    expect(Array.from(idPayload("ExprStmt", [], new Proxy(digests, {})))).toEqual(
      reference("ExprStmt", [], digests),
    );
    // The exported uvarint keeps its own guard for callers outside this path.
    expect(() => uvarint(Infinity)).toThrow(RangeError);
  });

  test("repeated calls for one kind stay identical (the memo cannot drift)", () => {
    const once = Array.from(idPayload("StrLit", ["hello"], []));
    for (let i = 0; i < 2000; i++) {
      expect(Array.from(idPayload("StrLit", ["hello"], []))).toEqual(once);
    }
  });

  test("many distinct kinds stay correct past any memo bound", () => {
    // The memo is keyed on an unbounded `string` parameter, so it is capped.
    // Everything past the cap must still encode correctly — just uncached.
    for (let i = 0; i < 1000; i++) {
      const kind = `synthetic-kind-${i}`;
      expect(Array.from(idPayload(kind, ["a"], []))).toEqual(reference(kind, ["a"], []));
    }
    // ...and a kind cached before the flood still encodes correctly after it.
    expect(Array.from(idPayload("Ident", ["x"], []))).toEqual(reference("Ident", ["x"], []));
  });
});
