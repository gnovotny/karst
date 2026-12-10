// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/visibility-oracle.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

/**
 * Visibility oracle runner — see visibility-oracle.states.ts for the states
 * and the reader/cell vocabulary.
 */
import { runOracle } from "./visibility-oracle.harness.js";
import { STATES } from "./visibility-oracle.states.js";
runOracle("visibility oracle (A7, A15, A16, A17, A18, A19, A24, A26, A27, A29, A32)", STATES);
