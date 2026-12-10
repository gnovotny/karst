// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/visibility-oracle-store.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

/**
 * Store visibility oracle runner — see visibility-oracle-store.states.ts for
 * the states.
 */
import { runOracle } from "./visibility-oracle.harness.js";
import { STATES } from "./visibility-oracle-store.states.js";
runOracle("visibility oracle — stores (A9, A17, A18, A19, A25, A29, A32, CS/OS rules)", STATES);
