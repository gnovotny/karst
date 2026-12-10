// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/solid/test/package-exports.spec.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check
// @new-seam: packages/solid-kernel/README.md

import { createRequire } from "node:module";
import { expect, test } from "vitest";

const require = createRequire(import.meta.url);

test("generated declarations are not public package entry points", () => {
  let errorCode: string | undefined;

  try {
    require.resolve("solid-js/types/server/signals.js");
  } catch (error) {
    errorCode = (error as NodeJS.ErrnoException).code;
  }

  expect(errorCode).toBe("ERR_PACKAGE_PATH_NOT_EXPORTED");
});
