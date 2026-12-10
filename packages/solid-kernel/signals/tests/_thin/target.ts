// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/_thin/target.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

import { $THIN } from "../../src/store/thin.js";

/** A store's internal record: value nodes on `n`, presence on `h`,
 * structure on `k`, the raw on `v`. */
export const targetOf = (proxy: any): any => proxy?.[$THIN];
