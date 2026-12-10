// packages/nf-effects/vitest.config.ts — shared defaults only (`vitest.shared.ts`).
//
// Every package carries this file even when it adds nothing of its own. Without it, `vitest` run
// from inside the package finds no local config, walks UP, and captures the root `projects` config
// — which then resolves its project paths against the package directory and dies. A local config
// stops the upward walk, so `pnpm --filter <pkg> test` collects exactly this package.
import { defineConfig } from "vitest/config";
import { sharedTest, offDefaultUnder } from "../../vitest.shared";

export default defineConfig({
  root: import.meta.dirname,
  test: {
    ...sharedTest,
    // The transition-analysis suites are CPU-bound by construction: a budget-refusal test has to
    // build an input LARGER than the production budget to trip it (65_536 interpretation steps is a
    // ~131KB source string; 4_096 scope bindings is a 4_097-declaration module), and the expense is
    // in normalizing that source. 247 tests in one file spend ~58s of CPU between them.
    //
    // The assertions are fully deterministic — a coded `KST_UNSUPPORTED_SOURCE_FORM` refusal, no timing in any of them —
    // so vitest's 5s default is measuring machine load, not the code. Under the sharded lane two
    // tests tripped it; under heavier load a THIRD did, one that had passed both full runs. That is
    // why the bound is set per project rather than per test: I tried enumerating the affected tests
    // first and the set was not enumerable by observation. The honest scope is the package.
    //
    // This is a LIVENESS bound, not a perf gate, and not a flake papered over: the same file passes
    // 247/247 when run alone, and lowering this would detect no regression — it would only fail on a
    // busy runner. Performance is priced by the `latency` job. Same reasoning and precedent as
    // `packages/catalog/vitest.config.ts`'s 20s.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/nf-effects")],
  },
});
