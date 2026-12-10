# Upgrading Solid and its ecosystem

One version authority: `catalogs.solid` in `pnpm-workspace.yaml`. Workspace manifests say
`catalog:solid`. Everything else that names a version is derived by
`node scripts/solid-kernel-vendor.mjs sync`, and `check` (check 9, check 10) refuses a copy that
disagrees:

| derived copy | consumer |
|---|---|
| `packages/catalog/src/solid-ecosystem.gen.ts` (`SOLID_ECOSYSTEM`) | `karst create` templates, server-host ABI string, tests that assert versions |
| `packages/catalog/src/solid-ecosystem.gen.ts` (`RELEASE_PATCHES`, from `patchedDependencies`: catalog members' patches and Pi's agent-loop patch, D48) | generated projects' `patches/`: pnpm `patchedDependencies`, npm `postinstall`; the release check's owned patches |
| `packages/karst/release-input-census.json` exact rows | release assembly |
| `tools/solid-ecosystem-diff/package.json` exact pins | the ecosystem diff in the `solid-kernel` CI job (out-of-workspace lockfile) |
| `packages/browser-runtime/image-pins.json` catalog members (version, URL, integrity from `pnpm-lock.yaml`) | the browser image's stock packages, such as the Cloudflare tab build's `@solidjs/signals` |
| `packages/solid-kernel` pin, headers, `package.json` version | the fork (`rebase`) |

Tests and tools import `SOLID_ECOSYSTEM` (TS: `@karst/catalog/solid-ecosystem`; `.mjs`: the
`.gen.ts` file directly). Do not write a Solid version literal anywhere else.

## Steps

Run from the repository root.

1. **Pick versions.** `npm view <name> dist-tags` for each catalog member. `solid-js`,
   `@solidjs/signals` and `@solidjs/web` release together at one version. `@solidjs/babel-plugin`
   and `@solidjs/compiler` are built from the same commit but may lag (2.0.5 ships with compiler
   and babel-plugin 2.0.4); take their latest. Check 9 compares only `solid-js` and the `@solidjs/web` artifacts with
   the catalog.
2. **Edit `catalogs.solid`**, then `pnpm install`. Solid and its ecosystem take their latest release
   (`[HUMAN]` 2026-11-18): `minimumReleaseAgeExclude` names them by name, not version, in
   `pnpm-workspace.yaml` and `tools/solid-ecosystem-diff/pnpm-workspace.yaml` (catalog members,
   `@solid-primitives/*`, `filesystem-routing`, `seroval`). A Solid-family package the install
   refuses for its age, or resolves below its latest, joins both lists by name; pnpm may write a
   version-keyed row into the tool's file, which gives way to the name. Then `pnpm update -r <name>
   --depth 99` re-resolves a transitive one.
   Solid Primitives follow the versions Kobalte pins exactly (`[HUMAN]` 2026-11-18): the
   catalog's primitives match them, and `overrides` hold the transitive ones whose ranged edges would
   resolve past Kobalte's pin (2.1.0: `@solid-primitives/utils` 7.0.1 against `^7.0.0` and `^7.0.1`). A closure with two versions of one package fails release assembly
   (KST_RELEASE_PIN_CONFLICT, the browser and installed-proof lanes), and pnpm `overrides` do not reach the npm
   closure, so they can only hold versions every manifest edge accepts. When Kobalte moves,
   re-derive the set from `pnpm-lock.yaml`'s snapshots.
   Created projects keep pnpm's one-day `minimumReleaseAge` and exempt only `karst` (`[HUMAN]`
   2026-11-18: left as is), so for a day after a bump to a release younger than that, a pnpm
   project install refuses `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`; `installed-proof` (pnpm export
   reopen) and `release-qualification` (pnpm writes the excludes into the project's policy file)
   go red until the youngest pinned package is a day old.
   Copy the new `solid-js` package's `CHEATSHEET.md` over `.agents/skills/solid/CHEATSHEET.md`, unedited, and
   update the version named in that skill's `SKILL.md`.
3. **Rebase the fork:** `node scripts/solid-kernel-vendor.mjs rebase`. It reads the `solid-js`
   `gitHead` from npm, fetches that exact commit, 3-way merges the recorded change set onto it
   (kernel and `web/web.js`), sweeps files upstream deleted, records, re-emits `types/`, and runs
   `sync`.
4. **Resolve conflicts** (`<<<<<<< karst` markers; the list is printed), then
   `node scripts/solid-kernel-vendor.mjs record`. `record` refuses while a marker remains. Re-run
   `record` after any later fork edit, or `check` goes red.
5. **Declaration, frames export and action registry patches** (see below): drop each if upstream fixed it,
   otherwise regenerate it for the new version. A patch keyed to the old version fails `pnpm
   install` (unused patch) and `sync` / `check`.
6. **Solid ecosystem diff lockfile:** `pnpm --dir tools/solid-ecosystem-diff install`.
7. **Gate:** `node scripts/solid-kernel-vendor.mjs check`, the kernel suite
   (`pnpm --filter @karst/solid-kernel exec vitest run`), then `pnpm test` and
   `SOLID_ECOSYSTEM_DIFF=1 pnpm --filter @karst/solid-kernel exec vitest run test/solid-ecosystem-diff.gate.test.ts`.
8. **Solid differential** (`SOLID_DIFFERENTIAL=1`, command in
   `packages/client-compiler/test/differential/README.md`). Two checked-in pins follow the compiler:
   `stock-babel.sha256` (stock babel output of the fixture) and `leave-set.json` (nodes a clean
   teardown removes). If either reds, diff the old and new babel output of `fixture/main.tsx` and the
   leave-set keys. Update `stock-babel.sha256` only when the diff is compiler output, and regenerate
   `leave-set.json` with `write-leave-set.mjs` only when both arms change the same way and no key
   kind is lost (rc.11: `_$scope` around each dynamic insert, one more `computed` per owner). An
   arm may also change differently when each changed key class is traced to an upstream structural
   change and the leftover counts (kept, disposed-but-linked, extras) stay 0; write the trace into
   the commit (rc.15: the boundary's `_disabled` signal became a plain field, and the attribute
   spread now answers the children presence check, so client rows lose two signals each).
   The walker reads private graph fields: so do the kernel's own `wiring/walker.ts`,
   `wiring/journal.ts` and `core/instrument.ts`. Grep all four for each field the core removes.

## Where an upstream change lands

- **New `solid-js/<sub>` subpath:** add one export to `packages/solid-kernel/package.json`. Vitest
  aliases (`vitest.shared.ts`), release assembly's import rewrite, the client-executor test
  esbuild helper (`test/solid-fork-esbuild.ts`), and emitted declarations derive from it. Hand-written
  esbuild aliases in `library-bundle.ts` and `module-executor.ts` still need an exact entry: an
  esbuild prefix alias maps `solid-js/x` to `.../index.ts/x`. Release assembly's client-executor
  bundle (`bundleClientExecutorRuntime`, `exact-solid-runtime-externals`) needs it as an external,
  or the bundle carries a second copy of the module (rc.15 `solid-js/internal/container-trace`
  duplicated the hydration module).
- **Export removed upstream that Karst or a dependency still needs** (rc.15: the `@solidjs/web`
  frames names): a `pnpm patch` of the installed package, recorded in `patchedDependencies`; `sync`
  ships it to generated projects through `RELEASE_PATCHES`. The same mechanism carries third-party
  ecosystem repairs (`@kobalte/core`: HoverCard listener cleanup, NavigationMenu mount). A patch
  keyed to an old version fails install, so each move re-derives or drops it. Kobalte's build names
  its `.js`, `.jsx` and `.d.ts` chunks by hash: on a move, find each patched function's new chunk by
  name, apply the old patch with each renamed chunk mapped to its new name, and hand-port any hunk
  whose compiled code changed. Diff each patched chunk between the two versions with region comments
  and imports stripped: a hunk upstream now covers is dropped (2.1.0: DateField's commit of a
  completed day). Then `pnpm patch` / `pnpm patch-commit` and `sync`. The
  vendored `web/web.js` and `web/server.js` stay vendored with their change sets.
- **New DEV check in a primitive** (rc.15 `PRIMITIVE_IN_EFFECT_CALLBACK`): it fires in product
  paths that create owners or roots lazily. Create long-lived roots under a permanent owner made at
  import, and run probes at module evaluation rather than on first use.
- **Upstream moves who publishes a global** (rc.14: `_$HY.fr` only from
  `enableServerComponentHydration()`): the fork's hooks on that object then silently no-op. The
  kernel README change-set rows name each such global; re-check them against the new install path.
- **New export in `solid-js`, `@solidjs/web` or `@solidjs/signals`:** the base library star-exports
  all three. A name two of them export from different bindings is ambiguous, and esbuild drops it
  silently; `library-bundle.test.ts` then fails its superset case. Add the name to
  `SOLID_WRAPPED_SIGNALS_EXPORTS` in `library-bundle.ts`, which re-exports it from `solid-js`.
- **New compile flag** (`__DEV__`, `__OBSERVE__` style): `solidForkDefines` in `vitest.shared.ts`,
  plus each production `define`.
- **New string token** (`"_SOLID_DEV_"`, `"_SOLID_OBSERVE_"`): unreplaced, a token is a truthy string
  (since rc.11 the entries then crash at import in the dev console footer). The one shared plugin is
  `solidBuildTokensPlugin` in `packages/karst/scripts/solid-build-tokens.mjs`: release assembly's
  `buildExecutables` and `transpileSolidKernel` apply it by default, and every script or test that
  esbuild-bundles kernel source uses it. The product compilers keep their own copies, which must
  follow: `library-bundle.ts` (`SOLID_BUILD_TOKENS`), `module-executor.ts` (`solidProductionTokens`)
  and `browser-shell/build.mjs`.
- **Frames wire change** (rc.21 #4154, typed chunks became keyed batches): the producer is
  `client-compiler/src/server/ui-render.ts`, the envelope `atlas/src/ui-delivery-protocol.ts` and
  `app-host/src/ui-frame-delivery.ts`, the admission `browser-shell/src/project-ui-native-guard.ts`,
  and the level's error routing `client-runtime/src/image/ui-route-navigation.ts`. The call-site map
  at the top of upstream's `frames/src/frame-sink.ts` lists every key. The guard refuses a key it
  does not recognise, so a new record kind reds its tests instead of reaching the page unchecked.
- **Fields the forwarder boundary mirrors:** `client-runtime/src/claimant-boundary.ts` stands in for
  a kernel `Boundary`. A field the kernel starts reading on a chain, or a changed type (rc.21:
  `_readers` became a Map, `_reveal` is read), reds `retained-child-boundary.test.tsx` with a
  TypeError and takes much of client-runtime with it.
- **Exact peers on an older Solid** (Kobalte alpha.4 peered on rc.16): pnpm needs a
  `peerDependencyRules.allowedVersions` row in `pnpm-workspace.yaml`, and npm refuses with
  ERESOLVE unless `npmOverrides` in `create-templates.ts` holds `solid-js` and `@solidjs/web` at the
  catalog pin. Check `eject-v5.test.ts` and `bin.test.ts`.
- **Vite plugin option renames** (next.56: `start.instrument` to `start.serverSetup`, `start.node`
  to `start.nodeServer`, `serverFunctions.configure` to `serverFunctions.serverSetup`): the plugin
  throws at config load, so only an export build finds them. Run `eject-native.test.ts`.
- **Lock divergence between pnpm and npm:** `build-payload.mjs` refuses a starter lock whose edges
  differ from the root lockfile, which aborts the whole browser lane before any test runs. If a
  package resolves to two versions at the root, `pnpm dedupe` first. An optional peer keeps its old
  version through `dedupe` (2.0.4: `@solidjs/vite-plugin`'s `@solidjs/babel-plugin` stayed 2.0.3, and
  npm refused the starter with ERESOLVE); re-resolve it with `pnpm update -r --depth 99 <name>`.
- **Same-day release and npm's cache:** the payload's npm steps run `--prefer-offline`, so a
  package list cached before the release lacks it. Optional native packages then drop out of the
  starter lock silently and `npm ci` fails `Missing: @solidjs/compiler-<platform>@ from lock file`.
  Refresh each with `npm view <name>@<version> version --prefer-online`.
- **New frames client defaults** (rc.21 deferred hydration): `installServerComponents` adopts them
  silently. Read upstream's `frames/src/client.ts` between the tags, not only its changelog.
- **`@lucide/solid` bump:** run `node scripts/gen-lucide-icons.mjs` (the template icon-name list,
  outside `sync`). Lucide renames per-icon subpaths in minor releases (1.75: `*-alert` and
  `*-warning` became `*-exclamation-point`); root named exports keep the old names as aliases, but
  `@lucide/solid/icons/<old-name>` imports fail typecheck. The counts in `lucide-generator.test.ts`
  and `catalog-ssr-export.test.ts` follow the package. A new source shape (1.88: each icon a JSX
  component over `useLucideIcon`, `types` a nested export condition) fails the library partition's
  extractor (`client-compiler/src/compile/lucide-extract.ts`, KST_CLIENT_COMPILE_FAILED "is not a
  known icon file") and `scripts/gen-lucide-icons.mjs`; both accept only the pinned shapes.
- **New Babel plugin option or default** (2.0.0: `lowerShow`, production `<Show>` compiled to a
  ternary): `JSX_BACKEND_OPTIONS` in `client-compiler/src/compile/contracts.ts` must keep `Show`
  and `For` as component calls, or the `_$at` site wrappers have nothing to wrap
  (`identity-transform.test.ts` step 4 reds). Read the plugin CHANGELOG between the tags.
- **New compiled-output import** (2.0.0: `heldRead` in grouped effects with a stateful prop): the
  interpreter adapter (`client-runtime/src/shared-client-adapter.ts`, `bindDynamics`) mirrors the
  compiled effect shape, so port the new behaviour there and bind the name in `WEB_FUNCTIONS`.
- **Transitive type package moved** (2.0.0: `csstype` from `solid-js` to `@solidjs/web`): the
  installed-checker fixtures in `ts-checker/test` resolve it from the package that now depends on it.
- **Stores wrap more values** (2.0.1 `e57fc3f`: frozen plain objects and arrays wrap like unfrozen
  ones): a store wraps a nested object once for all plain stores, so any object two plain stores
  hold shows one store's `reconcile` writes in the other. `markRaw` keeps an object a leaf. Chat's
  application stores adopt the channel's frozen, structure-sharing states through `adoptRaw`
  (`chat/src/conversations.tsx`); `program-conversation.test.tsx` reds without it.
- **Hydration script bytes** (2.0.4: event capture records the original target): the gateway
  admits exactly `UI_BOOTSTRAP_HYDRATION_SCRIPT_V1` (`app-host/src/ui-bootstrap-protocol.ts`), so
  every SSR document fails with KST_SSR_BOOTSTRAP_UNAVAILABLE `invalid-host-answer`
  (`ssr-bootstrap-browser.test.ts`). `ui-bootstrap.test.ts` (app-host default lane) names the new
  bytes; copy them from `generateHydrationScript()` in `@solidjs/web/dist/server.js`.
- **Server response helper wire text** (2.0.4: `revalidate: []` writes `X-Revalidate: ,`, not an
  empty value): Karst carries the raw text; Router and `revalidateSelectionMatcher` read both as no
  keys. `module-authored-throw.test.ts` and `shared-server-execution.test.ts` pin it.
- **Store engine replaced** (2.0.5 #4906: `store/thin.ts` replaces `store/{store,target}.ts`):
  `rebase` conflicts on every fork hunk in the old files; re-port each onto the new engine, test
  first. The raw object is the store's identity and is never mutated (`targets`), public `$TARGET`
  answers undefined, and the engine reads its target through `$THIN`. Grep `wiring/{walker,journal}.ts`,
  `core/instrument.ts` and `client-compiler/test/differential/walker.mjs` for removed private
  fields. `seed-unobserved-store.test.ts` and `signal-continuity-install.test.tsx` cover the seed.
- **Cleanup writes refused** (2.0.5 a3df43a: a setter, store setter, `refresh` or action in
  `onCleanup` throws REACTIVE_WRITE_IN_OWNED_SCOPE in development): catalog, Kobalte and Helm tests
  red at disposal. Return the cleanup from `onSettled` or an effect instead, mark the signal
  `ownedWrite`, or drop a write that nothing reads after disposal. Fork code that runs
  effect-returned cleanups calls `enterDisposal(false)` and hands its result to `exitDisposal`.
- **Error boundary keep rule** (2.0.5 D-38: an error boundary keeps a reader only when no inner
  error boundary handles it): the fork's `erroredOf` skips a `passThrough` boundary that passes the
  error by; `test/error-pass-through.test.ts` reds without it.
- **Streamed failure shape** (2.0.5 cf3006c: a `<Loading>` failing after the shell with no server
  `<Errored>` keeps its fallback; no empty `<template id e>`): the kernel forks this back
  (`web/server.js` row in `packages/solid-kernel/README.md`), since a late boot never claims the kept
  fallback. `ui-render.test.ts` (slow lane) pins the `<template id e>` wire text.
- **Entry `Link` headers** (2.0.5): `registerEntryAssets` appends them only for an object manifest
  under a request event. Karst's SSR adapter passes a function manifest, so its documents carry none.
- **New third-party package importing `solid-js`:** `solidEcosystemInline` in `vitest.shared.ts`.
- **Upstream test that reads `dist/` or is flaky on stock:** add it to `OMITTED` in the vendor script
  with the reason, then re-run `rebase` (it drops the file and records). 2.0.0 added two that import
  `../dist/{prod,observe,dev}` builds.

## Declaration patch (`patches/solid-js@<version>.patch`)

**Problem.** Published `solid-js@2.0.0-rc.9` declarations do not typecheck. Upstream builds them
with `stripInternal: true` (`<solid-repo>/packages/solid/tsconfig.build.json`) and marks some declarations
`@internal`, but `src/index.ts` and `src/server/index.ts` still re-export those names. The emitted
`types/index.d.ts` then re-exports names that its sibling files no longer declare:

    types/index.d.ts(3,10): error TS2305: Module '"./client/core.js"' has no exported member '$DEVCOMP'.
    types/index.d.ts(8,10): error TS2305: Module '"./client/hydration.js"' has no exported member 'sharedConfig'.
    ... createErrorBoundary, createLoadingBoundary, createRevealOrder; server: ROOT_ERROR_HOOK

The verdict lane typechecks the installed declaration closure without `skipLibCheck`, so every
verdict failed with KST_TYPE_CHECKER_FAILED. rc.5 through rc.8 are whole. Router `next.25+` requires rc.9. rc.11 still
has the same six missing names; its patch replaces the same three files.

rc.13 fixes the client declaration exports by publishing typed renderer seams in `solid-js/internal`.
Only server `ROOT_ERROR_HOOK` remains stripped while its entry re-exports it. The patch (unchanged in
substance through rc.15) restores that one symbol in `types/server/signals.d.ts`, the line upstream's
`stripInternal: false` emission carries, and re-exports `createErrorBoundary`, `createLoadingBoundary`,
and `createRevealOrder` from the internal declarations on `types/index.d.ts`, preserving Karst's
accepted authoring API. It does not carry the old three complete declaration replacements.

**Repair.** The patch adds only the declarations that published re-exports need, taken from
upstream's own `stripInternal: false` emission of the pinned commit (rc.9–rc.11 replaced three whole
files). Everything else stays byte-identical to the published package. The workspace
applies it through `patchedDependencies`; `sync` copies it into `RELEASE_PATCHES`, and `karst
create` writes it into generated projects. pnpm projects apply it through `patchedDependencies`.
npm has no equivalent, so npm projects run `<project>/patches/apply.mjs` from `postinstall`. The script applies
each hunk at its exact position to the matching installed version, leaves an already-patched file
alone, and stops the install when a file matches neither side. pnpm must not use the script: its
`node_modules` files are hard links into the shared store.

**Regenerate.** Emit the pinned upstream `<solid-repo>/packages/solid/src` with `tsconfig.build.json` twice,
with `stripInternal` on and off. The on-emission must equal the published `types/`. Copy each declaration
that a published re-export needs from the off-emission, then run `pnpm patch solid-js@<version>` and
`pnpm patch-commit`. Check the result by typechecking `types/index.d.ts` and
`types/server/index.d.ts` strictly.

**Remove** it when a release's published types typecheck: delete the `patchedDependencies` row and
the file, run `pnpm install`, then run `sync`.

## Frames export patch (`patches/@solidjs__web@<version>.patch`)

**Problem.** rc.15 (#3961) removed `renderServerComponent` from the `@solidjs/web/frames` server
entry. The function is still in `frames/dist/server*.js`; only the export list dropped it. The
public replacements (`frameTransformResult`, `frameTransformFlightResult`) run a frame only inside a
server-function invocation and pass on only `signal`. A Karst Frame delivery (`ui-render.ts`
`refreshFrame`) needs its own frame id and version, `onError` boundary reports, the lazy-asset
`manifest` and its own streaming bounds (HUMAN ruling D5, `75d55744f^:docs/plan/archive/v1-solid-rc15-port.md` §3).

**Repair.** The patch adds `renderServerComponent` to the export list of `frames/dist/server.js`,
`server.dev.js` and `server.observe.js`, and to `types/frames/server.d.ts` (re-exported from
`./frame-sink.js`). Nothing else changes. It travels like the declaration patch: workspace
`patchedDependencies`, `sync` into `RELEASE_PATCHES`, generated projects (pnpm `patchedDependencies`
with the scoped key quoted; npm `<project>/patches/apply.mjs`).

**Regenerate** on every `@solidjs/web` bump: `pnpm patch @solidjs/web@<version>`, add the name to the
same four export lists, `pnpm patch-commit`, then `sync`. `readReleasePatches` refuses a row keyed to a
version the catalog no longer pins. **Remove** it, as above, when upstream exports the function again
or Karst no longer calls it.

## Action registry patch (`patches/@solidjs__router@<version>.patch`)

**Problem.** A Router `action(fn, name)` created in the browser registers itself in the Router's
module-private `const actions = new Map()` (url to action), which the form-submit delegation reads.
An in-place update that re-runs a module-scope `action(...)` overwrites that entry, and a revert
must put the saved entries back exactly. Neither `dist/index.js` nor `dist/data/index.js` exports
the Map. A patch is used rather than vendoring the Router (about 4,700 lines) into the kernel
(`[HUMAN]` 2026-11-13).

**Repair.** The patch adds one export, `_$actionRegistry` (the `actions` Map), to
`dist/data/action.js`, `dist/data/index.js` and `dist/index.js`, and to `dist/data/action.d.ts` and
`dist/data/index.d.ts`. Both package entries carry it: the `default` entry (`dist/index.js`) and the
`solid` entry (`dist/index.jsx`, which re-exports `dist/data/index.js` and is what the library
partition's Router bundle builds from). It also adds `_$onHydrationAdopt(hook)` beside `revalidate`
in `dist/data/query.js` and `dist/index.js`, exported the same way and declared in
`dist/data/query.d.ts`; the `query` read calls the hook with each key it takes from the hydration
payload (`takeHydrationValue`), so a switch can read an entry adopted after it. Nothing else changes.
It travels like the frames export patch.

**Regenerate** on every `@solidjs/router` bump: `pnpm patch @solidjs/router@<version>`, find the
registry (`actions.set(url, fn)` in `toAction`) and the adoption (`takeHydrationValue(key)` in
`query`), add the exports, `pnpm patch-commit`, then `sync`. Check with
`packages/client-runtime/test/image/router-action-registry.test.ts`, the `library-partition` Router
case and the payload cases in `native-router-query-reference.test.ts`. **Remove** it when upstream exports the registry, or when no
Karst code reads `_$actionRegistry`.

## Is it the fork or upstream?

Before debugging a kernel test failure, run it on stock:
`node scripts/solid-kernel-vendor.mjs reconstruct <dir>` writes the pristine pinned tree. Run the
same test file there with the kernel's vitest config. A test that fails on both is upstream's (omit
it with a reason). A test that fails only on the fork is yours.
