# Styling

## Scope

Styling turns a project's CSS and class strings into one certified stylesheet artifact per accepted
revision. It owns:

- the pinned Tailwind, Oxide and Lightning CSS toolchain and its authority ids;
- selection of project stylesheets from client modules and the derived virtual root;
- the CSS surface admitted in a stylesheet and the frozen resolution of its imports and assets;
- candidate discovery (Tailwind scanner or NF harvester) and the add-only candidate accumulator;
- the style epoch, the accepted style state and the identities beneath it;
- the compile pipeline, final CSS inspection and the composite artifact (CSS plus assets);
- the catalog style contract, the two catalog CSS modes and the catalog theme;
- the catalog styling carrier: class strings on elements, merged at render;
- the app's light/dark mode: its resolution and the page shell applying it;
- the off-token colour note for projects with a semantic theme;
- the rules a local preview candidate's `class` value gets on the editing page.

It receives the prepared fact snapshot from [Preparation & admission](preparation-and-admission.md)
and returns prepared style material that the gate binds to the prepared revision.
[Accepted history](accepted-history.md) retains the accepted style state and its objects as part of
the accepted record. [Client delivery](client-delivery.md) serves the artifact's stylesheet and
asset routes and installs the stylesheet in the document. Stylesheet normal form belongs to
[NF / IR](nf-ir.md) and the `className` alias to [Authored dialect](dialect.md#the-classname-alias);
which components and theme the catalog ships belongs to [Catalog](catalog.md); program style
delivery to running programs belongs to [Execution](execution.md); the build-time UI stylesheet
(Helm and other Karst UI) belongs to [Helm](helm.md).

The module is `packages/style-engine/src/`: `cold-style-provider.ts` (the provider, the accumulator
law, settlement and recovery), `cold-style-runtime-internal.ts` (corpus construction, discovery,
compilation), `frozen-style-compiler.ts` (the pinned Tailwind compiler over a frozen closure),
`final-style-codecs.ts` (style identities), `resolver.ts` and `css-graph.ts` (frozen graph and
CSS syntax), `project-candidates.ts`, `oxide-scanner.ts`, `nf-project-candidates.ts` and
`source-set.ts` (discovery), `optimizer.ts`, `assets.ts`, `css-urls.ts` and `css-inspect.ts`
(output pipeline), `style-rule-normalization.ts`, `style-rule-key.ts` and `tailwind-style-order.ts`
(rule ordering), `catalog-style-contract*.ts`, `catalog-theme.ts` and
`catalog-style-customization.ts` (catalog CSS), `off-token-colors.ts` and `class-roles.ts`
(KST_OFF_TOKEN_COLOR), `stylesheet-rules.ts` (KST_STYLESHEET_RULES), `program-style-compiler.ts`
(per-epoch compiler for programs). Local preview styles are `packages/browser-shell/src/local-preview-styles.ts`. The app color mode is
`packages/catalog/src/color-mode.ts`, its app exports `packages/catalog/src/solid/color-mode.ts` and
the shell's half `packages/browser-shell/src/project-color-mode.ts`. The project
bridge is `packages/authoring/src/project-cold-style-corpus.ts` (stylesheet selection),
`project-cold-style-provider.ts` and `project-style-publication.ts`. Installed inputs are read by
`packages/project-service/src/installed-style-authority.ts`. The catalog contract generator is
`scripts/gen-catalog-style.mts`; the catalog merge is `packages/catalog/src/solid/lib/utils.ts`.

## Contract

### Module interface

`createColdStyleProvider` (`cold-style-provider.ts`) returns the `IncrementalStyleProvider`.
Compiler objects never cross it; callers hold opaque settlement and recovery tokens that only the
issuing provider accepts.

| Operation | Result |
|---|---|
| `prepare(request, signal)` | For an opening, an ordinary successor or a portable re-admission, with the current corpus (or `null`) and, for a successor, the accepted style material: `prepared` (binding, material, settlement) · `unselected` · `refused` · `held` · `cancelled`. Every arm reports work counters. |
| `prepareWarm(request, signal)` | A successor from accepted material and the changed source and asset paths: the same arms plus `cold-required` when the accepted evidence is no longer retained. An optional `chain` names the previous step of a chained preparation ([Warm successors](#warm-successors)). |
| `bindSettlement(settlement, preparedRevisionId)` | Binds a prospective settlement to the final `prep3_b3:` prepared revision: `bound` · `held`. |
| `settle(bound, result)` | `committed` promotes the prospective compiler frontier under the accepted revision; `not-committed` discards it. A frontier a chained successor took is neither promoted nor discarded: `settled` · `already-settled` · `held`. |
| `discardSettlement(settlement)` | Discards an unbound prospective frontier: `discarded` · `already-discarded` · `held`. |
| `recover(request, signal)` | Checks an exact accepted occurrence's durable material against its rediscovered corpus, without compiling: `recovered` · `held` · `cancelled`. |
| `stageRecovery` / `settleRecovery` | The same check staged for several occurrences, then retained or discarded together. |
| `lifecycleWork(settlement)` | Settlement, promotion and discard counters. |

`createPinnedColdStyleRuntime` (`cold-style-runtime-internal.ts`) supplies the provider's
`discover`, `compile`, warm variants and frontier operations. `buildColdStyleCorpus` builds the
corpus from the fact snapshot: `selected` · `unselected` (no CSS selected and an inactive catalog) ·
`refused` · `held`. `projectStylePublicationV1` turns prepared material into the eight
codec-owned objects accepted history publishes, in the order accepted state, epoch, accumulator,
styled project, evidence, compile input, artifact, safety certificate; each is marked fresh or
reused from the accepted basis.

### Corpus

`ColdStyleCorpusV1` is the exact compilation-relevant projection of one prospective revision: the
selected CSS graph id, the reachable project-asset graph id, the candidate discovery mode, whether
the catalog is active, the catalog CSS mode, the selected assets, the authority ids
(`ColdStyleAuthorityV1`), corpus warnings, and the immutable provider input (canonical CSS bytes,
edges, package CSS exports, NF modules, scanner source set, frozen assets, theme facts). The
selected CSS graph id commits each reachable file's canonical CSS graph id, resolution kind and
trust class, and every edge; formatting that the CSS graph treats as equivalent does not move it.

Installed stylesheets enter only through a `ColdStyleAdmittedManifestV1`, minted by
`mintPinnedColdStyleAdmittedManifest` from the pinned Tailwind sheets, the catalog theme
(`karst/dist/catalog/theme.css`), the catalog themes (`karst/dist/catalog/themes/<id>.css`, one
per `CATALOG_THEMES` id) and `tw-animate-css` of the installed `karst` package
(`installed-style-authority.ts`; a library swap reads the catalog theme and themes from its
overlay). Each row names a portable logical path, content id, byte length, resolution kind
(`package` or `catalog`) and the matching trust class (`pinned-package` or `catalog-owned`). Bare
specifiers (`karst/catalog/theme.css`, `karst/catalog/themes/<id>.css`, `tw-animate-css`) map to
admitted stylesheets through package CSS exports. The manifest admits no scanner documents.

### Identities

All ids are BLAKE3 over a canonical, domain-separated payload. Codecs are in
`final-style-codecs.ts`; decoders accept only the current revision and reject non-canonical bytes.

| Id | Prefix | Commits to | Excludes |
|---|---|---|---|
| Style epoch | `sae1_b3:` | Selected CSS graph, discovery mode, source selection, reachable asset graph, catalog authority (contract id, catalog active, catalog CSS mode), scanner, harvester, printer, Tailwind, Lightning, native-binding, resolver, optimizer, safety and limits ids, accumulator algorithm. | Candidates, normalized project, history. |
| Candidate accumulator | `sca1_b3:` | Epoch id and the sorted, unique project candidates. | Catalog candidates, source spans. |
| Styled project | `sp3_b3:` | Epoch, selected CSS graph, discovery mode, selected assets (path, `pa1_b3:` content id, length, MIME), accumulator. | Normalized project and accepted occurrence. |
| Compile input | `sci2_b3:` | Styled project, accumulator, catalog, toolchain, native-binding, resolver, optimizer and safety ids. | Evidence. |
| Evidence | `se2_b3:` | Roots of exact-current candidate occurrences, import chains, catalog evidence and preserved mappings. | Executable identity. |
| Final CSS | `b3:` | Exact UTF-8 CSS bytes. | — |
| Emitted asset manifest | `b3:` | Sorted rows of path, `pa1_b3:` content id, length and MIME of every rewritten asset. | The asset bytes, which the project asset holds. |
| Artifact | `b3:` | CSS id, emitted asset manifest id, URL rewrite policy and both nested values. | Compile input (no circular route). |
| Safety certificate | `b3:` (`style-safety-certificate-v2`) | Compile input, artifact, safety policy, the input trust classes present, in the order `open-workspace`, `pinned-package`, `catalog-owned`, and the compiler's warnings (KST_PREBUILT_CATALOG_CSS_STALE, KST_CATALOG_THEME_MISSING) as canonical JSON. | — |
| Accepted style state | `ass1_b3:` | Normalized project revision, epoch, accumulator, styled project, evidence, compile input, artifact, emitted asset manifest, safety certificate. | Accepted revision id. |
| Accepted style checkpoint | `asc1_b3:` | Accepted revision id and the encoded state, accumulator, compile input, artifact and safety certificate. | Epoch, styled project, evidence. |

The accepted style state is the one history-sensitive style root. Equal normalized content can
carry different accumulators and states; different content can share a styled project, compile
input, artifact and certificate. The checkpoint binds a state to an accepted revision;
`validateAcceptedStyleCheckpointV1` checks the cross-references between the state and its objects,
and accepted history uses it to verify a publication it did not receive from the provider.

### Artifact and routes

The artifact is the final CSS plus a reference (path, project content id, length, MIME) to every
reachable local asset; the asset's bytes are the project asset's, and a publication serves them from
the saved assets. A local asset URL is rewritten to
`/__karst/style/<compileInputId>/<asset content hex>`; the stylesheet itself is served at
`/__karst/stylesheet/<css hex>`, named by its bytes alone, so a compile-input change that leaves
the CSS identical keeps the stylesheet route. Serving and installation are
[Client delivery](client-delivery.md)'s.

Semantic bounds (`STYLE_GRAPH_LIMITS`, `identity.ts`): 4,096 files, graph depth 128, 32,000,000
total CSS bytes, 16,384 glob matches, 50,000 candidates, 1,000 bytes per candidate, 4,096 assets,
32,000,000 asset bytes, 32,000,000 output bytes. Asset paths are at most 512 UTF-8 bytes
(`MAX_ASSET_PATH_BYTES`, `final-style-codecs.ts`).

### Configuration

`karst.config.json` `style` holds two keys, both members of the style epoch:

- `nfCandidateDiscovery: boolean`, default `false`. `false` selects `tailwind-scanner`; `true`
  selects `nf`.
- `catalogCss: "prebuilt" | "compiled"`, default `"prebuilt"`.

### Catalog style contract

`CatalogCandidateStyleContract` (`catalog-style-contract-schema.ts`, schema
`catalog-style-contract-v4`) binds the Oxide, Tailwind and Lightning pins and optimizer
preset, the sorted candidate names scanned from the catalog's runtime closure plus its template
and stub modules, the required semantic variables, the theme bytes (`src/theme.css`), the
`tw-animate-css` bytes, the compile CSS (`@import "tailwindcss";` plus the theme import), the
complete pregenerated catalog stylesheet and its utility order (the owner class of each generated
rule in stylesheet order). Its id hashes exactly those fields, not the scanned source bytes.
`scripts/gen-catalog-style.mts` writes `catalog-style-contract.gen.ts`; `--check` reports drift.
The generator refuses a stylesheet that fails final inspection under `catalog-owned` trust or holds
a `/__karst/style/` route. The session supplies the contract it runs with;
`verifyCatalogStyleContract` requires only the toolchain pins to equal this build's.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_UNRESOLVED_IMPORT | A project `.css` specifier used in a binding or type import; only a side-effect import selects CSS. |
| KST_SIDE_EFFECT_IMPORT_UNSUPPORTED | A server-tier module imports CSS. |
| KST_CSS_MODULES_UNSUPPORTED | A `*.module.css` import; repair `use-global-css`. |
| KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH | Accepted style reconstruction disagrees with a durable object (compile output, compile input, evidence, corpus). |
| KST_OFF_TOKEN_COLOR | Note: raw palette or arbitrary colour classes in a file of a project whose theme defines semantic colour tokens; a saved project write's result notes those it added ([app stylesheet notes](diagnostics.md#app-stylesheet-notes)). |
| KST_STYLESHEET_RULES | Note on a saved project write: the rules it added to the app stylesheet declare raw colours ([app stylesheet notes](diagnostics.md#app-stylesheet-notes)). |
| KST_CLASS_STRING_NOT_STATIC | Evidence only: a class value whose NF symbolic evaluation is incomplete. |
| KST_STYLESHEET_SYNTAX_INVALID | Stylesheet syntax error, or a program style request for a `@utility` that declares nothing outside `@property`/`@keyframes` (`reason: "utility-without-rule"`, params name the utility). |
| KST_STYLE_COMPILER_PIN_MISMATCH | Catalog style contract invalid or its pins disagree with the pinned tools. |
| KST_STYLE_TRANSFER_INVARIANT_BROKEN | Style system fault (final CSS that does not parse included) or cancellation. |
| KST_STYLE_DEPENDENCY_MISSING–KST_STYLE_PATH_ESCAPE, KST_STYLE_ROOT_ABSOLUTE_URL, KST_STYLE_REMOTE_IMPORT | Missing dependency edge, import cycle, traversal, root-absolute URL, remote import; repairs `create-style-dependency`, `break-style-import-cycle`, `use-relative-style-path`, `use-relative-asset-url`, `remove-remote-style-import` (`resolver.ts`). |
| KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED, KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED | `@config`, `@plugin`; repairs `replace-config-with-native-css`, `replace-plugin-with-native-css`. |
| KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED | `@source` path or `source(path)` in NF mode; repair `select-tailwind-scanner`. |
| KST_STYLE_SOURCE_OUTSIDE_GRAPH | `@source` names a path outside the frozen graph. |
| KST_STYLE_TRUST_CLASS_MISSING, KST_STYLE_TRUST_CLASS_CONFLICT | Missing or contradictory trust class. |
| KST_STYLE_GRAPH_TOO_LARGE | Graph or candidate envelope exceeded. |
| KST_STYLE_SCANNER_FAILED, KST_STYLE_FILESYSTEM_SCAN_REACHED | Scanner failure; filesystem scan attempted (both system). |
| KST_CANDIDATE_DISCOVERY_MODE_INVALID | Invalid candidate-discovery mode; repair `refresh-candidate-discovery`. |
| KST_FINAL_CSS_UNRESOLVED_IMPORT–KST_STYLE_EXECUTABLE_CSS, KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID, KST_STYLE_ASSET_URL_ESCAPE | Final CSS: unresolved import, live URL, data URL, `local()` font, legacy executable CSS, trust class, asset URL escape. |
| KST_CSS_OPTIMIZER_WARNING | Warning: residual Lightning warning. |
| KST_STYLE_ASSET_MISSING, KST_STYLE_ASSET_LIMIT_EXCEEDED, KST_STYLE_ASSET_DUPLICATE_BYTES | Missing local asset; asset MIME or envelope; ambiguous asset path or bytes. |
| KST_CSS_OPTIMIZER_PIN_MISMATCH | Optimizer preset mismatch. |
| KST_PREBUILT_CATALOG_CSS_STALE | Warning, repair `set-catalog-css-compiled`: prebuilt catalog CSS cannot follow a project customization. |
| KST_CATALOG_THEME_MISSING | Warning, repair `import-catalog-theme`: catalog classes without the catalog theme. |

## Rules

### Toolchain

- `@karst/style-engine` is the only production importer of `tailwindcss` 4.3.2,
  `@tailwindcss/oxide` 4.3.2 and `lightningcss` 1.32.0. No Tailwind or Lightning object crosses
  its interface.
- Native bindings come from the project lockfile (`installedStyleCompileAuthority`); the browser
  image substitutes its own pinned bindings. The native-binding authority id names them. In the
  browser service process each substitute initializes once, at its own first use, without the
  others (`@karst/browser-runtime/providers`): Oxide at the first scanner discovery, Lightning at
  the first compile or Program style compiler, so recovery initializes only Oxide. A failed
  initialization refuses that request with KST_STYLE_TRANSFER_INVARIANT_BROKEN and the next request retries it.
- Compilation reads only the corpus. It never reads the workspace, current directory, network,
  `node_modules` or a live directory listing.

### Stylesheet selection

- A stylesheet is selected only by a side-effect import of a project `.css` path
  (`import "./app.css"`) in a client module. `.module.css` is not project source, and importing
  one refuses with KST_CSS_MODULES_UNSUPPORTED.
- Selection walks modules depth-first from the client entry in authored statement order. A
  side-effect import of a module is visited; a value import is visited through each value
  binding's routed declaring module; type-only imports and re-exports add no edge. Under file
  routes an import of the route manifest visits each page module in manifest order. Visited
  modules and stylesheets are skipped, so cycles and repeats keep their first occurrence.
- Stylesheets imported only by modules the walk does not reach follow in path order.
- The project service derives a virtual root at `@karst/internal/css-entry.css` that imports the
  selected list in order. It is not authored, listed or editable. With no selected stylesheet and
  an active catalog the root is `@import "tailwindcss";`. With no selected stylesheet and an
  inactive catalog the project is `unselected`: preparation produces no project style state and no
  project style artifact. Programs still compile against a default corpus
  (`@import "tailwindcss" source(none);`), published with its style index and `style-corpus` file
  on every publication ([Execution](execution.md#program-styles)).
- Changing a selected path, its bytes or the selection order moves the selected CSS graph and
  starts a new epoch. An unselected stylesheet is accepted source and moves no style identity.

### CSS surface and resolution

- A stylesheet admits ordinary CSS, nesting, standard at-rules and the Tailwind 4 CSS-first
  surface: `@theme`, `@source` (including `not`, `inline()` and `source(none)`), `@utility`,
  `@variant`, `@custom-variant`, `@apply`, `@reference`, Tailwind functions and import modifiers.
  `@config` (KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED) and `@plugin` (KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED) refuse before any module resolution.
- Relative imports and URLs resolve from the importing stylesheet. Other specifiers resolve only
  through admitted package CSS exports or an admitted logical path. Missing edges, cycles,
  traversal, remote imports and root-absolute URLs refuse before compilation. `tailwindcss` and
  its sheets resolve to the pinned Tailwind files.
- Every frozen source records logical path, kind, resolution kind, content id, byte length and
  trust class; a missing or contradictory trust class refuses.
- `parse(print(g)) ≅ g` for the CSS graph; the graph id does not move with formatting.

### Candidate discovery

- Exactly one mode runs per epoch. There is no union of modes, retry in the other mode or
  fallback.
- `tailwind-scanner` (default): Oxide receives the canonical NF print of every project module and
  nothing else. Installed, runtime, dependency and catalog files are never scanner input, and
  `@source` cannot add them. Globs expand only over project logical paths. Each document gets its
  own scanner, so a module's candidates depend on its print alone. Oxide's filesystem
  scan is unreachable (KST_STYLE_FILESYSTEM_SCAN_REACHED). A scanner failure refuses with KST_STYLE_SCANNER_FAILED. Strings Tailwind does
  not recognise produce no rule and no diagnostic.
- `nf`: the NF harvester reads class values from NF modules. File-backed `@source` and
  `source(path)` refuse with KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED. Harvested names Tailwind does not recognise produce no
  rule.
- In both modes the NF harvester's sites and KST_CLASS_STRING_NOT_STATIC degradations (class expressions it cannot
  evaluate completely) enter evidence. In scanner mode they add no candidates.
- Authored stylesheets and their assets are compile inputs, never candidate documents.
- Catalog candidates never enter the project accumulator.

### Accumulator and epochs

- The epoch is derived from the corpus. A successor whose epoch differs, or whose toolchain or URL
  rewrite policy differs from the accepted compile input and artifact, resets the accumulator to
  the current candidates (`semantic-epoch`). An opening and a portable re-admission start from the
  current candidates (`opening`); nothing generated or accumulated earlier is candidate authority.
- Within an epoch the accumulator only grows: a successor adds current candidates the accepted
  accumulator lacks. There is no subtraction and no ownership map; removing a class from source
  updates evidence only.
- When the grown accumulator exceeds the candidate envelope, it is rebuilt from the current
  candidates under the same epoch (`candidate-envelope-compaction`). If the current candidates
  still exceed it, preparation refuses with KST_STYLE_GRAPH_TOO_LARGE. No other compaction exists.
- A successor with no additions and an unchanged styled project and compile input reuses the
  accepted artifact and certificate without running Tailwind or Lightning, after a restart too.
- A warm successor whose additions leave the Tailwind output byte-equal to the accepted frontier's
  last output, with the same rule-key count and no `/__karst/style/` route in it, reuses the
  accepted artifact without running Lightning or final inspection and builds only a new safety
  certificate for its compile input. Under one epoch, catalog contract and URL rewrite policy the
  artifact depends on nothing else.

### Compilation

- The pipeline is: frozen closure with local asset URLs rewritten → pinned Tailwind
  `compile(...).build(candidates)` → Lightning pass, media rewrite, Lightning pass with the pinned
  preset → one utility rule per Tailwind sort key → catalog composition by mode → final
  inspection → artifact and certificate. Any refusal returns a coded diagnostic before acceptance.
- A successor extends the accepted compiler frontier, submits only the additions and moves the
  frontier's asset routes to its own compile input. A warm successor uses the frontier retained
  for the accepted revision; when none is retained, and on every cold successor, it first rebuilds
  the accepted artifact from the accepted accumulator and requires byte equality; a difference
  holds (KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH cold, KST_STYLE_TRANSFER_INVARIANT_BROKEN warm). A restored revision is the exception
  ([Persistence and recovery](#persistence-and-recovery)). The extended frontier stays prospective
  until settlement promotes or discards it.
- A warm successor takes the accepted revision's compiler into its frontier. Discarding that
  frontier hands the compiler back to the accepted revision when its build left the compiler's
  revision unchanged (no change to the Tailwind output text, a rule key, or the unthemed catalog
  classes behind KST_CATALOG_THEME_MISSING) and the runtime's accepted compilers are as the take left them: no
  promotion, rekey or release, and no warm compile of any revision that found no compiler. The next
  successor then extends it with no reconstruction. Otherwise, and when the warm compile itself
  stops before returning a frontier, the compiler is dropped and the next warm successor
  reconstructs it. Equal output under an unchanged revision is equal output on every
  later build: the pinned Tailwind compiler only accumulates candidates, orders rules by a total
  order that ends on the candidate name, and a candidate without a rule or a theme-variable mark
  that emits nothing never reaches a later output. Variants parsed from such candidates shift
  Tailwind's dense variant ranks only in an order-preserving way, so rule order is unchanged.
- A chained step that resets the accumulator takes the previous step's compiler when that step
  also reset it under the same epoch, toolchain and URL rewrite policy, and its accumulator is a
  subset of the step's candidates. It submits only the candidates that compiler has not built;
  building the rest gives the output of a new compiler, by the accumulation property above. The
  previous step then holds no compiler: settling it discards nothing, and committing it promotes
  none, so its next warm successor reconstructs the compiler. Otherwise the step builds a new
  compiler. A compile that stops before taking the compiler it was given releases it.
- Generated rules keep their origin through optimization, so an authored selector that shares a
  candidate name keeps its position.
- Clock measurements are published on a diagnostics channel and never enter material or identity.

### Catalog CSS

- The catalog is active when an admitted client module imports a `karst/catalog` value other
  than `provideApp` and `pageTitle`, which render no catalog class (`coldStyleCatalogActiveV1`,
  `nf-project-candidates.ts`); a type-only import does not count, and a stylesheet that imports
  only the catalog theme does not activate it. An active
  catalog includes the complete catalog utility rules in the one project artifact, also when the
  project selects no CSS. Nothing is prepended to project CSS.
- `prebuilt` (default): the contract's stylesheet is used as built and never re-optimized per
  project. Catalog names are removed from the candidates submitted to Tailwind; a batch of
  catalog-only additions runs no Tailwind build. Project and catalog utility rules interleave by
  Tailwind sort key computed with the project's design system, and other project rules follow the
  catalog's. The project part omits Tailwind's preflight; an imported theme recognised as the
  contract's (by CSS graph id, never by path) contributes only imports, variants and `@theme`;
  project theme- and properties-layer declarations, `@property` and keyframes identical to the
  catalog's are removed. Other identical rules stay, so a later `.dark` repeat still wins. The
  composition equals normalizing the catalog stylesheet followed by the project part; the catalog's
  parse and split are kept for its content while every key membership they read holds, so each
  compile recomputes only the project part. One parse serves the catalog's repeat sets and its first
  split. Composition copies every at-rule and declaration of the two parts verbatim: it moves and
  clones nodes, splits comma selectors, re-wraps a moved rule in clones of its own conditional
  ancestors, unwraps owner `@supports` wrappers, removes the repeats above and adds only comments
  and a clone of a utilities layer's empty shell.
- Compilers with equal Tailwind input (the root source and every stylesheet text the loader can
  return, the catalog mode, and the contract id) share one design material: the design system and
  the catalog classes' rule keys (`style-engine.design-systems` counts loads); reads only fill the
  system's caches. The four most recent are kept. The preparation that first activates the catalog and its
  delivery's epoch compiler therefore load one.
- Catalog style pre-build: after the start, the warm list's style item pre-builds, for a served
  epoch with an inactive catalog, the design material of the same stylesheet closure with
  the catalog active (the closure does not depend on the activation) and the catalog split under its
  catalog keys (`prebuildCatalogStyleV1`). A preparation whose stylesheets name no asset has that
  Tailwind input, so the first activation takes both; a stylesheet edit or a `url()` misses and
  computes its own. Once a step has run 2 ms, the next waits a turn of the event loop and for no
  gate mutation in flight; indivisible pieces are the design-system load, the catalog parse and
  one class (a first `theme()` use builds Tailwind's lookup, about 10 ms). A compile that needs the
  material meanwhile ends the pauses of its load; a catalog split held by a pause leaves the
  composition its own parse. The session's close stops the pre-build and leaves no entry, which a
  joined compile then loads; a failed load is not repeated.
- `prebuilt` warns KST_PREBUILT_CATALOG_CSS_STALE when the catalog cannot follow the project: `--breakpoint-*` or
  `--container-*` in `@theme`; a variant definition (`@custom-variant`, or a root `@variant` with no
  body or with `@slot`) whose name a catalog class's variant resolves through; an `@utility` whose
  root is a dash-boundary prefix of a catalog utility; catalog rules out of order under the epoch's
  keys (read from the contract's utility order, not the stylesheet). Definitions inside the
  recognised catalog theme do not warn.
- `compiled`: catalog names join the submitted candidates and the project's compiler builds them;
  the contract stylesheet is not used.
- The catalog theme is the `karst` package export `./catalog/theme.css` (`style` and `default`
  conditions; source `packages/catalog/src/theme.css`). It holds the light and dark palette, the
  `@theme` mappings, the radius scale, the `--text-xs` size, the `--font-sans` stack (DM Sans
  first, then Tailwind's default stack), the `--ease-out` and `--ease-in-out`
  curves, animation keys, `@custom-variant dark`, keyframes, the base
  layer, the full-height utilities and `@import "tw-animate-css"`, and no `@import "tailwindcss"` and no `@font-face`: the
  DM Sans faces are the project shell's assets ([Client delivery](client-delivery.md#gateway)) and a
  native export's `karst/fonts/` ([Project](project.md#create-upgrade-and-eject)), so
  the style artifact carries no font. The project imports it;
  starters do so in `src/app.css` after `@import "tailwindcss";`. The runtime-only package a native
  export installs appends `@source inline(...)` of the contract's candidates to its copy
  (`catalogThemeCandidates`, `build-runtime-package.mjs`), since the export's Tailwind build does not
  scan `node_modules`; Karst reads the release's theme, which has no such line. The base layer gives every
  element `scrollbar-width: thin`; where `::-webkit-scrollbar` exists (Chrome, Safari) it resets
  `scrollbar-width` and `scrollbar-color` instead (set, Chrome draws its own arrowed scrollbar) and
  draws a 6 px buttonless thumb. It shortens every
  animation and transition to 0.01ms under `prefers-reduced-motion: reduce`, and each status
  foreground (`--info-foreground`, `--success-foreground`, `--warning-foreground`,
  `--error-foreground`) has at least 4.5:1 contrast on its own background in both modes. The
  theme sets `color-scheme` per mode. `--ring` and `--sidebar-ring` have at least 3:1 contrast on the
  page and sidebar, and an element with no focus style of its own gets a 1px `--ring` outline,
  with no offset, on `:focus-visible`, except a `tabindex="-1"` element that only receives focus
  from script. Its `@utility` rules replace Tailwind's `h-dvh`, `h-screen`, `h-svh`, `min-h-dvh`,
  `min-h-screen`, `min-h-svh` and `max-h-dvh` with `calc(100dvh - var(--host-helm-dock-rest, 0px))`,
  under every variant (Tailwind emits a stylesheet's `@utility` after its built-in one), in the
  project's compile and in the prebuilt catalog stylesheet, which serves `Sidebar`'s `h-svh` and
  `min-h-svh` (its wrapper, main content and the gap beside its panel): a full-height page ends
  above Helm's resting dock ([Helm](helm.md)), and at full height without one. `h-screen`,
  `min-h-screen`, `h-svh` and `min-h-svh` thereby take the `dvh` form. An application's fixed
  overlay sized by one of them also stops above the dock. A catalog sidebar's surface instead runs
  to the bottom of the viewport and pads its content by `var(--host-helm-dock-rest,0px)`, so its
  footer sits above the dock: `Sidebar`'s fixed panel fills the viewport (`inset-y-0`, no height
  of its own), the inset variant's sidebar-coloured wrapper takes that padding, which with the gap's
  shortened height makes it full height, around an inset main of `100svh - 1rem` less the rest
  height, and `AppNav`'s header-sidebar sidebar is `h-[calc(100svh-3rem)]`.
- The theme has two layers: raw colour variables (`--background`, `--primary`, …) are set under
  `:root` and overridden under `.dark` (the [app color mode](#app-color-mode)) and
  `[data-kb-theme="dark"]`, and `@theme` maps each
  `--color-*` name onto them; `--radius` (the md step) and its scale are defined in `@theme`,
  with no dark override. The shadow scale `--shadow-2xs` to `--shadow-2xl` (and the bare
  `--shadow`) is set under `:root` to Tailwind's default values, and `@theme inline reference`
  maps each onto itself, so `shadow-*` emits `--tw-shadow: var(--shadow-*)` and Tailwind emits no
  self-referring theme variable; a shadow colour utility (`shadow-black/45`) does not recolour a
  scale shadow. A project rethemes by overriding the raw
  variables, and every utility that reads one follows, in both modes.
- The catalog themes are the `karst` package export pattern `./catalog/themes/*.css` (`style` and
  `default`; source `packages/catalog/src/themes/<id>.css`, listed in order with light and dark
  swatches and a one-line text `look` by `packages/catalog/src/themes.gen.ts`, and with every
  non-chart color per mode, the catalog theme's as `default`, by `theme-palettes.gen.ts`).
  The look (`scripts/catalog-theme-look.mts`) names the light page, primary (with its hex),
  non-neutral secondary and accent from OKLCH lightness, chroma and hue buckets, the body font
  family and its class, the corners from `--radius`, and the dark page and primary; section
  "Theme presets" of guidance topic `themes` lists every look. `scripts/gen-catalog-themes.mts` generates
  them from a verbatim copy of tweakcn's 42 presets (`packages/catalog/src/vendor/tweakcn`), with
  five renamed (`titter`, `soupabase`, `vercool`, `clawed`, `tea-tree-chat`). A project imports one
  after the catalog theme; every theme sets the same variables, so of several imports the last
  one's values win. Each file holds, unlayered and after the catalog theme so it wins over that
  theme's values: the latin `@font-face` rules, copied from the Google Fonts CSS2
  API at generation time, of the Google Fonts families its font stacks name first (system and
  generic families get none); `:root` with the theme's id as `--karst-theme` (the catalog theme
  declares `default`; Helm reads it to follow the app's theme), tweakcn's light colours, `--radius`, `--font-sans`,
  `--font-serif`, `--font-mono` and the shadow scale `--shadow-2xs` to `--shadow-2xl` (tweakcn's
  `getShadowMap`); and `.dark, [data-kb-theme="dark"]` with the dark colours and dark shadow
  scale. Tweakcn's defaults fill what a preset omits and its light values what its dark side
  omits. Over that merge the generator's `PAGE_TEXT_CONTRAST` changes one colour in 39 of the 84
  modes, so page text (`foreground` and `muted-foreground`) reads at 4.5:1 on the page, `card`,
  `popover` and `muted` (`APP_CONTRAST_PAIRS_V1`, [Authoring surface](authoring-surface.md)): the
  least OKLCH lightness step, hue and chroma kept, of `muted-foreground`, or of retro-arcade's
  dark `muted`, whose `muted-foreground` is its `foreground`. `spacing` and `letter-spacing` are
  not carried, and the Karst-only tokens (`--info*`, `--success*`, `--warning*`, `--error*`,
  `--tag-*`) keep the catalog theme's values. The
  generator's `--check` regenerates from the checked-in font rules and never fetches.
- KST_CATALOG_THEME_MISSING reports catalog classes without the theme: an active catalog whose CSS leaves required
  semantic variables undefined (prebuilt keeps the catalog rules and registers the missing keys;
  compiled emits no rule for them), or a project with an inactive catalog whose CSS imports
  Tailwind and whose catalog class names produce no rule (structural markers `group` and `peer`
  never emit a rule and are not counted). The repair names the first project
  stylesheet the virtual root imports, or `src/app.css` with `create: true`, and the line to insert
  after `@import "tailwindcss";`. Its `missing` and `classes` params are bounded sorted prefixes
  with exact counts.

### Catalog styling carrier

- Catalog styling is Tailwind class strings on the rendered elements. No CSS rule keyed on a data
  attribute carries catalog styling.
- Component variants are `class-variance-authority` configurations resolved at render, never
  lowered to data-attribute variants. `cn` (`twMerge(clsx(...))`, `tailwind-merge` 3.6.0) merges the component's classes with the caller's `class`, so a later
  conflicting class wins before the DOM.
- `data-slot` names elements where the copied component source uses it for styling and
  addressing (`data-[slot=…]` variants).
- The classes each component puts on the element that takes the caller's class are published
  read-only in `packages/catalog/src/component-classes.gen.ts`, generated by
  `scripts/gen-catalog-component-classes.mts`.
- Authored class strings in project source are stored and delivered as written; only a catalog
  component's `cn` merges them at render.

### App color mode

- Every project document applies the app's light/dark mode as `.dark` on `<html>`, Helm or not: this browser's
  choice (`localStorage` `karst.color-mode`: `light`, `dark` or `system`), else the project default, else `system`,
  which follows `prefers-color-scheme`. A choice storage refuses holds for the page until it reloads.
- The project default is the computed `--karst-color-mode` on `<html>`. The catalog theme declares
  `--karst-color-mode: system` in its unlayered `:root`; a project's own later `:root` declaration replaces it, in
  both catalog modes. `application_write` `app.update` writes that declaration from `theme.mode`
  ([Authoring surface](authoring-surface.md#application-writes)). The UI stylesheet leaves it and `--karst-theme` out (`gen-ui-style.mts`), so both are empty
  until a project stylesheet is installed. Each non-empty read is remembered (`karst.color-mode.project-default`), and an empty one
  uses the remembered value, so a load paints in the last default seen until its stylesheet arrives. A project
  stylesheet without the catalog theme declares nothing and keeps the remembered default, or `system`.
- The shell applies the mode at start, before its first await (`startProjectBrowserDocument`), and again on another
  tab's choice (`storage`), a system scheme change, an SSR document's stylesheet link loading, and in the next
  animation frame after an activation that changes the adopted project sheets (`project-document-host.ts`), ahead of
  that frame's paint. A CSR app's first paint carries the mode. A failure in any of these leaves the mode as it is
  and never stops the document. Every apply, `setColorMode`'s included, then dispatches `karst:color-mode`
  (`COLOR_MODE_EVENT`) on the document, so a reader of the mode or of the installed sheets' values (Helm's
  appearance) reads again without polling.
- Every project document declares `<title>Karst</title>` and the default favicon first in `<head>`
  (`project-favicon.ts`), so an app's own `<Title>` and icon link win; Solid's head registry restores that title when
  the app's `<Title>` unmounts. A favicon cannot read the page's CSS, so on each `karst:color-mode` the shell rewrites its icon from the
  computed `--primary-foreground` (tile) and `--primary` (hills) on `<html>`, so the icon shows the current theme in
  the current mode. Without both values, or with a value holding anything a color never does, it shows the embedded
  icon: the default catalog theme's colors, light or dark by `prefers-color-scheme`.
  A browser shows only the top-level document's icon, so in a karstbox frame (`data-karstbox` recorded) the shell
  also posts each icon, and once when the origin is recorded, to the launcher as the bridge's `favicon` message
  (`relayFavicon`), which shows it ([Browser runtime](browser-runtime.md)). An app's own icon is not relayed.
- Apps use `colorMode()` and `setColorMode(mode)` from `karst/catalog`. `colorMode()` is a reactive accessor for the
  shown mode, `"light"` or `"dark"`, read from `.dark` on `<html>` alone (the only mark the shell sets; an app's own
  `data-kb-theme` does not count); a server render reads `"light"`, so markup that differs by mode uses the `dark:`
  variant. `setColorMode` keeps `"light"`, `"dark"` or `"system"` as this browser's choice, or with `null` returns
  to the project default, and applies it in the calling tab. The shell and the app each load their own copy of
  `color-mode.ts`; it keeps no module state and reads storage and the page on every call.

### Final inspection and assets

- Final CSS admits selectors, declarations and standard at-rules accepted by pinned Lightning,
  including local fragment URLs, and Google Fonts font files (a URL whose value, untrimmed, starts
  `https://fonts.gstatic.com/`) in an `@font-face` `src`, which is how the catalog themes load
  their fonts. It refuses unresolved `@import`, `@config` or `@plugin`; every other HTTP(S),
  protocol-relative, `file:`, `blob:`, root-absolute, leftover relative and other live URL, a
  `fonts.gstatic.com` URL outside an `@font-face` `src` included; every data URL; every `local()`
  font source; `expression()`, `behavior` and `-moz-binding`; and any limit breach. An unknown
  at-rule Lightning preserves is admitted without a diagnostic. The same policy applies to every
  trust class.
- Inspection and the `/__karst/style/` route check judge each at-rule and declaration alone,
  except that a `src` declaration's verdict depends on whether it is in an `@font-face`. When
  `prebuilt` composition takes the kept catalog split (the catalog ends by closing a block and the
  project part does not open with `;`), only the project part is checked: the contract generator
  refuses a catalog stylesheet that fails either check. In every other case, and whenever the
  project part refuses, the final CSS is checked, so a refusal carries the whole output's
  diagnostics.
- Only assets reachable from the selected CSS graph enter the artifact. Their MIME is decided by
  `assetMimeFromBytes` and must be one of `image/png`, `image/jpeg`, `font/woff`, `font/woff2`
  and agree with the path suffix. SVG, GIF, WebP, AVIF, markup, octet-stream and every other type
  refuse with KST_STYLE_ASSET_LIMIT_EXCEEDED, including a [project asset](project.md#source-modes) of a wider type: a
  `url()` to `public/engine.ogg` refuses on its admitted `audio/ogg` before its bytes are read.
- A reachable path that is absent refuses KST_STYLE_ASSET_MISSING; a path present in two sources, or the same
  bytes at two reachable paths, refuses KST_STYLE_ASSET_DUPLICATE_BYTES.
- A change to an unreachable project asset moves the project asset manifest but runs no style
  work.

### Persistence and recovery

- Prepared material is authenticated by the provider that made it; accepted history publishes only
  codec-owned bytes from it and checks every cross-reference before the record commits.
- Refusal, staleness, cancellation, a failed commit or abandonment advances neither the accepted
  accumulator nor the artifact; the prospective frontier is discarded, and the accepted compiler it
  took is handed back only under the conditions in [Compilation](#compilation).
- Recovery loads the accepted style material for the exact occurrence, rediscovers candidates from
  the accepted corpus, requires them to be a subset of the accepted accumulator, the evidence to
  be byte-equal, the epoch, styled project and compile input re-derived from the corpus and
  accumulator to equal the stored ones, and the artifact's URL rewrite policy to be the corpus's.
  It runs no Tailwind or Lightning: the stored artifact and certificate, whose codec ids and
  cross-references bind them to that compile input, are served as they are. Any difference holds
  with KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH. Current source never replaces the accepted accumulator.
- A retained recovery leaves its revision restored: no compiler exists for it in this process,
  and nothing builds one in the background. A recovery of a revision committed earlier in the same
  process releases the compiler held for it. The provider records the recovered safety
  certificate, one entry per recovery; a revision is restored while its certificate is recorded,
  until a compiler in this process produces that certificate. A successor that changes no styles
  reuses the stored artifact and certificate and builds no compiler, so a successor committed
  that way, however old, is restored as well.
- The first successor of a restored revision that changes styles, cold or warm, builds the compiler
  then: one compile (`recovery`) of the whole prospective accumulator, with no basis frontier and no
  comparison with the stored artifact. It builds the stored accumulator's candidates first, then the
  additions; when the additions leave the Tailwind output and rule-key count unchanged (and the
  output holds no asset route), it reuses the stored artifact with a new certificate, as a warm
  successor does; reuse also needs the stored revision's epoch, selected CSS graph, toolchain and
  URL rewrite policy. Otherwise its output replaces the stored CSS when it commits, its Tailwind and
  Lightning work is reported by that edit, and a refusal refuses that edit like any compile refusal.
  Preparations of the same compile input from the same restored revision share one compile: the
  first to receive it holds the compiler and reports its work, the others commit without one, and
  their successors replay and compare as for any revision whose compiler is not held. An abort ends
  only that preparation's wait; the compile is aborted when no preparation waits, and a compiler no
  preparation receives is discarded.
- The preparation that follows a staged recovery names its staged token. The project bridge uses
  the staged corpus only when the request's fact snapshot is the token's exact object, and the
  provider uses the staged discovery only when the request's corpus is the staged corpus object;
  any other request selects and discovers. An observation-gap recovery that reuses the retained
  facts stages its own recovery, selecting and discovering again.
- Accepted history stores the compiler's warnings in the safety certificate and no other
  warnings. Recovery keeps the corpus warnings, the certificate's and its own discovery's with the
  revision's retained evidence for the warm path that rescans nothing; a cold successor reports the
  corpus and certificate warnings and its own discovery's. A successor after a restart therefore
  reports what the live session reports without a compiler.

### Warm successors

- The project bridge reuses the accepted corpus and replaces only changed modules, added and
  removed ones included. It selects the corpus anew when the discovery mode or catalog CSS mode
  changes, a selected stylesheet or reachable asset changes, the stylesheet selection changes, or
  catalog activation ([Catalog CSS](#catalog-css)) differs from the accepted corpus's. The
  corpus depends on modules only through these two and the modules themselves, so a module's CSS
  or catalog imports changing without changing either reuses it.
- The provider retains evidence, and the project bridge the accepted corpus, for the newest nine
  accepted revisions. A warm request against an older revision, or one whose evidence another
  runtime holds, answers `cold-required`.
- Warm discovery scans only changed modules and replaces their evidence entries and candidates.
  `@source` globs still match over every current module, so they select and refuse (KST_STYLE_SOURCE_OUTSIDE_GRAPH) as
  in a cold discovery.
- A chained preparation's step prepares from the accepted revision. Two epochs share a discovery
  epoch when they differ at most in the catalog authority (catalog contract id, activation, catalog
  CSS mode), which no discovery output reads. When a step resets the accumulator under the
  discovery epoch of its previous step, it continues that step's discovery; otherwise a successor
  that resets under the accepted revision's discovery epoch (a first catalog activation)
  continues the accepted revision's retained discovery. Continuing scans only the modules whose
  bytes changed since the basis and keeps every other module's evidence entries and candidates,
  which every discovery retains per module. Its candidates, evidence and identities equal a cold discovery's:
  - Every discovery output except what the epoch fixes (the CSS closure's globs, safelist and
    scanner documents, the mode), the catalog evidence (the step's own activation, which must
    match its modules' imports as in a cold discovery) and what the runtime checks against the
    evidence (the admitted authority; the project bridge chains only within one derivation
    context) is a union over modules of a function of the module's printed text and harvest.
  - A module's print depends on other modules only through its imports' spelling. Printing names
    an import's target without its extension unless both `.ts`/`.tsx` twins exist, which a
    project never holds (KST_MODULE_PATH_INVALID); an unresolved import refuses the candidate (KST_UNRESOLVED_IMPORT). So a
    target moving between `.tsx` and `.ts` changes the importer's NF but not its print.
  - The evidence indexes are canonical in their keys. A deleted module drops its entries.
  When the continued discovery refuses, the step discovers cold, so a cold discovery decides
  every refusal. The previous step's evidence lives until that step settles, which the join does
  once the next step is prepared.

### Local preview styles

A local preview candidate ([Execution](execution.md#previews)) renders its `class` tokens before
the save that would compile them. `createLocalPreviewStylesV1` styles them as a program's
classes are styled ([Execution](execution.md#program-styles)):

- The tokens (the value split on whitespace) the program style registry lacks for the adopted
  sheet's epoch are requested from `/__karst/program/styles` against the installed release; the
  sheet's index, earlier answers and earlier no-rule answers count as held. Answered entries enter
  the page sheet under the candidate's key, at their sorted positions.
- The latest call wins: an answer for a superseded or ended candidate inserts nothing. A
  candidate's rules are released when it ends; a class the installed sheet's own index covers is
  styled by the sheet.
- A refusal (KST_STYLE_EPOCH_MISMATCH `retry-after`, KST_STYLESHEET_SYNTAX_INVALID, KST_STYLE_TRANSFER_INVARIANT_BROKEN) or a failed request leaves the requested
  tokens unstyled, keeps the candidate's other rules and is reported; the save goes ahead.
- A release whose sheet had no rule when adopted gets no candidate rules: nothing is requested and
  earlier rules are released. An `unselected` project's is such a release: it serves no project
  CSS, and its epoch is the program default corpus, which answers any utility the saved page will
  not show. A selected stylesheet that compiles to empty CSS is treated the same, so its preview
  can show fewer rules than its save.

### Off-token colours

- When the selected theme defines `--color-*` tokens that are not palette steps or neutrals,
  KST_OFF_TOKEN_COLOR notes, per source file, palette-step and arbitrary-literal colour classes. It reads the
  occurrences discovery already produced, is never a refusal and is outside style identity. At
  most eight files carry a note (`OFF_TOKEN_FILE_LIMIT`); each note states the total. A note's class
  sample is a sorted prefix of the file's classes; its token sample puts the page tokens first (background, foreground, card, primary, secondary, muted, accent,
  destructive with their `-foreground` partners, then border), then the rest by length. The notes
  are rows of the gate assessment; a saved project write's result returns a note for the classes it
  added ([app stylesheet notes](diagnostics.md#app-stylesheet-notes)).

## Limits

- CSS Modules (`*.module.css`), route-split stylesheets, PostCSS plugins, JavaScript Tailwind
  configuration and remote asset fetching are unsupported.
- A stylesheet `url()` reaches only PNG, JPEG, WOFF and WOFF2 assets; `public/` also holds the
  other project asset types, which pages load directly.
- Runtime-constructed class names receive no generated utility; scanner mode gives no diagnostic
  for them.
- Generated utilities are not removed within an epoch until envelope compaction or a reset.
- Prebuilt catalog rules do not follow project breakpoints, container sizes, redefined variants or
  redefined catalog utilities; theme values reach them only through CSS variables.
- NF mode does not classify candidates closed: a harvested name Tailwind does not recognise
  produces no rule and no diagnostic.
- With `delivery.ssr` on (it is off by default), a server-rendered document's markup paints before the shell module
  runs, so for a visitor whose mode resolves to dark every load paints once in light first.
- Retained style objects that decode with consistent ids, but that the pinned compiler would not
  produce, are served after a restart until the first style edit that changes the Tailwind output
  replaces them (an edit whose additions add no rule keeps them), and a restarted program style
  compiler takes the served release's style index while the project CSS is unchanged (unless
  `PROGRAM_STYLE_INDEX_VERSION`, named in the index file's path, was bumped). The reachable
  cause is a source-checkout run (`karst-source`, `pnpm spawn --source`): its dependency identity
  names `source-checkout` instead of a release digest, and the style authority names only the
  Tailwind version, catalog contract and a fixed safety-policy version, so a style-engine code
  change keeps the derivation context. Under a release, the dependency identity names the release-metadata digest,
  which covers every release file, so changed style code changes the derivation context and the
  start upgrades before recovery (`project-upgrade`), whose re-admission compiles the style from the
  current candidates.

## Decisions

- Pinned Tailwind inside `@karst/style-engine` is the only styling authority, and authored class
  strings reach the DOM as written. A Karst utility parser with a semantic carrier was rejected:
  as a second authority it admitted classes the carrier could not emit.
- Catalog styling is Tailwind class strings merged by `tailwind-merge` at render, over a
  two-layer theme the project overrides through CSS variables. Data-attribute variants were
  rejected because their higher specificity beats every authored override, so a caller's class
  could never win.
- A stylesheet admits ordinary CSS and the Tailwind 4 CSS-first surface over a frozen import
  graph, with one selectable candidate discovery mode per epoch. Widening a restricted validator
  without the frozen graph, scanner and composite artifact was rejected because the pipeline could
  not compile, identify or serve what it would admit.
- A restart serves the stored artifact and builds the compiler only at the first edit that
  changes styles, which compiles its accumulator fresh and is not compared with the stored
  artifact. Rebuilding at recovery, or in the background, and comparing with the stored output
  were rejected: they put a Tailwind build and two Lightning passes on every restart, codec ids
  already bind the artifact to its compile input, and a source checkout would hit the comparison
  with every style-engine output change.
- The safety certificate stores the compiler's warnings, so a restart reports them without a
  compiler. Rebuilding the compiler to recompute them was rejected for the same restart cost.
- The catalog theme names DM Sans in `--font-sans` and the project shell serves its faces.
  Shipping the faces as theme assets was rejected: a style asset's route names the compile input,
  so every edit that adds a candidate would move the font URL, change the stylesheet bytes and
  route, refetch the font, and end the reuse of an unchanged artifact and of CSS-only source
  previews.
- The catalog theme maps the shadow scale to `:root` variables (`@theme inline reference`), so a
  catalog theme's shadows reach `shadow-*`, at the cost of shadow colour utilities on scale
  shadows; the dark menus' 42% black is an arbitrary shadow. Keeping Tailwind's baked shadow
  values was rejected: no theme could change them without recompiling the catalog stylesheet.
- `ShimmerText`'s light is shadcn's `shimmer` utility in the catalog theme: the text painted through
  `background-clip: text` and one `background-position` animation, so the light cannot slide off the
  letters. Rejected: the reference app's shine, a moving band over a copy moving the opposite way,
  which drifted in Firefox because two transform animations are not sampled together. Its dark rule
  is dropped, so both themes fade the text toward the background: that rule brightens the highlight
  toward white, and on `text-foreground` (near white in dark) the sweep was invisible. Rejected:
  `text-muted-foreground` live text in dark, shadcn's usage, which dims live text against settled.
- The catalog theme's full-height utilities take off Helm's rest height (`--host-helm-dock-rest`),
  not the height the dock covers (`--host-helm-dock-inset`): that one includes the open card, so a
  page would resize each time the card opens. `h-dvh`, `h-screen`, `h-svh`, `min-h-dvh`,
  `min-h-screen`, `min-h-svh` and `max-h-dvh` all take the same `dvh` form; `h-screen` (Tailwind's
  `100vh`) and the `svh` pair change unit with it. `max-h-screen`, `max-h-svh`, the `lvh` forms and
  arbitrary values stay Tailwind's.
- Catalog sidebars run their background to the bottom of the viewport and pad their content by the
  rest height. Rejected: the theme's shortened height on the fixed panel, which
  left a page-coloured strip under it, pure loss on screens where the centred dock does not reach
  the sidebar.
