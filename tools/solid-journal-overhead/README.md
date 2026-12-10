# solid-journal-overhead — wiring journal overhead measurement

Measures the cost of the `@karst/solid-kernel` wiring journal (doc 95 §8.1) on the in-tree fork.
The spike's prototype, fixtures and rescued probes are gone; the journal lives in
`packages/solid-kernel/signals/src/wiring/`, its fixtures in
`packages/solid-kernel/test/wiring-journal.test.ts`, and history keeps the rest.

```bash
pnpm --dir tools/solid-ecosystem-diff install            # build.mjs borrows solid-ecosystem-diff's esbuild
node tools/solid-journal-overhead/build.mjs
node --expose-gc tools/solid-journal-overhead/measure.mjs
```

- `build.mjs` bundles three prod arms (`__DEV__` off) into `dist/measure/dist-<arm>/index.js`:
  **fork** (tree, journal not imported), **flagged** (journal installed at the default cap) and
  **flagged-cert** (flagged with certification mode on).
- `measure.mjs` runs W1–W4 in alternating order over 21 rounds via `inherited/workload.mjs`,
  prints medians and minimums against fork, measures memory per 1k cascade transactions, and writes
  `dist/results.json`.

Nothing here is installed by the workspace or enrolled in a typecheck program.
