// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/runWithOwner.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check
// @new-seam: packages/solid-kernel/README.md

import {
  createErrorBoundary,
  createRenderEffect,
  createRoot,
  flush,
  getOwner,
  runWithOwner,
  type Owner
} from "../src/index.js";

it("should scope function to current scope", () => {
  let owner!: Owner | null;

  createRoot(() => {
    owner = getOwner()!;
    owner._context = { foo: 1 };
  });

  runWithOwner(owner, () => {
    expect(getOwner()!._context?.foo).toBe(1);
  });
});

it("should return value", () => {
  expect(runWithOwner(null, () => 100)).toBe(100);
});

it("should handle errors", () => {
  const error = new Error(),
    handler = vi.fn();

  let owner!: Owner | null;
  createRoot(() => {
    const b = createErrorBoundary(
      () => {
        owner = getOwner();
      },
      err => handler(err())
    );
    b();

    runWithOwner(owner, () => {
      createRenderEffect(
        () => {
          throw error;
        },
        () => {}
      );
    });

    b();
  });
  flush();
  expect(handler).toHaveBeenCalledWith(error);
});
