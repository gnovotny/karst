// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/getOwner.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check
// @new-seam: packages/solid-kernel/README.md

import { createEffect, createRoot, getOwner, untrack } from "../src/index.js";

it("should return current owner", () => {
  createRoot(() => {
    const owner = getOwner();
    expect(owner).toBeDefined();
    createEffect(
      () => {
        expect(getOwner()).toBeDefined();
        expect(getOwner()).not.toBe(owner);
      },
      () => {}
    );
  });
});

it("should return parent scope from inside untrack", () => {
  createRoot(() => {
    untrack(() => {
      expect(getOwner()).toBeDefined();
    });
  });
});
