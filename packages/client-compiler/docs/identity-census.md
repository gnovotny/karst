# Client-executor identity census

Every identity decision the Solid compile client (and the runtime methods
it writes) makes. One row per decision. The four review axes — **read**
(resolve a name), **write** (emit an identifier), **survival** (record in
one pass, consume in another), **consumers** (outside the client asking the
shared oracle) — are labels, not a closed set. Rows marked **role** do
not fit those four.

**This markdown is unchecked prose.** It can go stale without a red test.
Do not add a checker that greps this file. The executable half is
`packages/client-compiler/test/identity-census.test.ts`: it fails when a
*table-backed mechanism* named below disappears (no printer-introduced-callee
sidecar, wrap lists omitting `_$cell` / `_$signalFor`,
the universal `CLIENT_METHODS` pair, the conditional managed-query binding
seam). A
behavioral row whose last column is `none` is a finding — name a test in an
existing suite to pin it.

Line numbers drift. Treat the last column as the pin, not the line number.

| Decision | Where (file:line) | What carries the identity | What would break it | Test that pins it |
|---|---|---|---|---|
| Native Solid primitive calls are ordinary installed Solid execution | `identity-transform.ts` has no `rewriteClientSignal` / `extractCells`; `packages/nf-transform/src/print.ts` has no printer-introduced-callee sidecar; wrap ABI in `contracts.ts` `CLIENT_INJECTED_BINDINGS` | Authored `createSignal` / `createMemo` / `createEffect` (and the rest of the native roster) emit as ordinary calls on the installed `solid-js` binding. Solid owns the returned pair, computation, equality, subscriptions, scheduling, and disposal. `_$/client` cells and cell rosters do not carry that native state | Rewriting `createSignal` to `_$signalFor(_$cell(slot, binder), init)`, injecting `_$cell` / `_$signalFor` on the wrap, or treating a cell roster as live native state | `identity-census.test.ts` no printer-introduced-callee sidecar / omitted cell methods; occupied `_$signalFor` still emits `createSignal(0)` |
| JSX tag resolves by this file's binding, never cross-file spelling | `identity-transform.ts:182` `slotIdForTag` | `importedBindingOf` or `scope.getBinding`; same-file slot only when unbound | `_$ref(otherFile#Tag)` because another file declared the same name | `11R5` / `11R6` / `11R7` tag tests (identity-transform + emit-revision) |
| Show / For kind follows the solid-js *imported* name | `identity-transform.ts:124` `solidImportedName` | Import specifier `imported`, not the local spelling | `import { Card as Show }` becoming kind `show` | `11R6: import { Card as Show } is kind site`; `import { Show as Visible } is kind show` |
| Site id is an occurrence ordinal, not a content hash | walk at `identity-transform.ts:772` | Parent + tagName group → `sN` / `sNoM` | Parent-only grouping (mixed tags share `s1`) or 0-based columns | `declarationTag`; `pins that go red under parent-only grouping` |
| Site wrapper name is occupancy-chosen from `${tagName}$${siteId}$${tag}` | `identity-transform.ts` JSX arm; `occupancy.ts` `pickOccupiedLocal` | Chosen in the program that references it | Emitting the reconstructable name when an inner function already binds it | `11R16: occupied site-binding name`; emit-revision 11R16 computed site-binding |
| Author-reachable `_$at` / `_$ref` writes go through occupancy; wrap-tail `_$sites` / `_$define` write the wrap key | `identity-transform.ts` `clientLocalOf` / `wrapMethodIdent` | Occupancy only for names that appear in a scope the author can bind into | Occupancy-choosing wrap-tail writes and never installing the alias | `11R17: occupied _$define`; `11R17: occupied _$sites`; `11R17: occupied _$ref is aliased`; identity-census chooser pin |
| `__SITES$<tag>` is occupancy-chosen in the referencing scope | `identity-transform.ts` `sitesLocalOf` | Preferred `__SITES$${tag}`, then `_$__SITES$${tag}` | Inner `function __SITES$<tag>` so `_$at` receives `null` | `11R16: occupied __SITES$<tag>`; emit-revision 11R16 inner `__SITES$` |
| `_tmpl$` tag suffix is occupancy-checked after generateUid; merge allocates colliding `var`s | `declaration-tag.ts` `tagProgramScope`; `import-merge.ts` `allocateMergedBindings` + `assertNoDuplicateModuleVars` | Per-chunk `pickOccupiedLocal`; merge renames a second `var _tmpl$$<tag>` rather than last-win | Two chunks with the same tag both emitting `var _tmpl$$<tag>` | `11R16: inner _tmpl$$<tag>`; `11R17: colliding var _tmpl$$tag is allocated, not last-win` |
| Occupied client-method alias includes the declaration tag as a hint; merge allocates | `occupancy.ts` `pickClientInjectedLocal`; `import-merge.ts` `allocateMergedBindings` | Per-chunk `${method}$${tag}` for remaining wrap methods (`_$at`, `_$define`, `_$ref`, …); uniqueness is assigned across the chunks that merge | Two chunks with the same 8-hex tag both emitting `const _$at$<tag>` | `11R17: colliding 8-hex tags allocate at merge`; identity-census `pickOccupiedLocal does not return a taken preferred` |
| `ClientCompileError` always carries `report-system-fault` | `contracts.ts` `ClientCompileError.repair` | `{ id: "report-system-fault", params: { slot, phase } }` | `repair: undefined` on a merge parse or carrier refuse | `11R16: merge parse failure still carries report-system-fault` |
| `nfIdOf` refuses a payload that does not verify | `identity-transform.ts` JSX arm; `print.ts` `nfIdRecords` (read through `exactStartNfIdLookup`) | Printer exact-start record only. Element start is `<` (Babel JSX start). No synthesized `{id, start: query}` | Inner's genuine record at Card's query admitted; 10/10 production sites taking a fallback | `11R16: forged nfId string`; `11R17: Inner's genuine nfId record at Card's query refuses`; `11R17: production capitalized JSX nfId exact-start hits` |
| Project-import remap has no `exports.get(imported)` fallback | `client-input.ts` import remap loop | `resolveProjectPath` only; NF is the admission lock | Forged `../../outside` remapped to a same-spelled export | client-input 11R16 (fallback deleted; NF refuses `target === null`) |
| Module-scope / wrap emitted spelling is allocated once over the revision | `client-input.ts` `allocateEmittedScopeNames`; preferred `name$`+`declarationTag(path#name)` | `pickOccupiedLocal` over every already-allocated name plus the file's binders (including ForOf / Try). Remaps carry that spelling to every chunk of the file | Per-chunk merge rename of a colliding tag that leaves the sibling component reading the other file's const | `11R19: colliding-tag const renders each file's own value`; `remaps wrap-moved component names` |
| Module-scope NF kind → entry / scope / refuse / skip | `client-input.ts:59` `MODULE_SCOPE_DISPOSITION` | NF `kind`, closed over `KINDS` | A new kind silently skipped | `every NF kind has a module-scope disposition`; `identity-census.test.ts` |
| File / wrap remaps and dropped names | `client-input.ts:419` `collectDeclarations`; applied in `emit-revision.ts:480` / `module-closure.ts:141` | Maps keyed by file path; wrap remaps applied only to wrap chunks | Remapping a library import or a wrap-injected compiler write; leftover wrap-only name at module scope | 11R12 `applyNameRemap` library import; 11R15 wrap-injected write; 11R4 leftover wrap-only |
| Compiler-owned wrap locals are the destructure Binding, not a reserved spelling | `module-closure.ts` `compilerOwnedBindings`; file remaps applied before wrap | Binding object of the wrap destructure / alias. Author module-scope `_$define` is remapped on the isolated component before the wrap exists | `owned.has(name)` leaving a component `{_$define}` bound to the client method | `11R15: applyNameRemap does not retarget a wrap-injected compiler write`; `11R19: author module-scope _$define keeps its binding` |
| nfId at a JSX span | `identity-transform.ts` `nfIdOf(span[0], span[1])` | Printer `nfIdRecords` table, shifted by the import-line offset, at the `<` | Empty / missing nfId becoming a blank site record | `(e) … missing nfIdOf is ClientCompileError`; `11R17: production capitalized JSX nfId exact-start hits` |
| Printer sidecar + import-line offset | `client-input.ts` `sourceForDecl` | Same 1-based UTF-16 convention; nfId records' `startLine` offset with the import block | Off-by-one after a prepended import block so a genuine JSX `<` misses its nfId record | `11R16: prepended import still consumes the printer mark at the offset start` |
| Entry slot | `client-entry.ts` `resolveClientEntry` | Ordered ladder: preferred-file default; unique project default; exported `App`; unique preferred-file exported component; unique preferred-file component; unique project exported component; unique project component | Falling through an invalid or ambiguous explicit default to a weaker guess, or compiling alphabetically first | `client-entry.test.ts` pins all seven rungs, default ambiguity, and invalid default KST_CLIENT_ENTRY_NOT_COMPONENT |
| Wrap component name | `identity-transform.ts` `findComponentName` | `declNameOf(def)` among function-shaped bindings, else the unique name | Ambiguous / missing function → KST_CLIENT_COMPILE_FAILED | Implicit in wrap-contract tests. An NF default export that is not a component stops entry resolution at KST_CLIENT_ENTRY_NOT_COMPONENT; `client-entry.test.ts` pins it |
| Bare specifier → library / ecosystem URL | `specifier-rewrite.ts:38`; `emit-revision.ts:138` | `urls` map from `SOLID_CORE` + foreign specifiers | An unmapped bare specifier surviving into the cold module | `no bare specifier survives` |
| Merge re-emits the universal wrap destructure from a second `CLIENT_METHODS` list | `import-merge.ts:7` and `:528`; twin list at `identity-transform.ts:40` | Hardcoded unconditional string list; `_$managedQueryFactories` is deliberately outside it. `_$cell` / `_$signalFor` are absent | The two universal lists, or `CLIENT_INJECTED_BINDINGS` minus `"client"` and the conditional managed-query binding, drifting, or reintroducing cell methods | `identity-census.test.ts` (the lock). **Convention** until that test |
| Managed-query factories cross the wrapper only when the revision has managed reads | `identity-transform.ts:1652`; `emit-revision.ts:876`; `import-merge.ts:526` | The transform conditionally destructures `_$managedQueryFactories`; `emitRevision` conditionally supplies it through `MergeInitializer.registerBindings` | Making it part of the universal wrapper ABI, or failing to pass the plan-closed factory map when a managed read needs it | `identity-census.test.ts` conditional-seam lock; managed-query identity-transform and emit-revision tests |
| Runtime slot / site join | `runtime/registry.ts:23` `define`/`ref`; `runtime/sites.ts:73` `resolveSite` | SlotId string; site table + module URL + span | URL-blind join; duplicate `define` | client-boot / runtime-shim; 2a client-r leftover `_$sites` |
| Host/child/site occupancy key | `atlas/src/site-table.ts` `siteOccupancyKey`; consumers `runtime/site-migration.ts`, `runtime/child-owner.ts`, `runtime/stable-host.ts` | String `def#site-or-binder@chain`. Collision and migration identity for host and child occupancy. Not a reactive cell book | Head containing `@` silently splitting the tail; two occupants rewritten onto one key without a collision row | `site-table.test.ts` `@` head guard; site-migration / child-owner collision plans |
| Printer *mints* no primitive declaration-head marks | `packages/nf-transform/src/print.ts`; `PrintedDecl` | There is no printer-introduced-callee sidecar. Native primitive Calls print as ordinary authored sites | Reintroducing a printer-callee roster or `printerCallee*` fields so consume assumes declaration-head | identity-census absence lock (no `PRINTER_INTRODUCED_CALLEES` / `printerCallee*` / `PrintedCalleeRecord`) |
| **role** — wrap shape recovered from param spelling `client` | `identity-transform.ts` `isClientModuleInitializerModule` | Param name === `"client"` **and** the destructure contains every `CLIENT_METHODS` key | A lookalike `(notClient) => …` is not a wrap | `11R16: wrap recognition requires the param spelling client` |
| Consumers of the shared oracle | `atlas/src/site-table.ts:18` `PrintedDecl`; readers: `client-input.ts:194`, `identity-transform.ts:721` | `nfIdAt` / `nfIdRecordAt` / `nfIdRecords`; client declarations read the table through `nfIdLookupOfTable`. There is no printer-callee lookup | A second production reader that recovers from spelling because it does not receive the nfId record | Production consumer is only `compileRevisionForVehicleProject` → `clientInputForRevision` (always attaches). **No** production reader outside the client. `nf` tests are the other callers |

## Occurrence role

Where a mark or Ident sits. Native primitive Calls carry no printer
callee role; they are ordinary authored JavaScript. There is no
printer-introduced-callee sidecar.

| Role | What sits there today | Current emit | Pin |
|---|---|---|---|
| Authored primitive call | `const [n, setN] = createSignal(0)` / `createEffect(...)` / `createMemo(...)` | Ordinary installed `solid-js` call. No `_$signalFor` / `_$cell` rewrite | `identity-census.test.ts` occupied `_$signalFor` still emits `createSignal(0)` |
| Wrap shape | `isClientModuleInitializerModule` requires param `client` | Lookalike is re-wrapped | `11R16: wrap recognition requires the param spelling client` |
| No printer-callee sidecar | `PrintedDecl` has no `printerCallee*` fields; `TransformInput` has no `printerCalleeOf` | Every Call is authored | identity-census absence lock |

## Historical — retired createSignal cell rewrite

These facts were true of the keyed-cell compile path. They are **not** current
emit or runtime identity. Native Solid execution replaced them.

| Historical fact | Former carrier | Why it is not current |
|---|---|---|
| Printer-introduced Call rewritten only from a sidecar mark (`rewritePrinterCallee` / `markFromSidecar` / `dispositionOfMark`) | `printer-callees.ts`; `identity-transform.ts` consume | `printer-callees.ts` is deleted. There is no printer-introduced-callee sidecar. `TransformInput` has no `printerCalleeOf` |
| Disposition of a mark (client-signal / bind) chose `_$signalFor` / library `createEffect` | Closed `PRINTER_CALLEE_DISPOSITION` table | No printer-introduced heads remain to dispose |
| Client-signal write chose `_$signalFor` / `_$cell` by occupancy (`rewriteClientSignal`) | Occupancy-chosen cell callee | Wrap ABI and `CLIENT_INJECTED_BINDINGS` omit those methods. Occupancy still applies to remaining wrap methods (`_$at`, `_$define`, `_$ref`, …) |
| Bind-kind write chose a solid-js local by occupancy for marked `effect` / `createMemo` | `pickSolidJsLocal` | Native effect/memo calls are ordinary installed Solid; no bind-arm rewrite |
| Compile-time cell list `extractCells` / `TransformOutput.cells` | `(slot, binder)` pairs; emit dropped the field | `TransformOutput` has no `cells`. Native calls mint no keyed cells |
| Runtime cell key `_$cell(def, binder)` then `cellKey(def, binder, currentChain())` | `runtime/cells.ts` `cellFor` | `runtime/cells.ts` is deleted. Native pairs live in Solid, not a Karst cell book |
| Declaration-head printer mark on `const [n, setN] = createSignal(0)` | `declaration-head` role → client-signal rewrite | Native `createSignal` prints unmarked and stays a Solid call |
| Nested marked `createSignal` was a retired refusal | `nested-init-payload` | No nested dialect-callee mark for native primitives |
| Leftover imported `createSignal` / unbound leftover Ident was a retired refusal | leftover-value arm | Unbound `signal` is an ordinary unresolved name; imported `createSignal` is the Solid binding |
| Missing sidecar was steal-safe against rewriting a cell | optional `printerCalleeOf` | There is no printer-introduced-callee sidecar and no cell rewrite to steal. Production still attaches nfId records for sites |
| `binderOf` recovered `[0]` from a marked tuple `createSignal` | declaration-head only | No marked signal head. Ordinary destructuring is JavaScript |

A nonempty `CellRoster` reaching `beginPatch` is leftover producer payload and
refuses (`native primitives mint no keyed cells`). It is not a live native-state
carrier.

## Correspondence (not audited this round)

When two independently derived tokens are treated as the same identity because they compare equal, rather than because one was carried from the other. A seat in the next panel owns this axis. Table only — do not treat a row here as verified.

| Tokens that compare equal | Where | Why it is correspondence, not carriage |
|---|---|---|
| 8-hex `declarationTag` | `declaration-tag.ts` `sha256(slot).slice(0,8)` | Two slots can hash to the same 8 hex. Merge now *allocates* names; the tag is still a recovered prefix, not a carried allocator token |
| Synthesized nfId start (deleted) | was `sourceForDecl` wrapping `nfIdAt` as `{id, start: query}` | Start was recovered from the consume query. Deleted; exact-start is the carrier |
| `(slot, phase) === ("<project>", "transform")` | `resolveClientEntry` and empty-`projectId` partition wrap | Same pair names two different faults |
| Minted site-wrapper skip | `identity-transform.ts` `rewrittenSiteElements` | `WeakSet<JSXElement>` of nodes this transform rewrote. An author tag that equals a minted name is a different node | Skipping by wrapper name so `<Bar /><Bar$s1$e55d0bc1 />` shares one SiteRecord | `11R19: an author tag that equals a minted wrapper is KST_UNBOUND_COMPONENT_TAG`; emit-revision 11R19 Bar$s1 |
| `extractSites` | already-entry skip-wrap | Site table recovered from `{id, nfId, decl, span[4]}` object shape |

## Unpinned rows

Rows that still have no executing pin of the mechanism they name, with the reason — not a blank:

1. Project-import remap has no `exports.get(imported)` fallback — the admission lock is NF KST_UNRESOLVED_IMPORT (`target === null`). Re-adding the fallback would not go red; the deleted arm has no titled client test.

## Convention locks (not type locks)

- Author-reachable compiler writes take `ChosenLocal` from `occupancy.ts`. `compilerIdent` is the write helper. `wrapMethodIdent` is the wrap-API exception (destructure keys / alias RHS / wrap-tail `_$sites` `_$define`). identity-census pins which function each site calls.
- Universal `CLIENT_METHODS` is copied in `identity-transform.ts` and `import-merge.ts`; `identity-census.test.ts` compares both with the unconditional subset of `CLIENT_INJECTED_BINDINGS`. The same test separately locks the conditional `_$managedQueryFactories` path through `MergeInitializer.registerBindings`, and locks that `_$cell` / `_$signalFor` are absent from those lists.
- `isClientModuleInitializerModule` requires the identifier `client`. Shape, not a branded token. Pinned: `11R16: wrap recognition requires the param spelling client`.
