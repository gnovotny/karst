// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/store/optimistic-arrangement-return-raw-4906.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

import { expect, it } from "vitest";
import { createOptimisticStore, createRoot, flush } from "../../src/index.js";

// A derive that writes a row and then returns the store's own raw value: the
// return is the answer, over the write.
it("a derive's return of the raw list answers over its own draft write", () => {
  const value = Object.freeze({ a: 1 });
  const seed = [value];
  const [state] = createRoot(() =>
    createOptimisticStore(
      (draft: any) => {
        draft[0] = Object.freeze({ a: 2 });
        return seed;
      },
      seed as any,
      { shallow: true } as any
    )
  );
  flush();
  expect(state[0]).toBe(value);
});
