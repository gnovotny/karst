// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/solid/src/attribution.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

/**
 * `solid-js/attribution` — the "why did this run" engine, re-exported from
 * `@solidjs/signals/attribution` so apps never import signals directly.
 *
 * One build for every tier and environment: this file has no wiring of its
 * own, and which engine it resolves to (the real one in dev/observe, the inert
 * twin in prod) is decided where `@solidjs/signals/attribution` is resolved —
 * by the same export conditions that pick the `solid-js` runtime, so the two
 * always agree.
 */
export * from "@solidjs/signals/attribution";
