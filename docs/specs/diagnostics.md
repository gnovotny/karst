# Diagnostics

This document owns the rules for diagnostic codes and the per-code details the registry
rows are too short to carry: parameter contracts, reason vocabularies and boundary details. The
rows — code, fault, repair id, meaning, `fix`, `retry`, teaching requirement — are hand-authored TypeScript in
`packages/authoring-surface/src/registry/diagnostics.ts`; repair ids are listed in
`packages/authoring-surface/src/registry/repair-ids.ts`. Codes are API: a tool result whose diagnostics name codes
carries each one's `fix`, `stop` and `topic` in its `diagnosticGuide`; a result near its bound keeps only the `stop`
entries, or none ([authoring surface, Attachments and the MCP server](authoring-surface.md#attachments-and-the-mcp-server)).
The Pi bridge's own argument refusals carry the same entries; a codemode script's calls carry none. No result carries a
row's `meaning`: `explain_diagnostic` serves the whole row. Every failure carries a stable code, a span where one exists,
`expected`/`actual` where a comparison failed, and typed repair metadata when its row names a
repair.

## Registry conventions
A code is `KST_` plus a `SCREAMING_SNAKE` name that states the condition, not the fix:
`KST_UNRESOLVED_IDENTIFIER`, not `KST_DECLARE_IDENTIFIER`. It matches `^KST_[A-Z][A-Z0-9_]*$`, has at
most 48 characters, is unique in the registry and carries no group prefix. The prefix tells a Karst
code from a Node error code (`ENOENT`, `ERR_*`) or a code app code throws (`NOT_FOUND`): code-shape
checks, JSON schema patterns and text scanners all match `KST_[A-Z0-9_]+`, so a name ends the
identifier it appears in. Nothing reads meaning from a name's spelling or its place in the
registry; a check that needs a set of codes names them (`INTERP_OWNED_CODES`,
`STORAGE_DIAGNOSTIC_CODES`).

1. **A code names its condition; message wording is not part of it.** A code no longer raised is
   deleted with its row, and `explain_diagnostic` then misses it like any name the registry does not
   hold. No alias maps a removed or renamed code to another. Every row is served at each posture its
   `requires` admits.
2. **Fault attribution is explicit**: every code carries `fault: user | system`. *user* = the patch/program author can repair it (the repair tag says how); *system* = the host, configuration, or session infrastructure is at fault — never blame the program. The registry-level exemplar is KST_FUEL_EXHAUSTED (user fuel exhaustion) vs KST_INTERPRETER_EVALUATION_INVALID (host misconfiguration).
3. **Every failure carries typed repair metadata when its row names a repair** —
   `{ "repair": { "id": string, "params"?: object } }`; every repair id is registered in
   `repair-ids.ts`. A row with `repairId: null` (for example KST_UNCODED_INTERNAL_ERROR, a host internal error) is
   emitted without `repair`. A repair id has no instruction of its own: the
   agent-facing repair text is the row's `fix` and guidance `topic`, served in a result's `diagnosticGuide`, and its
   `meaning`, served through `explain_diagnostic`.
4. **Diagnostic shape** (the machine contract): `{ code, fault, message, node?, file?, line?,
   col?, expected?, actual?, tsCode?, params?, repair? }` (`GateDiagnostic`,
   `AuthoringDiagnosticV2`). `node` is a guard-key handle (`#fn_moveTask`); `expected`/`actual` are
   populated wherever a comparison failed (guards, assignability); `tsCode` is the
   TypeScript code behind a checker row; `params` are diagnostic-level params, distinct from
   `repair.params`. `AuthoringDiagnosticV2` requires `repair.params` on every repair (`{}` when
   none). The MCP-minted `WireDiagnostic` (`packages/authoring-surface/src/diagnostics.ts`) is `{ code, message,
   repair?, fault?, path? }`: `fault` only on graph-lane rows, `path` when the repair params name
   one.
5. **A `system` row stops the agent unless it is marked `retry` or `notice`.** `retry: true` marks a
   `system` row whose repair is to wait or refetch and call again (KST_DELIVERY_PENDING,
   KST_AGENT_REQUEST_RECONCILING, KST_GUEST_ROUTE_UNAVAILABLE); a `user` row never carries it.
   `notice: true` marks a row that refuses nothing, a warning or a note on a result
   (KST_CLIENT_STATE_RESET, KST_INSTALL_SCRIPT_SKIPPED); it carries no `fix` and no `retry`.
   A condition the author or agent cannot change (a host-built input, operator input, the
   installation) is a `system` row. `explain_diagnostic` gives the derived `agentAction`:
   `stop-for-review` for a `system` row with neither `retry` nor `notice`, else `continue-authoring` ([authoring surface, Guidance and the prompt](authoring-surface.md#guidance-and-the-prompt)).
   A new `system` row therefore stops by default, and a result naming it says `stop: true` in its `diagnosticGuide`,
   unless only its render evidence names it (a `rendered` failure or an app log `page-failure`): a page's failure
   never fences mutation, and Pi's bridge does not fence on an explanation of a code that results since the person's
   last message named only there ([authoring surface: bash](authoring-surface.md#bash), Pi bridge). A row may also
   carry `fix`, one imperative sentence naming what the author changes; a result naming the code carries it in its
   `diagnosticGuide` unless the bound cuts it, and the served row carries `fix`, `retry` and `notice` when present.
   Neither changes a gate verdict.
6. **Adding a code.** Add a row under its group's section comment in
   `packages/authoring-surface/src/registry/diagnostics.ts`, keyed by a new name in the name form;
   give it a registered repair id or `null`; state `requires` when it is a blob-storage code
   ([Teaching servability](#teaching-servability)); and put any detail that does not fit one meaning
   under this document's section for its group. The row must pass the [registry lint](#registry-lint).

### Registry lint

`scripts/lint-diagnostics.mjs` scans `PRODUCTION_SOURCE_PATHS` (`packages/*/src/**`,
`packages/browser-runtime/web/**`, `packages/browser-runtime/src/node/**`,
`tools/source-watch/**`), excluding the registry and `*.gen.ts` mirrors. It fails
on:

- (a) an emitted code with no row;
- (d) an emitter naming an unregistered repair id, a repair id its row does not admit, or a `tool`
  param no served authoring tool answers to;
- (e) a row whose name no scanned source names;
- (j) a registry key outside the name form or longer than 48 characters, a row whose `code` is not
  its key, or a key written twice;
- (k) an emit site whose fault its row does not admit, or a code constant bound to another code;
- (l) a blob-storage code (`STORAGE_DIAGNOSTIC_CODES` and KST_BLOB_COLUMN_WRITE_REFUSED) whose row states no `requires`, a row with a `topic`
  and no repair id, a `user` row marked `retry`, or a `notice` row with a `retry` or a `fix`.
- (m) a `user` row with no `fix`, unless it is a `notice`; the wording is not checked.

(a) and (e) count a name only in value position, a string literal or an exported constant; prose
and comments do not count. (d) and (k) read only literal shapes: an
object literal carrying `code:` with `fault:` or `repair: {id}`, and `new <Class>(…)` whose
constructor takes a code and a fault. A row admits its `repairId` plus every registered repair id
written in backticks in its `repairNotes`; a `user` row admits a `system` emit exactly when
`report-system-fault` is among those ids.

## Registry

The registry file groups its rows under section comments, in the order of the sections below: the
gate (parse and type, authority kernel, guards and concurrency); the runtime
(interpreter core through native rollback capture, the styling lane included); admission and the
serve-time hosts (blob storage through end-user identity); export, replay, the CLI workspace and
the Solid compile lane; then NF and template authoring, the classifier, and the product surfaces.
A code sits in its emitter's group.

### Gate: parse and type

Declaration-position and template-binder shadowing fail closed with
KST_COMPONENT_DECLARATION_FORM_INVALID and KST_INVALID_JSX_ATTRIBUTE_OR_CHILD. There is no native
intrinsic gate: native tag, attribute, event and ref validity is the installed checker's type
verdict (KST_TYPE_ERROR).

KST_HISTORY_WRITE_OUTCOME_UNKNOWN is
raised for an indeterminate accepted-transition WAL append, with `operation:"wal-append"` as its sole
repair arm. KST_DELIVERY_PENDING's repair names the exact `apr2_b3` accepted occurrence and `pdi4_b3` delivery
intent. KST_DELIVERY_INTEGRITY_FAILED compares the complete source-and-asset `ProjectContentAcknowledgement`.

**Accepted-history opening.** Empty or absent history proceeds to the first sequence-zero opening;
a non-empty location without a `history.sqlite` of this release's header format is KST_HISTORY_LOCATION_NOT_EMPTY, a system hold whose
message names the cause (files without the database, an invalid header, another format's `found` and `expected` header
value, a journal without its database) and whose emitter preserves the location unchanged and reveals no decoded record. There is no
schema selector, schema-floor write, historical re-certification, migration or compatibility repair.
Malformed boundary values use KST_AUTHORING_COORDINATION_FAILED; missing, corrupt, or mismatched
source/asset/normalized/claim/style closure uses KST_HISTORY_INTEGRITY_FAILED. A catalog record write whose text does
not hash to its digest or is not a canonical record refuses KST_AUTHORING_COORDINATION_FAILED `malformed-input`; a stored
row that does not hash to its digest holds KST_HISTORY_INTEGRITY_FAILED `divergent-closure` (`corrupt-closure` when it
is not JSON), its digest as `artifactId` (`history.ts`).

#### Candidate refusal location parameters

A user-fault refusal raised while normalizing or deriving a candidate project file may add these
optional params to its code's own repair params:

| Param | Meaning |
|---|---|
| `candidateFile` | Candidate project path being normalized |
| `candidateDeclaration` | Name of the module-scope declaration that contains the refusal, when that statement declares one name |
| `candidateStart` / `candidateEnd` | Zero-based UTF-16 offsets into the candidate file, end exclusive |
| `candidateLine` / `candidateColumn` | One-based line and UTF-16 column of `candidateStart` |
| `candidateExcerpt` | `{startLine, text}`: the candidate lines from two before to two after `candidateLine`, added to the first three located diagnostics when a project template or blueprint fill (create or instance update) is refused. The filled candidate never lands, so no source read can show it. Lines are counted as `candidateLine` counts them (CRLF, CR, LF, U+2028 and U+2029 each end one) and joined with LF. A line longer than 240 UTF-16 columns keeps the 240 around `candidateColumn`, with `…` where it is cut |
| `candidateSource` | `{path, text, utf8Bytes, shownBytes, continues}`: the text of a module the refused project template or blueprint fill creates, added to the first diagnostic that names it by `candidateFile`, `module`, `modulePath` or `path`. The refusal's message says the module is generated from the template and the values passed, was never saved, so `source_read` cannot show it. One refusal carries at most 24 KiB of such text, each module cut after its last whole line within what is left; a module with no room adds no param and its message says so. A module the fill replaces stays readable at its accepted text and adds nothing, and so does a `component.extract`'s new module, whose code is the caller's |

The span is the innermost located site: the refused syntax node when the raise site has it,
otherwise the innermost enclosing statement (or variable declarator). KST_PARSE_ERROR uses the parser's
position. The message ends with `(candidate <file>:<line>:<column>)`. These params locate candidate source only. They are not
accepted-source `file`/`node`/`line`/`col` fields and never address accepted history.

Refusals raised after lowering hold names, not nodes. They locate the authored site they name:
an import binding, re-export specifier or `import()` call; the later of two bindings of one
local or type alias; an export-list element or the later default export; the first reference to
an unbound name; or the named top-level declaration. KST_RESERVED_BINDING_NAME uses the invalid binder. A refusal that names no site in
its file keeps only `candidateFile`. KST_TYPE_ERROR type verdicts add these params from the checker's
one-based position, without `candidateEnd`.

These params address the bytes the agent submitted, including refusals raised after an
auto-repair or auto-reprint rewrote the file, whether the change is prepared warm, at project
opening, or by release upgrade. The same applies to a producer's own `{path,start,end}` span
(KST_ROUTER_QUERY_SOURCE_INVALID, KST_ROUTER_QUERY_KEY_INVALID, KST_QUERY_CAPABILITY_INVALID,
KST_COMPILE_WITNESS_INVALID, KST_QUERY_CACHE_ACCESS_UNSUPPORTED, KST_ROUTER_FORM_BINDING_INVALID,
KST_QUERY_RENDER_OWNER_UNRESOLVED, KST_ACTION_TRANSFER_UNSUPPORTED, KST_OPTIMISTIC_MAPPING_UNSUPPORTED) and the `path:line:column` or `path:offset` its message names:

- A span repair maps the position back through its edits. Every repair must therefore be a span
  edit.
- A position inside text a repair inserted, or anywhere in a reprinted file, has no agent position.
  The refusal keeps `candidateFile` and `candidateDeclaration`, omits the offsets, line and
  column, and its message ends `(position omitted: <file> was reprinted)` or
  `(position omitted: it is inside text an auto-repair inserted in <file>)`. A producer span
  keeps `path`, omits `start` and `end`, and its message names only the path.

#### Accepted-history repair parameters

These repair payloads are closed and typed. They identify the exact history operation or
delivery evidence that an agent must present to the owning host; they do not authorize an agent to
rewrite accepted history, choose a replacement record, or bypass a source precondition.

```ts
type AuthoringFaultParams =
  | { readonly component: "accepted-history-input"; readonly reason: "malformed-input" }
  | { readonly component: "project-preparation"; readonly step: PreparationFaultStepV1 }
  | { readonly component: "project-authoring" }
  | { readonly component: "project-admission-gate"; readonly reason: string }
  | { readonly reason: string };

type AcceptedHistoryIntegrityReason =
  | "missing-closure"
  | "corrupt-closure"
  | "divergent-closure"
  | "history-gap";

interface AcceptedHistoryIntegrityFaultParams {
  readonly component: "accepted-history-integrity";
  readonly reason: AcceptedHistoryIntegrityReason;
  /**
   * The required delivery artifact the closure lacks, when the load can name it. An interpreted
   * unit or NF record id is named first; recovery never recompiles it.
   */
  readonly artifactId?: string;
}

type ColdGateClaimBasisHoldReason =
  | "missing-basis"
  | "corrupt-basis"
  | "incomplete-basis"
  | "record-mismatch";

interface ColdRecoverAcceptedClaimBasisParams {
  readonly reason: ColdGateClaimBasisHoldReason;
}

type ColdGateClaimBasisMismatchReason =
  | "accepted-revision"
  | "owner-root"
  | "authority-root"
  | "reconstruction";

interface RestoreDurableAcceptedClaimBasisParams {
  readonly reason: ColdGateClaimBasisMismatchReason;
  readonly acceptedGateClaimBasisId: `agcb1_b3:${string}`;
}

interface UseSupportedClaimIndexRosterParams {
  readonly reason: "index-roster" | "index-epoch";
}

interface ColdRederiveProjectFactsParams {
  readonly reason: "invalid-facts" | "invalid-transition";
}

type AcceptedHistoryWriteOperation = "wal-append";

interface RecoverAcceptedHistoryWriteParams {
  readonly operation: AcceptedHistoryWriteOperation;
  readonly action: "cold-recover";
}

interface RetryPendingDeliveryParams {
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly deliveryIntentId: `pdi4_b3:${string}`;
}

type AcceptedHistoryDeliveryIntegrityReason =
  | "receipt-mismatch"
  | "acknowledgement-mismatch"
  | "installed-revision-mismatch"
  | "artifact-mismatch";

interface AcceptedHistoryDeliveryIntegrityFaultParams {
  readonly component: "accepted-history-delivery";
  readonly reason: AcceptedHistoryDeliveryIntegrityReason;
}

interface SelectEmptyProjectHistoryParams {
  readonly requiredSchema: "source-complete-incremental-basis+authored-sites/6";
  readonly action: "select-absent-or-empty-location";
  // Present together when a header marker differs.
  readonly reason?: "application-id" | "user-version" | "journal-mode";
  readonly found?: number;
  readonly expected?: number;
}
```

`AuthoringFaultParams` names where an authoring fault arose: malformed values supplied to a
history operation use `accepted-history-input` `malformed-input`; an uncoded throw in preparation
uses `project-preparation` with the failing step (`project-revision-preparer-join.ts`) and keeps the
throw's message, and its stack goes to the service process's stderr as `preparation-fault: <step>:
<stack>`; a thrown coordinator fault uses `project-authoring`; a
thrown gate fault uses `project-admission-gate` with the fault text as `reason`; the authoring
policy's own fault carries only `reason`. `AcceptedHistoryIntegrityFaultParams` is for durable closure, never a stale authoring
input. `RecoverAcceptedHistoryWriteParams` identifies the only ambiguous write: an accepted
transition WAL append.
`RetryPendingDeliveryParams` carries both exact accepted and delivery selectors; a retry never
creates a second pending member. The four `AcceptedHistoryDeliveryIntegrityFaultParams` reasons cover receipt, atomic
project-content acknowledgement, installed-revision, and
published-artifact correspondence; producers do not forward arbitrary adapter error strings.

#### KST_MALFORMED_WIRE_INPUT and KST_INTERNAL_FAULT boundary details

KST_MALFORMED_WIRE_INPUT includes structural decode and validation failures. NF wire admission also uses it when a
decoded project fails project-level canonical re-validation: per-file content IDs must rederive,
and printing every file then honestly normalizing the complete project with its import manifests
must reach the same project. A structural `IrError` remains an invariant break.

`admitWireProject(files, provenance)` (`@karst/nf-transform` `wire-admission.ts`) picks the code
by provenance. `wire` input from the untrusted channel is KST_MALFORMED_WIRE_INPUT, a user fault with `refuse-wire`;
`internal` input from authoring derivation is KST_INTERNAL_FAULT, a system fault with `report-system-fault`.
KST_INTERNAL_FAULT is every Karst-side failure: an authoring or preparation invariant, a result over its bound,
an unavailable host port or interpreter.

Project-identity rehydration is always KST_INTERNAL_FAULT, a system fault with `report-system-fault`.
`asModuleProjectId` and `asStyledProjectId` (`@karst/atlas` `project-id.ts`) are the only doors
into their branded identity spaces and require `prj_` plus 64 lowercase hexadecimal characters.
Their closed reasons are `invalid-module-project-id` and `invalid-styled-project-id`.

The typed style-dependency graph seam (`@karst/nf-transform` `style-dependency.ts`) is always
KST_INTERNAL_FAULT, a system fault with `report-system-fault`. `canonicalStyleDependencyGraph` refuses
unknown `kind`, `resolutionKind`, or `trustClass` before trust derivation, freezing, or hashing. Its closed reasons
are `invalid-style-dependency-kind`, `invalid-style-resolution-kind`, and
`invalid-style-trust-class`. The graph seam also refuses `invalid-logical-path`,
`invalid-content-id`, `invalid-byte-length`, `duplicate-logical-path`, and malformed
`StyleDependencyGraphId` and `ProjectCandidateSetId` values with `invalid-style-dependency-graph-id`
and `invalid-project-candidate-set-id`. Safe field labels may be named; untrusted values are never
included or stringified.

Graph payload, id and canonicalizer inputs are validated before property access, sorting, encoding,
or digest parsing. Collections must be arrays; tuples and records must have their required non-null
shape; graph drafts require portable paths, exact content IDs, safe non-negative integer
`byteLength`, and either no `mimeType` or a nonempty primitive string. Closed reasons include
`invalid-structure` and `invalid-text` plus the path, content, byte-length, duplicate, enum, and
identity reasons. An optional safe typed `field` label may be included.

Authoring decode of those closed-enum values uses KST_PROJECT_CHANGE_INVALID with `fix-project-change`.
Checkpoint/WAL decode keeps KST_INTERNAL_FAULT. Structurally valid missing or
contradictory trust classification is KST_STYLE_TRUST_CLASS_MISSING or KST_STYLE_TRUST_CLASS_CONFLICT, not KST_STYLE_PATH_ESCAPE.

A standard source-target tool whose host port is not installed refuses KST_INTERNAL_FAULT as a system fault
with `report-system-fault` and a `reason` naming the port: `source-preview-unavailable`,
`templates-unavailable`, `catalog-instances-unavailable`, `catalog-assemblies-unavailable` or
`application-projection-unavailable`.

The `bash` protocol adds two KST_INTERNAL_FAULT reasons: `bash-interpreter-unavailable` (the just-bash
interpreter does not load; raised before the script runs, so the invocation is not recorded as run)
and `bash-result-bytes` (the result does not fit the MCP result bound even without stdout and
stderr). An `edit` inside a `bash` result whose material fields do not fit is sent as its envelope,
as a write tool's result is, never as `mutation-result-bytes`.

#### KST_EXECUTION_PROFILE_UNSUPPORTED reason details

KST_EXECUTION_PROFILE_UNSUPPORTED repairs are `choose-supported-execution-profile` with `{reason, ...}`. The optional
parameters are `entry`, `binding`, `executionProfileId`, `replacement`, `modulePath`, `localName`,
`users`, `callee`, `directive`, `abi`, `projection`, `profileProjection`, `tier`, `kind`, `nodeId`,
`phase`, `flavor`, `expression`, `profileId`, `setting`, `value` and `cause` (the analyzer's own
reason, when an analyzer refusal became `unsupported-construct` or `unsupported-external-binding`).

A preparation refusal's row message names the reason, the binding or module and the `kind` or `cause`
(`coded-diagnostic-rows.ts`). Four row shapes add the admitted form as the next write:
`jsx-condition-in-conditional-branch` (the inner condition as `<Show>`, a `? :` chain as `<Switch fallback>`/`<Match>`),
`jsx-and-condition-under-or` (`a ? <X /> : c`), `DynamicImport` with a `specifier` (a static import of it), and
the publication `ownership-overlap` with `users` (`"use esm"` as the first line of `binding`). The message names
no line: the row carries an NF node id, not a source position.

Closed `reason` (`NfQualificationReason`, `@karst/nf-core` `nf.ts`):
`missing-binding` · `duplicate-binding` · `ownership-gap` · `ownership-overlap` ·
`mixed-module-ownership` · `invalid-entry` · `dependency-cycle` · `unsupported-construct` ·
`unsupported-external-binding` · `unsupported-profile` · `unsupported-projection` ·
`conflicting-execution-directives` · `conflicting-profile-directives` · `program-esm-directive` ·
`unsupported-execution-directive-scope` · `unsupported-server-form` · `unknown-global`.

`conflicting-profile-directives` refuses opposing module-prologue
`"use strict-profile"`/`"use relaxed"` selections (`{reason, binding}`, with the module path as binding).
`unsupported-execution-directive-scope` also covers function-scoped profile directives.
`program-esm-directive` refuses a program target's explicit `"use esm"`; source-owner selection
cannot produce an ESM program module. These reasons keep the selected-profile repair above.

Ordinary publication refuses `ownership-overlap` when compiled server code imports a module that
the server NF record owns (`{reason, binding, users}`): `binding` is the interpreted
module, and `users` lists its compiled importers in sorted order. The ESM image emits no module
for `binding`, so the import would fail at load. Only imports the emitted server module keeps
count; a page helper only components use is not emitted
([Execution: Server execution](execution.md#server-execution)). The repair selects the `esm`
executor for `binding`, or moves the shared code into a module both executors can use.

With `delivery.ssr` on, a module server rendering reaches that is not ESM on both hosts refuses
`unsupported-projection` with `{reason, projection: "ssr", modulePath, setting:
"execution.defaultExecutor", value: "esm", directive: "use esm", replacement}`: SSR does not render
interpreted modules yet, so the repair sets the project default executor to `"esm"` or adds
`"use esm"` to `modulePath`.

`kind` names the refused NF node kind, a program construct, or the refused link or read
(`cross-host` · `component-tag` · an external-binding kind). A record whose execution profile
descriptor disagrees with the host's is the system-fault KST_ADMISSION_ARTIFACT_MISMATCH `profile-descriptor-mismatch`. `tier`, `projection` and `profileProjection` name the
derived owner and the partition or profile projection.

The `unsupported-server-form` and `unknown-global` reasons apply to the relaxed profile (`relaxed/v10`); only
`unsupported-server-form` also applies to strict-profile modules:

- `unsupported-server-form`: a Router query/action declaration, a core action declaration on the
  server projection, an inline `"use server"` site inside a Router declaration (or, in a program,
  inside a core action), or an inline site in a strict-profile module. A client core action
  (`const add = action(function* () { ... })` from `solid-js`) qualifies: it is Solid's own value,
  with no Karst binding, and on an application client an inline site its generator calls is an
  ordinary inline site. A Router query's whole source argument (`query(async () => { "use server";
  ... }, key)`) is not refused: it is an inline site like the others, read by reference. A site
  nested inside that source or in any other argument still refuses. Other inline sites are admitted
  through the program linked view; promotion refuses them with `phase: "promotion"`.
  `replacement: "top-level-use-server-function"` tells the author to declare a top-level
  `"use server"` function. A client module-level Router query wrapped in `withLiveRefresh`
  qualifies when the wrapper is a direct import of `karst/reactive-data#withLiveRefresh` (the
  `relaxed-live/v1` row); a local alias or re-export of the wrapper refuses with
  `replacement: "import-with-live-refresh-from-reactive-data"`. On the server projection a
  module-level Router query that server code references qualifies the same way: it evaluates to
  its key-only value ([execution, Profiles and crossings](execution.md#profiles-and-crossings)). A client module-level Router action wrapped in
  `withOptimism` qualifies when the wrapper is a direct import of
  `karst/reactive-data#withOptimism`; a local alias or re-export refuses with
  `replacement: "import-with-optimism-from-reactive-data"`. On an application client, a Router action
  declared in a component body (`withOptimism` included) refuses with
  `replacement: "declare-action-at-module-scope"`: only a module-level `const run = action(save)` binds a managed
  action. An inline `useAction(action(save))` qualifies as Router's own unmanaged action
  ([Data, Declarations and projection](data.md#declarations-and-projection)). A binding that spells a site's reserved
  `$karstInline_<hex>` name refuses as `duplicate-binding` with `replacement: "rename-binding"`.
- `unknown-global`: a free reference, or on the server projection a `globalThis.x` /
  `globalThis["x"]` member, names no declaration, import or link and is not a row of the
  projection's exact ambient table (`{modulePath, localName, binding,
  projection}`); `replacement: "declare-or-import-binding"`. The client `globalThis` is a host row
  (the realm's global object, like `window`), so its members are not checked against the table.
  The `relaxed/v10` client table holds every browser value global a compiled open-client
  module sees, so a name refuses there only when it is outside `BROWSER_VALUE_GLOBAL_NAMES` and the
  standard rows: an undeclared name, `eval`, `Function`, a deprecated global (`name`, `status`,
  `event`) or an `on*` handler property. The server table has no
  browser globals other than its Fetch rows, and no timers or microtasks, so `document`,
  `FormData`, `Blob`, `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval` and
  `queueMicrotask` refuse here on the server projection.

Relaxed `unsupported-construct` kinds for uses of a table row that no native value supports:
`ambient-assignment` for assigning a row or writing a member of the server `globalThis`;
`ambient-constructor` for `new` on an interpreter row (`undefined` · `NaN` · `Infinity`) or the
server `globalThis`; `uncallable-ambient` for calling an interpreter row or the server
`globalThis`. Host rows (the standard globals, the browser rows and the
client `globalThis`) are called and constructed natively, and their members are written natively;
assigning a row itself refuses. Other program kinds: `fragment-intrinsic-child` (a fragment as an
intrinsic element's child, which the installed Solid compiler also rejects;
`replacement: "inline-fragment-children"`),
`ref-expression`, `jsx-condition-in-conditional-branch` and `jsx-and-condition-under-or`.
`DynamicImport` with `replacement: "use-static-import"` (`{kind, replacement, specifier, nodeId}`,
no `specifier` for a computed one) refuses an `import()` whose specifier is a package or computed
one or whose target is outside the partition; with `{kind, replacement, specifier, binding}` it
refuses one whose target declares `binding` for the other host (a `"use server"` function), which
the namespace could not list; with `{kind, replacement, specifier, profile: "strict"}` it refuses a
strict target, which has no namespace. Its message names the static import to write, and for a
package or computed specifier also `dependency_add` (`admittedForm`, `coded-diagnostic-rows.ts`).
Two program kinds refuse `await` positions the relaxed evaluator does not resume
(`{kind, replacement, nodeId}`, `nodeId` the `Await`): `await-position` for
suspension in a `new` callee, an assignment or update target, switch selection, JSX or
binding defaults (`replacement: "hoist-await-into-const"`), and `await-outside-async` for an `await`
whose nearest function is not async (`replacement: "await-inside-async-function"`; normalization
refuses that form first). Calls such as `f(await g())`, `new` arguments, optional chains, an
assigned value such as `o.x = await g()`, ordinary value expressions and resumable statement
operands such as `if (await ok())` and `for await` qualify. Async generators refuse by `flavor`.
A sync generator's `yield` or `yield*` qualifies only at statement level (`yield v;`,
`const x = yield v;`, `x = yield v;` to an identifier, `return yield v;`, each also under type-only
`as` or `!`); any other position refuses program kind `yield-position` (`nodeId` the `Yield`,
`replacement: "hoist-yield-into-const"`).
Two program kinds refuse intrinsic content attributes the browser adapter does not lower (without
a spread; `{kind, replacement, nodeId}`, `nodeId` the `Attr`): `children-attribute` (a `children`
attribute; `replacement: "move-children-into-content"`) and `text-content-with-children` (a static
or dynamic `textContent` on an element with JSX children, which the installed compiler drops;
`replacement: "remove-text-content"`). The adapter keeps its KST_PROGRAM_CLIENT_JSX_UNSUPPORTED checks as guards.

Four program kinds refuse JSX positions where the installed compiler's static analysis and the
relaxed evaluator would compile differently (`{kind, binding, replacement, nodeId}`):
`jsx-let-confidence` (a never-reassigned `let`/`var` with a constant initializer, which the
compiler bakes; `replacement: "declare-with-const"`), `jsx-source-order-confidence` (a `const`
read before its declaration ends in source order, which the compiler does not fold;
`replacement: "declare-before-use"`), `jsx-compiler-fold` (a form Babel's `evaluate()` folds and
the evaluator does not: a call of an unshadowed `String`/`Number` or listed global function, a
`String.*`/`Number.*`/`Math.*` member call other than `Math.random`, a method call or member read
on a string or number literal, `||`/`&&`/`??` decided by a constant left side, `?:` decided by a
constant test, `void`, or a destructured `const`; `binding` is the callee, member or operator;
`replacement: "inline-literal"`), and `jsx-compiler-deopt` (an object or array constant referenced more
than once, which Babel does not fold and the evaluator does; `replacement: "inline-literal"`). A disagreement no named form covers refuses as
`jsx-compiler-fold` or `jsx-compiler-deopt` by direction with `binding: ""`. Two more kinds refuse
intrinsic `style`/`class` literals whose installed per-key split would differ (without an element
spread or a spread member, which the compiler never splits; `binding: ""`):
`jsx-style-computed-order`, a `style={{…}}` literal in which a computed member
follows a member the compiler splits out (not inlined or dropped), such as
`{color: c(), [k]: "x", width: w()}`, which the installed compiler mis-splices into
`style(el, {color: c()})` (`replacement: "move-computed-style-keys-first"`;
`{[k]: "x", color: c(), width: w()}` and `{a: a(), [k]: "x"}` compile exactly), and
`jsx-class-empty-key`, an empty key in a split `class={{…}}` object, which the compiler toggles as
the class `class:` (`replacement: "name-class-key"`).

Program assembly refuses a module `"use esm"` directive as
`conflicting-execution-directives` with `{directive:"use esm", executionProfileId:"relaxed/v10"}`:
Program declarations are always interpreted. It also refuses server-owned code containing JSX as
`unsupported-construct` with `{kind, modulePath, localName, projection:"server", nodeId}` (`kind`
`Element` or `Fragment`; `localName` null for a statement without a declaration): the server
projection has no renderer, and the runtime would refuse it as KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED `jsx-unsupported`.

#### KST_CLASS_FORM_UNSUPPORTED reason details

KST_CLASS_FORM_UNSUPPORTED refuses a class form outside the admitted class declaration
([authored dialect](dialect.md)). Params are `{reason, member?}` plus the candidate source params,
whose span covers the refused form; `member` names the class member holding it, when the member
has a static name. The repair is `rewrite-class-form`; the reasons marked †
preserve behavior.

| `reason` | Repair the message names |
|---|---|
| `private-name` | a `#x in o` brand check → `o instanceof C` |
| `static-block` † | move the statements into static field initializers or after the class |
| `decorator` | call the function explicitly after the declaration |
| `class-expression` † | declare a named top-level class |
| `nested-class` | move the declaration to module top level |
| `call-heritage` † | bind the call to a top-level `const` before the class and extend that name |
| `computed-key` | a computed key other than an instance `[Symbol.iterator]` or `[Symbol.asyncIterator]`, or one under a module binding of `Symbol` → use a literal key |
| `parameter-property` † | declare the field and assign it in the constructor |
| `auto-accessor` † | write a field plus get/set |
| `abstract` | drop `abstract` and throw in the base method body |
| `overload` † | a constructor, private or computed-key overload → keep only the implementation signature, typed with a union |
| `index-signature` | use a `Map` field |
| `declare-field` † | drop `declare` |
| `optional-method` | an optional method with a body → drop the body (`m?(…): R;`) or declare an optional field `m?: (…) => R` |
| `super-write` | assign `this.x` |
| `blocked-key` | rename the member (`__proto__`) |

### Gate: authority kernel

KST_AMBIENT_AUTHORITY_FORBIDDEN is executor-policy-aware: compiled `open` client declarations admit ordinary browser
authority, while a declaration whose derived executor forbids ambient access still raises it. The
universal no-`unsafe-eval` gate applies to every declaration.

### Gate: guards and concurrency

KST_INLINE_HANDLER_INVALID is the user-repairable closure/lift derive admission refusal; KST_INLINE_HANDLER_ID_MISMATCH is its system-fault
sibling for provenance/hash-invariant refusal at lifted-node derive and canonical-closure
correspondence boundaries. A project binding named `Show`, `For`, `Switch`, `Loading` or
`Errored` refuses KST_RESERVED_BINDING_NAME at normalization.

KST_AUTHORED_SITE_MATCH_AMBIGUOUS and KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED are the re-derive block.
KST_AUTHORED_SITE_MATCH_AMBIGUOUS carries `AuthoredSiteAmbiguityReport` (`@karst/atlas`
`authored-site-correspondence.ts`); KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED carries:

```ts
type CorrespondenceFaultParams =
  | { readonly component: "correspondence-certificate"; readonly path?: string }
  | {
      readonly component: "durable-acknowledgement";
      readonly reason: "future-binding-incarnation";
      readonly path?: never;
    };
```

`correspondence-certificate` is an accepted artifact whose publication carrier path is unreadable
or ambiguous, or whose activation build inputs lack artifact pins. It includes `path`, the carrier
path, when one is implicated. `durable-acknowledgement` is a defect in the acknowledgement record,
with no file implicated: `future-binding-incarnation` is a record whose workspace names a later
binding incarnation than the live lease, which means the lease metadata was rolled back beneath it.
It is a permanent, fail-closed hold raised before any acknowledged content is read.

`AuthoredSiteAmbiguityReport` is bounded and canonically ordered. It reports total group/candidate
counts and an explicit `truncated` bit; inability to include every detail never changes successful
remove/add acceptance into a hold.

A producer never invents a `path`. A missing DOM id is valid source and produces no
diagnostic or source plan.

### Runtime: interpreter core

### Runtime: narrowing denials
The capability-membrane narrowing proxy (`@karst/app-host` `narrow.ts`) gates *reach*: a handler may touch only the imported capability surface (`drizzle` or named collection operations from `karst/db`, `currentUser()` from `karst/auth`) its declared effect envelope (`Signature`) covers.

### Runtime: signal store, disposal and mid-state migration

- KST_SETTLING_ROUND_LIMIT_EXCEEDED is raised at the Solid settling-round cap.
- KST_CLIENT_REVISION_DELIVERY_REFUSED's reload arm withholds exact document replacement when identity-capsule preparation or
  storage fails, or when the exact-reload preparation does not match: the patch is not imported and
  last-good remains live. There is no `cells` param and no partial-cell arm.
- Preserve, remount and reset are closed typed application-plan dispositions, not diagnostics; only
  a genuine executor invariant reaches KST_SITE_IDENTITY_CORRESPONDENCE_INVALID.

### Client-runtime session-event types
Not diagnostic codes: the discriminant vocabulary published by `@karst/client-runtime`'s
invocation runtime (`invocation-runtime.ts`). There is no broad `SessionEvent.type`; it exports the
two exact event shapes below.

| Type | Meaning | Carries |
|---|---|---|
| `submission-failed` | A client submission settled failed; carries redacted action/submission identity plus commit and rollback classification regardless of successor handling | the stable sanitized settlement/refusal code |
| `submission-successor-quarantine` | One terminal successor branch faulted and was quarantined without changing the server outcome or sibling successor liveness | KST_AUTHORED_CODE_FAILED |

### Runtime: machinery, ABI and renderer
The only row is KST_ACTIVATION_TRANSACTION_FAILED: Solid patch transaction apply/rollback last-good restore, or
post-commit cleanup.

### Runtime: browser boot and delivery
The group holds every `@karst/browser-shell` boot and delivery refusal; a code is placed by its
emitter, not by the section title. The signal-store group is the client runtime's site/owner
identity and disposal, not the browser shell's.

### Styling and theming lane
The lane is the pinned-Tailwind engine (`@karst/style-engine`) and its render-safety chokepoints.
Fault axis is `user` for KST_OFF_TOKEN_COLOR and KST_CLASS_STRING_NOT_STATIC; later rows record
their own fault. External references are refused where the CSS graph resolves
(KST_STYLE_REMOTE_IMPORT, KST_STYLE_ROOT_ABSOLUTE_URL) and in the final CSS inspection
(`css-inspect.ts`: KST_FINAL_CSS_EXTERNAL_URL, KST_STYLE_DATA_URL, KST_STYLE_LOCAL_FONT).

An unbound `token` read is an ordinary unresolved name (KST_UNRESOLVED_IDENTIFIER).

KST_STYLE_IMPORT_INVALID owns frozen-graph import syntax and resolution.

#### KST_STYLE_TRANSFER_INVARIANT_BROKEN boundary details

KST_STYLE_TRANSFER_INVARIANT_BROKEN is the system-fault family across style transfer: IR framing and digest validation,
project-service style preparation, and client receipt and activation (`@karst/style-engine`,
`@karst/authoring` cold style, `@karst/project-service`, `@karst/client-runtime`
`style-revision.ts`, `@karst/browser-shell`). The author-reachable size limits are
KST_STYLE_GRAPH_TOO_LARGE (`STYLE_GRAPH_LIMITS`, `identity.ts`) and KST_STYLE_ASSET_LIMIT_EXCEEDED.
Final CSS above `STYLE_GRAPH_LIMITS.outputBytes` fails artifact construction in the cold style
runtime and reports KST_STYLE_TRANSFER_INVARIANT_BROKEN. `inspectFinalCss` reports it with repair params
`{component:"final-css-inspection", phase:"parse"}` when the completed CSS it inspects does not parse, and
`optimizeCss` with `{component:"optimizer", phase}` when its input is not text (`input`) or its second pass refuses
its first pass's output (`pass-2`); a first-pass parse failure is the stylesheet's KST_STYLESHEET_SYNTAX_INVALID.

`StyleCompileIdentityError` (`@karst/style-engine` `identity.ts`) raises it at the compile-input,
artifact and evidence hashers with repair params exactly `{component:"identity", phase}`, `phase`
one of `compile-input` · `artifact` · `evidence`. Duplicate asset logical paths, invalid native
roles or wrappers, and invalid asset `byteLength` values refuse; lengths are validated before
sorting or framing so no raw `uvarint` range error escapes.

Evidence identity uses `phase:"evidence"` and the closed reasons `invalid-evidence-span-start`,
`invalid-evidence-span-end`, `invalid-evidence-span-range`, and `invalid-oxide-utf16-offset`.
Span bounds and Oxide `utf16Offset` must be non-negative safe integers with `end >= start` before
sorting or integer framing.

Compile and artifact assets require a canonical portable logical path and an exact lowercase
`b3:` plus 64 hexadecimal characters. Their reasons are `invalid-asset-logical-path` and
`invalid-asset-content-id`. `invalid-native-wrapper` requires nonempty string names, versions, and
integrities for the wrapper and selected binding, plus the exact role, field, and policy literals
`oxide`, `lightningcss`, and `style-native-selection-v1`.

The exported boundary validates remaining candidate, compile, artifact, evidence, and route
strings, records, arrays, paths, B3 identities, and numeric fields before sorting, encoding,
digesting, or concatenating. Candidate-set structural and text refusals use
`phase:"compile-input"`. Shared reasons `invalid-structure`, `invalid-text`,
`invalid-logical-path`, `invalid-content-id`, and `invalid-byte-length` may name a safe typed
`field`.

The frozen asset rewrite accepts only a `sci2_b3:` compile input and `pa1_b3:` asset content ids
that match their bytes (`invalid-content-id` otherwise). Empty emitted CSS is allowed; empty MIME
is not. NF/project KST_MALFORMED_WIRE_INPUT does not cover this style-engine authority.

### Native rollback capture
A failed native reveal re-runs the predecessor's last-good bodies. Before the candidate runs, the
client captures a bounded transient snapshot of predecessor cells whose installed plan row is
transferable, and seeds each re-created predecessor cell from its own pre-attempt value, keyed to
the predecessor's own origin identity.

### Blob storage
User-fault codes map grant, safety, quota and serve reason strings (`GrantError` / `SafetyError` / quota / serve) through `storageCodeForReason` (`@karst/app-host` `src/storage/diagnostics.ts`). System codes span two surfaces: **server** lifecycle/provider faults KST_STORAGE_PROVIDER_INCONSISTENT (provider-consistency) and KST_STORAGE_SWEEPER_FAILED (sweeper), the generic route failure KST_STORAGE_REQUEST_FAILED (HTTP 500 `storage request failed`), and **client-only** protocol/transport faults KST_STORAGE_METADATA_PROTOCOL_FAILED (metadata HEAD/recovery) and KST_STORAGE_UPLOAD_PROTOCOL_FAILED (grant/upload), raised by the client storage runtime (`@karst/catalog` `src/solid/storage-runtime.ts`) when no valid server refusal envelope is available. The browser never remaps or replaces a server refusal code; it only mints the registered client-only codes for local protocol/transport failures. Fault axis is **user|system only**.

### Streaming-ladder quarantines and interactivity gating
There is no staged-validation ladder; the retained values are in
[NF / IR, Retained streaming-ladder values](nf-ir.md#retained-streaming-ladder-values).

### Agent surface and statement wire
The agent surface (`@karst/authoring-surface`) and the project-native authoring seam. Every row has typed
repair metadata. KST_TOOL_INVOCATION_ID_REUSED, KST_TOOL_INVOCATION_CONTEXT_INVALID, KST_TOOL_INVOCATION_OUTCOME_UNKNOWN, KST_TOOL_ARGUMENT_WHITESPACE_STALL and KST_TOOL_ARGUMENT_REPEATED_TOKEN are system faults; the other rows
are author-repairable user faults.

The closed patch-protocol diagnostic surface is KST_PATCH_REQUEST_INVALID, KST_SOURCE_PATH_CONFLICT,
KST_PATCH_HUNK_MATCH_FAILED, KST_PATCH_HUNKS_OVERLAP, KST_PATCH_REQUEST_TOO_LARGE,
KST_SOURCE_READ_TOO_LARGE, KST_PATCH_BASIS_STALE, KST_TOOL_INVOCATION_ID_REUSED,
KST_TOOL_INVOCATION_CONTEXT_INVALID, KST_AGENT_MUTATION_IN_PROGRESS and
KST_TOOL_INVOCATION_OUTCOME_UNKNOWN. The closed source-edit-protocol surface is
KST_SOURCE_EDIT_REQUEST_INVALID, KST_REPLACEMENT_MATCH_COUNT_MISMATCH, KST_REPLACEMENTS_OVERLAP and
KST_SOURCE_EDIT_REQUEST_TOO_LARGE (shared path refusals use KST_SOURCE_PATH_CONFLICT), with the
KST_REPLACEMENT_SKIPPED notice. The
working-draft surface is KST_CONFIRMATION_STALE, the stale `accept_draft` confirmation; revision 3
refuses KST_ACCEPTED_SOURCE_CONTEXT_OMITTED by name. KST_PREVIEW_ANSWER_NOT_RECORDED refuses the
person's `answer_preview` (Helm) to a streamed call's preview question (`closed`, `changed`,
`invalid-answer`) and records nothing. A source-target result reports draft invalidation as
`draft.invalidated`.

The projector keeps these exact repair shapes and the exact project-service delivery/recovery
shapes of KST_PUBLICATION_HELD, KST_BROWSER_PORT_UNAVAILABLE, KST_BROWSER_ENDPOINT_HOST_FAILED,
KST_PROMOTION_HELD, KST_PROMOTION_STATE_FAILED, KST_SOURCE_INSTALL_HELD,
KST_SOURCE_INSTALL_CONTRACT_FAILED and KST_AGENT_REQUEST_RECONCILING. Shared gate diagnostics are accepted only through a
registry code with the registered fault and repair id; their repair params are bounded JSON, since
the shared gate has no per-code param-schema authority. Exact patch-protocol and project-service
codes cannot enter through that generic arm. Messages and every diagnostic JSON string are at most
512 UTF-8 bytes; each object has at most 32 members and each array has at most 40 items; nesting
depth is at most 8; each diagnostic-level `params` or `repair.params` value is at most 4,096
canonical-JSON UTF-8 bytes; numbers are finite. A shared registered repair with no params member
normalizes to the public `params:{}` shape; exact patch-protocol and project-service repairs require
their exact params. `packages/authoring-surface/src/agent-protocol-patch.ts` and `patch-diagnostic-contract.ts`
hold the revision-1 union and projector; `packages/authoring-surface/src/authoring-results-v2.ts` owns the
revision-2 projections.

### Server host: RPC shell
Coded rejects for the request pipeline — [route] unknown route, [args] shape failure, [authz]
refusal, [handler] fuel/alloc abort, [write] refusal — are raised by `@karst/app-host`, each with
`fault` and typed repair metadata, and the resolved-union mapping carries them to clients and the
agent repair loop. The uncoded-abort fallback is **KST_UNCODED_INTERNAL_ERROR** at the HTTP request boundary
(`host.ts` `faultOf`), which never emits a raw stack or an uncoded error; an HTTP entry's own failure
reports its text (`#reportHttpEntryFailure`).

### Server host: request pipeline
The serve-time request pipeline (`@karst/app-host`: `pipeline.ts` [route]/[args] · [handler] ·
`record.ts` [write]). Metering honesty: KST_SERVER_DEADLINE_EXCEEDED/KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED are **ops**-grade ceilings (deadline,
memory), never blurred with the interpreter's *semantics*-grade fuel/alloc (KST_FUEL_EXHAUSTED/KST_ALLOCATION_EXHAUSTED).

#### KST_WRITE_IN_QUERY and KST_QUERY_HOST_AUTHORITY_FAILED

KST_WRITE_IN_QUERY is the user fault the Worker raises when it refuses a write of a query invocation at its
database port (`refuseQueryWrite`, `module-executor.ts`), with repair `move-write-out-of-query`
`{reason:"query-snapshot-write", query}`. KST_QUERY_HOST_AUTHORITY_FAILED is the system fault with `report-system-fault`
for a query's host authority, including a write the read-only snapshot meets (`physical-database.ts`,
`assertQuerySnapshotHasNoWrites`): reaching it means the Worker's refusal missed.

The host admits a direct GET's `x-karst-query-key` or coverage only when an admitted query record of its reference
derives that key from the decoded arguments (`admittedDirectQueryRecord`, `native-single-flight.ts`). Arguments
outside the query's contract refuse KST_LIVE_QUERY_ATTACHMENT_REFUSED `active-key-arguments-invalid`; more than one
matching record that differ in key or version refuse it `query-producer-ambiguous`; no matching record is the system
fault KST_QUERY_HOST_AUTHORITY_FAILED `query-producer-missing`, because every client keys reads by the host's rule
([Typed Router keys](data.md#managed-queries)). A direct GET with no key header is a read no live refresh holds (a
plain `query`), so no reader attaches its binding: with one admitted query record of its reference the host derives
that record's key and pairs metadata; with several it reads under the first in query id order and pairs none.

#### KST_DRIZZLE_FORM_UNSUPPORTED reasons

KST_DRIZZLE_FORM_UNSUPPORTED is a user fault with `rewrite-sql-to-collections` `{member, reason}`, raised by the
Worker's `drizzle` facade (`unsupportedDrizzleMember`, `module-executor.ts`) before any packet.
Closed `reason`: `unsupported-member` · `subquery` · `write-modifier` · `prepare-write` ·
`insert-select` · `builder-reused` · `callback` · `returning-columns` · `cte`. A malformed argument the facade cannot snapshot stays KST_SERVER_MODULE_UNAVAILABLE.

#### KST_QUERY_PRODUCER_INVARIANT_BROKEN `reason` and `phase`

KST_QUERY_PRODUCER_INVARIANT_BROKEN is a system fault with `report-system-fault`. Its producers and the params each sets:

| Producer | Params |
|---|---|
| `@karst/server-operation` `query/failure.ts` `producerFault` | `{phase, generation?, causeCode?, causeMessage?, causeFault?, causeQuery?}`, `phase` one of `producer` · `adapter` · `fence` · `dispose`; `causeCode` is the code of the runtime fault a native query adapter refused on (`managed-query-read.ts`), a server function's coded answer included, `causeMessage` that fault's message as the page received it, without its code, followed for a server function's answer by its repair params as sorted `key=value` pairs (`runtimeFaultCause`; past the 240-character cause bound the message is cut, ending `…`, never the pairs), or for a server code fault the text the page mints from the query's Router name in place of the fault's message (`serverCodeFaultCause`, [Client delivery: Limits](client-delivery.md#limits)), `causeFault` that fault's class, `system`, and `causeQuery` that Router name, present only for a server code fault; on a user-fault cause the adapter publishes `producerCauseFault` instead, that fault under its own code, `CODE: causeMessage` message and repair, with the same params and `causeFault` `user`, so whatever prints the failure (an app `Errored` that drops it, which the kernel logs to the console in dev, or `failureDetail`) names the authored cause; the boundary that contains a managed read's failure, interpreted (KST_AUTHORED_CODE_FAILED) or ESM (KST_UNCAUGHT_REACTIVE_ERROR, also the unhandled-error hook's), reports both as its `causeCode` and `causeMessage` in place of the failure's own code and message (`containedFaultCause`, `execution-error.ts`) |
| `@karst/client-runtime` `execution-error.ts` `managedReadSystemFault` | `{slot, phase, generation?, causeCode, causeMessage?}`: a managed read failure with `causeFault: "system"` and a `causeCode` in `DETERMINISTIC_READ_FAULT_CODES` (KST_QUERY_HOST_AUTHORITY_FAILED, which every retry of the same revision repeats) is published by each read whose state becomes the failure, once each time, with its component `slot`, as the read fails or attaches to the failed entry (`openAdmittedManagedQueryRead`, `publishReadHostFault` in `faults.ts`), also while the page hydrates, so an authored `Errored` that catches it hides nothing and a later save whose re-run read attaches to the same failure reports it again; the read counts as failing (`anySlotFailing`) while its state is that failure, whatever another instance of its component runs; an interpreted or ESM component boundary that contains such a failure marks its slot failing and publishes it only when no read did (`publishManagedReadHostFault`), in place of KST_AUTHORED_CODE_FAILED or KST_UNCAUGHT_REACTIVE_ERROR; the unhandled-error hook that names its owner publishes it again for an error that escapes every boundary; render evidence counts it as a page failure (`pageFailureOf`) with its code, `cause` and `fault: "system"`, which puts no `stop` in the result's `diagnosticGuide` (rule 5). A failure on a transport cause (`OWN_CODE_READ_FAULT_REPAIRS`: KST_SERVER_TRANSPORT_UNAVAILABLE, KST_SERVER_OPERATION_OUTCOME_UNKNOWN) is published the same way as that cause's own code and registry repair, `{slot, causeMessage?}`, and render evidence counts it with `fault: "system"` and no `cause`; for KST_SERVER_OPERATION_OUTCOME_UNKNOWN (the server could not be reached) the boundary shows the unavailable-read fallback and a slot is reported once per outage ([Client delivery: Limits](client-delivery.md#limits)). Any other system cause (a pending image transition, an unavailable store) keeps the boundary's own code with that cause as `causeCode` |
| `@karst/app-host` `query-wire.ts` refresh-frame failure | `{phase:"adapter", generation}` |
| `@karst/client-runtime` `query-transport.ts` | `{phase:"adapter", generation, reason}`, `reason` `query-frame-unparseable` · `query-event-nonconforming`; or `{reason, generation}` when the deployment refused the stream, `reason` `query-release-pending` for the gateway's 409 naming an update the page has not installed (a release it promoted, a UI delivery pending) and else `query-route-refused` |
| `karst/reactive-data` managed optimism (`managed-optimism.ts`) | `{phase:"adapter", reason:"query-event-nonconforming"}` |

The message is always the fixed `authoritative query producer invariant`, and an uncoded producer
throw is never forwarded; a coded runtime fault's message travels only as `causeMessage`. `@karst/app-host` `query-wire.ts` also has `QueryWireRefusalReason`
(`query-binding-refused` · `query-open-failed`) on the host's internal `QueryWireOpenReport`, which
never becomes a KST_QUERY_PRODUCER_INVARIANT_BROKEN `repair.params.reason`.

**`phase` payload vocabularies.** `phase` is a **per-family axis, not one global vocabulary** —
several codes here register the field and they do not share values, so a producer MUST NOT borrow
another family's tokens, and a consumer MUST NOT read `phase` without knowing the code:

- **Artifact admission — KST_SERVER_OPERATION_ARTIFACT_MISMATCH, KST_QUERY_HOST_AUTHORITY_FAILED** (`ArtifactAdmissionPhase`, `@karst/app-host`
  `artifact.ts`). Names the ordered admission stage a refusal fired at. All five sit INSIDE
  `admitPreviewArtifact`, the single chokepoint both reachable admission paths pass through —
  `storeResolver.resolve` (the publication fence) and `ServerHost.#materializeVersion` (before any
  install or `ACTIVE` change). Closed, in stage order: `shape` (malformed-shape gate, before any
  decode) · `decode` (`nfProto` decode) · `identity` (decoded-root / carrier identity and operation
  pins) · `set` (whole-set duplicate / bijection checks) · `rederive` (per-candidate
  independent re-derivation). This is an admission-stage axis, **never** a call-site or serve-time
  one: `admitPreviewArtifact` is pure and single-argument, so `phase` cannot distinguish
  publish-resolution from activation-materialization.
- **Durable invocation lifecycle — KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN, KST_SERVER_TRANSPORT_UNAVAILABLE** (`SanitizedFaultPhase`,
  `@karst/server-operation` `failure.ts`). Names the durable-invocation stage, NOT an admission
  stage. Closed: `pre-accept` · `accept` · `attempt` · `handler` · `commit` · `settle` · `recover` ·
  `fence`, plus the client-only transport token `outcome-unknown` (KST_SERVER_OPERATION_OUTCOME_UNKNOWN). The two codes partition the durable
  host vocabulary: KST_SERVER_TRANSPORT_UNAVAILABLE carries `pre-accept` when the producer knows acceptance did not occur
  (when transport loss makes acceptance unknowable the client reports KST_SERVER_OPERATION_OUTCOME_UNKNOWN `outcome-unknown`); KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN carries
  any of the other seven and **never** `pre-accept`; `handler` names no invariant, only a server
  function's own code raising an uncoded error; either code paired with the other's token is a
  validation failure, not a diagnostic. A write the browser refused for quota is neither: it answers
  KST_BROWSER_STORAGE_QUOTA_EXCEEDED through the handler-reject route, except a refused settlement of a committed attempt,
  which stays KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN `settle` ([Data: Transport and invocation](data.md#transport-and-invocation)).
  KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN is the host's own immediate terminal, not this axis: it names an open attempt that no
  running work explains, with repair `check-kept-writes` `{invocationId, fence}`.
- **Query-scope retirement — KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN** (`QueryScopeInvariantPhase`, `@karst/app-host`
  `query-scope.ts`). Names the ordered host-side scope/pin retirement stage whose invariant failed
  at `retireQueryScope`, after attachment has stopped accepting the old scope. Closed, in act order:
  `retirement-correlation` (the retirement request did not correlate to one locally minted scope) ·
  `runtime-retirement` (the query runtime did not complete scope retirement) ·
  `serving-pin-release` (the serving hold did not complete its paired release).
- **Live-query faults — KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN, KST_QUERY_PRODUCER_INVARIANT_BROKEN** (`QueryFaultPhase`, `@karst/server-operation`
  `query/failure.ts`). KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN carries `binding` · `entry` · `scope` · `fence` · `dispose`;
  KST_QUERY_PRODUCER_INVARIANT_BROKEN carries `producer` · `adapter` · `fence` · `dispose`.
- **Anonymous loopback perimeter — KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN** (`AnonymousPerimeterPhase`, `@karst/app-host`
  `local-anonymous-perimeter.ts`). Names the ordered request act whose host-owned perimeter
  invariant failed. Closed, in act order: `origin-enforcement` (request origin, Host, or forwarding
  material was refused before route separation) · `route-separation` (the closed roster's
  end-user/operator separation invariant) · `attachment-claim` (a client-supplied request
  coordinate was presented and refused) · `isolation-predicate` (cross-app, cross-version,
  stale-session, or duplicated attachment) · `context-mint` (the host-minted context could not be
  produced from authority alone) · `secret-exclusion` (a canary/secret pattern was found on the
  anonymous surface).

These axes share no tokens with each other except where listed. The remaining `phase` fields on
KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN, KST_ACTIVATION_TRANSACTION_FAILED and KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN are separate axes, each owned by its code.

### Shape layer
The entity→Postgres shape layer (`@karst/db` `src/shape/`: `validate.ts` write-validation, canonical Drizzle projection, structured database-error translation; activation in `@karst/app-host` `shape-activation.ts`, `shape-database.ts`, `physical-database.ts`). KST_REQUIRED_FIELD_MISSING, KST_ENUM_VALUE_INVALID, KST_FIELD_TYPE_MISMATCH, KST_RESERVED_FIELD_WRITTEN and KST_UNKNOWN_FIELD are the write-validation codes (`validate()`); KST_UNIQUE_FIELD_CONFLICT and KST_REFERENCE_CONSTRAINT_VIOLATED translate only exact gate-owned constraint-roster identities into stable user codes (never provider prose), while KST_DATABASE_EXECUTION_FAILED owns every unresolved or malformed physical-database failure. KST_UNIQUE_FIELD_CONFLICT carries the same bounded deduplication repair as unique-index collapse. KST_REFERENCE_CONSTRAINT_VIOLATED carries the typed repair for both missing-target writes and restrictive deletes, with no second FK code. Synchronous shape transitions refuse with KST_EXISTING_ROWS_VIOLATE_SHAPE (row violations), KST_SHAPE_RENAMES_INVALID (declared renames), KST_FIELD_TYPE_CHANGE_UNSUPPORTED (value mapping), KST_RETAINED_FIELD_COLLISION (retained-field collision) and KST_ENTITY_NAME_CASE_CHANGE (undeclared entity case rename). Removing an entity retains it, and an undeclared remove-plus-add is two unrelated fields. A browser host runs SQLite in a Worker. KST_SQLITE_FILE_REFUSED (a SQLite database a host may not open) and KST_DATABASE_KIND_CHANGED (a start on an empty database while another kind's is retained) are raised on a browser host too, which reads its store's registry record in place of a path: a browser store has no file to restore, so the repair for `absent` there is Reset. KST_DATA_TOOL_APP_UNAVAILABLE (a data tool found no active saved revision or no application) and KST_DATA_CREATE_OUTCOME_UNKNOWN (`data_create`'s commit not proved) are built by `@karst/authoring-surface` `data-tools-contract.ts` for the data tools' host.

#### KST_DATABASE_EXECUTION_FAILED details

`KST_DATABASE_EXECUTION_FAILED` is a **system** shape-execution/composition fault. It covers required write
context that is absent, stale, invalid, or ambiguous; execution or validation that cannot produce
a safe form; blob-guard convergence that cannot atomically establish coverage from the locked
physical inventory; and a retained-field registry that is inconsistent or changed under activation
or cleanup.

Known instances are:

- Insert preparation receives an invalid context or an invalid allocation ordinal.
- Guard convergence cannot acquire a PostgreSQL session, read or validate the physical blob
  inventory, emit guard DDL, commit, or roll back cleanly. A guarded column that is neither a
  declared nor a retained blob field is such an inventory fault.
- The transaction-scoped physical-database module fails during bind, execute, translation, result
  decoding, or session scope. This includes a primary-key collision; an absent, unknown, or
  wrong-kind constraint; a malformed Drizzle wrapper or unbranded one-level cause; a vehicle
  failure; malformed write values; malformed non-count result data; an absent or malformed
  affected count; a session refusal; a change journal that is uninitialized, has an incarnation
  mismatch, is corrupt, is compaction-refused, or is already appended; and a
  canonical-database-realized refusal.

The generic typed repair is:

`report-system-fault` with
`{component, phase?, entity?, field?}`.

The emitted `physical-database` alternative is closed:

- `component` is exactly `"physical-database"`.
- `phase` is one of `"bind"`, `"execute"`, `"translate"`, `"decode-result"`, or
  `"session-scope"`.
- `reason` is one of `"primary-key-collision"`, `"unresolved-constraint"`,
  `"malformed-wrapper"`, `"unbranded-cause"`, `"vehicle-failure"`,
  `"malformed-write-values"`, `"malformed-result"`, `"malformed-affected-count"`,
  `"session-refusal"`, `"change-journal-uninitialized"`,
  `"change-journal-incarnation-mismatch"`, `"change-journal-corrupt"`,
  `"change-journal-compaction-refused"`, `"change-journal-already-appended"`,
  or `"canonical-database-realized"`.

`session-refusal` is emitted only with `phase: "session-scope"`. It covers nested entry,
post-settlement or stale use, an already claimed or previously touched session, a forged session,
and an unawaited operation. `change-journal-corrupt` is emitted only with
`phase: "decode-result"`. `change-journal-uninitialized`,
`change-journal-incarnation-mismatch`, `change-journal-compaction-refused`,
`change-journal-already-appended`, and `canonical-database-realized` are emitted only with
`phase: "execute"`.

The emitted `shape-projection` alternative is closed. `@karst/db` raises it when the canonical
Drizzle projection or the collection facts cannot be derived from the shape:

- `component` is exactly `"shape-projection"`.
- `phase` names the failure and is one of `"non-canonical-kit-input"`, `"invalid-json-default"`,
  `"unsupported-column-type"`, `"unsupported-kit-column-type"`, `"unsupported-kit-index"`,
  `"duplicate-kit-identifier"`, `"malformed-kit-aliases"`, `"missing-reference-table"`,
  `"physical-roster-disagreement"`, or `"collection-facts"`. It carries no `reason`.

The emitted `shape-database` alternative is closed:

- `component` is exactly `"shape-database"`.
- `phase` is one of `"activate"` or `"compose"`.
- `reason` is one of `"unadmitted-transition"`, `"colliding-entity-table-name"`,
  `"missing-successor-activation-input"`, `"activation-tenant-mismatch"`,
  `"parallel-activation-selector"`,
  `"activation-module-mismatch"`, `"conflicting-version-activation-selector"`,
  `"conflicting-version-activation-projection"`,
  `"authoritative-prior-version-unreadable"`, `"shape-ordinal-unresolvable"`,
  `"retained-storage-inconsistent"`, `"retained-storage-changed"`,
  `"row-check-target-mismatch"`, `"conflicting-version-activation-row-rules"`,
  `"row-rules-transition-mismatch"`, `"conflicting-version-activation-renames"`,
  `"renames-transition-mismatch"`,
  `"historical-schema-unavailable"`, or `"historical-schema-incompatible"`.

Provider prose is never included in these alternatives. `missing-successor-activation-input`
also covers every non-null active version, including empty-database first realization, an exact
realized restart, and a realized catalog with zero version activations, when process entry has no
`ActivationInput.acceptedSelector`; all refuse before mutation or listen.
`activation-tenant-mismatch` and `activation-module-mismatch` refuse before any lifecycle
transaction when supplied `ActivationInput.tenantId` does not equal the process tenant or
`ActivationInput.moduleId` does not equal the active version.
`conflicting-version-activation-selector` refuses when a realized accepted occurrence has a
different full selector or module, or when a new occurrence's signed expected predecessor differs
from the latest accepted activation.
`conflicting-version-activation-projection` refuses when an exact accepted-occurrence retry's
complete shape roster differs from the current accepted rows, including when the candidate omits
a current entity. It also refuses an ordinary transition after its writes, rolling the
transaction back, when the declared shape roster then differs from the candidate's: the
transition retains every entity the candidate does not declare, so an extra
declared entity means the transition was derived from another realized state, as an identity
packet for a reused module over a subset projection is. Reusing a module for a new accepted
occurrence is not such a retry: it performs the ordinary transition when the publisher supplies
the exact prior declarations. `authoritative-prior-version-unreadable` includes a same-module
successor without those declarations, or authenticated prior declarations whose entity roster does
not match the signed predecessor shape identities and complete current selection, because module
lookup cannot distinguish its prior occurrence from its candidate occurrence.
`shape-ordinal-unresolvable` refuses an activation identity roster that differs from its entity
declarations, a content identity with more than one registry ordinal, or an entity whose ordinals
are exhausted.
`retained-storage-inconsistent` refuses a retained-field row that names an entity neither declared
nor retained, a declared field, or a field twice, and a retained-entity row that names a declared
entity, another entity's declaration or an entity twice. `retained-storage-changed` refuses an activation whose retained
registry differs from the one its transition was derived from. `row-check-target-mismatch`
refuses a row check that names a column absent from the transition's physical target.
`conflicting-version-activation-row-rules` refuses an exact retry of an accepted occurrence whose
row rules differ from the ones recorded with it: the rules are part of the occurrence.
`row-rules-transition-mismatch` refuses a transition packet derived with other row rules than
its activation input carries. `conflicting-version-activation-renames` and
`renames-transition-mismatch` refuse the same for declared renames: they are part of the occurrence.
`historical-schema-unavailable` refuses a historical image against an unrealized database.
`historical-schema-incompatible` refuses when the exact retained activation is absent. Both use `phase: "compose"` and preserve current data;
historical viewing never initializes or migrates the database to make an old image run.

The executor refuses to serve or write a stale, inconsistent, or unauthorized row rather than
inventing one, and never falls back.

For completeness, the repair metadata emitted by this code is the generic
`report-system-fault` repair above, or one of these exact typed alternatives:

- `physical-database`:
  `{component:"physical-database", phase:"bind"|"execute"|"translate"|"decode-result"|"session-scope", reason:"primary-key-collision"|"unresolved-constraint"|"malformed-wrapper"|"unbranded-cause"|"vehicle-failure"|"malformed-write-values"|"malformed-result"|"malformed-affected-count"|"session-refusal"|"change-journal-uninitialized"|"change-journal-incarnation-mismatch"|"change-journal-corrupt"|"change-journal-compaction-refused"|"change-journal-already-appended"|"canonical-database-realized"}`
- `shape-projection`:
  `{component:"shape-projection", phase:"non-canonical-kit-input"|"invalid-json-default"|"unsupported-column-type"|"unsupported-kit-column-type"|"unsupported-kit-index"|"duplicate-kit-identifier"|"malformed-kit-aliases"|"missing-reference-table"|"physical-roster-disagreement"|"collection-facts"}`
- `shape-database`:
  `{component:"shape-database", phase:"activate"|"compose", reason:"unadmitted-transition"|"colliding-entity-table-name"|"missing-successor-activation-input"|"activation-tenant-mismatch"|"parallel-activation-selector"|"activation-module-mismatch"|"conflicting-version-activation-selector"|"conflicting-version-activation-projection"|"authoritative-prior-version-unreadable"|"shape-ordinal-unresolvable"|"retained-storage-inconsistent"|"retained-storage-changed"|"row-check-target-mismatch"|"conflicting-version-activation-row-rules"|"row-rules-transition-mismatch"|"conflicting-version-activation-renames"|"renames-transition-mismatch"|"historical-schema-unavailable"|"historical-schema-incompatible"}`

### End-user identity and auth
KST_COLLECTION_ACCESS_INVALID is raised by `@karst/nf-core` (`collectionAccessRefusalV1`) when a collection's declared `access`
is invalid ([Data: Collections](data.md#collections)): at normalization and in a template fill on one
statement, and at the complete roster, where a path is walked, before projection or type generation.
`@karst/project-service` raises its `unknown-role` at assessment (`refuseUndeclaredAccessRolesV1`), for every save, since
only that stage holds `auth.roles`, and only for a rule past what the accepted image's rules already name of that role.
`{reason, collection, path?}`, where `path` locates the fault inside `access`; a refusal names no rule
content. Closed `reason`, each with its repair: `non-literal` (make `access` a plain object of literal
data) · `unknown-key` (use an admitted key and rule form; this covers a malformed form and an empty
`any` or `all`) · `unknown-field` (name a stored field; a rule can't name one called `and` or `or`) · `unknown-path` (name declared relationships
and joins, ending on a field) · `path-too-deep` (cross at most 3) · `path-revisits-collection` (reach each
collection once) · `path-not-text` (end on a text field) · `field-not-text` (compare `$userId` to a text
field) · `literal-type-mismatch` (use a literal of the field's type) · `empty-role-list` (name a role) ·
`unknown-role` (list the role in `auth.roles`, or name `author` or `admin`) ·
`unknown-variable` (the only variable is `$userId`) · `owner-field-invalid` (`ownerField` names an optional
text field with no default, and `"owner"` needs one) · `field-rule-depends-on-row` (a field rule looks at the caller only).

KST_ACCESS_RULE_DENIED, KST_FIELD_ACCESS_DENIED and KST_OWNER_FIELD_DENIED are raised by `@karst/db` when a rule refuses a write ([Access rules: Writes](access-rules.md#writes)), and name no rule
content. KST_ACCESS_RULE_DENIED `{reason: "row-fails-access-rule", collection, operation}`: the row a `create`, `createMany`, `update` or
`updateMany` would leave fails the operation's rule, or a `create`'s rule can never pass for this caller. KST_FIELD_ACCESS_DENIED
`{reason: "field-write-denied", collection, field}`: an incoming key's field rule refuses this caller. KST_OWNER_FIELD_DENIED
`{reason: "owner-field-refused", collection, field}`: a caller below author named the `ownerField` with a value it may not set.
Each is a user fault that writes nothing; a `createMany` reports KST_FIELD_ACCESS_DENIED and KST_OWNER_FIELD_DENIED per row under KST_BULK_CREATE_ROWS_INVALID.

KST_AS_SYSTEM_REFUSED refuses `asSystem` ([Access rules: Bypasses](access-rules.md#bypasses)). `@karst/app-host`
`serverInterpreterHostBindings` raises `{reason: "strict-module", module}` at binding, so nothing is
published; the Worker raises `{reason: "user-scope-program"}` at the call, and `fn` does not run.

KST_CURRENT_USER_PROVIDER_MISSING is raised by `@karst/db` when an exported app's operation reaches a collection with `access` and the export's database binding (`karst/db/postgres`, `karst/db/sqlite`, `karst/db/d1` or `karst/db/durable-object`)
has no `currentUser` provider ([Access rules: Exports](access-rules.md#exports)); nothing runs, and the fault is the app's.
`{reason: "access-without-provider"}`.

KST_WORKER_INVOCATION_ACCESS_MISSING is raised by the `@karst/app-host` Worker when auth is enabled and an invocation names no caller
([Execution: Server execution](execution.md#server-execution)), and by `@karst/db` when a binding's reader returns
something other than `"off"`, `"unprovided"` or a caller ([Access rules: Caller](access-rules.md#caller)); nothing runs, and the fault is the host's.
`{reason: "invocation-without-access" | "invalid-access-context"}`.

KST_USER_ASSERTION_INVALID is raised by `@karst/app-host` `me-stage.ts`.
KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED and KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED are raised by `@karst/project-service` configuration resolution (`auth.enabled: true` on the
browser-runtime profile with an SMTP `auth.mail`, or with an `auth.oidc` provider). KST_RESET_AUTH_CONFIGURATION_UNREADABLE is raised by `@karst/cli` Reset (accounts exist in `.karst/state/auth` and Reset
cannot read the project's `auth` block). KST_ACCOUNT_STORE_UNAVAILABLE is raised by `@karst/auth` (the account store is
unavailable; [Accounts](accounts.md)), as are KST_SIGN_UP_REFUSED (sign-up not admitted), KST_INVITE_LINK_INVALID
(invite or admin link dead), KST_OIDC_ORIGIN_INSECURE (OIDC off loopback over plain HTTP), KST_LOGIN_MAIL_FAILED (a login code
never left), KST_OIDC_EMAIL_UNVERIFIED (with mail on, a new provider identity whose email is not verified) and KST_ACCOUNT_DETAILS_TOO_LONG
(a new user's `name` over 256 or `email` over 320 UTF-16 code units, on every path that creates a user;
an OIDC callback redirects it to the sign-in page).
`@karst/project-service` raises KST_ACCOUNT_STORE_UNAVAILABLE too at start, when the store or auth module does not open,
and KST_AUTH_CREDENTIAL_MISSING when `.env` lacks a credential the `auth` block needs. KST_PAGE_USER_CHANGED refuses a UI delivery route, a mount's
attach or an attempt-scoped `/_server` exchange whose user differs from the user the page was rendered
for; a mounted page's `/_server` request is not refused and runs as its request's user. `@karst/project-service`'s route table
([Accounts: Gate](accounts.md#gate)) raises KST_SIGN_IN_REQUIRED (sign-in required) and KST_ROLE_REQUIRED (role required, `{role}`).
`@karst/project-service`'s account route ([Accounts: Account operations](accounts.md#account-operations)) raises KST_LAST_ADMIN_REMOVAL (no admin would remain) and KST_ROLE_REQUIRED (the caller stopped being an admin after the gate read their role), and its configuration route ([Accounts: Gate](accounts.md#gate)) raises KST_ROLE_REQUIRED for a `replace` that changes `auth` below owner.

### Export: eject tier 1, checkpoint and repo export

### Accepted-history resolution and replay

Raised by `@karst/cli` `src/replay/`.

### CLI workspace and project status and control

Repository-local project attachment and status (`@karst/cli`, `@karst/project-service`). Root
`karst.config.json` is the sole project marker: `start` requires a regular non-symlink
configuration file before creating `.karst/` or its runtime children; `agent` and `inspect` never
create the `.karst/` root or durable project state. Live `inspect` may still reach an
already-running control socket so the service can report configuration drift.

| Codes | Subject |
|---|---|
| KST_PROJECT_ROOT_MISSING, KST_CONFIGURATION_INVALID, KST_CONTROL_SOCKET_UNAVAILABLE, KST_CONTROL_CONNECTION_FAILED, KST_CONTROL_PROTOCOL_INVALID | explicit-root validator and fixed project-control socket |
| KST_PROJECT_PATH_UNSUPPORTED | `start` on macOS refuses a project root with whitespace: `ps` joins a child's argv with spaces |
| KST_PROJECT_HOST_OPERATION_FAILED | also project-local Session state host failures |
| KST_MUTATION_LEASE_UNAVAILABLE, KST_MUTATION_LEASE_HOST_FAILED | the exact root-scoped Project Mutation Lease |
| KST_AGENT_ATTACHMENT_REFUSED, KST_PROJECT_BOOTSTRAP_REFUSED | exclusive agent attachment and bootstrap/paused correspondence; a `start` refused while `karst agent` holds the attachment reuses KST_AGENT_ATTACHMENT_REFUSED `held` |
| KST_AGENT_ATTACHMENT_NOT_DETACHED | a terminal grant whose agent socket closed without a `detach-agent` keeps agent-writer mode; status and the dev terminal name it with `restart-service` ([project spec](project.md#writer-modes)) |
| KST_PUBLICATION_HELD | accepted-publication holds |
| KST_BROWSER_PORT_UNAVAILABLE, KST_BROWSER_ENDPOINT_HOST_FAILED | the exact project browser endpoint: one documented default or explicit configured loopback port, a collision refused without hunting |
| KST_PROMOTION_HELD, KST_PROMOTION_STATE_FAILED | promotion |
| KST_SOURCE_INSTALL_HELD, KST_SOURCE_INSTALL_CONTRACT_FAILED | accepted-source installation hold and contract boundary |
| KST_PROJECT_SERVICE_NOT_RUNNING | `karst agent` is a client of an already-running project service and refuses when it is absent |
| KST_AGENT_REQUEST_RECONCILING | exact agent-request retry identity |
| KST_UNKNOWN_AGENT_CONFIGURATION, KST_DUPLICATE_AGENT_TOOL_NAME | registry resolution and protocol composition |
| KST_INSTALLED_PACKAGE_MISSING, KST_SERVER_ACTIVATION_HANDOFF_REFUSED | installed dependencies and activation handoff |
| KST_DATA_CHANGE_REFUSED, KST_DATA_CHANGE_OUTCOME_UNKNOWN | project-scoped PGlite runtime cleanup |
| KST_PROJECT_UPGRADE_FAILED | explicit project dependency upgrades |
| KST_BROWSER_BACKUP_REFUSED | `karst create --from-backup` of a karstbox backup, refused before anything is written |
| KST_RELEASE_ARCHIVE_MISMATCH | a package manager install whose lockfile names another `karst` build than `.karst-release/karst.tgz`, refused before it runs; `karst upgrade` repairs it |
| KST_ADMISSION_REASONS_REPORTED | configuration and admission settings |
| KST_CONVERSATION_KEY_MISSING | Pi bridge and CLI |
| KST_AGENT_CLIENT_UNAVAILABLE | `karst agent` provider-client selection |
| KST_RUNTIME_OPERATION_FAILED | uncoded project runtime failures outside promotion authority |
| KST_HELM_CLIENT_UNAVAILABLE, KST_HELM_COMMAND_REFUSED, KST_HELM_SESSION_ENDED | Helm: its Pi client, command admission and session lifetime |
| KST_SSR_ACTIVATION_PENDING, KST_SSR_BOOTSTRAP_UNAVAILABLE, KST_BOOTSTRAP_EXCHANGE_REFUSED, KST_SSR_RENDER_TIMEOUT, KST_BOOTSTRAP_RETENTION_EXPIRED, KST_RELOAD_TARGET_UNAVAILABLE, KST_SSR_RENDER_FAILED, KST_SSR_DOCUMENT_NOT_ACCEPTED, KST_RELOAD_RELEASE_MISMATCH, KST_SSR_SERVER_READ_FAILED, KST_SERVER_READ_IN_MODULE_SCOPE, KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED, KST_SSR_REFUSED_AFTER_SHELL | SSR bootstrap: pending-activation observation; selection, lifetime and reload-target refusals; uncoded authored render failures; the browser half of bootstrap acceptance and reload-target delivery; render-read invariants and module-scope reads; browser recovery reports; the refused-after-shell bootstrap |
| KST_HELM_SETTINGS_FAILED, KST_HELM_SETTINGS_STORE_FAILED | Helm settings/configuration refusals; Pi store and configuration-call failures (system) |
| KST_PROVIDER_SESSION_IN_USE, KST_HELM_TURN_INTERRUPTED, KST_PROVIDER_SESSION_UNSELECTABLE | exact provider ownership and selection |
| KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID, KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT, KST_BROWSER_RUNTIME_DATABASE_LOCKED, KST_BROWSER_RUNTIME_SUPERVISOR_FAILED | the browser runtime: supervisor-bound authority profile, accepted-history writer contention, PGlite or SQLite writer contention, isolated supervisor boot and teardown |
| KST_SOURCE_MODE_MISMATCH, KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT, KST_SOURCE_FOLDER_REQUIRED, KST_SOURCE_SYNC_NOT_APPLICABLE, KST_PROJECT_OPENING_UNUSABLE, KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT | history-sourced projects (a source folder before any history: KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT; once history records history sourcing: KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT), `not-applicable` source synchronization in a folder-sourced project, a missing or invalid history-sourced opening file |
| KST_BROWSER_STORAGE_QUOTA_EXCEEDED, KST_STORAGE_FOLDER_UNAVAILABLE, KST_BROWSER_FEATURE_MISSING, KST_BROWSER_RUNTIME_IN_OTHER_TAB, KST_BROWSER_RUNTIME_STOPPED, KST_MODEL_ROUTE_NOT_FOUND, KST_MODEL_ROUTE_CREDENTIAL_REFUSED, KST_MODEL_PROVIDER_UNREACHABLE, KST_REPLAY_IN_PLACE_REFUSED, KST_REPLAY_IN_PLACE_FAILED | the browser runtime: browser storage quota for accepted history, PGlite, SQLite and storage folders (KST_BROWSER_STORAGE_QUOTA_EXCEEDED), including browser model route refusals (unknown route, a replay request without a usable replay file, or OpenRouter's Anthropic format without a relay, KST_MODEL_ROUTE_NOT_FOUND; credential KST_MODEL_ROUTE_CREDENTIAL_REFUSED, provider unreachable KST_MODEL_PROVIDER_UNREACHABLE), and an in-place replay load's refusal (user, its `reason`) or failure (system, its `step`) |
| KST_ROUTE_IN_HOST_NAMESPACE, KST_IFRAME_HOST_NAMESPACE_NAVIGATION, KST_GUEST_ROUTE_UNAVAILABLE | authored host namespace claims and browser request refusals (host navigation KST_IFRAME_HOST_NAMESPACE_NAVIGATION, guest route unavailable KST_GUEST_ROUTE_UNAVAILABLE) |
| KST_AUTHORING_STOPPED, KST_AUTHORING_STOPPED_NOT_RESTARTED | authoring stopped: a `worker` mode Worker death holds delivery and refuses what needs authoring; KST_AUTHORING_STOPPED_NOT_RESTARTED when nothing restarts it |

KST_AUTHORING_STOPPED and KST_AUTHORING_STOPPED_NOT_RESTARTED are system faults with params `{reason}`. KST_AUTHORING_STOPPED `stopped` (the death is
not classified yet) or `restarting` (the supervisor was asked to restart) carries repair
`retry-after`; KST_AUTHORING_STOPPED_NOT_RESTARTED `crash-loop` (a second death within 60 s) or `no-supervisor`, which
nothing restarts, carries `restart-service`. The delivery hold, which open pages read from their
event stream, and every refusal carry the current code and reason. Author routes and the service's requests answer it as HTTP 503, control commands as
`{code, reason}`, and a server call that sent nothing to its ended host as a format-8 503
([project spec](project.md#service-interface)).

### Solid compile lane

#### KST_SOURCE_OPERATION_INAPPLICABLE refactor and area conditions

A refactor entry refuses `target` when the source does not have the shape it edits (no such parameter or prop; a rest or destructured parameter where a simple one is named; a named function expression or a function that reads `arguments` or has a `this` parameter; a call passing too few arguments for the value's position, or an argument at a position an add without `value` would shift; a props type shared with another use, extending a type, taking type parameters, imported or not a plain object type; an element no component or function holds) and `placement` when a `parameter.add` would put a required parameter after an optional one; a refactor entry refuses `record-reference` when a template instance or assembly record names, by module path and name, a module-scope binding a `rename` renames or a declaration a `component.extract` moves to another module: an instance root's `item`, a child row's `item` in `fills` or `overrides`, an `external-reference` fill or override value or base at any child depth, an assembly's `component` parameter, or a part's stored `jsx` placement parent. Records are not carried through a refactor and never follow re-exports; records in program modules are not read. Its `sites` lists one `{path,line,record,id,field}` per naming record field (the record's module and line, `instance` or `assembly`, the record id, and the field as a dotted path such as `item`, `fills.columns.export`, `params.detail`, `parts.list.placement`), at most 20, and `siteCount` the total; the repair is to detach the record (an `instance.detach` or `assembly.detach` entry) or keep the name.

`application_write` area entries refuse with `reason: "target"`: a `member.tag` on a target whose tag names another valid slug (`member.move` moves it); a `member.move` on a target with no valid tag; an `area.create` for a slug that has a record; a `parent` that would make an area its own ancestor; an `area.update` of an area with a malformed, invalid or duplicated record; a rename onto a slug that names an area; a rename of a tag site that names several slugs or holds an invalid `@area` line; and a tag on a declaration that shares its statement with others (`const a = 1, b = 2`, `export const {p, q} = …`), naming them.

#### KST_SOURCE_REQUEST_INVALID details

A program NF operation request raises `missing-expect` when a `declaration.replace` names a target
whose module `expect` does not list. Params
`{component,reason,field?,index?,expected?,file?,placement?,moveFrom?,moveTo?}` name the exact field
(including nested operation paths) and bounded reason. A page fill's route path taken by a page file
under file pages names that file in `file`; for a template that takes a `jsx` placement and a page
file that declares its default-exported component, also the `jsx` placement into that component in
`placement` and the message. Under file pages, `route.*`
(`component: "nf-operations"`) refuses `operation-precondition`, `field: "kind"`: `expected` states
the equivalent file edit, `file` its created/removed/edited page file, and `moveFrom`/`moveTo` a
leaf parent page moved to its folder's `index`; `route.layout` names the Router's render-prop child
instead. Messages locate missing fields in child objects and unknown fields in the operation or
request. A `package` import binding
whose `packageName` starts with `.` or `/` refuses `invalid-path`.
Catalog entries of `application_write` refuse `request-shape`, with `component: "application_write"`:
an `a:` id on `instance.*` or an `i:` id on `assembly.*` names the entry's `id` in `field`, the
required id class in `expected`, and the correct kind in the message; an `instance.update` given
`changes.params`, `changes.placements`, `changes.resolutions` or a `skip` or `recreate` repair names
`assembly.update`, and an `assembly.update` given `changes.fills`, `changes.override` or a `rebind`
repair names `instance.update`. A template-instance or assembly read refuses an id of the other class with `component`
naming the read tool. The host edit
(`component: "nf-edit"`, no model tool) refuses `unsupported-operation` for an operation other than
`jsx.property.set`, `jsx.property.remove`, `jsx.content.set`, `jsx.remove`, `jsx.move`,
`expression.replace` and `collection.field.add`, and `request-shape` for a malformed edit, a target,
`jsx.move` parent or sibling that is not an NF node handle with its occurrence, element operations
that name different targets, or a `jsx.remove`, `jsx.move`, `expression.replace` or
`collection.field.add` beside another operation. The NF executor's own refusals of an admitted
operation keep their codes (KST_SOURCE_OPERATION_INAPPLICABLE, KST_EDIT_OPERATION_REFUSED). `application_read` and `application_write`
(`component` the tool) refuse `request-shape` on a program target (`field: "target"`, `expected:
"project"`) and for a request outside their closed shapes; an `application_write` field is
request-relative (`operations[1].area`, `operations[0].path` for an `area.create` path outside the
project's writable modules). An `application_write` member operation whose `node` is a
template-instance member refuses `field: "operations[i].node"` with `expected` the instance root's
node id and `index` the entry. The refactor entries `rename`, `parameter.add`,
`parameter.remove` and `component.extract` are each the only
entry of their request: one beside any other entry refuses `request-shape` with `field:
"operations[i].kind"` and `expected: "a request of this one operation"`, before anything runs. Their
fields refuse `request-shape` at `operations[0].<field>`: a missing or unknown field, a name that is
no identifier, a `target` that is neither a `decl:` or `collection:` node id nor a site address (an
element address for `component.extract`), a `collection:` node of a bare `collection(…)` statement
that binds no name, and a `placement`, `destination` or `types` outside its shape. A target that
lies outside the basis refuses KST_SOURCE_TARGET_NOT_FOUND `missing-target` for a node id, KST_SOURCE_TARGET_STALE for a site
address, and a site address of the wrong kind (an element where a declaration is renamed, a local
where an element is extracted) refuses `request-shape` at `operations[0].target`. The executor's own
`request-shape` refusals of a refactor (a required `parameter.add` without `value`, a function
`parameter.add` without `placement` or a component one with it, `type` text or a `types` entry
that is not one type, `children` or `ref` as a prop name) and its `invalid-identifier` refusals (a
`name` that is a reserved word or a type keyword, or for a prop not an attribute name, such as
`className`) are served the same way, `component` `application_write` and `field`
request-relative. On a program each refactor entry refuses `unsupported-operation` at
`operations[i]` before its batch is planned; the tool surface refuses a program target at
`target` first.

### NF and template authoring

#### KST_EDIT_OPERATION_REFUSED refactor conditions

The refactor entries of `application_write` add conditions to `capture`: a `rename` after which a site would start or stop using the renamed binding, or whose import repair would bind a name a module reads unbound, and a prop `rename` onto an enclosing `<For>` binder's name at a prop read; a `parameter.add` whose function reads the new name from outside, whose component gains a `props` parameter while reading a `props` from outside, or whose `value` reads a binding that means something else at a call, `this`, `import.meta` or `import()`; a `parameter.remove` whose default, a call's argument or a JSX use's attribute value can have an effect removing it would drop; a `component.extract` of an element that reads `this` or `arguments` of its owner or the props object whole, renders an owner binding as a JSX tag or a `use:` directive or names it in a type, sets `ref` to an owner binding, or captures a binding its owner assigns anywhere or declares after the element, or a capture that would be prop `ref` or `children`. And to `reserved-export`: a `rename` onto an export a route module or the route table gives meaning (`routes`), or that changes the component the client entry selects; a `component.extract` whose new export would change it.

### Classifier authoring routes

### Classifier controller

#### KST_CLASSIFIER_REQUEST_UNCOVERED reasons

- `unsupported` (the request kind is not a change to the program)
- `leftover` (the classifier named an uncovered span; `part` is that span)
- `unlisted-part` (the classifier answered "a part not listed here": the part is outside the span pool)
- `no-construction` (the classifier chose no construction, or for an edit of an element none of the changes it can make)
- `unfillable-slot` (a chosen construction has a required slot no catalog value fills; `part` is the slot path)
- `missing-value` (the request gives no value for a required text slot, and `part` is the slot path; or an argument of an element's change, such as its text, color or size, is not stated or not a value classifier can set)
- `unaskable` (a tie or missing value has no candidates or more than 64, too many for one question; `part` is the slot path; or an edit's components or elements do not fit one classifier question, two of its options read the same, the form asking which things an edit changes would list more than 64, or the changes a review question would list are too long to show)
- `no-target` (an edit names no listed collection, instance or element, or the user answers that form with "something not listed")
- `several-targets` (an edit asks to change more than three existing things; or two or three that cannot be saved as one change: two change one assembly, one changes an assembly and another one of its parts, one needs a repair first, or the host refuses the batch with KST_BATCH_CONFLICT, whose reason the message carries)
- `unasked-change` (the review of an edit of two or three things found a change the request does not ask for)
- `unsupported-target` (an edit's chosen element has a shape the requested change does not support, is inside a template instance or is one's mount, is in a module the target cannot write, or is not proven to render once in a run nobody can answer; or the host's NF operations refuse the change's text or shape, KST_EDIT_OPERATION_REFUSED or KST_SOURCE_OPERATION_INAPPLICABLE, and the message carries the host's)
- `no-covering-slot` (an edit of a template instance asks for a change none of its slots makes; the message names the instance)
- `no-placement` (a new part that is not a page or a collection fits no page or component of a project, so nothing would render it; the message names the part and nothing is saved)
- `repair` (a generation run's repair: constructions add to a program and do not fix it)
- `review-unchanged` (a review round named a part as not done and asking a built construction's slots again changed nothing; `part` is that span)
- `review-budget` (the review rounds ran out before one answered "nothing missing"; `part` is the last part named)
- `new-collection-alone` (a construction that creates a new collection was chosen beside another that role selection kept; the new collection is saved on its own, and the message names the others).

**KST_CLASSIFIER_REQUEST_UNCOVERED for a collection's fields.** An edit that adds fields to a collection uses the reasons
above, with these readings:

- `no-construction`: the classifier finds no new field to add.
- `unaskable`: the collection's review line, a switch label or the text of its places step is
  too long, the places form would hold more than 64 switches, or two of its switches read the same.
- `several-targets`: also when another target of the request changes the collection's owner or
  gives one of its places a second value.
- `unsupported-target`: no save can write the collection's owner, the run has no user for its
  forms, the write would refuse on a place that follows it, or a conflict on its owner offers no
  keep. The message says which. When the owner is an assembly whose record is missing
  (KST_ASSEMBLY_RECORD_MISSING) or whose pinned blueprint version the library no longer holds (KST_TEMPLATE_VERSION_UNAVAILABLE, for example
  after a release changed the blueprint), the message carries the catalog's refusal, which names
  the repair call, and `ownerRepair` carries its code and repair.

### Classifier draft-aware fills, program creation and the handoff

### Classifier helpers

### Classifier template fill sets

### CSV import

### CSV export

### Chart time zone

### Ephemeral programs

### Route params

### Server function used as a client value

### Attached programs

### Named program mounts

### Result types

### Unsupported form fields

### Human answer forms

### Application conversations

### Catalog assignment and relationship options

KST_TEMPLATE_FILL_COMBINATION_UNLISTED at a RecordList `aggregateColumns.<i>.relatedCollection` or a RecordDetail `aggregateFields.<i>.relatedCollection` naming another collection that has no relationship to the holder's but a plain field standing for the link (the one `parentField` names, else `<x>Id` or `<x>`, `x` the holder's collection without a trailing `s`) adds that field and three ordered steps (`plainLinkFix`, `library-templates.ts`), since a saved field cannot change type (KST_FIELD_TYPE_CHANGE_UNSUPPORTED): the `collection.field.add` of an optional relationship `<field>Link` to the holder's collection, a `data_update` per linked record filling the new stored key on the rows already saved, and the update resent with that stored key as `parentField`. Otherwise, when the named collection holds some relationship (a link collection), the message adds three steps and a Check (`missingLinkFix`): the `collection.field.add` of an optional relationship, a `data_update` of each saved row whose other side the model knows, the others left empty, and the entry sent again. On another collection's page the relationship goes to the holder's collection, named by `parentField` less `Id` when that name is free and names no other collection, else by the holder's collection without a trailing `s`, and the update is resent. When the entry names the holder's own collection, the relationship goes to the collection `parentField` less `Id` names, as is or with an `s` (`ingredient` → `ingredients`), named by that name or, when a plain field takes it, `<name>Link`, and the entry is sent on a record page (a RecordDetail) or list (a RecordList) of that collection, created first when there is none. An entry naming the holder's own collection whose `parentField` is a relationship of it (its stored key or name) to another collection already holds the link: the message, without the "no collection has a relationship" lead, says the entry belongs on that collection's record page or list (`aggregateEntryElsewhereV1`) and the params carry `belongsOn: {collection, parentField}`, and on a project write of a RecordDetail entry, when exactly one instance is that collection's record page (a RecordDetail of it, or a RecordPage of it holding one), it names that instance and prints the `instance.update` that appends the entry, `parentField` its stored key, after the page's own entries (`aggregateEntryHolderV1`, `aggregate-entry-holder.ts`). No steps follow for a collection with no relationship, a taken name, or another target the link collection already links to.

### Blueprints

### Application conversations in the browser

### Record routes

### Catalog assemblies

KST_TEMPLATE_INSTANCE_MARKER_INVALID (root marker) and KST_ASSEMBLY_RECORD_INVALID (assembly marker) carry `reason` (`instance-markers.ts`):
`malformed` (the marker is outside its one-line grammar, an inline JSON record included, or its
stored record is invalid), `unknown-record` (no stored record has the digest) and
`record-mismatch` (the digest's record carries another id); KST_ASSEMBLY_RECORD_INVALID adds `duplicate` and
`operand`. A KST_TEMPLATE_INSTANCE_MARKER_INVALID record refusal adds `{id,digest,start,end}`; a KST_ASSEMBLY_RECORD_INVALID one adds `{id,digest}`
to its `{reason,start,end}`. A malformed `karst.records.json` refuses KST_TEMPLATE_INSTANCE_MARKER_INVALID with no params
(`tree-catalog-records.ts`). Text names a record only by digest, so assembly `integrity` is always
`clean`. KST_ASSEMBLY_RECORD_MISSING's `replace` repair is
`{kind: "replace"}` with params `{id}`.

### Classifier element edits

Both are raised by an element edit (`nf-edit`), which changes existing source by NF node handle in one of two node forms: `jsx.property.set`, `jsx.property.remove` and `jsx.content.set` on one element, or exactly one `jsx.remove`, `jsx.move` or `expression.replace`. Host callers send it as the `nf-edit` operation, a one-entry batch, or as `nf-edit` batch entries. The product agent sends one operation per `application_write` operation (flat form), naming nodes by the element and value addresses `application_read` drill-down lists, which resolve to node handles at the basis (an address of another roster refuses KST_SOURCE_TARGET_STALE `unknown-roster`, saying to read the node again; one of the basis roster that names no member refuses so too, saying to copy the row's whole short handle and the base of that same block again, and no site is chosen for it; a short handle without the `@` tag a read printed for it under the call's `base` refuses KST_SOURCE_REQUEST_INVALID `request-shape` before anything resolves, saying to copy the row's short handle again, exactly as printed; one with a `:` before `#<declaration>` is read without it;
a short handle sent without `base` refuses KST_SOURCE_REQUEST_INVALID `request-shape` before anything resolves, naming the call's `base`, the whole handle for a site of another block, and a fresh `application_read` that gives both ([authoring surface](authoring-surface.md#application-writes)); a string that is no address refuses `unknown-roster`, saying to copy an address `application_read` lists, and for a `decl:` id or `<module path>#<Name>` naming the read that lists its addresses; a handle object refuses `request-shape`); the coordinator groups the element operations on one element into one element edit, in request order, and makes each other operation its own edit. A refusal of a grouped edit names its first operation by `index` and lists every operation of it in the result's `entries`; grouped operations that give different `scope`s refuse KST_SOURCE_REQUEST_INVALID `request-shape` at the later one's `operations[j].scope`, naming both. In a host `nf-edit`, an edit that puts `jsx.remove`, `jsx.move` or `expression.replace` beside another operation is a closed-input refusal (KST_SOURCE_REQUEST_INVALID `request-shape`, `field` `nfEdit.operations`), checked before targets are compared; otherwise every operation of one edit names the same node handle, and an edit that names two refuses (`field` `nfEdit.operations[i].target`). The checks run in the batch planner, per `nf-edit` entry, where the target's NF is: inside the gate's `project-operations` arm on a project, and in the program's batch preparation. A path the target may not write, a stale handle and an operation the executor refuses keep the executor's codes (KST_PROGRAM_SOURCE_INVALID, KST_SOURCE_REQUEST_INVALID, KST_SOURCE_TARGET_STALE, KST_SOURCE_OPERATION_INAPPLICABLE, KST_EDIT_OPERATION_REFUSED); a handle that names a fragment is the executor's KST_SOURCE_OPERATION_INAPPLICABLE `jsx-form`, in the edit and in the host's read of an element's facts alike. Nothing is saved.

#### KST_EDIT_INSIDE_TEMPLATE_INSTANCE refactor checks

A refactor entry of `application_write` (`rename`, `parameter.add`, `parameter.remove`, `component.extract`) is checked once the executor applied it, by the same rule over every basis node it edits (the executor's result `sites`, each a changed node, a taken subtree, a placement position or a removed attribute) and, for `component.extract`, over the declarations it carries. Then each instance's seal on the result is compared with its seal on the basis, clean or already diverged: a seal that changes refuses `reads`, since a member reads the renamed binding without naming it (through an aliased or default import, or a `const` alias). Renaming an instance's own member refuses `inside`, although its seal would stay clean.

#### Slot pointer notices

Reported, never raised: KST_TEMPLATE_INSTANCE_EDITED, KST_ASSEMBLY_PART_REMOVED and KST_TEMPLATE_INSTANCE_MARKERS_REMOVED are added by `settle` to a saved source write (`source_edit`, `apply_patch`, `bash`, `accept_draft`) to a project or a program in `source-target-authoring.ts`, computed by `template-slot-pointers.ts` from NF the call already holds: the basis snapshot it read and the saved snapshot's `norm`. It reads the markers on the top-level statements of the draft's changed modules in the basis, and a write that finds none there ends. KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE and KST_FIELD_ADD_SKIPPED_TEMPLATE_INSTANCE (below) ride a saved `application_write` instead. Nothing is parsed, sealed or filled; the shipped slot tables give each library template's `pointer` slots (`HoleSpec.pointer`). A project template lists none. A `drafted` or `refused` result carries none.

- **Saved.** On a saved result, a top-level declaration carrying a root or member marker in one of the draft's changed modules changed when the saved modules hold no declaration of its instance, child key and use, or hold one with another NF id. Each instance whose root still stands and whose root marker the save left unchanged (a catalog operation's regeneration rewrites it) gets one KST_TEMPLATE_INSTANCE_EDITED, when a changed declaration's template has pointer slots that apply: the root's template for the root, for a member the child template its key names in the fill tree. A slot does not apply when its `when` names a slot that the owner's recorded fills (the root record's, or the child row's) set to another literal. A child with several declarations (one per use) is one template. The notice is the same on every such edit, whether the instance read clean or diverged before it; a rename of a declaration, which leaves the instance clean, carries it too. Params `{id, path, collection?}`.
- **Removed part.** A saved result whose changed modules no longer hold an instance's root, while the saved assembly record lists the instance as a `present` part, carries KST_ASSEMBLY_PART_REMOVED. It names only the part's `assembly.detach`, which keeps the write, under `To keep this write in its place, release the part:`, on a program `To keep this write in its place, release the part: send application_write with target {"kind":"program","programId":"<id>"} and this operation:` (the edited text's wording, for the same reason). Its second line names what refuses until then: an `assembly.update` (KST_ASSEMBLY_PART_MISSING) and, for each collection another present part declares, a `collection.field.add` on it, whose KST_SOURCE_OPERATION_INAPPLICABLE names the missing part and the same detach. It names no `recreate`: after such an overwrite it refuses KST_ASSEMBLY_PART_NOT_RECREATABLE when the write kept the root's name, and KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE when the part's stored placement no longer resolves.
- **Removed markers.** A saved result whose changed modules no longer hold the root of an instance that is no part of an assembly carries KST_TEMPLATE_INSTANCE_MARKERS_REMOVED: `Saved. This write removed the markers of template instance <id> (<root name>, a <Template>) from <path>, so <id> no longer exists: instance.update and template_instance_read of it now refuse. Any of its code that this write kept is ordinary code; change it with source edits.` The text is the same whether the write kept the code, removed it or deleted the module. A save holds no member marker without its root (KST_TEMPLATE_INSTANCE_MEMBER_INVALID), so no marker of the instance is left. A root moved to another changed module still stands. A catalog `instance.remove` or `instance.detach` is no source write and carries none; joined to a draft, it carries one on the source write or `accept_draft` that saves the draft, since a draft holds its files and not the operations that wrote them. Params `{id, path}`, no repair.
- **Edited text.** KST_TEMPLATE_INSTANCE_EDITED's message is: `Saved. This write changed code that template instance <id> generated: <declarations> in <path>.`; `Hand edits make <id> read diverged. A later update or field add keeps them, or refuses and names the repairs.` (on a program `A later update keeps them, …`); `For a later change a slot below makes, use it instead of editing; template_read gives slot types and docs.`; then the operations. It prints no slot `doc` and no steps. Each changed template with value slots gets a sentence that names them and its own `instance.update`: no repair, so it merges with hand edits and refuses where it meets one, with its one `"<slot>"` entry nested along its child's path, a child list restating each item by key and template. A template's lone value slot is printed in place of `"<slot>"`. The first operation's sentence says `send application_write with this operation`, on a program `send application_write with target {"kind":"program","programId":"<id>"} and this operation` (an omitted target is the conversation's default, which outside a program chat is the project); each later one says `send this operation instead`. Each template with child-list pointer slots (a `RecordList`'s `rowButtons`, `rowActions` and `toolbarActions`) then gets the `append` of its one node, with bare `"<slot>"`, `"<Template>"` and `<fills>`, since a sent child list replaces the slot's children and an append keeps them.
- **Listed text.** KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE and KST_EDIT_INSIDE_TEMPLATE_INSTANCE `inside` list each slot with its `doc`'s first sentence, and numbered steps around the same `instance.update` and `append`. One template with value slots gets step 2's own sentence (`2. Send application_write with this operation.`, in the refusal `… instead of the refused edit.`, then `Replace "<slot>" with that slot's name and <value> with its value as JSON, shaped like its example. …`) and its one update; beside child-list slots that sentence names the value slots its `"<slot>"` takes. Two or more templates with value slots each get the edited notice's sentence and update (**Edited text**), a lone slot printed in place: step 2 opens with the first unless the append leads (`2. To set <slots> (<Template>), send application_write with this operation, …`, in the refusal `… with this operation instead of the refused edit, …`) and each later one says `send this operation instead`. A result lists each template's slots once; a later notice names them "as listed above". A refused set of a child-list slot (**Inside**) prints that slot's append first, with the slot named and no "value you sent"; a refused remove of one prints the operations in the usual order.
- **Read.** A `source_read` of instance code carries no slot notice. Its text shows the marker comment above each declaration it includes (`/** @template-instance i:<key> r:<digest> */`, `/** @template-instance-member <id> <key> <use> */`); the slots reach the agent on an edit's KST_TEMPLATE_INSTANCE_EDITED and through `template_read`.
- **Field add.** A saved `application_write` whose `collection.field.add` wrote an existing instance (a `places` row with outcome `written`) carries KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE once per written instance whose declarations' templates list slots, other than one whose only written places are value colors or number decimals (`field-colors`, `field-decimals`), read from the saved snapshot's `norm`, so a request that adds a field and a filter or total learns the slot in the same turn. A later notice whose templates, slots and step sentences an earlier one of the result printed says `Slots and steps as listed above for <id>. Step 2's operations for <id>, in the same order:` and prints only its own operations.
- **Field add skip.** A saved `application_write` whose `collection.field.add` skipped lists the fields belong in carries KST_FIELD_ADD_SKIPPED_TEMPLATE_INSTANCE once per instance, naming the lists, why (per reason; a reason an earlier notice of the result gave is `the reason given above for <id>`), and the fix: the rows' `update`s merged into one `instance.update` (`instanceSlotOnlyMergedV1`; where hand edits conflict with the new entries it discards them and its text offers copying the new entries into the code to keep the edits, and on another refusal it follows that refusal's repair), or for a row without one a hand edit of the lists in the instance's module. A filter, kind or card skip, a removed instance, hand-written code and a `blocked` row without `update` get none.
- **Field add badge.** A saved `application_write` whose `collection.field.add` skipped badges slots (`skipped` `badges`, below) carries KST_FIELD_ADD_BADGE_AVAILABLE once per assembly (`fieldAddBadgeNoticesV1`), naming the assembly, the new boolean fields (the update's badges that the saved assembly record's parameter does not list), the modules of those lists, and the rows' `assembly.update` (their badges merged by field when two field adds of the write reach one assembly), to send only when the request wants a label: the step sets each new entry's label to the request's text (an example label) or keeps it when the request names no text, and a check before sending that the new entries hold the chosen labels and the existing ones are unchanged.
- **Collection write rewrites.** An `application_write` carries KST_APPLICATION_WRITE_REWRITTEN for each collection write it planned in its one reading instead of refusing ([Application writes](authoring-surface.md#application-writes)), `reason` naming which: `relationship-option` and `collection-name` before lowering, and `enum-value-removed` from the planner, whose message also says what the save does when a stored record holds the value, since only the save counts the records; it is on every result of the write but the save's refusal for a held value. Each message prints Sent and Applied, as for any rewrite. In run `20261127T150010480Z-bab75f` six trials sent `hasMany: false` on a relationship and resent the write without it.
- **Field add header.** A saved `application_write` whose `collection.field.add` gave a new field a column carries KST_FIELD_ADD_COLUMN_HEADER once per entry (`applicationFieldHeaderNoticeV1`), planned with the entry from its places (`fieldAddHeaders`): a list it wrote (`written`, headed as its new entry is) or a list on a part of the owning assembly whose blueprint has a `labels` parameter (`follows`, headed by the field's readable label). The message names each header and prints the writes of KST_COLLECTION_FIELD_ADD_REFUSED `name-taken` (`headerWrites`, the same builder) over the lists' columns after the add, each header a placeholder, to send only when the request names other header text, then a Check. A written instance the batch later removes or blocks gets no write, nor does any other `follows` list (a `Collection` instance's own lists, a part of an assembly without `labels`); with no write there is no notice. In default.plant-stock.1 (run `20261127T181832856Z-08d49a`, frame 748) the result of adding `potLitres` named no header write, and three writes to head it "Pot (litres)" failed.
- **Field add merge.** A saved `application_write` whose `collection.field.add` `rename` gave two or more declared values of an enum field one value, or one value the name of a value the field keeps, carries one KST_FIELD_ADD_ENUM_VALUES_MERGED (`enumValuesMergedNoticeV1`, `enum-widening.ts`), planned with the entry (`enumMerges`, kept on the invocation, so a save that waited for a confirmation carries it too): one line per merged-into value names the collection, field, merged values and the value they became (and, for a kept value, that its records hold it too) and says the records can no longer be told apart; the last line says nothing is left to do when the request asked for the merge, and otherwise prints the one `collection.field.add` that lists every merged value again, a plain widening, and says to ask the person which merged records to set back. The write saves as sent; a one-to-one rename carries none. Example, over a field with `b` and `c`: `{"values":["a"],"rename":{"b":"a","c":"a"}}` saves, its records hold `a`, and the notice reads `Saved. Records of tasks with state "b" or "c" now hold "a": rename mapped "b" and "c" to "a", so those records can no longer be told apart.`
- **Field add line.** A project's KST_TEMPLATE_INSTANCE_EDITED notice whose instance's recorded fills store a column or form field list of a collection (a `create-fields`, `edit-fields` or `row-keys` literal, the first in fill order; `storedFieldListCollectionV1`, `collection-places.ts`) prints, as its last line, that collection's `collection.field.add` with a bare `<field>` and an example field, and adds param `collection`. The line says the field add also writes the instance's columns and forms and that its result names any list skipped; a program's notice has no such line, since a program takes no `collection.field.add`; what a field add does where a hand edit conflicts (a skipped list, or a refusal on a part of the collection's own assembly) is left to the notice's "later update" sentence. A collection template's own declaration (Tasks, a CRUD collection part) lists no slot, so an edit of it alone gets no notice.
- **Inside.** KST_EDIT_INSIDE_TEMPLATE_INSTANCE `inside` on a declaration whose marker names a library template lists that template's slots the same way (the root is read among the instance's owned declarations), the slot a refused `jsx.property.set` or `jsx.property.remove` names first, then for a member those of its enclosing template (the root's, or the child its fill path passes last; none when that is the member's own template), each template with its own update (**Listed text**), and adds `key`, `slot` (the member's child) and `slots`. In default.recipe-box.1 (run `20261127T202104610Z-6cf4c5`, frame 2013) a RelatedRecordList section's refusal listed only `title` and `createLabel`, and the asked recipe count, which the enclosing RecordDetail's `aggregateFields` builds, went into the list's title. With nothing to list it keeps its short text. Both say that a change no slot builds is a source edit of the module, which saves and which later updates keep unless they change the same code, and that detaching ends the instance's catalog updates for good. Its steps name no target: a program takes node edits only as a host's `nf-edit` entries, so no agent write of a program is refused here.

#### KST_EDIT_SCOPE_AMBIGUOUS render-once rule

A place renders once only when all of these hold.

- (1) Its place is evaluated once per run of its component's body: no loop statement and no function encloses it there, except a function child of `solid-js` `Show` or `Match`. Here a `solid-js` control is one imported from `solid-js` or from `@solidjs/web`, which re-exports it.
- (2) Every JSX use around it that is not an intrinsic element renders what it is handed at most once; content is handed as `children`, an attribute value as that prop. Proven are the plain children of `solid-js` `Show`, `Switch`, `Match`, `Loading` and `Errored`; the children of a catalog component listed in `CATALOG_COMPONENTS_RENDERING_CHILDREN_ONCE` (`@karst/catalog/component-classes`, generated), on a use with no spread and no computed `as` or `component`; and a prop of a module-level component of the same source that reads it exactly once, at a place (1) and (2) prove, without using its props object whole. A member tag, a component of any other package, and any other prop of a catalog or `solid-js` component are not proven.
- (3) Its module-level statement is a component declaration.
- (4) That component has exactly one use: one JSX mount, one row of a module-level `createRouter({ routes: [...] })` table whose `component` is its identifier, the default export of a page or layout file the generated route manifest mounts, or being the entry component with no other use.
- (5) A JSX mount passes the same rule up to a route or entry component.

`scope` is `repeated` with `reason` `loop` (a function child of `solid-js` `For` or `Repeat`, a function argument of `.map` or `.flatMap`, a `for` or `while` body) or `uses` (two or more uses), or `unknown` with `reason` `callback` (any other enclosing function), `handed` (a use in (2) that is not proven), `not-in-component`, `value-use` (the component is also read as a value outside a route row), `no-use`, `dynamic-import` (the component is exported from a module a dynamic `import()` names, or some `import()` has a specifier that is not a string), `external-use` (the component is an exported component of a program's module other than its default-exported entry: each is a client entry mounted from outside the program, KST_PROGRAM_CLIENT_ENTRY_INVALID) or `unresolved`. A loop is reported before any `unknown` cause; of `callback` and `handed` the outermost is reported. The reason of a component on the way to the element is the element's.

### Classifier collection field edits

Both are raised for `collection.field.add`, which appends fields, last and in order, to the fields object of one `collection(...)` declaration of a named module. The host takes it as an `nf-edit` of exactly one such operation with no `scope`; an edit that puts it beside another operation, or gives a `scope`, is a closed-input refusal (KST_SOURCE_REQUEST_INVALID `request-shape`, `field` `nfEdit.operations` or `nfEdit.scope`). The `application_write` entry `collection.field.add` lowers by the collection's provenance instead, so a collection a `Collection` instance declares changes through that instance's update, and an assembly's collection through the assembly's update of the `fields` parameter that feeds it (its recorded list, then the new fields), so the assembly's lists and forms gain them as `assembly.update` gives them, and a collection a template instance adds fields to by boolean fills (`Tasks` `dueDate`) through that instance's update of those fills and their companions, when each new field is one a fill adds as the request declares it, rather than refusing KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE. That assembly update refuses as `assembly.update` does (KST_BATCH_CONFLICT beside an update of one of its parts, or beside an update of the assembly it does not merge, below; a needs-repair refusal while a part's template is unavailable, KST_SOURCE_OPERATION_INAPPLICABLE `target` quoting the part's own update refusal, which names its repair, then saying to send the field add again; a diverged part merges, and a conflict refuses KST_TEMPLATE_INSTANCE_DIVERGED with `conflicts`); its KST_ASSEMBLY_OVERRIDE_CONFLICT, which the field add cannot resolve, names the `assembly.update` to send with `changes.resolutions` in `params.update` (holding a merged update's params and resolutions too, sent in place of the field add and that update). A program declares no collection, so on a program target the operation refuses KST_SOURCE_REQUEST_INVALID `request-shape`. A path a project may not write refuses KST_SOURCE_REQUEST_INVALID `request-shape` (`component` `source-target`), and a module the working set does not hold keeps the executor's KST_SOURCE_OPERATION_INAPPLICABLE. A comment the printer cannot keep in place after the rewrite refuses KST_COMMENT_PLACEMENT_UNSUPPORTED. Nothing is saved.

An `application_write` field add leaves out each field the readable basis declares with exactly the members sent (a member at its default, such as `required: false`, counts as left out), with a KST_APPLICATION_WRITE_REWRITTEN `field-declared` notice, when no entry before it but an `app.update`, a create or a field add of another collection may change the collection; a field add of only such fields changes nothing, and the entry is `unchanged` ([Application writes](authoring-surface.md#application-writes)). In hand-written.support-dashboard.1 (sweep7, line 3454) a field add of the declared `createdAt` stamp after an `app.update` refused `name-taken`, and the model dropped it.

Any other entry naming a declared field that is no enum whose values it changes, nor a number whose decimals it sets, refuses KST_COLLECTION_FIELD_ADD_REFUSED `name-taken` when the collection's fields are readable and its owner needs no repair (which refuses first), with a message giving the field's declaration and the members the entry gives it, then two writes: leave the field out to keep the declaration (the field add sent again with only the entry's new fields, if any), or, after that field add when the entry has new fields, the `source_edit` call that declares each declared field of the entry as sent, of its scalar type, one replacement per field: `oldText` its entry's text (its key, a colon and a descriptor ending in `}`, span and text from one normalized file, found once in it and in the basis module) and `newText` that key with the sent members (`type` first, a member at its default left out); after it the field add changes nothing for the field. The field rules (`collectionFieldRefusalV1`) judge each such field as sent, beside the declared fields and the entry's new ones; the `source_edit` leaves out each field they refuse, which the gate would refuse, and before the writes the message gives its rule (`fieldRuleRefusalLineV1`): for a create-stamped date given `required` or a `default`, `<field> has stampWhen "create": Karst sets it when each record is created, so it takes no required and no default.`, else `Karst refuses <field> as this entry gives it: <rule message>.` Otherwise the message says to edit the entry with `source_edit` (no other operation changes `required` or a default). A relationship made required is told to set the missing values with `data_update`, since it takes no default. A field declared exactly as sent refuses only when the collection could not be read before the write or an entry before the field add may change it, and its message says to leave the field out or send it in its own `application_write`.

In default.plant-stock.1 (`required: true` sent for an optional field) and default.volunteer-rota.1 (`required` left out for a required one) of sweep7 the refusal named no write, and each model wrote the `source_edit` itself. The message also gives the writes that change its column header in each list of the collection's places that has a column of it, except a `blocked` one: one `assembly.update` of the `labels` parameter for the lists on parts of the owning assembly whose blueprint has one, else one `instance.update` of each instance's columns (`override` on a part), each with `<new header>` to replace. An entry giving a scalar field (`text`, `number`, `boolean`, `date`, `json`, `enum`) another scalar `type` gets instead, since a type change refuses KST_FIELD_TYPE_CHANGE_UNSUPPORTED by `source_edit` too (`fieldRetypeMessage`): the `collection.field.add` of its descriptor without `required` and `default` under the first unused name `<field><Type>` (`potSizeNumber`), beside the entry's other undeclared fields, then the per-record `data_update` that copies each value into it, and the `source_edit` that makes it required or removes the old field. Nothing is saved.

In the same revision the field add writes the collection's consumers, read from recorded fills (`collectionFieldPlacesV1`): each stored create form, edit form, list's columns, detail fields or CSV export or import of a template instance outside assemblies whose verdict is `takes` gains, last, the entry its source completes for each new field (a column headed by the field's readable label, as a blueprint heads one), in one `instance.update` per instance planned after every entry of the batch, so every owner write comes first and each entry keeps its index. A filter bar, a list on its default columns, a list an owning assembly part's override or blueprint value holds (`override`), an instance an `instance.remove` of the batch removes, or a part of an assembly an `assembly.remove` of the batch removes (`removed`) and a place that cannot take the fields (an instance that cannot be updated, a list a borrowing assembly's blueprint value or override holds or leaves out where an owned list would take them, cards, steps, a kind it cannot hold such as a form's `stampWhen` date, hand-written code) keep their lists, and the save stands. Hand edits do not block a place: a diverged instance's update merges with them (its `written` places carry `merged: true` when it keeps one), and where it cannot keep them (a conflict, a deleted member, a comment with no place) the update, sent with `conflicts: "skip"`, changes nothing and every place it would write reads `skipped` `blocked` with that refusal as `repair`; the entry's `places` result names every place and what it did there. A skipped `override` list, default list, and `blocked` stored or default list outside assemblies that would take the fields (not a filter) carry `update`, the `instance.update` that writes that slot alone, its other slots kept (with `override` on a part; with `repair` discarding the edits of an instance whose hand edits conflict), to send in a later write: the same field add again refuses `name-taken`. A skipped `borrowed` list that would take them and that the borrowing assembly's blueprint feeds from a parameter no override of the part holds (Dashboard's `listColumns`) carries that parameter's `assembly.update` instead, its value the list the part shows now (its title column on default columns) and then the new fields.

An `instance.update` of a written instance, or of the instance an owner write updates, that changes only its fills or `override` and is the batch's only update of it merges with that update by address, its slots winning (reported `overridden`). An `assembly.update` of the assembly an owner write updates, that changes only its `params` (other than the owner write's) and `resolutions` and is the batch's only update of it, merges with that write into one assembly update planned at the field add's place, so its parameters may name the new fields (a CRUD's `badges` naming a new boolean). KST_BATCH_CONFLICT `same-instance` refuses two field adds of one collection that write an instance (the message asks for both fields in one `collection.field.add`), a lone update of a written instance that changes more, two updates of a written instance (the merged update's fills are read from the basis, so a second would undo it), and a field add's owner write of an instance another writes the lists of, naming the field add and what it writes; `same-assembly` refuses an update of the owner write's assembly that changes more than that, sets the owner write's parameter or plans a part again for another field add (`replan`), and two updates of it. A message about two updates names the fix that saves: one update holding both updates' changes when both merge, else the entry to send in a later write, one write per update when neither merges. A consumer update's own refusal is its field adds', its message naming them, the instance and the addresses. A field on the collection alone is the owner's own update: the template instance's fill or fields slot, or an `instance.update` of an assembly's collection part with `override`.

A list on a part of an assembly that does not own the collection, which neither its blueprint nor an override sets (`derived`), follows the schema as an owning assembly's list does, since every plan of the part derives it: when it gains a new field, the field add clears it in that part's consumer update, which derives it from the new schema, and reports it `written` (`skipped` `kind` when it cannot hold every new field); where an override sets the create form's steps, that update refuses, as the owner's does. Such a part, and an instance outside assemblies (other than the collection's owner) that records them, also holds the colors of every enum field (`field-colors`, e.g. a RecordList's `colors`), which every plan of it computes again from the schema; a new enum field clears them in its update (`written`), even when an override sets every list of the part or no list of the instance takes the field, and where that update refuses they read `skipped` `blocked`. A recorded `field-decimals` slot (a list's or form's `decimals`) is cleared the same way by a new number field with `decimals`, and by a field add that sets them on a declared number field: its entry's fields each repeat a declared number field's members with its `decimals` (none removes them), one at least other, and its owner's write replaces each such descriptor (an assembly's `fields` parameter, a `Collection` instance's fields slot, in ordinary source an NF `expression.property.set` of each `decimals` member; else it refuses `decimals`); the owning assembly's parts are cleared too, since the parameter changes no slot of theirs. A `name-taken` refusal of a number field prints that field add with `decimals: 2`, to replace by the digits wanted. A collection update's additions-only check ignores `decimals` (no shape change). Beside an `assembly.update` of the part's assembly that comes after every field add that writes the part, the field add sends no update of the part: the assembly update plans the part again (`replan`), on the candidate that holds the new fields, as any later plan of the part would, and the places still read `written` (`merged: true` where the plan keeps the part's hand edits), or `skipped` `removed` where the update turns the part off (e.g. a field add of `status` before an `assembly.update` that sets `boardField: "status"`). Where that plan cannot keep the part's hand edits and the update changes nothing else of the part, the update leaves it as it is and its places read `skipped` `blocked`, as the field add alone leaves them. KST_BATCH_CONFLICT `same-instance` refuses such a field add placed after an `assembly.update` of the part's assembly (that update would plan the part without the new fields; the message says to move the field add before it); beside an `assembly.update` that moves the part or gives an `append`, and beside one of a part that is a field add's owner, it refuses naming the field add and what it writes, and says which entry to send in a later write.

Another field add's owner write of the part's assembly (a field add of the assembly's own collection) plans the part again the same way, as two writes in a row would: at its own place when every field add that writes the part comes before it, else after every entry and before the list updates that follow every entry (so they read its new values), which it may only when every entry after it is a `collection.field.add` of a collection no part of the assembly declares, whose own owner write plans no part that lists the first field add's collection (e.g. the volunteers and shifts field adds of one rename, either order, where the volunteers record page lists shifts). Otherwise it refuses `same-instance`, the message naming the entry that keeps it in place and the move that saves; a part that declares another field add's collection refuses too (the rebuild would drop that field add's new fields).

A `CreateRecordAction` form the field add wrote or that follows, under a root whose literal `askFields` (`asked-fields`) lacks a new field other than a stamped date, shows that field only once `askFields` names it: the field add leaves `askFields` as it is (narrowing the form is the author's choice) and adds a place at `askFields`, `skipped` `asked`, whose `update` adds the new fields to it (on an assembly part whose blueprint feeds the slot from a parameter, CRUD's `createFields`, the `assembly.update` of that parameter; on another part, with `override`). The notice prints that update on its own line, to send only when the request wants the create form to ask for the new fields.

A list on an assembly part whose badges slot (`badge-fields`, a RecordList's `badges`) the part's blueprint feeds from a parameter as is, with no override of the part holding it (CRUD's `badges`), can show a new boolean field as a label beside each title. When a field add's new boolean fields include one that parameter's recorded value does not name, the field add leaves the parameter as it is (a label is the author's choice) and adds a place at that slot, `skipped` `badges`, one per such list, whose `update` is the parameter's `assembly.update`: its recorded badges, then `{ field, label }` per unnamed new boolean, labelled by the assembly's `labels` parameter or the field's readable label. A `blocked` part gets none, and the place is left out when the batch removes its instance or assembly or an `assembly.update` of the assembly gives that parameter. The places are read only when the field add has a boolean field.

An `application_write` field add whose entry names a declared enum field adds values to it (`enumWideningOfV1`): the entry has `type` `enum`, `values` holding every declared value and at least one more in display order, the declared `required` and `default` or neither, and optional `colors` by value; under a template owner each declared value keeps the color it shows, declared or by position, unless `colors` names it, a new value takes a free one, and the widened descriptor keeps the field roster's rules (else `invalid-field`). Stored rows stay valid: an enum column is text with no CHECK, and the change is `enum-append` (Data). The owner's update replaces the field's descriptor (an assembly's `fields` parameter, which plans every part again and gives a list a part override holds the new values; a `Collection` instance's fields slot), and in ordinary source an NF `expression.replace` replaces its `values` array literal, keeping its declared colors (a value without one takes its position's, so one inserted before others shifts theirs). Every other template instance whose recorded slots hold the field's values or colors (`collectionEnumValuePlacesV1`: a slot the fill computes from the schema, such as a board's `columnOrder`, an inline edit's input or a list's `colors`, and the enum entry of a create, edit or filter field list) is written as a consumer (`written`), and the update computes those slots again; on a part of another assembly, a slot every plan of the part derives from the schema (one the fill computes, or a `derived` list) is cleared in the part's update, which derives it from the new values (`written`; `skipped` `blocked` where that update refuses), and any other is `skipped` `borrowed`; the owner's parts `follow`. Anything else refuses KST_COLLECTION_FIELD_ADD_REFUSED `enum-values`: a missing or no new value, a changed `required` or `default`, another member (`unique` only as `false`), another field beside it, ordinary source with no values array literal or with colors given, or a template that fixes the values (the message names its `instance.detach`). An instance update computes recorded schema slots again, so one recorded before a source edit of the values saves. An `assembly.update`, an `instance.update` of a `Collection` instance, or one of the part that declares an assembly's collection, that adds enum values refuses KST_COLLECTION_UPDATE_NOT_ADDITIVE `enum-values-held` while another instance holds them (a borrowing assembly's part included, not the updated assembly's), naming the field add; the update's own values take colors by position.

### Batch conflicts

Raised by the `application_write` batch, whose entries are planned in order, each on the candidate the entries before it leave, and saved as one revision. Host callers send the same request (Helm with addresses, the classifier with node handles in `nf-edit` entries), an assembly update's `partFills` and `replan` (the keys of present parts it plans again though their input is unchanged; its entry's `replanned` reports each such part `written`, `removed` or `blocked`) and an instance update's `conflicts: "skip"` (an update that cannot keep the instance's hand edits changes nothing instead of refusing the batch, as a field add's own instance updates do, and its entry's `blocked` gives the refusal; a batch whose updates all change nothing reports `unchanged` without it). The product agent's NF node operations are grouped into `nf-edit` entries before planning (flat form); a conflict names the operations the request sent, a grouped edit by its first operation, with each index in the message, `entries` and the result's `entries` renumbered to the request's. A malformed entry is a closed-input refusal (KST_SOURCE_REQUEST_INVALID `request-shape`, `component` `application_write`, `field` a path under `operations[i]`, and `index`); a malformed `nf-edit` entry keeps the element edit's own closed-input refusal. An entry's own refusal keeps its code and params (KST_TEMPLATE_PREPARATION_FAILED, KST_TEMPLATE_INSTANCE_NOT_FOUND, KST_BLUEPRINT_NOT_FOUND, KST_RECIPE_NOT_FOUND, KST_ASSEMBLY_OVERRIDE_CONFLICT, KST_ASSEMBLY_SHARED_PARAM_SLOT, KST_EDIT_INSIDE_TEMPLATE_INSTANCE, KST_EDIT_SCOPE_AMBIGUOUS, KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE, KST_APPLICATION_REFERENCE_UNRESOLVED, KST_APPEND_TARGET_NOT_UNIQUE and the executor's codes); the result's `entries` names the refused entry by its request index. An `instance.update` that refuses KST_SOURCE_REQUEST_INVALID does not end the reading: each later `instance.update` is read only for its own request (an `append` that finds no node or slot, a defect of its sent fills), against the instance as the entries planned before the refused one leave it and no candidate code (an append to a top-level fill an earlier refused update of that instance sends is not read), and the refusal holds the diagnostics of every entry so refused, each naming its entry in `index`; each message then leads with `operations[i]: `, the first after a line naming every refused operation, and the diagnostics of the first three are kept (`applicationRefusedEntryNamedV1`). A draft with unsaved changes refuses KST_WORKING_DRAFT_PENDING and a draft-only turn KST_DRAFT_TURN_WRITE_REFUSED, both with `tool` `application_write`. Revision `metadata` on a program target refuses KST_SOURCE_REQUEST_INVALID `request-shape` (`component` `application_write`, `field` `metadata`), as `accept_draft` refuses it. Any refusal refuses the whole batch; nothing is saved.

#### KST_BATCH_CONFLICT reasons

- `same-instance`: two entries name one template instance: an update and a removal that removes or detaches it, two removals, or an update with a host repair (`replace`, `upgrade`, `rebind`) and another update; or two `collection.field.add` entries of one collection write an instance, a field add writes one an update changes more than the fills of, two updates change one a field add writes, or one field add's owner write updates one another writes the lists of, which the message names. An `instance.update` that changes only the fills or `override` of an instance a field add writes, and is the batch's only update of it, merges with it instead (Classifier collection field edits). Two `instance.update` entries of one instance are no conflict: each later one applies on top of the one before, as a later write would. The first is planned on the basis instance, and each later one on the record the one before writes (its fills, its overrides, the settings a page's lists are released from, and the list an `append` adds to); its step replaces that one's, so the batch updates the instance once from the basis, the entries before it applying again with that step in place. A refusal names the entry whose plan refuses and refuses the batch; a diverged instance merges its hand edits, and each entry reports its own outcome and `merged`.
- `same-assembly`: two entries name one assembly, in the same combinations, but a field add's owner write of an assembly whose part another field add writes plans that part again instead where it can (Classifier collection field edits). An `assembly.update` that changes only other `params` (and `resolutions`) of the assembly a field add's owner write updates merges with that write instead (Classifier collection field edits).
- `entry-order`: the `application_write` entries name collections by name in an order no move fixes (Authoring surface: Application writes): a cycle, each entry naming a collection another creates, which the message walks, giving a rewrite that saves where one applies; or a move that would change which entry a `{ref: n}` names, which the message names with the order and renumbered references that save. `entries` names the entries of the cycle, or the reference's entry and the entry it names.
- `same-element`: two `nf-edit` entries edit one node, their first operation's target (an element, or a value), by module, node id and occurrence; a `jsx.move`'s destination is no key. For the product agent's flat operations this is a `jsx.remove`, `jsx.move` or `expression.replace` of a node beside another operation on it, since its element operations on one element are grouped into one edit. The message is form-neutral: an element's property and text operations make one edit, a remove, move or value replacement of a node is its own, and one of them is saved in a later write.
- `assembly-part`: one entry updates an assembly and another updates a template instance that is a part of it, in either order; the message tells the author to change the part in a later write or leave one entry out, since the product agent's tool refuses `partFills` (a host caller gives the part's fills as `partFills.<part>` of the assembly entry).
- `part-placement`: a create, or an assembly entry for a part it creates, is placed into code of a template instance that another entry updates, in either order: the placement names a member of that instance, or of a part of an assembly the other entry updates, as its parent, sibling, anchor or parent route's component. The other entry's update rewrites the instance from the accepted source and seals it, so the part's mount would be lost or sealed into the instance.
- `element-replaced`: an `nf-edit` entry's target lies inside an element another entry removes, an expression another entry replaces, or an attribute value or the children another entry's element operation sets (checked before planning, so the refusal is the same whichever of the two entries comes first), or has no place in the set's result because another entry replaced it. The message names the entry that took the node and says what it does; an entry that only edits an element around the node is named only when no entry removes, replaces or moves it away. A `jsx.move` whose destination parent or sibling another entry replaced is refused the same way, and its message says so. One case depends on order: an `instance.update` or `assembly.update` entry rewrites the reference to the instance it updates; a `jsx.move` placed beside that reference (its sibling) refuses when the update comes first, and applies when the move comes first, since the reference then keeps its place.
- `element-moved`: an `nf-edit` entry's element lies in an element another entry's `jsx.move` takes to another module (the executor refuses the later handle KST_SOURCE_OPERATION_INAPPLICABLE `moved`); a move within one module keeps it.
- `move-destination`: a `jsx.move` entry's destination parent or sibling is, or lies inside, an element another entry removes or moves or an expression another entry replaces, in either order; applied in one order the moved element would leave with it.
- `nav-update`: another entry updates a clean navigation instance, or its assembly, that a removal drops a menu item from or a created page adds its menu item to. The removal or the create writes that one update itself; give the item change in the other entry's update, or leave one of them out.
- `removed-target`: in either order, an entry places into, edits or tags code a removal removes: a node inside a removed place, a removed declaration or collection, a removed assembly, a navigation instance a removal removes while another entry drops or adds its menu item, an assembly part placed into a removed instance, a tag on a declaration a removal removes or takes to another module, or a tag on a module the removal leaves empty and removes. Applied as written, the other entry would report `changed` and its change would be lost.
- `removed-target` also covers code in an `area.delete`'s computed deletion set.
- `deleted-area`: an earlier entry names the area a later `area.delete` deletes, as its `area` (a create's, a tag's, a move's or a dissolve's), as a record's `parent`, or as an `area.create`'s or `area.update`'s `slug`, or tags, untags or moves a node or module whose tag names it.
- `app-settings`: two entries are `app.update`, or another entry edits `src/app-config.ts` while the batch's `app.update` changes its text settings, other than by an area tag, a new declaration or an import, which compose with the replaced `app` declaration; checked when the batch is planned.

`same-instance`, `same-assembly`, `same-element`, `assembly-part`, `move-destination` and the first case of `element-replaced` are checked before any entry is planned, `part-placement` when its create or assembly entry is planned, `nav-update` and `removed-target` when the removal or create that implies them is planned, against every other entry, and the other `element-replaced` and `element-moved` cases when the element entry is planned after the other one, or else after the NF executor applied the batch. A removed element is not looked up in the result. An element entry inside a template instance that another entry updates is not this refusal: its own guard refuses it first (KST_EDIT_INSIDE_TEMPLATE_INSTANCE). Params `{reason,entries,id?,path?,part?,instance?,area?,keys?}`: the reason; the indexes of the entries at fault as submitted, ascending, two of them except on `element-replaced` and `element-moved`, which name the one element entry; the instance or assembly id on `same-instance`, `same-assembly`, `assembly-part` and `part-placement` (there the placing assembly); the module on `same-element` and `move-destination` (there the module of the removed, moved or replaced node); and the part key and an instance id on `assembly-part` (the part and its instance) and `part-placement` (the placed part and the instance it is placed into); on `nav-update` the navigation instance in `instance`; on `removed-target` the removed instance or assembly in `id` and the module in `path`, with `part` for a placed assembly part, and none of them for a tag on a declaration a removal removes or moves; on `deleted-area` the slug in `area`. In an `application_write` batch with a `recipe.expand`, `entries` are request indexes and `keys` (when an entry was written by a recipe) gives each one's recipe key, `null` for an entry of the request.

### Page source observation and page context

Raised for runtime tracking and page context, a message's or an app request's observation (contracts `@karst/atlas` `page-observation.ts`, `page-context.ts`, `ssr-observation-evidence.ts`). A page resolves a rendered node to the authored occurrence and component uses that produced it, in an exact basis: the running project release (for a server-rendered row, also the promotion cursor it was rendered at), or one program mount's activation and record, which the host resolves to the program, revision and source id. A message or an observation carries one page-context snapshot; the host validates it once on receipt, before routing to Pi or the classifier, and again before a write or a resumed target choice. KST_PAGE_CONTEXT_ROWS_STALE, KST_PAGE_CONTEXT_TRUNCATED and KST_RUNTIME_TRACKING_OFF are notices: the request continues with the page evidence that remains, and with none it uses named-page and project-wide source candidates. KST_PAGE_CONTEXT_TRUNCATED names the snapshot's markers that cut rows; a cut text (`text-bound`), a table or list cut at its 30 lines (`rows-bound`) or an observation's cut targets (`targets-bound`) keep every row and raise no notice. KST_ERROR_BOUNDARY_CAUGHT is a notice too, one per error an app's own error boundary on the page caught and still shows its fallback for ([Classifier: Page context](classifier.md#page-context)): the app works as written, but the model is told the route, the component that threw, the one whose boundary caught it and the message, so a page that shows only its fallback is not taken for success. No code grants a write; page evidence only selects among source targets the existing edit paths already allow. KST_PAGE_SNAPSHOT_UNAVAILABLE is an unknown snapshot id read by Pi's page-context tool, KST_PAGE_CONTEXT_NOT_RECORDED a page context not recorded with its conversation, KST_SSR_EVIDENCE_MALFORMED malformed server-rendered evidence, and KST_RESERVED_ATTRIBUTE an authored reserved evidence attribute.

### Packages from the lockfile

Raised by the lockfile model of `@karst/dependencies`. The model reads the root `package.json` and
the project's one lockfile (`package-lock.json` v3 or `pnpm-lock.yaml` v9) from their bytes and
reads nothing under `node_modules`. The emitters are `parseProjectManifest`, `parseLockfile`,
`checkReleasePackages` and `checkBareImport`, called from start, publish, admission and the
dependency transaction.

### Installed packages in the browser

Raised by the library extension of `@karst/client-compiler` when an authored import names a
project package whose build cannot load beside the library partition. The extension builds a
project's direct dependencies, other than release packages, with esbuild over the Karst resolver:
browser import conditions, CommonJS loaded behind an ES module facade with the names Node derives,
`process.env.NODE_ENV` defined as `"production"` and `global` as `globalThis`. A specifier the build
excludes is refused when a revision imports it.

### Dependency install and dependency files

Raised by `@karst/project-service`. Every dependency change, whether asked for (`dependency_add`,
`dependency_remove`, `dependency_update`), observed in `package.json`, the lockfile or
`.karst/vendor/`, or restored with a checkpoint, runs through the dependency transaction: the
candidate files are installed with the project's manager with strict script policy off (the lockfile
as it is when it satisfies the manifest, otherwise updated in place, keeping the locks of unrelated
packages), then the accepted source is built and type-checked under the new packages (admission). A
file that changed under the install, including a lockfile the install updated, is checked and
installed again; the dependency identity names the bytes the last install left. The service keeps
running; it is not closed and reopened. While a historical view is selected, a change is held as
KST_HISTORY_STATE_CONFLICT `historical-mode` before its install. A held diagnostic is reported by `karst inspect` and
as a `dependency-change` activity event; the running dependency state keeps serving. The same refused
file bytes are not installed again until they change, except that a held `install-failed`,
`files-changed` or `historical-mode` is retried by the periodic audit and when a manager writes
`node_modules/.modules.yaml` or `node_modules/.package-lock.json`.

### Dependency transaction

Raised by `@karst/project-service` by the dependency transaction behind `dependency_add`, `dependency_remove` and `dependency_update` and by observed and restored dependency changes.

### URL imports

Raised for authored `http:`/`https:` imports. Normalization checks each static import and constant dynamic `import()` ([Dialect](dialect.md#modules-and-imports)). Locally, a change refused with KST_URL_IMPORT_NOT_VENDORED vendors every URL of the change the lock lacks, in one dependency change with origin `vendor`, before the refusal settles. An agent's change then settles `stale` with KST_URL_IMPORTS_NOW_VENDORED in place of the KST_URL_IMPORT_NOT_VENDORED rows, and submitting it again on the new basis admits the URLs; a saved edit in the project folder is assessed again by itself.

### Live Helm and catalog edits

Raised by `karst-source start --watch` in a source checkout. The supervisor prints KST_SWAP_BUILD_FAILED and KST_RESTART_STARTED on its standard error; the project service returns KST_SWAP_ADOPTION_REFUSED from a swap whose cause the build can fix, and the
system-fault KST_SWAP_ADOPTION_FAILED from one whose cause is Karst's. A refused swap or failed build keeps the serving libraries; the next change is classified again.

### Helm project settings

Raised by the project service's configuration route (`POST /__karst/configuration/commands`), which Helm's Configuration section uses to edit `karst.config.json`. An invalid edit refuses with KST_CONFIGURATION_INVALID (or KST_UNKNOWN_AGENT_CONFIGURATION) instead.

### Browser configuration

Raised by the same route on the browser runtime, for every `set` and `replace` before the file is read. A browser project's configuration comes from the image's template or the harness's `workspaceFiles` override ([Browser runtime](browser-runtime.md#rules)).

### Helm project restart and reset

Raised by the project service's lifecycle routes (`POST /__karst/project/restart` and `POST /__karst/project/reset`), which `karst start` installs, and by `karst start` itself for a reset that did not complete. A refused request changes nothing; the service keeps running. Reset also refuses KST_RESET_AUTH_CONFIGURATION_UNREADABLE ([End-user identity and auth](#end-user-identity-and-auth)) before it closes the service or deletes anything.

### Application projection areas

Reported by the application projection, not raised: an area problem never refuses a save or a read. `application_read` lists them in an overview's `areaDiagnostics` and repeats those naming a node in its detail; an `application_write` result lists the post-write ones naming a touched node or area. Their shape is `{code, reason, nodes, paths?, repair}`, without `fault` or `message`.

### Public batch

Raised by `application_write` as the public batch. A batch saves as one revision or is refused whole; each refusal names its entry in `repair.params.index`.

`area.delete` of a slug the basis does not name refuses KST_SOURCE_TARGET_NOT_FOUND `missing-target`. One of the area's records that is malformed, invalid or duplicated, or a tag site naming the slug that also names another area or holds an invalid `@area` line, refuses KST_SOURCE_OPERATION_INAPPLICABLE `target`. Otherwise it refuses at planning with one KST_AREA_DELETE_REFUSED per reason, each listing its nodes (an explicit member that is an entry point, a statement of the routes table or the selected client entry, also refuses KST_AREA_DELETE_REFUSED), and KST_REMOVAL_LEAVES_DEPENDENTS `file-page` for a hand-written page file's default export or HTTP route handler it would delete, which no operation removes. The area's instances and assemblies go through one removal run, so removal's own refusals (KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE, KST_REMOVED_MEMBER_STILL_REFERENCED, KST_COLLECTION_UPDATE_NOT_ADDITIVE, KST_REMOVAL_LEAVES_DEPENDENTS, KST_ASSEMBLY_RECORD_MISSING) apply to that run. With `collections: "remove"`, kept hand-written code that reads, writes or relates to a removed collection is a KST_AREA_DELETE_REFUSED `used` hit, and generated code that does refuses KST_REMOVED_MEMBER_STILL_REFERENCED, also when a recipe or an update put it into a generated host (a section appended to another area's record page, a join field in another area's `Collection` fill). KST_REMOVED_MEMBER_STILL_REFERENCED's `updates` names each such owner's update, which the caller may send earlier in the same batch. A nav item linking a deleted route goes with it, as removal does. A program refuses `area.delete` KST_SOURCE_REQUEST_INVALID `unsupported-operation`.

### Area recipes

KST_RECIPE_PARAM_INVALID is raised where a library recipe expands: `template_read {recipe}` with params, and the `recipe.expand` entry of `application_write`, against the application projection at the basis. A left-out optional `instance` parameter takes the one instance that can fill it, a saved holder or, for a `pageRefParams` RecordDetail parameter, the record page an earlier entry of the write creates; several refuse as `missing`, each named in `candidates`. When a `collection({fromArea})` parameter names a collection a later entry of the write creates (in an `application_write` only where that entry cannot run first, Authoring surface: Application writes), the message ends saying to move that entry before the recipe (and to renumber an `instance` parameter's reference to it). A RecordDetail `instance` parameter refused `unknown-instance` or `holds` while saved instances hold a RecordDetail of its collection (its `candidates`) ends saying to set it to that id, the saved record page (one of them, when several), with a Check. Otherwise, when a RecordDetail `instance` parameter's collection parameter names no collection, or no instance holds a RecordDetail of it, the message adds the order (`recipeTargetOrder`): set the parameter to `{ref: n}` of the earlier entry of the write that creates that collection's record page, or else put a CRUD `assembly.create` of it before the recipe in the same write and name that, leaving out each `component` parameter no component could fill. A `collection({fromArea})` parameter `{ref: n, part}` naming entry n that creates a collection says the parameter takes the entry itself and prints `{ref: n}` (as a CRUD create's part it is read so, `part-collection`); `which creates no collection` is said only of an entry that creates none. A parameter that takes no reference (`pageRefParams`: Comments' `hostDetail`, whose thread reads the collection the recipe creates) refuses one as `unknown-instance` and keeps the two-write order: the CRUD alone, then the recipe again with that assembly's record part id. A `collection({fromArea})` parameter refused `unknown-collection` that no `instance` parameter reads (ManyToMany's sides) adds, when a candidate has the same singular (`recipes` for `recipe`), to set it to that saved collection; else the CRUD `assembly.create` of each such collection, with a `name` field to replace by its own fields, to put before the recipe in the same write, with a Check. A refused optional `component` parameter that no component can fill adds that it may be left out (a routed one then drops "choose another component"), unless that order already resends the recipe without it.
A fields entry named like a field a `withField` appends is that field's spec when it has the field's type, a relationship's target, and no member the field lacks: it leaves the list, and its `required` and `unique` set the toggle of the field's `when(toggle, true)` for that member; given beside an explicit toggle that differs, the fields parameter refuses as `kind`. Any other entry of that name refuses as `kind`. When a `withField` relationship's name parameter equals, ignoring case, the value of an `area` parameter or of a `collection` parameter without `fromArea`, and the fields parameter holds one relationship to the same collection, that field is the link (its name and `required`): the save stands with KST_RECIPE_LINK_FROM_FIELDS, naming the entry, the field and the unused value. Several such fields, or one named like its stored key, refuse as `kind`: one is named with the name to give the link instead and its stored key (one ending in Id without the Id, as a collection field refusal of that name suggests, and no name when that refusal suggests none), several are not named. Any other name expands beside such a field as a second link. A `collection({fromArea})` parameter's `{ref: n}` names the collection that entry n of the write names (a `collection.create`, or a `CRUD` `assembly.create`); one naming a later entry or any other entry refuses as `unknown-collection`. KST_APPEND_TARGET_NOT_UNIQUE is raised by an `append` on an `instance.update` or `assembly.update` entry of `application_write`. An `append` names a template, a slot and new children; it is planned as the change it stands for, so its children are checked like any fill of that slot. An append of `items` adds literal rows to a literal slot recorded as an array (AppShellNav `items`, as the host's page links do) or to an unfilled aggregate list (RecordDetail `aggregateFields`, RecordList `aggregateColumns`), refusing `slot` for any other; an unfilled slot that shows its default says to give the whole list in fills.

### Agent bash protocol

Raised by the `bash` tool, with or without `dryRun` (authoring surface, `bash` protocol). KST_BASH_LIMIT_EXCEEDED is an interpreter execution limit (just-bash `hardened` profile,
including its 10 MiB output ceiling); KST_BASH_WROTE_NON_UTF8 is a `/project` write that is not valid UTF-8 after
an exit-0 script. Both submit nothing and list the changed paths in `discardedPaths`. A draft that
moved between the script's observation and its submit refuses KST_SOURCE_TARGET_STALE `draft-moved`, whose params
are only `{reason}`; the `bash` result row carries `discardedPaths` beside the refused `edit`.

### Visual editor

Raised by Helm's projection write route (`POST /__karst/application/write`). KST_HELM_EDIT_DURING_AGENT_TURN is the
agent edit lock: a new write saves nothing while a service conversation's turn or generation run
holds the agent writer; a `requestId` that already has an outcome returns it. A terminal attachment
does not lock. The browser history status names the lock as `agentEditing`. KST_APP_STYLESHEET_NOT_UNIQUE is Helm's app
stylesheet routes finding no single app stylesheet (`reason`: `none`, `several`, or a write naming
another `path`); nothing is saved.

### Project source-target faults

Raised by the source target (`project-source-target.ts`, `source-target-authoring.ts`) when
preparing, recovering or committing a change fails for a host reason. A preparation or accepted
inspection that is still cold-required after one accepted-basis recovery names its cold
reason in the message and in `repair.params.reason` (for example
`incremental-resolution-proof-missing`); a thrown value that is not an error carries
`target-authoring`; every other fault carries `project-target-authoring`. Nothing is saved.

### Router action pending flags

Raised by preparation beside the Router action census (`native-router-action-pending-flag.ts`,
run from `projectExecutableProjectionV1`) as a user-fault refusal. An unexported `createSignal`
setter called as `setter(true);` in the same tick as an imperative Router action call, with
`setter(false);` running after the call on every normal path in that function and no other
reference to the setter, refuses with repair `use-create-optimistic`: declare the flag with
`createOptimistic`. The call may also be a same-module helper's parameter call when every call of
the helper passes an inline callback that calls the action in its first tick; the message then
names the helper. The rule and its scope are
[Preparation & admission](preparation-and-admission.md#compile-witness-and-action-transfers)'s.

### Preview answers at the save

A note, never a refusal, on a streamed `application_write`, `source_edit` or `apply_patch` result
(`source-target-authoring.ts`). `applied` on a `saved` result: the save carried the person's
preview answers (a consent covering every subject of its reasons, the misfit choices and rename
answers it applied) and asked nothing again. `declined` on a `confirmation-required` result: the
person declined, during the call's preview, a subject the save still has (any, when the save cannot
name its own); a relayed confirmation does not override it. The note names at most 8 subject labels and their full `count`.

### Read line prefix in a source edit

Raised by the source-target tool surface (`source-target-tools.ts`) in place of a KST_PATCH_HUNK_MATCH_FAILED hunk or KST_REPLACEMENT_MATCH_COUNT_MISMATCH replacement that matched nothing when its first line starts with the exact line prefix `source_read` serves (the number, then a tab) and its text, with each line's prefix removed, occurs in the draft it was matched against. Any other mismatch keeps its KST_PATCH_HUNK_MATCH_FAILED or KST_REPLACEMENT_MATCH_COUNT_MISMATCH. Repair `strip-read-line-prefix` names the file, the copied prefix and the hunk or replacement. Nothing changes and the prefix is never stripped.

### Tool group not granted

Raised by the Pi extension's `load_tools` before Pi validates the arguments, when `groups` names a
group outside the conversation's grant: a group with no granted member, or a name that is no group.
Nothing loads. Repair `load-granted-tool-group` names the refused groups and the granted ones. Any
other malformed argument refuses KST_SOURCE_REQUEST_INVALID.

### Link to a path no route serves

Reported, never raised: `settle` (`source-target-authoring.ts`) adds the rows to the `diagnostics` of a saved project result of every write tool that settles there (`source_edit`, `apply_patch`, `bash`, `accept_draft`, `application_write`, the catalog writes); the save stands, and a recovered result repeats them. `unserved-links.ts` computes them from the saved snapshot and the basis: the last saved revision it holds, or the basis snapshot the call read; it reads no snapshot itself. Without a held basis, only modules whose text differs from the last saved revision are checked, and with none held there are no rows. A failed check counts `project-service.source-target.unserved-links-failed` and the save stands. Program targets get none.

- **Links.** Read from the saved revision's NF (the snapshot's `norm`, which
  the gate prepared), once per module file; the check parses nothing. A link is the `href` of an
  intrinsic `<a>` or of an `AppNav` item, or the first argument of a call (`name(…)` or
  `name?.(…)`) of a `const` that `useNavigate()` initializes, each a string literal written in
  place (through `as` and `!`), names resolved through the module's scopes, or a template literal
  there that starts with text: its text before the first substitution is the link's start
  (`` `/authors/${slug}` `` starts `/authors/`). A link is located at its literal. A plain attribute string (`href="…"`) reads as JSX decodes it, so `href="/a&amp;b"` is `/a&b`. Only a
  root-relative value is checked, on its path part.
- **Served.** The Router's match of the path (`matchRoutePageV1`) over the rows of
  `sourceRouteTableV1`: of each module, its first module-level `createRouter` table, read from the
  native route facts; under file pages, the page structure with each page's `route` configuration.
  Without a Router (no `createRouter`, `@solidjs/router/fs` or namespace Router import, no file
  pages) the entry renders under a generated root, and only `/` counts as served for the note; the
  message says the entry renders on every path. A template link whose start ends in its path
  is served when some page's pattern (`routePagePatternsV1`) matches a path with that start, the
  substitution counting as possibly empty, so `/authors/` is served by `/authors/:slug`,
  `/authors/featured` or `/authors`. When no pattern does, it is `unserved`: the message says "a
  path that starts with" and the params carry `prefix: true`. A start whose query or hash began names one path.
- **Pageless.** Under file pages, a path (or a template's start) no page or `public/` file serves that only
  route-directory modules with no default export and no HTTP method export or re-export match is no page: the note names the module the
  Router's match of the module table picks (for a start, the first whose pattern admits it), as `pageless`, and
  prints the default-export component to give it, then a Check. The module's statements are read only for a link it
  matches. In hand-written.recipe-box.1 (run `20261127T181832856Z-08d49a`, frame 2498) a save added
  `src/routes/recipes/[id].tsx` holding only imports, and the note for `` `/recipes/${id}` `` went silent.
- **Silent.** On the match (`incomplete`): a row without a literal path, or with a spread or
  computed key, which may set its `path` or `children`, is a gap with the rows under it; a row with
  a `matchFilters` key filters; a module's second `createRouter` table, and one built inside a
  function, is a top-level gap. A namespace import of the Router; a `createRouter` read other than as a call with object-literal options, or options
  setting `base`, `transformUrl` or `history` as a property or method; a Router whose table reads
  as empty, a reserved host path, a path a module under the route directory that may hold an HTTP entry and whose
  pattern matches the whole path, or a `public/` file, could answer, and a hash-only, query-only, relative or external value. For a template's start:
  any gap in the table, and a reserved host path, an HTTP entry or a `public/` file that a path
  with that start could reach.
- **Reported.** Each link of a module the save added or changed that no route serves or that is pageless; and, when
  route rows, Router use, route-directory modules or `public/` files changed, each link of an
  unchanged module that a page served at the basis and none serves now, or that is pageless now and was not for the
  same module at the basis or names a module the save changed. A change to a route-directory module an answer read
  for a page or an HTTP entry (`consulted`, kept across revisions) counts as a change the answer depends on. A link already dead in an
  unchanged module is not reported again. Rows are sorted by file, line and column, at most 8,
  each carrying `file`, `line` and `col` (one-based, UTF-16) and the total `count`. The position
  is the value's, except for a plain JSX attribute string (`<a href="/x">`), whose value
  normalization keeps no position: there it is the `href` attribute name's.

### Created component nothing renders

Reported, never raised: `settle` adds KST_INSTANCE_UNRENDERED to a saved `application_write` result
once per entry with `unrendered: true` (an `existing-module` `instance.create` whose component no
JSX in its module uses). `unrendered-notice.ts` reads the entry and the saved modules' NF: the
instance's marker record and the module's default-exported component. With that component the
message prints one write, `instance.remove` of the instance then `instance.create` of its template,
name and recorded fills (children named by template, no version pins) with a `jsx` placement
`last` inside it; without one it prints the same write with `<module>` and `<Component>` in the
placement to fill in. A failed check counts `project-service.source-target.unrendered-failed`.

### Link collection no page lists

Reported, never raised: `settle` adds KST_LINK_COLLECTION_UNLISTED to a saved `application_write` result once per
collection a `collection.create` entry made with two or more relationships when no assembly part of the write holds
or borrows it (`applicationLinkCollectionNoticesV1`, from the saved modules' declarations). The message names the
entry and, if each record pairs one record of each side of its first two relationships, prints the ManyToMany
`recipe.expand` over them, its other fields its own (with `required` when neither optional nor defaulted) and titled
by `title` when that is one of them of a title kind, else by the first such field; with none, no note. Sent in a later
write, its CRUD borrows the collection and appends a list of the links to each side's record page. Otherwise the
message says to list the records with a CRUD `assembly.create` of the collection.

Reported, never raised: `settle` adds KST_BORROWED_COLLECTION_TITLE_KEPT to a saved `application_write` result once per
collection an `assembly.create` borrows whose declared title is not the value of the parameter its blueprint's
collection part fills `title` from (a CRUD's `titleField`) (`applicationBorrowedTitleNoticesV1`, from the saved
modules). The borrowed collection keeps its title; a `collection.create` takes the `titleField` of the first later
`assembly.create` of its write that borrows it, so that pair gets no note. The message names the entry, the assembly and
what links to the records show, then the write that titles it: for another assembly's part, the `assembly.update` of
that assembly's title parameter (a source edit would diverge the part); for a `collection.create`'s `Collection`
instance, the `instance.update` of its `title` slot; else the source_edit that sets `title` in the options of its
`collection()`.

### An update's child list removed recorded children

Reported, never raised: `settle` adds KST_TEMPLATE_CHILDREN_REMOVED to a saved `application_write` result once per
child-list slot whose sent list in an `instance.update`'s `fills` left out children the slot held (by key, in a node that
keeps its recorded key and template), which the update removed (`updatedFillsV1`, `catalog-instance.ts`; the entry's
`removedChildren`). A left-out child the updated fills still hold under its key, as one moved from `rowActions` to
`rowButtons` is, is not removed and is not named. `removed-children-notice.ts` names the removed keys and templates and prints the `append` that adds
them back after the slot's current children, each with its recorded fills (children named by template, no version
pins), to send unless the user asked to remove them, with a new child placed after them, and an `app_observe` check.

### A cards list hides a column header the write sent

Reported, never raised: `settle` adds KST_RECORD_LIST_CARD_HEADER_HIDDEN to a saved `application_write` result once per
RecordList (the instance's own, or a child at any slot) whose `columns` an `instance.create`'s or `instance.update`'s
`fills` sent, or an `instance.update` appended to, whose recorded `presentation` after the write is `cards`, and
whose columns name a field the card shows another way, so the card leaves out that column's line and header
(`record-cards.tsx`): the `detailField` (under the title), a `badges` field (its label) or a `groupField` that is not
a date (the group heading; its type read from the collection's declaration in the project's modules, and a group whose declaration is not found counts as a date). The `titleField`'s
column (the card's heading), a date `groupField`'s column and a table get none. The planner reads the instance's record
in the modules the batch changed (`cardHiddenHeadersV1`, the entry's `cardHeaders`); `card-headers-notice.ts` names
every hidden header, prints the `instance.update` that sets `presentation` to `table` and, when a hidden field is the
`detailField` or a badge's, the one that keeps the cards and removes it from `detailField` or `badges` (a nested child
kept by key, `instanceSlotOnlyV1`), and ends with an `app_observe` check. A group's header has only the table write.
The printed writes carry `override` when the update did or the instance is an assembly part (a shared parameter may
feed the slot); a part's cards write leaves its `detailField`, which the blueprint may fill, so a part's hidden detail
header has only the table write. Repair `show-card-header`, params `{id,address,headers,table,lines?}`.

### A write left removed fields out of recorded lists

Reported, never raised: `settle` adds KST_TEMPLATE_STALE_FIELDS_DROPPED to a saved `application_write` result once per
entry and collection whose update left out recorded entries naming fields the collection's declaration no longer
holds, as after a `source_edit` removed them ([catalog](catalog.md#assemblies)): an assembly's recorded parameters it did
not give (`params.fields`, `params.createFields`, `params.labels`) and the field lists of an instance's fills it kept
(`askFields`, `actions[0]/fields`, `list/rowActions[0]/fields`; the entry's `stale`). `stale-fields-notice.ts` names
the collection, the fields and each list, says the pages no longer show the fields and the database keeps their
stored values, and, since a removed field may have been renamed, to add the new name to each list that should show
it. Repair `check-dropped-fields`, params `{lists}`, each `{id,collection,address,fields,entries}`: `entries` holds
the dropped entries as recorded, authored labels and headers included, for a rename to restore.

### A write put back fields a source edit removed

Reported, never raised: `settle` adds KST_TEMPLATE_REMOVED_FIELDS_RESTORED (`restoredFieldsNoticesV1`,
`stale-fields-notice.ts`) to a saved `application_write` result once per entry and collection whose
`collection.field.add` put back into a hand-edited declaration fields a `source_edit` had removed
([catalog](catalog.md#assemblies); the entry's `restored`). The message names the collection and the fields and says
the declaration holds them as the write gives them and the other hand edits stay. Repair `check-restored-fields`,
params `{restored}`, each `{id,collection,fields}`. An `assembly.update` whose `fields` list such a field refuses
KST_BLUEPRINT_PARAM_INVALID `removed-field` instead, printing the update without it and the field add that puts it
back (for a required field without a default, the message says to give it a `default` or `required: false` first; a create-stamped date given `required` or a `default` is put back without them, after the line `<field> has stampWhen "create": Karst sets it when each record is created, so it takes no required and no default.`). In default.plant-stock.1 (sweep7) a field add of the removed `potSize` refused KST_TEMPLATE_INSTANCE_DIVERGED
`removed-changed` (BACKLOG #6487).

### Home page still the starter's placeholder

Reported, never raised: `settle` (`source-target-authoring.ts`) adds KST_HOME_PAGE_STILL_PLACEHOLDER to a saved project
`application_write` result when a changed create of the write (a template, a blueprint part or a recipe's entry) made
a page file at a static URL other than `/`, and `/`'s page file still holds exactly the text of a placeholder of the
recorded starter, the file a page fill at `/` replaces ([catalog](catalog.md#filling)).
`home-placeholder-notice.ts` reads only the write's entry results, the saved snapshot's file-page structure and that
file's text; it parses nothing. Only
the empty starter has a placeholder, under file pages: a `createRouter` starter, a project that records no starter, a
draft and a refusal get none. A failed check counts `project-service.source-target.home-placeholder-failed`.

The message leads with the move of the page that shows what the request's home page shows: send the printed write for
that page, one only, since `/` holds one page, and to skip a page whose URL the request gives, since the move ends
that URL and the notice cannot read the request (`homeChoiceLinesV1` lead `match` with `guard`; the continuation, which
leaves out the pages the request names, and lead `move` print no such clause). Per assembly page it prints one
`assembly.update` with `changes.placements.<part>` `{kind: "route", routePath: "/"}`, which moves that part's page in
place of the placeholder and keeps the assembly, its instance ids, overrides and other pages
([catalog](catalog.md#assemblies)); the message says the page's old path then stops serving. Only when none of those
pages shows it, or each that does has a URL the request gives, does the request's home page get written by hand,
which keeps every URL: the message prints the one
`source_edit` `write` of `/`'s file with a `<main>…</main>` body to fill and a link to one of the new pages as the
example (`homeWriteV1`). A page no assembly holds gets no printed write; with none printed the message names only that
`source_edit`. The Check asks that every page the request needs be reachable by links starting at `/` when a move is
printed, else that `/` links them. The message renders from the repair params alone (`homePlaceholderMessageV1`),
so the [home-page continuation](helm.md#automatic-continuation) renders it again without the moves of pages whose
paths the person's messages contain, saying each such path keeps its URL, and, when they contain no page path, naming
the page to move (lead `move`): the list page of the records the request names first.

### Save left `/` with no page

Reported, never raised: `settle` (`source-target-authoring.ts`) adds KST_HOME_PAGE_REMOVED to a saved project write's
result when a page served `/` at the save's basis and none serves it at the saved revision, `/`'s page file left
without a default export (pageless) included, as the link check reads both (`UnservedLinksV1.check`, `unserved-links.ts`: the Router table or file pages decide; a public file other than
`public/index.html` does not make `/` uncertain). Without a known basis, or with either answer uncertain, there is no
note. The notice comes first and replaces the KST_LINK_PATH_UNROUTED notes for links to `/` that the same removal
made. `home-removed-notice.ts` reads the saved revision's assembly records and file-page structure. Its message
orders the choices as the [placeholder notice](#home-page-still-the-starters-placeholder) does, from the same code
(`homeChoiceLinesV1`): first the printed write for the page that shows what the request's home page shows; only when
none of them shows it, a page added at `/` that keeps every URL: under file pages the `source_edit` `write` of
`<route directory>/index.tsx` (`homeWriteV1`), or, when the saved revision still has that file (a dropped default
export, or other code a part turned off left there; param `exists`), a `replace` of it that keeps its other code and
adds the default export, read first; otherwise a `route.create` whose component shows what the request's home
page shows and links the other pages it needs. Per `present` route part at a URL without parameters it
prints one `assembly.update` with `changes.placements.<part>` `{kind: "route", routePath: "/"}`, and says the page's
old path then stops serving. A failed check counts `project-service.source-target.home-removed-failed`.
`rendered` still lists `/` as the pages reported it (the shell, no failure): a page's render report does not say that
the Router rendered its not-found page.

### Save removed a record route

Reported, never raised: `settle` adds KST_RECORD_ROUTE_REMOVED to a saved project write's result for each collection
whose record route (a route whose `info.record` names it) the basis image served and the saved image does not, while a
list route (`info.list`) of it remains. The save compares the record and list routes both images carry
(`removedRecordRoutesV1`, `record-route-removed-notice.ts`, through `clientRootNativeRowsV1`, the rows a revision
manifest and a preview deliver, read once per native data array), before its commit; equal native data bytes, or a
basis with no record route, compare nothing, and the saved image's rows it reads are the ones its delivery reads.
`recordHref` of that collection then returns undefined and the lists' titles stop linking; a hand rewrite of a record
page that drops its `route` export is the usual cause, which KST_ASSEMBLY_PART_REMOVED alone does not name. A route
whose assembly part the write turned off or whose assembly it removed (`routePartsOffV1`: present with a route
placement in the basis's assembly records, `off` or gone in the saved ones) gets none: only `assembly.update` and
`assembly.remove` do that, and they remove the page and the links on purpose. Any other write that drops the route is
noted, an `application_write` too (an `instance.remove` of a record page no part holds). The basis snapshot is the one
the call read (`readSnapshots`), else read again; a failed read adds none.
The message names the page file that served the route in the basis (file pages; else the route's URL), the list
pages, and the repair when that page should still show one record: put back
`export const route = { info: { record: "<collection>" } };` in the file, or recreate it with that export when the
write deleted it, or `info: { record: "<collection>" }` on the route. Params `{collection, route, file?, lists}`.

### App stylesheet notes

Reported, never raised: `settle` adds these to a saved project write's result from the basis snapshot the call read
and the saved one (`app-stylesheet-notes.ts`); without the basis's there are none, and for the first two only `.css`
files the save changed or removed are read. The app stylesheet is a `.css` file importing `karst/catalog/theme.css`.

- KST_STYLESHEET_RULES `{path, rules, colors}`: the rules the save added to an app stylesheet declare raw colors
  (`stylesheet-rules.ts`, `@karst/style-engine`). A counted rule's selector names a class, an id or an element; rules
  in `@theme`, `@keyframes`, `@utility`, `@font-face` and `@property`, the theme scopes app.update writes, a rule of
  only custom properties whose selector lists `.dark` and theme scopes only (`.dark`, `:root, .dark`) and
  app.update's heading-font rule in `@layer base` are not counted. Every rule nested in a counted rule counts, and
  declarations directly in an at-rule nested in a rule count as that rule's. A rule is added when its enclosing
  at-rules and selectors and its selector occur more often than in the basis's sheet, so a changed declaration adds
  none. Raw colors, with strings and `url()` blanked: each hex color, and each `rgb()`, `hsl()`, `hwb()`, `lab()`,
  `lch()`, `oklab()` or `oklch()` whose arguments hold no `var()` (a nested `calc()` may), so a relative color from a
  variable is none; named colors are not counted. Added rules without one give no note. It reads the CSS graph the
  save's style preparation parsed (`parseCssGraph` keeps its result for the same path and text).
- KST_APP_THEME_DROPPED `{path, dropped}`: the saved app stylesheet no longer states a value the basis's one app
  stylesheet stated where `app.update` writes it (`readAppThemeV1`): the preset, a mode other than `system`, a light
  or dark color, the body or heading font, the radius. A changed value is not dropped. A lone `app.update`, every
  `application_write` batch (in a batch only `app.update` writes a stylesheet) and Helm's projection writes, a
  person's own edits such as Settings → Appearance, are not checked, nor a basis without exactly one app stylesheet, a
  save that leaves several, or a sheet the scanner cannot read.
- KST_OFF_TOKEN_COLOR `{path, classes}`: raw color classes the save added. The project adapter's save returns the
  saved revision's gate assessment rows for the code ([off-token colours](styling.md#off-token-colours), one per
  file, at most eight, in the assessment's canonical order). One note per file, in path order: a file whose text the
  save left unchanged gets none; for the others the added classes are the raw color classes among the whitespace- or
  quote-delimited words of the saved text's changed span (after the common prefix, before the common suffix, widened
  to whole words) that are no word of that file's basis text; a file the basis lacks has all of its words. A note
  lists at most eight added classes in text order, one color utility at a time, and states the file's distinct raw
  class count (`classCount`) when it exceeds the classes listed. A file past the eighth row gets no note. Each listed
  `bg-`, `text-` or `border-` class whose color is an opaque hex or color-function literal or a default palette
  step is followed by `(close to <class>)`: the same class, its last utility value replaced, with a catalog theme
  color of its role (`CATALOG_THEME_COLORS`, status and tag colors included) whose value, in the saved app
  stylesheet's theme (`CATALOG_THEME_PALETTES` for its preset with its app.update colors over it, in the mode it
  pins, else light; a translucent color drawn over the background), lies within OKLab distance 0.08
  (`THEME_MATCH_DISTANCE_V1`, `theme-color-match.ts`) of the class's color. A tinted color (chroma at least
  0.010 + 0.045 × (1 − L)) matches only a tinted theme color within 30° of its hue, a near-neutral one only a
  near-neutral surface or text color (never destructive, a status or a tag color, which a theme may make
  near-black or gray); for a near-neutral color the page color (`background`, `foreground`, `border`) wins when it is
  that close, else the nearest. A token the sheet declares outside app.update's color rules (a hand-written
  `:root` or `@theme` value) is never named. Without exactly one app stylesheet there is no match. The matcher is
  built only for a save that has a note. The first note carries
  the theme facts `{tokens, variables, stylesheet?}` of the row that has them. It reads no source beyond the
  basis and saved text of the rows' files and the saved app stylesheet.

A failed check counts `project-service.source-target.app-stylesheet-failed` (`off-token-failed` for
KST_OFF_TOKEN_COLOR) and adds nothing.

### No Router table

Raised by the NF executor (`refuseNoRouteTable`, `nf-operations/refusal.ts`) when `route.create`,
`route.layout`, `route.record`, `route.remove` or `route.link`, from `application_write` or a page fill, edits the
Router table of a project with no module-level `createRouter({ routes: [...] })` table and no file
pages. Karst never converts the entry into a routed app; nothing changes. Params
`{index,operation,entry}`; repair `add-router-table` moves the entry's content into a page routed at
`/` and renders a table from the entry, or selects file pages. A table route operations cannot read,
or a second one, refuses KST_SOURCE_OPERATION_INAPPLICABLE `target` instead.

### Project environment file

Raised when the project service launches the app server process. The project `.env` holds `NAME=value` lines, `#` comment lines and blank lines; its names are added on top of the inherited environment. A value is one line, its surrounding whitespace removed and one pair of matching surrounding quotes stripped; nothing is escaped or expanded, and `export NAME=` is not accepted. The application stays held with this code until the file is fixed; delivery retries read the file again.

### Helm Secrets

Raised by the project service's secrets route (`POST /__karst/secrets/commands`), which Helm's Secrets section uses to set, replace and delete project `.env` values (in the browser runtime, the environment file in the storage-backed folder `.karst/state/secrets`). Replies carry names, and values only of `PUBLIC_` names; a refusal names a change by its position, never by its value or a name the grammar refuses. A value is written as `NAME=value` when it reads back unchanged, else as `NAME="value"`. A file with a malformed line refuses the save with KST_ENV_FILE_LINE_INVALID. A saved `set`'s reply also carries `applied`, how the file reached the running app ([Project: Environment changes](project.md#environment-changes)); a failed apply is an outcome there, not a refusal.

### Karst installer

Raised by the Karst installer of `@karst/dependencies`. `resolveLockfile` writes a new
`package-lock.json` v3 from `package.json` and the current lockfile, fetching abbreviated registry
metadata only for edges the kept entries do not satisfy; `installFrozen` makes `node_modules` match
a lockfile, downloading only added or changed entries; `changeDependencies` runs both. Nothing is
written to `node_modules` until every needed archive has been fetched, verified and unpacked. An
optional dependency that is not found, has no satisfying version or names a source other than a
registry range is left out without a diagnostic, as npm leaves out optional dependencies that fail
to install.

### Karst installer: overrides and closure pins

The release's closure pins reach npm as top-level `dependency@^pin` overrides
([project spec](project.md#create-upgrade-and-eject)). `resolveLockfile` refuses KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY before
resolving when an override rule matching a direct dependency's range holds it at another spec, as
npm refuses the manifest with `EOVERRIDE`; it warns KST_RELEASE_PIN_OUTSIDE_RANGE for each locked package's edge a pin
rule holds outside the edge's own range. A warning names only a package the written lockfile holds.
KST_RELEASE_PIN_CONFLICT is raised wherever the pins become npm rules (`npmClosurePinOverrides`): release assembly,
the installer, `karst create`, `karst upgrade` and eject.

### Outcome unknown after authoring stopped

A request that crossed to authoring when it stopped (a `worker` mode Worker death) answers KST_AUTHORING_OUTCOME_UNKNOWN, unless it is a read ([Project](project.md#service-interface)),
a system fault with repair `retry-with-same-request-id {request}`, `request` naming the port member
(an author route adds its path; a service request such as `swapInstalledLibraries` is named
alone). A page's server call that may have reached the host child that ended with the Worker
answers it too (`server call <path>`, correlation state `unknown`). Its effect may or may not have committed: a history commit is one
SQLite transaction, and a thread that ends inside it rolls it back. After the restart, the caller
retries with the same `requestId` (Helm projection writes) or `operationId` (history commands),
which history deduplicates, or reads the state back first. Agent tool calls cross `agent.sock`
instead, and their proxy answers KST_TOOL_INVOCATION_OUTCOME_UNKNOWN with the invocation id it kept.

### App tool refusals

`app_observe` and `app_act` answer it in place of an observation ([Authoring surface: Conversations](authoring-surface.md#conversations)): `arguments` from the grant's dispatch, before anything is sent; the other reasons from Helm's request registry ([Helm: App requests](helm.md#app-requests)), `stopped-by-user` and `interrupted-by-user` also for the conversation's calls waiting behind a request the person ended with the frame's Stop or their own input in the app. The row lists the closed `reason`s; repair `follow-app-refusal` with `{reason, tool}`.

## Teaching servability

**What a deployment posture WITHHOLDS from the agent's guidance.** A code stays a real code at
every posture — a row's `requires` changes nothing about what a gate refuses, only about what the
served `explain_diagnostic` result **teaches**; admission is untouched.
The requirement is a **predicate over `FeatureFlags`**, written in the same grammar the
`packages/authoring-surface/guidance` servability declarations use: field names (`authEnabled`, `storageEnabled`,
`authSignup`), `and` / `or` / `not`, `=` for a value test. `scripts/gen-guidance.mjs` parses it and
validates every field and value against the runtime vocabulary `@karst/app-host/feature-flags`
publishes, so a mistyped field or a value outside its domain refuses at generation instead of
silently withholding the row forever. `requires: null` declares a code taught at every posture.

**CLASSIFY BY EMITTER, NEVER BY NAME OR GROUP.** Every blob-storage code requires `storageEnabled`.
The storage lane owns all of them (an exported code constant *and* an entry in
`STORAGE_DIAGNOSTIC_CODES` in `packages/app-host/src/storage/diagnostics.ts`) except `KST_BLOB_COLUMN_WRITE_REFUSED`,
which `@karst/db` raises from `src/shape/blob-policy.ts`. A classifier keyed on "codes the storage
lane emits" would leave `KST_BLOB_COLUMN_WRITE_REFUSED` taught under `storageEnabled=false`, so the requirement is
authored per code from its emitter.

**Completeness is checked over an explicit set.** `scripts/lint-diagnostics.mjs` refuses a code in
`STORAGE_DIAGNOSTIC_CODES`, or KST_BLOB_COLUMN_WRITE_REFUSED, whose row states no `requires`. Adding a storage-lane code therefore
fails the lint until it is either gated or given `requires: null`. The set is the *domain of the
obligation*; it is never the *answer*, which is authored per code from its emitter.

**A refusal a posture emits must be explained at that posture.** A code that a storage-off
deployment *raises* is never gated: withholding its guidance would leave the authoring model
holding a refusal it cannot look up.

## Repair-id registry

Repair ids are API, like codes. Ids are registered in `packages/authoring-surface/src/registry/repair-ids.ts`; every id is offered by a row or a live emitter. The agent reads a repair from the row that offers it: its `fix` and `topic` through a result's `diagnosticGuide`, and the whole row, `meaning` included, through `explain_diagnostic`.

## Decisions

- A tool result's `diagnosticGuide` carries no `meaning`. In 245 live trials no model quoted or acted on text found only
  in a meaning (1-3 KB of spec-like text a code's first result carried); the next call followed the instance `message`
  and `repair.params`. Rejected: a short model-facing meaning field, which is what `fix` already is.
- A saved edit of template-instance code carries the same short KST_TEMPLATE_INSTANCE_EDITED every time, and a
  drafted or refused result carries none. In 43 recorded chats no notice was followed by a slot update, and the long
  form (slot docs, numbered steps) was 28% of write-result text. Rejected: the long form on the edit that first
  diverges an instance, which costs a seal per edit and leaves every later chat with no slot names.
- A `source_read` of template-instance code carries no slot notice. The notice was 23% of recorded `source_read` text
  and in the 7 recorded chats that carried it never changed the next write; an edit there saves, and the edit's
  own KST_TEMPLATE_INSTANCE_EDITED names the slots. Rejected: a shorter notice on every read, and one told once per chat.
