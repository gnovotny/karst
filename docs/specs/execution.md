# Execution

## Scope

Execution runs admitted project and program source on the client and the server. It owns:

- executor selection (compiled ESM or the interpreter, per host and per module), interpreter
  profiles (relaxed and strict), the ambient authority policies of the executors, and the
  normalized admission configuration they enter;
- the unified interpreter: instantiation, activation, invocation, metering, crossings between
  profiles and hosts, disposal, and state-preserving updates of interpreted code;
- the server module executor: Worker generations, server package selection and KST_SERVER_MODULE_UNAVAILABLE, the
  database packet port, invocation deadlines and the watchdog, executor permissions, in-place
  updates of the application's interpreted server code (KST_SERVER_STATE_RESET, KST_SERVER_MODULE_INIT_FAILED), and async context after
  a native `await` (KST_SSR_RENDER_FAILED `read-outside-render`, KST_ACTION_DURING_RENDER `unscoped`, KST_CALLABLE_OUTSIDE_INVOCATION);
- executing previews of an agent tool call's source intent and of local literal candidates;
- Programs: Program IDs, revisions, persistence and lifetimes, the name index, generation
  runs and their caps and deadline, independent client and server admission, requalification and
  suspension, saving, restore, promotion, mounting and replacement, and program style delivery;
- attached programs: the attachment execution selection, dormant hooks and their operations;
- the Solid kernel: the vendored Solid 2 runtime, its recorded change set, and the owned wiring
  (settling cap and reactive journal);
- the local-process lifecycle kernel that launches, proves ready and stops the application host.

What authors may write and what admission refuses as syntax, including authored `node:` imports
(KST_NODE_BUILTIN_IMPORT), is [Dialect](dialect.md)'s. NF, its linking and qualification (KST_EXECUTION_PROFILE_UNSUPPORTED,
KST_ADMISSION_ARTIFACT_MISMATCH, the partition manifest), NF records, units, the fuel step table and site identity are
[NF / IR](nf-ir.md)'s; this spec cites their refusal reasons where execution depends on them.
Preparation, the gate, correspondence evidence and interpreter preparation are [Preparation &
admission](preparation-and-admission.md)'s. Publication, host activation and process reuse, request
pins, client manifests, browser installation, SSR documents and source preview delivery are [Client
delivery](client-delivery.md)'s. Invocation journals, application transactions, packet
authorization, collections and `currentUser()` are [Data](data.md)'s and storage is
[Storage](storage.md)'s. Product-agent tools, source targets, working drafts, the streaming intent
decoder and conversations are [Authoring surface](authoring-surface.md)'s. `<Program>`, its handle
API, mount site context, templates and `await_program` are [Catalog](catalog.md)'s. Tailwind compilation
of program styles is [Styling](styling.md)'s. Configuration acceptance is [Project](project.md)'s;
the browser Node layer is [Browser runtime](browser-runtime.md)'s.

Packages:

- `packages/nf-core/src/`: `execution-selection.ts` (executors, profiles, admission
  configuration), `executor-policy.ts` (ambient authority policy), `nf.ts` (execution
  profiles and resource postures), `relaxed-ambient-table.ts` (the relaxed profile's exact
  ambient tables), `node-esm-intrinsics.ts` (the server module executor's Node globals),
  `shared-execution.ts`, `shared-execution-codec.ts`, `local-literal-candidate.ts`.
- `packages/nf-interpreter/src/evaluator/`: `interp.ts`, `instance-runtime.ts`, `relaxed.ts`,
  `relaxed-entry.ts`, `strict-data.ts`, `freeze.ts`, `live-brand.ts`,
  `relaxed-ambient.ts`, `meter.ts`, `invocation-frame.ts`, `occurrence-view.ts`, `cell.ts`,
  `slots.ts`; `src/record/`: `nf-projections.ts`, `shared-runtime.ts`,
  `shared-instance.ts`, `program-inline-server-view.ts`, `shared-bindings.ts`.
- `packages/authoring/src/`: `nf-partition.ts` (directive scan, module selection, SSR projection
  refusal), `publish.ts` (`BOUNDED_SERVER_NF_PROFILE`), `server-module-packages.ts`.
- `packages/client-compiler/src/compile/application-interpreter.ts` (the application's interpreted client code),
  `attachment-hooks.ts`, `attachment-support.ts`, `interpreted-attachment-support.ts`, `attachment-contract.ts`,
  `library-bundle.ts` (kernel wiring install); `src/server/ui-render.ts` (render scopes).
- `packages/client-runtime/src/`: `shared-client-adapter.ts`, `application-client.ts`,
  `interpreted-attachment-registry.ts`, `program-client-mount.ts`, `program-client-binding.ts`,
  `program-attachment-activation.ts`; `image/program.ts`, `image/reactive-journal.ts`,
  `image/single-instance.ts`, `image/unhandled-error.ts`, `local-preview-port.ts`.
- `packages/app-host/src/`: `module-executor.ts`, `module-executor-contract.ts`,
  `module-database.ts` (the worker side of packets), `nf-worker-runtime.ts`,
  `interpreted-install.ts`, `shared-server-instance.ts`, `shared-server-bindings.ts`,
  `program-server-admission.ts`, `program-server-instance.ts`, `program-server-diagnostics.ts`,
  `program-server-host-protocol.ts`, `program-server-host-routes.ts`, `metering.ts`, `narrow.ts`.
- `packages/project-service/src/`: `program-service.ts`, `-store.ts`, `-records.ts`, `-assembly.ts`,
  `-ids.ts`, `-lifetimes.ts`, `-generation.ts`, `-generation-store.ts`, `-reconciler.ts`,
  `-activations.ts`, `-streams.ts`, `-save.ts`, `-promotion.ts`, `-styles.ts`, `-attachment.ts`;
  `program-source-target.ts`; `attachment-coordinator.ts`, `attachment-selection-admission.ts`,
  `attachment-selection-store.ts`, `attachment-qualification.ts`, `attachment-correspondence.ts`,
  `attachment-authoring.ts`; `source-target-previews.ts`, `partial-component-projector.ts`;
  `project-lifecycle.ts`, `local-process-lifecycle.ts`, `local-process-manifest.ts` (its manifest codecs).
- `packages/atlas/src/`: `attachment-execution-selection.ts`, `interpreter-source-origins.ts`
  (the interpreter state correspondence); `packages/nf-core/src/attachment-binding-facts.ts`.
- `packages/browser-shell/src/program-controller.ts`, `attachment-activation-controller.ts`,
  `attachment-selection-holder.ts`, `local-preview-port.ts`.
- `packages/solid-kernel/` and `scripts/solid-kernel-vendor.mjs`.

## Contract

### Configuration

The keys below are accepted by [Project](project.md); this spec owns their behaviour. Each binds
at service startup; changing one requires a restart.

| Key | Default | Behaviour |
|---|---|---|
| `execution.defaultExecutor` | `{ client: "interpreter", server: "interpreter" }` (`DEFAULT_KARST_EXECUTOR`, `definition.ts`) | Executor per host for modules without an executor directive. A scalar `"esm"` or `"interpreter"` means both hosts. |
| `execution.interpreterProfile` | `"relaxed"` | Profile of interpreted modules without a profile directive. |
| `execution.nodeBuiltinImports` | `false` | Admits authored `node:` imports on a native project ([Dialect](dialect.md) owns the import rule). The browser runtime never records it. |
| `execution.attachmentHooks` | `false` | Compiles dormant attachment hooks (ESM) or registers them (interpreted client); see Attached programs. |
| `execution.reactiveJournal` | `false` | Installs the reactive journal at first boot; see Solid kernel. |

The `execution` object is closed: these keys plus `previews`, `partialComponentPreviews` and `partialPreviewFence`, which
[Client delivery](client-delivery.md) owns, and `runtimeTracking`, which
[Classifier](classifier.md) owns (`definition.ts`). A malformed value, or
the pair `{ client: "esm", server: "interpreter" }`, refuses KST_CONFIGURATION_INVALID (`unsupported-executor-pair`
for the pair).

`AdmissionConfigurationV1` (`execution-selection.ts`) is the normalized, persisted subset that
admitted artifacts depend on; optional fields are recorded only at their non-default value.
`parseAdmissionConfigurationV1` refuses unknown or non-data fields. Preview, authoring-protocol,
draft, repair and confirmation preferences are not part of it.

### Executor selection

`ModuleExecutor` is `"esm"` or `"interpreter"`; `InterpreterProfile` is `"relaxed"` or `"strict"`.

`resolveModuleExecutionSelection` resolves one module from its own directive prologue and its
owner, never from an importer:

| Owner | Directive | Executor (client, server) |
|---|---|---|
| Project | none | project default per host |
| Project | `"use interpreter"` | interpreter, interpreter |
| Project | `"use esm"` | esm, esm |
| Program | none or `"use interpreter"` | interpreter, interpreter |
| Program | `"use esm"` | refused `program-esm-directive` |
| Either | both executor directives | refused `conflicting-execution-directives` |

The profile directives are `"use strict-profile"` and `"use relaxed"`; their prologue
representation is [NF / IR](nf-ir.md#representation)'s. A profile directive does not by itself
select interpretation. Opposing profile directives, or a function-scoped profile selection,
refuse with a coded repair. Profile precedence: the module's directive, then (program only) the
saved program profile override, then the project default, then relaxed. One module has one profile
on every host projection; an importer cannot specialize it or create another same-host state owner.
Native dependencies keep their existing owners. Each qualified host projection binds its total
module-profile selection, exact links and host placement into executable identity.

### Execution profiles and resources

| Profile id | Where | Meaning |
|---|---|---|
| `unified-interpreter/v1` (`SharedNfExecutionProfile`) | Every interpreted projection, either owner | Source owner, projection, defaults, program profile, per-module profiles, the relaxed and strict member profiles, host binding rows and call grants. The execution id hashes the record id, the digest of its encoded bytes (`shared-execution-codec.ts`) and the external targets. |
| `relaxed/v10` (`RelaxedNfExecutionProfile`) | Relaxed member | Relaxed crossings, live-value ABI `live-value/1`, call ABI `linked-call/1`; the ambient tables are part of its meaning. Revisions of earlier ids refuse at requalification. |
| `bounded-nf/server-v1` (`NfExecutionProfile`) | Strict member, server only | `interpreterAmbientAuthority: "none"`, external targets trusted as permissive server modules, capability policy `policy/default`. |

Resource postures (fuel, allocation units, wall deadline; metering deterministic on one host; one activation meters every module's initialization):

| Posture | Activation | Invocation |
|---|---|---|
| Application server, strict and relaxed (`publish.ts`, `nf-partition.ts`) | 1,000,000 / 1,000,000 / 1 s | 1,000,000 / 1,000,000 / 5 s |
| Program server (`program-assembly.ts`) | 10,000 / 10,000 / 1 s | 100,000 / 100,000 / 5 s |
| Program client | 10,000 / 10,000 / 1 s | 1,000,000 / 1,000,000 / 5 s |
| Application relaxed client (`application-interpreter.ts`) | 250,000 / 100,000 / 5 s | 1,000,000 / 1,000,000 / 5 s (`RELAXED_CLIENT_INVOCATION_RESOURCES`) |

The module executor's ESM wall deadline is `residueDeadlineMs` (5 s), with a 100 ms watchdog grace
(`MODULE_EXECUTOR_WATCHDOG_GRACE_MS`); a UI render has a 35 s watchdog (`UI_RENDER_WATCHDOG_MS`).

### Ambient authority policies

`ambientAuthorityPolicyForTop` (`executor-policy.ts`) derives each normalized top level's policy
from its kind and server tier; no authored flag selects it:

- `compiled-client-open`: ordinary browser authority for client code, a class's members included.
- `server-module-permissive`: Node ambient authority for server functions and server-module
  exports; Karst capabilities stay narrowed.
- `injected-only`: everything else; effects only through injected capabilities.

The policy is a static classification read by normalization, print, effects analysis and closure
placement; it grants nothing at run time: the executor and its ambient table grant authority.

An undeclared free read is a global of its tier or unbound:

- Normalization checks every free value read of a module after import planning (`unboundFreeReadOf`,
  `nf-transform/src/project.ts`): component bodies, the top level of client, `"use esm"` and `"use
  interpreter"` modules, `typeof x`, the head of a JSX member tag (`zz` in `<zz.Foo />`) and
  retained source alike. A read that no import, module declaration or synthesized provider import
  binds must be a global ([Authoring surface](authoring-surface.md#auto-repair-1)); otherwise it
  refuses KST_UNRESOLVED_IDENTIFIER `declare-element-reference`, `require` and `status` included. `arguments` and a
  free capability name (`drizzle`, `Storage`, `currentUser`, KST_SERVER_FUNCTION_INVALID) keep their own refusals. An
  NF edit runs the same check, so its refusal names the operation that inserted the read.
- A server body reads only `NODE_ESM_INTRINSICS`, which holds the relaxed server table too, and the
  language values; browser globals such as `document` and `confirm` refuse KST_UNRESOLVED_IDENTIFIER there. A server
  body is a `"use server"` function or callable, an inline `"use server"` function, a function value
  a `"use server"` module exports (`export const load = async () => …`), or an exported HTTP-method
  function or function value (`GET`, `POST`, …) declared in a file under the routing directory.
- `NODE_ESM_INTRINSICS` (`nf-core/src/node-esm-intrinsics.ts`) holds only the Node worker globals
  every supported Node defines (`package.json` engines: 24.15+ and 26), so admission never depends
  on the host: Node 26 additions such as `localStorage` and `Temporal` refuse in server code.
- Closure analysis (`nf-core/src/closure-analysis.ts`) then judges a global against the reading
  executor's own table. Only in `injected-only` code does it defer a capability namespace (an
  ambient-authority root such as `fetch`, or a catalog roster name) to the ambient-authority check;
  on the default tiers it defers only a Node worker global namespace (such as `process`), whose
  placement KST_CLIENT_READS_PROCESS judges. Any other read refuses KST_INLINE_HANDLER_INVALID `unresolved-ref` unless the tier's
  table admits it (the pinned open-client ambients, or `NODE_ESM_INTRINSICS` in an evaluated
  server-module export). Normalization's JSX-reference seam (`isDeferredCapabilityNamespace`)
  defers only an ambient root that some default tier admits as a global.

### Identities

All ids are BLAKE3 over canonical, domain-separated bytes.

| Id | Commits to | Excludes |
|---|---|---|
| Program ID | A lowercase kebab slug of 1–64 bytes. Ephemeral ids are host-minted: up to four prompt words (39 bytes), prefixed `program-` when the slug does not start with a letter, plus a 16-hex random suffix; a collision with any marked, live, recorded or durable id re-mints; after 8 attempts in total (`MINT_ATTEMPTS`, `program-ids.ts`) the create fails with an uncoded `Error`. | — |
| Program revision (`mpr1_b3:`, domain `program-revision-v2`) | Program id, scope, project instance, base revision id, canonical material (`ProgramMaterialV1`), the saving source-target invocation key or null. | Persistence, the admission selector (`admittedAgainst`), the writer (`origin`), generation provenance and conversation links. |
| Compatibility (`mpc1_b3:`) | Revision id and the exact accepted revision and record ids. | — |
| Program material (`ProgramMaterialV1`, `program-assembly.ts`) | Modules (path, text, directives, NF id), owners, server entries, native query sources, cross-host and external links, environment rows, unbound imports, style candidates, client library closure, catalog evidence, admission configuration, program profile, shared and relaxed profiles, the attachment contract when attached. | — |
| Attachment composition witness (`acw3_b3:`) | The accepted record id and roster id of one accepted occurrence, qualified program revisions with each one's host site ref, placement and binding contracts, hook ABI. | Host incarnation, scope. |
| Attachment execution selection (`aes1_b3:`) | One composition in one project scope, host incarnation and epoch, with its expected predecessor. | — |
| Module executor ABI | `module-executor/2`; the environment ABI adds interpreter ABI, Node/V8/module/N-API versions, platform, architecture, Solid kernel, Router, drizzle-orm, esbuild and catalog versions, and the invocation context mode. | — |

### Module executor

`ModuleExecutor` (`module-executor.ts`) owns server execution in one host process. Per published
image it prepares a `PreparedVersionExecution` whose `publish()` returns one
`ModuleExecutionDisposition`:

- `none`: the image has no server modules, server NF record or UI lane (a program activation starts its Worker);
- `reused`: the predecessor's Worker and module state serve the image unchanged;
- `updated`: the Worker's interpreter instance or ESM server modules
  ([re-import](#in-place-server-module-re-import)) were updated in place; the Worker and its
  `instanceId` are the predecessor's;
- `created`: a new Worker generation serves the image, with an optional `stateReset` (KST_SERVER_STATE_RESET).

`discard()` drops an unpublished preparation; the predecessor keeps serving. Invocations,
program activations (`activateProgram`, `updateProgram`, `invokeProgram`) and UI renders address
an image key; `disposeVersion` drains and retires one image. Every unavailable state is a
`ModuleUnavailableError` (KST_SERVER_MODULE_UNAVAILABLE) with a closed `reason`: `invalid-layout`,
`package-unavailable`, `activation-failed`, `worker-crashed`, `version-not-loaded`,
`route-not-loaded`, `disposing`, `disposal-timeout`.

The invocation context mode is `node-async-local` for Node emission and `explicit-browser` for the
browser emitter ABI `server-module-emitter/6+browser-explicit/2` (browser runtime).

### Program service

`ProgramService` (`program-service.ts`) is the only writer of program state. Its
operations, each with the program's target, expected head and retry identity:

- `prepareSubmission` then `savePrepared`, or `create` and `update` in one step: prepare a complete
  candidate and settle (ephemeral) or save (durable) it. Head conflicts are KST_PROGRAM_HEAD_CONFLICT `exists` ·
  `missing` · `stale-head`. A request names no scope or owner ([lifetime](#program-lifetime-and-names)).
- `applyNfOperations` and the template fill operations (`fillTemplate`, `fillTemplateSet`,
  `prepare*` forms, `applyTemplateFillSet` into a draft): prepared alike from the exact head's NF.
- `prepareProgramProfile`: re-admits complete source with a set or cleared program profile
  override for `savePrepared`.
- `saveEphemeral`: makes a live ephemeral program durable under the same id, copying every catalog
  record its memory store holds; `saveUncertain` and `settleSave` resolve an uncertain save from the
  durable store; `programEnded` drops an ended program's memory store and retained NF.
- `prepareRequalification`, `judgeRevision` (the verdict for any revision without writing) and
  `settleRequalification`: used by the reconciler and the activation owner.
- Reads: `open`, `list`, `history`, `revision`, `interpreted`, `compatibilityFor`, `suspensionFor`,
  `retainedNf`, `heldNf`, `ended`, and `persistence(programId)` (`ephemeral` while the program is
  live in memory, else `durable`); `observeChanges` reports saves and settlements.

Restore runs through the program ingress and workspace (`program-ingress.ts`, `program-workspace.ts`),
which re-admit the retained revision and save a successor. Results distinguish settled unsaved, saved,
and the revision actually running.

### Program store

Durable state lives under `.karst/state/programs/` (`program-store.ts`, format 7):

| Path | Kind |
|---|---|
| `units/<unitId>.json`, `records/<nfRecordId>.json` | Immutable, create-only, content-addressed NF units and records of the client and server projections. |
| `catalog-records/<digest>.json` | Immutable, create-only catalog records ([Catalog](catalog.md#template-instances)) the program's source names by `r:` digest; never deleted. |
| `revisions/<revisionId>.json` | Immutable revision records: material, base, `admittedAgainst`, interpreted record ids, `origin` (`author` · `requalification`), `invocation` (the source-target save's invocation key, or null; part of the revision id). |
| `compatibility/<compatibilityId>.json` | Immutable verdict of one revision at one selector. |
| `programs/<programId>.json` | The mutable head pointer, name and, exactly for a `user` program, `ownerUserId`; the only commit point. |
| `suspensions/<programId>.json` | Mutable, separate from the head. |
| `generation/` | Generation records with the Program ID marker (persistence, creating invocation and a `user` program's owner) and the run (`startedByUserId` when signed in). |

### Attachment execution selection

`attachment-execution-selection.ts` defines V1 operations `insert-before`, `insert-after` and `replace-handler`;
placement cases `static-sibling` and `parent-tail`; binding uses `read`, `call`, `assign`. Pages install only
host-delivered selections (`installAttachmentSelectionV1`). A host (component body or control-flow row callback) is
named by the site ref of its declaration's or control element's row in contracts, the selection store, KST_ATTACHMENT_SCOPE_BINDING_INVALID,
KST_ATTACHED_PROGRAM_SPANS_HOSTS, discovery and `AttachmentEntryV1.host`; the ESM host ordinal (`_$attach` index, reveal positions) is hook ABI.

Binding facts come from NF alone: `attachmentDeclarationFactsV1` (`attachment-binding-facts.ts`) answers the
declaration-local bindings visible at a position of a declaration's printed client NF, innermost first: name, declaring
row (the one statement row with the declaring statement's content id), kind, assignability, binder position.
Slot-function parameters take the declaration's row, those of a single-render control's only row callback its element's
row; other parameters and loop binders have none and are unaddressable on both executors, and a control with several row
callbacks hosts none (`no-owner-scope`). A hooks-on compile job missing the job store gets its hosts' facts outside the
job key (`emit-revision-core.ts`), from which the identity transform builds each host's accessor and support-table row
(`attachment-hooks.ts`, under the executable owner authority); a host without facts fails (KST_CLIENT_COMPILE_FAILED). Kinds:

- the declaration form: `let`, const value, function, parameter (props, `For` item and index);
- a `const` initializer whose callee resolves through ordinary scoping to a Solid kernel export: `createSignal`,
  `createStore`, `createOptimistic` and `createOptimisticStore` map array-pattern positions 0 and 1 to getter or store
  and setter roles, a function-literal first argument selecting the derived form; `createMemo`, `createProjection` and
  `useContext` have one form;
- `opaque`: any other binding form (a catch binder, a function expression's name, a Router declaration), an optional
  call, any other initializer evaluating a call, `new`, `await`, `yield` or tagged template outside nested functions, a
  first argument of unknown form (identifier, member, call), a whole-tuple binding or another pattern position.

### Solid kernel

`@karst/solid-kernel` is a copied tree of Solid 2 and the published `@solidjs/web` at the pin in
`upstream/UPSTREAM.json` ([Environment](../ENVIRONMENT.md#solid-fork-karstsolid-kernel)).
Karst-owned files are listed under `karstAuthored`; `types/` is generated.

The owned wiring (`signals/src/wiring/`, hooks in `types.ts`) is one slot claimed with
`claimWiring` and released with `releaseWiring`. Two installers use it: `installSettlingCap`
(`settling-cap.ts`) and `installJournal` (`journal.ts`).

### Host lifecycle kernel

`ProjectLifecycleKernel` (`project-lifecycle.ts`) runs one runtime-profile adapter (the local
process, `local-process-lifecycle.ts`) under the project lease:

- `inspect()`: `absent` · `stopped` · `active`, with generation and active binding.
- `reconcileAccepted(publication)`: `active` · `idempotent`, with the active binding and an
  optional delivery tail (`persist`, `retire`, `waitForActivationRow`).
- `stop()`: `stopped` · `idempotent`.
- `inspectSnapshot()`: the same statuses, read without waiting for a reconciliation or changing the record; status
  reads it.

A new lease takes over the previous run's record at its first lifecycle operation: it stops the runtimes the record
names, proves them absent and records `stopped`. A start that holds serving runs none, so until then
`inspectSnapshot()` reads that record as `stopped` once each runtime it names is proved absent (`runtime-unproved`
until then). A record of another lease after this lease has written or read its own is `lease-mismatch`.

Every failure is KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN with a closed reason: `lease-mismatch`, `record-conflict`, `freshness-unproved`,
`profile-evidence-invalid`, `candidate-failed`, `candidate-failed-after-shape-activation` (repair
`retry-candidate-start`), `candidate-cleanup-failed`, `runtime-unproved`; `priorActiveRetained` says whether the prior
runtime still serves. The record shape is [Client delivery](client-delivery.md)'s. The adapter's `applyEnvironment`
answers an [environment change](project.md#environment-changes)'s outcome and never fails.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE | Server code reads a package with no server copy (`karst` client entries, `@solidjs/signals`); repair `move-client-import-out-of-server-code`. |
| KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE | A top-level statement of a module no server code imports changes state the server reads; repair `move-load-time-write-to-server-code`. |
| KST_FUEL_EXHAUSTED / KST_ALLOCATION_EXHAUSTED | Fuel / allocation exhausted; evaluation aborted, node quarantined. An application server entry (server function, query or HTTP entry) that exhausts its fuel answers KST_FUEL_EXHAUSTED with repair `reduce-iteration-or-split-node` `{reason: "fuel-exhausted", modulePath, exportName, budget, directive: "use esm"}` and a message offering less work per call or `"use esm"` on that module (`entryFuelExhausted`, `nf-worker-runtime.ts`); server answers and the client decoder rebuild it from those params (`serverFuelExhaustedDiagnostic`, `server-operation`). |
| KST_FROZEN_VALUE_MUTATED / KST_UNBOUND_IDENTIFIER_AT_RUNTIME | Write to a frozen or read-only value / unbound identifier; a read before declaration throws a catchable `ReferenceError`. |
| KST_INTERPRETED_FORM_UNSUPPORTED | Uncatchable: a Karst limitation (a form or native member the interpreted tier does not implement), a crossing refusal (including a strict rebuild, `rebuildIn`, that cannot copy a host value) or an internal or uncoded host fault. Also the cause code an uncaught native-equivalent runtime error reports (Profiles and crossings). |
| KST_INTERPRETER_EVALUATION_INVALID / KST_APP_RETIRED_CALLBACK | Malformed IR or evaluation, or a call through a superseded or retired run (`superseded-run`); a `const` write throws a catchable `TypeError` / page code called a closure of a retired component run that module state kept; only that call failed (a notice, once per run, `{declaration}`). |
| KST_EVALUATION_DEPTH_EXCEEDED | Depth bound: closure recursion 256, tree-walk nesting 1,000, nested host-to-interpreted entries 128 (`MAX_ENTRY_DEPTH`, overridable as `maxEntryDepth`; `interp.ts`). |
| KST_PROTOTYPE_MEMBER_AT_RUNTIME | Forbidden key or code-evaluating constructor (Profiles and crossings). |
| KST_CLOCK_UNAVAILABLE / KST_CALLABLE_HANDLE_INVALID | The evaluation context has no clock / interpreted callable handle of a foreign or retired instance. |
| KST_RELAXED_VALUE_AT_STRICT_CROSSING | A relaxed value cannot enter strict execution: a value a relaxed program instance minted reached a strict crossing; the `strict-data/v1` adapter met a function, accessor or uncopyable value (`strict-data.ts`); or a strict call into relaxed execution has no exact grant (`instance-runtime.ts`). |
| KST_HOST_STACK_EXHAUSTED / KST_VALUE_HAS_NO_TEXT | The host stack ran out during interpreted evaluation: in the evaluator's own frames inside nested entries below the entry bound, or in a host call, host callback or conversion it makes (uncatchable) / a value with no exact interpreted text (a function, an imported binding inside a value) reached string conversion. |
| KST_CLASS_INSTANCE_AT_STRICT_CROSSING | A class instance, or an object whose prototype chain below its root defines an accessor, reached a strict crossing (`rebuildIn`, the `strict-data/v1` adapter); repair `pass-plain-data-to-strict`. |
| KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS | Capability reach outside the declared envelope (`narrowCtx`): a program route, or a project route unless `admission.effectsAnalysis: false`. |
| KST_SETTLING_ROUND_LIMIT_EXCEEDED / KST_DUPLICATE_REACTIVE_LIBRARY / KST_UNCAUGHT_REACTIVE_ERROR / KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER / KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED | Settling-round cap exceeded; the document halts permanently / two reactive library instances in one document / an authored component or node threw, whether its component's boundary, an app `Errored` or no boundary caught it / a reactive error escaped every authored boundary with no slot owner / reactive journal could not record within its active limit; Solid keeps running. |
| KST_LOCAL_PREVIEW_MISMATCH | Local preview mismatch: the saved release's unit is not the committed candidate's; local previews are off for the page. |
| KST_SERVER_ARGUMENTS_INVALID / KST_SERVER_DEADLINE_EXCEEDED / KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED | Request arguments refused, including a payload missing an authored parameter's field / server invocation deadline exceeded / per-request allocation ceiling exceeded. |
| KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN / KST_CAPABILITY_USED_OUTSIDE_REQUEST | Lifecycle isolation or cleanup proof failed / request-scoped host call with no active native-module request. |
| KST_AS_SYSTEM_REFUSED / KST_WORKER_INVOCATION_ACCESS_MISSING / KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED / KST_ARGUMENT_PROJECTION_PARAMS_INVALID | `asSystem` in a strict module or a non-author's program / auth is enabled and an invocation names no caller; nothing ran / route argument projection version missing or unsupported / projection `params` malformed. |
| KST_SERVER_MODULE_UNAVAILABLE / KST_WORKER_TARGET_UNAVAILABLE | Server module unavailable (reasons above) / interpreted external slot target refused: `partition-missing`, `export-missing`, `export-not-callable`, `call-abi-mismatch`. |
| KST_SERVER_SUCCESSOR_BASIS_MISMATCH / KST_SERVER_STATE_RESET / KST_SERVER_MODULE_INIT_FAILED | Server successor basis is not the saved image's record / interpreted server state reset at publication (a new Worker generation) / interpreted server module initialization threw (`initialization-threw`, load-time work past the activation fuel included) or missed its deadline (`deadline-exceeded`, in-place only), a user fault with repair `fix-server-initializer`: an in-place update reverted, or a fresh instance installed nothing and its held delivery carries the repair (`nf-worker-runtime.ts`); a system-fault throw keeps its own code. |
| KST_CONFIGURATION_INVALID | Configuration refused, including the refused executor pair. |
| KST_SSR_RENDER_FAILED / KST_ACTION_DURING_RENDER | SSR render failed in authored code; `read-outside-render` covers reads after an owner-less `await` / managed action during UI rendering; `unscoped` after an owner-less `await`. |
| KST_PROGRAM_HEAD_CONFLICT / KST_USER_PROGRAM_REQUIRES_AUTH / KST_PROGRAM_STORE_RECORD_INVALID / KST_PROGRAM_SAVE_UNSETTLED | Program head conflict / scope refused / program store refusal (malformed, foreign, tampered or missing record or unit) / save not settled (`not-committed` or `unknown`). |
| KST_PROGRAM_SERVER_BINDING_REFUSED | Program activation binding refused (`program-server-diagnostics.ts`): `target-mismatch` (an external target or native query source is not the pinned source image's own export), `activation-reused`. |
| KST_PROGRAM_LINK_REFUSED / KST_PROGRAM_SUCCESSOR_REQUIRED / KST_PROGRAM_PACKAGE_NOT_PROVIDED / KST_PROGRAM_IMPORT_NOT_BINDABLE / KST_PROGRAM_DECLARES_COLLECTION / KST_PROGRAM_ACTIVATION_NOT_STARTED / KST_PROGRAM_SERVER_INIT_FAILED | Program application link refused / revision runs only through a qualified successor (`successor-required`) / package import refused (`missing-dependency`) / import not bindable by a program (`node-builtin`, `server-package-unsupported`, `client-package-unsupported`, `client-export-unsupported`, `capability-unsupported`) / program module declares a collection (`canonical-schema-owner`) / program activation not started: `source-image-not-loaded`, `source-image-retiring`, `executor-unsupported`, `handshake-malformed` / program candidate initialization failed; the candidate is disposed: `initialization-threw`, `deadline-exceeded`. |
| KST_PROGRAM_DISPATCH_REFUSED / KST_CALLABLE_OUTSIDE_INVOCATION / KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED | Program server dispatch refused: `unknown-activation`, `retired-activation`, `unknown-entry`, `pin-width-shed`, `superseded-entry`, `abandoned-in-flight` (the call ran; its outcome is unknown) / an interpreted server callable ran outside its invocation (`no-invocation`, `drained-invocation`) / server-projection construct the runtime does not execute: `jsx-unsupported`, `environment-unsupported`. |
| KST_PROGRAM_CLIENT_BINDING_MISSING / KST_PROGRAM_CLIENT_RENDER_REFUSED / KST_PROGRAM_CLIENT_JSX_UNSUPPORTED / KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED / KST_PROGRAM_CLIENT_ENTRY_INVALID | Program client binding target unavailable (`library-unavailable`, …) / render refused by the host (`hydration-active`, …) / client JSX form refused: `children-attribute`, `text-content-with-children`, `ref-not-assignable`, `component-not-callable` / client resource exhausted: `allocation-exhausted`, `deadline-exceeded` / program client entry refused. |
| KST_PROGRAM_ACTIVATION_NOT_READY / KST_PROGRAM_IMAGE_NOT_CURRENT / KST_PROGRAM_SUSPENDED / KST_PROGRAM_RECONCILIATION_FAILED / KST_PROGRAM_ROW_OUTSIDE_ISLAND / KST_PROGRAM_CALL_VALUE_NOT_JSON | Activation not ready / requested image not current (`image-not-current`; reload the current release) / program suspended / reconciliation fault / program client roster row outside an island document's closure (`outside-island-closure`); the same program binds on a whole-root page / a program call's argument or result is not exactly representable as JSON: `argument-not-json`, `result-not-json`. |
| KST_PROGRAM_SERVER_UPDATE_REFUSED | Program server in-place update refused; nothing applied: `image-mismatch`, `profile-changed`, `modules-changed` (a target module that is not a root file), `module-statement-changed`, `module-state-written`, `class-changed`, `roster-changed`, `update-in-progress`, `invocation-in-flight`. |
| KST_INTERPRETED_CLIENT_UPDATE_REFUSED | Interpreted client update refused by the host; the running revision keeps running: `activation-mismatch`, `preview-basis-mismatch`, `image-mismatch`, `instance-inactive`, `update-in-progress`, `state-origin-ambiguous`. |
| KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE | Interpreted client revision cannot update in place; the host mounts it fresh: `modules-changed`, `module-statement-changed`, `module-state-written`, `class-changed`, `roster-changed`, `profile-changed`, `entry-removed`. |
| KST_PROGRAM_CLIENT_UPDATE_FAILED / KST_APP_CLIENT_UPDATE_FAILED / KST_PROGRAM_PREVIEW_BUSY / KST_PROGRAM_PREVIEW_HEAD_MOVED / KST_PROGRAM_PREVIEW_REVERT_FAILED / KST_PROGRAM_PREVIEW_REQUEST_INVALID | Interpreted client in-place update failed and reverted: `component-failed` (a re-run component threw; never a managed read's failure, [Client delivery: Limits](client-delivery.md#limits)), `rebind-failed`, `removed-component-live`, `replaced-component-live` / the same for an application page (`fix-client-update`) / program preview stream busy: `stream-busy`, `server-entry-unsaved`, `stream-running` / stream's expected head moved (`expected-head-moved`) / mount not reverted (`revert-failed`) / stream request invalid: `stream-unknown`, `outcome-invalid`. |
| KST_PROGRAM_GENERATION_REFUSED / KST_PROGRAM_GENERATION_RECORD_UNREADABLE / KST_PROGRAM_GENERATION_UNSAVED | Generation lifecycle refused: `busy`, `project-run-cap`, `not-retryable`, `run-not-running`, `generation-unavailable` / generation record unavailable / generation turn ended without a proven own save. |
| KST_PROGRAM_ENDED / KST_PROGRAM_PERSISTENCE_REFUSED | Program ended (terminal) / program persistence refused: `caller-named-id`, `persistence-mismatch`. |
| KST_ATTACHMENT_SELECTION_MALFORMED / KST_ATTACHMENT_SELECTION_STALE / KST_ATTACHMENT_SELECTION_HOST_MISMATCH / KST_ATTACHMENT_SELECTION_PREDECESSOR_MISMATCH / KST_ATTACHMENT_HANDLER_CONFLICT / KST_ATTACHMENT_OPERATION_UNSUPPORTED / KST_ATTACHMENT_HOOKS_OFF / KST_ATTACHED_PROGRAM_UNQUALIFIED / KST_PAGE_REFUSED_ATTACHMENT_SELECTION / KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED / KST_ATTACHMENT_ENTRY_NOT_EXPORTED / KST_ATTACHMENT_SCOPE_ESCAPES / KST_ATTACHMENT_SCOPE_BINDING_INVALID / KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING / KST_ATTACHED_PROGRAM_SPANS_HOSTS / KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST | Attachment selection: malformed, stale or foreign, host mismatch, not the successor, conflicting handler replacements, operation unsupported, hooks off, not qualified by program evidence, refused by the page / attachment contract: anchor unsupported by its executor, entry unavailable, scope escapes its entry, scope binding refused, no support facts, several hosts, suspended by requalification. |
| KST_ATTACHMENT_SUSPENDED, KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE, KST_ATTACHMENT_FACTS_WRITE_UNSETTLED, KST_ATTACHMENT_REQUEST_REFUSED, KST_ATTACHMENT_SUSPENDED_HOOKS_OFF, KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED, KST_ATTACHMENT_FACTS_STORE_FAILED, KST_ATTACHMENT_OPERATIONS_INVALID, KST_ATTACHMENT_REQUEST_STALE, KST_ATTACHMENT_REFUSED_HOOKS_OFF / KST_ATTACHED_PROGRAM_OWNER_FAILED, KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS, KST_ATTACHED_PROGRAM_CONTINUITY_LOST, KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE, KST_ATTACHED_REVISION_NOT_EXECUTING, KST_ATTACHED_PROGRAM_START_FAILED, KST_ATTACHED_PROGRAM_UPDATE_REFUSED, KST_ATTACHMENT_SUCCESSION_ABORTED, KST_ATTACHED_PROGRAM_RETIRED_CALLBACK | Attached program suspended / requalification unavailable / selection facts write unsettled / request refused / suspended by the setting / suspended on a disconnected basis / selection facts store fault / operations to re-declare / stale request / hooks off / attached program on the page: failed in one owner, owner ambiguous (the base renders its host twice at one position), continuity lost (a notice), operation refused, revision not executing, could not start, update refused in place, succession aborted, retired-run callback refused. |
| KST_COMPOSED_EXPORT_UNSUPPORTED / KST_CLIENT_STATE_RESET | Composed export refused / a client state site has no admitted successor correspondence and resets. |

## Rules

### Selection and admission

- A selected interpreter never falls back to ESM. Admission gives it or a coded refusal with repair.
- Server tier is declared, never inferred from a function's callers, bind edges or capability
  reads (`nf-core/src/tier.ts`). A function or module `"use server"` directive marks server
  ownership: the module-scope `FuncDecl` carries the `server` tier atom, which moves its content
  id, and under a module directive every exported declaration carries its server atom. An
  unmarked module-scope function is client and is never published as a server route.
- Strict interpretation covers the bounded server profile only. A strict client module refuses
  KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-projection`.
- Under `delivery.ssr`, every module reachable from an SSR rendering root through rendering edges
  must be ESM on both hosts; an interpreted one refuses KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-projection`, whose
  repair names `execution.defaultExecutor: "esm"` or the module's `"use esm"` (`nf-partition.ts`).
  Server-only modules and server imports are transport boundaries, not rendering dependencies. The
  refusal runs in preparation, including startup admission, before serving.
- Startup admission (`admitProjectStartupConfigurationV1`, `startup-admission.ts`) admits a
  successor when the admission configuration or installed authority differs from the head's
  ([Project: Service lifecycle](project.md#service-lifecycle)). A refused one accepts nothing, and
  an earlier artifact never runs under the new settings.
- Every interpreted projection includes a shared helper with its own resolved profile. Each host
  owns a separate instance; same-host importers of any profile share one, and none is specialized by
  importer. Host-specific references must qualify in every projection that reaches them.

### Profiles and crossings

- **Relaxed.** Host references cross as the same live objects in both directions, `this`
  included; interpreted values passed to host code are not frozen. Lookup of a free name resolves
  only through the profile's exact ambient table; undeclared assignment refuses.
  - The client table holds every browser value global a compiled client module sees
    (`BROWSER_VALUE_GLOBAL_NAMES` minus `eval` and `Function`) plus the standard rows; `globalThis`
    is the realm's global object. A row the realm holds as an accessor, or lacks, is read at each
    use, so a missing one throws the native `ReferenceError`.
  - The server table holds the standard rows, the Fetch types (`Request`, `Response`, `Headers`, `ReadableStream`,
    `Blob`, `File`, `FormData`), the client's authority-free intrinsics (encoding, typed arrays, `Reflect`, `BigInt`,
    weak collections), no timers or `Proxy`, a frozen `globalThis` over the same table, and `process` as frozen `{ env
    }` copied at instance creation. Both records are closed: a read of a key one does not own
    (`process.getBuiltinModule`) refuses KST_INTERPRETED_FORM_UNSUPPORTED; `process.env` is not closed, so a missing variable reads `undefined`.
    Only `env` differs between project and program source: for an interpreted project module it holds only the variables
    the project `.env` defines ([Project environment](project.md#project-environment)), never the service's own; for a
    program it is empty. ESM server modules keep the Worker's whole environment.
  - Both bind `import.meta.env` to the frozen `PUBLIC_` environment: on the server the `PUBLIC_` subset of the Worker's
    whole environment for project and program source alike, public by design since the browser receives it too; on the
    client the object under `Symbol.for("karst.public-env.v1")`, or an empty one. `undefined`, `NaN` and `Infinity` are
    interpreter values. No class helper is ambient on any executor: `cn` is imported from `karst/catalog`. Every row is
    bound at activation, none per invocation; an [environment change](project.md#environment-changes) rebinds only
    `process` and `import.meta.env`, as changed values of an in-place update.
  - Host rows are the realm's own objects, not copies. A write through one (`JSON.stringify = f`, a prototype reached
    through `Object.getPrototypeOf([])`) is an ordinary `[[Set]]` and changes it for application ESM and every other
    activation in the same Worker or document. Interpreter instances are not isolated from each other.
  - In both profiles a read, an assignment, object-literal key, object spread, object rest or `Object.assign` key named
    `__proto__`, `constructor` or `prototype` refuses KST_PROTOTYPE_MEMBER_AT_RUNTIME (`BLOCKED_KEYS`, `stdlib.ts`), except three relaxed reads
    by dot or string-literal index: `constructor` on an object a minted constructor created or a host super constructor
    returned, when the data property found on it or its minted prototypes is a minted constructor, and `prototype` on a
    minted constructor, each only a mint-registry value by identity, as `super.constructor`; and `prototype` on any live
    host function (a library class, `Object`), the native `[[Get]]`. `Reflect.set` and `Object.defineProperty` write as
    natively. This realm's `Function`, `AsyncFunction`, `GeneratorFunction`, `AsyncGeneratorFunction` or `eval` refuses
    KST_PROTOTYPE_MEMBER_AT_RUNTIME when it enters relaxed code, whatever read produced it. Not covered: another realm's (an iframe's
    `Function`), as the open client tier permits, and a function host code builds from this realm's `Function` (HRD-438).
  - `this` binds as in strict-mode module code. A non-arrow function that uses `this` binds each call's receiver:
    `o.m()` passes `o`, any other call `undefined`. An arrow reads the receiver of its creating scope (`undefined` at
    module top level); `call`, `apply`, `bind` and `thisArg` follow [Interpreter limits](interpreter-limits.md).
  - Host code calls every interpreted function except a module-level component and a class constructor through one
    exposed callable per closure, a method that forwards its own `this` (`ExposedClosureForm`, `instance-runtime.ts`).
    The receiver crosses in as an argument does, after the callable's retirement and frame checks; the function
    that runs, after any in-place update, uses it only when it binds a receiver, so a bound function or an arrow
    ignores it. Being a method, the callable is not constructible: host `new` on it throws the native `TypeError`. A
    module-level component keeps its update indirection. Strict qualification refuses `this` and every class
    kind KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct`, with repair param `directive: "use relaxed"`.
  - A module `ClassDecl` evaluates once, in order, to a minted constructor: the exposed callable of its constructor
    closure in the `constructor` form, a constructible `function` forwarding `this` and `new.target`. Its prototype is
    linked to the heritage (`Object.setPrototypeOf(C, Base)`), `C.prototype` is `Object.create(Base.prototype)`,
    non-writable, with an own non-enumerable `constructor`; `C` and `C.prototype` join the mint registry. Methods and
    accessors are exposed callables installed in source order with `defineProperty`, non-enumerable (an iteration-symbol
    key evaluates once, there); static fields then initialize in order; instance fields are own enumerable data
    properties defined (not assigned) on each receiver, a base class's before its body and a derived class's right after
    `super(...)` returns. Each class evaluation makes its own `#private` names, each a `WeakMap` from object to value;
    private methods and accessors join a receiver (or `C`) before its fields, and private fields initialize in source
    order with the public ones. `new C()` from interpreted or host code runs the constructor in the interpreter;
    `super(...)` into a minted parent does too, and into a host parent (`Error`, `Map`, a library class) creates the
    receiver with `Reflect.construct(Parent, args, newTarget)`. Returned-object replacement and the native `TypeError`
    and `ReferenceError` cases (derived return, `this` before `super(...)`, double or missing `super(...)`, call without
    `new`) hold. Instances and minted constructors are live values. A member read or write on an ordinary object a
    minted base constructor created, or on a minted constructor or prototype, walks own descriptors through the minted
    prototypes in the interpreter: a minted getter, setter or method runs as an interpreted call; any other value
    crosses in as a live read does (`liveIn`); past the minted chain the host `[[Get]]`/`[[Set]]` applies. An object a
    host super constructor returned (an `Error`, a `Map`, a Proxy) crosses in through `liveIn` and its member reads and
    writes are the host `[[Get]]`/`[[Set]]`, so its traps answer as natively; a minted getter or setter found that way
    runs through its exposed callable as a host re-entry. `super.k` starts at the home object's prototype read at
    call time (`C.prototype`'s for instance members, `C`'s for static ones) with the current `this` as receiver. Fuel
    follows the [step table](nf-ir.md#fuel-step-table): class parts at definition, an instance `ClassField` or
    `ClassComputedField` on each construction, `Super` on each `super` use, `PrivateMember` on each private read or
    write, `Call` on `super(...)` and on a minted or private accessor, plus the capability surcharge on
    `super(...)` into a host parent. Allocation is one `object` per instance and one `closure` per constructor or
    installed member.
  - Relaxed qualification admits the class kinds, `#private` members, iteration-symbol keys and sync generator methods
    included; an async-generator method refuses KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct` with its `flavor`. Module-initialization
    analysis checks the calls of a `new C()` it reaches (instance field initializers, private and computed-key ones
    included, constructor, authored `super(...)` chain) against the heritage value it read, and reads `o.#x` as a member
    of `o`. It hands each class, each computed key, and each object a constructor returns to the host: any member may
    run later; one called at load is a host call.
- **Strict.** Host results are copied on entry and arguments to host calls are frozen; an exported store reads as a
  snapshot. Every host value entering strict code (run inputs, a host call's arguments to an interpreted closure,
  results of host functions outside the stdlib, invocation bindings) is rebuilt as a frozen copy (`rebuildIn`,
  `freeze.ts`): own data properties are read through their descriptors onto this realm's `{}` or `[]`, never the host's
  prototype; functions, closures, handles, authored `Date`, `Set` and `Map` and other branded values keep their
  identity; shared and cyclic subobjects are interned within one crossing. Before the descriptor walk, a rebuild
  refuses KST_CLASS_INSTANCE_AT_STRICT_CROSSING for an object whose prototype chain contains a minted class prototype (an authored-class
  instance, `Error` subclasses included) or whose chain below its root (a prototype whose own prototype is `null`)
  defines an accessor; the `strict-data/v1` adapter applies the same check before its own-accessor refusal. A non-array
  copy whose source's chain below its root holds only methods and data records that chain's string member names; a
  read of one the copy does not own, or iterating such a copy, refuses KST_INTERPRETED_FORM_UNSUPPORTED. A rebuild
  refuses KST_RELAXED_VALUE_AT_STRICT_CROSSING for a value a relaxed program instance minted, and KST_INTERPRETED_FORM_UNSUPPORTED for a host value it cannot copy (`Map`,
  `Set`, `Date`, `WeakMap`, `WeakSet`, `WeakRef`, `Promise`, an `ArrayBuffer`, typed array or `DataView`, an own accessor, a Proxy whose
  descriptor walk throws) or for an uncoded host throw during the walk. Capability bindings are never copied; they
  cross frozen and tainted. Taint marks capability authority for one run (`interp.ts`): a value read, iterated or
  destructured out of a tainted container, or a collection built from one, is tainted; storage edges keep it; a
  capability call's result is rebuilt and tainted (`crossInResult`); a call through a tainted callee or
  receiver is charged the capability surcharge. Relaxed code has no taint. Strict code has no ambient authority: it
  reaches relaxed, ESM or native behaviour only through a host-issued call grant (`SharedCallGrant`, adapter
  `strict-data/v1`) naming the exact target; an exact external slot admitted under the strict policy is that grant.
  These crossings carry no live relaxed object or closure into strict code: the adapter's rebuild refuses
  KST_RELAXED_VALUE_AT_STRICT_CROSSING for any function, closure or method reference except a callable the strict evaluator exposed, which is frozen
  when exposed; `Object.keys`, `values` and `entries` answer `[]` for any function. Its brand is process-wide
  (HRD-424): an owner holding one can relay it to another strict module or instance, which runs it with its home
  module's grants. A built-in replaced by ESM or relaxed code in the same Worker can still return a live function to
  strict code (HRD-422). A host call of a strict module's entry or exposed closure passes its arguments through the
  adapter too. A native `Error` an ESM or granted call throws becomes an authored `Error` carrying only its message,
  and its name when it is a realm `TypeError`, `RangeError`, `SyntaxError` or `URIError`; one raised by relaxed
  interpreted code keeps its KST_INTERPRETED_FORM_UNSUPPORTED origin, which an uncaught strict throw reports. Any other value they throw
  crosses the adapter and reaches `catch` as a frozen copy, or refuses uncatchably. Uncaught or rethrown, either leaves
  as the original value for the Worker to classify; a primitive strict code rethrows is KST_UNCAUGHT_THROW text. A
  strict built-in (operator, rostered constructor, string, number or array method, or registered stdlib function on primitive
  arguments) that throws one of those four raises a catchable authored `Error` of that name with the built-in's
  message. A host stack overflow is an uncatchable KST_HOST_STACK_EXHAUSTED. The engine's string-length and BigInt-size `RangeError`s, a
  stdlib function's throw on an object argument, and an uncoded throw from a capability, an injected host
  function or a host descriptor read stay an uncatchable KST_INTERPRETED_FORM_UNSUPPORTED. Strict code has no `cn` and refuses
  `karst/catalog/logic` (KST_SERVER_MODULE_UNAVAILABLE).
- Host binding rows (`SharedHostBinding`) bind a slot, an exact installed library, specifier, export, profile, operation
  (`call` · `data` · `live`) and adapter (`strict-data/v1` · `relaxed-live/v1`); a call grant names the exact importing
  and target bindings and `targetNodeId`, with `operation: "call"` and `adapter: "strict-data/v1"`. Rows are canonical
  and duplicate-free. A namespace import is one `live` `*` row bound to ESM's namespace object. An import, type
  signature, matching export name or apparent purity never mints a row. Admission refuses statically known forbidden
  bindings; runtime crossings still validate values, results and retained handles.
- The host supplies an opaque registry of the actual installed values and grants. Qualification
  verifies descriptor correspondence against it, serialized rows cannot create it, and activation
  verifies supplied values against the qualified values by identity. A profile or grant change
  needs a fresh admitted activation.
- A strict host binding cannot be `live`; qualification refuses it. A strict `call` row or exact
  external call slot copies and freezes arguments and result. A `Date` crosses by epoch: a host
  `Date` entering strict code becomes an interpreter Date, and one leaving as a result, argument or
  export becomes a new host `Date`. A strict `Set` or `Map` refuses KST_RELAXED_VALUE_AT_STRICT_CROSSING where it crosses as a value; a thrown one becomes KST_UNCAUGHT_THROW text. When the host or ESM export returns a Promise, as `karst/db` collection
  operations do, strict code receives a frozen Promise of the copied settled value that it can only
  pass on; the host owns its rejection. A granted relaxed export that returns a Promise refuses
  KST_INTERPRETED_FORM_UNSUPPORTED at the strict call, after the export started. A strict namespace import refuses KST_EXECUTION_PROFILE_UNSUPPORTED.
- On the relaxed server projection, the `@solidjs/router` `query` row (`call`, `relaxed-live/v1`)
  installs the image's Router bridge: `query(source, name)` returns a frozen key-only value whose
  `key` and `keyFor(...args)` follow the transport key rule (`createTransportQuery`), and the
  source never runs; a server action reads them for a `revalidate` selection. Any other reference
  to a Router query from server code refuses KST_ROUTER_QUERY_SOURCE_INVALID `lost-reference` in both executors; the
  bridge's own call guard raises KST_QUERY_CAPABILITY_INVALID `server-query-called`. A namespace import of
  `@solidjs/router` in interpreted server code refuses KST_IMPORT_EXPORT_FORM_UNSUPPORTED `use-named`.
- Exceptions keep their identity across the relaxed boundary: a host throw reaches interpreted
  `catch` as the same object, and an uncaught throw leaves as the thrown value. Host
  aborts (fuel, depth, ceilings, identity and retirement refusals) are coded and uncatchable.
- Where native JS throws a `TypeError` or `RangeError`, and where a built-in throws a `SyntaxError`
  or `URIError`, the interpreter raises an error authored `catch` receives (`raiseRuntimeError`,
  `stdlib.ts`): destructuring `null`, reading a member of `null`, calling a non-function, a strict
  `"x".repeat(-1)` or `JSON.parse("{")`. Relaxed code receives the realm constructor's instance, so
  `e instanceof TypeError` holds; strict code receives an authored `Error` of that name. Each
  records its KST_INTERPRETED_FORM_UNSUPPORTED origin (detail and raise-site node) by identity (`runtimeErrorOrigin`), never
  as a `code` property. Uncaught in strict, the entry boundary throws the origin instead of
  KST_UNCAUGHT_THROW. Uncaught in relaxed, it leaves as the realm error, so a host frame or an authored
  `Errored` can catch it, and every coded reporter (client stop, render and update diagnostics, the
  unhandled-error hook, the server's fault mapping and Worker error serializer, program
  initialization, in-place server update) reads the origin first and reports KST_INTERPRETED_FORM_UNSUPPORTED user, with
  `nfId` where the report carries one. A relaxed built-in's own throw (an operator, `++`/`--` or
  numeric conversion such as `1n + 1`, an array `length` write, a rostered constructor, a registered stdlib function
  or string, number or array method on primitive arguments, or a `REALM_METHODS` entry or ambient row's value on
  primitive arguments and a primitive or realm receiver) is the realm's error object with that origin at the call (`markBuiltinThrow`); a host function's
  own throw has none, and neither has a built-in's throw in an ESM server module. The entry boundary reports as KST_UNCAUGHT_THROW only a value a
  relaxed `throw` statement marked (`authored-throw.ts`; [Data](data.md#transport-and-invocation));
  the Worker reports anything else. `finally` and live-iterator closing follow JS.
- Uncatchable KST_INTERPRETED_FORM_UNSUPPORTED refusals: a form the interpreted tier does not implement (`new` of a
  closure, a call of the strict stdlib's `Number`, `Object` or `Array` record, an object operand
  to `<`, a strict `Date`, `Set` or `Map` member outside its table), a crossing refusal, an internal
  fault, and a read of a native member the interpreted tier lacks (`NATIVE_MEMBER_GAPS`,
  `nf-core/src/native-member-gaps.ts`: `"a".substr`, strict `({}).toString`, strict `Math.random`). That read
  refuses for static and computed keys alike, so `typeof` and an optional call refuse too; an own
  key wins, and a key in no list reads `undefined`. `repeat`, `padStart`, `padEnd`, `join`, and
  `replace` and `replaceAll` with string operands or a callback, charge allocation before
  building the string, so the budget aborts before the engine's string-length limit. An allocation-hook throw passes
  every host-throw recoder unchanged, so a charge inside one stays the budget abort.

### Metering and deadlines

- Fuel (`FuelMeter`, `meter.ts`) charges the [NF / IR](nf-ir.md#fuel-step-table) step costs on
  evaluation entry; exhaustion clamps at the budget and throws KST_FUEL_EXHAUSTED, naming the node. A refusal that escapes an instance's module initialization also names its site (`initializationSiteOf`, `instance-runtime.ts`): the module whose step raised it and the top-level statement evaluating then, also when the refusal was raised in a function another module declares; the client's report and the gateway turn it into the statement's authored lines ([Client delivery](client-delivery.md)). Interpreter
  instances take their budgets from the resource postures above. A direct evaluation that names a budget kind uses `FUEL_BUDGET`
  (`nf-core/src/fuel.ts`): `memo` and `effect` 50,000, `handler` 250,000, `sharedPureServer`
  250,000 (`budgetKind`, `interp.ts`); `pure` inherits the calling meter. Each `await`
  continuation is charged to its own entry's meter, on the server its invocation's, in a tail too.
- Allocation is a second meter beside fuel, never a surcharge on it. The interpreter reports
  allocations through an observation hook in IR-derived units, never host bytes: `ALLOC_COST`
  charges 1 per `array`, `object`, `string`, `closure` and `observer` (subscription site). The
  hook does arithmetic only and throws a coded abort at a ceiling:
  - per program or interpreted server activation and invocation, KST_ALLOCATION_EXHAUSTED (semantics-grade;
    the node is quarantined) against its posture's allocation budget (`shared-server-instance.ts`);
  - per request, KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED (ops-grade), against `allocPerRequest` (4,000,000): the host folds each
    interpreted invocation's allocation, read at its answer, into one request total, so fan-out
    cannot amplify the meter (`RequestMeter`, `app-host/src/metering.ts`);
  - per client activation and invocation, KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED `allocation-exhausted` against its posture's
    allocation budget (`shared-client-adapter.ts`).

  The host budgets are `HostBudgets` (`metering.ts`); the standalone host reads the overrides
  `ALLOC_PER_REQUEST` and `RESIDUE_DEADLINE_MS`. Wall-clock time is kept out of both meters.
  Host-produced text such as an error message can change allocation across hosts.
- Every host-to-interpreted call (a computation, render thunk, prop getter, row callback, event
  handler, `await` continuation) enters with a fresh synchronous frame. On the client, every entry
  of one browser task shares one invocation budget; new microtasks do not replenish it, and
  suspended time is not charged. The client wall deadline is checked against `performance.now()` at
  interpreter checkpoints and after the entry returns; exceeding it is KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED `deadline-exceeded`.
- A server invocation that outruns its worker-local deadline fails KST_SERVER_DEADLINE_EXCEEDED and leaves the Worker
  serviceable. If synchronous code blocks the timer, the parent watchdog ends the Worker after its
  grace, rechecking in `setImmediate` so an on-time report beats it after a host stall; the trigger
  gets KST_SERVER_DEADLINE_EXCEEDED and siblings KST_SERVER_MODULE_UNAVAILABLE `worker-crashed`.

### Async continuations

- Relaxed modules of either owner run `async` functions, `await` and `for await` in the positions
  [Interpreter limits](interpreter-limits.md#language-forms-relaxed) lists, in native order; strict
  modules refuse `await`. Issuer qualification checks the positions in every relaxed module
  (`qualifyNfUnitAtIssuer`); a covered program fill skips the check ([Catalog](catalog.md#covered-fills)).
- A continuation after `await` is a fresh entry with no Solid owner. On the server it runs on its invocation's frame. An
  async call, or a direct `then`, `catch` or `finally` call given an interpreted callback, holds that frame until it
  settles or the reactions ran (`holdFrame`); an indirect subscription (`Promise.prototype.then.call(p, cb)`, a bound
  callback) holds nothing. An invocation with work held answers at once and keeps the frame as its tail until the last
  hold releases or its deadline (from its start, on a Worker timer) passes; program updates and disposal wait for
  tails, a program retirement cuts them. In a tail a Karst capability refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST,
  and a segment running at the deadline refuses KST_SERVER_DEADLINE_EXCEEDED at its next checkpoint; afterwards a continuation or callback refuses
  KST_CALLABLE_OUTSIDE_INVOCATION `drained-invocation` (KST_SERVER_DEADLINE_EXCEEDED past the deadline; `no-invocation` with no frame). An HTTP entry's tail
  starts when its body settles. Under the browser executor, which has no async context, the interpreter passes the
  suspended segment's frame to the continuation, and a tail keeps its request token admitted. A Promise shared across
  requests fails for later-request awaiters. A callable host code calls with no current frame (a promise reaction, a
  stream `pull`), a class's minted members included, runs on the frame that exposed it while that frame is active and
  refuses `drained` afterwards (`boundCallable`, `shared-server-instance.ts`).
- A refusal a program callable raises with no host caller to receive it (KST_CALLABLE_OUTSIDE_INVOCATION or KST_CALLABLE_HANDLE_INVALID in a
  timer or microtask callback after its invocation), and an unhandled rejection of a Promise the
  program created or received, retire only that activation: the Worker disposes its instance and
  reports a `ProgramActivationFault`; later calls refuse KST_PROGRAM_DISPATCH_REFUSED `retired-activation`. A detached
  application interpreted callback's refusal is reported as `linked-callback-fault`. An immediate
  write's KST_COMMIT_MODE_CONFLICT refusal that no code handled one task after its request's database work drains
  ends that request refused with it ([Data](data.md)). Any other unhandled rejection, and any other
  uncaught exception of an invocation, floats, since its request may have answered. On Node the
  invocation is the one whose async context the failing callback was scheduled in, or whose ESM
  body a host read pulls (a capability round trip rejects in its caller's); on the browser executor,
  an interpreted Promise's frame's, or the attribution of the outermost authored frame an
  exception left, recorded per thrown object; an authored primitive with no such record
  floats with none. The host logs its code, message (an authored throw: KST_UNCAUGHT_THROW
  `Error: msg`) and host request id in one `floating-rejection` or `floating-exception` line; the Worker
  keeps serving. An uncaught exception of no invocation (on the browser executor, an object no
  authored frame recorded), or a Karst `system` fault, crashes the Worker.
- Native async context: Node propagates the request event through `AsyncLocalStorage`; the browser executor's
  request-event store is synchronous and empty in every continuation. Each UI render owns a render scope bound to its
  root owner, and Solid re-establishes the owner on each async re-entry it schedules, so code under the render's owners
  reads its context on every runtime. Authored code after a native `await` with no Solid owner is outside the render:
  `getRequestEvent()` returns `undefined`, a Karst server read fails KST_SSR_RENDER_FAILED `read-outside-render` (before the shell
  the client render recovers it), and a managed action refuses KST_ACTION_DURING_RENDER `unscoped` while a render is active. No code
  reads another request's context; a settled render's scope is released.

### Server execution

- One Worker serves a series of server execution revisions (`sei1_b3:` images): the current image
  reuses its Worker and state, a changed one [re-imports](#in-place-server-module-re-import) into it
  or swaps its schema when admitted, else a new Worker starts in the same host.
- A live program activation holds its exact source image and Worker until the activation retires.
- **Generation work.** A new generation repeats only work whose inputs changed (next two items); its modules, package
  links and Worker are its own. The Worker loads Karst's modules, then awaits an `import-permit` before any module the
  image supplies (`workerBootstrapSource`). An activation permits at once or adopts the one `prepareEarly` booted
  unregistered for its image, record and reset on that predecessor; any other is removed. Every host keeps one spare
  Worker, booted 500 ms after a settle through the `worker` group, `runtime.js` and Solid; the next generation boots on
  it, and an environment change drops it, since a Worker copies its creator's environment at creation. An interpreted
  host boots one only after an activation that needed a new Worker. A spare also evaluates the `nf` group and reads the
  server ambient table's host globals, which Node loads on first read (`fetch` loads undici).
- **Runtime groups.** The fixed runtime bundles (`MODULE_RUNTIME_GROUPS`: `worker`, `router`, `nf`,
  `ui-render`) depend only on the release and context mode. Each generation copies those it needs (a spare also copies
  `nf`), prebuilt, from the release (or prepared source runtime, beside its Solid kernel) or the browser
  image; an absent group refuses KST_SERVER_MODULE_UNAVAILABLE `package-unavailable`. From checkout source the executor
  builds each group once per process; with an injected bundler, once per generation.
- **UI module files.** A generation installs SSR UI modules by content into its own
  `__karst/ui/shared/<runtime digest>/` and never changes an installed file. It hard-links each file another live
  generation installed with the same digest, newest first, and writes the rest. Disposing a generation removes only its
  own entries. Bare package roots are scanned once per module digest per executor; package links are made per generation.
- **Packages.** Each declared package has exactly one source; a miss is KST_SERVER_MODULE_UNAVAILABLE `package-unavailable`, never another
  copy (`#packageSource`). `solid-js`, `@solidjs/web`, `@solidjs/router` and `drizzle-orm` (`MODULE_RUNTIME_PACKAGES`),
  plus release packages and release closure names the project does not declare (`KARST_RUNTIME_ONLY_PACKAGES`), come
  only from the runtime; `karst` comes from the runtime roots, else the project's copy; every other package comes only
  from the project's `node_modules`. Packages are symlinked into the generation's module root. `@solidjs/signals` and
  every `karst` client entry except `karst/catalog/logic` have no server copy: a server module or relaxed interpreted
  unit that still imports one after emission refuses KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE (user fault, `publish.ts`). Every server image publishes
  the `karst/catalog/logic` bridge, because a program binds the application image's bridge; server code resolves no
  other `karst` entry at run time (KST_SERVER_MODULE_UNAVAILABLE). Server ESM and relaxed interpreted modules import direct dependencies
  through the project's bare-import rule (KST_IMPORT_NOT_DIRECT_DEPENDENCY); strict interpreted code keeps `SERVER_MODULE_PACKAGE_ROSTER`.
  Authored `drizzle-orm` imports are limited to `drizzle-orm` and `drizzle-orm/pg-core`
  (`AUTHORED_DRIZZLE_ORM_SPECIFIERS`); any other drizzle entry refuses KST_SERVER_MODULE_UNAVAILABLE `package-unavailable` at publication.
  Both resolve to the Worker's one drizzle instance, built with the runtime into one split chunk in `__karst/`. Before
  any authored module loads, the runtime freezes every exported drizzle function and every drizzle class with its
  drizzle superclasses and their prototypes, so an authored patch of the dialect or builders that derive a packet's
  reach fails the module load. Solid, Web and the Router resolve to one shared build; `@solidjs/router` resolves only
  its root, `/server` and `/fs` entries, any other is KST_SERVER_MODULE_UNAVAILABLE `package-unavailable`. `@lucide/solid` comes only from
  the Node release's assets ([Project](project.md#packages)): before any `node_modules`, server, UI and package modules
  get the root, `icons`, `icons/index` and each `icons/<name>` as generated `host-lucide:` modules, whose Solid and Web
  imports reach the shared build; only a UI module also gets the barrel target `@lucide/solid/#host-core`, as
  `core.mjs`. An alias shares its target's URL: one component per icon, one Lucide context per Worker. Another Lucide
  specifier, an unreadable `icons.bin` or absent assets is `package-unavailable`; a `host-lucide:` URL outside a
  generated module is `activation-failed` (both KST_SERVER_MODULE_UNAVAILABLE). CommonJS packages load natively. A vendored URL import loads
  only its vendored file; interpreted server code refuses one (KST_URL_IMPORT_UNSUPPORTED `replace-url-import`, `publish.ts`). Relaxed
  interpreted server code binds `node:` builtins and bare builtin names as live host rows when
  `execution.nodeBuiltinImports` admits them (else KST_NODE_BUILTIN_IMPORT).
- **Module contents.** A module's ESM server module (`emitServerModule`, `publish.ts`) omits its components and each
  route table that runs nothing at load (`client-route-descriptor`: a `defineRoute(s)` const or module-level
  `const X = createRouter({ routes, ... })`, not `routes: fileRoutes(...)`, a call; a lazy row's
  `lazy(() => import("./page"))` runs nothing, and a `const` of one a row names is omitted as a component) unless
  other module code names it (a lazy row in a table the server keeps refuses KST_ROUTER_ROOT_CONFLICT `unread-rows`), and keeps the
  top-level code its server half reaches. It omits a declaration making JSX at load and, transitively, each
  non-server variable naming one (`client-element`); server code reading one, via helpers or state its load-time call
  writes, refuses KST_SERVER_READS_CLIENT_ONLY_CODE. Server code is every kept declaration that is
  exported, a `"use server"` function or holds an inline one, what it names transitively, and every kept statement. In
  a module with client code (a component, element or client-lowered declaration) that is not a `"use server"` module,
  a top-level statement that declares nothing is omitted (`client-statement`; the browser runs it) unless the server
  depends on it: it names a server binding, directly or through the module declarations it names (functions it calls,
  a local alias it writes through), names an import, or writes a property of `globalThis` (an assignment or update of
  `globalThis.x` or `globalThis[k]`, `Object.assign` or `Object.defineProperty` on it; not reads or method calls). A
  call of a `"use server"` function is a transport call and is not followed.
- **Loaded modules.** The image loads only modules server code imports; modules the server
  interprets are those its NF record's statement join selects. A statement of a module outside the
  image that declares nothing and, directly or through its module's declarations, writes a
  property of `globalThis` or names an import from a module the server runs refuses KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE. The check reads every
  module of the project, also in a warm build, each module's reach walked once per NF.
- **Kept declarations.** An unexported top-level function, or a variable bound to one, that is not a route, not exported through an export list,
  holds no inline server function and is not a `"use server"` function is kept only when other kept code names it, transitively (any identifier with
  its name counts). Every other kept statement stays, so code that runs at load is otherwise never dropped, with one exception: a client-only
  declaration (`withoutClientOnlyDeclarations`), an unexported top-level variable, function or class declaration with the same exclusions that
  reads, outside type positions, a value import of a package with no server copy (`karst` client entries, `@solidjs/signals`), directly or through
  another client-only declaration. It is dropped when kept code does not name it. A dropped declaration must not change what kept code observes:
  KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE names a client-only declaration when kept code names it, or when a binding escapes its load-time evaluation
  (`loadTimeEscapes`) and is another import, or a module binding kept code reads other than a `const` bound to a primitive literal. A binding
  escapes when named in the callee or an argument of a call, `new` or tagged template run at load, a write target, a spread, an array-destructured
  value, a template or a `+` operand; a function passed or called runs in full, and an escaped module binding's declaration escapes too. A call
  `v.member(...)` through a named import of the catalog's `v`, outside a class, with `member` a builder of the in-place update roster
  (`isNamespaceBuilderName`: not `_`-prefixed, not denied, not an `Object.prototype` name), is no escape for its arguments: they are read; a
  function argument, inline or named (a function declaration or a `const` bound to one), is skipped, since a builder stores it unrun; a function
  nested in another argument runs in full, since a builder may call an argument's method; a module binding named in an argument is read through its
  declaration by the same rule; an imported argument is only read. Names compare by spelling, so a shadowing parameter refuses more. A dropped
  declaration and the imports only it read leave the module: no server import edge, so no `ownership-overlap`.
- **Re-import facts.** Publication records, per authored server module, its authored server
  imports, whether a kept top-level statement runs code at load, whether a kept binding holds a
  mutable value, and whether kept code anywhere, function bodies included, writes a property of an
  imported binding (`serverModuleFacts`, `serverModuleReloadFacts`, `publish.ts`). Generated
  statements and Router query factories count as neither of the first two; any statement other
  than a declaration counts as both. A write's base is followed through member access and local
  aliases to its root; an import or a function-typed binding is foreign, and a function the module
  declares at top level holds state. Only a global `Map`, `Set`, `WeakMap` or `WeakSet`
  constructed empty is not a load effect. A reloaded module that writes a foreign binding in
  either copy, or a removed module that did, cannot re-import (`foreign-writes`). The facts of
  both images decide [re-import](#in-place-server-module-re-import).
- **Permissions.** The server tier is permissive: Node builtins and `process` are ambient Worker
  authority. A registered loader hook limits the bare imports of artifact-owned modules to the
  artifact's package roster; a package module's own bare imports resolve any installed package,
  and a UI-install module's the packages installed for that UI install. `parentPort` carries only
  the bootstrap transfer; every trusted packet afterwards uses a control port created before
  authored code runs, which prevents accidental protocol forgery, not hostile same-realm code.
- **Capabilities.** A route receives frozen capability roots for exactly its imported roster
  (`narrowCtx`), all roots with `admission.effectsAnalysis: false`; uncovered reach throws KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS.
- **Arguments.** Every published module and NF server route carries its authored parameter names
  (`params`) and `projectionVersion: 1` (`publish.ts`). Artifact activation refuses a missing or
  unsupported version (KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED), `params` that are not a string array, or a rest entry that is
  not last (KST_ARGUMENT_PROJECTION_PARAMS_INVALID), and the host re-checks the descriptor before each invocation. Host-served
  `auth` routes need no descriptor; one they carry must be valid. The host projects the request
  payload onto the parameters (`projectAuthoredArguments`): zero parameters receive nothing, one
  the whole payload, several the like-named fields of an object payload. A final rest parameter
  (`...name` in `params`) always projects by field: a present field is an array spread as the
  trailing arguments, each validated like a transported rest argument (within the transport's
  arity cap); an absent field supplies none. A missing named
  field, a non-object payload for several or rest parameters, a non-array rest field and a rest
  element outside the transport refuse KST_SERVER_ARGUMENTS_INVALID `fix-args`. A parameter named `ctx` is ordinary.
- **Server-function runtime.** The Worker configures Solid's server-function runtime
  (`configureServerFunctionsServer`) instead of its own dispatch; ids and routes stay Karst's.
  `provideEvent` provides the request event (`provideRequestEvent` under Node, the browser
  executor's synchronous store otherwise). `wrapInvocation` applies the invocation policy to every
  call through a server reference, except one whose event carries the UI render state, which
  reaches only the render's read-only snapshot binder. Emitted server code calls a server function
  as plain JavaScript in its caller's invocation; a commit mode crosses at the callee's commit
  boundary, decided at run time, and an immediate invocation ends `succeeded`, `kept-writes` or
  `outcome-unknown` ([Data](data.md#application-transaction-and-request-record)). Every other call
  is refused outside an active request, arms its own worker-local deadline (KST_SERVER_DEADLINE_EXCEEDED), installs the
  invocation context (user, caller, insert preparation, browser token, open `transaction`,
  immediate-callee mark) and links a direct call to its managed live query. When the call depth
  returns to 0 the request leaves the active set and its state is cleared; a later capability call
  on it refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST. Authored server code reads request data through
  `getRequestEvent()` and reaches Karst capabilities only through capability imports (`karst/db`,
  `karst/auth`, `karst/storage`) on every executor; the request event carries request data, never
  a capability. A capability read during module evaluation refuses KST_CAPABILITY_READ_AT_MODULE_LOAD at publication.
- **Caller.** With auth enabled, which the Worker takes at launch, the host sends every invocation an
  `access` value (`invocationAccessOf`, `me-stage.ts`), whatever the route imports: `{id, roles}` or
  null, and whether the entry is a `user`-scope program (the project service's `userScope` on a
  program call). Only the invocation context holds it, never authored code; `accessContext()` reads
  it for the collection compile and refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST outside an active invocation. With no value
  nothing runs (KST_WORKER_INVOCATION_ACCESS_MISSING). With auth disabled, or inside `asSystem`, it answers `"off"`.
- **Database packets.** Authored Drizzle calls in the Worker produce statement packets that cross
  only the private Worker port, numbered per invocation operation with savepoints
  (`module-database.ts`). The parent admits each packet (`admitWorkerDatabasePacketArgs`) before
  the database adapter runs; authorization is [Data](data.md)'s. A `transaction` callback stays in
  the Worker, where a relaxed closure crosses as a handle; only its boundaries cross the port.
- **External slots.** A server NF record's external slot binds an own export of a served ESM module of the same image,
  under `linked-call/1` (a function) or `live-value/1` (any export). The export is read live and crosses as a relaxed
  host reference, with no fallback. Before the instance is constructed a missing target, module or export, an
  unadmitted ABI or a non-function under the call ABI refuses KST_WORKER_TARGET_UNAVAILABLE (`nf-worker-runtime.ts`).

### In-place interpreted server update

- When only the application's relaxed interpreted server record changes, the executor updates the running
  interpreter instance in place (`updated`): it holds new calls, drains running ones and their tails,
  re-evaluates changed declarations and added modules, keeps unchanged cells and retires dropped modules at
  commit. A deadline handshake missing after the invocation deadline plus watchdog grace falls back as
  `drain-timeout` (a program update refuses `invocation-in-flight`) and refuses the late handshake. A failed
  re-evaluation (`initialization-threw`) or missed activation deadline (`deadline-exceeded`) reverts every
  change, the module set included (KST_SERVER_MODULE_INIT_FAILED; a system-fault throw keeps its code); the predecessor keeps its
  state. An older image's call to a dropped or changed route, or across a producer change, refuses KST_SERVER_OPERATION_IDENTITY_REFUSED
  (HTTP: KST_HTTP_HANDLER_SUPERSEDED). `prepareEarly` may prepare the update before the proof (nothing runs), holding the record
  without moving `latest()`; other activations await and discard it, and none starts meanwhile.
- **Provisional update** (`prepareProvisional`, `apply()` or `discard()`, `abortProvisional`). Over a saved record an
  in-place update qualifies, any preview schema included; a busy generation or applied update refuses, and an activation
  between prepare and apply supersedes it (`predecessor-busy`). `apply()` holds and drains as an update does, then posts
  `interpreted-apply` (`provisional: true`); a streaming body, drain timeout or Worker refusal refuses. Only the
  provisional key then runs: other aliases' interpreted calls refuse KST_SERVER_OPERATION_IDENTITY_REFUSED (HTTP: KST_HTTP_HANDLER_SUPERSEDED). An abort holds and
  drains likewise; `interpreted-abort` waits for tails (else `invocation-in-flight`) and restores record, entries,
  module set, changed and removed cells and schema (other cells keep calls' writes; newer closures refuse KST_INTERPRETER_EVALUATION_INVALID). The
  key's calls then refuse KST_SERVER_OPERATION_IDENTITY_REFUSED; `disposeVersion` throws while it is applied. A streaming body, drain timeout or a
  refused, failed or unanswered abort drains the generation (KST_SERVER_MODULE_UNAVAILABLE `disposing`), retires it in the background as a
  superseded one (bodies cut) and answers once the saved image's new generation serves (KST_SERVER_STATE_RESET `drain-timeout`). An
  activation's end (Commit), an environment change and the Worker's death reach `onEnded` (`activation`, `environment`,
  `worker-lost`), a requested end never. Warm and policy materializations decide against the saved state; program
  payloads omit provisional keys.
- **Provisional generation.** Over a saved image with no record, or a first execution difference `bridge`, `package` or
  `http-entry`, an all-interpreted relaxed record boots its own generation in prepare, registered at `apply()` under its
  key (no `latest()`, ServingState or program payload). A later candidate it takes in place advances it (a schema
  revision takes a re-import slot, else it is replaced). Abort, a replace, an activation it cannot take, an environment
  change or Worker death (`worker-lost`) disposes it (a spare boots); keys it leaves refuse KST_SERVER_OPERATION_IDENTITY_REFUSED. An activation
  supersedes a prepared one.
- **Commit.** After a running apply or abort an activation commits the applied update or generation if record id and
  `sei1` are equal, the image new, its UI fits and any schema revision prepares in a free slot; else (a workerless
  activation always) it ends it first and decides anew (`commit-refused.<reason>`: `record`, `execution-image`,
  `image-served`, `ui-full`, `generation-full`, `schema-<reason>`). An abort waits for its publish or discard (which
  leaves it applied). An update's `publish()` retires programs for a schema update, posts `interpreted-commit` with the
  save's schema revision and aliases the image (`updated`, nothing re-evaluated); a generation's aliases it (`reused`:
  no boot, module state kept); the key's calls run on (KST_SERVER_OPERATION_IDENTITY_REFUSED after a swap), the host drops it, no `previewEnded`. A
  Worker refusal fails it (still applied); a stopped generation or failed swap takes a new one. Another record in place
  updates it (`updated`, ending the key); a saved record always resets. `prepareEarly` skips while one is applied.
- **Provisional image** (`ServerHost.applyPreview`, `abortPreview`): the candidate's admission, entity map, route
  caches, record and preview binding ([Data](data.md#application-database)) under key `preview:<epoch>:<k>` outside
  ServingState: queries and read-only server functions read its views; other data use refuses KST_PREVIEW_BLOCKS_DATA_ACCESS, uploads KST_PREVIEW_BLOCKS_UPLOAD_GRANT.
  A refused transition refuses the apply. `provisionalDecision` first decides the candidate against the saved state,
  changing nothing: the saved record and `sei1` (`unchanged`), or the applied update's (`current`), apply nothing; an
  update or schema revision applies (a generation's difference, a generation); anything else holds the preview (`ServerPreviewHeld`, not a diagnostic: the project service counts its reason) with
  nothing built, naming the first execution difference (`serverExecutionDifferenceV1`: `package`, `http-entry`, module `route`,
  `esm-module`, `bridge`), `schema-import`, `record-unchanged`, `strict-record` or `executor` (the candidate runs no
  record). Other holds: `activation-pending`, `preview-applied` (another epoch's, or `unchanged` over one),
  `pin-policy`, `basis-moved`, `database-unprovisioned` (a generation on a host with no application database), the
  Worker's in-place reasons, `drain-timeout`, `initialization-threw`, `not-in-place` (`detail`: another executor
  reason). Its epoch's applied update (N) is replaced: aborted (no `previewEnded`), then the candidate applies under the
  next key; a failure after the abort re-applies N's input under the key after and answers that failure, or `reverted`
  if N fails too; requests wait from the abort. An abort or executor-started end (`previewEnded`) clears the key; its
  tables drop at its last pin. While it is applied, request pins of the saved image (ingress, attempts, UI render reads,
  not assets or UI leases) take the key, after a running apply or abort, with pin source `preview`, which replay skips.
  A server-function call the key lacks but the saved image owns comes from a page running saved code (its preview
  reverted before the abort, or the saved record ran between two previews): it waits for the key's end
  (`server-host.preview.saved-call-held`; a commit's, until its activation settles), then takes the pin a request
  takes from there, the saved image after an abort; after a commit its reference is stale, as after any save. A
  waiting call whose response closes ends unanswered; one the host's stop wakes refuses KST_SERVER_OPERATION_IDENTITY_REFUSED.
- Otherwise a new Worker generation serves the image, durable data unaffected, with KST_SERVER_STATE_RESET and one reason:
  `drain-timeout`, `modules-changed`, `module-statement-changed`, `module-state-written`, `class-changed` (both in
  [State-preserving client update](#state-preserving-client-update)), `roster-changed` (external roster, profile, host
  binding or installed host value), `strict-record`, `alias-rebind-failed`, `invocation-in-flight`,
  `warmed-generation`, `generation-recycled`, `execution-image-changed`, `environment-changed`.
- An [environment change](project.md#environment-changes) runs this update on unchanged code, or takes a new generation.
- An edit that skips the server attempt, or whose attempt carries the server owner ([Preparation and
  admission](preparation-and-admission.md), the server-attempt rule), keeps the predecessor's server owner, record and
  artifact, so it delivers no server update; the running record keeps serving.
- A successor message whose basis record is not the saved image's refuses KST_SERVER_SUCCESSOR_BASIS_MISMATCH; a record or unit the host
  neither holds nor received refuses KST_HISTORY_INTEGRITY_FAILED `missing-closure`. Neither installs, relinks or recompiles anything.

### In-place server module re-import

- **Eligibility** (`#reimportOf`). A changed image re-imports into the immediate predecessor's Worker when the
  facts decision over its current revision and the target is `eligible`, no live interpreted or program record
  binds a reloaded module, fewer than 32 re-imports and saved schema revisions were attempted
  (`SERVER_REIMPORTS_PER_GENERATION`), the UI fits, it is a Node `activate`, the record is unchanged and the
  predecessor live and idle; refusals count `server-host.reimport.ineligible.<reason>`. It reloads each changed
  or added authored module and its importers, transitively. A record's
  external targets are reserved per module path from send (fresh install, interpreted prepare,
  `program-activate`, `program-update`) until refusal, discard or the record's end.
- **Schema revisions.** An image differing only in collection generation and `__karst/db-schema.js`
  swaps the Worker's schema in its in-place update, under either executor, if neither image has
  authored ESM, no record imports `karst/db/schema`, no program is live or starting and a revision
  is left (else KST_SERVER_STATE_RESET `execution-image-changed`). It counts `server-host.schema-update.*`, a refusal as
  `ineligible.<reason>` (another difference by `serverExecutionDifferenceV1`'s name), and none of re-import's
  prepare, apply or fallback counters. A provisional update's schema
  (`schema-preview-prepare`) takes the facts' tables on every engine (`tablesOf`), writes and imports
  nothing and takes none of the 32 attempts; its swap keeps the installed database, current revision
  and `schemaRevisionAt` for an abort to assign back. A commit swaps in the save's own prepared revision.
- **Prepare.** The executor writes the reloaded modules and the successor's served descriptor to
  `__karst/reimport/<n>/` (exclusive create; `n`, the next revision id, provisional ones included).
  `server-reimport-prepare` makes the Worker import and validate each entry module reloaded or new
  to the roster within the executor deadline, registering nothing; `schema-revision-prepare` builds
  a collection projection unused (Postgres imports the copy). All last until the Worker ends.
- **Module table.** The Worker maps each logical module path to the copy it runs, which routes, the interpreted runtime
  and program admission import. A revision's frozen snapshot resolves its copies' relative imports, so an old copy's
  later dynamic import keeps its revision's code and a retained module stays one instance.
- **Apply.** `publish()` rechecks the bindings and posts `server-reimport-apply` synchronously; in
  one turn the Worker registers new exports under stable ids, replaces rosters and derived tables,
  grows live queries, repoints the module table and makes the revision current (`updated`, same
  `instanceId`). Nothing is held or drained: a call that resolved its function first finishes on
  it; a removed entry stays registered. A schema swap ends `interpreted-apply`; programs await it.
- **Stale check.** An entry's contract is its manifest row, artifact route or HTTP entry row,
  catalog rows and sourced queries, minus body-edit version witnesses; a revision changes an entry
  whose contract differs from any served image's (`serverEntryContractDigestsV1`). A call carries
  its alias's revision; one whose entry a later revision changed or removed, whose producers changed,
  that precedes a schema revision or whose provisional revision was aborted runs nothing and refuses
  KST_SERVER_OPERATION_IDENTITY_REFUSED `unknown-server-reference` (HTTP: KST_HTTP_HANDLER_SUPERSEDED `retry-http-request`); others run the current code.
- **Fallbacks.** A write failure, prepare refusal or timeout, a retired or crashed predecessor or a binding found at
  publish discards the revision (and update) for a new generation, reset with KST_SERVER_STATE_RESET `execution-image-changed` if it
  replaces an instance (`fallback.<reason>`). A failed apply or swap retires the Worker as crashed: it refuses later
  messages until terminated; the publication takes a new generation (`fallback.apply-failed`); a provisional apply
  refuses `swap-failed` once the saved image has one. A KST_SERVER_MODULE_INIT_FAILED revert keeps the schema.

### State-preserving client update

Interpreted application and program client declarations share one update transaction (`shared-client-adapter.ts`, `instance-runtime.ts`).

- State reuse requires a proved one-to-one pair. Carried state is the value of a `createSignal` or `createStore` call;
  other primitives are created again. The source owner's preparer supplies verified correspondence between the running
  and candidate sources; a successor message without it ([Client
  delivery](client-delivery.md#interpreted-successor-message)) resets every site. The runtime records each state's
  authored origin, primitive kind and owning instance. Names, positions and creation order never authorize reuse.
  Unmatched, ambiguous or identity-breaking sites initialize normally and report KST_CLIENT_STATE_RESET rows `{declaration, primitive,
  index, binding, derived}`; one unmatched site does not reset its component.
- The source relation is `deriveInterpreterStateCorrespondenceFromRecordsV1`, derived over the modules whose unit
  changed, that the evidence names, or whose head bindings there stop continuing; other modules add their units' kept
  pairs. Declaration continuity ([NF / IR: Correspondence](nf-ir.md#correspondence)) establishes the owner only. A state
  primitive also needs an unchanged exact source row, its relative call occurrence and unique membership in both images.
  A component use pairs through its own `preserve` element row whatever its attributes or children, and the runtime
  requires the predecessor to run the same declaration; a changed tag or a moved element without a paired row is a new
  use. Catalog evidence pairs and resets template-owned sites ([Catalog](catalog.md)). A project successor from an NF
  operation batch with an interpreted predecessor also carries the rows the batch kept (`sitePairs`, [NF / IR: Site
  matching](nf-ir.md#site-matching)), so rows around a moved element keep their pairs, and the rows it removed or made
  (`batchRows`), which nothing pairs, so a removed use's state never moves into one inserted in its place. A subtree
  moved to another parent breaks at its root, so every use in it starts fresh; one moved within its parent keeps its
  state. A hand edit of the same bytes and a program successor carry none; structural rungs pair such siblings, a tie
  resets them.
- At run time a component instance pairs with the one predecessor child of the same runtime parent at the corresponding
  origin, and only at a proved single site (an element of its parent's own declaration not below a loop or a nested
  function; a local arrow called once counts at its call) or as a keyed row (below).
- A placed view (a Router's page, an ESM parent's `_$at` placement) keeps its state and DOM when its placing body
  re-runs, if the new placement sits under the same contexts: the same keys in the placing owner's context record,
  Solid's boundary key, the image error-boundary key and the observation frame key included (`graphOf`,
  `application-client.ts`). Its root's record is its own copy, whose boundary forwards to the placing owner's
  (`ClaimantBoundary`), so the kept view's errors and pending reads reach the new run's boundaries. Each other value of
  the new placement that changed by identity is written into the view's root record, and into each record below the
  root that neither provides that context nor holds another value for it (`context-retarget.ts`). The same holds for
  each detached root kept inside the view, a retained library instance's or a placed view's, whose claiming owner's
  record was written, and for a retained library instance claimed by a new owner (`retainLibrary`); a library instance
  keeps its own observation frame. The kernel reports the key each record provides, and each context read records its
  context id on the reading owner (`setContextHook`); the walk that writes the records collects the owners that read a
  key their record took. Each instance that owns one of them re-runs in place with its state, and the others do not run
  (`rereadContexts`); a reader inside a retained library instance re-runs the instance that holds it, and a re-run
  holder creates the library instances it holds again, reported as KST_CLIENT_STATE_RESET rows. An instance under
  another instance that re-runs is created again by it instead, and a parked run (a superseded one still on screen during a held pass) is skipped, since its pass disposes
  it. A re-run entry's new Router reaches a kept page this way.
- Under a context set that gained or lost a key (a re-run layout that added or removed a provider), a new view mounts
  in its place, and the retired view's state is reported as KST_CLIENT_STATE_RESET rows with the update. When another
  component fails in the same update, the reverted layout mounts the page anew once more: its pre-update state is not
  restored.
- Each instance evaluates through the occurrence view (`occurrence-view.ts`): a component use resolves its origin by the
  element's occurrence path. Identical sibling uses, which no site row pairs, pair in source order when the removed and
  added rows with one content id and syntactic role under a preserved parent are equal in number on both sides and their
  component continues; a group holding any row the structural matcher paired or a batch removed or made, a different
  count or a changed role resets them. Uses below identical wrappers do not pair.
- Inside a module-level component a host call carries its read site (`readSite`, at a `Call` or `ChainCall`). A query
  read binds by its unit's read row (`NfQueryReadRowV1`) at that site, keyed by the component's content id and the path
  below it, so identical reads bind apart. Its managed read opens at its first call in each component run, under the
  run's owner, and closes with the run; a value-role read (`f(q)`, `f?.(q)`) hands the host a closure. A query read with
  no row marks its run unclassified. Bindings are kept by unit id; a component whose rows change re-runs. An in-place
  update parks both records' read entries and Router readers until commit or abort; a re-run reader takes them and sends
  no request unless its entry was mid-read or failed, its source reference moved or its binding is fenced. Once the
  updates in flight settle, each switch (a preview's apply or end, a release, the running release delivered again with a renewed server side by an environment apply) revalidates by exact key each key of a
  query with no live binding read, fetched or filled since the last switch, except one fetched under the current table and server-side value since that value became current. The first such read after the document's hydration began revalidates every query with no live binding whole, by key prefix: Router adopts a hydrated entry with no fetch, so a read no Karst code sees (a query passed as a value) holds a key no switch would name. Router keeps a payload entry until a read takes it, at any age; a read that takes one after that whole read (a key the server read in a branch the client does not hydrate, read later) gets the answer from before the switch. The patched Router reports each adoption (`_$onHydrationAdopt`); for a query with no live binding the key becomes a kept key of each capability that binds it and reads once for the document, in a microtask after the adopting read (a fetch inside a hydration trace never settles), or in a switch read pending then. Adoptions read once the capability's whole read has run, and from the start for a capability created after the document hydrated (a fresh rebuild, a later island), which may open under another server side; for the hydrating capability, created before the hydration begins, an adoption before its whole read is free. A switch whose server-side value (opaque `serverSide`: the release's from its record, a preview's from `carried`, else the saved one; [Client delivery: Public environment](client-delivery.md#gateway)) is known and equals the one those answers were read under (the last switch read's, or the opening's) revalidates none.
- A function-form primitive (`createSignal(fn)`, `createStore(fn, seed)`) is never carried; it is reported `derived: true`.
- A client binding to a server function (a cross-host row) rebinds when its row changes, and its readers re-run; a
  module-scope `action(save, …)` re-runs under the client's registration journal and updates in place unless kept
  code registers its url ([In-place update](interpreter-limits.md#in-place-update)). An application operation row
  whose server function changed only its body (a new entry id or server reference at the same slot and server
  declaration) keeps its binding, call and readers: the cell reads the reference id from the installed identity
  table at send; a call handed out moves to the target's cell. A revert restores running calls' cells and drops the
  attempt's calls. Program rows (by entry id) and query rows rebind.
- An affected component (code unchanged, a value it reads changed) re-runs its live instances and keeps its closure, so
  a declaration holding it as a value (`const Router = Page`) does not re-run, unless that closure ran during module
  load or a committed update's re-run (`LoadLog.entered`; a body first run in an async continuation started at load is
  not recorded): its readers then re-run as for a changed function.
- An update may keep its target and name changed environment rows (`changedAmbientRows`: `process`, `import.meta.env`),
  each a changed value for every module ([In-place update](interpreter-limits.md#in-place-update)).
- A library component (from an admitted host binding of an installed library, not the client library) rendered at a proved single
  source site adopts its predecessor instance, keeping its DOM and state, with the new props, which do not carry a write the
  instance made to its old ones. A function value the instance returns (a provider's memo, an accessor) is read under the
  instance's own root for its lifetime, so what it built survives adoption, including the children of a provider the library
  component returns. Client-library and run-time components, and context providers the application renders itself, are created
  again. An instance that reads its `children` outside a tracking scope is not adopted when the new props carry other `children`.
  Every other library position is created again and reported `library-component`. An installed application component (an external
  link target) rendered as a tag is a native root created again on each re-run and reported `installed-component`.
- While an update is unsettled, an instance whose owner is disposed is held, as is one whose claiming run is gone (one rendered inside a
  retained instance's children). At commit a held instance or interpreted child whose site the successor keeps and whose run re-ran
  stays held until a later render claims it, reading its predecessor's props, whose callbacks refuse KST_INTERPRETER_EVALUATION_INVALID;
  other held instances are disposed and reported. A revert re-adopts the running revision's instances. A live
  instance of a removed component inside a held instance that a removed component's run rendered (a section a page's
  library frame shows, the page's module dropped) does not fail the update `removed-component-live` when the
  update's end drops that instance: it runs, unshown, until then (an agent preview's end, a release's commit) and is
  disposed with it.
- Rows of a `For` pair by key when it sits at a proved single site, passes one arrow child without a spread, and keys by the row
  value or a literal projection; a row use pairs with the previous row of that key if it occurs once in both lists. Reading keys
  runs no authored code. Duplicate or unreadable keys, `keyed={false}`, a changed selector and nested lists reset, reported.
- A component containment boundary renders a component again with fresh state when a retired run of that instance or of a
  mounted ancestor (the instance each run belongs to, kept across in-place updates) refuses KST_INTERPRETER_EVALUATION_INVALID
  after the update settled, once per retired run; a repeat from the same run escalates through the parents' boundaries and ends at
  the instance whose run it was, which reports it and shows its fallback (a listener a module array keeps). A refusal of any
  other instance's retired run (a reverted preview's, or a sibling's callback a module kept) fails only that component's render:
  its boundary reports it and shows its fallback. A closure whose module left the instance (an update removed the module, or a
  preview or update attempt that added it ended) that a host kept and calls (a Router's page, a held callback) refuses the
  same way (`superseded-run`, saying which of the two), as its creating run's when a run created it, and its call fails only
  the render it is in, reported once (`onRefused`) though it leaves both the host's call and the render; the instance keeps
  running. So does a host's call into a closure a module declaration created whose value a save re-evaluated while its module
  stayed (a handler of `const handlers = make()` a registry kept), saying the declaration was re-evaluated or replaced. A
  retired run's `await` continuation rejects only its call; page code's call into its closure, made directly or through host
  code, throws only to its caller, reported once per run (KST_APP_RETIRED_CALLBACK); one during a render is contained as
  above. A
  revert retires only its attempt's code: an attempted run's closure, continuation or JSX read whose enclosing module-level function is
  current resumes under that function's lifetime (`Interpreter.released`), so shared module work a previewed component started finishes,
  a saved component's callback only the preview mounted runs on, as an unmount leak does, and a save that displaces the preview re-runs
  a child of an instance the preview mounted, reading the props that instance's run passed it. An attachment's write to such a run's
  `let` is admitted by the same test. In a relaxed module, a function,
  component or closure-valued `const` declaration the attempt replaced is current again, and the attempt's closure runs
  it: an instance the preview mounted with it (a `<Board />` a click showed under an unchanged parent) re-runs the saved
  body, and saved code holding it calls the saved body instead of refusing. An abort or refusal belongs to the instance that minted it or whose own entry first caught it (`ABORT_OWNERS`, `shared-client-adapter.ts`); an instance that meets another's through a call into that instance's code throws an ordinary `Error` naming it (the abort as `cause`) to its caller and does not stop for it, and a boundary of the instance that meets one unrouted (native code under its tree called the other's function) handles that `Error` as an ordinary throw.
- The host refuses an update before anything runs and keeps the running revision (KST_INTERPRETED_CLIENT_UPDATE_REFUSED):
  another activation or image, an inactive instance, an update already applying, a preview whose
  predecessor is not the running revision, or a preview or same-revision refresh whose affected state
  lacks the identity needed for rollback (`state-origin-ambiguous`). An accepted revision proceeds
  in place. A signal or store without a proved match starts fresh, as does a child instance that
  cannot be paired. The update reports the resets. If activation fails, the running revision resumes
  with any unpaired state initialized afresh. A release aborted after provisional application restores the prior update result and reports resets from the rollback on the next settled update. Restored module bindings retain their committed state records.
- A failed update (KST_PROGRAM_CLIENT_UPDATE_FAILED) retains or restores the running revision and reports the failure separately from a newer
  settled or saved head. Ambient effects and writes through borrowed host objects are not rolled back.
- A changed non-declaration module statement, external roster, module profile or execution profile,
  a removed mounted entry or a load-time write the update cannot replay (`module-state-written`,
  server KST_SERVER_STATE_RESET/KST_PROGRAM_SERVER_UPDATE_REFUSED; [In-place update](interpreter-limits.md#in-place-update)) cannot update
  in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE); the host mounts the target fresh (by a reload when the guard stops a reveal).
  Added modules initialize in the update, dropped ones retire at commit; explicit ESM updates natively.
  An agent preview, whose added entry slots are defined before its update runs, counts a route-level view (a Router's
  page, a Frame island) of a removed entry only if its re-runs leave it mounted: the re-run Router mounts the
  candidate's page in its place, unless that page renders pending or no Router re-runs the level, when the update
  reverts with `entry-removed`. A release's re-runs leave that page mounted, so it mounts fresh; until its reveal
  commits, the replaced instance's Router mounts no new level, whose identity a level of the replaced instance still
  holds (`graphOf`, `application-client.ts`). An agent preview
  refused in place, before or during its update, has no preview and reports no failure; its save mounts it.
- `class-changed` (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE on the client, KST_SERVER_STATE_RESET and KST_PROGRAM_SERVER_UPDATE_REFUSED on the server): a retained module's class or enum
  declaration changed, was added or removed, a removed module declares one, or a class's heritage or a static
  initializer reads a changed value (a heritage class itself never counts: it keeps its identity; a static initializer
  naming the class by `this` or `super` reads what its members read). No update replaces a class (or an enum) in place;
  the fresh mount or generation mints the target's. On the client, an instance the predecessor stored in an application
  signal keeps the old prototype, and calling its methods refuses KST_INTERPRETER_EVALUATION_INVALID `interpreter
  instance is retired` once the predecessor is disposed. An edit elsewhere in the module updates in place and keeps instances. When a value an
  unchanged class's other members read changes (a field initializer, the constructor, a method), the class passes
  the change on as a function does: a `const` that constructed it re-evaluates, a subclass included.

### Previews

- A preview runs only a complete, qualified client candidate bound to its exact basis (target, working source, draft
  generation, expected settled head, admitted host context; `source-target-previews.ts`). With
  `execution.partialComponentPreviews`, a component still arriving runs as a complete projection of its written
  prefix through the same admission, only in an interpreted client module; meanwhile the page's marked writes refuse ([Data](data.md#application-database)).
- A program candidate runs under its basis's server entries, query sources, configuration and profiles; one that
  changes any of them is held (KST_PROGRAM_PREVIEW_BUSY `server-entry-unsaved`), and a streamed call to an entry or query source the
  running saved revision lacks refuses with the same reason. A project candidate's changed interpreted server is applied
  before its client publishes and aborted at every end but its save ([Client delivery](client-delivery.md#source-previews));
  a page that runs saved code meanwhile, as one whose preview ended reverts before that abort, calls no preview code:
  its call to an id the applied preview lacks waits for the preview's end ([Provisional
  image](#in-place-interpreted-server-update)).
- The earliest-started call that names a target owns its previews until that call ends; a later call does not preview
  that target, and other calls still edit and save. For project source the target is the whole project. A program has
  one open preview stream (KST_PROGRAM_PREVIEW_BUSY `stream-busy`). A program's save, compatibility settlement or end
  (not an ephemeral program's save, which moves no head) and, for the project, accepted project progress end its
  previews; a recovered `saved` result, or a project retry's stored one, commits nothing and ends none; a stream whose expected head moved ends (KST_PROGRAM_PREVIEW_HEAD_MOVED `expected-head-moved`). A project preview that saved progress
  ended stays served and on the page until the following release replaces it. On PGlite and SQLite a preview's query
  snapshot whose turn comes while the host runs an activation refuses KST_SHAPE_CHANGED_DURING_WRITE before `BEGIN` ([Data](data.md#application-database)). A
  page's `_server` call on its key (a GET or a server function's POST) that arrives while an activation runs, or a GET that a landed save refuses KST_SHAPE_CHANGED_DURING_WRITE, runs on that save's image once no activation runs, when the executor reported
  that activation committed the preview (`onCommitted`), the two images declare the same entities and the preview
  lowered no renames or row rules (`#committedPreviewPin`); otherwise a call that waited runs on its key (a key the save ended names no served reference: the call refuses KST_SERVER_OPERATION_IDENTITY_REFUSED `unknown-server-reference`, or the anonymous perimeter's uniform refusal, and writes nothing), and a KST_SHAPE_CHANGED_DURING_WRITE stands, as it does for render reads (BUGS #1480). A delivery hold of the save's own record, or of a newer one that replaced it (`delivery-held` naming
  a record other than the one the preview runs over, recorded before or after the save), and admissions closing or resetting
  first revert it on every page, as a refused promotion's hold recorded before the save does. A hold of the record the preview runs over (the served one), a `delivery-held` with `supersededBy` (another accepted record was current when it was held; no hold) and a startup serving hold do not: the preview awaits the save's own release or hold. Cancellation, a refusal and a moved basis revert at once.
- Each preview is one provisional update transaction from the running saved revision that never commits; a page holds
  one ([Projection](projection.md#projection-inspector-and-palette), Local previews). A release stages against the last committed
  revision (`probeSharedInstanceUpdate`) and ends the preview in the task that applies, as a newer preview does.
  Settled-basis state keeps its value across previews and cancellation, which restores the
  settled code; a program mount whose stream ended moves to a newer saved head if one exists. Completed effects are
  not undone; library modules a preview loaded stay evaluated ([Client
  delivery](client-delivery.md#source-previews)). A preview may add, change or remove interpreted page routes and never
  navigates, pushes a history entry or reloads: after a revert, a person who navigated to a route only the preview had
  stays at that URL, where the saved Router shows its own outcome, and a document loaded there boots the saved release
  until the preview installs.
- A local candidate (`previewLocalCandidateV1`) is the running unit with one slot's literal replaced
  as the save writes it ([Authoring surface](authoring-surface.md#application-writes)), under local
  ids, each site paired with itself so state is kept. It refuses with no program running, under an
  agent preview, on a stale unit or a builder refusal; KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE is `unsupported`.
- A program mount running streamed code does not follow the head (KST_PROGRAM_PREVIEW_BUSY `stream-running`); one
  whose revert failed stops and releases its activation (KST_PROGRAM_PREVIEW_REVERT_FAILED `revert-failed`).

### Program lifetime and names

- A program belongs to one project instance; a clone does not inherit it. A `project` program is the
  shared app's. A `user` program is one user's private program, admitted only by a store opened
  with auth enabled (`admitUserScope`), including each ephemeral program's memory store; with
  auth disabled a create, update or save of one refuses KST_USER_PROGRAM_REQUIRES_AUTH.
- A program's owner is decided once, where its ID is minted, and never changes: a no-role account's named
  `generate`, or the owner `ephemeralOwner` reads from the call's conversation grant. It is on the marker and
  on the durable pointer, and is not revision identity. `ProgramIds.ownerOf` is the one read, null
  for a project program and an unknown ID; startup rebuilds it from the markers and then the durable
  list, so a durable `user` program with an unreadable or absent generation record keeps its owner.
  Requalification, restore and update keep the pointer's owner; a request cannot change it.
- Persistence is chosen at create: absent selects durable for a source-target create and
  ephemeral for an application `generate`. Updates never change it; only an explicit save makes a
  program durable. An ephemeral create naming a Program ID refuses KST_PROGRAM_PERSISTENCE_REFUSED `caller-named-id`; a
  `generate` naming a persistence its program lacks refuses `persistence-mismatch`.
- Before an ephemeral program settles anything, its marker is written durably in its generation record; a failed write
  refuses the create. Startup rebuilds the marked ids and the creating invocation index from every generation record
  before any create is admitted (until then KST_PROGRAM_GENERATION_REFUSED `generation-unavailable`); an undecodable
  record marks its id unusable (KST_PROGRAM_GENERATION_RECORD_UNREADABLE). A durable head always overrides the marker.
- An ephemeral program has one in-memory lifetime record. It ends through Discard (`discarded`), the
  provider's `release` (`released`), its program grace (`closed`) or a restart, and ends once.
  Ending starts every registered teardown step (generation run, previews, server activations,
  in-memory program and authoring state, mount stop event) without waiting; a step failure stops no other step. Afterwards every
  reference to the id (mount, mutation, retry, save, history, restore, promotion, repair, status,
  new turns, a retried create) reports KST_PROGRAM_ENDED with the end reason; the id is never reused.
- An end during a save waits for it and first settles an uncertain write from durable state.
- A program the application created (its reservation's origin is `application`) lives while a page
  has it open. Its references are each live client activation of it; Helm's open view of it (its
  tool view, whatever the program's state; the program list alone holds nothing), from Helm's
  `view` open until its close, repeated opens counting once; and each client that requested or joined its running run, until the
  run ends. A client's references go when authoring receives `releaseClient` for it
  ([Client delivery](client-delivery.md)), and a request whose client ended while it was in flight
  takes none. While it has none, a 10-minute program grace runs; a new reference cancels it, and at
  expiry the program ends `closed` ("no page had it open for 10 minutes"), which cancels its running
  run and closes that run's questions. An expiry whose end waited for a save keeps the program when
  a reference arrived meanwhile, also one released again, whose release started a fresh grace; an expiry whose end was refused starts the grace again. The grace
  starts at create, so a program whose run has no requesting client, and that nothing opens, ends a
  grace later. Programs Helm or an attached agent created count no references. A save drops the
  record and its grace.
- The whole in-memory revision chain, drafts, conversation bases, site evidence and invocation
  results stay in memory under the lifetime record; only the generation record and marker are on
  disk. A restart loses every unsaved program; nothing reconstructs it.
- Live ephemeral programs are listed project-wide, marked unsaved; other conversations may read,
  edit and save them under ordinary head checks. There is no count or memory cap.
- **Names.** A name is a non-empty string of at most 128 UTF-8 bytes, bound to one program in its
  owner's set, the project's or one user's (`program-ids.ts`); `bindName` takes the set from
  `ownerOf`. `resolveName(owner, name)` reads one set; `generate`, `reset`, named creates and their
  locks use it, so none joins, continues or frees another owner's program. `resolveMount(owner, name)`
  is what a mount shows: a no-role account and their chat's `read_programs` get their own, then the project's; an
  author and a signed-out caller get the project's. Concurrent creates under one owner's name join one
  program. Startup rebinds each owner's names from durable NF records. A name is freed when its
  ephemeral program ends. `reset` acts on the caller's set: it ends an unsaved named program, detaches
  the name from a saved one, which stays saved and listed, or with neither answers `programId: null`.
  The handle's `reset` and its refusals are [Catalog](catalog.md)'s. There is no rename.

### Generation runs

- A generation run authors one program through the standard source tools, linked to its program
  and conversation; it may make many observations, edits, repairs and saves, and ends with its
  turn or cancellation (`program-generation.ts`). Completion does not require a save.
- One run is active per program. A busy request refuses KST_PROGRAM_GENERATION_REFUSED `busy` with the running run's
  status; it neither starts a second writer nor queues, also while a viewer's claim holds the
  program (`beginTurn`, [Helm](helm.md)). A send on a program conversation waits in its queue. At most 5 application-origin runs and 2 Helm repair runs run concurrently per
  project; more refuse KST_PROGRAM_GENERATION_REFUSED `project-run-cap`. A run waiting on a question is
  not counted, and its answer resumes it even while the cap is full.
- A turn that runs longer than 10 minutes, not counting time with an open question, is aborted and
  the run ends KST_PROGRAM_GENERATION_UNSAVED `turn-timeout`. Other unsaved endings: `interrupted`, `turn-ended` (its
  detail Pi's error, if any), `prompt-refused`, `conversation-unavailable`, `classifier-pending`, `classifier-refused`.
- The host supplies the fixed target and expected basis, advances it only after confirmed
  settlement or save, and turns create intent into update only after that. A competing save
  requires reread and repair; the host never rebases onto unseen source.
- Cancellation stops generation, discards unsettled preview work and keeps settled revisions and
  durable saves. A run naming an ended program refuses KST_PROGRAM_ENDED; its conversation remains.
- A run records who started it (`startedByUserId`; absent with auth disabled); a retry or continue
  records its own caller. `cancelStartedBy(userId)` cancels that person's running generations on
  `project` programs only ([Accounts](accounts.md)).
- A mount-site generation resolves the stamped site first; its refusals are [Catalog](catalog.md)'s.

### Program admission and server execution

- A candidate is complete text source normalized to NF, or complete validated NF. A durable revision
  stores each module as its submitted text, and the module id is the NF id of that text: a text edit
  normalizes once and nothing is printed; a fill or instance update stores the text its batch
  spliced. With `authoring.autoReprint` a save stores the canonical print of each module it changes
  instead (`program-assembly.ts`). The service retains each revision's admitted NF in memory
  keyed by revision id and selector; a miss normalizes the stored source once. A module id that does
  not reproduce, from that normalization or from an auto-reprint that fails to normalize, refuses
  KST_ADMISSION_ARTIFACT_MISMATCH `program-canonical-source-mismatch`; a print the printer refuses returns the printer's
  coded refusal. Text edits and NF operations produce the next revision of one head.
- Assembly links one client and one server projection with one executable owner per declaration
  and state cell. Inline `"use server"` sites become private top-level server functions named
  `$karstInline_<32 hex of the site content id>`, one per distinct site of a module; the client
  projection holds only the cross-host stub (`program-inline-server-view.ts`). Only the linked view
  holds the rewrite: canonical source and stored revisions keep their sites, and client site rows
  bind to the view's rewritten ancestor ids. Sites inside query or action declarations, and in
  strict modules, refuse KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-server-form`, except a Router query's whole source
  argument. A query source reaching a `karst/db` write refuses KST_ROUTER_QUERY_SOURCE_INVALID `effectful`.
- External links cover every application reference, component tags and non-callable exports
  included; a relaxed link to a non-callable export binds the admitted live export. A program may
  import an admitted library specifier absent from the application's roster; its revision retains the selected
  client library closure, an issue relinks it to its client image's extension ([Client
  delivery](client-delivery.md#installed-packages-in-the-browser)), and mounting loads its static closure before binding.
- Server admission is independent of the accepted source image. The worker decodes the units,
  host-qualifies the record against its actual values, verifies the served descriptor of the
  Worker's current revision once per Worker and image (hashing modules through that revision's
  table snapshot), and creates a separate program linked instance with its own cells, bindings and
  lifetime. The source image binds the pinned Worker exactly or as an unchanged-execution alias; the
  boot image is revision 0, and an image of an older revision binds only when no module the record
  binds was re-imported since, otherwise KST_PROGRAM_SOURCE_IMAGE_UNPROVEN `unproved-image-alias` (`bindSourceImage`). The
  `program-activate` and `program-update` payloads carry each alias's revision. Entries publish only
  after initialization succeeds; failure disposes the candidate without retiring a predecessor.
- Dispatch is by host-issued activation and entry identity, including the entry's declaration
  content hash. An inline site's entry is keyed by the site's content and the server code it
  reaches. Predecessor instances drain under their pins; restart uses fresh instance identities.
  An activation is rekeyed in place to the unchanged-execution alias its generation serves after
  an ordinary in-place update; any other image refuses an update KST_PROGRAM_SERVER_UPDATE_REFUSED `image-mismatch`.
- A program publishes no URL path of its own. Project-service drives program server activations over
  the host's bearer-only control routes `POST /__karst/program-server/activate`, `invoke`,
  `retire` and `update` (`program-server-host-protocol.ts`); the browser gateway never forwards
  that prefix. A route that ran answers 200 with `{ ok: true, … }` or `{ ok: false, error }`: an
  `error` with `origin: "refusal"` carries the executor's coded refusal; one with `origin:
  "authored"` carries only the thrown value's `name` and `message`, so a program cannot forge a
  refusal. A transport refusal runs nothing and answers non-200 with a closed `reason`:
  `program-server-unauthorized` (401), `-route-unknown` (404), `-method-not-allowed` (405),
  `-request-too-large` (413), `-request-malformed` (400). The
  Worker checks arguments before the entry runs and its result before copying it; a value JSON
  cannot represent exactly refuses KST_PROGRAM_CALL_VALUE_NOT_JSON, never coerced, and a refused result's effects stand.
- **Program query sources.** A program `query(appFn, name)` whose source is an imported application
  `"use server"` function is a native query source (`program-assembly.ts`). Its id is `b3:` over the
  JSON array `["program-native-query-source/2", importingPath, queryDeclarationNodeId, localName,
  targetModulePath, exportName, sourceDeclarationNodeId]`; one module's native query sources name
  distinct local bindings. The `invoke` route takes `querySourceId` in place of `entryId` and
  resolves it only against the activation's pinned source image (`program-native-query.ts`):
  exactly one exported server declaration with that node id and one executable route for it, whose
  envelope and capability, table and drizzle-operator imports equal a fresh effects analysis
  (with analysis off, the open-authority twin); otherwise KST_PROGRAM_SERVER_BINDING_REFUSED `target-mismatch`. A source that is not read-only refuses KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED
  `environment-unsupported` at invocation, a source that calls `currentUser()` among them. The function
  runs in a read-only query snapshot attempt with `me` the program request's verified user or null, which no admitted source can read; its
  arguments and result are validated against the function's transport contract (KST_PROGRAM_CALL_VALUE_NOT_JSON). The call
  is held across an update and retirement like an entry invocation, bounded by the activation's
  invocation deadline; a retirement before it settles is KST_PROGRAM_DISPATCH_REFUSED `abandoned-in-flight`.
- Program server code may import the `karst/db` named collection operations and `transaction` (a
  strict program cannot: KST_STRICT_MODULE_IMPORTS_TRANSACTION), `karst/auth` `currentUser` and `asSystem` (KST_AS_SYSTEM_REFUSED if strict or
  `user`-scope), `karst/storage` (`Storage.metadata`, `Storage.grantUpload`), bound through the pinned image's own capability
  implementations. It cannot declare collections; it binds the schema module. An invocation holds its image and drain lease
  until its database work settles, in one application transaction begun at its first database call;
  operations cannot run during initialization or update, outside the invocation, or after it drains.
- While a server preview holds (from its apply's hold until its abort or commit returns), program calls, query source
  calls, activations and updates refuse KST_PREVIEW_BLOCKS_DATA_ACCESS `program`: at entry, before spending an id or staging a record; at a
  re-check after an await, releasing what it staged. One running when the apply starts drains with the application's
  calls and is cancelled at the bound, answering KST_PREVIEW_BLOCKS_DATA_ACCESS (its transaction rolls back); one still running refuses the
  apply `drain-timeout`. An [environment change](project.md#environment-changes) applying a changed `PUBLIC_` value in
  place refuses them likewise, with reason `environment-apply` in place of `preview-in-progress`. Project-service
  retries such an update every `updateRetryMs` while its target is still the saved head, for up to
  `previewRetryLimitMs` (120 s), then refuses KST_PROGRAM_MOUNT_NOT_UPDATED `server-update-failed`.

### Requalification and suspension

- Source acceptance, post-acceptance work, startup and status reads requalify nothing and never
  write (`program-reconciler.ts`). A save writes the head's `qualified` record at its
  admission occurrence, so an activation there reuses it. A program requalifies at its first
  activation at an occurrence with no record: a page mounting it, a mounted program's reveal in a
  new release, or an attachment succession. The activation waits a bounded time, then mounts or
  refuses with the coded result, and leaves a standing demand that follows the current occurrence.
- Activation needs a `qualified` record for (head, the accepted occurrence) and no suspension of
  the head; otherwise KST_PROGRAM_ACTIVATION_NOT_READY (`recovery-pending`, `accepted-source-absent`, `compatibility-pending`,
  `release-pending`, `head-moved`, `successor-pending`), KST_PROGRAM_IMAGE_NOT_CURRENT (`image-not-current`) or KST_PROGRAM_SUSPENDED. Program reconciliation never vetoes or delays
  source acceptance or publication.
- Requalification re-admits the head's unchanged source against a durable selector, in the
  store's own lease namespace with no cross-store lock. Identical material writes a compatibility
  record. Different material writes a qualified successor (`origin: requalification`) under the
  head check; only occurrence-following material may differ (module NF ids, bindings and ABIs,
  client libraries, style candidates, server entries, admission profiles). A difference in a
  source-fixed field is KST_ADMISSION_ARTIFACT_MISMATCH `program-material-drift` and writes nothing. A refusal writes a
  suspension with its diagnostics and keeps the head.
- A fault is KST_PROGRAM_RECONCILIATION_FAILED, retried after a doubling backoff a bounded number of times, then kept on
  the program's status. Each settlement or fault is a program change event. A suspension is an offer
  to repair, never an automatic model run; a successful repair clears it.
- A partition or extension change requalifies at the next activation. A program mount never switches
  the document's partition or reloads; a loader conflict refuses KST_PROGRAM_CLIENT_BINDING_MISSING `library-unavailable`.
- An ephemeral program requalifies the same way, with its records in its memory store.

### Saving, restore and promotion

- Saving names the expected settled head and writes the whole in-memory chain with its existing
  revision ids, then compatibility, then the head pointer as the commit point
  (`program-save.ts`); it then moves drafts, bases, evidence and invocation results to the
  durable backings and drops the lifetime record. Mounts, server entries and conversation bases
  need no update, and running instances continue. The save holds the program's mutation queue for
  the whole transition. A crash before the pointer loses the save (the program has ended, its
  orphan records are ignored, its id stays unusable); after the pointer, only unsaved draft bytes
  are lost. A retried save finds a head equal to its expected head and reports saved.
- Durable writes: units and NF records, then the revision, then compatibility, then
  compare-and-replace of the pointer, which first checks the unit closure and that every catalog
  record the revision's module texts name is stored (KST_PROGRAM_STORE_RECORD_INVALID `missing-unit`). Catalog records
  are written earlier, before any text naming them is returned ([Catalog](catalog.md#records)),
  create-only and durably under the exact mutation lease; a digest the store already holds is
  skipped, and a row whose text does not hash to its digest or is not a canonical record refuses
  KST_PROGRAM_STORE_RECORD_INVALID `malformed-request`. A read verifies each record once and holds it for the store's
  lifetime; a stored file that does not decode or hash to its digest refuses KST_PROGRAM_STORE_RECORD_INVALID
  `malformed-record`. An ephemeral program's records live in its
  `MemoryProgramStore`; a parse of its text reads that store first, then the durable store, copying
  each record found only durably into the memory store. A template form fills on a Program ID no
  program holds, so its records are stored durably before the ephemeral create that names them;
  adopting a chain copies the records its revisions name. A retried identical request recomputes
  the same ids and resumes. A failed write keeps the old head and closes new activation until it
  settles; an uncertain write is resolved from durable state before retry.
- Restore reads retained source and its program profile override, re-admits it against current
  configuration with the expected head, and writes a successor; an absent override inherits the
  current default. Setting or clearing the override re-admits complete source and writes a successor
  even with unchanged bytes; setting the existing value is a no-op. Effective profile changes reset
  affected runtime state. An ephemeral program's history and restore work from its in-memory chain.
- Promotion submits a separate project-source proposal and leaves the program unchanged
  (`program-promotion.ts`). It writes `"use interpreter"` and each module's effective
  profile directive, including inherited profiles; it refuses rather than widen strict authority
  or change the executor. Inline server sites are hoisted to named top-level server functions with
  the linked view's names, and the printed modules must normalize to the retained NF after that
  hoist. An ephemeral program promotes from its settled head.

### Mounting and replacement

- Each mounted client instance owns fresh UI state; application stores, contexts and providers
  keep their owners and are imported as the same instances. Context follows the Solid owner. The
  adapter applies the installed Solid compiler's dynamic-expression rules to admitted NF and binds
  through the installed `@solidjs/web` exports; no second runtime or reactive engine exists.
  Program client instances render client-only: a mount under an active hydration context refuses
  KST_PROGRAM_CLIENT_RENDER_REFUSED `hydration-active` and renders after the document's hydration ends.
- A compatible settled or saved head updates live mounts in place under the shared update rules.
  A source edit outside the program's external roster keeps its state. A running revision that
  re-admits to different material stops at the reveal with KST_PROGRAM_ACTIVATION_NOT_READY `successor-pending`; that
  reveal writes the successor and the mount reopens on it fresh without a document reload.
- Disposal removes program-owned roots, effects, handlers, DOM and server instances, never
  application-owned stores, providers or compiled modules.

### Program styles

- A program's CSS never enters the project stylesheet. Each revision records its unfiltered
  static class candidates; the server compiles one rule entry per rule-producing class against
  the style epoch of the release the request names and returns them with each open, update and
  stream response (`program-styles.ts`, `/__karst/program/styles`).
- Each release publishes an immutable style index (`/assets/style-index.v<PROGRAM_STYLE_INDEX_VERSION>.<digest>.json`).
  The epoch's compiler keeps its last index while the project CSS is unchanged; after a restart it takes the served
  release's file when its CSS equals the project CSS and its epoch and version match. The page inserts entries at their
  sorted positions so program and project rules order as one build, and deletes a rule no live program activation uses.
- A rule entry is `@layer utilities{@supports …{…}}` plus the class's hoisted `@property` and
  `@keyframes` rules. Theme-variable and keyframe dependencies are support entries keyed by `b3:`
  over their CSS; the page inserts a theme-layer one before the sheet's first `@layer theme`,
  appends the others, and removes none during an epoch. Every entry passes `inspectFinalCss` under
  `open-workspace` trust; a CSSOM insertion failure is KST_STYLE_ACTIVATION_FAILED `cssom-apply-failure`.
- A request for another epoch refuses KST_STYLE_EPOCH_MISMATCH `retry-after`. The server answers all or nothing:
  one refused class refuses the response with every refused class's own diagnostic, such as
  KST_STYLESHEET_SYNTAX_INVALID `utility-without-rule` ([Styling](styling.md)). Any other failure to bind or compile the
  release's epoch, a release the gateway no longer retains included, is KST_STYLE_TRANSFER_INVARIANT_BROKEN
  `report-system-fault` `{component: "program-style-epoch", phase: "bind" | "compile"}`.
- An epoch change sends one request per page, split under the 32 KiB gateway bound into parts
  sent in parallel and merged; any refused part refuses the whole, a `retry-after` one first, and
  a part answered for another epoch is KST_STYLE_EPOCH_MISMATCH (`requestProgramStylesV1`). It never blocks the
  release except on a KST_STYLE_EPOCH_MISMATCH `retry-after` refusal, which prepares the release again. Any other
  refused batch is retried per activation, so a refusal stops only the activations whose classes
  it names. The page's own KST_STYLE_TRANSFER_INVARIANT_BROKEN `coherence` covers a class still missing after one refresh,
  an index with rules but no `utilities` layer, and a second concurrent release activation; a
  response of another epoch is accepted when the adopted sheet already has every class.
- A mount whose own request failed stops with the server's coded refusal, the page's KST_STYLE_TRANSFER_INVARIANT_BROKEN, or
  KST_PROGRAM_MOUNT_HOST_FAILED for a transport failure; an attachment instance stops with KST_ATTACHED_PROGRAM_START_FAILED.

### Attached programs

- An attached program anchors at authored-site addresses in an accepted occurrence. It runs only through an admitted
  attachment execution selection binding the base occurrence, exact revisions, their compatibility, contracts, ordering,
  profiles and hook ABI for one scope and epoch; the base's witness is never restamped.
- With `execution.attachmentHooks` off, emitted modules are byte-identical to a hooks-free build, the attachment runtime
  is not loaded, an anchor read answers the node's `{node}` read with KST_ATTACHMENT_HOOKS_OFF, and an attach, update, detach or repair
  request refuses KST_ATTACHMENT_REFUSED_HOOKS_OFF `hooks-off`. On, an interpreted client's NF record carries `attachmentHooks`, and its
  application instance registers dormant hosts and element records and wraps handlers in dispatchers. A change applies
  through a startup successor: off suspends every attachment (KST_ATTACHMENT_SUSPENDED_HOOKS_OFF `setting-off`), on offers one bulk repair.
- A declaration's executor judges its anchors: ESM from compiled output (`attachment-hooks.ts`), interpreted from NF
  when asked (`interpreted-attachment-support.ts`). An intrinsic anchor under an intrinsic parent without spread, child
  property or marker-less insert supports both inserts as a static sibling, insert-after at the parent's tail when last.
  KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED refuses component, fragment, fragment-child, control-flow, callback-root and template-root positions,
  `<template>` content and anchors outside a host (`no-owner-scope`). ESM also refuses an own spread, tuple handlers and
  anchors in a loop or binding-declaring block, which interpreted admits (binders get no site); interpreted refuses
  beside a folded expression (`confident-sibling`), in control-flow callbacks but a keyed `For` row
  (`control-flow-host`) and spread elements' handlers. A handler replacement needs one function handler per DOM event
  (else KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE on the page) and one replacement per slot (KST_ATTACHMENT_HANDLER_CONFLICT). Order: priority, Program ID, operation ID.
- Each entry is an exported program function whose first parameter receives a scope narrowed to its contract: a getter
  per read or called binding, a setter only for an assigned `let`. The contract is that parameter's non-computed member
  uses and plain object patterns (else KST_ATTACHMENT_SCOPE_ESCAPES; a reassigned entry export KST_ATTACHMENT_ENTRY_NOT_EXPORTED), derived once at save against
  `scope(ref)` at each operation's anchor in its admitted base. A program's anchors share one host (KST_ATTACHED_PROGRAM_SPANS_HOSTS).
- One environment exists per native owner and program, shared by its anchors. It activates once its owner has hydrated
  (or mounted) and a selection with the program is installed: environment, top-level statements, placements, handlers;
  until then a replaced handler dispatches to the base. An error disposes only that environment; native output and other
  owners run on. Interpreted owners are host registrations at the entry's `host`; anchors resolve by site ref to element
  records, later ones included; a placement stays with its element, and it and a replacement read that element's scope;
  an element whose dispatcher or skeleton contradicts the operation refuses alone (KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE).
- A release's reveal moves an environment to the successor taking its host's continuity token (a paired component
  instance; a keyed `For` row, same selector, key once per list) and each scope to its anchor's sole successor element,
  else retires the scope (KST_INTERPRETER_EVALUATION_INVALID); a failed reveal keeps the predecessor. Page notices (KST_ATTACHED_PROGRAM_CONTINUITY_LOST), never failing
  owners: placements at repeated live elements reopen (`placement` `repeated-element`); a held host's environment waits
  for a claim, else closes (`host-dropped`); one whose host an update re-runs unpaired or switches executor closes to
  reopen fresh (`host-rerun`). A host its app removes closes unreported. While a preview or requalification is open
  nothing settles or opens; a re-run interpreted host's environment waits with its state, unplaced, dispatch at the
  base, takes an update committed meanwhile on its successor, and returns to its host on a revert; others run on.
- Requalification at a new base walks the last qualified contract forward: each anchor and binding pairs through
  verified correspondence, then binding kind and binder position are compared at each operation's rebased anchor under
  the new base's executor, across an executor switch too (`attachment-contract.ts`); value types and opaque kinds are
  not, and a hooks-off base takes the contract, host included, by correspondence alone. A lost anchor, host, binding or
  operation support (also one only the old executor had), a changed kind or position, or several hosts suspend the
  attachment (KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST), and a base no walkable history reaches KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED `basis-disconnected`; neither blocks
  acceptance. An uncomputable verdict, or an admission refusal outside a program's own operation contract
  (`admission-fault`, every running entry), stops the entry in memory (KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE), retried on a backoff. A refusal of a
  program's own operations durably suspends the program KST_ATTACHMENT_OPERATION_UNSUPPORTED names, or for a KST_ATTACHMENT_HANDLER_CONFLICT conflict the later one
  (`second`) in a succession and the resumed candidate in a bulk repair. A retry changing neither composition nor entry
  state commits no selection. An entry whose revision needs a successor stops in memory (KST_PROGRAM_ACTIVATION_NOT_READY `successor-pending`)
  and follows it along `origin: requalification` revisions; one behind an author's save suspends (KST_ATTACHMENT_SUSPENDED
  `program-suspended`). Only an explicit repair resumes a suspended entry, at its revision or the saved head.
- Acceptance, startup and native patches do no attachment work; startup reads the durable facts and leaves unsuspended
  entries unchecked. Requalification runs when a page snapshot asks for its release's base, the product agent reads the
  program or a request acts on an entry. A patch's release carries no selection and the page reads `attachments=settled`
  for it; an in-place release keeps the page's selection, its programs `held`, until that answer (retried with a
  backoff, dropped past the bound): a kept revision settles, a moved one updates in place (closing after three transient
  failures), an unselected one closes (KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-rerun`), as a cold or island commit's do. A page installs a
  selection only for its own host incarnation and base and a newer epoch, else KST_PAGE_REFUSED_ATTACHMENT_SELECTION, refetching.
- A page moves to an installed selection in one succession (`attachment-activation-controller.ts`): added programs open
  and changed revisions update in place with state carried by origin, committing together. A refused update reopens its
  program fresh (KST_ATTACHED_PROGRAM_UPDATE_REFUSED), a refused open leaves it not executing, and the rest commits; a transient refusal aborts all
  but removals, the page keeping its running selection (KST_ATTACHMENT_SUCCESSION_ABORTED).
- A delivered selection is bounded at 32 KiB (`PROJECT_ATTACHMENTS_MAX_BYTES`): a request over it refuses KST_ATTACHMENT_REQUEST_REFUSED and a
  succession suspends entries, highest Program ID first, until it fits (KST_ATTACHMENT_SUSPENDED), both `selection-too-large`.
- An unsaved program's entry lives in host memory only: a restart drops it, its end detaches it, a save makes it durable
  without a new selection. Detach, optional absolute expiry and the end of an unsaved program share one retirement path.
  Export is base-only and names the excluded programs; a composed export refuses KST_COMPOSED_EXPORT_UNSUPPORTED.

### Solid kernel

- `node scripts/solid-kernel-vendor.mjs check` holds the tree to the pin plus the three recorded patches (`change-set.patch`,
  `web-change-set.patch`, `web-server-change-set.patch`) and checks `types/` freshness and each vendored file's header; `rebase` and `record` move the pin.
- The change set adds the wiring guard sites, an unhandled-error hook (`setUnhandledErrorHandler`,
  `resetErrorHalt`), a caught-error hook told each error an error boundary collects with the boundary
  and the node that threw (a `StatusError`'s source, never a user error's own `source` field), whether that node is
  a hydrated boundary's hold of the server's error (`held`), and the node that read it (`setCaughtErrorHook`; the
  client runtime reports an app boundary's as the component's fault unless held, and lists it in the page context), native slot nodes, a permanent settling-cap halt that `resetErrorHalt` cannot revive,
  `retryHydratedErrors`, a context hook told each key a new record provides, under which each read records its context id on its owner (`setContextHook`, the
  kept-view retarget above), the Portal rule and the `onSettled` change below.
- A boundary on its fallback keeps its content's tree and holds its runs until the reveal (`heldRun`); a `Portal` there moves its region off its mount meanwhile, a placeholder keeping its place and the focus it held restored when it returns (`behindShownFallback`, `web/web.js`). Once an error boundary's fallback shows, the cleanups of the user and tracked effects behind it run, and those effects re-run at the reveal as a first run (`withdrawEffects`, swaps queued together share a walk; the client runtime names its detached roots, `setDetachedRootsHook`), and an error boundary disposed first releases them to the content's next claim; render effects and `Loading` fallbacks keep theirs. So a failed component's modal leaves with the swap, with what it wrote outside its region (a Kobalte `Dialog`'s `pointer-events: none` on `body` and `aria-hidden`), and returns live when the content recovers; upstream leaves it on screen, frozen, over a page it blocks. A swap to the fallback staged in a hold (a `Loading` re-armed by an `on` source the frame holds) moves nothing until that hold commits, and at the commit moves as a shown swap does (`heldSwapCommitted`).
- `onSettled` fires only after the writes staged before its user queue drains (a render callback's ref) commit: with dirty
  or pending nodes at that queue's start (`settledHeld`), an owned (`settled = true`) or unowned (`fire`) one re-queues for
  the next pass; a write made in the drain, a sibling callback's or an earlier effect's, holds none. Upstream fires at once and can show a stale ref. Ordinary tracked effects keep upstream's same-pass reads; a tracked effect's first clean run initializes it in place, unstaged.
- Evaluating the client library claims the settling cap at a fixed 100 rounds per drain (no setting)
  (`library-bundle.ts`). A breach publishes KST_SETTLING_ROUND_LIMIT_EXCEEDED with the transaction, rounds, limit and sites,
  then halts the document permanently; recovery is a reload.
- With `execution.reactiveJournal`, the first boot swaps in the journal
  (`decideClientReactiveJournal`, `reactive-journal.ts`): at most 10,000 closed transactions, 8 MiB
  retained and 4 MiB active, recording framework identities.

### Host lifecycle

- The kernel selects fresh versus existing state while holding the project lease.
- A candidate is prepared without mutating the previous active manifest. The adapter's readiness
  receipt must match the manifest's adapter, root, lease, generation, publication and manifest
  digest; promotion happens only after the receipt verifies. A failed candidate cleans up only its
  own resources and retains the prior active runtime.

## Limits

- Interpreted SSR and hydration do not exist: a rendered module must be ESM on both hosts, and
  programs never render on the server (their mounts render fallback during SSR).
- ESM code is not metered. `nfMetering: "disabled"` decodes in every resource posture but no
  producer writes it, so interpreter metering cannot be switched off. A relaxed HTTP handler's
  returned response body is the exception: its interpreted `ReadableStream` callbacks run on the
  retained response-stream frame after the invocation returns, unmetered while a body read runs.
- Allocation budgets bound one activation, invocation or request. Nothing bounds what an interpreter
  instance retains between invocations, so it can exhaust the Worker's memory (BUGS #1214).
- No server state survives a new Worker generation. A re-import restarts the state of reloaded
  modules; their old copies stay loaded until the generation ends.
- A synchronous hang inside host ESM code stops only by terminating the shared Worker.
- Strict interpretation has no client projection and no in-place server update. [Interpreter limits](interpreter-limits.md) lists what either profile cannot run.
- An unsaved program Helm or an attached MCP agent created has no references: it lives until
  Discard, `release` or a restart.
- No durable program deletion, no rename, no promotion UX or merge policy, no automatic route
  creation, model repair or package installation for programs.
- Program submissions are not type-checked; nothing checks a program's prop reads.
- Attachments only insert before or after and replace function-valued handlers. Value replacement, statement and server
  entry hooks, value composition (placement case 3), hiding, subtree replacement, composed export and attachment
  promotion are absent. Strict programs never attach (KST_ATTACHMENT_SUSPENDED `contract-refused`). A program has at most 64 operations.
- A body edit keeps an attachment environment only on a host paired by continuity token; a loading `For` row reopens. An
  anchor in a block-scoped declaration pairs only across an NF operation batch that kept it ([NF / IR: Site
  matching](nf-ir.md#site-matching)); at a hand edit of its file its attachment suspends (KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST;
  BACKLOG #1444).
- Kernel slot replacement is refused at runtime (KST_DUPLICATE_SLOT_DEFINITION), not by construction.
- Server-body ownership is by declaration site: an HTTP-method handler is a server body only where the
  route file declares it, so one re-exported from another module reads that module's globals, browser
  globals included; likewise a module helper that only server bodies call reads the client table, so
  a browser global there is accepted and fails when the server calls it.

## Decisions

- A kept placed view takes a changed provider value by having it written into its context records and re-running the
  instances that read it, because a layout's boundaries and object-literal provider values are new on every run:
  remounting the view on any changed value would reset the page on nearly every layout edit. A gained or lost context
  still remounts it. Rejected: re-parenting the view's owners, and remounting on any changed value.
- An agent preview updates in place over a Router's page of an entry it removes, because refusing it left a streamed
  write renaming the open page's component with no preview on that page, only its save. Only previews: a release's
  update leaves that page mounted through its re-runs and would fail `removed-component-live`. A page the re-runs
  leave mounted answers the up-front refusal, not that failure, so the page shows no error. Rejected: refusing every
  mounted removed entry.
- A server-function call the applied preview lacks but the saved image owns waits for the preview's end, because a
  cancelled or refused preview reverts the page before the server's abort, and the reverted page's saved reads were
  refused (KST_SERVER_OPERATION_IDENTITY_REFUSED, shown as KST_AUTHORED_CODE_FAILED). Rejected: aborting before the
  revert, which sends the still-shown preview's calls to the saved server; serving the call on the saved image, whose
  code the shared instance no longer runs; a client-side hold until a second notice of the abort.
- A project preview ended by saved progress gets no revert notice, because a page reverts at once
  but installs the release asynchronously, which showed the old saved page in between. Rejected:
  deferring the revert in the browser, which cannot know a release follows the notice.
- [Server globals](#ambient-authority-policies) are those every supported Node defines. Rejected:
  the host's roster (host-dependent), the newest (an older Node lacks some).
- Every free read that no binding or admission table holds refuses as unbound in normalization, and
  capability-namespace deferral exists only for `injected-only` code. Rejected: adding the deferred
  names to the never-rebind filter, which accepts `t("key")` when `app/i18n.ts` exports `t`, then fails.
- Server callables run under Solid's own server-function runtime and reach authority only through
  capability imports, so one authoring form serves ESM and interpreted code and Solid parity holds
  by construction. Rejected: a Karst `ctx` parameter, a port-marshalled membrane, a parallel dispatch.
- Each Worker holds one drizzle instance shared by the runtime and authored modules, frozen before
  authored code loads, because a patch would change packet reach. Rejected: a private runtime copy.
- A program's lifetime, source representation and producer are independent: complete NF is source,
  and an ephemeral program can be saved under the same id without a model run or remount. Rejected:
  tying ephemeral execution to the template route or requiring regeneration to keep a program.
- Inline `"use server"` sites in program source link through a view that hoists each site to a
  content-named private server function, so the client projection never carries the body and an
  edit outside the site keeps its entry. Rejected: sites in the client unit (it shipped database
  calls to the browser) and path- or ordinal-based names.
- A program module stores its submitted text, as project source does, so `source_read` returns what
  was written and exact-match edits keep working; whole print is the opt-in `authoring.autoReprint`.
  Rejected: storing the canonical print of every changed module behind a second-normalization guard.
- [Server tier is declared](#selection-and-admission), so a forgotten marker never makes a client
  body a route. Rejected: inferring it from calls, capabilities or bind edges (silent on a miss).
- Server emission drops only client-only declarations, which read a package with no server copy and
  could never load there; other load-time code stays, since a module without a directive may be
  server-only (a route file, a library only server code imports). Rejected: dropping every unreached
  declaration of such a module (it skipped a route file's load-time registration), a server module
  synthesized from the query census (it misses inline server functions and query sources), and
  client-only import stubs on the server (a load-time call throws or succeeds wrong).
- The host projects payloads onto [parameters](#server-execution): one coded rule for all
  executors. Rejected: the whole payload as first parameter (silently mis-binds several).
- Strict interpretation rebuilds inbound host data as frozen copies instead of freezing the host
  object, because a frozen Proxy can still return live unfrozen objects from its traps and no
  portable Proxy test exists. Rejected: refusing values whose seal cannot be verified.
- A program is accepted source kept outside the project's files and executed only by the
  interpreter, so a retained declaration has one execution path and no failure falls back to ESM;
  promotion creates ordinary source the gate may place in ESM. Rejected: running retained programs
  as ESM, and selecting the executor from provenance, retention or scope.
- `await` is resumable in the shared evaluator: each continuation is a fresh entry with no Solid
  owner, matching native Solid 2, where reads after an `await` are untracked. Rejected: refusing
  `await` and requiring `.then` chains, which generating models write poorly.
- Attached programs run only through one host-issued execution selection per scope and epoch,
  which admits the composition as authority while native and attached declarations each keep one
  owner. Rejected: an unrecorded runtime registry entry, and recompiling a combined native layer.
- A program's relaxed `process.env` is empty, because its source can come from an unauthenticated
  visitor's prompt through an application `generate`. Rejected: exposing the project `.env` names,
  and per-program names the application grants.
- [Catchable runtime errors](#profiles-and-crossings) cover native `TypeError` and `RangeError` and
  a strict built-in's `SyntaxError` or `URIError`. Rejected: catchable `TypeError` only.
- An uncaught relaxed runtime error leaves as the realm error and reporters find its KST_INTERPRETED_FORM_UNSUPPORTED
  through an identity origin, so an outer interpreted frame across a host frame, or an authored
  `Errored`, still catches it. Rejected: reminting KST_INTERPRETED_FORM_UNSUPPORTED at the entry boundary.
- KST_INTERPRETED_FORM_UNSUPPORTED names both an uncatchable Karst limitation and an uncaught native-equivalent error; the
  detail tells them apart. Rejected: a separate limitation code, until agents wrap those in `try`.
- An uncaught strict runtime error reports KST_INTERPRETED_FORM_UNSUPPORTED, which strict consumers already handle (rejected:
  KST_UNCAUGHT_THROW, which claims an authored `throw`). A capability's uncoded throw stays an uncatchable
  KST_INTERPRETED_FORM_UNSUPPORTED, being a Karst defect (rejected: catching it like an external ESM throw).
- A native member the interpreted tier lacks refuses KST_INTERPRETED_FORM_UNSUPPORTED when read, from a list pinned in source: no read is
  silently `undefined`, no `catch` takes the gap for a `TypeError`, engines classify reads alike, and calling another
  missing member is a catchable `TypeError`. Rejected: per-call host probes (vary by version, reads silent).
- A key the server's narrowed `process` or `globalThis` does not hold refuses KST_INTERPRETED_FORM_UNSUPPORTED at the read,
  because the native call succeeds and the narrowing is policy. Rejected: a catchable `TypeError`.
- A [native member gap](#profiles-and-crossings) refuses for computed keys too (`s[k]`, `k`
  `"substr"`). Rejected: static keys only, which leaves computed reads silently `undefined`.
- A [strict copy](#profiles-and-crossings) refuses reads of host prototype members, so `typeof
  d.plus` is not silent. Rejected: refusing at the call; a `TypeError` native code would not throw.
- Relaxed [`this`](#profiles-and-crossings) binds in any non-arrow function, so a `function`
  handler gets its element. Rejected: `this` only in classes (refuses plain functions ESM runs).
- A relaxed class is minted as a host constructor, prototype and members through the exposure seam,
  so `extends Error`, `instanceof` and host calls behave natively and every host call passes the
  retirement and frame checks. Strict refuses classes: its `Error` is the interpreter-owned
  `AuthoredError`. Rejected: an interpreter class model, which cannot `super()` into a host class.
- `BLOCKED_KEYS` admits three relaxed reads (above); host `.prototype` was already reachable through `Reflect.get`, and
  admitting it runs three-mesh-bvh's install pattern. Rejected: keeping the keys refused (breaks `Error` subclasses and
  library installs), and a client-only host `.prototype` (the two relaxed profiles would differ).
- A strict crossing refuses KST_CLASS_INSTANCE_AT_STRICT_CROSSING for any authored-class instance and any object whose prototype chain below its root
  defines an accessor, compiled and library instances included, so a prototype getter never reads `undefined` in strict
  code. Rejected: snapshotting getters there (runs host getters); KST_RELAXED_VALUE_AT_STRICT_CROSSING (blames authors for host faults).
- `class-changed` and `module-state-written` never update in place: an instance keeps its class's
  prototype, and a load-time write replayed doubles, skipped is lost; a runtime guard sees each write.
  Rejected: re-pointing instances; refusing mutating calls at load; static proofs (they leaked).
- The relaxed client activation fuel is 250,000: Melty Karts loads in 142,155 with `Explosion.tsx` and `Track.ts` on
  ESM. Rejected: 2,000,000 without starter changes (a runaway load loop runs 20x longer); 100,000 with more ESM.
- A page keeps its attachment selection across a release that carries none (a bare in-place release), its programs held
  until the settled answer for the running release. Rejected: dropping it at the patch (a silent close, no continuity)
  and running it before requalification (reads against an unqualified base).
- A Portal behind a shown fallback moves its region off its mount, back at the reveal; an error fallback's swap walks the owners for the effects to withdraw. Rejected: disposing the failed tree (loses in-place recovery), hiding its elements in place (writes authored attributes, misses text nodes), and a registry of effects with a cleanup (about 75 ns per effect).
