# Karst license and incorporated-source inventory

Inventory date: 2026-10-21; source table revised 2026-11-19. Repository: Karst.

Scope: discoverable repository license/provenance records and source attributions; current installed workspace dependency metadata; browser-image download pins; the agent bash runtime closure. This is an inventory, not a legal compliance determination or a claim that every dependency is shipped. Unattributed source cannot be reliably detected by text search.

## Repository license

Karst is AGPL-3.0-only (root [LICENSE](../LICENSE) and [NOTICE](../NOTICE)), including packages/browser-runtime/src/node/ (browser-node, a HeyPuter/node-worker fork, AGPL-3.0-only upstream). Package manifests say `AGPL-3.0-only`; packages/solid-kernel (vendored Solid) says MIT. Third-party licenses remain separately recorded.

## Copied, ported, forked, patched and reference material

| Source | License recorded | Location / evidence | Scope and pin |
|---|---|---|---|
| Solid kernel | MIT | [packages/solid-kernel/upstream/UPSTREAM.json](../packages/solid-kernel/upstream/UPSTREAM.json) | Solid 2.0.4, 5420b4a7cd739c4c9cc8a6fff59412cae29a2920; signals/solid sources, tests, declarations, web client/server artifacts; local change sets. License: packages/solid-kernel/LICENSE. |
| Solid tagged-JSX element factory | MIT | [packages/client-runtime/src/shared-client-adapter.ts](../packages/client-runtime/src/shared-client-adapter.ts) | Verbatim donor block at line 613; solidjs/solid@9a29b1a07aa3e06ee32afd1fc4c18414b4a558bb packages/html/src/tagged-jsx.ts. |
| Solid reference guidance | MIT | [packages/authoring-surface/guidance/solid.md](../packages/authoring-surface/guidance/solid.md) | Adapted official cheatsheet; adjacent LICENSE.solid. |
| Solid UI catalog, theme, examples and UI Demo starter | MIT, plus inherited upstream notices below | [packages/catalog/src/solid/NOTICE.md](../packages/catalog/src/solid/NOTICE.md) | stefan-karger/solid-ui@21ba4fa59b775a8bf9ee8249883de34aba1cf807; registry, lib/utils.ts, src/theme.css, starters/ui-demo/src, and solid-roster guidance examples. Notice records initial copy of 134 files / 12,309 lines; this is not a current file count. |
| shadcn/ui, shadcn-solid, shadcn-svelte | MIT | [packages/catalog/src/solid/NOTICE.md](../packages/catalog/src/solid/NOTICE.md) | Inherited Solid UI component/block ancestry; copyrights shadcn, hngngn, Hunter Johnston and CokaKoala. |
| tremor-raw | Apache-2.0 | [packages/catalog/src/solid/NOTICE.md](../packages/catalog/src/solid/NOTICE.md) | Inherited Solid UI ancestry. Notice identifies badge-delta, bar-list, callout, charts, delta-bar, progress-circle and timeline as probable, not established, ports. |
| Tabler icons | MIT | [packages/catalog/src/solid/NOTICE.md](../packages/catalog/src/solid/NOTICE.md) | Inherited Solid UI icons and starter brand marks; Paweł Kuna. |
| Lucide / Feather icons | ISC / MIT | [packages/catalog/src/solid/LICENSE.lucide](../packages/catalog/src/solid/LICENSE.lucide) | Inline SVG path data copied from Lucide in packages/chat/src/activity-list.tsx, packages/chat/src/chat.tsx, packages/chat/src/task-list.tsx, packages/chat/src/scroll-to-latest.tsx, packages/helm/src/panel/helm-icons.tsx, packages/helm/src/panel/helm-chrome.tsx and packages/catalog/src/solid/ui/markdown-impl.tsx; each cites LICENSE.lucide, the `LICENSE` of `@lucide/solid` 1.75.0 verbatim. Other icons come from the `@lucide/solid` package, whose `LICENSE` the release notices copy. The catalog NOTICE lists Lucide for inherited Solid UI icons. Lucide Contributors / Cole Bemis. |
| TanStack Solid Table adapter | MIT | [packages/catalog/src/solid/vendor/tanstack-solid-table](../packages/catalog/src/solid/vendor/tanstack-solid-table) | TanStack/table@d01c01bedbab0ff6c2641f18b2fc9a11545d9bf6, 9.2.4; four-file Solid 2 port; catalog NOTICE carries attribution. |
| solid-motion | MIT | [packages/catalog/src/solid/vendor/solid-motion](../packages/catalog/src/solid/vendor/solid-motion) | solidjs-community/solid-motion@413df4e5fe9361f5f0d5ae950fae32954f1eaecf; unpublished 0.1.0 Solid 2 rewrite; catalog NOTICE carries attribution. |
| Formisch | MIT | [packages/catalog/src/solid/vendor/formisch](../packages/catalog/src/solid/vendor/formisch) | open-circle/formisch PR 227 head 9e1adab2461a59240c78882a3f23fd54ed7e72c9; core, methods and Solid port. Adjacent LICENSE.md. |
| shadcn Field layout port | MIT | [packages/catalog/src/solid/ui/field.tsx](../packages/catalog/src/solid/ui/field.tsx) | shadcn-ui/ui@97ddbf4274ed09d02aa7fd34375f2cf1e48cbbf0; React to Solid 2. |
| shadcn-solid multi combobox port | MIT | [packages/catalog/src/solid/form-inputs.tsx](../packages/catalog/src/solid/form-inputs.tsx) | `FormMultiCombobox`: hngngn/shadcn-solid@4c75b892148dc81f81167a43756d4ce0fbfe6eae apps/docs/src/registry/examples/combobox-multi-demo.tsx; chips row classes from shadcn-ui/ui@c666d3cf934de461faf5ebfb24717cf06ab3bbd5 apps/v4/registry/new-york-v4/ui/combobox.tsx. Catalog NOTICE carries attribution. |
| opencode Markdown pipeline and view | MIT | [packages/catalog/src/solid/vendor/opencode-markdown/README.md](../packages/catalog/src/solid/vendor/opencode-markdown/README.md) | anomalyco/opencode@34aa427434b054afcce7184764aa681159b5d769; copied markdown-stream.ts and markdown-projection.ts; ../../ui/markdown-impl.tsx ports view/cache/parser behavior (moved from Helm 2026-10-23). Adjacent LICENSE. |
| better-auth signing key mechanics | MIT | [packages/app-host/src/storage/PROVENANCE.md](../packages/app-host/src/storage/PROVENANCE.md) | better-auth 1.6.23 with per-file hashes; crypto, envelopes, JWT/JWKS, login codes, sessions and flows. Pilcrow Auth Book supplies parameter rationale, not a documented code copy. Adjacent LICENSE.better-auth (better-auth `LICENSE.md` at v1.6.23, 9dfceee14021fc15a2fb93023f39635f25b0b5ba), copied into release notices. |
| Next.js / Vite CLI output | MIT | [packages/cli/src/project/dev-output.ts](../packages/cli/src/project/dev-output.ts) | Copied log symbols and adapted duration formatting from Next.js; adapted timestamps/repetition counter from Vite. Complete MIT notice in header. |
| filesystem-routing route conventions/tree | MIT | [packages/nf-transform/src/native-facts-file-routes.ts](../packages/nf-transform/src/native-facts-file-routes.ts) | filesystem-routing 0.4.0 convention.ts and tree.ts port. |
| filesystem-routing / radix3 HTTP matcher | MIT | [packages/nf-transform/src/file-route-http-matcher.ts](../packages/nf-transform/src/file-route-http-matcher.ts) | filesystem-routing 0.4.0 createAPIMatcher and radix3 1.1.2 insertion/lookup port. |
| Melty Karts game and reactive-ecs | MIT | [packages/catalog/starters/melty-karts/src/app.tsx](../packages/catalog/starters/melty-karts/src/app.tsx) | clinuxrulz/melty-karts@1afbccc5d1d8bf2d933061bc35038048954731ec; `apps/melty-karts/src` import closure (40 files with reactive-ecs; multiplayer and level selection trimmed), upstream's reactive-ecs package (`ReactiveECS.ts`) as `src/lib/reactive-ecs/ReactiveECS.ts`, and `public/models/kart.obj`, `engine.mp3`, `crash2.mp3`. Complete MIT notice (Copyright (c) 2024 melty-karts contributors) in the app.tsx header. |
| Melty Karts sound effects | CC0 1.0 / public domain | [packages/catalog/starters/melty-karts/public/sounds](../packages/catalog/starters/melty-karts/public/sounds) | Same pin, `apps/melty-karts/public/sounds/ATTRIBUTION.txt`: `powerup_item_box.ogg` by Spring Spring (opengameart.org power-up sound effects, CC0 1.0); `slot_spin_loop.ogg` and `slot_reel_spin.ogg` procedurally generated, public domain. |
| tweakcn theme presets | Apache-2.0 | [packages/catalog/src/vendor/tweakcn/README.md](../packages/catalog/src/vendor/tweakcn/README.md) | jnsahaj/tweakcn@a3b47b37cba97dd637de517aab52c45ec0f83456; verbatim `utils/theme-presets.ts` (42 presets) with the adjacent LICENSE; `scripts/gen-catalog-themes.mts` ports its defaults (`config/theme.ts`), preset merge, font family reader and shadow scale (`utils/shadows.ts`) and generates `packages/catalog/src/themes/*.css` and `themes.gen.ts`, five presets renamed. Upstream has no NOTICE. The theme files' `@font-face` rules are copied from the Google Fonts CSS2 API; the fonts themselves load from Google Fonts and are not shipped. |
| OpenAI Codex patch language | Apache-2.0 | [packages/authoring-surface/third-party/codex/NOTICE.md](../packages/authoring-surface/third-party/codex/NOTICE.md) | openai/codex@2b59d92dbdd69fc600ed95250867d305942912e1; instructions, parser/sequence matching/newline reconstruction and apply_patch grammar. Implemented in packages/authoring-surface/src/patch-* and the apply_patch section of packages/authoring-surface/prompts/protocols.md. Adjacent LICENSE. |
| Dyad prompt text | Apache-2.0 | [packages/authoring-surface/third-party/dyad/NOTICE.md](../packages/authoring-surface/third-party/dyad/NOTICE.md) | dyad-sh/dyad@bc4f2af5c873 (Copyright Dyad contributors); two verbatim prompt passages in packages/authoring-surface/prompts/core.md (`core:identity`, `core:building`) from `src/prompts/` outside the FSL-licensed `src/pro/`. Adjacent LICENSE. |
| Dyad machine resource collector | Apache-2.0 | [packages/project-service/third-party/dyad/NOTICE.md](../packages/project-service/third-party/dyad/NOTICE.md) | dyad-sh/dyad@bc4f2af5c873 (Copyright Dyad contributors); `src/utils/system_resource_usage.ts` and its tests, outside the FSL-licensed `src/pro/`, ported verbatim where they apply (CPU deltas, Linux `/proc/meminfo`, the os fallback; not the Windows and macOS branches) into packages/project-service/src/system-resource-usage.ts for Helm's Resources tab on Node. Adjacent LICENSE. |
| Payload CMS Drizzle query extraction | MIT | [packages/db/upstream/payload/UPSTREAM.json](../packages/db/upstream/payload/UPSTREAM.json) | payloadcms/payload@5f9bcac2f07ba3d2b360483ed9e0c2588335b26b; operators, conditions, ordering, query/value handling and count. Adaptation in packages/db/src/payload-operators.ts; access test scenarios from Payload's tests in packages/app-host/test/access-rule-writes.test.ts and packages/db/test/collection-access.test.ts. Adjacent LICENSE.md. |
| EmDash Build | MIT | [packages/helm/src/panel/emdash-upstream/UPSTREAM.json](../packages/helm/src/panel/emdash-upstream/UPSTREAM.json) | emdash-cms/emdash-build@e072f0f92f35 (Copyright 2026 Cloudflare, Inc.); Helm theme, resize handle, ANSI logs and log panel, chat activity list/model, composer acknowledgement, follow-bottom, the ask-questions contract, the catalog code highlighter's extension map, the product agent's design, honesty, first-version and question prompt and guidance text, next-step suggestions, and the composer's attachment preparation, paste rule and slot fitting (packages/chat/src/chat-attachments.ts, from `photo-attachments.ts` and `Composer.tsx`; file list in UPSTREAM.json). Adjacent LICENSE. |
| EmDash Build live-brief harness | MIT | [tools/live-brief/UPSTREAM.json](../tools/live-brief/UPSTREAM.json) | emdash-cms/emdash-build@e072f0f92f35 (Copyright 2026 Cloudflare, Inc.); smoke chat, turn and brief scripts and the public-site audit, adapted into the live-brief harness (file list in UPSTREAM.json). Adjacent UPSTREAM-LICENSE. |
| pim-agent Files | MIT | [packages/helm/src/panel/pim-agent-upstream/UPSTREAM.json](../packages/helm/src/panel/pim-agent-upstream/UPSTREAM.json) | AaronCQL/pim-agent@da1e8e45b436 (Copyright 2026 AaronCQL); Helm Files' tree model, store, tree view, file icon table and language table, and their tests (file list in UPSTREAM.json). Adjacent LICENSE. |
| @dnd-kit/solid | MIT | [packages/catalog/src/solid/vendor/dnd-kit-solid](../packages/catalog/src/solid/vendor/dnd-kit-solid) | clauderic/dnd-kit `@dnd-kit/solid@0.5.3`; Solid 2 port. Catalog NOTICE and adjacent LICENSE. |
| HeyPuter/node-worker hard fork (browser-node) | AGPL-3.0-only | [packages/browser-runtime/src/node/PROVENANCE.md](../packages/browser-runtime/src/node/PROVENANCE.md) | HeyPuter/node-worker@8d0ab87f3977f0c22c8b4bd948ff2d090b95d35f. browser-node stays under AGPL-3.0-only; a distribution that includes it is AGPL as a whole. Adjacent LICENSE. |
| Node core | Node MIT | [packages/browser-runtime/node-pins.json](../packages/browser-runtime/node-pins.json) | Node v26.13.0 / 18b32a3b1552e199a01f1a8d9fd64aa756d3b75b JavaScript source is fetched and patched outside the repository and ships in the browser image. |
| vivari `net` bindings | MIT | [packages/browser-runtime/src/node/PROVENANCE.md](../packages/browser-runtime/src/node/PROVENANCE.md) | maitrungduc1410/vivari `master` retrieved 2026-11-06; loopback TCP handle and `parseIPv6` adapted into packages/browser-runtime/src/node/guest/node-core/internal-binding/tcp_wrap.ts. Complete MIT notice in header. |

## Declared dependency patches

Six patches are declared in pnpm-workspace.yaml `patchedDependencies`: `solid-js@2.0.5` (MIT), `@solidjs/web@2.0.5`
(MIT), `@solidjs/router@2.0.1` (MIT), `@kobalte/core@2.1.0` (MIT), `buffer@6.0.3` (MIT),
`@earendil-works/pi-agent-core@1.7.0` (MIT). See patches/. Builds
that bundle these packages carry the patched files. Solid kernel also maintains its own upstream change sets
(packages/solid-kernel/upstream/); browser-node patches Node core with packages/browser-runtime/node-patches/ (three
patches).

## Browser-image downloaded inputs

The browser runtime image bundles these build-time pinned npm tarballs; they are not checked-in source trees.
Pins are from packages/browser-runtime/image-pins.json. Licenses were read from each pinned tarball (sha512 matching its
pin) on 2026-11-19.

For the three tarballs without license text, and the three packages two of them bundle without one, image assembly
stages a checked-in text as the package's `LICENSE` (`PIN_LICENSES` in packages/browser-runtime/src/image.ts), and
refuses a re-pinned tarball that ships its own:

- @sqlite.org/sqlite-wasm: [image-licenses/@sqlite.org/sqlite-wasm/LICENSE](../packages/browser-runtime/image-licenses/@sqlite.org/sqlite-wasm/LICENSE),
  sqlite/sqlite-wasm `LICENSE.md` at ccbb81134a3b5a824f8a3cc3c5d8edd6e799ab5a, two commits after the pinned
  `3.54.1-build1` tag, which has no license file. It states Apache-2.0 for the wrapper and the public-domain status of
  the bundled SQLite code.
- @tailwindcss/oxide-wasm32-wasi: [image-licenses/@tailwindcss/oxide-wasm32-wasi/LICENSE](../packages/browser-runtime/image-licenses/@tailwindcss/oxide-wasm32-wasi/LICENSE),
  tailwindlabs/tailwindcss `LICENSE` at v4.3.2 (056a1550721d4bf79ff732d5ab9414fa83f7064f), MIT, Tailwind Labs, Inc.
- @napi-rs/wasm-runtime 1.1.4, bundled in @tailwindcss/oxide-wasm32-wasi: [image-licenses/@tailwindcss/oxide-wasm32-wasi/bundled/@napi-rs/wasm-runtime/LICENSE](../packages/browser-runtime/image-licenses/@tailwindcss/oxide-wasm32-wasi/bundled/@napi-rs/wasm-runtime/LICENSE),
  napi-rs/napi-rs `LICENSE` (read 2026-11-19), MIT, LongYinan, and MIT, GitHub.
- @tybys/wasm-util 0.10.2, bundled in @tailwindcss/oxide-wasm32-wasi: [image-licenses/@tailwindcss/oxide-wasm32-wasi/bundled/@tybys/wasm-util/LICENSE](../packages/browser-runtime/image-licenses/@tailwindcss/oxide-wasm32-wasi/bundled/@tybys/wasm-util/LICENSE),
  toyobayashi/wasm-util `LICENSE` (read 2026-11-19), MIT, Toyobayashi.
- lightningcss-wasm: [image-licenses/lightningcss-wasm/LICENSE](../packages/browser-runtime/image-licenses/lightningcss-wasm/LICENSE),
  parcel-bundler/lightningcss `LICENSE` at v1.32.0 (7f8a861bdee476fe90c89a8badeb3fd33a99c51a), MPL-2.0, after a
  preface naming that tag and commit as where the Source Code Form is available.
- napi-wasm 1.1.3, bundled in lightningcss-wasm: [image-licenses/lightningcss-wasm/bundled/napi-wasm/LICENSE](../packages/browser-runtime/image-licenses/lightningcss-wasm/bundled/napi-wasm/LICENSE),
  the standard MIT text with the author its `package.json` names (Devon Govett); neither the package nor its upstream
  repository has a license file.

| Package | Version | Declared license | License text in tarball |
|---|---|---|---|
| @sqlite.org/sqlite-wasm | 3.54.1-build1 | Apache-2.0 | none (checked-in text) |
| @electric-sql/pglite | 0.5.13 | Apache-2.0 | LICENSE |
| @tailwindcss/oxide-wasm32-wasi | 4.3.2 | MIT | none (checked-in text) |
| chokidar | 5.0.0 | MIT | LICENSE |
| readdirp | 5.1.1 | MIT | LICENSE |
| lightningcss-wasm | 1.32.0 | MPL-2.0 | none (checked-in text) |
| esbuild-wasm | 0.28.1 | MIT | LICENSE.md |
| fzstd | 0.1.1 | MIT | LICENSE |
| fflate | 0.8.3 | MIT | LICENSE |
| @mercuryworkshop/epoxy-tls | 3.0.0-alpha.5 | MIT | LICENSE |

Epoxy's license differs across releases: the pinned 3.0.0-alpha.5 tarball declares MIT in `package.json` and ships an
MIT `LICENSE` (Toshit Chawda, 2025; checked 2026-11-19, identical to the 3.0.0-alpha.3 text checked 2026-10-21), while
npm's `latest` tag (2.1.20-1) declares AGPL-3.0-only. Every epoxy re-pin in `packages/browser-runtime/image-pins.json`
checks the new tarball's `LICENSE` and `package.json` and updates this row (`[HUMAN]` 2026-10-21). browser-node's
`packages/browser-runtime/src/node/guest/relay/epoxy-wasm.d.ts` is that tarball's `dist/full.d.ts` with its stub classes
rewritten as declarations; a re-pin replaces it.

## Agent bash runtime

`@karst/authoring-surface` depends on `just-bash@3.6.0` (Apache-2.0, vercel-labs/just-bash), the interpreter behind
the agent `bash` protocol. Its runtime closure in pnpm-lock.yaml, with each installed package's declared license:
`guarded-fetch@0.1.3`, `run@2.1.3`, `typescript@5.9.3` (Apache-2.0); `ini@6.0.0`, `yaml@2.9.0` (ISC);
`@mixmark-io/domino@2.2.0` (BSD-2-Clause); `diff@8.0.4`, `ieee754@1.2.1`, `smol-toml@1.9.0`, `sprintf-js@1.1.3`
(BSD-3-Clause); `anynum@1.0.1`, `@borewit/text-codec@0.2.2`, `commander@6.2.1`, `debug@4.4.3`,
`fast-xml-builder@1.3.1`, `fast-xml-parser@5.11.2`, `file-type@21.3.4`, `ipaddr.js@2.2.0`, `is-unsafe@2.0.2`,
`modern-tar@0.7.7`, `ms@2.1.3`, `@nodable/entities@3.1.0`, `papaparse@5.7.0`, `path-expression-matcher@1.6.2`,
`re2js@1.3.3`, `seek-bzip@2.0.0`, `sql.js@1.15.2`, `strnum@2.5.1`, `strtok3@10.6.3`, `@tokenizer/inflate@0.4.1`,
`@tokenizer/token@0.3.0`, `token-types@6.1.2`, `turndown@7.2.4`, `uint8array-extras@1.5.0`, `undici@7.29.0`,
`xml-naming@0.3.0` (MIT). Its optional native compressors `@mongodb-js/zstd@7.0.0` (Apache-2.0) and
`node-liblzma@2.2.0` (LGPL-3.0) are installed with their build scripts denied (`allowBuilds` in pnpm-workspace.yaml).

Release assembly bundles just-bash's Node build into `karst/dist` and replaces the packages only unused paths reach
with a module that throws (`justBashUnshippedPlugin` in packages/karst/scripts/assemble-release.mjs): `node-liblzma`,
`@mongodb-js/zstd`, `run` and `sql.js` in both variants, and `guarded-fetch` in the `browser` variant. just-bash's
vendored CPython build (`vendor/cpython-emscripten`) is not copied into the release. The release's generated
`THIRD_PARTY_NOTICES.md` copies the license files of the bundled packages, just-bash's among them.

## Copied release data

packages/classifier/src/spelling-data.ts copies files from @cspell/dict-en_us, @cspell/dict-en-common-misspellings, @cspell/dict-companies and @cspell/dict-software-terms. Common misspellings are CC BY-SA 4.0, with explicit Wikipedia/CSpell attribution. Other package metadata is listed below.

## Provenance limitations

- Catalog NOTICE explicitly leaves the exact tremor-derived file set unestablished.
- napi-wasm's MIT text is reconstructed from its declared license and author; no upstream text exists.
- pnpm license scans inspect installed metadata, not unavailable platforms or a verified release closure. The
  standalone tool projects with their own lockfiles (tools/solid-ecosystem-diff, tools/tailwind-vite-oracle) are
  outside the workspace and not scanned; they are not shipped.

## Workspace npm dependency licenses

Generated 2026-11-19 with `pnpm licenses list --json` (pnpm 12.3.4) at the repository root, which covers the installed
dependencies of every workspace project, development-only ones included; this is a superset of what built outputs
redistribute. 951 grouped package entries: one per package name, with every installed version listed.

| License expression as reported | Entries |
|---|---:|
| (AFL-2.1 OR BSD-3-Clause) | 1 |
| (BSD-2-Clause OR MIT OR Apache-2.0) | 1 |
| (MIT OR Apache-2.0) | 1 |
| (MIT OR CC0-1.0) | 1 |
| (MIT OR WTFPL) | 1 |
| (MPL-2.0 OR Apache-2.0) | 1 |
| (WTFPL OR MIT) | 1 |
| 0BSD | 1 |
| Apache-2.0 | 75 |
| Artistic-2.0 | 1 |
| BSD-2-Clause | 7 |
| BSD-3-Clause | 26 |
| BlueOak-1.0.0 | 3 |
| CC BY-SA 4.0 | 1 |
| CC-BY-4.0 | 1 |
| CC0-1.0 | 1 |
| ISC | 53 |
| LGPL-3.0 | 1 |
| MIT | 760 |
| MIT AND ISC | 1 |
| MIT-0 | 3 |
| MPL-2.0 | 3 |
| OFL-1.1 | 1 |
| Python-2.0 | 1 |
| Unlicense | 3 |
| WTFPL | 1 |
| WTFPL OR ISC | 1 |

| Package | Version(s) | License expression as reported |
|---|---|---|
| json-schema | 0.4.0 | (AFL-2.1 OR BSD-3-Clause) |
| rc | 1.2.8 | (BSD-2-Clause OR MIT OR Apache-2.0) |
| JSONStream | 1.3.5 | (MIT OR Apache-2.0) |
| type-fest | 5.9.0 | (MIT OR CC0-1.0) |
| expand-template | 2.0.3 | (MIT OR WTFPL) |
| dompurify | 3.4.18 | (MPL-2.0 OR Apache-2.0) |
| utf8-byte-length | 1.0.5 | (WTFPL OR MIT) |
| tslib | 2.8.1 | 0BSD |
| @ampproject/remapping | 2.3.0 | Apache-2.0 |
| @aws-sdk/client-bedrock-runtime | 3.1127.0 | Apache-2.0 |
| @aws-sdk/core | 3.978.0 | Apache-2.0 |
| @aws-sdk/credential-provider-env | 3.972.71 | Apache-2.0 |
| @aws-sdk/credential-provider-http | 3.972.73 | Apache-2.0 |
| @aws-sdk/credential-provider-ini | 3.973.16 | Apache-2.0 |
| @aws-sdk/credential-provider-login | 3.972.78 | Apache-2.0 |
| @aws-sdk/credential-provider-node | 3.972.82, 3.972.83 | Apache-2.0 |
| @aws-sdk/credential-provider-process | 3.972.71 | Apache-2.0 |
| @aws-sdk/credential-provider-sso | 3.973.15 | Apache-2.0 |
| @aws-sdk/credential-provider-web-identity | 3.972.77 | Apache-2.0 |
| @aws-sdk/eventstream-handler-node | 3.972.34 | Apache-2.0 |
| @aws-sdk/middleware-eventstream | 3.972.29 | Apache-2.0 |
| @aws-sdk/middleware-websocket | 3.972.53 | Apache-2.0 |
| @aws-sdk/nested-clients | 3.997.45 | Apache-2.0 |
| @aws-sdk/signature-v4-multi-region | 3.996.46 | Apache-2.0 |
| @aws-sdk/token-providers | 3.1127.0, 3.1129.0 | Apache-2.0 |
| @aws-sdk/types | 3.974.5 | Apache-2.0 |
| @aws-sdk/xml-builder | 3.972.40 | Apache-2.0 |
| @aws/lambda-invoke-store | 0.3.0 | Apache-2.0 |
| @cypress/request | 4.0.1 | Apache-2.0 |
| @drizzle-team/brocli | 0.12.1 | Apache-2.0 |
| @electric-sql/pglite | 0.5.13 | Apache-2.0 |
| @google/genai | 3.6.1 | Apache-2.0 |
| @internationalized/number | 3.6.9 | Apache-2.0 |
| @mongodb-js/zstd | 7.0.0 | Apache-2.0 |
| @opentelemetry/api | 1.9.1 | Apache-2.0 |
| @silvia-odwyer/photon-node | 0.3.4 | Apache-2.0 |
| @smithy/core | 3.34.1 | Apache-2.0 |
| @smithy/credential-provider-imds | 4.5.2 | Apache-2.0 |
| @smithy/fetch-http-handler | 5.8.0 | Apache-2.0 |
| @smithy/node-http-handler | 4.12.1 | Apache-2.0 |
| @smithy/signature-v4 | 5.7.3 | Apache-2.0 |
| @smithy/types | 4.18.0 | Apache-2.0 |
| @swc/helpers | 0.5.23 | Apache-2.0 |
| @tsrs/linux-x64-gnu | 0.23.0-ts7.1.0-beta | Apache-2.0 |
| @typescript/typescript6 | 6.0.1, 6.0.2 | Apache-2.0 |
| aria-query | 5.3.0, 5.3.2 | Apache-2.0 |
| aws-sign2 | 0.7.0 | Apache-2.0 |
| b4a | 1.8.1 | Apache-2.0 |
| bare-events | 2.9.2 | Apache-2.0 |
| bare-fs | 4.8.1 | Apache-2.0 |
| bare-path | 3.1.2 | Apache-2.0 |
| bare-stream | 2.13.4 | Apache-2.0 |
| bare-url | 2.5.4 | Apache-2.0 |
| baseline-browser-mapping | 2.11.21 | Apache-2.0 |
| caseless | 0.12.0 | Apache-2.0 |
| class-variance-authority | 0.7.1 | Apache-2.0 |
| comlink | 4.4.2 | Apache-2.0 |
| detect-libc | 2.1.2 | Apache-2.0 |
| drizzle-orm | 1.0.0-rc.4, 1.0.0-rc.5 | Apache-2.0 |
| ecdsa-sig-formatter | 1.0.11 | Apache-2.0 |
| events-universal | 1.0.1 | Apache-2.0 |
| expect-type | 1.4.0 | Apache-2.0 |
| forever-agent | 0.6.1 | Apache-2.0 |
| fuse.js | 7.3.0 | Apache-2.0 |
| gaxios | 7.3.1 | Apache-2.0 |
| gcp-metadata | 8.1.2 | Apache-2.0 |
| google-auth-library | 10.9.1 | Apache-2.0 |
| google-logging-utils | 1.1.3 | Apache-2.0 |
| guarded-fetch | 0.1.3 | Apache-2.0 |
| jsbi | 4.3.2 | Apache-2.0 |
| just-bash | 3.6.1 | Apache-2.0 |
| long | 5.3.2 | Apache-2.0 |
| lovely-mermaid | 0.3.3 | Apache-2.0 |
| openai | 7.59.0 | Apache-2.0 |
| playwright | 1.61.1 | Apache-2.0 |
| playwright-core | 1.61.1 | Apache-2.0 |
| remend | 1.3.0 | Apache-2.0 |
| run | 2.1.3 | Apache-2.0 |
| text-decoder | 1.2.7 | Apache-2.0 |
| tsrs | 0.23.0-ts7.1.0-beta | Apache-2.0 |
| tunnel-agent | 0.6.0 | Apache-2.0 |
| typescript | 5.9.3, 6.0.3 | Apache-2.0 |
| xml-name-validator | 5.0.0 | Apache-2.0 |
| npm | 12.0.2 | Artistic-2.0 |
| @mixmark-io/domino | 2.2.0 | BSD-2-Clause |
| entities | 6.0.1, 8.0.0 | BSD-2-Clause |
| esprima | 4.0.1 | BSD-2-Clause |
| http-cache-semantics | 4.2.0 | BSD-2-Clause |
| json-schema-typed | 8.0.2 | BSD-2-Clause |
| uglify-js | 3.19.3 | BSD-2-Clause |
| webidl-conversions | 3.0.1, 8.0.1 | BSD-2-Clause |
| @protobufjs/aspromise | 1.1.2 | BSD-3-Clause |
| @protobufjs/base64 | 1.1.2 | BSD-3-Clause |
| @protobufjs/codegen | 2.0.5 | BSD-3-Clause |
| @protobufjs/eventemitter | 1.1.1 | BSD-3-Clause |
| @protobufjs/fetch | 1.1.1 | BSD-3-Clause |
| @protobufjs/float | 1.0.2 | BSD-3-Clause |
| @protobufjs/path | 1.1.2 | BSD-3-Clause |
| @protobufjs/pool | 1.1.0 | BSD-3-Clause |
| @protobufjs/utf8 | 1.1.2 | BSD-3-Clause |
| bcrypt-pbkdf | 1.0.2 | BSD-3-Clause |
| buffer-equal-constant-time | 1.0.1 | BSD-3-Clause |
| d3-ease | 3.0.1 | BSD-3-Clause |
| d3-regression | 1.3.10 | BSD-3-Clause |
| diff | 8.0.4 | BSD-3-Clause |
| fast-uri | 3.1.9 | BSD-3-Clause |
| highlight.js | 10.7.3 | BSD-3-Clause |
| ieee754 | 1.2.1 | BSD-3-Clause |
| protobufjs | 7.6.6 | BSD-3-Clause |
| qs | 6.16.2, 6.17.1 | BSD-3-Clause |
| rw | 1.3.3 | BSD-3-Clause |
| smol-toml | 1.9.0 | BSD-3-Clause |
| source-map | 0.6.1 | BSD-3-Clause |
| source-map-js | 1.2.4 | BSD-3-Clause |
| sprintf-js | 1.1.3 | BSD-3-Clause |
| tough-cookie | 5.1.2, 6.0.2 | BSD-3-Clause |
| unix-crypt-td-js | 1.1.4 | BSD-3-Clause |
| @isaacs/nonrecursive-glob-match | 1.0.3 | BlueOak-1.0.0 |
| lru-cache | 11.5.2 | BlueOak-1.0.0 |
| minimatch | 10.2.6, 11.0.3 | BlueOak-1.0.0 |
| @cspell/dict-en-common-misspellings | 2.2.3 | CC BY-SA 4.0 |
| caniuse-lite | 1.0.30001810 | CC-BY-4.0 |
| mdn-data | 2.27.1 | CC0-1.0 |
| @antv/util | 2.0.17 | ISC |
| @js-temporal/polyfill | 0.5.1 | ISC |
| @lucide/solid | 1.75.0 | ISC |
| @ungap/structured-clone | 1.4.0 | ISC |
| chownr | 1.1.4 | ISC |
| d3-array | 3.2.4 | ISC |
| d3-color | 3.1.0 | ISC |
| d3-dispatch | 3.0.1 | ISC |
| d3-dsv | 3.0.1 | ISC |
| d3-fetch | 3.0.1 | ISC |
| d3-force | 3.0.0 | ISC |
| d3-format | 3.1.2 | ISC |
| d3-geo | 3.1.1 | ISC |
| d3-geo-projection | 4.0.0 | ISC |
| d3-hierarchy | 3.1.2 | ISC |
| d3-interpolate | 3.0.1 | ISC |
| d3-path | 3.1.0 | ISC |
| d3-quadtree | 3.0.1 | ISC |
| d3-random | 3.0.1 | ISC |
| d3-scale | 4.0.2 | ISC |
| d3-scale-chromatic | 3.1.0 | ISC |
| d3-shape | 3.2.0 | ISC |
| d3-time | 3.1.0 | ISC |
| d3-time-format | 4.1.0 | ISC |
| d3-timer | 3.0.1 | ISC |
| electron-to-chromium | 1.5.422 | ISC |
| fastq | 1.20.3 | ISC |
| glob-parent | 5.1.2 | ISC |
| graceful-fs | 4.2.11 | ISC |
| hosted-git-info | 9.0.3 | ISC |
| inherits | 2.0.4 | ISC |
| ini | 1.3.8, 6.0.0 | ISC |
| internmap | 2.0.3 | ISC |
| isexe | 2.0.0 | ISC |
| json-stringify-safe | 5.0.1 | ISC |
| knip | 6.40.0 | ISC |
| lockfile | 1.0.4 | ISC |
| lru-cache | 5.1.1, 7.18.3 | ISC |
| once | 1.4.0 | ISC |
| pg-int8 | 1.0.1 | ISC |
| picocolors | 1.1.1 | ISC |
| saxes | 6.0.0 | ISC |
| semver | 6.3.1, 7.8.5 | ISC |
| setprototypeof | 1.2.0 | ISC |
| signal-exit | 3.0.7 | ISC |
| split2 | 4.2.0 | ISC |
| unbash | 4.0.12 | ISC |
| walk-up-path | 4.0.0 | ISC |
| which | 2.0.2 | ISC |
| wrappy | 1.0.2 | ISC |
| yallist | 3.1.1 | ISC |
| yaml | 2.9.0, 2.9.1 | ISC |
| zod-to-json-schema | 3.25.2 | ISC |
| node-liblzma | 2.2.0 | LGPL-3.0 |
| @adobe/css-tools | 4.5.0 | MIT |
| @anthropic-ai/sdk | 0.129.0 | MIT |
| @antv/algorithm | 0.1.26 | MIT |
| @antv/component | 2.1.12 | MIT |
| @antv/event-emitter | 0.1.3 | MIT |
| @antv/expr | 1.0.2 | MIT |
| @antv/g | 6.3.3 | MIT |
| @antv/g-canvas | 2.2.2 | MIT |
| @antv/g-lite | 2.7.2 | MIT |
| @antv/g-math | 3.1.0 | MIT |
| @antv/g-plugin-dragndrop | 2.1.3 | MIT |
| @antv/g6 | 5.1.1 | MIT |
| @antv/graphlib | 2.0.4 | MIT |
| @antv/hierarchy | 0.7.1 | MIT |
| @antv/layout | 2.0.0 | MIT |
| @antv/scale | 0.4.16 | MIT |
| @antv/util | 3.3.11 | MIT |
| @asamuzakjp/css-color | 5.1.11 | MIT |
| @asamuzakjp/dom-selector | 7.1.1 | MIT |
| @asamuzakjp/generational-cache | 1.0.1 | MIT |
| @asamuzakjp/nwsapi | 2.3.9 | MIT |
| @babel/code-frame | 7.29.7 | MIT |
| @babel/compat-data | 7.29.7 | MIT |
| @babel/core | 7.29.7 | MIT |
| @babel/generator | 7.29.8 | MIT |
| @babel/helper-annotate-as-pure | 7.29.7 | MIT |
| @babel/helper-compilation-targets | 7.29.7 | MIT |
| @babel/helper-create-class-features-plugin | 7.29.7 | MIT |
| @babel/helper-globals | 7.29.7 | MIT |
| @babel/helper-member-expression-to-functions | 7.29.7 | MIT |
| @babel/helper-module-imports | 7.18.6, 7.29.7 | MIT |
| @babel/helper-module-transforms | 7.29.7 | MIT |
| @babel/helper-optimise-call-expression | 7.29.7 | MIT |
| @babel/helper-plugin-utils | 7.29.7 | MIT |
| @babel/helper-replace-supers | 7.29.7 | MIT |
| @babel/helper-skip-transparent-expression-wrappers | 7.29.7 | MIT |
| @babel/helper-string-parser | 7.29.7 | MIT |
| @babel/helper-validator-identifier | 7.29.7 | MIT |
| @babel/helper-validator-option | 7.29.7 | MIT |
| @babel/helpers | 7.29.7 | MIT |
| @babel/parser | 7.29.8 | MIT |
| @babel/plugin-syntax-jsx | 7.29.7 | MIT |
| @babel/plugin-syntax-typescript | 7.29.7 | MIT |
| @babel/plugin-transform-modules-commonjs | 7.29.7 | MIT |
| @babel/plugin-transform-typescript | 7.29.7 | MIT |
| @babel/preset-typescript | 7.29.7 | MIT |
| @babel/runtime | 7.29.7 | MIT |
| @babel/template | 7.29.7 | MIT |
| @babel/traverse | 7.29.8 | MIT |
| @babel/types | 7.29.8 | MIT |
| @bcoe/v8-coverage | 1.0.2 | MIT |
| @better-auth/core | 1.7.14 | MIT |
| @better-auth/drizzle-adapter | 1.7.14 | MIT |
| @better-auth/kysely-adapter | 1.7.14 | MIT |
| @better-auth/memory-adapter | 1.7.14 | MIT |
| @better-auth/mongo-adapter | 1.7.14 | MIT |
| @better-auth/prisma-adapter | 1.7.14 | MIT |
| @better-auth/telemetry | 1.7.14 | MIT |
| @better-auth/utils | 0.5.1 | MIT |
| @better-fetch/fetch | 1.3.3 | MIT |
| @borewit/text-codec | 0.2.2 | MIT |
| @bramus/specificity | 2.4.2 | MIT |
| @cspell/cspell-performance-monitor | 10.3.6 | MIT |
| @cspell/cspell-pipe | 10.3.6 | MIT |
| @cspell/cspell-types | 10.3.6 | MIT |
| @cspell/dict-companies | 3.2.13 | MIT |
| @cspell/dict-en_us | 4.4.40 | MIT |
| @cspell/dict-software-terms | 5.4.6 | MIT |
| @csstools/css-calc | 3.3.0 | MIT |
| @csstools/css-color-parser | 4.2.2 | MIT |
| @csstools/css-parser-algorithms | 4.0.0 | MIT |
| @csstools/css-tokenizer | 4.0.0 | MIT |
| @dnd-kit/abstract | 0.5.3 | MIT |
| @dnd-kit/collision | 0.5.3 | MIT |
| @dnd-kit/dom | 0.5.3 | MIT |
| @dnd-kit/geometry | 0.5.3 | MIT |
| @dnd-kit/helpers | 0.5.3 | MIT |
| @dnd-kit/state | 0.5.3 | MIT |
| @earendil-works/pi-agent-core | 1.7.0 | MIT |
| @earendil-works/pi-ai | 1.7.0 | MIT |
| @earendil-works/pi-codemode | 1.7.0 | MIT |
| @earendil-works/pi-coding-agent | 1.7.0 | MIT |
| @earendil-works/pi-mcp | 1.7.0 | MIT |
| @earendil-works/pi-schema | 1.7.0 | MIT |
| @earendil-works/pi-telemetry | 1.7.0 | MIT |
| @earendil-works/pi-tui | 1.7.0 | MIT |
| @emnapi/core | 1.11.3 | MIT |
| @emnapi/runtime | 1.11.3 | MIT |
| @emnapi/wasi-threads | 1.2.3 | MIT |
| @esbuild/linux-x64 | 0.25.12, 0.28.1, 0.28.2 | MIT |
| @exodus/bytes | 1.15.1 | MIT |
| @floating-ui/core | 1.8.0 | MIT |
| @floating-ui/dom | 1.8.0 | MIT |
| @floating-ui/utils | 0.2.12 | MIT |
| @hono/node-server | 2.1.11 | MIT |
| @jridgewell/gen-mapping | 0.3.13 | MIT |
| @jridgewell/remapping | 2.3.5 | MIT |
| @jridgewell/resolve-uri | 3.1.2 | MIT |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT |
| @jridgewell/trace-mapping | 0.3.31 | MIT |
| @keyv/serialize | 1.1.1 | MIT |
| @kobalte/core | 2.1.0 | MIT |
| @kobalte/utils | 2.0.0 | MIT |
| @kurkle/color | 0.3.4 | MIT |
| @modelcontextprotocol/sdk | 1.32.2 | MIT |
| @napi-rs/wasm-runtime | 1.1.6, 1.2.3 | MIT |
| @noble/ciphers | 2.2.0 | MIT |
| @noble/curves | 2.2.0 | MIT |
| @noble/hashes | 2.2.0 | MIT |
| @nodable/entities | 3.1.0 | MIT |
| @nodelib/fs.scandir | 2.1.5 | MIT |
| @nodelib/fs.stat | 2.0.5 | MIT |
| @nodelib/fs.walk | 1.2.8 | MIT |
| @oxc-parser/binding-linux-x64-gnu | 0.127.0, 0.139.0, 0.150.0 | MIT |
| @oxc-project/types | 0.127.0, 0.139.0, 0.150.0 | MIT |
| @oxc-resolver/binding-linux-x64-gnu | 11.21.2, 11.24.2 | MIT |
| @oxfmt/binding-linux-x64-gnu | 0.75.0 | MIT |
| @oxlint-tsgolint/linux-x64 | 7.0.2005 | MIT |
| @oxlint/binding-linux-x64-gnu | 1.90.0 | MIT |
| @pinojs/redact | 0.4.0 | MIT |
| @pnpm/exe.linux-x64 | 12.3.4 | MIT |
| @preact/signals-core | 1.14.5 | MIT |
| @rolldown/binding-linux-x64-gnu | 1.1.5 | MIT |
| @rolldown/pluginutils | 1.0.1 | MIT |
| @sec-ant/readable-stream | 0.4.1 | MIT |
| @shikijs/core | 4.2.0 | MIT |
| @shikijs/engine-javascript | 4.2.0 | MIT |
| @shikijs/engine-oniguruma | 4.2.0 | MIT |
| @shikijs/langs | 4.2.0 | MIT |
| @shikijs/primitive | 4.2.0 | MIT |
| @shikijs/themes | 4.2.0 | MIT |
| @shikijs/types | 4.2.0 | MIT |
| @shikijs/vscode-textmate | 10.0.2 | MIT |
| @sindresorhus/is | 8.1.0 | MIT |
| @solid-primitives/a11y | 1.0.0 | MIT |
| @solid-primitives/controlled-signal | 1.0.0 | MIT |
| @solid-primitives/drag-drop | 0.1.0 | MIT |
| @solid-primitives/event-listener | 3.0.0 | MIT |
| @solid-primitives/focus | 1.0.0 | MIT |
| @solid-primitives/form | 1.0.1 | MIT |
| @solid-primitives/i18n | 3.0.1 | MIT |
| @solid-primitives/interaction | 1.1.0 | MIT |
| @solid-primitives/keyboard | 2.1.0 | MIT |
| @solid-primitives/keyed | 3.0.0 | MIT |
| @solid-primitives/map | 1.0.0 | MIT |
| @solid-primitives/media | 4.0.0 | MIT |
| @solid-primitives/platform | 1.0.0 | MIT |
| @solid-primitives/presence | 1.1.0 | MIT |
| @solid-primitives/props | 4.0.0 | MIT |
| @solid-primitives/refs | 3.0.0 | MIT |
| @solid-primitives/resize-observer | 4.1.0 | MIT |
| @solid-primitives/rootless | 2.0.0 | MIT |
| @solid-primitives/scroll | 3.1.0 | MIT |
| @solid-primitives/static-store | 1.0.0 | MIT |
| @solid-primitives/transition-group | 2.0.0 | MIT |
| @solid-primitives/trigger | 3.0.0 | MIT |
| @solid-primitives/upload | 1.0.0 | MIT |
| @solid-primitives/utils | 7.0.1 | MIT |
| @solidjs/babel-plugin | 2.0.0 | MIT |
| @solidjs/compiler | 2.0.0 | MIT |
| @solidjs/compiler-linux-x64-gnu | 2.0.0 | MIT |
| @solidjs/compiler-wasm32-wasi | 2.0.0 | MIT |
| @solidjs/meta | 2.0.0 | MIT |
| @solidjs/router | 2.0.0 | MIT |
| @solidjs/signals | 2.0.0 | MIT |
| @solidjs/vite-plugin | 3.0.1 | MIT |
| @solidjs/web | 2.0.0 | MIT |
| @stablelib/base64 | 1.0.1 | MIT |
| @standard-schema/spec | 1.1.0 | MIT |
| @storybook/addon-a11y | 10.6.7 | MIT |
| @storybook/builder-vite | 10.6.7 | MIT |
| @storybook/global | 5.0.0 | MIT |
| @storybook/icons | 2.2.0 | MIT |
| @tailwindcss/node | 4.3.2 | MIT |
| @tailwindcss/oxide | 4.3.2 | MIT |
| @tailwindcss/oxide-linux-x64-gnu | 4.3.2 | MIT |
| @tailwindcss/vite | 4.3.2 | MIT |
| @tanstack/store | 0.11.2 | MIT |
| @tanstack/table-core | 9.2.4 | MIT |
| @tanstack/virtual-core | 3.17.3 | MIT |
| @testing-library/dom | 10.4.2 | MIT |
| @testing-library/jest-dom | 6.9.1 | MIT |
| @testing-library/user-event | 14.6.10 | MIT |
| @tokenizer/inflate | 0.4.1 | MIT |
| @tokenizer/token | 0.3.0 | MIT |
| @tybys/wasm-util | 0.10.3 | MIT |
| @types/aria-query | 5.0.4 | MIT |
| @types/babel__core | 7.20.5 | MIT |
| @types/babel__generator | 7.27.0 | MIT |
| @types/babel__template | 7.4.4 | MIT |
| @types/babel__traverse | 7.28.0 | MIT |
| @types/braces | 3.0.5 | MIT |
| @types/chai | 5.2.3 | MIT |
| @types/d3-array | 3.2.2 | MIT |
| @types/d3-color | 3.1.3 | MIT |
| @types/d3-dispatch | 3.0.7 | MIT |
| @types/d3-dsv | 3.0.7 | MIT |
| @types/d3-ease | 3.0.2 | MIT |
| @types/d3-fetch | 3.0.7 | MIT |
| @types/d3-force | 3.0.10 | MIT |
| @types/d3-format | 3.0.4 | MIT |
| @types/d3-geo | 3.1.1 | MIT |
| @types/d3-hierarchy | 3.1.7 | MIT |
| @types/d3-interpolate | 3.0.4 | MIT |
| @types/d3-path | 3.1.1 | MIT |
| @types/d3-quadtree | 3.0.6 | MIT |
| @types/d3-random | 3.0.4 | MIT |
| @types/d3-scale | 4.0.9 | MIT |
| @types/d3-scale-chromatic | 3.1.0 | MIT |
| @types/d3-shape | 3.2.0 | MIT |
| @types/d3-time | 3.0.4 | MIT |
| @types/d3-timer | 3.0.2 | MIT |
| @types/deep-eql | 4.0.2 | MIT |
| @types/estree | 1.0.9 | MIT |
| @types/geojson | 7946.0.16 | MIT |
| @types/hast | 3.0.5 | MIT |
| @types/http-cache-semantics | 4.2.0 | MIT |
| @types/mdast | 4.0.4 | MIT |
| @types/micromatch | 4.0.10 | MIT |
| @types/node | 24.13.2 | MIT |
| @types/nodemailer | 8.0.2 | MIT |
| @types/pg | 8.20.0 | MIT |
| @types/resolve | 1.20.6 | MIT |
| @types/retry | 0.12.0 | MIT |
| @types/trusted-types | 2.0.7 | MIT |
| @types/unist | 3.0.3 | MIT |
| @verdaccio/auth | 8.1.3 | MIT |
| @verdaccio/config | 8.3.0 | MIT |
| @verdaccio/core | 8.3.0 | MIT |
| @verdaccio/file-locking | 13.1.0 | MIT |
| @verdaccio/hooks | 8.1.4 | MIT |
| @verdaccio/loaders | 8.1.3 | MIT |
| @verdaccio/local-storage-legacy | 11.4.3 | MIT |
| @verdaccio/logger | 8.1.3 | MIT |
| @verdaccio/logger-commons | 8.1.3 | MIT |
| @verdaccio/logger-prettify | 8.1.0 | MIT |
| @verdaccio/middleware | 8.1.3 | MIT |
| @verdaccio/package-filter | 13.2.1 | MIT |
| @verdaccio/search-indexer | 8.1.0 | MIT |
| @verdaccio/signature | 8.1.3 | MIT |
| @verdaccio/streams | 10.3.0 | MIT |
| @verdaccio/tarball | 13.1.3 | MIT |
| @verdaccio/ui-theme | 9.0.0-next-9.28 | MIT |
| @verdaccio/url | 13.1.3 | MIT |
| @vitest/coverage-v8 | 5.0.5 | MIT |
| @vitest/expect | 3.2.4 | MIT |
| @vitest/istanbul-lib-coverage | 1.0.2 | MIT |
| @vitest/istanbul-lib-report | 1.0.2 | MIT |
| @vitest/mocker | 5.0.5 | MIT |
| @vitest/pretty-format | 3.2.4 | MIT |
| @vitest/spy | 3.2.4, 5.0.5 | MIT |
| @vitest/utils | 3.2.4 | MIT |
| @volar/language-core | 2.4.31 | MIT |
| @volar/language-service | 2.4.31 | MIT |
| @volar/source-map | 2.4.31 | MIT |
| @volar/typescript | 2.4.31 | MIT |
| @webcontainer/env | 1.1.1 | MIT |
| abort-controller | 3.0.0 | MIT |
| accepts | 1.3.8, 2.0.0 | MIT |
| agent-base | 6.0.2, 7.1.4, 9.0.0 | MIT |
| ajv | 8.20.0 | MIT |
| ajv-formats | 3.0.1 | MIT |
| ansi-regex | 5.0.1 | MIT |
| ansi-styles | 5.2.0 | MIT |
| anynum | 1.0.1 | MIT |
| apache-md5 | 1.1.8 | MIT |
| array-flatten | 1.1.1 | MIT |
| array-union | 2.1.0 | MIT |
| asn1 | 0.2.6 | MIT |
| assert-plus | 1.0.0 | MIT |
| assertion-error | 2.0.1 | MIT |
| ast-types | 0.16.3 | MIT |
| ast-v8-to-istanbul | 1.0.8 | MIT |
| async | 3.2.6 | MIT |
| asynckit | 0.4.0 | MIT |
| atomic-sleep | 1.0.0 | MIT |
| aws4 | 1.13.2 | MIT |
| balanced-match | 4.0.4 | MIT |
| base64-arraybuffer | 1.0.2 | MIT |
| base64-js | 1.5.1 | MIT |
| bcryptjs | 2.4.3 | MIT |
| better-auth | 1.7.14 | MIT |
| better-call | 1.4.4 | MIT |
| bidi-js | 1.1.0 | MIT |
| bignumber.js | 9.3.1 | MIT |
| bl | 4.1.0 | MIT |
| body-parser | 1.20.9, 2.4.0 | MIT |
| bowser | 2.14.1 | MIT |
| brace-expansion | 5.0.12 | MIT |
| braces | 3.0.3 | MIT |
| browserify-zlib | 0.1.4 | MIT |
| browserslist | 4.28.9 | MIT |
| bubblesets-js | 2.3.4 | MIT |
| buffer | 5.7.1, 6.0.3 | MIT |
| buffer-from | 1.1.2 | MIT |
| bufferutil | 4.1.0 | MIT |
| bundle-name | 4.1.1 | MIT |
| byte-counter | 0.1.0 | MIT |
| bytes | 3.1.2 | MIT |
| cacheable-lookup | 7.0.0 | MIT |
| cacheable-request | 13.0.19 | MIT |
| call-bind-apply-helpers | 1.0.2 | MIT |
| call-bound | 1.0.4 | MIT |
| ccount | 2.0.1 | MIT |
| chai | 5.3.3, 6.3.0 | MIT |
| chalk | 6.0.0 | MIT |
| character-entities-html4 | 2.1.0 | MIT |
| character-entities-legacy | 3.0.0 | MIT |
| chart.js | 4.5.1 | MIT |
| check-error | 2.1.3 | MIT |
| chokidar | 5.0.0 | MIT |
| chunk-data | 0.1.0 | MIT |
| cjs-module-lexer | 2.2.1 | MIT |
| clipanion | 4.0.0-rc.4 | MIT |
| clsx | 2.1.1 | MIT |
| cmdk-solid | 2.0.0-rc.0 | MIT |
| color-name | 1.1.4 | MIT |
| color-string | 1.9.1 | MIT |
| colorette | 2.0.20 | MIT |
| combined-stream | 1.0.8 | MIT |
| comma-separated-tokens | 2.0.3 | MIT |
| commander | 6.2.1, 7.2.0 | MIT |
| compressible | 2.0.18 | MIT |
| compression | 1.8.2 | MIT |
| content-disposition | 0.5.4, 1.1.0 | MIT |
| content-type | 1.0.5, 2.1.0 | MIT |
| convert-source-map | 2.0.0 | MIT |
| cookie | 0.7.2 | MIT |
| cookie-signature | 1.0.7, 1.2.2 | MIT |
| core-util-is | 1.0.2, 1.0.3 | MIT |
| cors | 2.8.6 | MIT |
| cross-spawn | 7.0.6 | MIT |
| cspell-dictionary | 10.3.6 | MIT |
| cspell-trie-lib | 10.3.6 | MIT |
| css-line-break | 2.1.0 | MIT |
| css-tree | 3.2.1 | MIT |
| css.escape | 1.5.1 | MIT |
| csstype | 3.2.3 | MIT |
| d3-binarytree | 1.0.2 | MIT |
| d3-force-3d | 3.0.6 | MIT |
| d3-octree | 1.1.0 | MIT |
| dagre | 0.8.5 | MIT |
| dashdash | 1.14.1 | MIT |
| data-uri-to-buffer | 4.0.1 | MIT |
| data-urls | 7.0.0 | MIT |
| dayjs | 1.11.18 | MIT |
| debug | 2.6.9, 4.4.3 | MIT |
| decimal.js | 10.6.0 | MIT |
| decompress-response | 6.0.0, 10.0.0 | MIT |
| deep-eql | 5.0.2 | MIT |
| deep-extend | 0.6.0 | MIT |
| default-browser | 5.5.1 | MIT |
| default-browser-id | 5.0.1 | MIT |
| define-lazy-prop | 3.0.0 | MIT |
| defu | 6.1.7 | MIT |
| delayed-stream | 1.0.0 | MIT |
| depd | 2.0.0 | MIT |
| dequal | 2.0.3 | MIT |
| destroy | 1.2.0 | MIT |
| devlop | 1.1.0 | MIT |
| dir-glob | 3.0.1 | MIT |
| dom-accessibility-api | 0.5.16, 0.6.3 | MIT |
| drizzle-kit | 1.0.0-rc.4, 1.0.0-rc.5 | MIT |
| dunder-proto | 1.0.1 | MIT |
| duplexify | 3.7.1 | MIT |
| ecc-jsbn | 0.1.2 | MIT |
| ee-first | 1.1.1 | MIT |
| embla-carousel | 8.6.0 | MIT |
| encodeurl | 2.0.0 | MIT |
| end-of-stream | 1.4.5 | MIT |
| enhanced-resolve | 5.21.6 | MIT |
| envinfo | 7.21.0 | MIT |
| es-define-property | 1.0.1 | MIT |
| es-errors | 1.3.0 | MIT |
| es-module-lexer | 2.3.2 | MIT |
| es-object-atoms | 1.1.2 | MIT |
| es-set-tostringtag | 2.1.0 | MIT |
| esbuild | 0.25.12, 0.28.1, 0.28.2 | MIT |
| escalade | 3.2.0 | MIT |
| escape-html | 1.0.3 | MIT |
| estree-walker | 3.0.3 | MIT |
| etag | 1.8.1 | MIT |
| event-target-shim | 5.0.1 | MIT |
| eventemitter3 | 5.0.4 | MIT |
| events | 3.3.0 | MIT |
| eventsource | 3.0.7 | MIT |
| eventsource-parser | 3.1.1 | MIT |
| express | 4.22.2, 5.2.1 | MIT |
| express-rate-limit | 5.5.1, 8.7.0 | MIT |
| extend | 3.0.2 | MIT |
| extsprintf | 1.3.0 | MIT |
| fast-deep-equal | 3.1.3 | MIT |
| fast-equals | 6.0.4 | MIT |
| fast-fifo | 1.3.2 | MIT |
| fast-glob | 3.3.3 | MIT |
| fast-xml-builder | 1.3.2 | MIT |
| fast-xml-parser | 5.12.1 | MIT |
| fd-package-json | 2.0.0 | MIT |
| fdir | 6.5.0 | MIT |
| fecha | 4.2.3 | MIT |
| fetch-blob | 3.2.0 | MIT |
| fflate | 0.8.3 | MIT |
| file-type | 21.3.4 | MIT |
| filesystem-routing | 0.5.0 | MIT |
| fill-range | 7.1.1 | MIT |
| finalhandler | 1.3.2, 2.1.1 | MIT |
| form-data | 4.0.6 | MIT |
| formatly | 0.7.1 | MIT |
| formdata-polyfill | 4.0.10 | MIT |
| forwarded | 0.2.0 | MIT |
| framer-motion | 13.1.1 | MIT |
| fresh | 0.5.2, 2.0.0 | MIT |
| fs-constants | 1.0.0 | MIT |
| function-bind | 1.1.2 | MIT |
| gensync | 1.0.0-beta.2 | MIT |
| get-east-asian-width | 1.6.0 | MIT |
| get-intrinsic | 1.3.0 | MIT |
| get-proto | 1.0.1 | MIT |
| get-stream | 9.0.1 | MIT |
| get-tsconfig | 4.14.3 | MIT |
| getpass | 0.1.7 | MIT |
| github-from-package | 0.0.0 | MIT |
| gl-matrix | 3.4.4 | MIT |
| globby | 11.1.0 | MIT |
| gopd | 1.2.0 | MIT |
| got | 15.1.0 | MIT |
| graphlib | 2.1.8 | MIT |
| gunzip-maybe | 1.4.2 | MIT |
| handlebars | 4.7.10 | MIT |
| has-flag | 4.0.0 | MIT |
| has-symbols | 1.1.0 | MIT |
| has-tostringtag | 1.0.2 | MIT |
| hash-wasm | 4.12.0 | MIT |
| hasown | 2.0.4 | MIT |
| hast-util-to-html | 9.0.5 | MIT |
| hast-util-whitespace | 3.0.0 | MIT |
| hono | 4.13.19 | MIT |
| html-encoding-sniffer | 6.0.0 | MIT |
| html-entities | 2.3.3 | MIT |
| html-void-elements | 3.0.0 | MIT |
| html2canvas | 1.4.1 | MIT |
| http-errors | 2.0.1 | MIT |
| http-proxy-agent | 9.1.0 | MIT |
| http-signature | 1.4.0 | MIT |
| http-status-codes | 2.3.0 | MIT |
| http2-wrapper | 2.2.1 | MIT |
| https-proxy-agent | 5.0.1, 7.0.6, 9.1.0 | MIT |
| iconv-lite | 0.4.24, 0.6.3, 0.7.3 | MIT |
| ignore | 5.3.2, 7.0.8 | MIT |
| indent-string | 4.0.0 | MIT |
| ip-address | 10.7.6 | MIT |
| ipaddr.js | 1.9.1, 2.2.0 | MIT |
| is-any-array | 3.0.0 | MIT |
| is-arrayish | 0.3.4 | MIT |
| is-core-module | 2.17.0 | MIT |
| is-deflate | 1.0.0 | MIT |
| is-docker | 3.0.0 | MIT |
| is-extglob | 2.1.1 | MIT |
| is-glob | 4.0.3 | MIT |
| is-gzip | 1.0.0 | MIT |
| is-inside-container | 1.0.0 | MIT |
| is-number | 7.0.0 | MIT |
| is-potential-custom-element-name | 1.0.1 | MIT |
| is-promise | 2.2.2, 4.0.0 | MIT |
| is-stream | 4.0.1 | MIT |
| is-typedarray | 1.0.0 | MIT |
| is-unsafe | 2.0.3 | MIT |
| is-what | 4.1.16 | MIT |
| is-wsl | 3.1.1 | MIT |
| isarray | 1.0.0 | MIT |
| isstream | 0.1.2 | MIT |
| jiti | 2.7.0 | MIT |
| jose | 6.2.3 | MIT |
| js-tokens | 4.0.0, 10.0.0 | MIT |
| js-yaml | 5.4.1 | MIT |
| jsbn | 0.1.1 | MIT |
| jsdom | 29.1.1 | MIT |
| jsesc | 3.1.0 | MIT |
| json-bigint | 1.0.0 | MIT |
| json-schema-to-ts | 3.1.1 | MIT |
| json-schema-traverse | 1.0.0 | MIT |
| json5 | 2.2.3 | MIT |
| jsonc-parser | 3.3.1 | MIT |
| jsonparse | 1.3.1 | MIT |
| jsonwebtoken | 9.0.3 | MIT |
| jsprim | 2.0.2 | MIT |
| jwa | 2.0.1 | MIT |
| jws | 4.0.1 | MIT |
| keyv | 5.6.0 | MIT |
| kysely | 0.29.7 | MIT |
| lodash | 4.18.1 | MIT |
| lodash.includes | 4.3.0 | MIT |
| lodash.isboolean | 3.0.3 | MIT |
| lodash.isinteger | 4.0.4 | MIT |
| lodash.isnumber | 3.0.3 | MIT |
| lodash.isplainobject | 4.0.6 | MIT |
| lodash.isstring | 4.0.1 | MIT |
| lodash.once | 4.1.1 | MIT |
| loupe | 3.2.1 | MIT |
| lowdb | 1.0.0 | MIT |
| lowercase-keys | 3.0.0, 4.0.1 | MIT |
| lz-string | 1.5.0 | MIT |
| magic-string | 0.30.21, 1.4.3 | MIT |
| magicast | 0.5.5 | MIT |
| marked | 18.0.7, 18.0.11 | MIT |
| marked-cjk-friendly | 0.1.2 | MIT |
| math-intrinsics | 1.1.0 | MIT |
| mdast-util-to-hast | 13.2.1 | MIT |
| media-typer | 0.3.0, 1.1.1 | MIT |
| merge-anything | 5.1.7 | MIT |
| merge-descriptors | 1.0.3, 2.0.0 | MIT |
| merge2 | 1.4.1 | MIT |
| methods | 1.1.2 | MIT |
| micromark-util-character | 2.1.1 | MIT |
| micromark-util-encode | 2.0.1 | MIT |
| micromark-util-sanitize-uri | 2.0.1 | MIT |
| micromark-util-symbol | 2.0.1 | MIT |
| micromark-util-types | 2.0.2 | MIT |
| micromatch | 4.0.8 | MIT |
| mime | 1.6.0, 3.0.0 | MIT |
| mime-db | 1.52.0, 1.54.0 | MIT |
| mime-types | 2.1.35, 3.0.2 | MIT |
| mimic-response | 3.1.0, 4.0.0 | MIT |
| min-indent | 1.0.1 | MIT |
| minimist | 1.2.8 | MIT |
| mkdirp | 1.0.4 | MIT |
| mkdirp-classic | 0.5.3 | MIT |
| ml-array-max | 2.0.0 | MIT |
| ml-array-min | 2.0.0 | MIT |
| ml-array-rescale | 2.0.0 | MIT |
| ml-matrix | 6.15.1 | MIT |
| modern-tar | 0.7.7 | MIT |
| morphdom | 2.7.8 | MIT |
| motion-dom | 13.1.1 | MIT |
| motion-utils | 13.5.0 | MIT |
| ms | 2.0.0, 2.1.3 | MIT |
| nanoid | 3.3.20 | MIT |
| nanostores | 1.5.5 | MIT |
| napi-build-utils | 2.0.0 | MIT |
| negotiator | 0.6.3, 0.6.4, 1.1.0 | MIT |
| neo-async | 2.6.2 | MIT |
| node-abi | 3.101.0 | MIT |
| node-addon-api | 8.9.2 | MIT |
| node-domexception | 1.0.0 | MIT |
| node-fetch | 2.6.7, 3.3.2 | MIT |
| node-gyp-build | 4.8.4 | MIT |
| node-releases | 2.0.54 | MIT |
| normalize-url | 8.1.1 | MIT |
| object-assign | 4.1.1 | MIT |
| object-inspect | 1.13.4 | MIT |
| obug | 3.0.0 | MIT |
| on-exit-leak-free | 2.1.2 | MIT |
| on-finished | 2.4.1 | MIT |
| on-headers | 1.1.0 | MIT |
| oniguruma-parser | 0.12.2 | MIT |
| oniguruma-to-es | 4.3.6 | MIT |
| open | 10.2.0 | MIT |
| oxc-parser | 0.127.0, 0.139.0, 0.150.0 | MIT |
| oxc-resolver | 11.21.2, 11.24.2 | MIT |
| oxfmt | 0.75.0 | MIT |
| oxlint | 1.90.0 | MIT |
| oxlint-tsgolint | 7.0.2005 | MIT |
| p-retry | 4.6.2 | MIT |
| package-manager-detector | 1.9.0 | MIT |
| pako | 0.2.9 | MIT |
| papaparse | 5.7.0 | MIT |
| parse5 | 7.3.0, 8.0.1 | MIT |
| parseurl | 1.3.3 | MIT |
| partial-json | 0.1.7 | MIT |
| path-browserify | 1.0.1 | MIT |
| path-expression-matcher | 1.6.2 | MIT |
| path-key | 3.1.1 | MIT |
| path-parse | 1.0.7 | MIT |
| path-to-regexp | 0.1.13, 8.4.2 | MIT |
| path-type | 4.0.0 | MIT |
| pathval | 2.0.1 | MIT |
| peek-stream | 1.1.3 | MIT |
| performance-now | 2.1.0 | MIT |
| pg | 8.22.0 | MIT |
| pg-cloudflare | 1.4.0 | MIT |
| pg-connection-string | 2.14.0 | MIT |
| pg-pool | 3.14.0 | MIT |
| pg-protocol | 1.16.0 | MIT |
| pg-types | 2.2.0 | MIT |
| pgpass | 1.0.5 | MIT |
| picomatch | 2.3.2, 4.0.7 | MIT |
| pify | 3.0.0 | MIT |
| pino | 9.14.0 | MIT |
| pino-abstract-transport | 1.2.0, 2.0.0 | MIT |
| pino-std-serializers | 7.1.0 | MIT |
| pkce-challenge | 5.0.1 | MIT |
| pnpm | 12.3.4 | MIT |
| postcss | 8.5.33 | MIT |
| postgres-array | 2.0.0 | MIT |
| postgres-bytea | 1.0.1 | MIT |
| postgres-date | 1.0.7 | MIT |
| postgres-interval | 1.2.0 | MIT |
| prebuild-install | 7.1.3 | MIT |
| pretty-format | 27.5.1 | MIT |
| process | 0.11.10 | MIT |
| process-nextick-args | 2.0.1 | MIT |
| process-warning | 1.0.0, 5.1.0 | MIT |
| proper-lockfile | 4.1.2 | MIT |
| property-information | 7.2.0 | MIT |
| proxy-addr | 2.0.8 | MIT |
| proxy-agent-negotiate | 1.1.0 | MIT |
| pump | 2.0.1, 3.0.4 | MIT |
| pumpify | 1.5.1 | MIT |
| punycode | 2.3.1 | MIT |
| queue-microtask | 1.2.3 | MIT |
| quick-format-unescaped | 4.0.4 | MIT |
| quick-lru | 5.1.1 | MIT |
| quickjs-wasi | 3.6.2 | MIT |
| radix3 | 1.1.2 | MIT |
| range-parser | 1.2.1, 1.3.0 | MIT |
| raw-body | 2.5.3, 3.0.2 | MIT |
| re2js | 1.3.3 | MIT |
| react-is | 17.0.2 | MIT |
| readable-stream | 2.3.8, 3.6.2, 4.7.0 | MIT |
| readdirp | 5.1.1 | MIT |
| real-require | 0.2.0 | MIT |
| recast | 0.23.21 | MIT |
| redent | 3.0.0 | MIT |
| regex | 6.1.0 | MIT |
| regex-recursion | 6.0.2 | MIT |
| regex-utilities | 2.3.0 | MIT |
| require-from-string | 2.0.2 | MIT |
| resolve | 1.22.12 | MIT |
| resolve-alpn | 1.2.1 | MIT |
| resolve-pkg-maps | 1.0.0 | MIT |
| resolve.exports | 2.0.3 | MIT |
| responselike | 4.0.2 | MIT |
| retry | 0.12.0, 0.13.1 | MIT |
| reusify | 1.1.0 | MIT |
| rolldown | 1.1.5, 1.1.8 | MIT |
| rou3 | 0.9.2 | MIT |
| router | 2.2.0 | MIT |
| run-applescript | 7.1.0 | MIT |
| run-parallel | 1.2.0 | MIT |
| safe-buffer | 5.1.2, 5.2.1 | MIT |
| safe-stable-stringify | 2.5.0 | MIT |
| safer-buffer | 2.1.2 | MIT |
| seek-bzip | 2.0.0 | MIT |
| send | 0.19.2, 1.2.1 | MIT |
| seroval | 1.8.2 | MIT |
| seroval-plugins | 1.8.0 | MIT |
| serve-static | 1.16.3, 2.2.1 | MIT |
| set-cookie-parser | 3.2.2 | MIT |
| shebang-command | 2.0.0 | MIT |
| shebang-regex | 3.0.0 | MIT |
| shiki | 4.2.0 | MIT |
| side-channel | 1.1.1 | MIT |
| side-channel-list | 1.0.1 | MIT |
| side-channel-map | 1.0.1 | MIT |
| side-channel-weakmap | 1.0.2 | MIT |
| simple-concat | 1.0.1 | MIT |
| simple-get | 4.0.1 | MIT |
| simple-swizzle | 0.2.4 | MIT |
| slash | 3.0.0 | MIT |
| solid-js | 2.0.0 | MIT |
| sonic-boom | 3.8.1, 4.2.1 | MIT |
| space-separated-tokens | 2.0.2 | MIT |
| sql.js | 1.15.2 | MIT |
| sshpk | 1.18.0 | MIT |
| standardwebhooks | 1.1.1 | MIT |
| statuses | 2.0.2 | MIT |
| std-env | 4.3.0 | MIT |
| steno | 0.4.4 | MIT |
| storybook | 10.6.7 | MIT |
| storybook-solidjs-vite | 10.7.4 | MIT |
| stream-shift | 1.0.3 | MIT |
| streamx | 2.28.1 | MIT |
| string_decoder | 1.1.1, 1.3.0 | MIT |
| stringify-entities | 4.0.4 | MIT |
| strip-indent | 3.0.0 | MIT |
| strip-json-comments | 2.0.1, 5.0.3 | MIT |
| strnum | 2.5.1 | MIT |
| strtok3 | 10.6.3 | MIT |
| supports-color | 7.2.0 | MIT |
| supports-preserve-symlinks-flag | 1.0.0 | MIT |
| svg-path-parser | 1.1.0 | MIT |
| symbol-tree | 3.2.4 | MIT |
| tagged-tag | 1.0.0 | MIT |
| tailwind-merge | 3.6.0 | MIT |
| tailwindcss | 4.3.2 | MIT |
| tapable | 2.3.3 | MIT |
| tar-fs | 2.1.5 | MIT |
| tar-stream | 2.2.0, 3.2.0 | MIT |
| teex | 1.0.1 | MIT |
| text-segmentation | 1.0.3 | MIT |
| thread-stream | 3.2.0 | MIT |
| through | 2.3.8 | MIT |
| through2 | 2.0.5 | MIT |
| tiny-invariant | 1.3.3 | MIT |
| tinybench | 6.2.2 | MIT |
| tinyexec | 1.3.1 | MIT |
| tinyglobby | 0.2.17 | MIT |
| tinypool | 2.2.0 | MIT |
| tinyrainbow | 2.0.0, 3.2.0 | MIT |
| tinyspy | 4.0.6 | MIT |
| tldts | 6.1.86, 7.4.12 | MIT |
| tldts-core | 6.1.86, 7.4.12 | MIT |
| to-regex-range | 5.0.1 | MIT |
| toidentifier | 1.0.1 | MIT |
| token-types | 6.1.2 | MIT |
| tr46 | 0.0.3, 6.0.0 | MIT |
| trim-lines | 3.0.1 | MIT |
| ts-algebra | 2.0.0 | MIT |
| ts-dedent | 2.3.0 | MIT |
| tsx | 4.23.15 | MIT |
| turndown | 7.2.4 | MIT |
| tw-animate-css | 1.2.8 | MIT |
| typanion | 3.14.0 | MIT |
| type-is | 1.6.18, 2.1.0 | MIT |
| typebox | 1.3.27 | MIT |
| uint8array-extras | 1.5.0 | MIT |
| undici | 7.30.2, 8.12.4 | MIT |
| undici-types | 7.18.2 | MIT |
| unist-util-is | 6.0.1 | MIT |
| unist-util-position | 5.0.0 | MIT |
| unist-util-stringify-position | 4.0.0 | MIT |
| unist-util-visit | 5.1.0 | MIT |
| unist-util-visit-parents | 6.0.2 | MIT |
| unpipe | 1.0.0 | MIT |
| update-browserslist-db | 1.3.2 | MIT |
| use-sync-external-store | 1.7.0 | MIT |
| utf-8-validate | 6.0.6 | MIT |
| util-deprecate | 1.0.2 | MIT |
| utils-merge | 1.0.1 | MIT |
| utrie | 1.0.2 | MIT |
| valibot | 1.4.2 | MIT |
| validator | 13.15.26 | MIT |
| vary | 1.1.2 | MIT |
| verdaccio | 6.10.1 | MIT |
| verdaccio-audit | 13.1.3 | MIT |
| verdaccio-htpasswd | 13.1.3 | MIT |
| verror | 1.10.0 | MIT |
| vfile | 6.0.3 | MIT |
| vfile-message | 4.0.3 | MIT |
| vite | 8.1.7 | MIT |
| vitefu | 1.1.3 | MIT |
| vitest | 5.0.5 | MIT |
| vscode-jsonrpc | 10.0.0 | MIT |
| vscode-languageserver-protocol | 3.18.5 | MIT |
| vscode-languageserver-textdocument | 1.0.16 | MIT |
| vscode-languageserver-types | 3.18.5 | MIT |
| vscode-uri | 3.2.0 | MIT |
| w3c-xmlserializer | 5.0.0 | MIT |
| web-streams-polyfill | 3.3.3 | MIT |
| whatwg-mimetype | 5.0.0 | MIT |
| whatwg-url | 5.0.0, 16.0.1 | MIT |
| why-is-node-running | 3.2.1 | MIT |
| wordwrap | 1.0.0 | MIT |
| ws | 8.22.0 | MIT |
| wsl-utils | 0.1.0 | MIT |
| xml-naming | 0.3.0 | MIT |
| xmlchars | 2.2.0 | MIT |
| xtend | 4.0.2 | MIT |
| zod | 4.6.7 | MIT |
| zwitch | 2.0.4 | MIT |
| @antv/vendor | 1.0.11 | MIT AND ISC |
| @csstools/color-helpers | 6.1.1 | MIT-0 |
| @csstools/css-syntax-patches-for-csstree | 1.1.12 | MIT-0 |
| nodemailer | 10.3.1 | MIT-0 |
| axe-core | 4.14.0 | MPL-2.0 |
| lightningcss | 1.32.0 | MPL-2.0 |
| lightningcss-linux-x64-gnu | 1.32.0 | MPL-2.0 |
| @fontsource-variable/dm-sans | 5.3.0 | OFL-1.1 |
| argparse | 2.0.1 | Python-2.0 |
| fast-sha256 | 1.3.0 | Unlicense |
| postgres | 3.4.7 | Unlicense |
| tweetnacl | 0.14.5 | Unlicense |
| truncate-utf8-bytes | 1.0.2 | WTFPL |
| sanitize-filename | 1.6.4 | WTFPL OR ISC |

## License and notice files in the repository

- [LICENSE](../LICENSE)
- [packages/app-host/src/storage/LICENSE.better-auth](../packages/app-host/src/storage/LICENSE.better-auth)
- [packages/authoring-surface/guidance/LICENSE.solid](../packages/authoring-surface/guidance/LICENSE.solid)
- [packages/authoring-surface/third-party/codex/LICENSE](../packages/authoring-surface/third-party/codex/LICENSE)
- [packages/authoring-surface/third-party/dyad/LICENSE](../packages/authoring-surface/third-party/dyad/LICENSE)
- [packages/authoring-surface/third-party/codex/NOTICE.md](../packages/authoring-surface/third-party/codex/NOTICE.md)
- [packages/browser-runtime/image-licenses/@sqlite.org/sqlite-wasm/LICENSE](../packages/browser-runtime/image-licenses/@sqlite.org/sqlite-wasm/LICENSE)
- [packages/browser-runtime/image-licenses/@tailwindcss/oxide-wasm32-wasi/LICENSE](../packages/browser-runtime/image-licenses/@tailwindcss/oxide-wasm32-wasi/LICENSE)
- [packages/browser-runtime/image-licenses/@tailwindcss/oxide-wasm32-wasi/bundled/@napi-rs/wasm-runtime/LICENSE](../packages/browser-runtime/image-licenses/@tailwindcss/oxide-wasm32-wasi/bundled/@napi-rs/wasm-runtime/LICENSE)
- [packages/browser-runtime/image-licenses/@tailwindcss/oxide-wasm32-wasi/bundled/@tybys/wasm-util/LICENSE](../packages/browser-runtime/image-licenses/@tailwindcss/oxide-wasm32-wasi/bundled/@tybys/wasm-util/LICENSE)
- [packages/browser-runtime/image-licenses/lightningcss-wasm/LICENSE](../packages/browser-runtime/image-licenses/lightningcss-wasm/LICENSE)
- [packages/browser-runtime/image-licenses/lightningcss-wasm/bundled/napi-wasm/LICENSE](../packages/browser-runtime/image-licenses/lightningcss-wasm/bundled/napi-wasm/LICENSE)
- [packages/browser-runtime/src/node/LICENSE](../packages/browser-runtime/src/node/LICENSE)
- [packages/catalog/src/solid/LICENSE.lucide](../packages/catalog/src/solid/LICENSE.lucide)
- [packages/catalog/src/solid/NOTICE.md](../packages/catalog/src/solid/NOTICE.md)
- [packages/catalog/src/solid/vendor/dnd-kit-solid/LICENSE](../packages/catalog/src/solid/vendor/dnd-kit-solid/LICENSE)
- [packages/catalog/src/solid/vendor/formisch/LICENSE.md](../packages/catalog/src/solid/vendor/formisch/LICENSE.md)
- [packages/catalog/src/solid/vendor/opencode-markdown/LICENSE](../packages/catalog/src/solid/vendor/opencode-markdown/LICENSE)
- [packages/catalog/src/vendor/tweakcn/LICENSE](../packages/catalog/src/vendor/tweakcn/LICENSE)
- [packages/db/upstream/payload/LICENSE.md](../packages/db/upstream/payload/LICENSE.md)
- [packages/helm/src/panel/emdash-upstream/LICENSE](../packages/helm/src/panel/emdash-upstream/LICENSE)
- [packages/helm/src/panel/pim-agent-upstream/LICENSE](../packages/helm/src/panel/pim-agent-upstream/LICENSE)
- [packages/project-service/third-party/dyad/LICENSE](../packages/project-service/third-party/dyad/LICENSE)
- [packages/project-service/third-party/dyad/NOTICE.md](../packages/project-service/third-party/dyad/NOTICE.md)
- [packages/solid-kernel/LICENSE](../packages/solid-kernel/LICENSE)
- [tools/live-brief/UPSTREAM-LICENSE](../tools/live-brief/UPSTREAM-LICENSE)
