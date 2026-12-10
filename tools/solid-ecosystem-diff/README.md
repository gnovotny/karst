# solid-ecosystem-diff — reconstructed stock vs `@karst/solid-kernel`

Ecosystem differential harness for the Solid fork. It builds two (optionally three) production
bundles that differ in **exactly one input** — the source root `solid-js` / `@solidjs/signals`
alias to — mounts each in jsdom, drives 20 scripted interactions through real
`@solidjs/router@2.0.1`, `@kobalte/core@2.1.0`,
`@solid-primitives/event-listener@3.0.0`, and `@floating-ui/dom@1.8.0`, and asserts three things:

1. fork vs reconstructed stock: 0 divergences (full `document.body` HTML, effect order, focus, errors)
2. liveness: the fork allocated `nodeIds >= 100` inside that third-party graph
3. known-good baseline: every stock expectation holds and the stock error log is empty

`--flagged <package-dir>` adds a third source tree, installing its journal when it uses the current
host-configured entrance. The CI gate does not pass it; mutation checks use it explicitly.

## How to run

This directory is its own install root (`pnpm-workspace.yaml` here, not a member of the repo
workspace). The previous `package.json` (dangling `link:../inherited/…`) is in git history.

    pnpm --dir tools/solid-ecosystem-diff install
    node tools/solid-ecosystem-diff/gate.mjs --json

`gate.mjs` reconstructs the pin into a temp dir (so `git apply -R` is not skipped by the worktree),
builds `stock` then `fork`, writes `dist/trace-<arm>.json`, and prints

    { steps, stockVerified, divergences, liveness, baseline }

Exit 0 only when every present assertion holds. `--flagged <dir>` adds the flagged arm.

Lower-level:

    node tools/solid-ecosystem-diff/build.mjs stock && node tools/solid-ecosystem-diff/build.mjs fork
    node tools/solid-ecosystem-diff/run.mjs stock > tools/solid-ecosystem-diff/dist/trace-stock.json
    node tools/solid-ecosystem-diff/run.mjs fork  > tools/solid-ecosystem-diff/dist/trace-fork.json
    node tools/solid-ecosystem-diff/diff.mjs

## Consumer obligations this harness honours

`@karst/solid-kernel`'s README: alias `solid-js` and `@solidjs/signals` into the tree; `define`
`__DEV__`, `__OBSERVE__`, and `__TEST__`; replace the literal `"_SOLID_DEV_"` and `"_SOLID_OBSERVE_"`
with `false`. esbuild `minify` + `treeShaking` are on; the entry imports `nodeIdCount` from the same
instrument module the bundle uses so the counter is not dead-code-eliminated.

`solid-js` is `link:../../packages/solid-kernel` (package name `@karst/solid-kernel`). There is no
registry `solid-js` or `@solidjs/signals` in this lockfile. `@solidjs/web` is the registry
`2.0.5` build — third-party stays on its pre-compiled `default` output (`conditions` omit
`solid`). `@solidjs/web` imports `solid-js/internal`; every arm's esbuild `alias` map carries
an exact `"solid-js/internal"` key alongside `"solid-js"` (a file-path alias target is a prefix
substitution, not a directory to resolve into, so the package-only key alone would remap
`solid-js/internal` to a nonexistent path under `index.ts`).

Karst forces its Solid onto Kobalte and therefore owns the compatibility result. Kobalte 2.1.0
registers its Dialog's dismissable layer when the content ref arrives, so Escape closes the Dialog
on both arms (step `06b-dialog-escape`). Before 2.1.0 it registered in `onSettled`, which stock fired
before the ref committed; the fork waited for the ref (`a7ce18036`), and `diff.mjs` declared that
divergence at steps `06` and `06b`.

## Why this directory is outside the repo workspace

The root `pnpm-workspace.yaml` covers `packages/*` and `harness` only. A local
`pnpm-workspace.yaml` here is the install root under `pnpm --dir tools/solid-ecosystem-diff install` and
holds the pnpm 11 settings (`.npmrc` is auth/registry only; the `package.json` `"pnpm"` field is
ignored). The root `tsconfig.json` includes `tools` with `allowJs` off — every file here is
`.mjs` or `.jsx`. Adding a `.ts` / `.mts` would enrol it in the root typecheck program.

**Upstream pins.** `github.com/solidjs/solid` branch `main` `c6b68980` (`2.0.5`) ·
`@solidjs/router@2.0.1` · `@kobalte/core@2.1.0` ·
`@solid-primitives/event-listener@3.0.0` · `@floating-ui/dom@1.8.0` ·
`@solidjs/web@2.0.5` · `@solidjs/babel-plugin@2.0.4`.
