import { describe, expect, test } from "vitest";
import { CANONICAL_DIGEST_BYTES } from "@karst/crypto";

import { idPayload } from "../src/index";

/**
 * Skipped proving tests for `hardening-ledger.md` rows owned by `@karst/nf-core`
 * A row without one of these is a dropped finding, not a
 * deferral. Un-skipping is how the row is closed.
 */

/**
 * HRD-213 — `idPayload` iterates `atoms` and `childDigests` by INDEX, where the
 * pre-hoist encoder iterated them with `for…of`.
 *
 * For a real array the two are identical, and every production caller passes
 * one: `assignIds` builds `childDigests` from `idToDigest(child.id)` and atoms
 * come from NF construction. For a non-array arraylike whose `length` and
 * iterator disagree, they are not — both encoders return, and they return
 * DIFFERENT bytes, which is a different content id for the same argument. A
 * related shape: `{length: 1, 0: "hi"}` with no iterator encodes now and threw
 * `TypeError: atoms is not iterable` before, so the surface is also more
 * permissive than it was.
 *
 * MOST of this class was retired in-leg by fencing both parameters to
 * `Array.isArray`, which the panel recommended and which refuses every non-array
 * arraylike outright. What remains is the case the fence cannot see: a REAL
 * array carrying its own `Symbol.iterator`. The old encoder would have used it,
 * the new one ignores it, and both return.
 *
 * Filed rather than fixed because what the fix waves were about was SILENCE on a
 * wrong-sized digest, and that is closed — the write-adjacent check refuses
 * short, lying, prototype-spoofed, detached, sparse, wrong-element-width and
 * self-shrinking values. What remains needs a caller that installs a custom
 * iterator on a real array, at `disposable-local`, with a cooperative author and
 * one in-repo call site.
 *
 * Closing it means restoring `for…of` (which reintroduces the two-pass TOCTOU
 * the fix waves closed) or copying at entry (allocation on the hot path this
 * change exists to speed up) — a decision, not a follow-up commit.
 *
 * Found by a review panel; scope corrected by a
 * re-review, which showed it reaches real arrays and not only
 * arraylikes.
 */
describe.skip("HRD-213 · idPayload agrees with itself on any array, or refuses it", () => {
  test("a real array carrying its own iterator cannot yield two different ids", () => {
    // Arrange: a REAL array (so it passes the `Array.isArray` fence) with an own
    // `Symbol.iterator` yielding a different sequence than its indices.
    // Act: encode it, and encode the same logical value as a plain array.
    // Assert: either the two payloads are byte-identical, or the arraylike is
    // refused with a RangeError — never two valid, differing payloads.
  });

  test("a self-mutating iterator cannot desync the encoding from the sizing", () => {
    // Arrange: a real array whose iterator mutates it partway through.
    // Act: encode it.
    // Assert: byte-identical to the plain-array encoding, or refused.
  });
});

describe("idPayload closed input-shape controls", () => {
  test("refuses a non-array atoms value", () => {
    expect(() => idPayload("Module", { length: 0 } as unknown as string[], [])).toThrow(
      "atoms must be an array",
    );
  });

  test("refuses a non-array child-digest value", () => {
    expect(() => idPayload("Module", [], { length: 0 } as unknown as Uint8Array[])).toThrow(
      "childDigests must be an array",
    );
  });

  test("refuses a sparse atom array", () => {
    expect(() => idPayload("Module", new Array<string>(1), [])).toThrow("atom 0 must be a string");
  });

  test("refuses a child digest that is not exactly the canonical width", () => {
    expect(() => idPayload("Module", [], [new Uint8Array(CANONICAL_DIGEST_BYTES - 1)])).toThrow(
      `child digest must be ${CANONICAL_DIGEST_BYTES} bytes`,
    );
  });
});
