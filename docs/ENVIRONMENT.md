# ENVIRONMENT — runtime, services, secrets, install policy

## Prerequisites

- Node >=24.15.0 <25 || 26.x (`engines`; the repository uses `.nvmrc` 26.13.0, the release of browser-node's pinned Node `lib/`, which the conformance test requires as its oracle). npm 11.x or 12.x and
  pnpm 11.x or 12.x are admitted for products; the repository pins dev-only `npm@12.x` and
  `pnpm@12.x` as proof samples (D22).
- git, zip, Docker (the shared ordinary-test PostgreSQL container and the managed-Postgres
  profile), and system Google Chrome for browser tests (D1).
- Linux util-linux `flock` for the tenant activation publisher, which refuses when its guard lock
  cannot be taken. `pnpm release:local` also uses it to serialize concurrent builds and global
  installs; without it the setup warns and runs unlocked.
- Source watching uses the in-process `chokidar@5.0.0` monitor (`@karst/authoring`); callbacks
  are dirty hints, not reuse proof. No Watchman service is required.

## Services

- **Database:** `karst create` writes `data.database.kind: "sqlite"`, in-process `node:sqlite` with
  no database process and no SQL; a browser host runs it on sqlite-wasm over OPFS, in its own Worker.
  `"pglite"` is project-local Postgres, and stays selectable on a browser host;
  `"postgres-managed"` (direct Postgres) is supported for production and optional local use.
  External Postgres is deferred.
- **Classifier (external, optional):** a model listed in `CLASSIFIER_MODELS` (added only after a
  live classifier evaluation replay), on the provider and model saved in `classifier.json`: TypeSafe
  `jev-1.13.0` (default), OpenRouter `typesafe/jev-1.13`, Vercel AI Gateway `typesafe-ai/jev-1.13.0`,
  OpenCode `jev-1.13` or Cloudflare Workers AI `typesafe/jev`. Pi's `ModelRuntime.classify` supplies
  endpoint, wire format and credential. Limits: 32k input tokens per request (64k on TypeSafe
  direct) and 255 options per Choice. Only classifier routes and helpers call it, from the host;
  nothing is called unless a route is enabled and Pi holds a credential. In the browser runtime,
  OpenRouter goes through the model bridge and the others only over the guest network relay
  (`GUEST_RELAY_HOSTS`); without a relay the call refuses with KST_CLASSIFIER_UNAVAILABLE `egress-unavailable`. Every
  call is logged to `classifier-wire.jsonl` beside `classifier.json` (bodies and usage, never
  headers or credentials).

## Secrets

Secrets come from the environment or a gitignored `.env`; they are never committed, logged or echoed
in CI output. Never `source` an env file that holds a key; load it with a parser (D3).

- **Classifier credential:** the provider's Pi login in `auth.json` (Settings > Providers) or Pi's
  environment variable (`TYPESAFE_API_KEY`, `OPENROUTER_API_KEY`, …; Cloudflare also needs
  `CLOUDFLARE_ACCOUNT_ID`). The host reads it through a read-only Pi runtime; it never enters
  `HelmState`, SSE, telemetry or the wire log.
- **Pi's provider environment:** Pi (chats and the service's own calls) sees only the variables its
  providers read, as `PI_PROVIDER_ENVIRONMENT` lists them, plus the `PI_` prefix and the base
  process variables; never project secrets. A key that a `models.json` entry names by its own
  variable is not passed: put that key in `auth.json` or in `models.json` itself. Page Reset keeps `auth.json`; export excludes it.
- **Storage signing material:** `.karst/storage/signing.json` (private permissions); never commit it.
- **Karst key admin:** `scripts/karst-keys.mjs` creates, tops up, disables, enables and lists Karst keys on
  OpenRouter and syncs the guardrail's allowed models. It reads `OPENROUTER_MANAGEMENT_KEY`,
  `OPENROUTER_KARST_WORKSPACE_ID` and `OPENROUTER_KARST_GUARDRAIL_ID` from `.env`;
  `node scripts/karst-keys.mjs help` lists the commands.

## Host knobs and storage

`ALLOC_PER_REQUEST` (default 4_000_000) · `RESIDUE_DEADLINE_MS` (default 5000).

Local projects enable storage by default with auth off. `karst start`
composes it on the project's SQLite, PGlite or managed database. A SQLite or PGlite project opens its database only
when its accepted image declares collections or server functions, or the database already exists;
otherwise storage requests refuse (KST_STORAGE_ACCESS_DENIED unknown object, KST_STORAGE_REQUEST_INVALID `no-project-database`). Local
quotas: 100,000,000 total bytes, 100,000 objects, 1,000,000 bytes per file, 24-hour pending TTL,
7-day orphan grace, 0.5 pending fraction, 5-minute upload grant TTL. Restarts keep data and signing
material. No substitute user is created.

The standalone host has no quota defaults: it requires `STORAGE_ENABLED=1`, `AUTH_SECRET`,
`STORAGE_MAX_BYTES`, `STORAGE_MAX_OBJECTS`, `STORAGE_MAX_FILE_BYTES`, `STORAGE_PENDING_TTL_MS`,
`STORAGE_ORPHAN_GRACE_MS` and `STORAGE_PENDING_FRACTION`.
None of these defaults admits a non-disposable or externally exposed environment.

## Releases

[Disposable installed test project](guides/testing.md#disposable-installed-test-project) covers
`pnpm release:local` and `karst create` (D24). After installing a newer global release, stop
`karst start`, run the global `karst upgrade [<project-directory>]` (`pnpm exec karst` selects
the project's old version), then restart. Upgrade re-admits current source as a new accepted
revision, keeps history, source and data, and backs up the previous manifest, lockfile and archive
under `.karst/upgrades/`. A retry after acceptance resumes synchronization. It performs no
project-state format migrations.

Release proof is the manual `release-qualification` job, not routine CI:
`node scripts/ci-local.mjs release-qualification --keep` from a clean committed tree. It assembles one
immutable `karst` archive, publishes it to an ephemeral loopback Verdaccio registry (D21) and
creates a pnpm project outside the checkout that runs only its own `node_modules/.bin/karst`.
Public publication is not authorized. **FILE — COMMENT:** before public or external distribution,
select a dependency-byte provenance policy; `packages/karst/release-input-census.json` is only
the release-assembly input list.

npm installs Karst runs are bounded by the release's build time, not pinned. Assembly records
`release-metadata.json` `resolutionCutoff`, the time it started. Each npm install passes it to the
manager child only:

- `pnpm release:local`'s global install, a tool's private release install (`tools/private-release.mjs`,
  `scripts/nf-perf-compare.mjs`, `tools/work-counters/live-edit.mjs`): npm `--before`.
- `karst create` (also `--from-backup`) and `karst upgrade`: `npm_config_before`. npm cannot exclude
  a package, so a registry `karst` widens the cutoff by the build-to-publish gap, to that version's
  publish time as `npm view` reports it under the project's npm config; without that time the
  install fails before upgrade writes anything. The child's `before` replaces a configured `before`
  and `min-release-age` (user or project `.npmrc`), so it is at most either (`npm config get`). The
  manager runs without the terminal.
- Release qualification's npm installs (`tools/standalone-distribution/harness.mjs`): the same,
  read from the staged metadata; the cutoff is the latest publish time of the release and the two
  script fixtures it publishes after the build.

pnpm installs get nothing from Karst. pnpm's own default `minimumReleaseAge` (1440 minutes in pnpm
11 and 12), non-strict, keeps a publish younger than a day out; where no day-old version fits a
range it takes a fresh one and records it in the project's `pnpm-workspace.yaml`
`minimumReleaseAgeExclude`.

The project's own `.npmrc` gets no cutoff, so the user's later installs resolve normally. A
version published after the cutoff never enters these npm installs; a range with no
older version fails the install. The bound is not a pin: any version published before the cutoff is
eligible, so an install can differ from the repository lockfile's resolution, and bytes are checked
only by the registry's integrity. Unbounded: a release of a commit from before the cutoff was
recorded, qualification's frozen reinstalls (they install the lockfile), and every install the user
runs. The browser image's installs resolve from the repository lockfile.

The public npm name is `karstjs`, not `karst`: npm refuses `karst` as too similar to `karma`, and
the `@karst` scope is unavailable. `karstjs@0.0.0` is a placeholder holding the name under the
maintainer's npm account and contains no product code. `packages/karst/scripts/` and project manifests
still use the name `karst`, so the first public release must reconcile them.

## Install policy (builder agent)

Within an approved task, add or update justified, pinned workspace dependencies without separate
approval. Review the package's purpose, license, install scripts and the manifest/lockfile diff,
then run the affected checks. Explain ordinary additions in the commit; record only enduring
constraints or exceptions below. Approve reviewed build-script packages by name (`allowBuilds`);
approving one package does not authorize its dependencies' scripts.

Preserve the compiler/framework contracts, the single-Solid-runtime rule and release artifact
correspondence. Obtain human approval for new external services or accounts, paid actions, new
telemetry and system-wide changes. Existing authorization covers `corepack enable`, pulling the
test database image, and local release setup.

## Solid fork (`@karst/solid-kernel`)

`catalogs.solid` in `pnpm-workspace.yaml` is the only place a Solid-family version is written;
[the upgrade runbook](guides/solid-upgrade.md) owns derivation, rebase and patches.
`packages/solid-kernel/` is a copied tree of `solidjs/solid` (`main`) at the catalog release, plus
the patched `@solidjs/web` artifacts; pin manifest `upstream/UPSTREAM.json`, change sets in
`upstream/`, checked by `node scripts/solid-kernel-vendor.mjs check`. MIT notice:
`packages/solid-kernel/LICENSE`. A fork change needs differential evidence against upstream behavior.

- **One Solid copy.** Two copies fail silently (`$PROXY`/`$TRACK` are plain `Symbol`s). A package
  that consumes Solid declares `"solid-js": "workspace:@karst/solid-kernel@*"`; other Solid-family
  names use `catalog:solid`; no package declares `@solidjs/signals` or depends on
  `@karst/solid-kernel` by name. Only the private `packages/karst` release builder takes stock
  `solid-js` (`catalog:solid`, dev-only), compiled into frozen assets. pnpm auto-installs peers, so
  the vendor check refuses any registry copy in a product closure.
- **Consumers alias** `solid-js` and `@solidjs/signals` into the package (tsconfig `paths`, vitest
  `resolve.alias`, bundler `alias`), typecheck against `packages/solid-kernel/types/**`, and for
  production `define` `__DEV__`, `__OBSERVE__`, `__TEST__` and replace `"_SOLID_DEV_"` and
  `"_SOLID_OBSERVE_"`. `solid/src/server/**` is the server half: the release transpiles it
  (`transpileSolidKernel`) and server renders and server functions run it.
- **Patches** (`patchedDependencies`, carried into generated projects): `solid-js` restores stripped
  declarations; `@solidjs/web` re-exports `renderServerComponent` from `frames`; `@solidjs/router`
  exports its private action registry as `_$actionRegistry` and what each action's url held when it
  registered as `_$actionPrior`, so an in-place update can restore the action registrations it
  replaces, and `_$onHydrationAdopt`, which registers the call a `query` read makes with each key it
  takes from the hydration payload; `@kobalte/core` fixes DateField under Solid 2 (D43) and gives Collapsible content and Toast an
  optional `exitDuration` (default 0) that keeps them mounted while an exit animation plays, and
  makes Resizable's root and panel read `children` once per render (stock reads it twice, so every
  child component ran twice per level), and shows NumberField's typed text as typed until a change
  event (blur, Enter) formats it (stock reformats each keystroke and moves the caret: `5.2` became 52),
  and skips TextField's caret move on an input without selection (stock calls `setSelectionRange` on a
  number input, which throws), and writes a TextField root's value to its input only when the Input has
  no `value` of its own, which Solid's binding then keeps as a plain input's (stock wrote the root's
  value over the Input's, so `<TextFieldInput value={x}>` showed blank), and makes DrawerContent pass `onOpenAutoFocus`, `onPointerDownOutside`,
  `onFocusOutside` and `onInteractOutside` to its dialog content (stock drops them), and cleans up
  HoverCard's listeners and mounts NavigationMenu's portal content, and keeps Menubar's and Toast's writes
  at disposal clear of Solid's cleanup-write check (Menubar's menu registry is `ownedWrite`; Toast
  removes a closed toast from an `onSettled`-returned cleanup, not `onCleanup`), and makes TabsContent's
  focus-stop check (whether the panel holds a tabbable element) run once per 100 ms burst of content
  changes; a panel that renders no box is its own focus stop without the check, which reruns when it is selected (stock walked
  the panel, reading every candidate's ancestors' computed styles, on each mutation: a streamed Helm
  log blocked the page for up to 21 s at a time).
- **Ecosystem:** `tools/solid-ecosystem-diff/` (out-of-workspace lockfile) runs Router, Kobalte,
  Solid Primitives and Floating UI against stock and fork (D5).
- **Copied component seed:** `packages/catalog/src/solid/{ui,lib,components}` began as a copy
  of `stefan-karger/solid-ui@21ba4fa` (MIT). It is Karst source, not a vendored tree; attribution
  and the chained upstream licences are in `packages/catalog/src/solid/NOTICE.md`.

## Local CI

CI is local only: `.github/workflows/ci.yml` is the job graph and `node scripts/ci-local.mjs <job>`
replays a job's `run:` steps (`--list`, `--dry-run`). A skipped or failed step is not green; no push
or hosted run is required. [Verification](guides/testing.md) owns lanes, selection and evidence
rules. Traps not covered there:

- **Gated suites skip by default.** Read the skip count, not the pass count. `lint-test-gates` is
  default-deny: every env gate is wired to a job in `scripts/test-gate-registry.json` or carries a
  waiver citing a tracked file, and every tracked `*.test.ts` must be collected by some lane.
  `scripts/assert-live-ran.mjs` proves each gated file reported >0 passing and 0 skipped.
- Collection lives in vitest config, never in a `package.json` test script; `lint-test-gates`
  fails any `test` script that is not a bare `vitest run`. Vitest does not exclude `dist` by
  default; the root config does.
- `lint-diagnostics` treats any `KST_` name written as a string literal or exported constant under package
  source as an emission: register the code before writing it.
- Browser tests use system Chrome via Playwright `channel: "chrome"`; never `playwright install`.
- `McpError -32000: Connection closed` under whole-repo parallelism, cascading into `undefined`
  reads, is load, not your diff; rerun the file alone first.
- For an absence claim ("no caller anywhere"), search with `git grep`. `lint-source-bytes` keeps NUL
  bytes out of tracked files, but plain `grep` (ugrep here) is silent on a NUL-bearing file.

## Dependency decisions

Enduring constraints behind current pins, cited by number. Versions live in the manifests.

- **D1:** browser tests drive system Google Chrome (Playwright `channel: "chrome"`); no bundled
  browser, no `playwright install` step in CI or setup.
- **D3:** never `source` env files holding keys; parse them and redact with a non-shell tool.
- **D5:** install the ecosystem diff with `pnpm --dir tools/solid-ecosystem-diff install
  --frozen-lockfile`. `--ignore-workspace` reverts `autoInstallPeers` to `true` and fails the frozen
  install; `--no-frozen-lockfile` would then pull a second registry Solid.
- **D10:** judge Solid 2 compatibility from a package's published `dist/`, not its peer ranges.
  `@ark-ui/solid` is refused permanently (its `dist/` imports removed Solid subpaths);
  `cmdk-solid`, `solid-sonner`, `embla-carousel-solid`, `@tanstack/solid-table` and every `@corvu/*`
  have no Solid 2 line.
- **D12:** `drizzle-orm`/`drizzle-kit` `1.0.0-rc.5` (relations v2) by explicit user choice. Decoder
  authority stays structural and NF-based. The only production Kit import is the shape wrapper
  (`packages/db/src/shape/kit-diff.ts`); no migration directory, prompt or push/apply path.
- **D14:** `@karst/style-engine` pins `@tailwindcss/oxide` and `lightningcss` with their full native
  rosters lock-gated (`scripts/check-style-native-pins.mjs`); one exact platform binding, no
  gnu↔musl or wasm fallback (KST_STYLE_COMPILER_PIN_MISMATCH). The Vite oracle in `tools/tailwind-vite-oracle/` installs
  with `--frozen-lockfile`, never `--ignore-workspace`; its packages stay out of production closures.
- **D21:** dev-only `verdaccio` serves the loopback release proof: numeric loopback, temporary
  storage, no upstream for `karst`, one throwaway redacted token, no persistent account or service.
- **D22:** product admission ranges (Node, npm, pnpm) are independent of the repository's own
  defaults; neither manager enters the release or generated projects.
- **D24:** `pnpm release:local` may install the clean commit's archive as the global `karst` and
  cache it under `~/.local/share/karst/releases/<version>`; `karst create` copies it as
  `file:.karst-release/karst.tgz`. This is not release evidence.
- **D31:** project-local PGlite lives at `.karst/runtime/pglite`, opened only by the project-owned
  worker. A fresh database is copied from a verified per-user template under
  `~/.local/share/karst/pglite-templates/<key>` (`KARST_PGLITE_TEMPLATE_DIRECTORY` overrides;
  tests use a per-file temporary root), falling back to PGlite creation on any failure.
- **D32:** Solid Primitives follow the versions Kobalte pins exactly (`[HUMAN]` 2026-11-18); a
  workspace override holds a primitive whose ranged edges would resolve past Kobalte's pin
  (`@solid-primitives/utils`), one version each in the release closure.
- **D34:** release assembly bundles the installed `drizzle-orm` once into `dist/drizzle/` behind
  `#drizzle-orm` subpath imports, so each isolate holds one Drizzle instance. Authored server code
  may import only `drizzle-orm` and `drizzle-orm/pg-core`.
- **D37:** the browser runtime export zips with `fflate`, installed into the runtime image through an
  `image-pins.json` pin (URL and SRI).
- **D38:** `@karst/nf-transform` declares `filesystem-routing@0.5.0` as a dev dependency for
  differential tests only; Karst ports its route conventions with attribution into
  `native-facts-file-routes.ts`; folder-sourced created projects declare the same version as a
  dev dependency for `dev:native`'s `fileRoutes()` plugin, and ejected apps pin it.
- **D39:** `tsrs` is the installed type checker (release package) and the repository typechecker
  (root dev pin). Ejected projects pin TypeScript `EXPORTED_TYPESCRIPT_VERSION` from npm.
- **D42:** `embla-carousel` (framework-agnostic) backs `Carousel` and `ImageGallery`; the catalog
  owns the Solid 2 binding. Notices for catalog-export-only packages are BUGS #1187.
- **D43:** catalog dates use Kobalte (`calendar`, `date-field`, `date-picker`, en-US); no `@zag-js/*`
  or Ark code remains. The Kobalte patch carries DateField's Solid 2 fixes (each segment's text, an
  owned value-description write); since 2.1.0 Kobalte commits a completed day itself and keeps the
  other segments when one is cleared.
- **D44:** `@karst/auth` pins `better-auth` and `nodemailer` exactly. Upgrades are reviewed as code. Both
  releases bundle them into chunks only the dynamic import in `project-auth-module.ts` reaches, so an
  install carries no extra packages and auth-disabled startup loads neither. The browser release aliases
  `nodemailer` to a module that throws (SMTP refuses there, KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED), and selects `@better-auth/core`'s
  `pure` `async_hooks` entry. They need `zod` at or above `better-auth`'s range. `@karst/browser-runtime`
  pins `hash-wasm` at `@karst/crypto`'s version for browser-node's `crypto.argon2`.
- **D45:** `tools/storybook` (dev-only) needs `storybook-solidjs-vite` 10.7.4 or later: 10.7.1 detects the Solid
  version through `pnpm list`, gets `link:../solid-kernel` and refuses to start; 10.7.4 reads the installed
  `package.json` and already carries the `flush()` fix. `storybook` and its addons move with
  the `@storybook/builder-vite` it pulls in. `packageExtensions` mark three peers optional so pnpm's peer
  auto-install adds neither the Solid 1 compiler (`vite-plugin-solid`; the workbench loads `@solidjs/vite-plugin`)
  nor React (Storybook's manager bundles its own; an installed React would become the optional peer of
  `framer-motion` and `better-auth`). Stories (`*.stories.tsx`) are outside the catalog, Helm and browser-runtime
  tsconfigs, the UI stylesheet scan, the launcher view's assembly inputs and knip's production project.
- **D46:** `@fontsource-variable/dm-sans` (OFL-1.1, no install scripts or dependencies) is a dev-only dependency of
  `@karst/browser-shell` and `tools/storybook`, both at the one exact version of the `font` catalog in
  `pnpm-workspace.yaml`. The shell build (`SANS_FONT_PACKAGE`, `packages/browser-shell/build.mjs`) reads its latin and
  latin-ext `wght` woff2 into the shell assets, and writes an export copy (the faces, an `@font-face` stylesheet and
  the package `LICENSE` as `OFL.txt`) to the release's `frozen/project-browser/sans-font/`. Release assembly adds the
  `LICENSE` to `THIRD_PARTY_NOTICES.md`. `karst eject --native` writes the export copy into `karst/fonts/`, and the
  generated app root imports its stylesheet. An export whose authored `src/entry-client.*` or `src/entry-server.*`
  replaces the plugin's app module gets no generated root; its note asks the app to import the stylesheet.
- **D47:** `@dnd-kit/abstract`, `dom`, `helpers` and `state` (MIT, no install scripts, no peer on Solid) back
  `KanbanBoard`, pinned exactly: the 0.x line changes often and has no Solid 2 adapter, so the catalog owns the Solid 2
  binding (`packages/catalog/src/solid/vendor/dnd-kit-solid`, as D42) and an upgrade re-ports the adapter diff.
  `@dnd-kit/state` is built on `@preact/signals-core`, a signals library, not a renderer; it is accepted as dnd-kit's
  internal dependency and bridged into Solid by `useDeepSignal`. Notices for these catalog-export-only packages are
  BUGS #1187.
- **D48:** `@earendil-works/pi-agent-core@1.7.0` carries `patches/@earendil-works__pi-agent-core@1.7.0.patch`: an
  error thrown while Pi prepares a tool call that has a `toolResult` property becomes that call's result unchanged,
  an error only if it sets `isError`, so the Pi bridge's argument refusals reach the model and Helm as domain
  refusals. A Pi bump regenerates or drops it; drop it once Pi ships the change. Created projects carry it as they
  carry the catalog patches: `sync` copies it into `RELEASE_PATCHES` (`scripts/solid-kernel-vendor.mjs`
  `RELEASE_INSTALLED_PATCHED`), which `karst create`, `--from-backup`, a portable eject and the browser image's
  release install write as pnpm `patchedDependencies` or the npm `postinstall` applier. A release npm installs for
  itself (`npm install --global`) applies neither, so assembly copies the patched `dist/agent-loop.js` into
  `dist/pi-agent-core/` and the Pi Worker loads it in place of an unpatched installed loop. Pi's own bundle
  (`dist/bundle/cli.js`, which `karst agent` runs) inlines the agent loop and keeps the error result; a native export
  on the runtime archive installs no Pi and carries no Pi patch.
  `@karst/cli` declares the package as a dev dependency for the test that runs Pi's tool call.
- **D49:** Pi's cache warming (default `idle` since 1.5.1) re-sends an idle chat's request to keep the provider's
  prompt cache warm, which spends money. Karst's Pi bridge answers every `cache_warming_decision` with `stop`
  (HUMAN 2026-11-21), through Pi's extension API rather than the user's settings file; a measured benefit reopens it.
- **D50:** `typescript@6.0.3` carries `patches/typescript@6.0.3.patch`, upstream's fix for the JSDoc scanner's endless
  loop on a name ending in `-` at the scan range's end (microsoft/TypeScript#63581, not in 6.0); drop it once a pinned
  TypeScript ships the fix. The release ships one TypeScript and declares no TypeScript package: assembly copies the
  patched compiler (`lib/typescript.js`, the `lib/lib.*.d.ts` declarations, manifest, licence and third-party notice)
  into `dist/typescript/`; Karst's executables load it through the package's `#karst-typescript` import and the Strada
  checker as its compiler directory, in the Node release and the browser image alike. npm applies no
  `patchedDependencies`, so any patched package an npm-installed release loads from its own `node_modules` runs stock;
  TypeScript was one such package, Pi's agent loop (D48) another. The Solid and Kobalte patches reach running code
  through assembly-time bundles (the module runtime groups, the catalog server build and the frozen library
  partition), so the release's stock copies of those packages are safe and the list is complete. Assembly fails when
  the copied compiler lacks the patch, and the browser payload build refuses any other TypeScript.
