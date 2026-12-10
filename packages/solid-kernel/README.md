# `@karst/solid-kernel`

Vendored SolidJS 2.0 reactive core — `solid-signals` plus the `solid-js` client **and** server
halves — kept as a **copied tree at a recorded pin**.

This package is invisible except to allowlisted consumers (today `catalog`).

## Pin

The version is `solid-js` in `catalogs.solid` (`pnpm-workspace.yaml`); the commit is that
release's npm `gitHead`. Both, plus the pin and verification dates, are in the manifest; do not
copy them here. Upgrade: `docs/guides/solid-upgrade.md`.

Manifest: `upstream/UPSTREAM.json`. Recorded change set: `upstream/change-set.patch`.
Check: `node scripts/solid-kernel-vendor.mjs check`.

`dom-expressions@59860610` is the source of delegated dispatch (`attachDelegatedEvent` /
`eventHandler`). Nothing from that repo is vendored as a renderer. The published
`@solidjs/web` `dist/web.js` artifact (catalog version) (which embeds that dispatch) is copied at
`web/web.js`. The recorded local extension is `upstream/web-change-set.patch`: `eventHandler`
opens a private hook at the first actual delegated handler and keeps it open across that
traversal; `attachDelegatedEvent` stays the stock native listener. Stock bytes reconstruct
from the artifact plus reverse patch (`check` 8). The hook slot is
`web/delegated-event-slot.ts` (karstAuthored) and is not a `solid-js` / `@solidjs/web` /
library export.

## Why a copied tree

The fork lives in the repo as source, not as a registry dependency and not as a
`patchedDependencies` overlay. Every vendored file carries a tool-owned header naming the exact
upstream commit. CI re-derives the tree's diff against that pin and refuses anything but the
recorded change set. Moving to Solid 2.0 final is **one deliberate re-vendor**, never a continuous
rebase.

## Why this name

`@karst/solid-kernel` at `packages/solid-kernel/`. The earlier `@karst/reactive` spelling collided
with `reactive-host` / `reactive-value` and said nothing about Solid.

## Why untouched

A change to vendored *content* is admitted only when no configuration, tooling, or path-level
alternative exists. Path moves, the `.spec.ts` → `.test.ts` rename, and the tool-owned header are
not content changes. The header's `// @` extras are a second recorded channel — they change what
vitest/tsc do — and are allowlisted, never free-form.

## Layout

Two prefix pairs. Relative imports inside the tree stay valid; no import line is rewritten.

| upstream | vendored |
|---|---|
| `packages/signals/src/` | `signals/src/` |
| `packages/signals/tests/` | `signals/tests/` |
| `packages/solid/src/` | `solid/src/` |
| `packages/solid/test/` | `solid/test/` |

Path-level rename: `*.spec.ts` → `*.test.ts` so `lint-test-gates` bidirectional census does not report
phantoms (F13).

Exports: `"."` → `solid/src/index.ts` (the `solid-js` client surface), `"./server"` →
`solid/src/server/index.ts`, `"./signals"` → `signals/src/index.ts`, `"./instrument"` →
`signals/src/core/instrument.ts`.

## Types

`types/` is generated declarations, not a second source tree. `tsrs -p tsconfig.types.json`
emits them from `signals/src` + `solid/src`; the vendor tool owns the directory. Regenerate
with `node scripts/solid-kernel-vendor.mjs types`. Freshness is check 7 of
`node scripts/solid-kernel-vendor.mjs check` (re-emit into a temp dir and byte-compare). Never
hand-edit a `.d.ts` here.

Consumers `paths`-alias `solid-js` → `packages/solid-kernel/types/solid/src/index.d.ts` and
`@solidjs/signals` → `packages/solid-kernel/types/signals/src/index.d.ts`. The emitted `solid`
half re-exports `@solidjs/signals` by name. JSX types come from `@solidjs/web`
(`jsxImportSource: "@solidjs/web"`), not from this fork. Aliasing the fork *source* pulls
implicit-any and `__DEV__`/`__TEST__` into the consumer's strict program.

## Omitted

`OMITTED` in `scripts/solid-kernel-vendor.mjs` is the list, each with its reason: CodSpeed
benchmarks, the no-DOM type test, upstream tests that read rollup `dist/`, emitted types or repo
scripts (which a source vendor does not carry), and tests flaky on stock at the pin.

## Server half

`solid/src/server/**` is vendored with the client half at the same pin. Consumers resolve
`solid-js/server` to it (the `"./server"` export) for SSR and server functions.

## Header

Every vendored file starts with three fixed lines, then zero or more allowlisted extras, then one
blank line, then the upstream body byte-for-byte:

```
// VENDORED (@karst/solid-kernel) — solidjs/solid@<commit> · <version> · branch main
// upstream path: packages/signals/src/core/core.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check
```

Allowlisted extras (anything else fails `check`):

- `// @new-seam: packages/solid-kernel/README.md`
- `// @vitest-environment jsdom`

`// @ts-nocheck`, `// @ts-ignore`, `// @ts-expect-error`, and any other `// @` line are a hard
failure: a header line in that position is honoured by tsc/vitest (F14). Extras live in
`UPSTREAM.json.headerExtras` so `reheader` can rewrite headers without recopying bodies.

## Why vendored test files sit under the density floor

Each cited file is an upstream regression witness for one seam at the pin. Merging them into denser files would restructure
upstream's suite and worsen every re-vendor. Omitting them loses the in-tree witness each
fork seam needs. The cites are header extras
(`// @new-seam: packages/solid-kernel/README.md`); bodies stay byte-for-byte. Four table-driven
files (`it.each` / loop) are unbounded at parse time and are exempt without a cite.

## Recorded change set

The fork is `upstream/change-set.patch` (kernel), `upstream/web-change-set.patch` (`web/web.js`:
import the hook slot; open it from `eventHandler` at the first delegated handler) and
`upstream/web-server-change-set.patch` (`web/server.js`). `check` prints
the current file list. Everything else in this tree is headers, path mapping, or
`karstAuthored`.

| file | why |
|---|---|
| `signals/src/core/core.ts` | `_nodeId: nextNodeId()` in `computed` / `createEffectNode` / `signal`; `recompute` enter/exit and `signal()` wiring guards |
| `signals/src/core/{async,graph,owner,scheduler}.ts` | late-bound wiring guards (`wiring !== null` then `_`-prefixed hook). The journal body is not here. `async.ts` also settles a genuinely asynchronous rejection through `handleError(error, resume, drain)`, flushing as the fulfilled path does, so its async-resume transaction cannot absorb a later write. `scheduler.ts` also carries the settling cap's permanent halt (`haltForSettlingCap`; the microtask flush swallows only that halt; `resetErrorHalt` refuses after it), and exports `pendingNodes` |
| `signals/src/core/{owner,types}.ts`, `solid/src/client/hydration.ts` | `Owner._idParent`, a hydration parent distinct from the disposal parent: `childId` (through transparent owners) and `isClaiming` walk it before `_parent`, each falling back to the upstream walk, so it can add a match but never throw or miss where upstream would not. Snapshot scope does not follow it (`releaseSnapshotScope` walks `_firstChild` and could never clear the flag). Used by Karst's detached hoisted-child roots and deferred-children memos; `test/id-parent.test.ts` |
| `signals/src/core/{verdict,scheduler}.ts` | `GlobalQueue._latestActive` publishes verdict.ts's `latest`-only flag so `isLatestReadActive` (instrument.ts) is true inside `latest(fn)` and not inside `isPending(fn)`; rc.15 removed `latestReadActive` and opens one verdict window for both. Without it a `ClientRef` read under `isPending` streams (`client-runtime/test/image/patch-transaction.test.tsx`) |
| `signals/src/core/{context,index,owner,core,types}.ts`, `signals/src/{boundaries,reveal,index}.ts`, `solid/src/index.ts`, `solid/src/server/index.ts` | `setContextHook({ provided })`: while it is set, `getContext` records each successful read's context id on the reading owner (`_contextReads`, one id or a list; every owner is created with the slot), and `setContext`, a boundary and a reveal order report the record they create and the key it provides. Unset, each is one null check. No host-side alternative exists: a read is a plain property read of `owner._context`, and a record that provides a key again with an equal value looks like one that inherits it. Karst keeps a placed view across a re-run of its placing body: it writes the new provider values into the view's records below every record that does not provide that context itself, and re-runs the instances that own an owner which read a changed key (`client-runtime/src/context-retarget.ts`); `test/context-hook.test.ts` |
| `signals/src/core/effect.ts` | shared unhandled-error escalation (`escalateUnhandled`) at the three effect halt sites and for boundaries |
| `signals/src/{signals,core/effect,core/scheduler}.ts` | `onSettled` fires only after the writes staged before its user queue drains commit: with dirty nodes or `pendingNodes` when that queue starts (`settledHeld`, set in `GlobalQueue.flush`), it re-queues itself (owned: `trackedEffect(..., settled = true)`; unowned: the `fire` continuation); a write made in the drain, a sibling callback's or an earlier effect's, holds none. Upstream fires in the same effect phase, before a render callback's staged ref write commits. Nested confirmation dialogs; the `onSettled.test.ts` row below (holds) and `test/settling-cap.test.ts` (drain writes hold none) |
| `signals/src/boundaries.ts` | `createErrorBoundary(fn, fallback, { transparent })`: the boundary's owner, content, flatten and output nodes are transparent, so a client-only boundary (the registry's slot boundary) consumes no hydration child id; `solid/test/client-hydration.test.ts` (`transparent error boundary`). An `on` error that no boundary catches goes through the shared unhandled-error hook (#985); a child error reaches the hook through the effect that reads the boundary (`effect.ts`) |
| `signals/src/boundaries.ts` | `heldRun` follows a boundary's `_display`, when set, instead of its `_parent`: the chain its content is on screen through when that differs from its status chain. Karst's retained-child forwarder (`client-runtime/src/claimant-boundary.ts`) names the previous claim's boundary there while that claim's parked frame still shows the child, so a held retry's fresh `<Loading>` fallback does not park the visible child's render updates; errors and pending reads keep the successor chain. `client-runtime/test/image/retained-child-boundary.test.tsx` |
| `signals/src/boundaries.ts`, `solid/src/internal.ts`, `solid/src/client/hydration.ts` | `createErrorBoundary(fn, fallback, { passThrough })`: an error boundary whose predicate answers true for an error (unwrapped) does not collect it. `catchStatus` skips it and its output pass rethrows the original `StatusError`, so the enclosing boundary collects the error with its original source: that fallback heals when the source recomputes cleanly, and its `reset()` re-runs the node that threw. A rethrow from the fallback instead would make the fallback node the source. The predicate runs inside status propagation and the output's tracked pass, possibly more than once per error: it must read no signal (a tracked read would subscribe the output) and be pure apart from idempotent bookkeeping (Karst's ESM predicate marks a hydration recovery attempt failed). Upstream's keep rule (`keeps`: an error boundary keeps a reader only when no inner error boundary handles it) finds that boundary through `erroredOf`, which skips one that passes the error by. Karst's automatic component boundary hands an error to an enclosing authored `Errored`; `test/error-pass-through.test.ts` |
| `solid/src/client/hydration.ts`, `solid/src/{index,server/index}.ts` | `retryHydratedErrors()` resets each boundary still showing the server's error whose content ran clean here. Upstream runs a hydrated boundary's content under its held fallback (#4273), so a server error the client's run does not repeat stays on screen until something resets the boundary, and no host path can. Each boundary is reset once. The client runtime calls it after a patch lands code; the server half is a no-op for export parity. `test/retry-hydrated-errors.test.ts` |
| `signals/src/boundaries.ts`, `signals/src/index.ts`, `solid/src/{index,server/index}.ts` | once an error boundary's swap to its fallback is shown (queued from `fallback`, as `heldRun` decides, or from the commit of a swap a hold staged; swaps queued while that task waits share it), `withdrawEffects` walks the owners that created those boundaries and every root `setDetachedRootsHook` names, runs the cleanups of the user and tracked effects whose boundary chain reaches a shown one, in disposal order, and adds them to the nearest one's held runs with `prev` reset, so the reveal re-runs them as a first run (creation order within one owner tree). Content may be owned outside the boundary and name it only by context: a slot node's body beside it, a detached root (the client runtime's hook yields its hoisted children, native list rows, interpreted library instances and `runOwned` roots). An error boundary disposed on its fallback or with held runs queues a render-phase task that runs the swap hook, applies its held render runs and queues its user runs, for content a later boundary reclaims (a keyed retry's hoisted `Dialog`: its Portal region and its effects come back); a run of content still unclaimed is held by it again, and `ClaimantBoundary.retarget` queues that task again at the claim (`_reclaimed`). Children a held pass parked (`_pendingFirstChild`) are not walked; a swap a hold staged is walked after its commit has published them. Render effects keep their cleanups (a Portal's region moves instead); `Loading` withdraws nothing (an `on` re-arm would cycle subscriptions). An effect pays nothing while no fallback shows. Upstream keeps every cleanup until disposal, so a failed component's modal keeps `pointer-events: none` on `body` and `aria-hidden` on the page (BUGS #1610). `test/error-fallback-effects.test.ts`, `client-runtime/test/image/component-boundaries.test.tsx` (`open modal Dialog`, `hoisted Dialog or a list row`), `retained-child-boundary.test.tsx` (`claimed after its Errored is gone`) |
| `signals/src/boundaries.ts`, `signals/src/index.ts`, `solid/src/{index,server/index}.ts` | `setCaughtErrorHook(hook)`: `caught` calls it with the boundary, the error and the node that threw each time an error boundary collects an error (the server build's is a no-op). The client error hook (`reportClientError`) names neither the boundary nor the thrower and hears each error object once, so the client runtime could not tell an app's `Errored` from its own component boundary or clear a recovered one. Nothing is called while no error is caught. `test/error-pass-through.test.ts` (`caught error hook`), `client-compiler/test/page-observation.test.ts` (`error boundaries caught`) |
| `signals/src/{boundaries,index}.ts`, `solid/src/client/hydration.ts`, `solid/src/server/index.ts` | the caught-error hook's fourth and fifth arguments and its thrower. `held` is true when the node that threw is a hydrated error boundary's hold, the render effect that re-throws the server's error to keep the server's fallback up after the content ran clean here (#4273); `hydratedCreateErrorBoundary` marks it `_serverHold`. The hold is structurally a throw in the boundary's content, so without the flag the client runtime would report the server's error as the enclosing component's client fault and mark its hydration recovery failed; page observation still records it, since the fallback shows. `held` is also true for an error hydration read from the server's serialized data: `readHydratedValue` records a serialized rejection's error, settled when read or landing later, in a kernel `WeakSet` (`markServerError`). A node under a hydrated `Errored` that adopts it re-throws the server's error, and without the flag the client runtime would report it again from the browser, during the hydration reveal, which then fails and renders on the client. `reader` is the node that read the error (`caught`'s reader): state created outside every component has no component boundary above the node that threw, and the client runtime reports for the reader's component. The thrower is a `StatusError`'s `source` only; upstream takes any error's `source` field, so a user error carrying one (a GraphQL error) names a non-node. `test/retry-hydrated-errors.test.ts` (`tells the caught-error hook`), `client-compiler/test/ssr-bootstrap-browser.test.ts` (`delivered whole and progressively`), `test/error-pass-through.test.ts` (`names the node that threw, not a`, `names the node that read the error`), `client-compiler/test/ssr-hydration-boot.test.ts` (`failed server fragments are listed`), `client-runtime/test/image/component-boundaries.test.tsx` (`a memo outside every component`) |
| `signals/src/index.ts` | export the hook, the slot node, and `NotASlotNodeError` |
| `signals/src/store/thin.ts` | `seedUnobservedStore` (exported through `core/instrument.ts`) for signal continuity: replace a fresh, never-read plain root store's raw value. The raw object is the store's identity (`targets`), so the seed re-keys the target to the new value, which must be one no store wraps. It returns `seeded`, `observed` (the endpoint was read or written, is not a fresh plain root, or the value is a store's raw) or `shape` (array against object, or a prototype that differs where either is not plain); a plain value takes the backing's null or `Object.prototype`. The kernel-private `$KERNEL_TARGET` reads a target without marking it; `$THIN` (the engine's own target read: `snapshot`, `deep`, a store setter), every other `get` (`$TRACK` included), `has`, `ownKeys` and `getOwnPropertyDescriptor` mark the root read. `signals/tests/seed-unobserved-store.test.ts` |
| `solid/src/client/hydration.ts` | `enableHydration()` publishes `_$HY.fr` with `hold` and `reject` (and upstream's `pending`/`subscribe`) on every hydrating page; upstream (rc.14) publishes `_$HY.fr` only from `enableServerComponentHydration()`, without them, so the host's settlement calls would silently no-op. Either install order keeps one object. `test/hold-fragment.test.ts`, `browser-shell/src/project-bootstrap.ts` |
| `solid/src/client/hydration.ts` | `_$HY.fr.hold(id)`: settle a still-pending streamed fragment as held (`ref.s = 3`). Its boundary keeps its fallback, never renders its content (also on a later re-run), and releases its pending count so hydration ends; both truncation sweeps skip it. Used for refused and incomplete streamed documents; `test/hold-fragment.test.ts` |
| `solid/src/client/hydration.ts` | `_$HY.fr.reject(id)`: settle a still-pending streamed fragment REJECTED exactly as a server-failed one (seroval's failure helper on its resolver, the server's redacted "Internal Server Error"; the truncation race when no resolver exists), so its boundary takes the ordinary fresh-render path. The first decision wins: `hold`, `reject` and a settled declaration refuse each other, and both truncation sweeps skip it. Used for a deadline witness's pending sections, whether the runtime booted before or after parsing; `test/hold-fragment.test.ts` |
| `solid/src/client/hydration.ts` | a boundary resumed fresh observes the rejection of each serialized record under its id: a record still pending at hydrate time that later rejects (a server-failed streamed section) has no other consumer and would surface as an unhandled rejection (`readHydratedValue` covers only records settled when read, #2997). Streamed documents; `client-compiler/test/ssr-hydration-boot.test.ts` |
| `solid/src/client/hydration.ts`, `solid/src/internal.ts` | `sharedConfig.refuseBoundaryAssets`: with the host hook installed, a boundary that would claim server DOM but whose lazy-module preload rejects releases its pending count without resuming and reports to the hook instead of rendering fresh. Without the hook the fresh render remains, and `waitAndResume` logs the preload failure only once both data and assets have settled, which differs from upstream for every caller. Stable-library SSR; `solid/test/client-hydration.test.ts` (`refusal hook`), `client-compiler/test/formisch-ssr.test.ts` |
| `solid/src/server/{hydration,shared,signals}.ts` | #969 on top of upstream's #3750 (a disposed creation pass stops the retry loop; with no same-id successor it releases its fragment entry empty, a no-op in the renderer once the render is abandoned). Exact buffered contexts and `ssrScope` hole identities reconcile child fragments before the parent completes: removed children settle into the pending parent (and release their reveal slot), while visited instances and pending same-id successors survive; a resumed hole retry (rc.14 resumes at the suspended accessor) keeps the children it does not revisit. State stays buffered until fragment completion; cancellable `deferStream` shell holds follow the exact fragment and pending successor, and whole-render disposal releases them at once; `test/loading-abandon.test.ts`, `client-compiler/test/ui-render-abandon.test.ts`, `solid/test/server/ssr-async.test.ts` |
| `solid/src/server/signals.ts` | `reportServerError` hears one error at each `<Loading>` boundary it fails; upstream hears it once per kind per scope (#4130). A render's hook counts failed sections (`failedFragments`), which one shared read's error must not collapse into one. `client-compiler/test/ui-render.test.ts` (`every section failed by one shared read`) |
| `solid/src/server/signals.ts` | server `createErrorBoundary(fn, fallback, { passEscalations })`: the boundary meets only errors of its own pull and hands an escalated failure (`ESCALATE`) or an outcome question to the boundary above, as if it were absent. Since 2.0.5 (#4287) a `<Loading>` failing before the shell escalates to the nearest enclosing server boundary, which draws its fallback; the generated Helm root's boundary (`helm/src/panel/helm-root.server.ts`) would then fail the whole render, where without it the section fails alone and renders fresh in the browser. Off by default (upstream). `test/pass-escalations.test.ts`, `client-compiler/test/ui-render.test.ts` (`a Loading section failing before the shell`) |
| `solid/src/server/{hydration,signals}.ts` | a Loading boundary's state commit and `runWithBoundaryErrorContext`'s context swap and restore run under the boundary owner, so a host that scopes `sharedConfig.context` by owner (the Karst SSR render adapter) reads the right render from an owner-less async resume |
| `solid/src/index.ts` | re-export the unhandled-error hook and the slot node (`setUnhandledErrorHandler`, `createSlotNode`, `swapSlotBody`, `slotAccessor` and their types) |
| `solid/src/server/index.ts` | same names on the server half so export-parity holds |
| `solid/src/client/hydration.ts`, `solid/src/internal.ts` | `createErrorBoundary(fn, fallback, { transparent })` (the signals half is the `boundaries.ts` row): a transparent boundary skips hydration (allocates no child id, reads no serialized error) and forwards the option on every path. Karst's client-only error structure; `solid/test/client-hydration.test.ts` (`transparent error boundary`) |
| `solid/src/client/hydration.ts`, `solid/src/internal.ts` | `sharedConfig.registerSnapshotScope(root)`: a detached retained root joins the current native claim's snapshot and live scope without changing its lifetime or id ancestry; the root pass, or the claim window (`hydrateWindow`) that opened the scope, releases it, and disposal unregisters it. Retained catalog children under a hydrating claim; `solid/test/hydration-root-snapshot-scope-3504.test.ts` (`retained roots`) |
| `solid/test/client-hydration.test.ts` | the transparent-boundary and refusal-hook witnesses above, over upstream's suite |
| `solid/test/server/ssr-async.test.ts` | upstream's Loading `deferStream` cases assert the fork's buffered shell hold and post-commit serialization |
| `signals/tests/treeshake.test.ts` | `CORE_FLOOR_MEASURED` × 1.07; move only with a measurement |
| `signals/tests/onSettled.test.ts` | render-phase ref writes (owned and unowned) and an unrelated parked transition: the `onSettled` row's witnesses |
| `web/web.js` | private delegated-event hook inside `eventHandler` at the first delegated handler (separate `web-change-set.patch`) |
| `web/web.js` | `render` rethrows a permanent reactive halt (`isPermanentReactiveHalt`) without disposing the root, keeping committed DOM and owners |
| `web/web.js` | a deferred root hydration returns a disposer with `.hydration: Promise<boolean>`: true after its actual root claim, false when cancelled before claiming, rejected on preload/claim failure. Disposing before preload completes preserves server DOM and prevents a late render; preload failure never substitutes a client render, and clears the claim registry as upstream does, so no later render, event replay or boundary-scope capture reads its stale keys. Its hydration hold (`releaseHold`) releases once, on claim, preload failure or cancel. Stable-library SSR; `client-compiler/test/formisch-ssr.test.ts` |
| `web/web.js`, `signals/src/boundaries.ts`, `signals/src/core/scheduler.ts`, `signals/src/index.ts`, `solid/src/index.ts`, `solid/src/server/index.ts` | a `Portal` behind a fallback the screen shows (`behindShownFallback`: the predicate `heldRun` holds runs by) moves its region, start marker to end marker, off its mount into a fragment, leaving an empty text node in its place, and puts it back before that node at the reveal, so sibling and nested regions keep their order; the element inside it that had focus gets it back when focus fell to the body meanwhile. Upstream leaves it on its mount with every run held, so a failed component's modal stays on screen frozen. The swap hook dispatches to the head registry and the Portals (`boundarySwapped`); at a reveal it runs after `_fallback` clears and before `release` re-queues the held runs, which insert at the region's markers, so a region is back before they run; a microtask after each swap takes off the regions now behind a fallback. A disposal while off puts the region back first. A swap to the fallback a hold staged (an `on` re-arm the frame holds) is shown at that hold's commit, where no pass of the output runs: `commitPendingNode` calls `heldSwapHook` for a boundary output (CONFIG_REDERIVE) leaving CONFIG_HELD with a staged value, and `heldSwapCommitted` runs the swap hook, and queues an error boundary's withdraw, when its boundary has `_fallback` set. `client-runtime/test/image/component-boundaries.test.tsx` (`portalled modal`, `a Portal behind a shown fallback`, `a fallback swap a hold staged`) |
| `web/server.js` | `renderToStream`'s shell flush and thenable-render readiness probe run under the render's root owner, and a live-hole sweep's context swap and restore run under the hole owner (separate `web-server-change-set.patch`) |
| `web/server.js` | no `meta.blank` path (upstream #5223): a fragment that fails after the shell with no server `Errored` streams `<template id e>` plus `$df`, which swaps its `Loading` fallback out. Upstream's blank script removes only the `pl-` template and its end comment and leaves the fallback in the page; a client that boots after parsing recovers the section fresh, never claims the fallback, and refuses KST_HYDRATION_FAILED `unclaimed-server-nodes`. `client-compiler/test/ssr-hydration-boot.test.ts` (`a deadline with a late boot`), `client-compiler/test/ui-render.test.ts` |

## Wiring journal

The five core files above carry **guard sites** only. Each reads the late-bound slot in
`signals/src/wiring/slot.ts` (`export let wiring: Wiring | null = null`) and, if a journal is
installed, calls a `_`-prefixed hook (`_recomputeEnter`/`_recomputeExit`, `_edge`, `_commit`,
`_signal`, `_disposeEnter`/`_disposeExit`, `_round`/`_overCap`/`_breach`, `_drainOpen`/`_drainClose`,
`_transition`, `_asyncResume`/`_asyncTrimmed`, `_read` in cert mode). Each hook maps
onto the hold model (settle seam, holds, transactions). Hook names are `_`-prefixed
so the dist `mangleProps: /^_/` shortens them.

**Importing `signals/src/wiring/journal.ts` turns the journal on.** Nothing else does: the
package barrel does not import it, and importing `slot.ts` alone leaves `wiring` null. The
journal is a flat Int32 tape; `withStimulus` / `walk` live beside it.
The tape snapshots string `ReactiveIdentity` values at each event: authored cells use `CellKey`,
slot nodes use authored site plus instance-chain identity, and fork-owned nodes use structural
`fw:` identity. Numeric `_nodeId` values remain private locators and do not materialize in records.
Committed values use the strict canonical encoder in `wiring/canonical.ts`; refused shapes record
the declared `unhashable` marker rather than silently disappearing from the authored state root.

**Settling cap alone.** `signals/src/wiring/settling-cap.ts` (`installSettlingCap`) claims the
same slot for round counting and the `KST_SETTLING_ROUND_LIMIT_EXCEEDED` breach only; every recording hook is a no-op. The
served library claims it at evaluation and swaps it for the journal only when the project sets
`execution.reactiveJournal: true`. Breach sites come from `wiring/breach-sites.ts`, shared with the
journal.

**Measured cost** (`tools/solid-journal-overhead/inherited/workload.mjs` over the
`tools/solid-journal-overhead/build.mjs` arms, 3-rep medians, 2026-10-18 at 2.0.0-rc.15, three runs): journal
on, W1–W4 12–22 / 7–12 / 2–5 / 171–182 ms against the fork's 4.5–7.0 / 6–10 / 2–4 / 8.4–9.1 ms.
A cap-only arm (`installSettlingCap` added to an entry beside the fork's) measured within noise of
the fork in the same session; `build.mjs` does not build that arm. Certification mode is opt-in.

**Ceiling.** `signals/tests/treeshake.test.ts` names `CORE_FLOOR_MEASURED` (fork + guards,
journal not imported; 24,962 at rc.21, stock 23,869) and asserts
`< Math.round(CORE_FLOOR_MEASURED * 1.07)`.
Move the constant only after re-measuring the same vite 8.1.7 + esbuild minify
harness; do not compile the guards out for the test.

**Tests.** `test/wiring-journal.test.ts` holds the spike's fixtures 00–07. `test/instrument.test.ts`
asserts that importing `slot.ts` alone does not install the journal. `tools/solid-journal-overhead` measures
this tree's journal overhead.

## Slot node and unhandled-error hook

Karst-authored `signals/src/core/slot-node.ts` (`createSlotNode` / `swapSlotBody` /
`slotAccessor`) is imported only from the barrels, not from the core graph — same late-binding
posture as the journal. Effects and boundaries share the unhandled-error hook in `effect.ts`;
default (null handler) is upstream halt-and-throw. Tests: `test/slot-node.test.ts`.

## Consumer obligations

Every bundler / tsconfig / vitest that consumes this package must:

1. **Resolve `solid-js` / `@solidjs/signals` to this package** — three stories, one intent:
   - **types:** tsconfig `paths` to `packages/solid-kernel/types/**` (declaration-only; consumers stay strict).
     The emitted declarations name sibling files, not `@solidjs/signals*`, so a consumer maps only the
     `solid-js` entries it imports.
   - **vitest:** `resolve.alias` to fork **source** plus `resolve.conditions: ["browser", …]` so
     `@solidjs/web` is the client build, not `dist/server.js`.
   - **peers:** an allowlisted consumer (today `catalog`) declares
     `"solid-js": "workspace:@karst/solid-kernel@*"` so kobalte / `@solidjs/web` peers resolve
     here without a registry copy. The halves import each other by those names and are never
     rewritten (pnpm 11 auto-installs even optional peers under this lockfile; a `solid-js@*`
     peer resolved to 1.9.14).
2. **`define` `__DEV__`, `__OBSERVE__` and `__TEST__`** (dev implies observe; tests use
   `solidForkDefines` from `vitest.shared.ts`).
3. **Replace the strings `"_SOLID_DEV_"` and `"_SOLID_OBSERVE_"` for production**, as upstream's
   rollup does (F9). Unreplaced, each is a truthy string (dev / observe mode).
4. **Taught by the stage-4 pilot:** `lint-production-import-closure` treats a resolved
   target inside this package as a fork boundary only when the specifier is `solid-js`
   or `@solidjs/*`. Any other specifier (`@karst/solid-kernel`, a relative path) is a
   failure. The fork's internals stay owned by `solid-kernel-vendor` check.

Never add a registry `solid-js` or `@solidjs/signals` to a workspace lockfile.
`@solidjs/web` (the DOM runtime) is admitted. Two copies of the reactive core fail silently
(`$PROXY` / `$TRACK` are plain `Symbol`s).

## Typecheck exemptions

`tsconfig.json` records two exemptions from `tsconfig.base.json`:

- `noImplicitAny: false` — upstream `solid-signals`' own setting
- `verbatimModuleSyntax: false` — upstream `packages/solid`'s posture (`solid-signals` sets it
  `true`; package-wide this is the looser of the two)

Without them, 153 diagnostics need source edits. They also cover the ~1,390 Karst-authored lines
in this package (`instrument.ts`, `signals/src/wiring/*`, and the tests under `test/`). A second
tsconfig is not possible under `lint-typecheck-coverage`'s `tsrs -p <config>` rule.

Upstream runtime tests (`signals/tests`, `solid/test`) are excluded from `tsc`; Vitest still runs
them. Each pin ships some that are not type-clean under Karst's compiler (rc.9: 19 files), and a
per-pin exclusion list was upgrade friction with no product value. Production source, generated
declarations, and Karst-authored tests under `test/` remain typechecked.

## Re-vendor

`node scripts/solid-kernel-vendor.mjs rebase` after a catalog bump: a 3-way merge of the recorded
fork onto the new pin, then `record` once conflicts are resolved. Runbook:
`docs/guides/solid-upgrade.md`. `reheader` alone rewrites headers (allowlisted extras).

## Stage-1 invisibility

No workspace package other than this one may depend on or import `@karst/solid-kernel`.
`scripts/solid-kernel-vendor.mjs check` asserts that. Lifted for `catalog` by the stage-4
pilot (allowlist), for the rest at stage 2a.

## Licence

Upstream MIT, Ryan Carniato, verbatim in `LICENSE`. The repo-level licence remains backlog #11.
