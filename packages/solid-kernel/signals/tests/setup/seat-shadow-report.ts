// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/setup/seat-shadow-report.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

/**
 * Reader-seat shadow reporter (S0, documentation/archive/plans/reader-seat-rebuild.md
 * §3–§4). Loaded as a vitest setup file when `SEAT_SHADOW_REPORT=<file>` is
 * set: after each test file, the shadow's record (`globalThis.__SEAT_SHADOW__`,
 * installed by `src/core/seat.ts` under `__TEST__`) is appended to the file
 * as one JSON line and reset. `scripts/seat-shadow-summary.mjs` aggregates.
 *
 * `SEAT_SHADOW_STRICT=1` makes the shadow throw at the first disagreement
 * instead (the failing test names the row).
 */
import { appendFileSync } from "node:fs";
import { afterAll, beforeAll, expect } from "vitest";

const file = process.env.SEAT_SHADOW_REPORT;
if (process.env.SEAT_SHADOW_STRICT) (globalThis as any).__SEAT_SHADOW_STRICT__ = true;
if (process.env.SEAT_SHADOW_TRACE)
  (globalThis as any).__SEAT_SHADOW_TRACE__ = process.env.SEAT_SHADOW_TRACE;

beforeAll(() => {
  (globalThis as any).__SEAT_SHADOW__?.reset();
});

afterAll(() => {
  const shadow = (globalThis as any).__SEAT_SHADOW__;
  if (!file || !shadow) return;
  const report = shadow.report();
  appendFileSync(file, JSON.stringify({ file: expect.getState().testPath, ...report }) + "\n");
  shadow.reset();
});
