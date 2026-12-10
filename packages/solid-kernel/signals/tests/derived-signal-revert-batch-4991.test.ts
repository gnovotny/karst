// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/derived-signal-revert-batch-4991.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

import { describe, expect, test } from "vitest";
import { createRenderEffect, createRoot, createSignal, flush } from "../src/index.js";

describe("#4991: a derived signal's write after another source reverts in the same batch", () => {
  test("the effect sees the derived write", () => {
    const [a, setA] = createSignal(false);
    const [b, setB] = createSignal(() => false);
    let seen: boolean | undefined;
    createRoot(() => {
      createRenderEffect(
        () => [a(), b()] as const,
        ([, bv]) => {
          seen = bv;
        }
      );
    });
    flush();
    setA(true);
    setA(false);
    setB(true);
    flush();
    expect(b()).toBe(true);
    expect(seen).toBe(true);
  });
});
