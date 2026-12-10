// Karst fork: `Owner._idParent` (README "Recorded change set", owner.ts / types.ts row).
// `childId` walks a TRANSPARENT owner through `_idParent` before `_parent`, and falls back to the
// upstream walk when that reaches no id, so the field can redirect id allocation but never makes
// the kernel throw where upstream would not.
import { describe, expect, it } from "vitest";
import { createOwner, createRoot, getNextChildId, runWithOwner } from "../signals/src/index.js";
import type { Owner } from "../signals/src/core/types.js";

/** A transparent owner created under `parent`, i.e. sharing its id and counter upstream. */
function transparentUnder(parent: Owner): Owner {
  return runWithOwner(parent, () => createOwner({ transparent: true }))! as Owner;
}

function rootWithId(id: string | undefined): Owner {
  return createRoot(() => runWithOwner(null, () => createOwner(id === undefined ? undefined : { id }))! as Owner);
}

describe("Owner._idParent", () => {
  it("unset: a transparent owner allocates from its parent's counter, as upstream", () => {
    const parent = rootWithId("a");
    const owner = transparentUnder(parent);
    expect(owner.id).toBe("a");
    expect(getNextChildId(owner)).toBe("a0");
    expect(getNextChildId(parent)).toBe("a1");
  });

  it("set: a transparent owner allocates from its hydration parent's counter instead", () => {
    const parent = rootWithId("a");
    const hydrationParent = rootWithId("b");
    const owner = transparentUnder(parent);
    owner._idParent = hydrationParent;
    expect(getNextChildId(owner)).toBe("b0");
    expect(getNextChildId(hydrationParent)).toBe("b1");
    // The disposal parent's counter is untouched.
    expect(getNextChildId(parent)).toBe("a0");
  });

  it("walks through a chain of transparent hydration parents", () => {
    const top = rootWithId("c");
    const middle = transparentUnder(rootWithId("x"));
    middle._idParent = top;
    const owner = transparentUnder(rootWithId("y"));
    owner._idParent = middle;
    expect(getNextChildId(owner)).toBe("c0");
  });

  it("falls back to the upstream walk when the hydration parent has no id", () => {
    const parent = rootWithId("a");
    const owner = transparentUnder(parent);
    owner._idParent = rootWithId(undefined);
    expect(getNextChildId(owner)).toBe("a0");
  });

  it("is ignored on a non-transparent owner", () => {
    const owner = rootWithId("a");
    owner._idParent = rootWithId("b");
    expect(getNextChildId(owner)).toBe("a0");
  });

  it("still throws where upstream throws: no id on either walk", () => {
    const owner = transparentUnder(rootWithId(undefined));
    owner._idParent = rootWithId(undefined);
    expect(() => getNextChildId(owner)).toThrow(/without an id/);
  });
});
