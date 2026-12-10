// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/solid/test/server/render-root.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

import { createRoot, getOwner } from "../../src/server/index.js";

/**
 * Runs `fn` in a root claimed for `context` the way `@solidjs/web`'s
 * renderers claim theirs: the root owner → the render's context in the
 * process-wide table under `Symbol.for("@solidjs/web/render-roots")`. Calls
 * made outside a render pass — `lazy()`'s `preload()` and `moduleUrl` —
 * resolve their render through it from the caller's owner, never from the
 * global `sharedConfig.context`.
 */
export function inClaimedRender<T>(context: object, fn: () => T): T {
  const g = globalThis as any;
  const key = Symbol.for("@solidjs/web/render-roots");
  const roots: WeakMap<object, object> = g[key] || (g[key] = new WeakMap());
  return createRoot(dispose => {
    const owner = getOwner()!;
    roots.set(owner, context);
    try {
      return fn();
    } finally {
      roots.delete(owner);
      dispose();
    }
  });
}
