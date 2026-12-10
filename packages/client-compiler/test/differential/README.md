# Differential fixture

The same authored source (`fixture/main.tsx`) is built two ways and driven through
one step list in real Chrome (`playwright`, `channel: "chrome"`, ENVIRONMENT D1).

- **Stock arm** — the authored file through esbuild and the bare
  `@solidjs/babel-plugin` plugin with the client's `JSX_BACKEND_OPTIONS`.
  Not `babel-preset-solid` (the preset disagrees with the bare plugin).
- **Client arm** — NF normalization → `clientInputForRevision` → `emitRevision`,
  served at the product `/m/b3-…` URLs. This retained direct arm
  is the stock differential comparison, not the production-delivery proof. The page speaks
  `moduleBroker.importServed` through a harness `import()` adapter; that adapter
  is valid boot wiring and is not `ServerHost.activate`. It cannot earn
  `viaImage`.

`optionsEqual` is a **regression guard**, not a measurement. Both arms import the
same `JSX_BACKEND_OPTIONS` constant (the stock arm always uses the client's
backend). Neither arm therefore exercises the "builds under the stock Solid
toolchain" bar. That bar is `<For keyed={false}>` compiling at all in the stock
arm.

`divergences.clientVsStock` is the sum of DOM, effect-order, error-log, empty-snapshot,
and **edge** leftovers. A leftover-only failure moves this headline number.

`knownRefusals` is the refusals the implementer hit while shaping the fixture.
It is not the complement of what the vehicle admits. Absence from this list is
not evidence of coverage.

## What the DOM comparison is

Step HTML is `#root.innerHTML` string equality. That sees visible text, comments,
whitespace, attribute order, and `<template>` contents. It does not see text-node
splitting, live-tree shape, or event listeners.

## `stockVerified`

True when the babel config that actually ran used the bare
`@solidjs/babel-plugin` plugin, did not use `babel-preset-solid`,
and the babel output of `fixture/main.tsx` matches `stock-babel.sha256`.
`usedBarePlugin` is read from that plugin list, not a literal. The authored-source
sha256 is not the check (every sha256 is 64 hex chars). The full `dist/stock/app.js`
digest is reported as `compiledHash` but is not pinned — it includes Solid +
catalog minify and is too brittle across those packages.

## Leftovers are kept nodes, plus the pinned leave-set

A leftover is a **kept node**: a member of `mustLeave` that is still reachable
from the live graph after the step. Same object identity, still walked — not a
newly created child. The detector also counts retired-but-still-linked nodes
(`DISPOSED`, or `REACTIVE_ZOMBIE`: a parked previous frame on
`_x._pendingFirstChild` whose commit never ran; the walk follows parked frames)
and unexpected new nodes under departing owners or without a known surviving
owner. New effects under a surviving owner can be valid row reconciliation.

The walker follows the rc.15 graph edges only: owner children (`_firstChild`,
parked `_x._pendingFirstChild`), `_deps` / `_subs` links, and DEV `_signals`.
rc.15 has no firewall child chain (projection leaves carry no back-pointer)
and no `isPending` / `latest` companion nodes (a verdict window replaces them);
those nodes are reached through links like any other.

`mustLeave` is derived at before-time: tagged leaving owner-subtrees (Show:
descendant owners after `dropAncestorOwners`; For: first `#items > li` **and**
first `#index-rows > li`) plus the exclusive reactive neighborhood
(`exclusiveLeave`) that `staySet` cannot reach. `dropAncestorOwners` stays —
the Show insert effect is reused for the fallback and must not be a leaving
seed. Its exclusive owner-children leave DISPOSED; `disposed` is that
backstop.

That derivation cannot name every live graph identity the teardown removes
(per-item signals whose only inbound `_deps` sit on an effect outside the
tagged owner tree). `leaveSet` is the expectation for the **set that actually
leaves**: this run's `before − after` fingerprint is a set of structural keys
taken at **before-time** (owner-tree path, or an incoming `_deps` /
`_signals` edge from a pathed node), plus drop and kind counts, compared to
`leave-set.json`. After teardown those links are gone, so the key cannot be
recomputed from the live graph. Object identity is not a key — it does not
survive a new Chrome process. A live node
the clean teardown removes, still present after, changes the key set and reds.
A same-kind identity swap (leak one signal, extra-drop another of the same
kind) also changes the key set and reds; a kind histogram cannot see that.

The pin is checked in. `gate.mjs`, `leftover.mjs`, and the test never write
`leave-set.json`. Regeneration is a human command, run from the repository root with the
environment `differential.gate.test.ts` gives `gate.mjs` (without `NODE_PATH` the script fails
with `ERR_MODULE_NOT_FOUND`):

    NODE_PATH="$PWD/node_modules/.pnpm/node_modules" KARST_DIFFERENTIAL_ACCEPTED_CACHE_PRODUCER=$$ \
      node packages/client-compiler/test/differential/write-leave-set.mjs

`ok` requires `leaveSet` armed, `kind: "set"`, and count 0. The fingerprint
is derived from graph structure, so a fresh Chrome process and a cold
`differential/dist` cache produce the same keys.

A legitimate fixture change (new step, extra row, different component) reds
with a key diff a maintainer can act on, not a bare leftover `1`:

```
=== edges ===
stock leftover after disposed Show: 1
showStock leaveSet mismatch: drop 77 (expected 76); kind=set
showStock leaveSet added (1): root/render-effect@3/_deps[1]:signal
showStock leaveSet: if this is a legitimate fixture change, run write-leave-set.mjs
```

The snapshot is the branch/row owner subtree (`snapshotSubtree`), not
`ownerRoot(branch)`. Walking the owner root made `mustLeave` equal the whole
tree, which turned the kept-node check off.

`#items > li` itself cannot carry the For-row owner: the `<li>` is a template
clone inserted by the list insert effect after the per-row owner has closed.
The row owner is taken from child inserts (title / RowDone) that run inside
`mapArray`'s per-row `createOwner()`.

`#shown-branch` is tagged with the render root on this fixture (inserted while
`getOwner()` is still the seed). That owner stays after Show-off. Show
`mustLeave` is the union of descendant owners (ShownFlag, For rows), minus any
owner whose subtree contains another tagged owner (the Show insert effect is
reused for the fallback and stays).

`leftoverHeuristics` records whether each check was **armed**. If `kept` is
off, that step's leftover value is `null` (reason `mustLeave-empty`), not `0`.
`minDrop` is a count-drop proxy that cannot see a 1-node leak; it is reported
unarmed (`proxy-not-definition`) and does not contribute to the number.

Not sampled: a leak that appears only after a second Show-off (`14-show-on`
does not take a leftover snapshot). A leaked subscription with no walked-graph
identity **and** no structural-key change is out of reach.

`leftoverCount` returns `null` when there is no owner. A missing leftover **step**
is `step-not-taken`, not `no-owner-seed`. `0` means a walked graph with no leftover
nodes, `kept` armed, and `leaveSet` matching the pin.

## `knownRefusals` is a test-level pin, not part of `ok`

`knownRefusals` is the refusals the implementer hit while shaping the fixture.
`gate.mjs` `ok` only requires the list to be non-empty. The construct-name
freeze lives in `differential.gate.test.ts` (and the chrome test's
`out.knownRefusals === KNOWN_REFUSALS` is the same export). An extra comment
row fails vitest, not `ok`. That split is intentional: the list is not a
leftover measurement. The leave-set pin **is** a leftover measurement and
**is** part of `ok`.

## Integration flags

This differential owns direct client compilation, immutable artifact
publication, serving, and browser execution. Final authoring admission is
proved by the project-service host/runtime suites.

| Flag | Product-honest? | Why |
|---|---|---|
| `booted` | yes | client arm step-0 HTML contains `#task-list` |
| `domMatchesClient` | yes | the published direct-compiler image boot equals the client arm's step-0 HTML |
| `singleInstanceEnforced` | yes | `Symbol.for("karst.solid")` is set after library evaluation, before `bootClientRevision` |
| `viaImage` | **true** | private evidence validates client compiler output → VersionArtifact → FsArtifactStore id → ServerHost activation → exact Chrome GETs → cold DOM |
| `viaChannel` | **true** | the ordered successor manifest is dispatched as `karst:client-revision`; the page listener invokes `__KARST_APPLY_PATCH` and the final DOM equals stock v2 |

Caller booleans, arbitrary objects and look-alike evidence tokens cannot earn
either flag. The validators require branded live `FsArtifactStore`,
`ServerHost`, and Playwright `Page` objects; detailed synthetic traces are
refused before a private WeakMap token is minted. T1B observes this roster
before flipping a flag:

- ordered initial and successor client compiler publications
- VersionArtifact
- validated ReleaseImageId
- RevisionManifest `imageId`/`projectId`/cold/library/deltas and sequence order
- FsArtifactStore publication plus ServerHost.activate
- GET status, exact bytes and immutable cache headers
- browser publisher/channel receipt and applyPatch install result
- one-instance sentinel and final DOM

### Retained false paths

Each path is an independent harness observation. Same-manifest reboot compares
client and integration revision identity, never a `/client.html` path. Missing
activation/channel is absence of the named receipts; a successor asset fetch
alone remains insufficient.

| false path | executable mutation | blocks |
|---|---|---|
| `same-manifest-reboot` | the unit mutation supplies matching client/integration revision identity and remains false evidence | both |
| `missing-image-activation` | run image validation against the live host before `activate`; it refuses and neither flag is minted | `viaImage` |
| `missing-successor-channel-installation` | retain valid image evidence, activate the successor, and validate before dispatching the browser event; channel evidence is refused | `viaChannel` |

The live gate requires all three false-path observations to be false and both
flags true. The gate output freezes both live-chain refusal mutations; unit
mutations keep the remaining refusals executable.

With no live false path, `unreachable.reason` is empty. The retained unit
mutations still produce the exact joined account for the false paths they enable.

## Liveness

`liveness.client.sites` is the empty-emit floor. Native primitives no
longer emit Karst cells. `liveness.client.nodeIds` is the owner-walk size
(`Math.max(_nodeId count, walked nodes.size)`). It can be non-zero with no
`_nodeId` anywhere; it is not the empty-emit floor.

## Owner seed (harness-side)

The fixture cannot publish `getOwner()` (`globalThis` is KST_AMBIENT_AUTHORITY_FORBIDDEN). The host
captures the current owner on the first DOM mutation inside `render`, when
`getOwner()` still sees the live context.

## Error log

`divergences.errorLog` is the per-step mismatch count. `errorLogEmpty: true`
means both arms wrote nothing — compared and empty, not skipped.

## Kobalte walk (F49, re-run at commission)

F49 already answers the one-arg `createEffect` question: 2 one-arg
`createEffect` calls in all of `@kobalte/core`, both in `color-mode/`. Button's
graph is clean; color-mode is not reached from `@kobalte/core/button`. Re-run
at commission; do not re-derive during the task.

Re-run 2026-08-17 on this tree:

```
rg -l "createEffect" packages/catalog/node_modules/@kobalte/core --glob '*.js' | wc -l
```

The legacy fixture controls use catalog `Button` and seed-tag spans. The Stage A
rows use the now-admitted raw `<input>` and `<button>` forms for their exact
handler sources. Two-phase `createEffect` is refused at daemon derive
(KST_MALFORMED_WIRE_INPUT, ungated on executor); `globalThis` is KST_AMBIENT_AUTHORITY_FORBIDDEN. Those constraints are
why the fixture is this shape, not a re-derivation of F49.

## Solid parity Stage A

`StageAProbe` adds the U1-independent H1–H5, S1, W1–W3, G1/G2, F1/F2 and
C1/C2 rows to all three fixture revisions. A fresh stock/client pair drives the
same source. The production page drives every interaction after a validated
initial-image boot, reboots from that image, installs the real successor channel,
then drives every interaction again. The gate requires exact agreement among
all four traces. Stage A state is recreated after revision; it is excluded from
the legacy patch-path observations because cross-revision preservation is not
part of this evidence.

The structured observations include event target/value data, held and rejected
async traces, the receiver-rendered retained getter before and after its state
update, the original subscription cleanup's count and owner, object receiver
identity and write order, keyed and indexed For node identities through reorder
and loading transitions, direct and lifted JSON output before and after a setter
update, and generic compiled-data reference identity. Fixture fault controls
plant ignored or scalar events, lost async continuations, a wrapped getter from
the wrong state, dropped cleanup, omitted or reordered writes, wrong receiver
identity, frozen JSON, wrong keyed mode, and a wrong generic-data reference.
`evaluateStageAMutations` evaluates each named case independently, so one red
case cannot mask another.
Page errors include boot, install, canonical interactions, and mutations. The
exact ServerHost `/favicon.ico` request is fulfilled with 204 before navigation
so browser resource noise is prevented at its source. The L/Q/R managed cases
and S2 are outside Stage A and are not represented here.

## Run

System Chrome is required (ENVIRONMENT D1). After the root offline frozen
install, run from `packages/client-compiler` with the workspace Solid alias and
runtime TS config explicitly installed:

    env NODE_OPTIONS=--import=file:///absolute/worktree/packages/solid-kernel/test/runtime-globals.mjs TSX_TSCONFIG_PATH=/absolute/worktree/packages/client-compiler/tsconfig.runtime.json node test/differential/gate.mjs --json

Exit 0 when `ok` is true, non-zero when it is not. The test file is still the
CI assertion authority.

The registered gate is `SOLID_DIFFERENTIAL` (`ci-local.mjs solid-differential`).

## What a green run certifies

A green `SOLID_DIFFERENTIAL` run certifies that **this** authored file — in-function
`createSignal` / `createMemo`, `<Show when>` + JSX fallback, `<For keyed={(row) => row}>`
over **string** items with in-branch `RowDone` state, `<For keyed={false}>` over the
same strings, catalog `Button`, seed-tag `onClick` handlers — produces matching
`#root` **innerHTML** and error-log strings after 16 Chrome clicks, including the
identity sequence (toggle-done on alpha → insert-first → remove inserted → remove
alpha → re-add alpha → flip-shown → Show off/on) with `#index-rows` asserted
separately. It also certifies the `ResultProbe` component's empty, nested and
non-empty fragments; string/number/boolean/null/explicit-`undefined`, object and
Promise results; early and multiple returns; and the post-return ordering marker.
The same result evidence is compared after the production image boot and successor
channel patch.

**Leftover / `kept` / `leaveSet`.** After `13-show-off` and `09-remove-inserted`,
leftover is the union of: (1) `kept = mustLeave ∩ after` (same object identity);
(2) retired-still-linked (DISPOSED or parked ZOMBIE); (3) new nodes under departing owners or without a
known surviving owner, plus unexpected `_firstChild`; (4) a pinned
`before − after` fingerprint (`leave-set.json`: a set of structural keys, plus
drop + kind counts). `mustLeave` is tagged leaving owner-subtrees plus
`exclusiveLeave` (exclusive deps/subs `staySet` cannot reach).
`dropAncestorOwners` stays — the Show insert is reused for the fallback. Empty
`mustLeave` is `null` / `mustLeave-empty`, not `0`. `minDrop` is reported
unarmed (`proxy-not-definition`) and does not enter the number. `0` means the
walk ran, `kept` was armed, `leaveSet` matched the pin, and no leftover node was
found. The pin is checked in; `gate.mjs` reads it and does not write it. `ok`
requires `leaveSet` armed and count 0.

A live node the clean teardown removes that is **not** in `mustLeave` reds via
`leaveSet` only. A `mustLeave` identity leak reds via `kept` (and also
`leaveSet`). A DISPOSED leaver re-added reds via `disposed`. A new `_firstChild`
reds via extras/nfc; `leaveSet` stays 0. Those four plants are four disjoint
heuristics. A compensating pair (one live leaver re-added and another same-kind
survivor extra-dropped) reds via `leaveSet` because the key set changes.

It does **not** detect: a leak that appears only after a second Show-off
(`14-show-on` takes no snapshot); or a leaked subscription with no walked-graph
identity **and** no structural-key change.

**Edge-lifetime arm.** The differential needs an edge-lifetime arm because DOM ×
effect-order × error-log cannot see a leaked subscription. This arm discharges
that requirement for **this fixture's Show-off and first-row For-remove
teardowns**, as identity-kept `mustLeave` plus a pinned teardown fingerprint.
It does not discharge that requirement for leaked subscriptions in general. The README
states that subset. The gate is sound for what it claims.

`optionsEqual` only means both arms imported the shared `JSX_BACKEND_OPTIONS`.
`stockVerified` means the babel plugin that ran was
`@solidjs/babel-plugin` and the fixture babel digest matches
`stock-babel.sha256`. `domMatchesClient` is the published client compiler image boot
compared to client step-0 HTML. `effectOrder` is not measured
(`fixture-has-no-createEffect`). `viaImage` / `viaChannel` are private-evidence
results over the production topology; the three retained false paths remain
independent executable mutations. See the Integration flags table.
`liveness.sites` is the empty-emit floor; native primitives no longer emit
Karst cells. `nodeIds` is a walked owner-graph size, not that floor.

The result probe does **not** certify every Solid result shape or renderer behavior. It does not
certify object rows keyed by a primitive `row.id`. It does not certify `<Switch>` / `<Match>`,
`classList`, nested `<Show>`, or any `createEffect` / unbound `effect()` form. Both the comparison
and integration arms use the direct client compiler; the integration arm additionally proves exact
artifact publication, host activation, and browser delivery. `knownRefusals` is the twelve refusals
the implementer hit. Absence from that list is not coverage.

## Ecosystem cwd

`emitRevision`'s ecosystem bundle resolves `@babel/preset-typescript` from
`process.cwd()`. `build-client.mjs` chdirs to `packages/client-compiler` for the emit.
That is a harness workaround for a client-source resolution hole; the client
sources were not edited.
