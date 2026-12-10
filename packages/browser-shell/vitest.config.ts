// Shared defaults only; this prevents an invocation from this directory from
// walking up to the repository's multi-project configuration.
import { defineConfig } from "vitest/config";
import {
  sharedTest,
  offDefaultUnder,
  solidForkDefines,
  solidForkTestAliases,
  solidEcosystemInline,
} from "../../vitest.shared";

/**
 * `testTimeout` is measured, not guessed (backlog #165 ④, #870).
 *
 * Nearly every test here builds a served-artifact fixture, and only 5 of them declare a timeout —
 * 73 `await fixture(...)` calls in `entry.test.ts` alone run on vitest's 5 s default. That default
 * measures machine load, not the code: #870 caught `entry.test.ts`'s query-backed forest test
 * failing at 5086 ms with the box at load ~23, and passing at load ~19, on the same tree.
 *
 * Measured 2026-08-16 across the whole package (180 timed tests, box at load ~14, four concurrent
 * lanes): p50 24 ms · p95 563 ms · worst undeclared 1432 ms · worst overall 16398 ms, and that one
 * already declares 30 s. So 30 s is ~20x the worst undeclared observation and matches what this
 * package's own heaviest tests were given by hand. Tests that declare their own still win.
 */
/**
 * SOLID RESOLUTION, FOR ONE TEST AND ON PURPOSE.
 *
 * `authoring-shell.test.ts` hands the shell the REAL `@karst/client-compiler` boot module
 * as the served client library, because in production `importModule(library.url)` evaluates
 * `/m/b3-….js`, whose export is exactly that. Nothing under `browser-shell/src/**` imports the lane
 * and `client-executor-boot.test.ts` still asserts so; this is the test tree reaching across a package
 * edge the way `client-compiler/test/client-boot.test.ts` reaches the other way for the reload-state port.
 *
 * The three entries mirror `client-compiler/vitest.config.ts` and exist because `solid-js` is a
 * workspace alias for `@karst/solid-kernel`, whose entry imports `@solidjs/signals` — a specifier
 * no package.json resolves. They affect only modules that import Solid, which is no existing test
 * in this package. `__DEV__` is Solid's own build flag; its absence is a `ReferenceError` at
 * import, not a slower build.
 */
export default defineConfig({
  root: import.meta.dirname,
  define: solidForkDefines,
  resolve: {
    conditions: ["browser", "import", "module", "default"],
    alias: [
      ...solidForkTestAliases,
      // FILE (disposable-local): an unaliased `solid-js/instrument` can follow a foreign
      // worktree link and load a second test-only reactive core. Chokepoint: this alias roster.
    ],
  },
  test: {
    ...sharedTest,
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/browser-shell")],
    testTimeout: 30_000,
    server: { deps: { inline: solidEcosystemInline } },
  },
});
