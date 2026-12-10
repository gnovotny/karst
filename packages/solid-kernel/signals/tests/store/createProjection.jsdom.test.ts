// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/store/createProjection.jsdom.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check
// @new-seam: packages/solid-kernel/README.md

/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { createProjection, createRoot, createSignal, flush } from "../../src/index.js";

describe("createProjection in jsdom", () => {
  it("does not loop when a draft is logged", () => {
    const [$value, setValue] = createSignal(0);
    let runs = 0;

    createRoot(() => {
      createProjection(
        draft => {
          runs++;
          if (runs > 5) throw new Error("projection looped");
          console.log(draft);
          draft.value = $value();
        },
        { value: 0 }
      );
    });

    expect(runs).toBe(1);
    setValue(1);
    flush();
    expect(runs).toBe(2);
  });
});
