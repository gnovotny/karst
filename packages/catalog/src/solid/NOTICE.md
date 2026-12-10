# NOTICE — `packages/catalog/src/solid/{ui,lib,components}` and `packages/catalog/src/theme.css`

These files were **copied** into this repository from an external open-source project. They are not
hand-authored here, and reading them as Karst-authored code will mislead you.

## What was copied

| | |
|---|---|
| source | `https://github.com/stefan-karger/solid-ui` |
| commit | `21ba4fa59b775a8bf9ee8249883de34aba1cf807` (2026-01-14) |
| copied on | 2026-08-16 |
| paths taken | `apps/docs/src/registry/**` · `apps/docs/src/lib/utils.ts` |
| landed as | `registry/**` · `lib/utils.ts` (upstream's own shape; `registry/ui` moved to `ui/` and the demos and blocks were deleted on 2026-10-29) |
| size | 134 files, 12,309 lines |

Verified at copy time: the tarball fetched at that exact commit is byte-identical to the tree the
copy was planned against.

### The catalog theme

`packages/catalog/src/theme.css` is adapted from `apps/docs/src/styles/app.css` at the same commit.
It was first the created project's starter theme; it now lives in the catalog, and releases ship it
byte for byte as `karst/catalog/theme.css`. The licence below covers it.

### The UI Demo starter

`packages/catalog/starters/ui-demo/src` is the `karst create --example ui-demo` starter. Its pages
are ported from the same commit: `apps/docs/src/components/{mail,dashboard,cards,authentication}`,
`apps/docs/src/routes/(app)/examples/tasks`, the examples layout and navigation
(`apps/docs/src/routes/(app).tsx`, `routes/(app)/examples.tsx`,
`components/{navbar,examples-nav,page-header}.tsx`) and the brand marks those pages
use (`icons.tsx`; the other glyphs are Lucide icons from `@lucide/solid`). Ported on 2026-10-11 to
Solid 2 with every component imported from `karst/catalog`; the tasks table uses the catalog `DataTable` in place of upstream's
`@tanstack/solid-table` code. Releases embed these files in the project service, which writes them
into a created project. The licence below covers them.

## This is a seed, not a vendored tree

**There is no upstream tracking and no re-vendor path.** Unlike `packages/solid-kernel/` — which is a
pinned copy with a recorded change set, kept diffable against upstream on purpose — this tree is a
one-time seed. Once modified it is Karst source, owned and edited like any other file here. Do not
add a pin manifest, a change-set patch or a vendor check for it; do not try to reconcile it with
upstream later.

That is the model the source project intends: solid-ui is distributed by a copy-into-your-tree CLI,
not as a package. There is no API to stay compatible with.

The commit above is recorded so a reader can find where a line came from, not so the tree can be
refreshed from it.

## Licence and attribution

The source project is **MIT**:

> Copyright (c) 2023 shadcn
> Copyright (c) 2023 Stefan E-K

MIT requires its copyright notice and permission notice travel with copies and substantial portions
of the software. This file discharges that; keep it beside the code. Release assembly copies it into
the release's `THIRD_PARTY_NOTICES.md`, which travels with the bundled components and the theme.

```text
MIT License

Copyright (c) 2023 shadcn
Copyright (c) 2023 Stefan E-K

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

The source project's own `NOTICE.txt` records six upstreams it drew from. Carried here because the
obligations travel with the copy:

| upstream | licence | what it covers |
|---|---|---|
| [shadcn/ui](https://github.com/shadcn-ui/ui) | MIT — Copyright (c) 2023 shadcn | components and blocks, ported React → Solid |
| [shadcn-solid](https://github.com/hngngn/shadcn-solid) | MIT — Copyright © 2023 shadcn; Copyright © 2023 hngngn | modified parts |
| [shadcn-svelte](https://github.com/huntabyte/shadcn-svelte) | MIT — Copyright (c) 2023 Hunter Johnston, CokaKoala, shadcn | modified parts |
| [tremor-raw](https://github.com/tremorlabs/tremor-raw) | **Apache-2.0** | components and blocks, ported React → Solid |
| [tabler-icons](https://github.com/tabler/tabler-icons) | MIT — Copyright (c) 2020-2024 Paweł Kuna | icons |
| [lucide-icons](https://github.com/lucide-icons/lucide) | ISC — portions Cole Bemis 2013-2022 (Feather, MIT); Lucide Contributors 2022 | icons |

Full licence texts are at each URL above; Apache-2.0 is at
`https://www.apache.org/licenses/LICENSE-2.0`.

### The Apache-2.0 subset, stated honestly

Upstream's `NOTICE.txt` says components were ported from tremor-raw but does not say which. Searched
at copy time: **no Apache headers or per-file attribution survive in `ui/`**. The only
literal tremor references were in two upstream demos, `registry/example/bar-list-demo.tsx` (link
data) and `registry/example/progress-circle-demo.tsx` (`text-tremor-*` Tailwind tokens); the
demos were deleted on 2026-10-29.

By shape, the tremor-derived components are the analytics set: `badge-delta`, `bar-list`, `callout`,
`charts`, `delta-bar`, `progress-circle`, `timeline`. Treat that list as **probable, not
established** — it is inferred from what tremor-raw ships, not from anything in these files.

Apache-2.0 §4(b) requires modified files carry prominent notices stating they were changed. Each of
the seven files above opens with a comment saying it is probably tremor-derived and modified by
Karst; git history records the changes.

## Repo licence

Karst is AGPL-3.0-only (root `LICENSE` and `NOTICE`). The MIT and Apache-2.0 sources here keep their
own licences and notices.

## Additional seed: TanStack Solid Table adapter

| | |
|---|---|
| source | `https://github.com/TanStack/table` |
| commit | `d01c01bedbab0ff6c2641f18b2fc9a11545d9bf6` (`@tanstack/solid-table@9.2.4`) |
| copied on | 2026-10-04 |
| paths taken | `packages/solid-table/src/{index.tsx,createTable.ts,FlexRender.tsx,reactivity.ts}` (`createTableHook.tsx` and the subpath re-export stubs excluded) |
| landed as | `vendor/tanstack-solid-table/**` (`index.tsx` as `index.ts`) |

Licence is **MIT**:

> Copyright (c) 2016 Tanner Linsley

Upstream supports Solid 1.x only. The copy is converted to Solid 2 against `@tanstack/table-core`
9.2.4. `reactivity.ts` is rewritten: atoms are TanStack Store atoms bridged into Solid tracking,
because Solid 2 defers signal writes and table-core reads its atoms back synchronously.
`createTable.ts` replaces `createComputed`/`mergeProps` with a split `createEffect` and `merge`.
`FlexRender.tsx` changes only its `JSX` import. The upstream `data-table-demo` example was migrated
to the v9 API and now lives as the test fixture `packages/catalog/test/fixtures/data-table-demo.tsx`.

This is a seed, not a vendored tree. There is no pin manifest, no change set, and no vendor
check. `vendor/` is a directory name, not a re-vendor path. Once modified it is Karst source.

## Additional seed: solid-motion

| | |
|---|---|
| source | `https://github.com/solidjs-community/solid-motion` |
| commit | `413df4e5fe9361f5f0d5ae950fae32954f1eaecf` (2026-09-08, package `0.1.0`, unpublished) |
| copied on | 2026-10-06 |
| paths taken | `src/{config.tsx,drag.ts,engine.ts,layout.ts,motion.tsx,presence.tsx,primitives.ts,types.ts,values.ts}` (`index.tsx`, tests, stories and playground excluded) |
| landed as | `vendor/solid-motion/**` |

Licence is **MIT**:

> Copyright (c) 2023 Damian Tarnawski, David Di Biase

The npm package named `solid-motion` is an older Solid 1.x line; this copy is the Solid 2 rewrite,
which has no npm release. Relative imports drop their `.js`/`.jsx` extensions. `src/solid/motion.ts`
selects the public components; `public-surface.ts` selects the public utilities.

This is a seed, not a vendored tree. There is no pin manifest, no change set, and no vendor
check. `vendor/` is a directory name, not a re-vendor path. Once modified it is Karst source.

## Vendored Formisch Solid 2 port

| | |
|---|---|
| source | `https://github.com/open-circle/formisch`, the release `@formisch/solid@1.3.0` (its Solid 2 build, `@formisch/solid/v2`) |
| commit | `b294051f719ed8e31b42e267f53e2c40583e1dd3` (the npm `gitHead` of `@formisch/solid@1.3.0`, released 2026-10-31) |
| copied on | 2026-11-18; replaces the earlier copy of the unmerged PR #227 head `9e1adab2461a59240c78882a3f23fd54ed7e72c9` |
| paths taken | `packages/core/src` (with `framework/index.solid-2.ts` as the adapter), `packages/methods/src`, `frameworks/solid-2/src` |
| landed as | `vendor/formisch/{core,methods,solid}` |

MIT — Copyright (c) Fabian Hiller. The complete permission and warranty notice is preserved in
`vendor/formisch/LICENSE.md`; the MIT permission text above also applies to this copyright.
The file set matches the published `dist/v2/` build (`frameworks/solid-2` compiled against
`@formisch/core/solid-2` and `@formisch/methods/solid-2`). Mechanical transforms only: package
imports (`@formisch/core`, `@formisch/core/solid-2`, `@formisch/methods/solid-2`) are relative,
TypeScript import extensions are omitted, each file carries a `// VENDORED (formisch)` header, and
the tree is formatted by the repository's oxfmt. `core/framework/index.ts` is upstream's
`index.solid-2.ts` adapter with the `Framework` type moved in from the base stub and the
`solid-js-2` pnpm alias imported as `solid-js`, as upstream's build renames it. Tests, `vitest/`
setup files and other framework variants are excluded. There are no Karst adaptations. Formisch's
`Field` is publicly aliased as `FormischField` to preserve shadcn's `Field` layout name.

## Vendored opencode Markdown pipeline

| | |
|---|---|
| source | `https://github.com/anomalyco/opencode` |
| commit | `34aa427434b054afcce7184764aa681159b5d769` |
| copied on | first into Helm (`packages/helm/src/panel/upstream/`); moved into the catalog 2026-10-23 |
| paths taken | `packages/session-ui/src/components/markdown-stream.ts`, `markdown-projection.ts` |
| landed as | `vendor/opencode-markdown/{markdown-stream,markdown-projection}.ts` |

MIT — Copyright (c) 2025 opencode. The complete permission and warranty notice is preserved in
`vendor/opencode-markdown/LICENSE`; the MIT permission text above also applies to this copyright.
`ui/markdown-impl.tsx` ports the pinned view, cache and parser behavior to Solid 2; the
adaptations are listed in `vendor/opencode-markdown/README.md`.

## Field layout port

`ui/field.tsx` translates shadcn/ui's React Field component at
`97ddbf4274ed09d02aa7fd34375f2cf1e48cbbf0` to Solid 2 (copied 2026-10-07).
MIT — Copyright (c) 2023 shadcn; the full MIT text above applies. The source path is
`apps/v4/registry/new-york-v4/ui/field.tsx`; framework deviations are recorded in the Formisch plan receipt.

## Multi combobox port

`FormMultiCombobox` in `form-inputs.tsx` (copied 2026-12-08) ports shadcn-solid
`apps/docs/src/registry/examples/combobox-multi-demo.tsx` at
`4c75b892148dc81f81167a43756d4ce0fbfe6eae`, and takes its chips row's classes from shadcn/ui
`ComboboxChips`, `ComboboxChip`, `ComboboxChipRemove` and `ComboboxChipsInput` in
`apps/v4/registry/new-york-v4/ui/combobox.tsx` at `c666d3cf934de461faf5ebfb24717cf06ab3bbd5`.
MIT — Copyright (c) 2023 shadcn; Copyright (c) 2023 hngngn; the full MIT text above applies. The
comment above the function lists the Karst changes.

## Button group port

`ui/button-group.tsx` (copied 2026-11-27) takes its Solid structure from solid-ui
`apps/docs/src/registry/ui/button-group.tsx` at `1e0b868a330a6215967f47b0171e749e042d30aa` and its
classes from shadcn/ui `apps/v4/registry/new-york-v4/ui/button-group.tsx` at
`0e5b2e621a9ee4cf6a604bbe6c5c0d5b70561eb4`. MIT — Copyright (c) 2023 shadcn; Copyright (c) 2023
Stefan E-K; the full MIT text above applies. The file's header comment lists the Karst changes.

## Solid 2 port of `@dnd-kit/solid`

| | |
|---|---|
| source | `https://github.com/clauderic/dnd-kit`, `packages/solid` |
| version | `@dnd-kit/solid@0.5.3`, over the installed `@dnd-kit/dom`, `abstract`, `helpers` and `state` 0.5.3 |
| copied on | 2026-11-16 (template catalog wave 5 spike) |
| paths taken | `src/core/context/{context,DragDropProvider,renderer}`, `src/core/hooks/*`, `src/core/{draggable,droppable}/*`, `src/sortable/useSortable`, `src/hooks/useDeepSignal`, `src/utilities/saveElementPosition` (`DragOverlay` excluded) |
| landed as | `vendor/dnd-kit-solid/**` |

MIT — Copyright (c) 2021, Claudéric Demers. The complete permission and warranty notice is preserved in
`vendor/dnd-kit-solid/LICENSE`. Upstream supports Solid 1 only; the port to Solid 2 splits every single-argument
effect into compute and apply, replaces `on`, `batch` and the renderer's transition counter with `flush(callback)`,
and makes the drag-drop manager's constructor untracked. Each file's header lists its changes. Upstream ships no Solid 2
adapter, so an upgrade re-ports the upstream diff onto these files; their layout follows upstream's to keep that diff
readable. ENVIRONMENT D47 records the dependency decision.
