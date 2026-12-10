# Client delivery

## Scope

Client delivery takes an accepted revision to a running server host and every open browser. It owns:

- client compilation: the compiler authority that names a client image, cold and per-module emission, the library
  partition and project extension, the installed-package client resolver and its CommonJS facade;
- the client manifests, the runtime signal plan and browser installation of revisions and patches;
- publication: the publication receipt, the in-memory build from accepted history, the serving contract and its
  checkpoint parts, the server artifact pieces and the deploy wire;
- the delivery sequence after acceptance: publication, host activation, browser promotion and the record tail; the
  lifecycle and promotion records;
- the application host's activation, execution reuse and per-request image pins;
- the browser gateway's serving behaviour: the document, published files, the release feed and the forwarding of
  application requests;
- the admitted UI plan, server rendering and its bootstrap, server-owned region delivery and streamed navigation;
- reload continuity and runtime signal continuity across successors;
- file routes: page routes and HTTP handlers;
- authored-source maps;
- historical-mode serving, qualified against the viewing selection.

It receives accepted revisions and their fixed delivery intents from [Accepted history](accepted-history.md), which owns
the intent shape, the pending delivery and `completeDelivery`. Preparation, the gate and incremental preparation belong
to [Preparation & admission](preparation-and-admission.md); authored-site identity and the correspondence matcher to [NF
/ IR](nf-ir.md); module executors, the module worker, the interpreter and programs to [Execution](execution.md); HTTP
handler transactions, query snapshots and database shapes to [Data](data.md); the browser runtime to [Browser
runtime](browser-runtime.md); the stylesheet artifact to [Styling](styling.md); the Host and Origin perimeter,
configuration acceptance, activity events and eject to [Project](project.md); element observation over `data-tro` to
[Classifier](classifier.md).

Packages:

- `packages/client-compiler/src/`: `compile/emit-revision.ts` and `emit-revision-core.ts` (emission and compiler
  authority), `client-input.ts`, `identity-transform.ts` (site and signal tags), `signal-fingerprint.ts`,
  `declaration-job.ts`, `merge-job.ts`, `compile-job-restore.ts`, `library-partition.ts`, `library-extension.ts`,
  `library-link-closure.ts`, `lazy-module-assets.ts`, `installed-packages.ts`, `source-map.ts`, `client-entry.ts`,
  `native-router-tree-census.ts`, `file-routes.ts`, `ui-server-revision.ts`; `server/ui-render.ts` and
  `server/ssr-observation.ts`.
- `packages/atlas/src/`: `client-manifest.ts`, `runtime-signal-plan.ts`, `ui-plan.ts`, `ui-delivery-protocol.ts`,
  `ui-navigation-correlation.ts`, `release-image.ts`, `ecosystem-library-identities.ts`,
  `native-solid-data-operations.ts` (route owners).
- `packages/authoring/src/`: `client-revision-core.ts` (partitions and claims), `runtime-signal-plan-derivation.ts`,
  `ui-placement-projection.ts`, `ui-render-analysis.ts`, `ui-plan-emission.ts`, `file-route-inventory.ts`,
  `browser-host-path-admission.ts`.
- `packages/nf-transform/src/`: `native-facts-file-routes.ts`, `native-route-projection.ts`,
  `native-file-route-manifest.ts`, `file-route-http-matcher.ts`.
- `packages/dependencies/src/resolver.ts` (installed-package resolution).
- `packages/client-runtime/src/image/`: `patch-loader.ts`, `patch-transaction.ts`, `client-installation.ts`, `boot.ts`,
  `signal-origin.ts`, `signal-continuity.ts`, `signal-continuity-install.ts`, `reload-carry.ts`, `hydration.ts`,
  `document-hydration.ts`, `hydration-recovery.ts`, `ui-island-revision.ts`, `ui-route-navigation.ts`,
  `interpreted-delivery.ts`, `interpreted-slot-successor.ts`.
- `packages/browser-shell/src/`: `project-browser-client.ts` (feed, installation, UI delivery),
  `project-browser-transport.ts`, `project-browser-protocol.ts`, `closed-sse.ts`, `project-browser-runtime-adapter.ts`,
  `project-exact-reload.ts`, `project-bootstrap.ts`, `project-bootstrap-protocol.ts`, `project-ui-native-guard.ts`,
  `project-ui-navigation.ts`, `project-ui-delivery-queue.ts`, `project-browser-history.ts`,
  `delivery-observation-evidence.ts`, `boot-guard.ts`, `stream-mux-protocol.ts`, `stream-mux.ts` (the page's mux), `project-page-port.ts` (the page port, the agent frame and the stream indicator), `project-page-events.ts` (the page-event reporter).
- `packages/app-host/src/`: `host.ts` (application host), `serving-state.ts`, `pin-policy.ts`, `pin-floor.ts`,
  `record.ts`, `artifact-image.ts`, `accepted-artifact-codec.ts`, `accepted-artifact-pieces.ts`,
  `served-manifest-pieces.ts`, `selected-artifact-admission.ts`, `production-deploy-artifact.ts`,
  `production-host-boot.ts`, `project-service-child.ts`, `reserved-host-paths.ts`, `http-entry.ts`, `http-exchange.ts`,
  `ui-bootstrap.ts`, `ui-bootstrap-lease.ts`, `ui-bootstrap-protocol.ts`, `ui-render-port.ts`,
  `ui-render-worker-port.ts`, `ui-frame-delivery.ts`; the HTTP response carrier and the SSR render (`renderUi`) in
  `module-executor.ts`.
- `packages/project-service/src/`: `publication-store.ts`, `publication-reader.ts` (the serving reader),
  `publication-receipt.ts`, `publication-checkpoint-parts.ts`, `project-delivery-adapter.ts`,
  `project-delivery-materializer.ts`, `project-delivery-order.ts`, `accepted-delivery-retry.ts`,
  `project-lifecycle.ts`, `local-process-lifecycle.ts`, `local-process-manifest.ts` (its manifest codecs),
  `project-promotion.ts`, `project-historical-activation.ts`, `project-browser-service.ts` and `gateway/` (the gateway), `project-bootstrap-document.ts`,
  `project-bootstrap-lifetime.ts`, `project-source-preview-delivery.ts`, `library-partition-store.ts`.

## Contract

### Configuration

The keys below are accepted by [Project](project.md); this spec owns their behaviour.

| Key | Default | Behaviour |
|---|---|---|
| `delivery.ssr` | `false` | Admit and bind a UI plan and serve SSR documents; see Server rendering. |
| `delivery.authoredSourceMaps` | `false` | Emit external debugger maps; see Authored-source maps. |
| `entry` | `src/app.tsx` | Preferred client entry module. |
| `routing.directory`, `routing.pages` | absent | Route directory and page-tree owner; see File routes. |
| `execution.previews` | `true` | Source previews; see Source previews. |
| `execution.partialComponentPreviews` | `true` | Previews of a component or stylesheet still being written; effective only while `execution.previews` is on. |
| `execution.partialPreviewFence` | `false` | Make the app take no input while a partial component preview shows; see Source previews. |

The environment variable `KARST_VERIFY` (comma list, `verification.ts`; a token other than `serving` refuses the start
as KST_CONFIGURATION_INVALID `unknown-key`) adds `serving`: before a live host's successor is broadcast, the lifecycle re-proves its
bearer `/health` identity (tenant and serving version), as a fresh launch does, and that the launch owner record, the
pid file, the observed process identity and `readiness.json` all name that child. Without it a live host's activation
reply is the readiness proof. Its `claims` member is [Preparation & admission](preparation-and-admission.md)'s.

### Identities

All ids are BLAKE3 unless the row says otherwise.

| Id | Commits to | Excludes |
|---|---|---|
| Compiler execution id (`compilerExecutionId`, the `authorityId` of `ClientLinkCompositionAuthorityV1`, `emit-revision-core.ts`) | Composer revision, interpreted record id or null, partition root, entry, runtime hash, ecosystem hash. | Module bytes; source maps. |
| Partition root (`client-revision-core.ts`) | A 16-ary trie of compiled owners by owner path and owner authority. | Source module ids and authored/generated status (kept in a separate metadata root). |
| Owner authority (`executableOwnerAuthorityBytes`) | Each chunk's slot, owner path and code; site bindings, attributes and tree; signal facts; stubs (source keys only); scope sources and reads; import tables; namespaces; compiled owners' managed reads. | `map`, source-map warnings, `sites`, signal origin tags, runtime-tracking output. |
| Client image id (`ProjectPublicationReceipt.clientImageId`) | Equals the compiler execution id. `applicationPlan.imageId` and `signalPlan.imageId` must equal it. | — |
| Cold module (`coldModule`) | `{ url, hash }` of the linked whole-root module; `null` for an island publication. | The interpreted record: the compiler execution id names it, so an edit to interpreted units alone keeps the cold module's bytes. |
| Library partition identity (domain `library-partition-v5`) | Compiled content digest (`library-partition-content-v2`: the sorted set of rows of each read file's id, digest and side-effect flag, and of resolved edges), base runtime and Router bundle hashes, Rolldown version, compiler, grouping rule, the ASCII literal rule, Rolldown input and output options, resolver URL, roots, held facades with the export names each keeps, the barrel table, and the Lucide generator version and digest of the icon data. | Lockfile integrity, install layout and the order it sorts paths in, package manager. |
| Release library binding id (domain `release-library-binding-v2`) | Specifier, content and library URL. The content of a Lucide icon or barrel is its generated module's hash, which names its data, factory, core and generator output; an alias takes its target's hash. Another root's content is its compiled closure digest, plus the hashes of the generated modules its installed closure reaches, dynamic edges included. | Other specifiers' closures. |
| Extension identity | Partition identity, extension roots, module URLs. | — |
| Library module URL | `b3` of the module bytes, under `/m/r/` for a release library module (`releaseModuleUrl`) and `/m/` for a module the project builds (`clientModuleUrl`); static edges embed target URLs. Release library modules are the base library and every module of the partition, the lazy resolver, the Router bundle and generated Lucide modules included; link, registration and extension modules are the project's. Partition and extension modules write non-ASCII in literals and comments as escapes (`asciiLiteralEdits`); a tagged template's raw text, identifiers and external import specifiers keep theirs. Node serves both prefixes alike; the browser runtime serves `/m/r/` from the image ([Browser runtime](browser-runtime.md#origins-and-headers)). Cold and delta refs, in the manifest and in a publication's private client authority, require `/m/`. Refs of lists that mix the two accept either (`isClientModuleUrlOf`): manifest `library` refs, authored import-table targets and plans, publication dynamic modules, link preload lines, program closures, UI plan browser modules, source-only modules and retained or published client modules. The partition compile and decode and the frozen base library require `/m/r/`. | — |
| Signal state fingerprint (`signal-fingerprint.ts`) | Domain `signal-state-fingerprint-v1`, the creator kind and the declaration's local shape text. | Every type reference; `null` when not self-contained. |
| `ReleaseImageId` (`releaseImageIdOf`) | The served layout manifest: tenant, version, carrier, emitter/loader/layout ABIs and every entry digest. | — |
| Server execution image (`sei1_b3:`, `ServerExecutionManifestV1`, `selected-artifact-admission.ts`) | Server module paths and content, entries, registrations, NF projection, runtime package material, executor ABI and initialization. | Client and CSS assets, the full image id, promotion data, per-invocation bindings. |
| Publication version (`versionId`, `projectVersionIdFor`) | Project id, carrier, style authority digest. | The accepted revision. |
| Builder input digest | Accepted head, checkpoint, client image, cold module, style, compiler inputs, publication digest. | — |
| Publication ref (`pp1_`, `projectPublicationRefFor`) | Accepted revision id, accepted head, checkpoint digest, builder input digest, version id. | `acceptedRecordId` (bound later by the activation selector). |
| Publication digest | Canonical JSON of `{ versionId, checkpointId, descriptorBlockIds }`; each block binds its file descriptors. | File bodies (bound through each descriptor's `digest`). |
| Deploy `artifactDigest` | `hashCanonicalId("b3:")` over the exact wire bytes, so every asset `contentId`. | — |
| UI plan digest (`uiPlanImageDigestV1`) | The plan's parts index. | — |
| Client scope epoch (`cse1_b3:`) | Random per host scope object; correlation only. | Scope material. |
| Route root (`route-root:b3:`) | Project scope, routing directory, page mode. | The inventory. |
| File route (`route:b3:`) | Root, relative file (with extension), role `page` or `layout`. | Sibling order, parent, body. |
| HTTP entry (`hte1_b3:`) | Project scope, directory, extensionless relative path, method. | Page mode. |
| File-route structure (`frs1_b3:`) | Convention revision `filesystem-routing@0.5.0/karst-1`, directory, page mode, entries sorted by path with page, config, methods and parent path. | Page bodies. |
| HTTP table structure (`hts1_b3:`) | File, method, path, export, page. | Handler bodies. |
| Browser client (`pbc1_`) | Minted per document load by the gateway. | — |
| UI delivery (`udd1_`) | One region delivery attempt. | — |
| Promotion cursor | `{ epoch, seq }`; a fresh `randomUUID` epoch and an in-memory sequence per service start. | Program identity. |

The compiler execution id is an authority id: no JavaScript byte string hashes to it. A publication's
`installedGraphIdentity` (`ecosystemGraphIdentity`, `project-dependencies.ts`) is the `b3:` field tuple
`ecosystem-graph-v2` over the dependency identity and sorted requested specifiers. The requested specifiers
(`collectForeignSpecifiers`) are the non-Solid-core installed specifiers a client-projected module names in a
non-`import type` statement (whatever its settled modes), a read server-only binding or a constant `import()`, so
starting or stopping a read keeps the roster (rejected: a value-binding roster, a complete pass per such edit).

### Client manifests

`RevisionManifest` and `PatchManifest` (`atlas/src/client-manifest.ts`) are closed JSON objects admitted by
`admitPatchManifest`; unknown keys refuse. A revision carries the image id, project id, library modules, a non-empty
cold module, entry, authored import tables (`authored-import-table-v3`), project namespaces, an optional interpreted
record, library binding, runtime-tracking and reactive-journal flags, an optional single-flight publication, and either
all or none of `sourceTarget`, `applicationPlan` and `signalPlan` (all three require `compilerExecutionId`). A patch
adds the required compiler execution id, `predecessorImageId` (or `null`), `deltas`, `removed`, the three plans, and
optional `retryOfImageId`, record and list routes and server identities.

Server identities are the image's server identity table (`nativeServerIdentitiesV1` of its native data: callable keys,
actions and queries with their reference ids and query versions, the single-flight roster of active-view reads by leaf
route, and optimistic mappings). Compiled client code does not embed them: a stub resolves its source key's reference id
or query version from the installed table at request time, and the single-flight publication is only `{revision: 2,
routerSlot, renderedBy?}`: a whole root's manifest carries it as `singleFlightPublication` (so a patch never imports the
successor's cold module), and island and SSR project modules export it as `_$nativeSingleFlightPublication`. An
interpreted module compiles no stub: its unit binds its server calls by its own operation and query rows; an importer
reads its module-scope slot or declares its own stub. A query or Router action row names the host binding of its
constructor: the named `query` or `action` import, or a namespace import of `@solidjs/router` (`Router.query(...)`),
whose member the host binds. The interpreter's view replaces each inline `"use server"` site with a binding of a
server function; a module-level Router action's inline source binds to the reference of that action's managed grant,
the source of a Router action declared in a component body refuses `unsupported-server-form`
(`componentActionNamingSource`), an inline `action(save)` (`useAction(action(save))`) binds its source's operation
reference, and a query over a `const` bound to a server arrow reads through the link of the function the view binds the
`const` to. A link's function keeps its server reference's `url` (`crossHostGuard`, `crossHostBinding`), by which
Router keys an inline action; a managed action over the same server function has the same `url`, so Router counts their
submissions together and keeps one form registration for both, as stock Router does for two actions over one function. A compiled root that binds a stub with no table installed, or has a publication but no
`serverIdentities`, refuses as a delivery defect (KST_CLIENT_REVISION_DELIVERY_REFUSED `shape`, a system fault). A whole root's manifest (revision
9) names its table's `clientDataUrl` data file `serverIdentities: {url, hash}`; the browser reads it before decoding,
again only on a hash change, refusing other bytes as KST_DATA_OPERATION_ARTIFACT_INVALID `image-entry-digest-mismatch` and a 404 as
`image-entry-missing`. Boot installs a whole root's table before it renders, an island's at mount from its native data.

The published `/assets/client-revision.json` (role `client-manifest`, `publication-store.ts`) is
revision 9 for a whole root and 6 for an island, which carries `uiPlanDigest`, `uiPlanDataDigest`,
`nativeDataDigest` and `signalPlanDigest` in place of the signal plan and `cold: null`. The browser
refuses other revisions; a publication read checks the named table against its native data. A whole root's manifest carries `environmentFollowsInPlace: true` only when no compiled code can hold a public environment value (`environmentFollowsInPlaceV1`, `emit-revision-core.ts`): no compiled chunk spells the environment object's key, which the `import.meta.env` rewrite writes, and no compiled declaration reads a module scope, or directly calls a component, that is interpreted.

### Runtime signal plan

`RuntimeSignalPlanV1` (`atlas/src/runtime-signal-plan.ts`) is derived by `deriveRuntimeSignalPlanV1`
(`authoring/src/runtime-signal-plan-derivation.ts`) from accepted history and the emitted output. It names the source
target, image and predecessor image (equal to the manifest's); one origin per tagged `createSignal`/`createStore`
(`SignalOriginV1`: origin token, declaration slot, declaration address, fingerprint, `transferable`, and a static
`predecessor` that is `preserved` with the predecessor origin or `none` with a reason); one link fact per emitted site
(`ChainLinkFactV1`: kind `site` · `show` · `for` · `index`, placement `body` · `passed-children` · `unproved`); untagged
creations; and chain moves (`ChainMoveV1`, at most 8192), each a translation or a retirement of a predecessor path.

`ClientInstallationResultV1` (`atlas/src/client-installation.ts`) is `installed` (image, landed
slots, `SignalContinuityReportV1`) · `refused` (diagnostics; nothing executed) · `failed`
(diagnostics and a `ManagedRecoveryReport`). The continuity report counts transfers and
contradictions and lists up to 64 resets in canonical order, with the total and `truncated`. The
recovery report names the source and failed images, an outcome, and the remaining effects.

### Publication

`ProjectPublicationReceipt` (`publication-receipt.ts`) is prepared before the WAL row and is not a serving activation.
It carries the publication ref, accepted head and revision id, checkpoint digest, project id, carrier, client image
id, cold module, style authority and stylesheet graph, compiler inputs, artifact digests, builder input digest,
version id and the source-only absence record. The activation selector (`ProjectPublicationActivationSelector`: head,
accepted revision id, accepted record id) binds it to the accepted record after the WAL row.

A publication lives in memory, built at preparation or from accepted history's loaded material; accepted history's
serving-contract sidecars are its only durable form. That form is `{ receipt, checkpoint, material }`: the receipt
omits `artifactDigests`, which a read derives from the descriptors, and the material is `{ versionId, checkpointId,
descriptorBlockIds, publicationDigest }`. File descriptors (`ProjectPublishedFileDescriptor`) are grouped by the first
digest byte into at most 256 blocks of unbounded size (`publication-descriptor-block-v2`), listed by ascending prefix
and carried as serving-contract pieces. A block's `files` is non-empty, sorted and unique by storage key, and each
digest's first byte equals its `prefix`. Each file is a row `[storageKey, servedPath, role, encoding, digest,
byteLength]`; `servedPath` is `null` when it is `/<storageKey>`, and a read refuses that path spelled out. File roles
are `initial-html`, `browser-asset`, `client-module`, `client-data`, `client-debug`, `client-manifest`,
`server-artifact`, `server-data` (also NF record roots, units and host-binding parts, fetched with the units in one
round), `server-piece`, `style-corpus`, `http-entries` and `checkpoint-part`.

The serving contract is canonical JSON `{ kind: "project-serving-contract-v7", revision: 1, value }`, where `value` is
exactly `browserShellRuntimeId`, `clientArtifactId`, `projectId`, `serverArtifactId`, `styleArtifactId` (or `null`) and
`publication` in that `{ receipt, checkpoint, material }` form. It names every publication file through the descriptor
blocks and holds no file body; a read checks its ids against the delivery intent. Its pieces, the cold module hash and
the publication files not already carried as other artifacts become the delivery intent's `publicationPieceIds`;
`libraryModuleIds` lists the partition modules the revision's link modules load (`project-delivery-materializer.ts`).

The publication checkpoint (revision 6, `publication-checkpoint-parts.ts`) splits into `checkpoint/<hex>.json` parts
with role `checkpoint-part`. The application plan (fields `bindings`, `renames`, `disposals`) and the signal plan
(`origins`, `links`, `untagged`, `moves`) each get an index part and one part per field and owner module (the module of
the row's `declarationSlot`; rows without one group under `project`). Row `address`, `declaration` and `site` references
omit their `rosterId`; expansion rebinds them to the source target's, so an unchanged module part keeps its bytes at a
new head. Other parts: client claim, style authority, style artifact; `sourceManifestId` and `sourceTarget` commit the
source. The receipt and browser release `artifactDigests` omit checkpoint parts; `checkpointDigest` commits their index.

### Lifecycle and promotion records

`ProjectLifecycleRecordV2` (`project-lifecycle.ts`) at `.karst/state/lifecycle/local-process.json`
holds the project root, lease, generation and phase (`bootstrapping` · `activating` · `active` ·
`stopped`). The active phase binds the publication, the runtime manifest and the
readiness receipt. Every write is fenced by the expected generation and increments it.

`ProjectPromotionRecord` (`project-promotion.ts`) is a candidate plus its promotion cursor, held only in memory. The
candidate holds the optional viewing selection, accepted head, revision and record ids, checkpoint digest, the
publication and its receipt, lifecycle binding, `ProjectBrowserRelease` (derived only from the receipt) and its host
child's public environment when known. The served release's active record is served; an earlier start's page resyncs.

### Server artifact and deploy wire

The accepted server artifact is codec revision 18 (`accepted-artifact-codec.ts`): an envelope of exactly `artifact`,
`revision` and `uiPieces`. Inside the artifact, references are `{"$piece"}` (canonical JSON: each canonical-project file
`{ imports, module, path }` and each of its top-level statements; assets, routes, operations, entities, collection
facts), `{"$blob"}` (raw bytes: native data index, UI carrier, `nfProto`), `{"$text"}` (UTF-8: server modules),
`{"$chunks"}` (`serverOperations`, project `files` and `exports`: content-defined runs of element texts, each a JSON
array piece) and inline `{"$bytes"}` hex. Only file pieces and chunks hold references (inlining one is not canonical; a
statement's own refuses unread). Every piece id is in `serverPieceIds`.

Admission runs once, when `encodeAcceptedServerArtifact` encodes the artifact at acceptance (preview admission and
serving-layout serialization), or not at all when a guarded restart restore reproduces the accepted bytes
([Compilation](#compilation)). `decodeAcceptedServerArtifact` checks each referenced piece against its id, the codec
revision and the field set, and refuses bytes that are not the canonical encoding of what they decode to. A reader binds
the bytes to the accepted id (`serverArtifactId`) or receives them from the issuer, so a decoded artifact is
byte-identical to an admitted one and is recorded as preview-admitted for selected-image admission. A change that makes
admission refuse an artifact it admitted before bumps the codec revision. The revision-4 deploy decoder returns its live
artifact of equal bytes, and for identical held asset entries its serving artifact (the service's bind keeps the same
rule for its accepted artifact, so an unchanged server image's id is computed once), while the store answers each read
of that decode with the identical verified byte array; other decodes of equal bytes (the host's predecessor at boot, a
revision-2 wire) reuse it once the caller's pieces verify. `acceptedServerArtifactFieldsOf` reads only the envelope's
field set. The served layout ABI is `served-artifact-layout/21`; `artifact-image.ts` lists its entries.

The deploy wire (`production-deploy-artifact.ts`) is revision 4 given the host's base, its retained ids (`hostBase`):
`artifactBase64` carries the accepted server artifact's exact bytes; `pieces` (`server-piece` files) and `assets` name
each id with inline bytes, or alone when the base holds it or the line carried it. A live host's base is its last active
image's ids (none after a refused or lost successor); an early or preview line's is that set intersected with an
in-flight successor's; a successor of the last early line's candidate adds that line's, held until the next successor,
early or discard line; a fresh host's is empty. A channel line (a successor, `prepare-candidate` or `preview-apply`)
carries that wire as its `artifact` JSON value, parsed once with the line; the boot payload carries its JSON bytes.
Otherwise `encodeProductionDeployArtifact` (also the tenant publisher's) writes revision 1 for an artifact with only
source-only keys and revision 2 (`artifactBase64`, `piecesBase64`) for any other. The child decodes revisions 1, 2 and 4
and re-runs no preview admission for 2 or 4: revision 4 admits only the assets (`admitArtifactAssets`), which acceptance
did not see, revision 2 was encoded whole at the issuer, and revision 1 is admitted by its reader. The boot envelope
(`production-host-boot.ts`, revision 4, as is the version-local `publication.json` beside `BOOT.json`) carries `b3:`
`artifactDigest`, `serverSuccessorDigest` and `activationDigest`. The local host's image (`omitClientFiles`, every
local-process image) adds no `client-module`, `client-data` or `client-manifest` file and no revision data JSON: the
gateway serves them from the publication, and the image's `ReleaseImageId` covers only what it carries. An SSR
publication's accepted artifact keeps its UI plan's client modules. Without `previewEnabled` the local child answers 405
KST_HTTP_METHOD_NOT_ALLOWED to a bearer `/`, `/assets/*` or `/m/*` request and to any `/m/*` request without a perimeter (with a database,
the perimeter classifies an anonymous one first). The tenant publisher's image carries every servable file.

### Host activation

A live host receives each successor on its activation channel and runs `ServerHost.admitVerifiedRuntimeSuccessor`, then
commits its shape while `activateAdmitted` prepares its server execution, publishing after the commit; a failed commit
discards the preparation (a new Worker reaches the database only through requests). Boot (`main.ts`) does the same,
listening only after. Earlier, each delivery's retained publication (a save or restore once history accepted it, a view,
retry or rollback) is sent once at the delivery's start as `prepare-candidate`, its content inline against the host's
base, with the candidate's operation pins as its successor will carry them; the child admits it with those pins into one
slot and boots its Worker to the import permit (`ServerHost.prepareEarly`; for an image the host already runs, only the
admission, `prepareEarlyAdmission`), reading an interpreted record from the
line's NF successor message and each unit it omits from the host's held record (KST_HISTORY_INTEGRITY_FAILED when not held). Only that exact
image, with the slot's pins, predecessor and, for a new generation, database engine, adopts the slot; a mismatch (a
generation booted before a SQLite `database-attach` has Postgres's dialect), a newer prepare, or `discard-candidate`
(its delivery ends unactivated, or a new process activates it) discards it, and an adopted Worker left untaken ends once
the activation succeeds. An adopted admission made before a `database-attach` that brought the anonymous perimeter is
scanned for the perimeter at adoption. On native SQLite, for a candidate with collections or server functions on a host
launched without a database, the service writes `database-attach` before its `prepare-candidate`, so a project's first
server save adopts its early Worker. `preview-apply` (that material with epoch, call id, basis, the candidate's
operation pins, which admit its operations as an activation's would, and its `shape: {renames, rowRules}`, the renames
and row rules its save would apply, which the preview binding's views lower; a malformed one answers `malformed`) and
`preview-abort` run `ServerHost.applyPreview` and `abortPreview` in line order with them, and a successor waits only for
lines before it: an apply is held `activation-pending` while an earlier successor is unsettled, an abort waits
for it. Answers (`preview-result`; an apply's `unchanged` or `reverted` leaves nothing applied for it; a hold answers `held` with its reason, no diagnostic) and ends the
service did not ask for (`preview-ended`: the host's `activation`, `environment` or `worker-lost`, or `activation` for a preview an
activation committed) share the reply channel apart from successor replies; host loss ends a preview (`host-lost`). `environment-apply` runs `ServerHost.applyEnvironment` after the successors before it and is answered `environment-applied` on that channel ([Project: Environment changes](project.md#environment-changes)). `resources` (`{"revision":1,"kind":"resources","id":N}`) is answered at once, behind no successor, on that channel with the child's `process.cpuUsage()` user and system microseconds together and its resident set size; the service's parser is exact and drops an answer whose id no request awaits. A save's successor, sent before its history COMMIT, carries `awaitDurable`: the host admits and prepares it, but its shape COMMIT, publication, reply and deferred row wait for the service's `durable` line of its generation (`{"revision":1,"kind":"durable","generation":N}`); `abandon`, or the command channel's end, refuses it as a failed shape commit does, rolling the shape back. When
the command channel ends, the child aborts its last applied preview and writes nothing. Admission (selected image,
server successor, anonymous-perimeter scan of the image's assets) reads no database state, so an admission refusal
leaves the shape uncommitted. For a host with a database the service scans the client files a local image leaves out
(`scanGatewayClientFiles`, each content the last scanned publication lacked): a hit refuses KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN `secret-exclusion`
before the host receives the candidate. The reply is `ServerHostActivationReceiptV1` (`host.ts`, revision 2) with the executor
disposition `none`, `created`, `reused` or `updated` (optional reset KST_SERVER_STATE_RESET) and `serverSide`, an opaque value the host keeps from its previous activation while the execution identity (`executionIdentityFor`, which commits to the entity declarations and route envelopes) and interpreted server record are equal and no server preview was applied since, and mints a random one otherwise; a successor that runs the active image again without activating takes it the same way. An environment apply of an image with server code gives the active receipt a new value at once and answers it on `environment-applied`.

### Admitted UI plan

`UiPlanV1` (`atlas/src/ui-plan.ts`) holds modules (entry key, digest, side), sites (placement `server` · `client`,
initial `ssr` · `client-only`, server and client implementations, error owner, recovery `native-client` ·
`authored-error`, query use sites, reasons), slots (parent, component, occurrence, input channels, key `single` ·
`entity`), regions (`derived` · `Loading` · `Reveal` · `Errored`, parent, error owner) and, for routed documents, routes
(`UiRouteV1`: render `server` · `client` · `outlet` · `unbound`, params, search, match filters, `location`, slots,
regions). Plan fields name the source roster, compiler input, native data digest, server and client entries, route ids,
and two fixed values: `renderAuthority: "permissive-node-managed-reads"` and `retention: "ineligible"`. `admitUiPlanV1`
checks shape and relations (KST_UI_PLAN_INVALID).

### UI delivery wire

- **Bootstrap** (`app-host/src/ui-bootstrap-protocol.ts`): bearer-authenticated host control paths
  `/_server/ui-bootstrap/{open,reserve,settle}`, called only by the gateway. `open` (attempt,
  version id, document URL, `reserved`, remaining `renderBudgetMs`) answers NDJSON frames as the
  render writes: one pre-shell terminal `csr` (`route-unmatched`), `unavailable` or `failure` (with
  `eligible`); or `shell` (the grant's host facts, Solid's hydration script, head markup `headHtml`
  and shell HTML), `chunk`s and one terminal `final` · `deadline` · `refused` · `incomplete`. An
  answer ending before its terminal frame is malformed (KST_SSR_BOOTSTRAP_UNAVAILABLE `invalid-host-answer`). `reserve`
  leases a reload target's image before its document exists; `settle` ends a lease `transferred` or
  `released`. `UI_BOOTSTRAP_BOUNDS_V1` caps requests at 16 KiB, answers at 16 MiB, documents at 8 MiB.
- **Document bootstrap** (`ProjectBrowserBootstrapV1` revision 2, `browser-shell/src/project-bootstrap-protocol.ts`): a
  JSON block in `<head>` naming the origin, browser client, paths, bounds, optional browser origin, public environment,
  `helmWithheld` and `userTag` ([Accounts: Main path](accounts.md#main-path)), and optional `selection`: `ssr` (a
  `BootstrapShellGrantV1`: attempt, browser client, release, promotion cursor, `ReleaseImageId`, UI plan digest, client
  scope epoch, route, hydration), `csr-exact` (attempt, cursor, release: a CSR document pinned to one issued release) or
  `failure` (`BootstrapFailureV1`). A document that selects a release links its stylesheet in `<head>`
  (`data-release-stylesheet`, `releaseStylesheetLinkHtml`), so the first paint has the application's styles. An SSR
  document (`project-bootstrap-document.ts`) adds Solid's hydration script (exactly `UI_BOOTSTRAP_HYDRATION_SCRIPT_V1`, the one inline script
  the gateway writes), `headHtml` (Solid's head tags; `<Title>` is one script) last in `<head>`, the shell HTML in
  `[data-ssr-root]` inside the mount and a `template[data-shell-end]` marker. Each chunk follows verbatim, after its
  observation block. The document ends in a `data-bootstrap-witness` (`BootstrapTerminalWitnessV1`: outcome `complete` ·
  `deadline`, failed boundaries) bound by the grant digest, or a `data-bootstrap-refusal` (KST_SSR_REFUSED_AFTER_SHELL with its cause).
- **Region delivery** (`atlas/src/ui-delivery-protocol.ts`): `delivery-open` (image, pin, epoch,
  client scope epoch, route, target, predecessor, plan digest, permitted client modules),
  `record-envelope` (contiguous index, inner kind and address, payload hash, dependency acceptance
  digest, optional observation table), `native-record`, `delivery-complete` (record count, final
  hash, addressed-set digest) and `delivery-abort` (`cancelled` · `deadline` · `render-failed` ·
  `scope-retired` · `host-unavailable` · `superseded`). `UiDeliveryTranscriptV1` checks pairing,
  order, hashes and limits; EOF without completion is incomplete.
- **Host operations** (`UiFrameDeliveryHost`, `ui-frame-delivery.ts`): `attach`, `issue`, `open`,
  `settle` (`complete` · `released` · `terminal` · `superseded`), `recover`, `handoff`, `navigate`,
  `routeReceipt`, `discardPromotion`, `retire`, under `/__karst/ui-delivery/*`. The gateway exposes them to the
  browser as `/__karst/ui/{frames,settle,recover,retire,discard-promotion,navigate,route-receipt}`.

### Browser protocol

| Path | Use |
|---|---|
| `/__karst/project/events` | The release feed: a closed SSE stream (`Accept: text/event-stream`, otherwise 406), which the page opens as a virtual stream of its [stream mux](#gateway). Event ids are `pbe1.<epoch>.<seq>`. |
| `/__karst/mux` | `GET`: the tab's stream mux carrier, an SSE response of mux frames; one per client id. It also carries the document's tab id, `x-karst-project-tab` (`PROJECT_BROWSER_TAB_HEADER`), when the page has one. |
| `/__karst/mux/control` | `POST` `{mux, frames}`: the page's mux frames for its current carrier, at most 64 KiB; 204 once dispatched. |
| `/__karst/project/snapshot` | The current release. |
| `/__karst/project/client-state` | A browser reports `installed` (optionally `reloadedFrom`, and `receivedToAppliedMs`, whole milliseconds from the document's code first taking the cursor, by its feed reader taking the event, a snapshot answer or an issued bootstrap, to having applied it, the install's fetches included, with `visibility`, its `document.visibilityState` then; the feed reader takes its next event only once the page's thread runs and its previous event's install has settled, and a wait behind an install from another source is counted; and `blockedBeforeReceivedMs`, whole milliseconds of the longest long animation frame or long task, of the newest 64 `long-animation-frame` and `longtask` entries that had ended by then (a task queued behind a long task joins its frame, which has not ended), that was running when the code took the cursor or ended at most 1,000 ms before, 0 when none, absent where the browser reports no such entries), `held` (optionally `runningVersionId`) or `reloading` (with a reason, and `preview: true`, carried on its event, when the stop that reloads the page came while an agent preview step applied or showed). A `receivedToAppliedMs` or `blockedBeforeReceivedMs` that is not a whole number from 0 to 86,400,000, or a `visibility` other than `visible` or `hidden`, is dropped, never refused. The `browser-client-state` event of an `installed` report carries the three, plus `issuedToInstalledMs`: whole milliseconds from the gateway first issuing that cursor to this client (`BrowserClientState.issued`) to the report's arrival. A long `issuedToInstalledMs` over a short `receivedToAppliedMs` says the time passed before the page's code took the cursor, or after it applied and before the report arrived (an issued attempt's wait for its query attachments, at most 5 s, and the post itself); a long `receivedToAppliedMs` says the install itself was slow. Before the cursor was taken, `blockedBeforeReceivedMs` is how long the page's own thread was busy: when it accounts for the wait the page was late, and when it is short the delivery was late or the page did not run for a reason that is no long frame (a paused debugger, a frozen process). Its `client-syncing`, `installed-eligible` and `client-held` answers carry `report: true` while Helm wants render reports from the client: a conversation is subscribed to it or to the client it reloaded from (`ProjectHelmPort.renderReportWanted`). |
| `/__karst/project/page-events` | `POST` with only the client header: a document's page events (`ProjectPageEventsV1`, `PROJECT_BROWSER_PAGE_EVENTS_PATH`, a constant like the diagnostic path): up to 20 entries, oldest first, at least one unless the post carries `dropped`, each an `error` or `rejection` (`Name: message`), a `console` call (`level` `error` or `warn`, its arguments joined) with `text` of at most 500 characters and `preview: true` when recorded while an agent preview step applied or showed (`previewShown`), or a `route` change or `document` start with `address` (path, query and hash, at most 2,048), plus `dropped`, what the document left out before them (a post with no entry carries only that count). Refusals keep nothing: 403 without a known client, 503 while no release is served, 415 for another method or content type, 400 for a body over 64 KiB (refused before it is parsed) or one that is not exactly the record. Each text is cleaned as a quoted diagnostic field is, control and line-separator characters made spaces (`quotedPageEvent`), an address that is not a site path or an entry left empty is dropped, and the gateway hands the rest to Helm (`ProjectHelmPort.pageEvents`) only when Helm wants a render report from the client; it answers 204 either way and emits no activity event. Helm keeps them in the event logs of the conversations the client is subscribed to ([Render evidence](helm.md#render-evidence)). The reporter follows the table. |
| `/__karst/project/render-report` | `POST` with only the client header: a page's render report (`ProjectRenderReportV1`): its cursor, `installed` or `held`, optional `reloadedFrom` (installed only) and `page`, `modules` (at most 64 distinct module paths of its mounted project component instances, absent with tracking off), `loading` (its server calls in flight) and at most 8 diagnostics without their own `page`. Refusals keep nothing: 403 without a known client and 503 while no release is served (`feedHold`, as the feed routes), 415 for another method or content type, 400 for a body over 4 KiB (refused before it is parsed) or one that is not exactly the record, and 409 for a cursor the gateway did not issue to that client. `reloadedFrom` is dropped while the client it names has a live feed stream, or when it names the reporter. The gateway keeps the report only when Helm wants one from the client or from the kept `reloadedFrom` (`renderReportWanted`, the client-state answer's `report: true`), and answers 204 whether it kept it or not. `page`, each module path (200 characters) and each diagnostic's message, quoted params and repair id are cleaned as a diagnostic's quoted fields are (`quotedDiagnostic`, `gateway/feed.ts`); a diagnostic keeps its `preview`. The record Helm receives at the cursor of the client's bootstrap attempt carries, once, the gateway's own `serverCaught`: the handled errors (at most 8) an app `Errored` caught while the server rendered that document, each its code, fault and repair id, its params plus `slot` (the `Errored`'s declaration slot) and its params as its message, never the thrown text (`bootstrapRenderErrors`, `project-browser-service.ts`); a handled error with no `Errored` boundary is not among them. Helm (`ProjectHelmPort.renderReport`) delivers the record to the conversations that client or its `reloadedFrom` is subscribed to; each keeps one row per client with its newest cursor, in a ring of 16 that drops the oldest ([Render evidence](helm.md#render-evidence)). It emits no activity event. |
| `/__karst/interpreted/successor` | Interpreted successor units the browser lacks. |
| `/m/b3-*.js`, `/m/r/b3-*.js`, `/m/debug/*` | Content-addressed client modules (project-built, release library) and debug artifacts. |
| `/__karst/project/shell/<kind>/<content id>` | The release's shell assets (`ProjectShellAssetManifestV5`, `project-shell-assets.v5.json`: shell JavaScript, shell stylesheet, UI stylesheet, highlighter, graph and program runtime modules, font faces), immutable. The browser runtime's host serves them from the image ([Browser runtime](browser-runtime.md#origins-and-headers)). |
| `/assets/client-revision.json` | The release's client manifest. A release event carries its text as `revisionManifest`, which the page's transport keeps for this read (`offerImmutableAsset`, only at the asset's byte length), so the install requests nothing; past the SSE bounds the event drops it first, then `interpreted`. |
| `/__karst/project/diagnostics` | A coded diagnostic the page reported (`ProjectBrowserDiagnosticV1`, at most 32 KiB): code, fault, message, params, optional repair id, `page`, the document's `location.pathname` cut at 200 characters, and `preview: true` when it reports an unsaved agent preview step: the preview controller's refusal or stop, or any diagnostic posted for the release the step sits on (the page's active one) from a step's install until it reverts, its install does not commit or a release's apply begins (`previewing`, `project-browser-transport.ts`); a saved release prepared meanwhile is another release and is not marked. The gateway delivers it as the `browser-diagnostic` activity event, `preview` included ([Project](project.md#activity-events)). A report whose `slot` is a module scope (`path#<module-scope>`) and whose `statement` is a top-level statement index is quoted with that statement's authored lines: the gateway reads them synchronously from the sources of the release the page runs (`nfStatementLinesV1` over the accepted span table while that release's revision is the current accepted one) and adds `location` (`path:line` or `path:first-last`) to the params and ` at <location>` to the message; when those sources are not at hand it adds neither. |
| `/__karst/project/bootstrap-recovery` | One report per failed SSR fragment (`ProjectBootstrapRecoveryReportV1`, under the attempt header); a refusal is 409 and never reloads. |
| `/__karst/project/reload-target`, `…/reload-target/cancel` | Reserve, on the host, the exact release of a newer cursor issued to this client, or cancel an unclaimed reservation. The answer sets the HttpOnly `host-reload-<port>` cookie (60 s) that the next GET document claims. |

**Page event reporter.** The reporter (`project-page-events.ts`) is off until the page port's `reportEvents(true)` and holds no listener, wrapper or post while off, except the window's capture listeners that follow which event is being dispatched, added when the page port is made, before any app code runs, so an app's own capture listener on the window runs after them.
On, it records uncaught errors and unhandled rejections, except an error a listener on an element of Helm's roots throws (`PAGE_CAPTURE_EXCLUDED_ROOTS`, `client-runtime/helm-document.ts`: the error arrives while the innermost event the window's capture phase saw begin, of every type Solid delegates, those Helm listens to on its elements and the navigation Helm asks of the app's Router (`APPLICATION_NAVIGATE_EVENT` on the document, whose Router listener is the app's), is still dispatched at such an element; Solid delegates what Helm portals there to that element, and app code listens on none of them; a listener on the window, the document or the body, where Helm's and the app's listeners and what both portal to the body meet, is the app's, so an error of a Helm dialog portaled into the body is reported as the app's, as is every rejection, which arrives outside a dispatch; and app code that runs in a microtask during a Helm event, which a trusted event runs between its listeners, is left out with Helm's), the browser's `ResizeObserver` loop notice (no error object, a message beginning `ResizeObserver loop `), whoever's observer caused it, an error object a reported `console` call printed before it was thrown and a fault a diagnostic the document posted within the last second reports (its code or cause code is the fault's `code`, or its cause message or detail starts as the fault's message; `reportedCoded`, `PROJECT_CODED_FAULT_MS`) or, at any age, one of the latest 32 refused authored imports the document posted for the latest release it posted one for whose `detail` the fault's message names (`PROJECT_REFUSED_IMPORTS_MAX`); `console.error` and `console.warn` calls, the original called first with the same receiver and arguments and put back when reporting goes off, except a call printing an error a posted diagnostic reports; each address change (the Navigation API's `currententrychange`, else `popstate` and `hashchange`, which miss a `pushState`); and once per document a `document` entry with its address.
It queues at most 60 events per 10 s window and counts the rest, the count riding the next post or, when no post carried it by the window's end, posted alone then (at most once a window), keeps one post in flight (a post leaves a task after its event; `reported()` sends the queue at once, then the count it found waiting if no post carried it, and resolves once the host answered those posts, at once when nothing is queued or in flight or reporting is off, and never rejects), counts a failed post's entries as dropped without resending them, and posts what is queued and counted with `keepalive` on `pagehide` (the newest 20, the rest counted). Off, it drops what is queued.

Every browser request carries `x-karst-project-client` and the five release headers `x-karst-project-{id,version,publication,revision,stylesheet}`. A virtual stream's inner request carries its open frame's headers, release and attempt headers included, the control request's `Host`, `Cookie` and `Origin`, and the client id its carrier was opened with, never the frame's. A document with an issued attempt (`ssr` or `csr-exact` selection) also sends `x-karst-bootstrap-attempt` on attempt-scoped exchanges until its release is installed. The gateway resolves them to the attempt's release, not the active one, and refuses an unknown, foreign or ended attempt with 410 and its code (`ProjectBootstrapRefusalV1`); the page then reloads the current release (a refused or incomplete SSR document waits for the next promotion instead). Outside an attempt, a server call whose release headers are not the release the gateway serves to that document, as from a page that has not yet installed a promoted successor, or that arrives during a UI release switch to that document, reaches no host: 409 with the coded pre-accept refusal KST_IMAGE_TRANSITION_PENDING `transition-pending` (retry-after), plus `x-karst-correlation-state: unknown` on a correlated call, whose earlier send may have run. After a UI delivery to that document failed after it applied, the refusal is the terminal KST_UI_DELIVERY_FAILED_AFTER_APPLY `terminal-ui-delivery` (reload-exact-predecessor) instead.

**Tab id and carrier hooks.** A page reads its tab id through tab storage (`createTabStorage([]).read(TAB_ID_STORAGE_KEY)`, so a tab copied from its opener first gets its own) and sends it on each carrier request; it sends none when storage is blocked, the value is not 1 to 128 printable ASCII characters, or its transport was given a stream fetch. The gateway's mux reports each carrier that opens, `opened(clientId, tabId)` with a tab id matching `[A-Za-z0-9._:-]{1,128}` or none, and each that ends, `ended(clientId)`: aborted, cancelled, or replaced by the same client's next carrier, whose `opened` follows. A hook's fault never reaches the carrier. For every caller the gateway writes both into its carrier record (`DocumentCarrierTable`, `gateway/carriers.ts`; `ProjectBrowserGateway.carriers`): per document the tab its latest carrier named, kept after that carrier ends, its place in the order documents first connected in, kept across carriers, and whether its carrier is open (while it is not, how many documents had connected when it ended), and per tab id the newest document holding an open carrier for it. A carrier event touches nothing else: Helm is told (`ProjectHelmPort.carrierOpened(clientId)`, `carrierEnded(clientId)`) only of a document that reached it through a gated conversation request (`helmReachedBy`), and [app requests](helm.md#app-requests) read the record for the rest. Forgetting the gateway's clients clears the record but not its connect count; a client's [end](#gateway) drops its document's entry. A carrier ending is not a document ending.

**Page port.** The project document installs one slot of plain functions on its window, `Symbol.for("karst.page-port.v1")` (`PAGE_PORT`; type `PagePort` in `chat/src/page-channel.ts`, built by `createProjectPagePort`), the only way chat code reaches the shell's delivery, Router and app mount; the shell imports no chat code for it:

| Member | Reads |
|---|---|
| `whenIdle(wake)` | The transport's idle wait: a task passed with none of the page's server calls (reads and actions) in flight. A live read counts until its binding is ready, after its answer is decoded. |
| `refreshQueries()` | Revalidates every Router query of the document's libraries (`revalidateRouterQueries`); the reads count for `whenIdle`. |
| `installedCursor()` | The client's active cursor. |
| `whenCursor(cursor, wake)` | Wakes `installed` once the active cursor reaches `cursor`, `held` once a release at or past it ended held; a cursor of another epoch never wakes. Never during the call. |
| `fenced()` | The app mount's `inert`. |
| `held()` | Whether the client's phase is `held`: a newer release ended held and the document keeps its previous one. |
| `navigate(url)` | Below. |
| `routeAttemptOpen()` | UI navigation's open route attempt or promotion (admitting, streaming, presenting, exchanging its receipt), the client `installing`, or a client-rendered Router's navigation it wrote and has not settled, while it still shows the previous route (`routerNavigationPendingV1`: each Router a Karst image creates, generated or interpreted, adds a probe of its `intent()` to the window's set under `ROUTER_NAVIGATION_PROBES_KEY` for its lifetime). The page driver's settle wait starts its quiet time again from the last look that saw a route open, since a Router commits its new view after the navigation settles. |
| `frame` | `show(stop, intent)`, `hide()`, `point(target?, label)` (the agent cursor, the tooltip, and a 300 ms mark on a target), `rest()` (hides the tooltip). |
| `reportEvents(on)`, `eventsReported()` | Turns the document's page-event reporter on or off; sends what it has queued at once and resolves when the host answered every post (the `/__karst/project/page-events` row above). |

`navigate` opens a same-origin address (another origin throws) by dispatching a click on a link to it, placed in the frame's layer, so the guards a person's click passes run and the navigation pushes a history entry. It answers by who took the click: a per-level Router's intent (`ProjectUiNavigation.observeIntent`), `stream` as `router` and `document` as `document`; else the shell's document guard, `document`; else a Router that prevented the default, `router`; else the browser follows the link, which keeps the document (`router`) only for a hash change of the same address. `router` means the Router's navigation is under way and the address changes when it commits.

The frame is a body-level layer (`[data-agent-frame]`) fixed over the viewport, taking no pointer input except its Stop: a box tracking the app mount's size, its 3 px border in the page's primary rounded 16 px with the corners outside the curve filled and a glow inside, with a bar holding the request's `intent` (`role="status"`, cut with an ellipsis, the whole text its `title`) and Stop, whose click does not bubble to the app's listeners. The box fades in and out over 150 ms; a `show` while it fades out keeps it. The agent cursor and its tooltip are in the same layer, both `aria-hidden`: `point` with a target moves the cursor to the centre of the target's first client rect (where the driver's click lands) over 250 ms, the first time fading in there, and marks the target; without one the cursor stays. The tooltip reads `label`, below right of the cursor and flipped at the viewport's edges, until `rest`. With reduced motion nothing glides or fades. Cursor and tooltip go with the frame. The layer is one of the capture's excluded roots (`PAGE_CAPTURE_EXCLUDED_ROOTS`). The tab is also Helm's dock's to show: a `show` that opens a frame or changes its intent, and a `hide` at its fade's start, publish the agent overlay's `frame` part (`publishAgentOverlay`, `client-runtime` `helm-document.ts`), `{intent, stop}` with the tab's own Stop, else `null`. The document keeps the latest overlay, this part and the follower's `follow` ([Source previews](#source-previews)), on `Symbol.for("karst.agent-overlay/v1")` for a later reader (`readAgentOverlay`) and dispatches each change as `karst:agent-overlay`. While `<html>` carries `data-helm-dock-shown`, the shell stylesheet hides the tab (`[data-agent-frame-box] > div`), the follow bar and the overlay panel's bar; Helm's dock holds the mark while it shows and carries their text and buttons ([Helm: Dock](helm.md#dock)), and without a shown dock all three show.
The stream indicator: `createProjectPagePort` also returns `indicator` (`ProjectStreamIndicator`), which the window's slot does not carry; the preview controller calls it for a streamed write ([Source previews](#source-previews)). `point(target, label, scroll?)` draws the agent cursor and its tooltip at the target as `frame.point` does, in the same layer under the same motion rules, with no box or Stop, after scrolling the target into view when `scroll` says how, and marks the target until the next `point` or `rest`; mark and cursor follow the target on scroll and resize. `rest()` removes the mark and fades the cursor out with the frame's fade. An app request's frame owns the layer: `frame.show` removes what the indicator drew, and an indicator call while the frame is shown or fading does nothing. It also holds the preview follower's bar (`[data-agent-follow]`, [Source previews](#source-previews)), and the port registers `[data-agent-follow]` with `exemptShellElementV1`, as the shell registers the dock's host (`[data-helm-dock]`) at start, so a partial preview's fence ([Source previews](#source-previews)) leaves both usable, as it leaves Helm; an app element carrying `data-agent-follow` is fenced. The fence scrolls the person's wheel itself, since an inert element takes no hit test: a trusted wheel that is no zoom, outside Helm and the exempt elements, goes to the last-fenced root whose box holds its point, and from the innermost element under it (by boxes) outward each element whose overflow scrolls on the wheel's dominant axis takes the delta (`scrollBy`; a line 40 px, a page its client size) until one's offset moves; nothing is prevented, and touch drags and scroll keys stay blocked. The document's app executor ([Helm: App requests](helm.md#app-requests)) holds its own subscription to a conversation while it runs a request there and for 5 s after the turn stops running with none open (`APP_HOLD_LINGER_MS`), so a chat that unmounts on the agent's navigation, or the idle moment before a continuation round, does not drop the document from the conversation's counted pages.

### Interpreted successor message

`NfSuccessorV1` (ABI `nf-successor/6`, `nf-core/src/nf-successor.ts`) is the one message that
delivers interpreted code to a host (the exchanges `binding` names). `issueInterpretedSuccessorV1`
(`project-service/src/interpreted-successor-issuer.ts`) writes it for browsers;
`encodeServerSuccessorOf` (`app-host/src/interpreted-install.ts`) writes the server form from the
in-process issuer.

| Member | Content |
|---|---|
| `projection` | `client` or `server`. |
| `basis` | The record the issuer computed against: the host's reported or last-activated record, or `null` when the issuer finds none. A record of the other projection is no basis. |
| `record` | The target NF record whole (its root bytes and every host-binding part the root names, by part id), or, for a release or preview whose basis is the record the target's issued record carries a delta against, that delta (kept only when smaller than the whole). The host rebuilds the record and checks it against its id. When the basis was itself rebuilt from a delta or encoded on this host, only the host-binding parts whose rows differ from the basis's are encoded again; a basis installed whole has every part encoded on its first delta. |
| `units` | Only the target units the basis record does not list, sorted by unit id. An application page receives a client unit as its delta from the basis unit at the same path when the target's issued record carries that delta against exactly the basis record; any other basis receives the unit's bytes. |
| `correspondence` | State-correspondence evidence, present only when the basis is the target's authoring predecessor or the target itself; otherwise `null`, and the host takes the coded reset. It names both records and the step, and carries the declaration breaks, the catalog pairs and resets, the site pairs an NF operation batch kept (`sitePairs`, by the issuer's site refs; at most 65,536, more refuse KST_EXECUTION_UNIT_UNDECODABLE `malformed`) and the rows it removed and made (`batchRows`: `removed`, `made`; at most 65,536 each, likewise). |
| `binding` | The exchange: `release`, `preview`, `program-client` or `server`. Activation ids and other per-exchange fields live here, outside the content-addressed parts. |

- The issuer splices retained canonical record and unit bytes between canonical head JSON, without
  re-encoding. A basis comes from leased memory, else from the durable client publications the
  caller names (verified against their ids once). `IssuedRecordV1` is ids, bytes, roster, unit
  module ids, and record and unit deltas built against the previous release (a preview's: its saved
  record; empty if unchanged), a unit delta only if it rebuilds the unit. Targets are never decoded.
- The server form carries the whole record, no correspondence, and every unit when the named basis
  is not held; its issuer shares unchanged units' bytes by reference and parses no unit. Hosts key
  units by issuer ids unhashed (`verify: "issuer"`; `"stored"` re-checks ids); refusals: KST_EXECUTION_UNIT_UNDECODABLE.
- **Release exchange.** `POST /__karst/interpreted/successor` with the five release headers of a
  release the gateway retains and issued to this client, body `{revision: 1, have, want}` (at most
  4096 bytes): `have` is the record the page runs or `null`, `want` the record the release manifest
  names. The answer is the message bytes, or 405, 415, 403 `project-client-refused`, 409
  `project-release-refused`, 413 `project-interpreted-too-large`, 400
  `project-interpreted-invalid`, 404 `project-interpreted-unavailable`, or 503 with KST_EXECUTION_UNIT_UNDECODABLE when
  a durable unit or record differs from its id or KST_HISTORY_INTEGRITY_FAILED when the publication lacks it (so too a preview answer's fallback).
- **Previews and program routes.** `GET /__karst/preview` and the program `open`, `open-revision`, `update` and `stream`
  routes name the running record in `x-karst-interpreted-have` (`none` when the page runs none) and answer with the
  message as their `successor` member. A route that answers with interpreted code refuses a request without the header.
  A preview answer adds `carried` (`PreviewCarriedV1`, at most 1 MiB, absent when empty): the candidate's
  `serverIdentities`, `recordRoutes`, `listRoutes`, and `serverSide`, a value no release has, when the candidate's own server answers it; and `style: {cssContentId}`, served at `/__karst/preview/style`. It adds `focus` (`PreviewFocusV1`, at most 8 KiB, left out when larger) when the candidate names one ([Source previews](#source-previews)): `{kind: "route", address, path}` or `{kind: "component", path, routes, slot?, name?, props?}` with at most 4 addresses (`slot`, `<path>#<name>`, and `name` when the module exports a top-level component and is no page or layout file: its default export, else its first exported component; `props`, `PreviewPropsV1` at most 4 KiB as JSON, only with them and no address), either with `site: {component, ids, reveal?}` (a name of at most 256 code units, 1 to 32 site ids; `reveal`, distinct members of `ids`) on a partial step; the page refuses a malformed one, or one with a member its kind does not list, as it does the answer.
- **Push** (`PUSH_INTERPRETED_SUCCESSOR_DEFAULT`, on; the gateway option `pushInterpretedSuccessor`
  overrides it). A release event carries `interpreted: {basis, want, message}`, the message against
  the previously published release's record. A page whose `have` and `want` equal the pushed pair
  installs from it without a request; any other page requests. A viewing switch and program messages
  are never pushed, and any fault leaves the event bare.
- A release whose record the page already runs needs no exchange: the page keeps its interpreted
  graph. If the release names another client image (an ESM edit beside the record), the graph's
  observation basis becomes its `{versionId, clientImageId}` once the patch commits (`adoptInterpretedReleaseV1`).
  Nor does a release the page's image cannot reach (it missed one): its record may bind a library link only the missed
  release imported, so the loader replaces the document as for any `cold` patch ([Lineage](#browser-feed-and-installation)),
  before it checks the interpreted half.
- A server host refuses a message whose `basis` is not its saved image's record with KST_SERVER_SUCCESSOR_BASIS_MISMATCH and installs
  nothing, except a stored successor that a fresh generation installs
  ([Execution](execution.md#in-place-interpreted-server-update)).

### File routes

`routing` is `{ directory, pages: "files" | "explicit" }`; both keys are required, the directory is
a canonical project directory, and it is locked in Helm. It enters `AdmissionConfigurationV1`
(`nf-core/src/execution-selection.ts`) and the revision codec (flag bit 64).

| File under the directory | Meaning | Page mode |
|---|---|---|
| `index.tsx` | `/` page | files |
| `users.tsx` and `users/index.tsx` | `/users` layout and its index child | files |
| `users/[id].tsx`, `[[id]]` | `/users/:id`, optional `:id?` | files |
| `[...rest].tsx` | catch-all `*rest` | files |
| `(group)/…` | group, stripped from the path | either |
| `api/users/[id].ts` | `/api/users/:id` HTTP methods | either |

A default export is the page; named `route` is its configuration (a plain object or
`defineFileRoute`, whose path argument is a witness); `GET`, `HEAD`, `POST`, `PUT`, `PATCH`,
`DELETE` and `OPTIONS` are HTTP entries. Only `.ts` and `.tsx` modules, and only whole-segment
bracket and group forms (`nf-core/src/project-path.ts`), are admitted.

Route owners are `NativeRouteRootOwnerV1` (`declaration`, a module-level `createRouter({ routes: [...] })` table ·
`file-routes` · `generated-root`) and sources `NativeRouteSourceV1` (`declared` · `file`). `nativeRouteProjectionV1`
(`native-route-projection.ts`) returns `{ owner, rows }` for any owner. The `generated-root` owner's one route `/*` sets
`explicitLinks`: as in stock Solid, the entry renders on every path and a plain link loads a document. Where no route
matches (a path with an empty segment included), every Router shows `nativeRouterNotFoundV1`'s page: "404", "Page
not found", "There's no page at <path> yet." with the path in a code chip, and Go home, a link to `/`, centred and styled
inline from the app's theme tokens with plain fallbacks; no route row, no diagnostic. SSR writes it only into a server-owned entry's root Frame. The image
binds each HTTP entry as `HttpEntryBindingV1` (`app-host/src/artifact.ts`): executor `esm` · `interpreter`, module,
export, version, envelope, capability imports, `commit` when immediate ([Data](data.md)). The reserved host path table
`RESERVED_HOST_PATHS_V1` (`reserved-host-paths.ts`) holds `/` (HTTP only), `/assets`, `/m`, `/health`, `/storage`,
`/_server`, `/platform`, `/__karst` and the browser-host roots and files.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_DELIVERY_PENDING | Delivery pending ([Accepted history](accepted-history.md)). |
| KST_DELIVERY_INTEGRITY_FAILED | Delivery integrity: receipt, acknowledgement, installed revision or artifact mismatch. |
| KST_ROUTER_ROOT_CONFLICT–KST_ROUTE_CONFIGURATION_INVALID, KST_HTTP_HANDLER_PROFILE_UNSUPPORTED, KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE | File routes: root conflict, root missing, pattern conflict, invalid route exports, reserved host path, unsupported HTTP pattern, invalid route config, unsupported handler profile, client import of a `server-only` module. |
| KST_SIGNAL_STATE_REINITIALIZED | Signal state initialized instead of transferred (non-blocking). |
| KST_SIGNAL_INSTALLATION_INCONSISTENT | Signal installation contradiction. |
| KST_CLIENT_REVISION_DELIVERY_REFUSED | Patch or boot delivery refused (`reload-required`, `shape`, `fetch`, `evaluate`, `dead-url`, `inapplicable`); `fetch` carries `cause`, the browser's import error text (a link error names the missing export). Boot's `evaluate` for an interpreter refusal carries its `causeCode` and `nfId` as raw data, and, when it escaped a module's initialization (`initializationSiteOf`), that module's `slot` (`path#<module-scope>`) and `statement`, the index of the top-level statement evaluating then. |
| KST_HYDRATION_FAILED | Native hydration failed. |
| KST_ACTIVATION_TRANSACTION_FAILED | Activation transaction failure. |
| KST_HTTP_METHOD_NOT_ALLOWED | Method not admitted on the served surface (405). |
| KST_RELOAD_STATE_REFUSED | Exact-reload capsule or preparation refused. |
| KST_STYLE_ACTIVATION_FAILED `cssom-apply-failure` | Adopting the release's or a preview's stylesheet on the document, or inserting a program rule into it, failed. |
| KST_ROLLBACK_STATE_REINITIALIZED | A re-created predecessor cell initialized from its authored initializer after a failed reveal. |
| KST_PIN_POLICY_INVALID, KST_PIN_SET_FULL | Pin policy refused (a member below the shape floor or outside retention is `canpin-refused`); live-pin set full. |
| KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN | Lifecycle invariant, including host loss; `candidate-failed` when a candidate host fails to start. |
| KST_SERVER_STATE_RESET / KST_SERVER_MODULE_INIT_FAILED | Interpreted server state reset at publication / in-place update reverted, or a fresh instance's module initialization threw. |
| KST_HTTP_ROUTE_NOT_FOUND–KST_HTTP_STREAM_FAILED | HTTP entries: no entry (404), body too large (413), no response (500), capability used after return, superseded by an in-place update (503), stream failed after the head. |
| KST_CONFIGURATION_INVALID `ssr-image-requires-bootstrap` | SSR turned off over an image that requires the bootstrap. |
| KST_PROMOTION_HELD / KST_PROMOTION_STATE_FAILED | Promotion held / promotion authority failed (also the delivery fallback, component `project-delivery`, for a failure without its own code). |
| KST_SSR_ACTIVATION_PENDING | SSR on, the activated release's publication carries no UI plan: its documents are served CSR. |
| KST_SSR_BOOTSTRAP_UNAVAILABLE–KST_SSR_REFUSED_AFTER_SHELL | Bootstrap: unavailable, exchange refused, deadline (30 s), retention expired (60 s), exact reload or recovery target unavailable, authored SSR failure (also a document over 8 MiB), document not accepted, reload served another release, render read, module-scope read, recovery report not recorded, refused after the shell. |
| KST_CLIENT_COMPILE_FAILED | Client compile lane failure (system), including a name the lane dropped that emitted code still references. |
| KST_UNBOUND_COMPONENT_TAG | Unbound component tag in a client declaration, including a loop-head tag that reads its own loop binding. |
| KST_UI_PLAN_INVALID / KST_ACTION_DURING_RENDER | UI plan refused / managed action during render. |
| KST_PUBLICATION_HELD `accepted-frozen-input-invalid` · `crossing-mismatch` | Frozen runtime inputs of an accepted publication are absent or corrupt (`publication-frozen.ts`); or the publication serving merged from a posted delta differs from the one built, or a promotion names a staged publication serving does not hold, or a posted preview's candidate record names a saved record serving does not hold or a unit or part in neither (`publication-crossing.ts`). |
| KST_HISTORY_TARGET_NOT_ACTIVATABLE | The selected historical application cannot run; reasons `superseded` · `artifacts-unavailable` · `runtime-incompatible` · `activation-failed`. |
| KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY–KST_UI_DELIVERY_SUPERSEDED, KST_UI_NAVIGATION_STEP_REFUSED | Region delivery: protocol refused, transition closed island operations, terminal, refused before application, protected range, slot binding, superseded past the re-issue limit; navigation step refused. |
| KST_UI_DELIVERY_PROTOCOL_REFUSED_AFTER_APPLY / KST_UI_NATIVE_WRITE_IN_ISLAND_AFTER_APPLY / KST_UI_SLOT_BINDING_MISMATCH_AFTER_APPLY | Region delivery after live application began: protocol refused, protected range, slot binding. |
| KST_ISLAND_MODULE_SCOPE_UNSUPPORTED | An island file's browser module scope holds a top-level statement or a binding no client component reads. |
| KST_CLIENT_SOURCE_MAP_PARTIAL | Authored source mapping partly unavailable (warning). |
| KST_HELD_LIBRARY_EXPORT_UNAVAILABLE | Held library export not offered. |
| KST_SSR_EVIDENCE_MALFORMED / KST_RESERVED_ATTRIBUTE | Observation table downgraded / reserved `data-tro` attribute in authored markup. |
| KST_DEPENDENCY_COMPUTED_REQUIRE–KST_DEPENDENCY_IMPORT_UNRESOLVED | Installed packages: computed `require`, Node builtin, second instance of a partition package, not locked, unresolved import (also a name the base Solid library does not export). |

## Rules

### Compilation

- The compiler emits one self-registering delta module per registering chunk slot, sorted by slot,
  and links a cold whole-root module only when the admitted UI plan serves the whole root. A
  publication is an island publication when a UI selection exists and the entry is not among its
  client declarations; it links neither a cold module nor delta modules, because a UI projection
  publishes no deltas. The UI plan links its projected island module once
  (`composeClientRevisionUiEmissionV1`), owners in path order. That module shares no scope with
  unselected declarations, so a name one of them binds that the island reads free refuses KST_CLIENT_COMPILE_FAILED.
  Every publication lists its registering slots (`registeredSlots`); its removed slots are the
  predecessor's registering slots it lacks; a UI projection's manifest publishes `removed: []`.
- An unchanged owner keeps its partition leaf; only the changed branch of the trie is rebuilt. A
  [retained carrier](preparation-and-admission.md#incremental-derivation) also keeps its generated owners and entry.
- Restart restores the compile outputs of both projections, browser and native SSR, keyed by each declaration's own
  input; the key holds the job's target, so the projections never share a key (`compile-job-restore.ts`). A restored
  whole-root browser link must reproduce the accepted cold hash. Recovery then requires the rebuilt owners to reproduce
  the accepted record's client and server artifact authority ids (the server artifact names the UI artifact, and with it
  every native SSR module, by content id); on any mismatch the restore is refused and recovery runs cold. In
  process its key adds the entry slot reads' answers (`slotReads`) and link inputs; `KARST_REUSE_ASSERT`
  compiles each kept output again to compare. Any failure of a restore attempt refuses the restore; what the attempt
  restored or produced (compile outputs, scans, rewrites, layouts, the guard's stored pieces) enters the compile store,
  process caches and retained stores only once recovery accepts it.
- The snapshot stores the chunk scans, merged-module checks and rename rewrites of the whole-root, island and SSR owner
  links, keyed by complete job input; a rewrite's key is its chunk's digest and the names allocated to it. A restore
  attempt's whole-root, delta and SSR owner links and, under the guard, the island link read them. The accepted cold
  hash covers the whole-root module and the server id covers each SSR owner module and the island module (island bytes
  name their authored map's hash). A delta link's module is in neither that hash nor the client authority id, so its
  rows are trusted as hash-checked snapshot entries (`decodeProjectAnalysisSnapshotV2`); restart serves no delta, since
  only an accepted edit's publication carries delta modules. A rewrite read from the snapshot runs no Babel. Only a
  link without source maps stores or reads a rewrite: a link with authored source maps runs Babel over the chunk's input
  map for every rename, on every link. SSR owner links never carry maps. No compared id covers restored
  `sourceMapWarnings` or the `specifiers` and `slotReads` keying the compile store; snapshot reads are
  hash-checked.
- A browser compile output's snapshot row also carries the island closure facts composition read
  from it: the chunk's `_$ref` slot references and the declaration's source facts (module-scope side
  effect, Router import, foreign specifiers). Within the restore attempt that verifies them,
  composition reads them instead of parsing; the attempt's emission ends them, accepted or not. A
  wrong fact changes what the UI artifact holds, so the server artifact id comparison refuses it.
  A fact the attempt read stays with its owner like a derived one; an unread fact is parsed if a
  later edit selects its slot.
- A restore attempt's guard (`ClientRestoreGuardV1`) skips each check whose inputs the artifact
  comparison proves equal to the accepted preparation's. The island import check reads only
  module bytes the UI artifact names by hash, so the server id comparison covers it, and it
  counts as checked only after recovery reproduced the accepted artifacts. Route
  correspondence reads the accepted normalized project and its Router tree.
- Under the guard, restart uses the accepted server artifact's stored statement and row pieces and
  route metadata instead of encoding and deriving them, and the accepted UI plan's stored owner pieces
  instead of resealing ([analysis snapshot](preparation-and-admission.md#cold-recovery-and-the-analysis-snapshot)).
- Under the guard, the emitted server artifact is encoded and hashed once against the accepted
  record's server artifact id. Equal bytes skip preview admission and layout serialization: they are
  the bytes a decode reads without admission, under the codec revision rule. Any other bytes are
  admitted as usual (a refusal throws); an attempt that used a restored value is then rejected by
  the comparison, and one that used none is a cold result. The cold rerun has no guard and no accepted id.
- Accepted history stores the served modules, the compiler claim and interpreted units; it never
  requires bytes under the compiler authority id, and restart never relinks to manufacture an image
  id. Building a publication (`prepareFinalBoundProjectPublicationV2`, `publication-store.ts`)
  refuses unless the client claim manifest's compiler execution id equals the client's and both
  plans name that image. A content hash never stands in for a missing claim.
- Signal tagging (`tagSignalOrigins`) wraps each `createSignal` and `createStore` imported from
  `solid-js` or `solid-js/store` as `_$origin(declarationSlot, "oN", call)`, with an ordinal local
  to the declaration and decided by source alone. Aliased, spread and namespace-member calls stay
  untagged. `transferable` holds only when the first argument is provably not a function and the
  call is created in the slot body.
- The fingerprint reads an explicit type argument built only from primitive keywords, literal
  types, arrays, tuples, unions and plain object literals; otherwise a self-contained literal
  initializer, widened as a mutable binding. Any other form is `null`, and `null` never transfers.
- Two files may bind one import local to different exports (`Card` from two different
  packages). Imports hoist into one header in the cold module, so the first chunk keeps the
  spelling and a later chunk's binding takes a spelling no chunk uses (`import-merge.ts`). A delta
  module holds one declaration and keeps the authored spelling.

### Components and elements at runtime

What an element head names is the roster's ([NF / IR](nf-ir.md#authored-site-roster)).

- **Element heads.** A tag whose root is bound below the module scope (every `lexical` head, and a `component` head
  bound in a component body) is read at its element's own position, each time the element is created. The site holder is
  declared first in the innermost statement list that holds the element, and its getter mints the site from the value at
  that moment (`identity-transform.ts`). A bare `switch` case is such a list; an expression-bodied arrow and a
  single-statement loop body become blocks, and a parameter default becomes `(() => { holder; return default; })()`. A
  tag in a loop head that reads the loop's own binding (`for (let Icon = Dot, node = <Icon />; …)`) refuses KST_UNBOUND_COMPONENT_TAG.
- **`Show` branches.** A `Show` site reads `children` and `fallback` where stock `Show` does, inside its own value
  memo, under the branch link `show:<site>:t` or `show:<site>:f` (`chain.ts`). A reactive read made directly by the
  branch expression therefore re-creates the open branch when it changes, as in stock Solid. A function child is
  called untracked with the narrowed value, also as in stock.
- **Library component props.** A write or delete on an installed component's props lands on its site's current props
  object, as on stock Solid; the next body's props do not carry it, and defining a property refuses.
- **Module-scope elements.** JSX outside every component (a module-scope `const header = <h1 />`, a data array's cell
  callback, a top-level helper) runs as stock Solid: the module-scope unit mints no runtime site token, site table or
  runtime path for it, and only checks each emitted element against its roster row. A tag there naming a project
  component reads that component's slot handle, so a mounted component still starts its own site chain and hot-swaps.
  A lexical head inside a component is an ordinary site with a token.
- **Component values.** A read of a project component's name that is neither a JSX tag nor a direct call
  (`{ icon: Dot }`, `props.as === Link`, `<Dynamic component={Dot} />`, `Tabs.List = TabsList`) is the slot handle
  `_$ref(slot)`, in module-scope code, in another component and in the component itself. The runtime keeps one handle
  per slot for the life of a browser execution store (`registry.ts`) and of a server renderer installation
  (`server/ui-render.ts`). Every read of one component is the same object (`===`, `includes` and map keys hold), it
  stays that object after a patch of the component, a reader or a module scope, and it renders the component's
  current body, so a table holding it follows an edit without being re-evaluated. A new store (boot, reload) or
  renderer installation has new handles. A handle mounted without a site (`<Dynamic>`, a route table) starts a root
  instance. A dynamically imported project module's component export is the same handle.
- **Members on a component.** A member assigned at module scope lands on the handle, and a member tag reads it there.
  A module statement that binds no name and names a component makes every other declaration naming that component
  read that scope first, and an edit of the statement selects those declarations with the scope. A member whose
  assignment was deleted stays on the handle until the store is replaced.
- **Module statements.** A module scope runs on its first read. A top-level statement that binds no name has no value to
  read, so the compiler gives it a load read (`ModuleScopeReadRow.load`, `_$ref(slot, "load")`): every other declaration
  of its file runs the file's scope first, and a scope runs the project files it imports for effect (`import "./setup"`,
  never CSS) before its own statements, in import order. A load read takes no value and links no reader, so an edit of a
  statement or of an imported file re-runs that scope and selects no reader; adding or removing a file's first statement
  changes every declaration's prelude and selects them all. A scope's load slots are part of its link source
  (`linkSourcesOfV1`), so a value reader of a file is selected when that file's effect imports change. A load read of a
  file with no scope code does nothing. A fresh load and a patch run the same scopes: a landed scope re-runs when
  something has read it, opens at its land when a load read asked for it before it existed (`scopeAwaited`,
  `registry.ts`), and otherwise stays unrun. A component reads its file's scope untracked, so a fixing edit of a
  statement that threw, or of a function it calls, heals by retry: after the landing the registry re-runs each slot node
  whose pass ended on a thrown read of a landed scope, or of a scope that threw reading one
  (`retryScopeFailureReaders`). The fixed statement runs once.
- **Module-scope cycles.** A module scope that is still evaluating is not entered again, as an ES
  module in an import cycle is not. When two files assign onto each other's component, the first
  scope read runs the other to its end and then finishes, so both members are set before any reader
  continues, in the browser and on the server. A reader that reaches the unfinished scope gets no
  names; taking one throws
  `ReferenceError` (`module-scope-slot.ts`), also when a function a module statement calls reads its
  own file's scope. A patch that recreates either of two scopes that read each other recreates both.
- **Emitted names.** A module scope binds each top-level name under a file-qualified spelling
  (`X$<hash>`). A class keeps its authored `name`: it is bound as `let X$<hash> = class X {…}`, and
  its own reads in its heritage and body name the inner binding `X`, which static initializers can
  read before the outer one is initialized. A function's `name` is the emitted spelling.
- **Direct calls.** `Row(props)` from another declaration runs the slot's current definition through
  `_$ref(slot, "call")`: it creates no instance, returns the result unchanged, and the expression it stands in still
  tracks what the callee's body reads. Each call is its own root instance for the callee's sites. The caller's link
  salt covers the callee's compiled code and whatever the callee links (`scopeLinkSaltsV1`, `linkSourcesOfV1`), so a
  change to the callee's emitted code, also from an edit elsewhere, selects and re-runs every caller, and an edit
  that compiles to the same code selects none. An interpreted callee is linked by its normalized content
  id. When the caller re-runs, what the callee rendered is created again and its state starts over; `<Row />` and
  `<For>` keep it. A component's call of itself keeps its own function. `new Name()` and a tagged template over a
  component are not lowered, and at module scope they refuse KST_CLIENT_COMPILE_FAILED.
- **Factory components.** A module `const` from `lazy` (`solid-js`) or `dynamic` (`@solidjs/web`) is an ordinary
  module-scope declaration and the definition of its own tag. A project file is loaded by named export,
  `lazy(() => import("./heavy"), { export: "Heavy" })`, or by a `then` that returns `{ default: module.Heavy }`. An
  `import()` names its target by path, so an edit inside the imported file leaves the importing file's module scope
  and its state alone, and the loaded exports show the edit. An edit anywhere in the importing file recreates a module
  scope that holds an `import()`, because readers link against the file's import table id. A route table's read lazy
  row (`lazyRouteRowsOfModuleV1`) is no factory component: its `lazy(...)`, inline or as the `const` the row names,
  compiles to the page's slot component, and its `import()` takes no import-table entry.
- **Import tables.** A file with an `import()` has a table (`importPlans`): each constant `import()` specifier, each
  routed value binding, and every non-exported import statement's target, `import type` included, by exact path. A
  computed `import()` loads only an exact table key, else KST_DYNAMIC_IMPORT_NOT_ADMITTED, which the installer also
  posts as a browser diagnostic with a `detail` naming the import and importer, whether or not app code catches it,
  with no page notice and no failed boot or update (`importRefused`): when the broker refuses it, once per table and
  specifier per release. An uncaught error whose text names an import already posted for the same release is not posted
  again, neither by the page's report (which still shows its notice) nor as a page event (`reportedCoded`); a
  successor's preparation that fails on an import its predecessor posted still posts its report. A statement target that re-exports a value, or
  any statement target under SSR with the ESM client, is left out; that bit is in the importer's reuse key.
- **Project namespaces.** The namespace a project `import()` resolves is a thunk the cold module installs, fixed by its
  manifest row (`projectNamespaces`: the target's path and export list, a component export naming its slot and any other
  export its emitted scope name). A patch installs none: a patch whose manifest names a row the document did not install
  takes the reload a changed library takes (`projectNamespacesInstalled`, `patch-loader.ts`; see Reload continuity). A
  patch that leaves the rows alone lands, including one that only starts to load an export the row already lists. The
  server render resolves a project `import()` through its own installation's namespaces.

### Installed packages in the browser

- `resolveImport` (`packages/dependencies/src/resolver.ts`) walks `node_modules` through real paths, following pnpm
  links; resolves `exports` and `imports` with the edge's conditions (`import`: `browser`, `solid`, `module`, `import`,
  `default`; `require`: `browser`, `require`, `default`; the Cloudflare tab Worker passes `solid`, `workerd`, `worker`);
  honours a string or object `browser` field (`false`: empty module) when the set holds `browser`; falls back to
  `browser` (likewise), `module`, `main`; and probes `.js`, `.mjs`, `.cjs`, `.json`, `.jsx`, then `/index` with the same
  extensions, so `.js` beats a sibling `.jsx`. `node:` specifiers and Node builtins fail as `builtin`.
- The same resolver serves the Rolldown partition build (`library-partition.ts`), the extension esbuild build
  (`library-extension.ts`) and the Router bundle.
- **Single instance.** A release-package file resolves to its partition root, held root or Router bundle URL. Any
  other file of the Router, a Solid package, `karst`, `drizzle-orm` or a partition-held `name@version` is refused
  (KST_DEPENDENCY_SECOND_INSTANCE). Solid core specifiers use the base library: every name of the kernel's `solid-js`, `@solidjs/web` and
  `@solidjs/signals`, a name two export from different bindings being `solid-js`'s; `solid-js/internal` re-exports
  names of `solid-js` and `@solidjs/signals` only. The release records its names (`client-library.json`
  `exports`); the extension build loads `solid-js` as a module re-exporting exactly those and each other core
  specifier as `export *` of it. An installed file's used named import of another name excludes its root as
  `unresolved-import` (KST_DEPENDENCY_IMPORT_UNRESOLVED); an unused one is dropped; a namespace member read of one is `undefined`.
- **CommonJS.** The partition excludes CommonJS. The extension admits it: a CommonJS entry gets an ESM facade exporting
  `module.exports` as default and the names `cjs-module-lexer` finds, following re-exports. The extension build defines
  `process.env.NODE_ENV` as `"production"` and `global` as `globalThis`; no other Node global is shimmed. A computed
  `require` is KST_DEPENDENCY_COMPUTED_REQUIRE, a builtin without a browser replacement KST_DEPENDENCY_NODE_BUILTIN. A refused root is excluded, and the
  diagnostic is raised only when a revision imports it. A `require` of an absent package stays a runtime `require`.
- **Extension roots:** vendored URLs; each direct non-release dependency's explicit export subpaths (no `exports`: its
  entry) and the wildcard-reached specifiers the roster imports; an unmatched or non-executable (`*.css`, unlisted)
  wildcard is an exclusion. An `import type` target outside the roster must be in the revision's extension.
- **Extension cache** (`library-partition-store.ts`): keyed by dependency identity, partition identity, base library
  hash, the sorted candidates (from a source checkout, less `karst` dependencies the partition lacks) and the imported
  wildcard-reached ones; 8 entries, newest first, in memory and, under a release, in `.karst/state/library-extensions`.
  A file `<key>.bin` holds the key line, then a partition-layout record (`library-extension-record-v3`).
- A document binds, for each of partition and extension, the first one a link it loads names (a cancelled preview's link too).
  `libraryReloadRequired` compares base, partition and extension; a different base, or a partition or extension both name differently, reloads the document, and a link naming none of one loads in place. A successor under
  the same identities only adds modules and installs in place. A dependency change, or importing or dropping a
  wildcard-reached specifier, changes the extension; importing an added package otherwise only makes the link name it. Programs admit explicit roots only (`clientLibraryIds`), whose binding identities
  every extension of a dependency state shares; each issue relinks the retained closure to the image roster's extension
  (`clientLibrariesAt`, one closure per link), and an activation serves each named revision's last one. A root it lacks
  refuses KST_CLIENT_COMPILE_FAILED (system); another failure KST_PROGRAM_SUBMISSION_BASIS_FAILED `dependency-authority-unavailable`.

### Library partition

`compileLibraryPartition` (`library-partition.ts`) builds release packages' browser modules; project packages: the extension.

- **Roots.** One root per browser-buildable specifier (entry or export subpath) of `karst`, `@lucide/solid` and
  `@solidjs/meta` (`PARTITION_PACKAGES`), each a facade re-exporting it, so no installed file is an entry. Module
  boundaries depend only on the installed graph and the root set, never on what the app imports. Solid's packages (the
  base runtime's) add no roots; `@solidjs/router` and `@solidjs/router/fs` are one fixed, eager Router bundle.
- **Lucide roots.** The wildcard export lists one root per icon file, but Lucide's modules are generated
  (`lucide-generator.ts`): an icon is `export default icon(name, data)` over one factory module keeping one component
  per name, an alias links its target's module, and `@lucide/solid` and `@lucide/solid/icons` share one barrel. The only
  built root is the internal `@lucide/solid/#host-core` (`Icon`, `LucideContext`, `LucideProvider`), which authored code
  cannot name. Extraction (`lucide-extract.ts`) fails the compile on a shape the pinned package lacks.
- **Grouping.** Rolldown runs with `strictExecutionOrder` and groups modules by root signature (grouping rule
  `rolldown-strict-execution-order-core-lazy-resolver/3`): each module runs once under its own initializer, so a chunk
  boundary never reorders initialization and linking a static chunk runs no module code. `karst/catalog` is one root
  whose static closure is one core group; its expensive implementations are `lazy` facades that become dynamic-entry
  chunks loaded on first render; `karst/helm`'s `import()` of `karst/helm/panel` is the same kind of edge.
- **Addressing.** A module's URL is `b3` of its bytes and static edges embed target URLs, so the URL names the module's
  whole static closure. Each bundled chunk begins `// library-module <name>`, so two chunks of equal text stay two
  modules with their own state. Generated Lucide modules have no header: the icon name and data in their text keep them
  distinct. Roots are named `r-<specifier>-<digest>` and held facades `h-<file>-<digest>` (`entryName`), so adding a
  root renames no other. A dynamic edge calls `lazyModuleUrl("<key>")` on the fixed lazy resolver module; the key hashes
  the target's module identities (each a file id, `name@version:path`, plus its install path only when two rendered copies share that id), never its bytes, so a lazy chunk that imports its importer makes no addressing cycle. Held facades are ordered by file id and kept names, so no install path reaches Rolldown's input order. The resolver's `register` throws when one key names two URLs, and `lazyModuleUrl` throws on an unregistered key. No import maps are used.
- **Link module** (`libraryPartitionLink`). A revision loads its libraries through one content-addressed link module per
  import roster. Its first line is the frozen per-specifier identity table (`ecosystemLibraryIdsHeader`), then the
  library binding (partition and extension identity), the preload line and the held-root name limits; its last line
  names the extension's wildcard roots, so its bytes re-derive the extension (an island selection names its revision's,
  `extensionImports`). It imports the lazy-table registration first, so a root whose initializer calls `import()` finds
  its target, and re-exports the requested roots. The issuer reads the table from the retained bytes; the browser reads
  its export from the verified namespace. Each specifier's identity covers only its own closure ([Project](project.md)
  binding identity), so an added import of another specifier leaves the others' identities unchanged.
- **Barrel imports.** The partition records a barrel table: for each root, the export names whose definition is another
  root's entry file, mapped to that root and its export name (`barrelTable`). The definition follows `export *`, `export
  { a as b } from` and `import x from` then `export { x as b }`; a star contributes a name only when all stars agree,
  and a cycle or ambiguity leaves the name unmapped. A name stays on its own root when its definition is that root's own
  file, no root's entry or a namespace, or when the target root already exports that name, or another barrel uses it,
  with another meaning. Lucide's rows come from extraction: each icon name maps to its icon root, `Icon`,
  `LucideContext` and `LucideProvider` map to the core root, and `icons` stays on the barrel. `clientInputForRevision`
  rewrites each named or default import binding to the target before the roster is computed (`barrelClientProjectV1`),
  so the entry root loads only when an unmapped name or a namespace import needs it. An interpreted host binding keeps
  the authored specifier and name and binds the target root's library id (`installedLibraryOf`); the link module exports
  that root's namespace as a frozen view that also answers each barrel name under which another root re-exports it
  (`BARREL_VIEW_SOURCE`). Barrel names are not enumerable: `import * as ns` of that root keeps its
  `Object.keys`.
- **Held roots.** For each entry file another installed package imports by bare specifier (`@floating-ui/dom` through
  the catalog), the partition has a held root: a facade exporting only the names the partition's rendered code takes
  from it. An app import of that package binds to the partition's copy, so the page keeps one instance. Held facades are
  added after the roots-only layout is fixed; the build refuses when a laid-out chunk changes membership or entry flags
  or a laid-out module renders differently (`generatePinned`). An extension maps a direct dependency whose entry is held
  to the held root. An authored import of another name, or a namespace or dynamic import of the specifier, refuses
  KST_HELD_LIBRARY_EXPORT_UNAVAILABLE (repair `remove-import`); an extension package that needs one is excluded as `partition-export`.
- **Release compilation.** A released service never runs Rolldown: the release ships its partition as
  `frozen/library-partition.bin` (`library-partition-record-v8`): one JSON index line, then raw bytes (stored modules,
  Router bundle, icon literals) by `offset` and `length`. Decoding and serving hash nothing; decode refuses inexact
  bounds, an edge to a missing module and another Lucide generator version. Generated `bytes` and decoded icon tables
  are built on first read; a compile decodes its own record and fails on any difference. A released runtime without a
  partition refuses (`shippedLibraryPartitionBytes`). A prepared source runtime keeps its partition beside its package;
  another source-checkout service compiles it in process ([Packages](project.md#packages)). Another base library refuses.
- **SSR.** Each catalog lazy facade names a `moduleUrl` (`lazyModuleDeclarations`); the server render's asset manifest
  maps it to the lazy chunk's URL, so hydration imports exactly the rendered lazy modules before claiming.

### Authored-source maps

- `delivery.authoredSourceMaps` reaches the compiler through the admission configuration. A successor whose setting
  differs from its predecessor's takes a complete client pass (`project-owner-provider.ts`, reason `source-maps`).
- With maps on, each module ends in a relative trailer `//# sourceMappingURL=./debug/p-<projectId>/b3-<hex>.map`, naming
  an external map served at `/m/debug/p-<projectId>/b3-<hex>.map`. Maps omit `sourcesContent`, `file` and `sourceRoot`;
  sources are shared immutable snapshots at `/m/debug/p-<projectId>/sources/b3-<hex>/<path>`, made once per source
  object. The gateway serves them only from a retained release's own `client-debug` files, under its role and
  `artifactDigests` checks, with immutable caching, or `private, no-store` with auth enabled; the delivery intent's
  debug artifact ids retain them through accepted history.
- Maps leave the compiler execution id unchanged; module byte hashes include the trailer.
- A source-only edit whose NF id is unchanged rebinds coordinates without a compile (`rebindClientSourceOriginsV1`).
- Missing or conflicting debug provenance, an invalid span or map or a canonical-input mismatch is a
  KST_CLIENT_SOURCE_MAP_PARTIAL warning (`fault: system`, params `{ stage, path, reason }`, reason `missing-origin` ·
  `conflicting-origin` · `canonical-mismatch` · `invalid-span` · `invalid-map`; any exception while
  binding is `invalid-map` with an empty map) and leaves those locations unmapped; admission
  continues. The warnings reach the activity stream as a `note` (component `source-maps`, level
  `warn`), not as admission diagnostics. Source, authority and integrity failures never become mapping warnings.

### Publication

- Delivery and a historical activation build the publication from the revision history loaded for them. Every other
  reader (attach, `acceptedEntitiesAt`, status, cleanup, Program styles, shape reads, restart) takes a release's
  publication or `publicationAt(history, selector)`, which builds it from accepted history in memory. The tenant deploy
  publisher builds it the same way over a read-only history open (`publicationAtReadOnly`), which holds the project
  mutation lease and so refuses while a service runs on the project. Attach and `acceptedEntitiesAt` build only the
  accepted head's: an older record no release holds refuses KST_AGENT_ATTACHMENT_REFUSED `held` (entities: null). The lifecycle resolves
  one handed in for the exact selector, else its last active one or the one that activation replaced (the retiring
  record database cleanup validates), else `publicationAt`.
- Another revision's serving contract refuses with a reset instruction, never converted.
- A build from history reads accepted history's serving-contract sidecars without a compiler run
  (`retainedProjectPublicationFromAcceptedRevision`), expanding the checkpoint and refusing missing or unreferenced
  parts. Asset bytes (`public/`, style) are the loaded asset rows. It re-derives no id or digest history checked on
  load (an interpreted data sidecar under the scheme the delivery intent names), and takes a successor's
  correspondence index and parts as history decoded them; every shape, cross-reference and byte-equality check still
  runs. It hashes only the client claim manifest's pre-accept and full ids; in the final style artifact's verifying
  decode, its CSS, the emitted asset manifest and the artifact; and the accepted server artifact's NF blob piece, once
  each. The publication keeps history's descriptor block ids and bytes, and each file read from a block keeps that
  block's descriptor. After a restart the expansion records each checkpoint part's value and file under the head's
  session and WAL epoch, so the next checkpoint encodes only changed parts.
- A delivery build reuses a text file, style index, corpus file or native data part only when it equals the newest one
  built for that key, module or value: by exact content and digest, a client module by its digest, an interpreted data
  file by its unit or record id or its exact issued array. A build from history registers each text file it reads from a
  sidecar, with those verified bytes as its piece, as its key's newest, so the next save decodes, encodes and hashes
  none of them again. The one exception is the style index a restarted epoch compiler takes from the served release
  ([Execution](execution.md#program-styles)). A build lists its files over the last publication built or read from
  history: it checks and places only the files that one lacks and encodes only the blocks a changed file falls in.

### Delivery sequence

`createFinalProjectDeliveryPortV1` (`project-delivery-adapter.ts`) delivers each accepted revision
through the stages `source-synchronizing` → `publication-pending` → `lifecycle-pending` →
`promotion-pending`, reported through the activity bus ([Project](project.md)). Deliveries and
historical selections share one serialized order per lifecycle owner
(`serializeProjectDelivery`). A folder-sourced project publishes beside its folder step and
reports synchronization `pending` until that step settles; a history-sourced project has no folder
step, so publication follows its settled `not-applicable` source step.

1. **Publication.** Build the publication from the loaded revision's serving-contract sidecars (see Publication); a save's delivery builds it from the revision its commit built, before history's write ([Accepted history](accepted-history.md#acceptance), `ProspectiveDeliveryV1`).
2. **Lifecycle.** `reconcileAccepted` sends the successor to the live host inline, then lets that history write run;
   it writes no lifecycle record before the reply, whose readiness is the proof. A cold launch waits for the write,
   writes its bootstrapping and activating records and passes its boot envelope and artifact as an owner-only payload
   file (`writePayload`, `local-process-lifecycle.ts`).
3. **Admission.** The reply must bind the selector and publication; then check, synchronously
   after every await, that the accepted head, the viewing-selection generation and the host
   activation are still current (`beforeBroadcast`).
4. **Broadcast** through the served release's `reopen`, then the `serving` activity and the caller's `serving` callback, where a project source target's save answers ([Accepted history](accepted-history.md)); after the save answers, a conversation's tool surface waits there for its render evidence, which the write's result carries as `rendered` ([Render evidence](helm.md#render-evidence)).
5. **Tail**, still in this delivery's serialized order. One attempt, in order: one lifecycle write; predecessor
   retirement; the host's activation-row acknowledgement;
   `completeDelivery` last, whose `delivered` accepted-progress event wakes a `read_history` status wait for the
   pending delivery. A restart first delivers a pending head; with none, or when that fails, it serves the newer, by
   entry sequence, of history's newest acknowledged record (`newestDeliveredSelector`) and the database's committed
   activation (one history lacks loses), built from accepted history (`restartPublication`).

- A failed step holds the delivery with a coded diagnostic (KST_PROMOTION_HELD, KST_PROMOTION_STATE_FAILED) and skips `completeDelivery`; there is
  no pending-tail journal. Both source coordinators retry the whole delivery through one scheduler
  (`createAcceptedDeliveryRetryV1`, `accepted-delivery-retry.ts`) with backoff from 5 s doubling to 30 s
  (`deliveryRetryDelay`). It arms only while the coordinator is open and active: ready, at latest, and with no agent
  writing (the folder coordinator counts only `filesystem-writer` mode, the history coordinator readiness without
  `agent-writer` mode); leaving historical or `agent-writer` mode observes the pending delivery again. A newly pending
  selector cancels the old one's retry and starts its own backoff; close clears the armed retry. A failure whose
  diagnostic marks the candidate `permanent` (host loss, a held promotion, a negative activation-row acknowledgement) is
  not retried: the scheduler records it through `permitPermanentDeliverySupersession`
  ([Accepted history](accepted-history.md)), so the next acceptance proceeds, the folder coordinator refreshes its
  binding, and status keeps the diagnostics. That selector stays held until a different one is pending; only an explicit
  retry (`retryRestoreDelivery`) or a restart delivers it again. An explicit retry of any other selector that settles
  held or fails arms the backoff.
- A successor's shape reads (`startShapeSuccessorContext`) run in the database while the host admits it: one statement (`readSuccessorCatalog`), or a transaction where the Karst tables are missing.
- For an unchanged database shape the host defers the activation row: it writes the row, in
  [Data](data.md#shape-transitions-and-cleanup)'s short transaction, after its activation reply (`deferUnchangedActivation`,
  `project-service-child.ts`) and sends a second message when the row is durable or failed (`#receiveActivationRow`). The
  service waits for that message after every reply, broadcast or not, before it sends the host another successor; a
  closed channel ends the wait as host loss. A failed row leaves the exact image running: the next delivery reuses that
  host without the database-predecessor comparison (`failedUnchangedRow`, `local-process-lifecycle.ts`), and a successor
  with the same image and selector is answered `reused`, with no new activation, drain or state reset.
- Every activation reply, broadcast or not, updates the lifecycle's in-memory host image for the next delivery. The
  last activation acknowledged on a database (a live host's row message, or a fresh boot naming no predecessor or
  itself; not a recovery or a view) is kept until another starts, its host is lost or its image stops (`#acknowledged`).
  On that database identity the next activation takes its predecessor and prior shape ordinals from it (the host checks
  both); a write with no declared renames, answers or choices reads no shape state, at a source target's admission or at the rename-question read that refuses an editor's or the invocation engine's save ([Data](data.md#data-shape)), when it keeps those declarations or only adds entities (`additionsOnlyShapeTransition`, `runtime.ts`): each declared entity is declared again with equal canonical JSON, no two target entities share a lowercased name, and none added is in the acknowledged activation's `retainedEntities`. That set is a superset of the entities retained storage may hold: empty after an activation with no predecessor, else the predecessor's set plus the entities the predecessor declared and the target does not; unknown after a restart, view or host loss until a shape read against that activation records the retained entities it read (`shapeStorageRead`; a read during which an activation attempt began records nothing). Such a transition asks no rename question and lists no misfit. A table under an added name outside the recorded shape fails the activation's DDL (`vehicle-failure`), with or without the read; a latest activation changed outside the service, which the read refuses before acceptance, fails the activation's predecessor check (`conflicting-version-activation-selector`, BUGS #1438). Either way the delivery is held and nothing is created; the existing table keeps its rows.
- **Host loss.** Process exit or a closed activation channel while a revision is activating cancels its broadcast and
  holds it (KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN `runtime-unproved`). The host is relaunched on the browser-served revision only when its recorded
  database shapes match the current database; otherwise serving is unavailable with a coded diagnostic. The interrupted
  revision is not redelivered automatically.

### Host activation and reuse

- The host process is kept across successors. A successor that changes the host-static identity (host runtime ABI,
  module executor environment ABI, installation epoch, tenant, project root, child entry, listener, storage and
  database vehicle, UI plan binding, runtime package material, token, address, database) refuses; the generation must
  strictly increase. The one exception is the database vehicle of a host launched without one: it may attach one once ([Data](data.md#database-lifecycle)), and then a successor naming its launch identity (no database) or the attached one is kept, the latter on the attached port.
- A successor whose server execution image equals that of the immediate predecessor Worker's current revision keeps
  that Worker and its module state (`reused`), provided the UI fits (at most 16 UI installs per generation) and the
  interpreted record is unchanged. Reuse follows only the immediate predecessor: A→B→A never revives a retired Worker.
  A changed image re-imports its edited server modules into that Worker when the edit allows it (`updated`, [In-place
  server module re-import](execution.md#in-place-server-module-re-import)); after A→B re-imports, A's code again
  re-imports rather than reuses. Any other changed image starts a new Worker in the same host (`created`). A change
  of a relaxed NF record, alone or with the [collection schema](execution.md#in-place-server-module-re-import),
  updates in place (`updated`); its fallbacks report KST_SERVER_STATE_RESET and a reverted update KST_SERVER_MODULE_INIT_FAILED.
- Each image has its own executor alias, database binding, write stage, transaction runner and query snapshot
  producer. Retiring an image clears them; the Worker is disposed only when no alias remains. A Worker failure drains
  admitted capability calls, rejects pending invocations and invalidates every alias it held.

### Serving and pins

- Every request is pinned once to an exact image (`#selectRequestImage`): an attempt lease's image, else the pin
  policy's bucket for the request id, else the current image at entry. The pin holds until the response, streamed body
  included, settles. Request input never selects a version.
- `ServingState` keeps the live set (current, draining, policy holds) within width W (default 4). An activation, warm
  or policy apply whose resulting set exceeds W refuses with KST_PIN_SET_FULL; activation first sheds the oldest bootstrap
  leases and the oldest images that program activations hold, and retries. An image retires when it is not current,
  has no requests and is not held.
- A pin policy (`platform/pin-policy`, operator perimeter) is admitted all-or-nothing (KST_PIN_POLICY_INVALID), published, then
  applied; a policy pin's slot must be live before traffic. Pin policy is enabled only on a host started with
  `PIN_POLICY_ENABLED=1` (`main.ts`); the project-service child never does.
- The request record carries the pin and its source (`RequestPin`: `default` · `policy`, with its ref).
- The deploy child holds each piece and asset in `HostContent` by content id, verifying inline bytes on intake and
  retaining them while a live or pending revision names the id; an id neither inline nor held refuses KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN.

### Gateway

The gateway (`project-browser-service.ts`, one route module per family in `gateway/`) serves the
browser port behind the perimeter ([Project](project.md)); past the shared checks, families claim a path in a fixed order.

- **Served release.** One owner (`served-release.ts`) holds the served and 4 recent releases, phase, hold (each `delivery-held` but one with `supersededBy`, whose record a newer one replaced, until the next delivery starts, that record's delivery progresses or a promotion) and preview. A preview awaiting its save's release reverts when admissions close or reset, and on a delivery hold only when the hold names a record other than the one it runs over (the save's own or a newer one); a hold of the served record is shown to pages but leaves the awaiting preview.
  `reopen`, refused during a port delivery, runs `beforeBroadcast` with no await after it, posts, then calls `onBroadcast`.
  One ordered port (`authoring-events.ts`) carries its updates, activity, history, attachment, program, owner, run, catalog and issued-record changes as data; a listener error is reported and fails no post. The gateway joins before any served change (later throws), from hold and shell, and keeps its own copies: each promotion's publication merged from a file-list delta (`publication-crossing.ts`) or named by a promotion after it crossed staged (`stage`: while a live host activates the successor, `reconcileAccepted`'s `whileActivating` posts it; serving merges and checks it then and serves nothing of it, so a failed activation, which promotes nothing, leaves pages on the served release), the issued records authoring's builds lease (each crossing once per id), and the shell. A `preview` update carries its candidate record with only the units and host-binding parts its saved record lacks (`PostedPreviewRecordV1`); serving takes the rest by content id from that saved record, its leased copy or else the active release's published one, read when issued. Authoring publishes no preview whose saved record is neither the active release's record nor one its retention leases (`publishApplicationPreview` answers false): the candidate is held, or, over a candidate server it applied, that server is aborted and the call's preview ends. Serving still refuses a saved record it holds neither way, or a unit or part in neither, with KST_PUBLICATION_HELD `crossing-mismatch`, reported as a listener error: the shown preview ends and pages keep the saved release.
  A refused merge keeps the old release, holds with KST_PUBLICATION_HELD and sends `servedRefused {cursor}`: authoring's served release restores the release it replaced, resets the publication codec, and its `reopen` rejects with serving's diagnostic (no `onBroadcast`), so the delivery answers and records one hold; status keeps a refused promotion's hold apart, even past its own `serving`, until the next promotion, which crosses whole. A refused stage (`servedRefused {cursor: null, staged}`) resets the publication codec, so its promotion posts its publication whole, or, if it was already sent naming the stage, is refused and held. A refused issued record holds nothing: authoring resets the record codec, and each held record's next lease crosses whole.
- **Programs.** `/__karst/program/*` checks client, release, attachments and [reach](accounts.md#program-reach) here, then
  asks authoring as data (`program-requests.ts`): an issue answers with its styles, a call with its encoded result.
- **Attachments.** The attachment coordinator posts its whole state (`AttachmentStateV1`) at creation, each succession,
  a hooks-off opening and close; the gateway reads it only so. A release or snapshot carries the posted selection, with
  its own host incarnation, only at that selection's base; a snapshot is `attachmentsPending` while a hooks-on
  coordinator has not fully checked its base; each posted selection is broadcast at the active release's position. A
  snapshot's check (`checkAttachments`) is a request answered after its post; only `attachments=settled` waits.
- **One listener.** The browser port has one listener, and no route on it is limited to loopback callers. With `--host`
  and auth disabled every route answers any network caller without Karst authentication
  ([Project](project.md#endpoints)). A gateway with an advertised preview origin (the browser runtime's
  `KARST_BROWSER_PREVIEW_ORIGIN`) keeps the closed loopback `Host` set plus that origin's host, whatever its bind
  address.
- **Auth.** With auth enabled, `/__karst/sign-in` and `/__karst/auth/*` answer in every phase and identity routes
  state the user to the host, the [route table](accounts.md#gate) holds Helm and control routes for a role, a program route answers absent past a caller's [reach](accounts.md#program-reach) and the feed names a program only to who may reach it, a mount refuses another user's delivery request (KST_PAGE_USER_CHANGED) and the page reloads, a route that ends sessions or changes a role closes their [live views](accounts.md#live-views), and `handle` always removes a client's `x-karst-user`, refusing browsers the host's binding-close route too ([Accounts: Main path](accounts.md#main-path)).
- **Public environment.** The record holds its host child's `PUBLIC_` environment (its launch's, then each applied [environment change](project.md#environment-changes)'s), read at reservation (omitted
  if the child was gone), sent as `bootstrap.publicEnvironment` and on its release events and snapshots (`{}` if empty). An environment change's promotion of the served record carries the changed values under the next cursor. Beside it the record holds the child's `serverSide` for its last activation of the record's publication (the successor reply's, or the one an environment apply renewed; omitted after a launch until an apply, or once the child activated another), sent as `serverSide` on the same three; the page hands it to boot (`ClientRevisionBootPorts.serverSide`). An apply that renewed it promotes the served record again as a `PUBLIC_` change does; a page running that release takes the event's value as a switch with no update (`followServerSide`, then the library's `followClientServerSide`): its queries with no live binding read once unless the value is known and equal to the one they were read under, and nothing reloads, reinstalls or re-runs. An open agent preview carrying its own value keeps it current until its end makes the new saved one current. An island document takes it through its revision handle (`followServerSide`); an island holds no server-side value, so that switch always reads.
- **Document.** A GET page navigation carrying a reload-target cookie gets that target's exact document (unless a UI
  recovery or handoff bound the reservation to another URL), or a coded 410 refusal page when the target is missing or
  ended; no other release is substituted. That document is an SSR attempt when `delivery.ssr` is on and the target's
  publication carries a UI plan, else exact-image CSR. Otherwise a GET gets an SSR attempt when `delivery.ssr` is on,
  the gateway is active and the active release's publication carries a UI plan (`publicationHasUiPlan`: its accepted
  server artifact has a `uiArtifact`). Any other document, HEAD included, is the shell; never `initial-html`.
  A document whose selected record carries `emptyPage` marks the dock's host `data-helm-dock-empty-page` ([Helm:
  Dock](helm.md#dock)). The promotion sets it while the project is an untouched `empty` starter (`untouchedStarter`,
  [Helm](helm.md#browser-routes)); a fresh opening's first promotion runs before the history binds, so there the
  recorded starter alone decides, and a later start's recovery promotion is never marked. A document with no selected
  record (before the first promotion) is marked when the gateway's `startsEmpty` holds: serving read, as it started
  natively, that the project records the `empty` starter and holds no `history.sqlite` yet (`unopenedStarter`); the
  first promotion clears it.
- **Clients.** Each served document is a client (`ProjectBrowserClientIdV1`). A client with no open feed for the client
  grace (`clientGraceMs`, default 10 minutes; `PROJECT_BROWSER_CLIENT_GRACE_MS`, `gateway/feed-subscribers.ts`)
  ends: its clock starts when its document is served, restarts at every feed request it sends, whatever the answer
  (a 503 hold or activation included), and whenever its last open feed closes, and stops while any of its feeds is
  open. So a document that never connects ends too, and a page that keeps reconnecting never does. A carrier is not a
  feed. Ending settles its UI delivery and retires its mount on the host, releases its program activations
  (`releaseClient`), ends its Helm conversation stream (`ProjectHelmPort.releaseClient`), and drops it from the client
  table and the carrier record; a step that throws skips no other. Its later requests answer 403
  `project-client-refused`, and the page reloads, as after a reset, which ends every client the same way; a feed
  or conversation request whose client ended while its route awaited the identity or the Helm port answers so too,
  and opens no stream. Once the service
  closes (`gateway.close()`, after the listener) no client ends.
- **Published files** are served only with a servable role (`client-module`, `client-data`, `client-manifest`,
  `client-debug`, `browser-asset`) and only when the release's `artifactDigests` name them. Content-addressed files
  are served with immutable caching from the primary release (a live attempt's, or the active one in phase `active`),
  any live release and, while there is a primary release, the 4 recent releases (`RECENT_RELEASES`); a page that
  takes a release's event after a later promotion still installs it in order while that release is among the 4. Stable
  paths only from the primary release with `no-store`.
  `client-revision.json` requires the exact release headers (otherwise 409). A `public/` file is served with its
  [project asset](project.md#source-modes) media type.
- **Server functions** require the browser-client header (otherwise 403) and the exact release
  headers (otherwise 409); `authorization` is stripped. Storage uses the active release. A page's application request to the active release's host (not an island document's older record) whose host refuses the connection (nothing was sent, as while a lost host relaunches at its port) waits up to 30 s for the next admission change and is routed once more, else 503 `project-application-unavailable`; no other forward failure is resent. While delivery is held with KST_AUTHORING_STOPPED or KST_AUTHORING_STOPPED_NOT_RESTARTED (authoring stopped; [Service interface](project.md#service-interface)) no host binds again: a failed forward, and a waiting one when the hold arrives, answers a format-8 503 at once: the hold's code with correlation state `refused` for a refused connection (unless it is a resolve), else KST_AUTHORING_OUTCOME_UNKNOWN (outcome unknown) with `unknown`.
- **HTTP entries** are forwarded only while the gateway phase is `active`, for a path outside the reserved host paths
  whose active-release method table matches; for GET and HEAD a public asset at the path wins over an entry. A request
  without Karst client headers uses the promoted release. A project without SSR answers a GET or HEAD accepting
  `text/html` at a handler path with the document, as it does a host-marked GET fall-through, and a page navigation to a
  path whose entries serve only other methods also gets the document. A gateway without an application forwarder answers
  503 `project-application-unavailable`. With a published method table (`http-entries`), every other path no published
  file serves is forwarded too, for the host's coded 404.
- **Forwarded headers** (`forwardHttpEntry`). Both ways the gateway strips hop-by-hop headers (those `Connection` names,
  `connection`, `keep-alive`, `te`, `trailer`, `transfer-encoding`, `upgrade`, `proxy-authenticate`,
  `proxy-authorization`) and `content-length`, except on a HEAD response. On the request it also strips `host`, every
  `x-karst-*`, `Forwarded` and `X-Forwarded-*` header; keeps `authorization`, `cookie` (less the login cookies) and
  `x-api-key`; rewrites a present `Origin` to the host's internal origin and a same-origin `Referer` onto it (another
  `Referer` passes unchanged); and sends the public origin as `x-karst-public-origin` with
  `x-karst-public-origin-credential`, the hex `HMAC-SHA256(hostToken, "http-entry-public-origin-v1\0" + origin)`.
  Redirects are not followed. The host rewrites `host`, `origin` and a same-origin `referer` back to the public origin
  for the handler, and drops `x-karst-*` names from the handler's response.
- **Request bodies.** A method-table path's or server-function call's (`/_server/<id>`) body is cut one byte past the
  host's 8 MiB limit and forwarded, so the host refuses it coded (KST_HTTP_BODY_TOO_LARGE, KST_REQUEST_BODY_TOO_LARGE). A stream mux control batch is
  capped at 64 KiB; other bodies, except Helm commands and storage uploads, at 32 KiB (413).
- **Late ports.** The browser port serves before the open binds Helm, the author routes and programs. Until `portsWired`
  (at the control binding, or first in a failed open) their routes wait and earlier feeds end.
- **Feed.** A `Last-Event-ID` must be a cursor issued to that client, otherwise 409. Replay comes from the gateway's
  in-memory window of 4 recent releases. Another epoch or a cursor below the window resynchronizes: the current release
  is sent with `reload: "document"` and the page reloads. A replay containing a record that carries a selection is
  sent the same way. Each broadcast emits `browser-release-broadcast`.
- **Stream mux** (`gateway/stream-mux.ts`; frames, strict codec and bounds in `stream-mux-protocol.ts`, which names no
  carrier). A tab's three long-lived requests run as virtual streams inside one carrier. `GET /__karst/mux` answers SSE, one frame per single-`data:` event: first `hello` (version 1, a random 32-hex session id), then a `:` heartbeat every 15 s; a new carrier for a client id ends the previous one and every stream it held. `POST /__karst/mux/control` carries `{mux, frames}`, at most 256 `open` (a client-chosen id, method, path, headers, optional body) or `close` frames; the batch is checked whole, then applied, and 204 does not wait for inner heads. It is 409 `mux-session-gone` when `mux` is not the client's current session, and 400 `mux-batch-invalid` when the batch does not decode, an open id is not above the session's last, or a close names an id not yet opened. Either route is 405 for another method and 403 `project-client-refused` without a valid client id.
  Only `GET /__karst/project/events`, `GET /__karst/conversations/events` and `POST /_server/query-refresh` open, compared exactly on the raw path string; any other is a lone `close` with `mux-path-refused`. The inner request resolves against the control request's URL and runs through `handle` with its socket, so Origin, auth, gate, client and release checks run on the inner path. Per stream the gateway sends `open` (status, headers less hop-by-hop and `content-length`), `data` pieces of at most 64 Ki UTF-16 units that never split a surrogate pair, and `close`, or a lone `close` with a code. A rejecting `handle` gives a 500 head with `project-browser-failed`; `Response.error()` or a body error closes with `mux-inner-failed`, invalid UTF-8 with `mux-body-not-utf8`, and an inner `set-cookie` with `mux-set-cookie`, since the carrier's head is already sent.
  Each inner request has its own abort signal: a `close` from the page or the carrier's end aborts it and cancels its body, and nothing more is sent for it. The carrier's queue has a 1 MiB high-water mark and a pump reads its next inner chunk only below it, so a stalled browser stalls inner reads. A carrier ends when its request aborts or its body is cancelled; closing the server aborts each carrier, and there is no other shutdown path.
  The page's mux (`stream-mux.ts`) serves only those three routes on its own origin, with no query string or hash, and resolves each `fetch` on its `open` head with a synthetic `Response`. It keeps one control POST in flight and batches frames queued meanwhile within the bounds; an open frame alone over 64 KiB rejects only its own `fetch` (`mux-open-oversize`). A malformed or unexpected frame, 45 s without a byte, the carrier's end, or a control answer other than 204, a network error or 15 s without one (judged for the session it was sent for) ends the carrier: every open body errors and every pending `fetch` rejects with `stream mux ended`. A carrier answering other than 200 hands each pending `fetch` its own copy of that answer, so each owner's refusal handling runs; a first frame that is not this version's `hello` reloads the document. The next `fetch` opens a new carrier, after 250 ms doubling to 4 s while carriers fail before `hello`. The mux resumes no stream; each owner reconnects with its own cursor and backoff.
- **Shell identity.** One digest names the shell asset manifest (UI stylesheet included) and the Helm panel modules.
  A served document carries it in a `<meta name="host-project-shell">`; every feed answer to a known client carries the
  current identity in `x-karst-project-shell`; a shell swap (`replaceShellAssets`) posts the shell's bytes only for a new
  identity, and the gateway rebuilds it and pushes a `shell` event to every open stream, whose id repeats the stream's
  release position and is never a resume cursor. Replaced shell bytes stay readable for the gateway's lifetime.
- **Shell font.** The shell stylesheet, which every project document links, declares the DM Sans faces the catalog
  theme's `--font-sans` names (`@font-face`, latin and latin-ext variable woff2, upright), served as `font` shell assets
  (`font/woff2` with no charset), so their URLs do not change with an accepted revision. The document head preloads the
  latin face (`<link rel="preload" as="font" type="font/woff2" crossorigin>`) after the stylesheet link.

### Browser feed and installation

- The browser opens the feed through the transport's stream fetch (`streamFetch`, by default the tab's
  [stream mux](#gateway)) and reads it with a bounded parser (`readClosedSse`: exactly `id`, `event` and `data` per
  event). The resume cursor advances only when a release is `installed`; shell, selection, preview, hold and program
  events never become it. A feed error, the carrier's end included, takes one snapshot and keeps reconnecting after 250 ms
  doubling to 4 s. A 403 `project-client-refused` reloads the document. While delivery is held with KST_AUTHORING_STOPPED or KST_AUTHORING_STOPPED_NOT_RESTARTED (authoring stopped; [Service interface](project.md#service-interface)), every open event stream gets the hold as a `hold` event (data the `boot-held` body, id the stream's release position) and stays open, since only a restarted service lifts it; a stream opened later answers it (503 `boot-held`). So an open page keeps its release and shows the coded hold at once, though `karst start` closes the gateway for the restart before a reconnect could read it. Any other hold ends the streams while no release is served, so their pages reconnect and read it. The `boot-held` body (`ProjectBrowserBootHoldV1`, `revision` 2) names its stage and diagnostic; a start hold's adds, under `causes`, up to 7 coded rows beneath it, dropping rows from the end, then the diagnostic's repair params, until the body fits 16 KB ([Project](project.md#service-lifecycle)). The shell hands the diagnostic and its causes to Helm (`publishHeldStart`) and clears them when the feed opens. The failure document's feed ignores `hold` events. A coded hold (an open's 503 answer or a `hold` event) shows in the page's notice beside the release it keeps until the feed opens again or such a 403 does not reload. An open that reaches no gateway (its fetch fails, or a 5xx carries neither a hold nor `x-karst-project-shell`, as the browser runtime's service worker answers while no guest server listens) shows that the service is not answering, with no cause, since the page cannot tell a stop from a restart: after a known hold's text, since the gateway that held may not return (a failed restart, a stop), else covering any notice but a terminal refusal. The next open that reaches the gateway removes it and restores what it covered.
- **First delivery mark** (`markFirstDelivery`). A browser editor sets `data-project-delivery` once: `installed` (active, mounted), `refused` (`held`/`blocked`/`terminal`/`patch-stopped`, a bootstrap or start failure) or `held` (user-fault boot hold). The shell's bridge and Helm read it.
- **Render report** (`renderReport`, `project-browser-client.ts`). A document whose last client-state answer carried `report: true` posts at most one per cursor, none for a re-delivered one: `held` after its `held` post, and at a `reload: "document"` hold in a document that cannot reload; none from a document replaced to install the release (its preparation started the reload, or the update guard stopped its in-place reveal, KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE, and the loader queued an exact reload), which posts `reloading`, no diagnostic for the stop, and marks the tab's reload carry, so the replacement's first `installed` report names it as `reloadedFrom`; one still running 15 s later (`PROJECT_RELOAD_SETTLE_MS`) posts `held` and reports it; `installed` one task after no server call is in flight, or 1,500 ms after the gateway's answer to its `installed` post. A call counts at the invocation port until its decoded answer is handed back, so a failure the page posts in reply to it is in the report. The report carries the diagnostics posted since that install began (the last 8, free text cut at 240 characters); to fit 4 KiB the diagnostics get room first, the oldest dropped while they alone do not fit (down to one), and the module list is cut to what remains.
- A document with an issued release (`ssr` or `csr-exact` selection) installs that release at its
  cursor first; the feed resumes strictly after it. An island release installs through
  `prepareUiIslandRelease`; others patch an installed release, else boot cold or adopt the SSR root. An active or resyncing document without a mounted UI plan given its running release (equal project, version, publication, and revision, stylesheet and style index assets) under a newer cursor (a relaunched host's rebind, a restarted browser service settling its recovered record again, or an environment change's promotion) prepares nothing: it admits the delivery's public environment (next item), reports `installed` at that cursor and reverts its preview.
- **Public environment** (`admitEnvironment`, `project-browser-client.ts`; `installPublicEnvironment`,
  `project-bootstrap.ts`). Before a release's first module import, and at each delivery of the release it runs, the page
  admits the values the delivery carried: known values are installed as the frozen object compiled client code reads as
  `import.meta.env`. Values other than those a release already ran under are `replaced`. On the running release the page then follows in place (`refreshClientEnvironment`, `image/boot.ts`) when its manifest carries `environmentFollowsInPlace` ([Client manifests](#client-manifests)): it reverts its preview (reason `reverted`; a local candidate ends `environment`), refreshes the application instance and then each program mount with the `import.meta.env` row changed ([State-preserving client update](execution.md#state-preserving-client-update)), and commits all or none. Without the fact, on a refusal (a live program attachment refuses), a throwing commit or any other release, the replaced object is installed again and the document reloads
  (`public-environment-changed`) or, without a reload or when it is refused, holds the release (`held`), as unknown
  values do. A release delivered with `reload: "document"` skips the check.
- **Stylesheet.** Preparing a release reads its stylesheet into a constructed `CSSStyleSheet`, which the commit that
  lands the release adopts on the document (`adoptedStyleSheets`, `beginProjectDocumentStyleActivation`,
  `project-document-host.ts`). A whole-root patch naming the installed release's stylesheet and style index reads and writes no sheet: it
  keeps the adopted one and its program rules, whose later style requests name the installed release. A UI successor must carry its predecessor's stylesheet and keeps the adopted sheet,
  except that a page with program styles whose style index changed builds a new sheet from the same bytes and prepares
  its program rules. A failed adoption restores the predecessor sheets and refuses KST_STYLE_ACTIVATION_FAILED `cssom-apply-failure`. A [preview's](#source-previews) adoption never commits; a release's commit rolls it back before its own.
  The document's `data-release-stylesheet` link goes when the first installation's sheet is adopted: an SSR root's
  adoption commit, or a client-rendered document's first cold commit into the live document (`replacesStylesheet`). A
  client-rendered document removes it too when it reaches a phase other than `waiting` or `installing` with nothing
  mounted, so a page without an application carries no release styles, and while `waiting` when its feed reaches no
  service or 10 s after the document started (`RELEASE_WAIT_DEADLINE_MS`), so a service that answers but never
  delivers the release leaves the standalone Helm shown ([Helm](helm.md#standalone-panel)).
- Installation is prepare then commit (`prepareClientPatchHandle`, `client-installation.ts`). The
  manifest is admitted once by the adapter. A `refused` or `failed` patch stops that successor: the
  browser reports `held` and does not retry it; a later release installs normally.
- **Fence** (`elementProjectDocumentFence`): the mount is `inert` in a cold, held or resyncing document and from a
  commit's first await through the gateway's confirmation. An active or patch-stopped document stays open while it
  prepares, through a commit that returns in its task (input runs between tasks) and while the gateway confirms it.
- **Lineage** (`patch-loader.ts`): a patch applies when its predecessor is the installed image, or as a covering retry
  of the recorded `failedSuccessorId` whose deltas, removals and interpreted successor cover every failed slot (run with every origin reset as
  `retained-chain-reset`). A retry of an image the page never installed is `ignore` (KST_CLIENT_REVISION_DELIVERY_REFUSED `inapplicable`). Every
  other patch, such as one after a release the page missed, is `cold`: the page requests an exact replacement ([Reload
  continuity](#reload-continuity)). `RevisionManifest.projectId` moves on every accept, so it never marks a patch
  foreign; the feed carries only the document's own project.
- **Same execution.** A direct successor with the installed compiler execution id, no failed successor or slots and no
  removals imports no delta; it advances image, slot hashes and signal plan, and at commit installs the successor's
  server identity table and reloads the Router queries whose source reference changed. A `"use server"` body edit in a
  compiled root without interpreted records is such a successor.
- A module-scope native Router query's id names its declaration, not its module, so a declaration moved to another file
  (a page moved into its folder as `index`) keeps it; a component-scoped query's id includes its module path. A successor binds the moved query in its new owner slot when the predecessor's
  owner slot is one the successor removes or re-lands (`beginNativeRouterQueryBindings`); a query bound in a slot the
  successor keeps refuses KST_QUERY_CAPABILITY_INVALID `native-query-correlation-mismatch`.
- In a reveal's drain and its rollback drain, a read of a written or added module scope first recomputes that scope
  (`Registry.pullScopes`), as ESM evaluates imports before importers, so landing order does not matter. An added scope a
  load read awaits runs once the drain committed, unless a successor read it first, so it reads the successors.
  A recomputed scope's Solid context (`createContext`) takes the id of the context its previous record held under the
  same binding, a `let` or `var` read through its accessor (`keepContextIdentities`), so a provider mounted from the
  previous record still serves a consumer that reads the new record, and the reverse. A new context keeps its own id
  when the previous record held the context it replaces under two bindings, or already held the new context. It also
  keeps it when the new record still holds the replaced context, or when its bindings replace two different contexts.
- An imported component a body places at a site (a context provider among them) keeps its instance while the body's
  re-runs place it at the same site. A re-run that places it at another site (a body edit renumbered its sites) mounts
  a new instance, and the children it passes through mount again under it at their own chains. The previous instance,
  which that re-run's commit releases, is displaced (`displaced`, `stable-host.ts`: an owner above it, across retained
  roots, is retired): the new one may claim its hosts and route levels (`supersede`). A displaced slot node whose host
  or route level a live instance holds keeps its output instead of running (`superseded`); run, it would claim them
  back. A displaced one nothing replaced runs: a retired frame is also the previous view Solid keeps shown while a
  newer pass is pending, and a patch re-runs what it shows.
- A context provider (`createContext`'s component) keeps its instance at its site only while the body's re-runs pass
  it the same `value`. Solid's provider and its consumers read the value once, so a kept provider would go on serving
  the previous run's value, whose memos that run's disposal froze. A re-run that passes another value (`Object.is`)
  mounts a new provider, and the children it passes mount again under it (`providedValue`, `child-owner.ts`). Each
  claim reads `value` once and the provider is served that read, so a getter `value` runs once per claim. An installed
  reveal reports each such remount as a non-blocking KST_CLIENT_STATE_RESET row `{declaration, primitive:
  "context-provider", index, derived: false, site}`, `index` counting the declaration's remounted providers in that
  reveal; a failed reveal and its rollback report none.
- A patch's commit makes the successor's server identity table and managed-query server side current before the
  reveal. A failed reveal restores the predecessor's before any predecessor body runs again
  (`ClientRevealParticipant.revert`), so a restored read finds the query or callable the successor dropped. A successor
  body that still runs before the restore (a fresh node of a rewritten slot) reads the predecessor's table. A refusal it
  raises before the rollback drain is one more error of the failed reveal, which reports its first; one raised in the
  rollback drain is a rollback error (`rollbackDrainErrors`): one whose message differs from the reveal error's tears the
  rollback, reported as `phase: "rollback"`.
- A genuine reveal failure runs the transaction's last-good restore, records `failedSuccessorId` and
  the failed slots, and returns `failed` with recovery always `halted` `restoration-not-built`
  (managed restoration is not built) and an empty `remaining` list. Its KST_ACTIVATION_TRANSACTION_FAILED carries the throwing `slot` and a
  `detail` of at most 240 characters. No reload or retry follows.
- That `detail`, and a failed interpreted update's KST_APP_CLIENT_UPDATE_FAILED `detail`, name the thrown value
  (`failureDetail`): a managed read's failure, a plain object, by its `code: message`; an `Error` as `name: message`;
  anything else by its string form.
- Any report fails a boot, but a CSR cold boot keeps a report an automatic component boundary marks
  `contained` (a marker not sent), and its fallback.

### Runtime signal continuity

- The installed `solid-js` runtime owns every primitive: pairs, stores, memos, effects, owners, scheduling, cleanup and
  disposal. Emitted modules call it directly, and `_$origin` returns the pair Solid created unchanged
  (`createSignalOriginPort`, `signal-origin.ts`). A re-run or remounted body creates fresh primitive state; only a
  `createSignal` or `createStore` value that passes the rules below is written into the fresh pair before its first
  read, without notification (`seedUnobservedSignal`, `seedUnobservedStore`), and the authored initializer still runs.
  Memos, effects and every other primitive start over.
- The project service decides the static half: `preserved` requires a continuous declaration chain
  ([NF IR](nf-ir.md#declaration-correspondence)), equal declaration kinds, exactly one tagged
  origin per side and equal non-null fingerprints; every other case names its reset reason.
- The client decides the dynamic half at `_$origin`, before the pair's first read. It translates the captured
  predecessor chain through the single longest matching prefix among `applicationPlan.renames` and `signalPlan.moves` (a
  retirement drops the source), and joins on the root instance key plus `(predecessor slot, predecessor origin,
  translated chain)`. A value transfers only with exactly one live source, a `transferable` origin and every chain link
  single-shot (`body`, or `passed-children` with single-shot receivers; a `for` link also needs a distinct native row
  occurrence; an `index` link never is).
- **Native `For` rows** (`nativeFor`, `native-list.ts`). Solid owns `For` reconciliation; the adapter calls no authored
  key selector, getter or proxy trap that Solid does not call itself. Each native row lifetime gets its own opaque
  occurrence token in its `for` link, so `[a, a]` gives two distinct links. A predecessor list is reused only within the
  synchronous installation attempt (`beginNativeListAttempt`), and only when the signal plan has a move whose `from` is
  exactly that list's `for` path (no move, also for an unchanged path, retains nothing), when every link of the
  successor list's chain, its `for` link included, is single-shot, when exactly one predecessor list maps to the
  translated address at attempt entry, when the row component binding is the same, and when `keyed` is the same value
  or, on both sides, a literal single-parameter property projection with the same path (`forRetentionDescriptor`).
  Changed options, a changed mapper arity (the index parameter added or removed) or an active fallback remount the list.
- An ambiguous or unproved group initializes normally from its first read. A second claimant of an
  already transferred group initializes normally and reports KST_SIGNAL_INSTALLATION_INCONSISTENT `single-shot-contradicted`
  without blocking; a reset or KST_SIGNAL_INSTALLATION_INCONSISTENT never blocks an update. A forward seed refused
  because the endpoint was read, written or is not a fresh plain root is an `endpoint-binding` contradiction: it fails
  the successor and last-good is restored. A store seed refused for shape (an array against an object, or prototypes
  that differ where either is neither null nor `Object.prototype`) resets as `state-incompatible`
  and the update lands. A plain object takes the backing's prototype, so a null-prototype root transfers.
- Capture, seeding and publication are one synchronous commit; the capture is dropped after it
  (`close`), so a pair created by a later mount initializes from its initializer.
- Store captures beyond 5000 keys reset as `capture-budget-exceeded`; a function never transfers.
- Client preparation refuses, before mutation, a duplicate `(declarationSlot, originId)`, a `preserved` reference absent
  from the installed plan, and a link for a site the slot's site table lacks (KST_SIGNAL_INSTALLATION_INCONSISTENT `origin-inventory`, `key-plan`).
  A seed refused during reveal for its endpoint is KST_SIGNAL_INSTALLATION_INCONSISTENT `endpoint-binding` and halts
  the reveal.
- KST_SIGNAL_STATE_REINITIALIZED is emitted after install only when resets exist; it never refuses, holds or delays.
- After a failed reveal, native rollback capture seeds each re-created predecessor cell from its own
  pre-attempt value once the last-good bodies are restored; a cell it cannot restore initializes
  from its authored initializer and is reported in KST_ROLLBACK_STATE_REINITIALIZED.

### Reload continuity

- The browser reloads the document when the library binding or tracking configuration conflicts (KST_CLIENT_REVISION_DELIVERY_REFUSED
  `reload-required`), the manifest's project namespaces are not installed, the reload policy selects it, the patch
  recreates or removes a class scope, or the patch's disposition is cold. The manifest lists the module scopes that
  declare a class (`PatchManifest.classScopes`). A patch reloads when a delta it selects or a slot it removes is
  a class scope of the installed image or of the successor, whether or not the class text changed: a scope is
  recreated by an edit to its file or to any scope it reads, directly or through other scopes (`scopeLinkSaltsV1`),
  and replacing or deleting the class, or deleting its file, discards it. The broker's disposition is then
  `exact-reload` before any cost comparison. A scope body runs untracked, so a signal it reads never re-runs it outside
  a patch. A page without an exact-reload port cannot reload; it refuses (KST_CLIENT_REVISION_DELIVERY_REFUSED
  `reload-required`, or `inapplicable` for a cold patch) and keeps its image. A levelled document whose promotion has no route chain reloads
  plainly.
- An exact reload writes an identity-only capsule (`ReloadStateCapsule`: reload scope (the origin),
  predecessor image, policy `client-executor.reload-carry.v2-native`, lineage) to sessionStorage
  (`project-exact-reload.ts`) and carries no signal or store value. Preparation refuses an occupied
  slot, refused storage or a mismatch (KST_RELOAD_STATE_REFUSED); a document missing an intermediate release reloads
  plainly (KST_CLIENT_REVISION_DELIVERY_REFUSED `inapplicable`). A target the host refuses `selection-moved` or
  `missing` was superseded by a later release: preparation answers `superseded`, nothing is reported, and the loader's
  reload stamp stops naming that release as its failed successor (`supersededSuccessorId`), so the later release
  reloads plainly when it does not follow the installed image, and a covering retry still applies in place. Boot displaces the record before using it and drops it on commit,
  so a failed boot, another release (KST_RELOAD_RELEASE_MISMATCH) or a mismatch (KST_RELOAD_STATE_REFUSED) never holds the slot.
- A document whose shell identity differs from the current one (header or `shell` event) reloads
  exactly (`project-browser-protocol.ts`).
- A viewing switch or a feed resync (`reload: "document"`) reloads plainly, preserving only Helm
  composer drafts and panels (`createPreservedProjectReload`); the application starts fresh.

### Server rendering

- With `delivery.ssr` off no UI artifact is produced and every document is the CSR shell. With it
  on, an active release whose publication carries no UI plan (`publicationHasUiPlan`, the test
  that chooses its documents) serves CSR, and each activation of such a release emits KST_SSR_ACTIVATION_PENDING
  (activity `ssr-pending-activation`; never per request). A start with SSR off over the selected
  image (the served one, else the latest accepted) whose plan has no client entry refuses
  (KST_CONFIGURATION_INVALID `ssr-image-requires-bootstrap`).
- **Attempts.** For an SSR document the gateway issues an attempt (`pba1_`,
  `ProjectBootstrapLifetimes`, `project-bootstrap-lifetime.ts`) bound to the browser client, the
  active release and its promotion cursor, and opens it on that release's host. A URL the entry
  Router does not match answers `csr` (the shell document; the attempt retains nothing) under a
  client entry; else the root Frame renders the entry, route null, with the default page (200).
- **Placement** (`prepareUiPlacementV1`): a site is placed on the client for browser globals, client
  state, context, opaque calls (a render-time call the analysis cannot follow, including through an
  unresolved `const`), events or refs, unresolved components, repeated owners, shared inputs and
  client parents or values. Only an established browser global sets `client-only`. Components of
  modules only HTTP handlers reach are not placed. When a leaf route body must hydrate outside a
  levelled chain, every server component becomes a client one (`client-route`).
- **Module-scope JSX.** No declaration owns a module-scope element, so none can own a
  server-to-client crossing for a component it names or hydrate an event handler or `ref` on it.
  Placement marks a module that holds a module-scope element with a `component` or `lexical` head
  (`unresolved-component`) or with an event handler or `ref` (`event-or-ref`), and places on the
  client, with its subtree, every component whose render analysis read a marked module: its own
  module and every project module it imports, directly or through others. Module-scope JSX with
  neither mark leaves its readers server-owned.
- **Component values and calls.** Every component a client component reads as a value or calls directly is placed on the
  client (`client-value`; `componentValueReach`, `ui-placement-projection.ts`): from the reader's own body (`const Icon
  = Dot`, `Dot(props)`) or from a module scope the reader reads a name of, directly or through other scopes. No crossing
  is made; the component is part of the reader's island. A module scope is read as one record, so a client component
  that reads one name of a file's scope places every component any module statement of that file names. A component
  imported under its own name is read by its slot alone and reads no scope. A server component's value read places
  nothing. An island whose browser code holds a project `import()` refuses KST_UI_PLAN_INVALID `browser-closure.project-namespace`;
  so does island browser code with a dynamic `import()` in a file that also holds a server-owned component
  (`browser-closure.mixed-dynamic-import`). A selected module-scope chunk with a binding no selected client declaration
  reads (`unused-scope-binding`), or with a top-level statement (`scope-side-effect`), refuses KST_ISLAND_MODULE_SCOPE_UNSUPPORTED
  (`ui-server-revision.ts`). A client component's load read selects its file's scope and the scopes of files it imports
  for effect that hold a statement or an effect import of their own, so a statement in any of them refuses here. A load
  read of a file with declarations alone selects nothing and is admitted: the browser does not run its initializers
  until a value read selects the scope. A server-owned component's file runs its statements on the server only.
- **Sealing** (`sealEmittedUiPlanV1`) joins placement with the compiler's browser and server
  emissions and reuses unchanged owner pieces. `bindUiPlanV1` requires the plan digest, native data,
  module digests, route and read rosters to match the image. A browser closure that names a
  server-placed slot, such as a component value placement missed, refuses (KST_UI_PLAN_INVALID
  `browser-closure.server-slot`). A plan without a client entry whose leaf route still needs a
  hydrated route body outside a levelled chain refuses (KST_UI_PLAN_INVALID `route-body-unhydrated`).
- **Island publication.** A plan with no client entry publishes island revision 6: only client
  declarations reach browser bytes, and the browser hydrates the native root Frame or Router
  (`prepareUiIslandRevision`). A plan with a client entry hydrates the whole root.
- **Render authority.** SSR runs in the selected image's module-executor Worker on the permissive
  Node tier (`renderUi`, `module-executor.ts`). The Worker installs the plan's server UI modules
  (`uiModules/`) once per plan digest and Worker generation, with the server identity table the
  host derives from the selected image's native data; every server read crosses back to the
  host's read-only snapshot path under the lease's pin, captured session and query scope
  (`createUiRenderWorkerPortV1`, `ui-render-worker-port.ts`). A managed action during render
  refuses at runtime with KST_ACTION_DURING_RENDER; a write inside a query snapshot is KST_WRITE_IN_QUERY (KST_QUERY_HOST_AUTHORITY_FAILED when the
  snapshot itself meets it, [Data](data.md)); a server read while UI module scope evaluates is KST_SERVER_READ_IN_MODULE_SCOPE.
- **Reveal regions.** A non-dynamic element naming a project component (a crossing) under an
  intrinsic or fragment parent, with no authored `Loading` or `Reveal` above it, becomes a derived
  region lowered to a native `Loading`.
- **Bootstrap.** The host selects the image of exactly the release the gateway named, never its current one (a release
  no longer live is KST_SSR_BOOTSTRAP_UNAVAILABLE `selection-moved`), holds it in a `UiBootstrapLease` (pin, captured session, query scope,
  query bindings, abort signal) and streams the render. The render deadline runs 30 s from document issue: the host
  enforces the remaining `renderBudgetMs`, and the gateway closes the document 5 s later as a backstop. The retention
  deadline runs 60 s from document completion until the browser reports the release `installed` at the attempt's cursor,
  which transfers the lease (for a server-owned plan after the host `attach`es the UI mount). The browser accepts the
  shell grant before hydrating (`acceptBootstrapShell`); a rejected shell removes the server root and its stylesheet and
  starts client-side (KST_SSR_DOCUMENT_NOT_ACCEPTED). It accepts the terminal witness before any post-bootstrap delivery
  (`acceptBootstrapTerminal`: `accepted` · `refused` · `incomplete`). Until then server operations wait and Router
  navigations become document navigations. A refused or incomplete document never runs server operations, keeps accepted
  UI, holds pending sections, blocks successor installs and reloads on the next newer cursor.
- **Failure.** Before the shell, a failure outside every boundary serves the exact-image client render (`csr-exact`,
  outcome `csr-fallback`) unless it is an authority refusal or its code is in `INELIGIBLE_CODES`
  (`client-compiler/src/server/ui-render.ts`). Every other pre-shell failure, the render deadline (KST_SSR_RENDER_TIMEOUT) included,
  serves the failure document: HTTP 500 with the code only, no authored or release module, following the feed and
  reloading on the first newer promotion. After the shell, a failed fragment inside a `derived` or `Loading` region, and
  at the render deadline every still-pending section (witness outcome `deadline`), renders fresh at its native boundary
  in the browser. A section failing before the shell with no authored `Errored` above it fails alone the same way, also
  under the generated Helm root: its server `Errored` meets only errors of its own pull (`passEscalations`), so the
  render's outcome is the one without the root. Under an authored `Errored`, a section failing before or after the shell
  draws that fallback on the server. It stays in the document and is reported, never recovered on load: its content
  runs in the browser behind it. The first patch that lands code, not styles alone, shows that content once if it ran
  clean (`retryHydratedErrors`); if it throws, the fallback stays.
  An authority refusal (KST_ACTION_DURING_RENDER, a query-snapshot write), an image, module or execution
  authority failure (KST_UI_PLAN_INVALID, KST_QUERY_CAPABILITY_INVALID) or a failure no recoverable region owns ends the document with the refusal
  record (KST_SSR_REFUSED_AFTER_SHELL with that cause); any other fault after the shell fails its section, and a render that cannot finish
  its document (byte bound, Worker fault) ends it `incomplete`. The browser reports `recovered` (its only report
  outcome) once for each fragment whose fresh render settled; a fragment without a report 60 s after document completion
  becomes `unconfirmed` (`ui-bootstrap-recovery`). The original failure (`ui-bootstrap-failed`,
  `ui-bootstrap-fragment-failed`, `ui-bootstrap-handled-error`) is reported separately; a handled error an app `Errored`
  caught also reaches Helm on the document's render report (`serverCaught`, [Browser protocol](#browser-protocol)).

### Region delivery and navigation

- A server-owned UI receives later changes only through region deliveries: triggered by a durable
  action, a promotion or a navigation; a query change is refused.
- Both Frame installs, island and route-level, call `setDeferredHydration(false)` before
  `installServerComponents`. An island therefore mounts in the adoption pass, not on a later event,
  write or idle slice, and Solid's signal identities stay off.
- The browser validates `delivery-open` and the permitted module set before any native record. Each
  `native-record` passes the guarded host (`createUiNativeRecordGuard`): a write into a client-owned
  range is KST_UI_NATIVE_WRITE_IN_ISLAND_BEFORE_APPLY, a slot binding mismatch KST_UI_SLOT_BINDING_MISMATCH_BEFORE_APPLY. A successor must keep exactly its
  predecessor's island modules; any other topology takes `reload-required`. Island modules carry no
  server reference id or query version ([Data](data.md#server-references-and-the-_server-wire)).
- Before the first native record is applied (`applicationStarted`), a failure retains the
  predecessor (`released`, KST_UI_DELIVERY_REFUSED_BEFORE_APPLY). After it, any failure fences the document, settles
  `terminal`, asks the host to `recover` and reloads the host-selected URL and image (KST_UI_DELIVERY_FAILED_AFTER_APPLY), or
  reports KST_RELOAD_TARGET_UNAVAILABLE when no target exists. Clean EOF without `delivery-complete` is failure.
- **Recovery target.** The host chooses: the last route whose receipt it confirmed (URL and image) for a route level, or
  the predecessor image at the document route. The browser's own view is never the authority. A failed image transition
  is held (`failedTransitionByTarget`) and not retried automatically; a same-image route failure holds nothing. The
  target's exactness covers its release and client image; when the failed successor re-imported into the predecessor's
  Worker, the recovered document's server calls follow [the re-import stale
  check](execution.md#in-place-server-module-re-import), so a body-only edit answers with the current code.
- **Levelled documents** (`uiLevelledRouteChainV1`): route facts, no match filters, two or more
  levels from the root, each bound, one or more server, no `routeChrome` (entry chrome around the
  Router or options beyond `routes`, `base`, `preloadLinks`). Only they stream navigation.
- The navigation ledger (`UiNavigationCorrelationV1`) has monotone epochs and issues a level at
  most 4 times per epoch (KST_UI_DELIVERY_SUPERSEDED past the limit). A newer navigation retires obsolete deliveries
  as `superseded`, revoking their rights before aborting them; a delivery for an address the new
  destination needs, under the same image and scope, is adopted. A level marked `location` is
  re-rendered on every location change and never adopted for another URL. A level whose later
  read a commit refused past its accepted head aborts `superseded`; the host retires it in the
  ledger and releases its lease and pin before that abort leaves, so the browser's re-issue in the same epoch never waits on its
  own settlement. Host refusals are KST_UI_NAVIGATION_STEP_REFUSED. `confirmed` moves only on an accepted route receipt.
- A server-only successor of a levelled document is a navigation at the current URL under the
  successor. After one of its records applies, the document is fenced and `handoff` reserves the
  promoted image at the newest URL for a document request. A build pairs its server sites against
  the release served then (`PublicationUiHandoffV1`); any other case takes the exact reload path.
- Binding a server-only successor's server image makes its server identity table current; a failure before the first
  record, or an abort, restores the predecessor's and revalidates as a commit does. Server operations stay closed
  (KST_IMAGE_TRANSITION_PENDING `transition-pending`) from the transition's start to the commit. A successor table that needs a different
  single-flight setup (a response hook or optimism appearing, or the island's fixed leaf route leaving the roster)
  refuses at bind, before any record: the promotion settles `released` and the document stays held on the predecessor
  (KST_PROMOTION_HELD) rather than reloading.
- With `execution.runtimeTracking` on, bootstrap frames and record envelopes may carry an
  observation table; a malformed carrier fails its frame (KST_SSR_BOOTSTRAP_UNAVAILABLE, KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY `shape`), a malformed
  table downgrades observation (KST_SSR_EVIDENCE_MALFORMED) and never halts delivery ([Classifier](classifier.md)).

### File routes

**Authoring**

- `pages` selects one page-tree owner. With `files` the author mounts one module-level `const Router
  = createRouter({ routes: fileRoutes(pageRoutes) })`, `fileRoutes` from `@solidjs/router/fs` and
  `pageRoutes` from `virtual:file-routes`. A page without a root is KST_ROUTER_ROOT_MISSING; a second root, a
  misplaced manifest, a manifest without file pages, a module-level `defineRoutes` const or a
  `createRouter` table is KST_ROUTER_ROOT_CONFLICT. A route directory that holds no page needs no root: the entry
  renders on every path under a generated root `/*`. The entry resolver skips route-directory
  modules, and `entry` may not lie inside the directory (KST_CONFIGURATION_INVALID `entry-in-route-directory`).
- With `explicit` the page tree is the `createRouter` table, else the entry; several or unread tables, an unrendered
  Router and a table row Karst does not read (`unread-rows`: a `routes` or `children` value or entry that is no route
  object literal, an options spread, or a `lazy` row other than `lazy(() => import("./page"))`, with an optional `{
  export: "Name" }`, of a module exporting it, written in the table's module; a lazy row in a table the server copy
  keeps, through a `defineRoute(...)` row, a `paths` export or another server reference, is one too) are KST_ROUTER_ROOT_CONFLICT, a
  page export under the directory KST_ROUTE_EXPORTS_INVALID `page-export-under-explicit`. The interpreted client mounts table rows'
  components by slot, keyed by path and interpreter instance (file pages too). Its module view replaces each read lazy
  row's `lazy(...)` call, inline or in the `const` the row names (`lazyRouteRowsOfModuleV1`), with a generated import of
  the export it loads (`lazy-route-rows.ts`; authored source unchanged), so the interpreter runs no `lazy` or `import()`
  and the row mounts the slot a static row names. The compiled client swaps the same calls for the page's slot
  component, taking the slot from the admitted roster row. A page the interpreted client's table names may not import
  `paths` (KST_EXECUTION_PROFILE_UNSUPPORTED). An authored Router builds on first use; its module may hold `export const { paths } = Router`; its
  slot handle forwards `match`, `paths`, `routes` and `config` to the current one.
- Any module under the directory with a page, `route` or method export is a route; there is no
  name-based exclusion. KST_ROUTE_EXPORTS_INVALID also refuses invalid route exports, among them a page exporting
  `route` whose load reads the Router (`paths-cycle`). A handler exported as a top-level function whose body opens
  with `"use server"` refuses it (`handler-server-function`) in place of any KST_SERVER_FUNCTION_INVALID refusal of
  that function's form, since removing the directive makes that form moot (`handlerDirectiveRefusal`,
  `project.ts`). A `defineFileRoute` witness that disagrees
  with the derived path is KST_ROUTE_CONFIGURATION_INVALID; an optional HTTP parameter KST_HTTP_ROUTE_PATTERN_UNSUPPORTED. A
  layout page whose default export certainly renders no `props.children` (no props parameter, or destructured props
  without `children`; module fact `childless`) is KST_ROUTE_LAYOUT_HIDES_PAGES, since its pages would never show. It
  names the move to `<folder>/index.tsx` unless the folder is a `(group)` or a page already serves the layout's path. Star re-exports are
  refused project-wide (KST_IMPORT_EXPORT_FORM_UNSUPPORTED). Under either `pages` these refusals, the HTTP rows below among
  them, come before any owner compiles, so two page exports under explicit pages refuse KST_ROUTE_EXPORTS_INVALID,
  not as an ambiguous client entry (KST_CLIENT_ENTRY_AMBIGUOUS).
- `virtual:file-routes` and `filesystem-routing/flags` resolve in the `generated-module` domain
  (`project-resolution-index.ts`) with a constant target id per specifier. The manifest replaces
  the `pageRoutes` import with a generated `const pageRoutes` of eager entries; it depends only on
  page rows. Its type declarations name no literal paths.

**Collisions**

- Indistinguishable leaf page patterns (parameter names erased, groups stripped) and an API path
  claimed by two files refuse (KST_ROUTE_PATH_CONFLICT `page`, `http`). Layouts are not compared: the Router
  matches a request against leaf branches only, so two layouts with one pattern select by their
  children. A GET or HEAD handler at another owner's page path
  refuses (`http-page`); beside a page in the same file it is legal. A GET or HEAD handler at a
  `public/` asset path refuses (`http-asset`). Catch-alls keep native precedence.
- A route or public file under a reserved host path refuses (KST_ROUTE_RESERVED_HOST_PATH); `/` is reserved for HTTP entries only, a
  public file under `/assets/*` is admitted (the asset mount serves it), and pages are checked only under
  `pages: "files"`. A pattern is compared as literal text: `/m/:id` falls under `/m`, while a top-level parameter or
  catch-all (`/:slug`, `/*rest`) claims no reserved path and never receives one at runtime. Host dispatch, route
  classification and the gateway call `isReservedHostPath`.

**Dispatch** (`host.ts` `#dispatchHttpEntry`)

- Matching follows upstream API semantics (`fileRouteHttpMatcherV1`): explicit HEAD wins,
  otherwise HEAD uses GET with the body discarded; params stay percent-encoded.
- An image with routing answers a path with entries but not this method, or no entry, with a coded
  404 (KST_HTTP_ROUTE_NOT_FOUND `method`, `no-route`); a document navigation and an artifact-route POST continue to
  the page ladder, the POST only when it carries neither gateway carrier header, so a forwarded
  one is the coded 404. An image without routing keeps the 405 gate (KST_HTTP_METHOD_NOT_ALLOWED).
- HTTP entries run under the anonymous perimeter, which may refuse first; a host without one
  answers a matched entry with 503 KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN `ingress-without-profile`. A public-origin carrier
  whose credential does not verify, or that names no exact origin, refuses as
  `host-header-invalid` (user fault).
- The handler receives `{ request, params }`, with `request.url` on the public origin. Every
  `x-karst-*` header is removed; `cookie`, `authorization` and `x-api-key` pass, less the login
  cookies the gateway [removes](accounts.md#main-path). A returned `Response` passes, a string becomes a text
  response, another value JSON. A GET or HEAD returning `undefined` falls through to the same file's
  page (KST_HTTP_ROUTE_NOT_FOUND `page`) or is a 404; any other method returning `undefined` is KST_HTTP_RESPONSE_MISSING.
- Request bodies are buffered up to 8 MiB (KST_HTTP_BODY_TOO_LARGE, 413). Response bodies stream on the worker
  channel: a head with up to 64 KiB inline, then chunks against at most 2 chunks of credit, then an
  end. A body failure after the head cuts the connection (KST_HTTP_STREAM_FAILED); a capability used after the
  handler returned is KST_CAPABILITY_USED_AFTER_RETURN. The anonymous secret scan refuses a hit in the head before commit;
  a hit in a later chunk cuts the connection after commit (KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN).
- Compiled and relaxed-interpreted handlers run on the same adapter. Admission refuses KST_HTTP_HANDLER_PROFILE_UNSUPPORTED a
  strict-interpreted handler, a re-exported or renamed interpreted handler, a relaxed-interpreted
  route file whose page the interpreted client runs under file pages, and an interpreted module
  handlers reach only through ESM code. An interpreted entry superseded by an in-place update before
  it runs is KST_HTTP_HANDLER_SUPERSEDED (503). Handler transactions are
  [Data](data.md#application-transaction-and-request-record)'s; native export of route directories
  is [Project](project.md#create-upgrade-and-eject)'s eject.
- **Incremental work.** `updateFileRouteInventoryV1` re-derives module facts only for changed paths
  and keeps the inventory object when facts are equal; the structure version changes only with the
  role tuple `(default, route, methods)`, handlers or root counts.

### Historical-mode serving

`createHistoricalProjectActivationPort` (`project-historical-activation.ts`) activates the
viewing selection from retained artifacts. It accepts no revision and installs no source.

- Load the durable accepted revision and its retained publication; failure holds `unavailable`.
- Qualify the publication against the running installation (base client library hash and
  installed graph identity) before any serving side effect; failure holds `incompatible`.
- Under the history lock, then the delivery lock, commit and activate the publication, reconcile
  the host with `reconcileHistorical`, then promote. Host activation refuses a schema it cannot
  serve without mutation (`historical-schema-unavailable`, `historical-schema-incompatible`) and
  keeps the prior host (`activation-failed`). Current data is never rewound.
- Before broadcast the selection generation (or, for `latest`, the accepted head) and the host
  activation must still be current. The gateway refuses a record whose selection is not the current
  one. A record carrying a selection broadcasts with `reload: "document"`.
- The same lifecycle, promotion, retirement and row-acknowledgement steps run; there is no
  `completeDelivery`. Promotion cursors and lifecycle generations keep increasing when a newer
  activation names an older revision.
- The port holds with `stale-selection` · `unavailable` · `incompatible` · `activation-failed` ·
  `promotion-failed` (`HistoricalActivationHoldReason`; a view selection's `activation` result
  carries it raw); a publication commit or activation failure under the locks holds `unavailable`.
  They surface as KST_HISTORY_TARGET_NOT_ACTIVATABLE `superseded` · `artifacts-unavailable` · `runtime-incompatible` ·
  `activation-failed` in that order, `promotion-failed` mapping to `activation-failed`. Restart
  recovers the selection and activates it the same way. A selection that stays held at restart
  returns the view to latest and serves latest: a view selection is not data. Latest is not
  qualified against the installed runtime, as at an ordinary start. Startup then reports KST_HISTORY_TARGET_NOT_ACTIVATABLE
  with the held selection's target and its own reason (`choose-history-target`), and a warning note.

### Source previews

`createProjectSourcePreviewDeliveryV1` publishes a candidate's interpreted client changes (`publishApplicationPreview`) only when configuration, assets, entry carrier, the client record's profile, external targets and partition edges (`client-record`), host bindings, unit profiles, pinned statements and the server allow; else the page keeps its last paint and `project-service.preview.held.<reason>` counts. Pinned statements are those no unit of their side owns (a module the server runs as ESM, every one), less non-exported imports, directives, collection declarations and assembly records. Changed page routes travel (`carried.recordRoutes`, `listRoutes`), as does a table moving calls, or route rows beside an action on a moved server (`serverIdentities`), a first action or mapping too (its actions answer directly; mappings wait for the save); a UI-projection root (`record-routes`, `identity-table`) holds. Carried values, and the entry slots and transport cells the saved record lacks (bound by a release's binders), install as the update begins (`previewInterpretedSuccessor`); a saved module with queries that the candidate drops loses their correlations then, as a release's removed slot does. An update that fails restores the carried values and those correlations before its revert re-runs the saved record (`installCandidate`, `application-client.ts`), so a saved read finds its query's row in the saved table; a page with no live store runtime stays saved. A candidate renaming the open page's component paints on that page: the Router mounts the added slot in place of the dropped one; one whose new page renders pending has no preview ([Execution](execution.md#state-preserving-client-update)). A newer preview and a release end an open preview displaced, without re-running the saved record (`displace`, `shared-client-adapter.ts`; `displacePreview`, `application-client.ts`): the successor's update re-runs what the open one re-ran, once, with state matched from the saved record. A newer preview takes over the attachment hold; a release ends it once its update ran. When no update takes those re-runs (a candidate or a release refused before it runs anything, an apply that throws, a release that replaces the instance or updates none), the saved record re-runs over its own reads, reporting no failure for a release.
A newer preview that adds every entry slot the open one defined takes them over still defined, so a Router on one of their pages stays there and no saved body runs in between, whose calls would name saved server functions the applied server preview may lack. A preview that defined an entry slot its successor does not keep (one a newer preview does not add; one the release lacks) is aborted first instead, re-running the saved record, so a Router leaves its page before the slot is withdrawn. A page of a slot the preview defined that the preview mounted (a Router's page; a newer preview keeps it defined or aborts such a preview already) stays mounted through a release's displaced end with its runs ended, and the release's update renders it afresh in place, under the release, so its placement shows it live; when no update takes the re-runs it unmounts before the saved record re-runs, as at an abort. Each end but a release restores the values; every end unbinds the cells (a release as its reveal starts), withdraws slots no release reserved or newer preview took and parks its runs' query entries until the successor's runs read; an agent preview's end re-reads one mid-read or failed, and a switch reads once a query with no live binding unless its server side is known and unchanged ([Execution](execution.md#state-preserving-client-update)).
Moved tables, and a read answered after its source left, re-read. A candidate whose style artifact is not the served release's carries its CSS (one naming emitted assets holds `style-assets`), adopted in the task that installs the candidate; every end (a release's failed commit too) reverts the candidate, then restores the exact sheets. A client publishes only while the server (`project-source-preview-server.ts`) is the candidate's own: the saved one (equal record id and collection generation, or no authored server code on either side, which takes no `shape`; an applied one aborts first; moved calls hold `server-identities`), else the candidate's, applied first on the host's record (with none, or a `bridge`, `package` or `http-entry` difference, a provisional generation once the database attaches) and image for the served release (`previewBasis`) with its save's renames and row rules (`shape`), replacing the call's applied one; a hold (the host's hold reason, `basis-moved`, `material-missing`; counted, never sent to the agent or a page) keeps the server, and `reverted` (neither applies) reverts the page and ends the call. A publish refused or thrown after an apply aborts it and ends the call. Other ends revert the page, then abort unawaited, and the reverted page's call to a saved server function the preview dropped or changed waits on the host for that abort ([Execution](execution.md#in-place-interpreted-server-update)); a landed save leaves it to the save unless the awaiting preview reverts or is gone; `worker-lost`, `host-lost`, `environment` end the call; `activation` leaves the page. A binding the saved link lacks holds `library-link` unless the candidate's link keeps the saved partition and ids (or the page has none) and does not name another extension than the saved link names, so the first import of an added package previews. The delivery sees only the saved link: a page that already bound another extension (an earlier preview's or release's) holds the candidate itself (`libraryLoads`, `preview-controller.ts`), keeping its last paint, and the release reloads it. While the preview is published or awaits its release, `/m/` serves its closure, which the page loads first (`carried.libraries`) and keeps bound; a load failing after the preview left reverts quietly.

`createSourceTargetPreviewsV1` (`source-target-previews.ts`) previews a streaming call's source intent, closed `application_write` entries and its source save's plan before the commit (a moved server applied first; the commit keeps it, and a refusal reverts it at settlement), reverting when the call ends or delivery answers `ended`. Under `execution.partialComponentPreviews` a component still arriving is projected from its written prefix (`partial-component-projector.ts`; manifest bound to call, target, basis and draft) once it renders text, an expression, a self-closing element or the opening tag of a component that renders its own markup (one the module declares, a relative import or `karst/catalog`; not `.Provider` or `.Consumer`), not only empty containers, package components or unknown names. An unfinished expression child whose callback returns JSX (`<For each>{(x) => <li>…`, `.map((x) => (…`, a block body whose complete statements end in `return (…`, nested ones too) is walked as other JSX: its open tags close, then the brackets open since its `{`, in reverse (a chained call or argument after it shows once received), once that header is complete syntax with only known brackets open; any other stays out until its `}`. Undeclared capitalized undotted tags, and unwritten modules imported only for them and for named types (`type X`, `import type { X }`), get stand-ins: a faint dashed outline labelled with the component's name, and `any` for each type. While a partial projection is shown, of the project or of a program, the page's server functions that write, its HTTP entries other than GET and HEAD and its program entry calls, reads included, refuse KST_PREVIEW_BLOCKS_DATA_ACCESS, and its queries, read-only server functions and program query sources run ([Data: Application database](data.md#application-database) owns the rule); the app otherwise takes the person's input. Under `execution.partialPreviewFence` each served document's bootstrap carries `partialPreviewFence`, the shell enables the fence for the document before any release installs (`enablePartialPreviewFenceV1`, `partial-preview-interaction.ts`), and every lease (`blockPartialPreviewInteraction`: the preview controller's and a program mount's `partial` leases, the overlay panel's `cover` lease) makes the app's body subtrees, the leased mounts and app portals inside the Helm aside inert and blocks trusted input outside Helm and the elements registered with `exemptShellElementV1`; without the setting a lease changes nothing. A node is the shell's when its Portal host (`_$host`), else parent, chain reaches the Helm aside or a registered element; a body portal of such a node is not fenced. Solid's Portal points the embedded panel's host into the app mount, so the generated root's `HelmRoot` portals it inside a registered `display: contents` wrapper (`[data-helm-root]`), named in the page's document since a template clone belongs to the template's document until inserted.

A closed entry's candidate gets the unwritten modules' stand-ins too, so a page written before its parts paints at once; one holding them is keyless, so no save adopts it.

Under the same setting a `source_edit` write of a `.css` file still arriving previews as the saved file's statements followed by the written text's complete top-level ones (each ending at a `;` or the `}` closing its block, outside strings, comments and `url(`), its head first: every `@import` and `@charset` and the block-less `@layer` orders before the first rule, the saved file's, then new ones naming another file or layer order, a new relative import of a file not yet written left out (`partial-stylesheet.ts`): a rule not yet rewritten keeps styling the page, a rewritten one wins by coming later, and one the rewrite drops applies until the save; the files closed before it go whole, and an equal stylesheet prepares once unless its preparation threw or an admission answer may let it paint.
Under the same setting a `source_edit` `replace` entry still arriving paints in two steps. Step 1: once its kind and path precede its `replacements`, each closed replacement adds a candidate of the entry with the closed ones only, which the ordinary adapter prepares (a subset may paint text the save will not keep). Step 2: a replacement's open `newText`, once its `oldText` closed and no `replaceAll` or `expectedMatches` came first, is spliced into its file (`source-target-previews.ts`): `T` is the working file with the closed replacements applied as exact single matches, and `oldText` must match `T` once (`original` mode: every one in the saved file, none overlapping, mapped through the others); any other match, a closed replacement with other fields, a `.css` file or a file the working source lacks, and the replacement paints only as it closes. Until the received `newText` `P` leaves `oldText` nothing new shows; then `c`, their common prefix's length, is fixed, moved back to the last `<` of `oldText[0, c)` when no `>` follows it there; the projector (splice mode) projects `S`, `P[c..]` less its longest suffix that is a prefix of `oldText[c..]`, which only grows, between `T` up to the match plus `oldText[0, c)` and the rest of `oldText` plus `T` after it: unreplaced old text stays until the replacement closes, and a gallery `newText` ending with the footer it replaced shows the footer once. The text before must end between the JSX children of a component's returned root or of such a callback (a card in a `<For>`), else the replacement paints only as it closes. When that rest, less leading whitespace, starts with neither `<` nor `{`, inserted text would sit beside the old text it replaces (`Two` to `Deux`), and the replacement paints only as it closes. A `newText` offers no step while `P` is within `oldText`, for a `.css` file, or once its first step found no single match or that case; a step of it, or of an open hunk, that shows nothing prepares the newest closed-entry candidate it displaced (`unprepared`), so a closed replacement or hunk paints before the next one streams. The candidate writes the whole file in place of the entry, with the write path's stand-ins, eligibility (from the text before the splice) and manifest, which binds the text around it. A splice is never `invalid`: a composition that does not parse, or whose text closes, even in part, markup open before it, holds the last paint with no diagnostic, and the call goes on.
An `apply_patch` `patch` still arriving is read a line at a time as the envelope reads it, after any leading blank lines or heredoc wrapper (`source-target-intent-decoder.ts`): each hunk the next `@@` line, file header or `*** End Patch` closes, and each closed `Add File` or `Delete File`, adds a candidate of the patch received through it, ended with `*** End Patch`, which the patch adapter prepares. An open `Add File` body streams as a write; an open `Update File` hunk's first run of `+` lines streams as a splice whose `oldText` is the non-empty old side (context and `-` lines) received before the run and whose `newText` is that old side and the run, so the run grows after the lines it follows and removals land as the hunk closes; a later run paints as its hunk closes. Both are `source_edit` requests, prepared by that adapter whatever the call's last candidate used, holding the closed sections before them converted (`Add File` a write, `Delete File` a delete, `Update File` a replace with one replacement per hunk, the file's own closed hunks as its closed replacements); a `Move to`, an `@@` context line or `*** End of File` in a closed section or an earlier hunk of the file, a line the envelope refuses, or a converted section the `source_edit` adapter refuses (a hunk with no old side, a path two sections name), stops them for the rest of the call, and the candidates go on. A partial whose preparation refuses (an old side matching several places, or only as the patch adapter's looser matching reads it, or CRLF text) paints nothing until the next closure paints. A hunk's splice matches its old side as a substring, as a `source_edit` `oldText` matches, not as whole lines as the patch adapter does, so a preview may show a hunk the patch's save refuses. A delta that closes a hunk or section offers its candidate, and a partial streams from the next delta; a write with no text yet (an `Add File` body or a `source_edit` `source`), other than a stylesheet's, is no partial.
A source step's preview names the file its newest bytes went to (the projected component's, else the request's last write: a `source_edit` entry, a patch's `Add File`, `Update File` or `Move to` header, none after a deletion); an `application_write` prefix, one only type errors refused included, names the modules its preparation writes otherwise than the call's previously prepared prefix did (`writtenSinceV1`, `source-target-previews.ts`), in the batch's report order (existing modules, then created ones), and, when its newest entries wrote none, the files the call's prefixes last named again; a save's plan names none. A project source save made by a call names the files its change replaces, then those it creates, in the change's order (`saveFocusOfV1`, from its prepared candidate before the commit). Delivery turns the last named file that is a page, else the first named file with a focus, into the answer's `focus` (`previewFocusOfPathsV1`, per file `previewFocusOfV1`, `project-source-preview-delivery.ts`): a page gives `route` and its address; else a module declaring a component gives `component` and the addresses of up to 4 pages importing it, nearest first; else none.
A page is a file page whose route has no parameter (groups dropped), or, in a project whose Router is a `createRouter` table with object-literal options naming no `base`, `transformUrl` or `history`, a module on one table address (`routeTablePagesV1`, from the candidate's retained Router tree and component column): a leaf row with a static full path, parents joined, whose component is a project declaration outside the row's own module; a row with children is a layout and has no address. A module on several table addresses gives `component` with those addresses first, in table order; a module declaring a row's component in the table's own module gets no focus and adds no address to its importers; a project with neither kind of page gets none. Every address a focus carries is one the browser keeps as written (`previewFocusAddressV1`). Every page that paints previews follows it (`preview-follow.ts`): after it installs a candidate, it opens the `route` address, or a `component`'s first address when the page is on none of them and does not mount the module (the `karst.runtime-observation.page` instances, when tracked), through the page port's `navigate`, and shows Stay here in the frame layer. Whichever bar is up, the follower's or the overlay panel's, is the agent overlay's `follow` part ([Browser protocol](#browser-protocol)), published when it goes up, changes or goes: the bar's text and title, its Stay here, and the panel's Show page; `null` once neither shows.
The person's navigation (an address change the follower did not start), a trusted `input` outside Helm, its dock and the frame, or Stay here stops following for the rest of the call; a page whose control the person edited is never left. A call's project source save names the call on its release, with its focus when it has one (`follow`: the call id, and a focus with no `site` or `props`; served release `follow`, posted with the promotion of that accepted revision, absent on a replay, its focus left out over `PREVIEW_FOCUS_MAX_BYTES`; the page takes it only from the install of the event that carried it); that release ends the call's follow state. A page that paints previews, for a call the person did not stop and whose follow state this page no longer holds (a whole call, or a stream whose preview never painted here) or holds without having followed it anywhere (its paints here named no focus yet), follows the focus at the install as a paint of it would, then ends it as its release does, unless another call is live there (painted and not ended by its own save's release since). A release keeps the page where it followed to; one naming another call, or none, keeps the call's follow state (its stop included) for the call's next paint, since the release may be another conversation's. A stop holds for the page's life: a later paint of that call starts stopped. While an app request runs on the page (from its start until it ends, the page port's `acting`; [Helm: App requests](helm.md#app-requests)), the follower opens no page and shows no bar or overlay: its bar and overlay go when the request starts, a paint and a release's follow open nothing, an element held open shows no bar, and an end's step back waits for the request's end, then runs when the follower's latest entry is still current, so a request answers for the page it opened, not one a save it waited for names. A release that lands before the request reaches the page (before the executor's `acting`) still moves the tab, and the request then starts from there. A preview whose `preview-invalidated` refresh the gateway answers `saved` (refused, drafted or cancelled) goes back to the entry the follow started from (`navigation.traverseTo`, else `history.go` back over the follower's own entries) when following was not stopped, its own save's release did not end the call since its last paint, and the follower's latest history entry (the Navigation API's, else its address) is current.
On a partial step of the focus file, delivery adds `site` (`previewStepFocusV1`; `partialComponentSiteV1`, `partial-component-projector.ts`): the top-level component the newest received bytes are written in, and the candidate roster's element site covering the end of the projection's last received output range, trailing whitespace excluded, then its enclosing element sites in that component, innermost first, at most 32; a complete step, bytes ending outside every element and a name the page would refuse carry none. After each install the controller points the page port's stream indicator (`preview-indicator.ts`) at the first rendered element of the innermost rendered site of `site.ids`, found in the app mount by the sites each element renders for (the page observation's `sitesOf`: a node's own site, then each component use outward, a preview's pending output included and a library instance an open preview adopted read as its adopting use; page-local, never sent); with no rendered site, or no `site`, at the focus file's first rendered element; the tooltip reads "Writing `<component>` · `<path>`".
It rests on a focus this page renders nothing of, on every revert (a failed one too), on a style failure that stops previews, on the last library's unbind and at the call's end; Stay here does not affect the mark. While the page follows the call (`preview-follow.ts` `scrolls`), the indicator first scrolls its target into view in one step (`scrollIntoView`, `instant`): a site's element not in view to its nearest edge, or, taller than the viewport, to its end unless that is in view; the focus file's first element only when no part of it is in view; never while an app request's frame owns the layer. It records the target's ancestors up to the app mount whose overflow is `hidden` or `clip` and puts their offsets back when it rests, unless they moved since. The person's own trusted wheel turn (no zoom), touch drag while no partial preview's fence is up, scroll key outside a form control or press on a scrollbar, outside Helm, its dock and the frame layer, stops the scrolling, and only the scrolling, for the rest of the call, a release included.
`site.reveal` (`partialComponentRevealV1`) lists the members of `ids` whose element is the module's `karst/catalog` import of `Dialog`, `Sheet`, `Drawer` or `AlertDialog` (any local name, or that member of a namespace import), innermost first, and is absent when there is none; a `TabsContent` is not revealed. While the page follows the call, after each install it holds the `reveal` sites (`preview-reveal.ts`) in the runtime's hold record (`Symbol.for("karst.preview-hold.v1")`, `client-runtime` `preview-hold.ts`), each named by module, component and site id; a library instance an open preview adopted is read at its adopting site, and a use of the saved revision whose row the candidate's record does not have is not held, although the candidate may have another element at its position. One element per site is held: the first use that asks after each paint.
A held catalog dialog root whose catalog content is rendered (`catalog` `lib/preview-hold.tsx`) mounts that content and stays closed: `open`, `onOpenChange` and the headless state are not written, and there is no focus trap, `aria-hidden` or outside pointer block; a root composed from the bare portal and overlay parts is not held. While only the hold shows it, it locks no scroll, its overlay has no dim, blur or pointer input, overlay and content play no entry animation, and its dismissable layer has no app handler and no dismiss, so input outside it calls no `onEscapeKeyDown`, `onPointerDownOutside`, `onFocusOutside` or `onInteractOutside` of the app and Escape is not default-prevented; a dialog the app has open is unchanged. In a Dialog, AlertDialog, Sheet or Drawer the app has open, run or no run, input whose target is the host's (the record's `host`: Helm, a chat, the agent frame; `inPageCaptureExcludedRoot`) calls none of those handlers and dismisses nothing, unless the dialog's content is itself the host's; the Escape it keeps from the dialog's layer carries `Symbol.for("karst.host-input-kept.v1")`, unless a host control took it first (its default already prevented), so the host's own Escape handling still takes it (Helm's activity panel and held page handle). The Drawer's handlers reach its layer through the Kobalte patch (`docs/ENVIRONMENT.md`). The four overlays carry `data-catalog-overlay`, by which the page driver judges what they cover. While an app request's frame shows, the four surfaces' overlays have no dim, no blur and no pointer, and neither does the Sheet's full-page layer, unless the content is the host's (`data-helm-overlay`, the overlay's child for a Dialog and AlertDialog and its next sibling for a Sheet and Drawer) ([Helm: App requests](helm.md#app-requests)). Held content renders under an error boundary: a throw releases that site for the rest of the call and reports nothing. Every hold ends before a candidate or release installs, on every revert, on the last library's unbind, while an app request's frame is shown and when following stops. While an element is held and no navigation was followed, the follower's bar reads "Showing what the agent is writing" with Stay here; the bar goes at every revert.
The overlay (`preview-follow.ts`; `client-runtime` `image/preview-overlay.ts`). For a `component` focus with a `slot` and no address, delivery looks up the component's empty props (`previewEmptyPropsV1`, the source type lookup's `emptyPropsOf`; a project type's first `const x: T` or `satisfies T` with a literal value, up to 4 KiB, stands in for its empty value) on the authoring Worker 50 ms after a delivered paint, once per call, slot and parameter text (`createPreviewFocusPropsV1`), and the next paint carries them; a required prop with no empty value, or props over 4 KiB, gives none. The lookup reuses the shared type service: the first in a process holds the Worker about half a second, a later one tens of milliseconds (BACKLOG #1583). A page that renders nothing of the module (`mounted` is `false`), where Show page did not dismiss the slot for the call and whose control the person did not edit, shows the component in a panel in the frame layer over the app mount: a bar "`<name>` · `<path>` · not on a page yet · sample props" with Show page and Stay here, over an inert body. While it is open the panel holds a `cover` fence lease, which marks no partial preview: under `execution.partialPreviewFence` the page takes no input (also after a complete step); without it the page outside the panel stays usable, the panel ends its own presses, and Escape outside the dock or a press outside the panel, Helm, the dock and the frame layer closes it as Show page does. Meanwhile the follower's bar is down (it comes back when the panel closes or a mount fails), and the controller neither points the indicator nor holds a reveal for that focus. Each paint mounts the slot again into the same panel (`mountPreviewOverlay`), since every preview end ends the mount; the panel goes when the focus moves, the page comes to render the module, following stops or the call ends. A component that throws closes the panel, with no note, and the next paint mounts it again; one whose budget ran out is not mounted again in the call until its props change; an address that moved during a mount stops following.
The library runs the component in an interpreter instance of its own over the open agent preview's candidate (`agentPreviewCandidate`), never in the page's: its record is the candidate's narrowed to the slot module's import closure (internal bindings, initialization dependencies, constant `import()` targets and interpreted external targets, with those modules' host bindings and call grants), prepared on a fresh host store, so no other module runs again and the page's instances, prepared state and module state are neither read nor written. Own properties of `globalThis` its module top levels add, replace or remove are put back as the instance is created, and the component is not shown. Its entries run on `PREVIEW_OVERLAY_RESOURCES` (a twentieth of the page's budget per browser task) and its modules on the record's activation budget; a throw or an abort of its own code stops this instance and closes the panel, also when it meets a page call into the overlay's code, whose caller then gets an ordinary throw ([Execution](execution.md#state-preserving-client-update)). It is not observed, reports no diagnostic and publishes no `KST_APP_RETIRED_CALLBACK`, and its Promises count as handled. Closing disposes it and clears its timers, intervals and animation frames; a callback it handed the browser (a timer, frame, listener or microtask) that throws closes the overlay, and does nothing once it is closed. Its cross-host cells reject, so it sends no server operation, a read included. The Router's `query`, `liveQuery`, `action`, `formAction`, `revalidate`, `createRouter` and `fileRoutes` are stand-ins in its code (a named import or a namespace member): a query's key is `preview-overlay:<name>` and a call rejects before the Router sees it. Its Router context is the page's innermost route level's, with a navigator that does nothing and submissions and leave guards of its own; without a mounted route level it has none. It binds no compiled project module: a closure importing one gives no overlay. Its own host calls stand in for a direct call of a browser write: `console.error` and `console.warn` log nothing, `fetch` other than GET or HEAD rejects, and `Storage` writes, `History` and `Location` navigation, `window.open`, `sendBeacon` and `BroadcastChannel.postMessage` do nothing.

## Limits

- A server rejection that is not an object (a thrown string) is not `held`: the browser reports it as its own fault.
  The handled errors of a document that was neither subscribed nor a release reload's replacement when it installed (a
  user reload, a full navigation), and a handled error with no `Errored` boundary, reach only the activity feed and CLI
  output, not the authoring model's event log or a write's render evidence.
- A partial-component preview executes each projection's component setup and render, including any effects they start;
  nothing detects effects that cannot be rolled back (DEFERRED: partial previews). The page's writes outside the mark
  go through: a GET or HEAD handler that writes, `XMLHttpRequest` (axios's default browser adapter),
  `navigator.sendBeacon`, an HTML form POST navigation, a same-origin `mode: "no-cors"` POST (the browser
  drops the mark), a module route and an upload on a grant minted earlier. Only `source_edit` calls get partial
  projections, not Patch ranges. A feed reconnect's refresh that the gateway answers `saved` while a
  followed call's save is landing sends the page back before the release arrives.
- A preview overlay stands in only for a direct call of a browser write: `.call`, `.bind` and `Reflect.apply` of one,
  `XMLHttpRequest`, `form.submit()` and `console.error.call` reach the page, as does a property write
  (`location.href =`, `document.cookie =`, a global its component's run assigns, which stays after it closes).
- A page call of a function the overlay's run put on the page runs the overlay's code on the overlay's budget. When it
  meets the overlay's abort (its budget ran out, or the overlay closed) the overlay closes and the page's caller gets
  an ordinary `Error`, "interpreter instance `<id>:preview-overlay` stopped this call: `<code>: <message>`": in an
  entry the page's instance runs on and reports nothing, and uncaught the throw reaches the event log as any app throw
  does; in a render (native code under a page component calls it) that component shows its fallback and reports
  KST_AUTHORED_CODE_FAILED with that message. A `try` directly around the call does not catch it; one around a page
  entry the call is nested in does.
- A page function the overlay's code calls (one on `globalThis`, or held by a library registry) runs as the page's own
  entry on the page's budget, and its abort stops the page's instance. A page Promise the overlay receives counts as
  handled. Solid kernel and library warnings reach the event log, and a listener it added stays attached, doing
  nothing, after it closes.
- Prefetch, prepared region artifacts, render-dependency witnesses and inactive route retention do not exist.
- No region-local rollback: any failure after a region record applies reloads the document.
- The browser holds no record of what a hydrated `Errored` fallback's content reads, so the retry runs on any patch that
  lands code. Content that throws only on the server shows in the open tab after an unrelated edit, and a reload shows
  the fallback again; a reload is the check.
- An edit that still throws, or makes a working statement throw, fails its reveal: the page keeps the last good version
  with KST_ACTIVATION_TRANSACTION_FAILED, the edit's styles roll back, and restoring a scope runs it again. A managed
  read's failure fails no reveal or update: as after a commit, an `Errored` or the component's boundary takes it.
- A managed read whose request got no answer (`isUnavailableReadFailure`: its cause is
  KST_SERVER_OPERATION_OUTCOME_UNKNOWN, the client's catch when the page is offline or the server is down, after the
  transport's three more tries and 15 s deadline per try, [Data](data.md#server-references-and-the-_server-wire)) is no code
  fault. With no authored `Errored` around it, the component's boundary shows
  `<span data-read-unavailable role="alert">Could not load. <button>Retry</button></span>` in place of "This section
  could not render." (`read-availability.ts`). A KST_SERVER_TRANSPORT_UNAVAILABLE cause is a host or protocol refusal
  no retry clears: it keeps the code-fault fallback and is reported as its own system code. A retry revalidates every
  Router query (`revalidateRouterQueries`), clears the shown fallbacks' slot marks and resets their boundaries, so each
  failed render reads again; a fallback stays registered until it leaves the page, so one whose retried read still
  waits is retried again. Retry, the window's `online` event and a timer run one. An open read that fails so under an
  app's own `Errored` arms them too and joins the outage (`faults.ts`) until it answers, fails another way or closes;
  a retry that still waits keeps it in. The revalidation alone reads it again; one a tick finds still holding the
  failure after a retry was not read again (read untracked, as a loader or handler calls a query) and leaves, so the
  timer stops for it. The timer waits 2 s, then doubles after each retry that still finds a fallback shown or a read
  in the outage, up to 30 s, and skips while `navigator.onLine` is false. A slot's unreachable read is reported once
  per outage, not again on a failed retry. The outage ends when a retry or tick finds neither (`currentOutage`), which
  also runs on the `online` event; for reads an app's own `Errored` caught, a read that answers clears its slot's
  record when none of the slot's reads holds its failure or is in the outage and none of its fallbacks shows, and ends
  the outage when no read holds a failure or is in it and no fallback shows (`endUnavailableOutage`). A retry's or tick's outage end heals
  the page's notice (`failuresHealed("reads")`) when the notice is a component failure: a slot-scoped code
  (KST_AUTHORED_CODE_FAILED, KST_QUERY_PRODUCER_INVARIANT_BROKEN, KST_SERVER_TRANSPORT_UNAVAILABLE,
  KST_SERVER_OPERATION_OUTCOME_UNKNOWN, KST_UNCAUGHT_REACTIVE_ERROR) whose report names a `slot`, not an action's
  report of the same code, and whose text no other writer has replaced since; and no Karst fallback shows and no slot
  fails.
- An app's `Errored` (authored, or a package's) that collects a component's error shows its own fallback, and Karst
  draws nothing; the component's automatic boundary still publishes the report it publishes for an error it contains
  (KST_UNCAUGHT_REACTIVE_ERROR in ESM, KST_AUTHORED_CODE_FAILED interpreted, `contained`, with the component's `slot`),
  once per failed run of the node that threw, however many nodes read it, and marks the slot failing
  (`reportAppCaughtError`, `component-error-handoff.ts`; the kernel's `setCaughtErrorHook`). While a reveal or an
  interpreted update applies, it records the failure there instead, as its own fallback would, and the revision rolls
  back. The component is the one whose boundary is nearest the node that threw, so a memo's error names the component
  that created the memo, not the one that read it; with none between them (a package's `Errored` around a callback
  the component passed it, or a component's `Errored` around its own markup) it is the component that renders the
  `Errored`; with none above it at all (state a module created in its own root) it is the component of the node that
  read the error. A hydrated `Errored` that keeps the server's fallback up (its content ran clean here) reports
  nothing, and neither does any app `Errored` that catches an error object hydration read from the server's serialized
  data (a rejection a node adopts): the kernel tells the hook the error is the server's (`held`), and the server's
  bootstrap events report it (`ui-bootstrap-handled-error`, `ui-bootstrap-fragment-failed`); the document's render
  report carries one an app `Errored` caught to Helm (`serverCaught`). A system boundary on the way (a program
  instance's view root) ends the search, and errors a component boundary does not hand on (system faults, loader and
  module initialization failures, interpreter aborts) keep their paths. A reader that runs again after a run returned
  its read's failure (a failed entry's, or a refresh's server code fault), as an `Errored`'s `reset` runs it, reads
  Router again, which fetches a rejected entry again, as in an export (`deliveredFailure`).
- A managed read's failure an app `Errored` collects is one of three classes. An answer the server function's author
  wrote (a deliberate throw, a typed refusal) is not reported. A host or transport fault is published by the read
  (`publishReadHostFault`). A server code fault is the reading component's report: the server function's own code
  failed, which its answer says as KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN with phase `handler` (an uncoded
  throw) or as KST_INTERPRETED_FORM_UNSUPPORTED (an interpreted function's runtime error, or a form it refuses). The client brands such an
  answer where it builds it (`markServerAnswer`, `execution-error.ts`), so a value authored code throws is never one.
  The report is the one the component's
  boundary publishes when it contains the failure, with that cause code and the cause message
  `query "<name>": the server function this query calls failed, not this component`. The page mints that message from the query's Router name
  (at most 120 characters of it) and a fixed text (`serverCodeFaultCause`), so a report, a log entry and a caught-error
  notice hold nothing of the server's; the error's text is the server-failure ring's
  ([Data](data.md#transport-and-invocation)). A component reports one query's server code fault once per episode,
  under its own boundary too (`serverCodeFaultRepeats`, `faults.ts`, keyed by query, cause code and slot): a retry, a
  revalidation or another instance that fails the same way marks the slot failing and reports nothing. A query's
  episode ends when a read of it answers while no other open read of it (another argument list's) still fails on the
  fault, or when its server source reference changes at a table switch; every episode ends when a successor's reveal
  starts or the client installs. A read that answered and then fails a refresh under the same query version on a
  server code fault throws that failure, though its entry keeps the value (`stale`, [Data](data.md#managed-queries);
  `thrownFailure`, `managed-query-read.ts`): the reader fails as a first load does, on every refresh path (an action's
  invalidation, a live refresh, a manual `refetch`, a switch's read), so the fallback replaces what the catching
  boundary held, typed input included, and the report fires as above; the entry's next refresh starts with that fault
  still on it, so the read keeps throwing it (the fallback stays up, with no Loading state) until that refresh answers
  or fails. A refresh that fails another way (an authored
  answer, a host or transport fault, a refusal around a release) keeps the value, and nothing throws. A release
  that changes the server function's body moves the query version with the source reference (both hash the function's
  version), so its readers take a new entry, which holds no value: a crash of the new body shows the fallback and is
  reported.
- The page shows its diagnostics in one notice (`output[data-project-diagnostic]` after the application mount,
  `browser-shell/src/project-notice.ts`): a card fixed at the application area's top right, in Karst's colours
  (light, or dark under `:root.dark`) rather than the app's theme, with a dismiss button that removes it. The next
  diagnostic shows a new one. Its `textContent` is exactly the diagnostic's text. An app act and the page capture look
  through it (`PAGE_CAPTURE_EXCLUDED_ROOTS`).
- A failed load or update's notice (KST_AUTHORED_CODE_FAILED, KST_QUERY_PRODUCER_INVARIANT_BROKEN, KST_SERVER_TRANSPORT_UNAVAILABLE, KST_SERVER_OPERATION_OUTCOME_UNKNOWN, KST_CLIENT_REVISION_DELIVERY_REFUSED, KST_UNCAUGHT_REACTIVE_ERROR, KST_HYDRATION_FAILED, KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER, KST_ACTIVATION_TRANSACTION_FAILED) clears when a patch lands code or
  a boot finishes with no Karst fallback shown and nothing failing (`anySlotFailing`): a slot that a fallback, an app
  `Errored`'s report or an error outside a body marks until any instance of it runs clean (a mark for a managed read's
  failure also leaves when a reader that threw that failure runs clean on an answer or throws a newer one, whichever
  component's boundary caught it, so a fallback that leaves without a body running again leaves no mark:
  `readRanClean`, `faults.ts`; marks for other causes stay), and an open managed read whose state is the host fault it published
  (`publishReadHostFault`). A boot keeps KST_HYDRATION_FAILED.
- An application whose interpreted instance stops after its boot's mount settled unmounts its root, so the page shows
  nothing. The client reports the stop's diagnostic, then calls the boot's `stopped` port with its fault; a stop before
  the mount settles fails that boot or reveal instead, while a cold boot's stop after its reveal's mount settled and
  before its commit reaches the page as the boot commits, not a failed boot. An island document's stop calls no port,
  so it keeps its notice. A system stop reloads the document (`reloadStopped`, `project-browser-client.ts`) once the stop's report is posted
  (at most 2 s) and the navigation gate closed operation admission and drained the active Frame delivery; it reports
  `reloading` like any replacement, so the next page names it `reloadedFrom`. A user stop keeps the page with its
  notice. A stopped instance refuses every in-place update (`instance-inactive`), so a release that reaches a stopped
  page reloads the document to run it instead; the next page runs that release, so this reload cannot loop and is not
  counted. A stop's own reload runs at most once per release per tab, recorded once the gate passed (`sessionStorage`
  `karst:stop-reload` holds the last release's version id, shared by the tab's documents), so a stop that recurs on
  every load of a release keeps its notice until a newer release arrives; without session storage nothing reloads. A
  newer or epoch-incomparable release that reaches a stopped page while it is already being replaced answers `stale` and
  retargets the replacement: it reports `reloading` for that release and the carry names it, so a document that
  survives its reload reports that release `held`. The page holds a stop reported during a commit (a first load, a
  hydrating reveal, a successor over a running predecessor, an in-place patch) and follows it for the committed release
  after that release's `installed` report, whatever the server answers, or for the arriving release after its `held` report when an in-place patch
  stopped (the next page boots it, so its `installed` names this one `reloadedFrom`), and drops it otherwise.
- An interpreted client module loads a file's scope with its importer, so a thrown statement escapes an authored
  `Errored` to the importer's fallback (KST_UNCAUGHT_REACTIVE_ERROR). Landed code retries each ESM slot node's boundary fallback
  (`retryContainedFallbacks`).
- No combined server and client successor for island documents: a changed topology reloads.
- A native form posted before hydration reaches `/_server/<callable key>` (the compiled stub's `fn.url`), which the host
  does not resolve (KST_SERVER_OPERATION_ROUTE_NOT_FOUND); such posts are unsupported.
- No deployment skew handling beyond request pins, content-addressed assets and reload: no rolling release, CDN
  integration or live-pin asset retention.
- Reveal regions are syntactic candidates; no proof of error ownership, owner topology or revision correspondence is
  checked. Site error owners are always `null`. Slot inputs are scalars and native data only.
- Pin policy's shape floor and retention horizon (`canPin`) have no production source; nothing produces `operator` pins.
- Server-side and interpreter source maps, CSS maps and third-party bundle maps do not exist.
- Streaming uploads use `/storage`. The gateway cuts a method-table body before its Host and Origin guard runs, so a
  caller the guard refuses can still make it buffer 8 MiB.
- An HTTP-entry handler receives the gateway's HttpOnly `host-reload-<port>` cookie and can replace or clear it.
- A request without Karst client headers uses the promoted release, so a page still on an older release during promotion
  may call a newer handler.
- Module state a handler writes is not visible to the server-rendered page: SSR runs the plan's own server UI modules,
  separate instances from the handlers' modules in the same Worker.
- Module-scope placement marks are per module, not per helper or call: one marked helper in a shared UI file makes every
  component that imports the file a client component, and a root that imports the whole project hydrates the whole page.
- In compiled client code a statement in an imported file runs when one of that file's declarations first runs, which a
  branch not yet rendered delays; stock ESM runs it when the importer loads. A scope that holds only declarations runs on
  its first read, so an initializer's effect with no reader (`const timer = setInterval(tick)`) runs on no path. A file's
  effect imports run before the scopes it reads by name, whatever their source order.
- A function a module statement calls (`const made = Row(props)`) cannot read a name of its own file's scope before
  that scope's last statement has run; stock ESM runs that case. A patch that recreates two scopes that read each
  other fails the reveal (KST_ACTIVATION_TRANSACTION_FAILED); the page keeps its revision and the next cold boot evaluates both.
- A mixed page and handler file's browser projection drops the HTTP method handlers per top-level statement: in `const {
  x, y } = obj` a handler-only `x` stays when `y` stays (its initializer runs in both cases), and non-method named
  exports stay, as in every page file (`file-route-client-projection.ts`).
- The handler response's secret scan checks each later chunk together with the one before it, so a match spread over
  three chunks is missed, and bytes before a later-chunk hit have already left.
- After any action a route's `data` prop keeps its mount-time preload result: Router runs a level's preload once, at
  mount (`createRouteContext`); an action refreshes only tracked query reads.
- File pages load eagerly from the inlined manifest; generated lazy page imports wait for library-module qualification.
- File-route collision and profile checks run on every snapshot, not only on structural edits. The NF route
  operations, MCP source facts and `source-element-edit.ts` still find the `createRouter` table themselves instead of
  reading the shared route projection.
- A tab holds one long-lived request, its stream mux carrier, so six tabs of one project in one browser profile still
  fill Chrome's six HTTP/1.1 connections per host, and the sixth tab's requests wait.

## Decisions

- An app `Errored` that catches a component's code fault does not silence it: Karst publishes the report the
  component's boundary would have, so an `Errored` in a starter or a catalog component hides no bug from the authoring
  model. Rejected: no report under an app `Errored`, as in stock Solid.
- The generated Helm root's server `Errored` hands an escalated failure or an outcome question to the boundary above (a
  kernel option, `passEscalations`): Solid escalates a `Loading` failing before the shell to the nearest server
  `Errored`, where the root's would contain it and serve the whole page as a client render. Rejected: a root fault port
  that declines failed fragments the renderer had not yet reported, which still fails the render when the root is
  waiting on the entry's own read as the section fails.
- The server reports a throw an app `Errored` caught during SSR to the authoring model by attaching it to the
  document's first render report at the attempt's cursor (`serverCaught`), since the browser keeps that fallback and
  reports nothing (`held`). Rejected: a browser re-report, which fails the hydration reveal; and driving the event log
  from the `ui-bootstrap-handled-error` activity event, which fires before the new document subscribes.
- A managed read that could not reach the server shows Karst's "Could not load." fallback and reports the cause as a
  system fault. Only
  KST_SERVER_OPERATION_OUTCOME_UNKNOWN is an availability cause: KST_SERVER_TRANSPORT_UNAVAILABLE is a host refusal a
  retry repeats, and KST_SERVER_DEADLINE_EXCEEDED's registry fault is `user` (the server function ran too long).
- A route operation without a `createRouter` table refuses (KST_ROUTER_TABLE_MISSING); a stray `defineRoutes` export is ordinary, as
  eject renders only the entry's Router. Rejected: converting the entry to routes.
- A single-flight request names its route: the client sends Router's match, root to leaf with each level's params, and the host checks it against the sealed route tree. The `Referer` this replaced was client material too, so a forged route reads only what a direct query could. Rejected: matching on the server by running the route modules in a worker, which browser Node cannot host.
- The host starts single-flight reads synchronously inside the request event, because browser Node carries no request context across an `await`. Rejected: Router's `createFlightDataCollector`, which awaits before its preloads and so loses the event there.
- Solid's deferred hydration stays off: `hydration.outcome` and patch landing assume islands mount at adoption, and deferral's timing is untested, though no failure was observed. The cost is its unmeasured startup gain and a dependency on the `@internal` `setDeferredHydration`, rechecked each re-pin.
- A patch that recreates or removes a class scope [reloads the document](#reload-continuity). Rejected: a runtime walk
  re-pointing carried values' prototypes.
- [Decoding an accepted server artifact](#server-artifact-and-deploy-wire) trusts its bytes: admission ran at acceptance. Rejected: re-admitting on every decode.
- A client image is named by the admitted compiler's authority id, not by the byte hash of a linked whole-project module, so an island publication links and stores no whole-project module and a server-only edit, server body edits included, leaves an unchanged island image alone.
- The cold module does not name the interpreted NF record; the compiler execution id does, so an interpreted edit keeps
  the cold module's bytes. Rejected: a trailing record comment in the cold module, which made every interpreted edit
  send, store and fetch a new cold module.
- [Compiled client code](#client-manifests) names server operations by source key, so a server body edit promotes
  without a reload. Rejected: ids in island code, which reloaded on every body edit.
- `For` rows are identified by Solid's native row occurrence, not by a Karst walk of authored keys: the walk made
  selector calls native Solid does not make and merged distinct rows with equal keys. Caching selector results was
  rejected because native row creation makes no calls to fill it.
- Signal continuity tags the native call and seeds the fresh pair Solid creates before its first read, so Solid stays the only reactive runtime and a doubtful transfer resets with a report instead of blocking the update. A Karst-owned keyed cell was rejected because it reimplements Solid's primitives; a kernel-only creation hook because it needs creation order to tell two creations apart.
- [Published files](#publication) are stored once by content id. Rejected: embedding every file in each per-edit record
  behind caches: the cost is the writes and digests, which no cache removes.
- [Each installed specifier](#library-partition) has its own binding identity, so a new import keeps other bound
  programs. Rejected: one whole-bundle hash, which suspended such programs.
- A live host's activation reply, with a currency check, licenses the broadcast; the records follow in the tail. Writing
  records first was rejected because accepted history already redelivers an unacknowledged revision after restart.
- [Held-delivery retry](#delivery-sequence) backs off so transient faults heal; a permanent failure is recorded, so a
  host-killing successor cannot loop. Rejected: retrying only on restart or agent retry.
- Release libraries load as one partition, so importing one more catalog export adds modules without a reload or a
  second instance. A per-revision bundle was rejected: any import change replaced it.
- [Extension roots](#installed-packages-in-the-browser) a wildcard export reaches are built only when imported:
  `three`'s 1,500 took a 3-minute first start, past karstbox's 240 s limit. Cost: a change to the wildcard imports
  rebuilds the whole extension and reloads the page. Rejected: building all, a starter bundle carrying it (needs
  byte-equal producer and karstbox builds), a higher limit.
- [Partition](#library-partition) lazy keys and content digests name files by id (`name@version:path`), so npm and pnpm installs of one package set compile equal identities and module bytes. Rejected: hashing real install paths, which made 84 of 98 modules of the same packages differ between the two managers.
- [Partition and extension records](#library-partition) trust their stored hashes; decode refuses another Lucide
  generator version, whose bytes could differ from them. Rejected: hashing on read.
- Test and dev deployments serve every browser-port route to any network caller without Karst authentication; an
  application authenticates its own callers. A Karst endpoint surface with authentication modes and machine principals
  was rejected: nothing needs Karst to own those callers.
- A release carries its `PUBLIC_` values, and a page that already ran code follows changed ones in place only under the compiler's proof that no compiled code can hold one, since the update re-runs no compiled code; any other page reloads.
  Rejected: reloading every page that runs compiled code (an interpreted image still compiles its generated Router), and mutating the installed object, which code may hold.
- A save's `prepare-candidate` line is sent at its delivery's start, after history's phase 1: phase 1 runs synchronously, so of a line carrying the artifact and changed content (220 KB to 1.1 MB on a 64-page project) only the socket buffer (about 200 KB) left before it. Rejected: dropping retained ids from the line (still over the buffer) and yielding inside the commit for the flush (ties acceptance to a live host).
- A tab's feed, conversations and query-refresh streams run as virtual streams over one fetch response, in frames that
  name no carrier: three held requests per tab let two tabs fill Chrome's six connections per host, and a WebSocket can
  carry the same frames later. Rejected: one merged event vocabulary, a WebSocket now, a stream shared across tabs.
- The [page port](#browser-protocol) navigates by dispatching a link click and reads the outcome from which guard or Router took it, because shell code has no programmatic in-place navigation: Router's `navigate` exists only inside the app. Rejected: a port call into the Router, which the shell cannot reach.
- A client-rendered Router takes every same-origin link click, so the page port opens a path no route serves in place, as the app's not-found page, not by a document navigation. Rejected: matching the path against the route table first.
- A preview adding the first action answers it directly and lets its mappings wait for the save; installing a single-flight setup during the preview was rejected, since every end would have to tear it down and reinstall the saved one.
- A partial preview's fence is a project setting, off by default, because refusing the page's writes while a partial preview shows covers its data risk. Rejected: the fence always on, ruled out for the product because it makes the whole app take no input while a component streams; refusing only the partial component's own writes, which needs each call attributed to a component.
- A release ends an open preview that defined no entry slot the release drops as a displaced one, so the saved record does not re-run first: that re-run built state the release's update disposed at once, and ran authored code for a revision no page keeps. A page of a slot the preview defined that it mounted stays mounted for the release's update to render in place. It began as the workaround for a Solid 2.0.4 stall (a kept library instance waited on a disposed memo, so the update never committed), which upstream fixed in 2.0.5 (50a4bfd); the 2.0.5 repin keeps it for the halved runs. Rejected: re-running the saved record first.
- A newer preview takes over the entry slots an open preview defined when it adds them all, rather than the open preview being aborted first: that abort re-ran the saved record between two previews of a streamed write renaming a page's component, and the saved page's reads named server functions the applied server preview had dropped (KST_SERVER_OPERATION_IDENTITY_REFUSED, reported as KST_AUTHORED_CODE_FAILED). Rejected: the host serving such a call on the saved image, whose code the shared instance no longer runs.
- A preview overlay runs in an interpreter instance of its own over the slot module's import closure, so budget,
  lifetime, module state and server refusal hold by construction. Rejected: running it in the page's own instance, where
  each of three reviews found the page harmed by made-up props through a seam of the entry path.
