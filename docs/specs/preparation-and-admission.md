# Preparation & admission

## Scope

Preparation & admission turns one candidate source change into a prepared, assessed revision that
[Accepted history](accepted-history.md) can accept. It owns:

- the authoring coordinator: assessment, confirmation, commit handoff, the owner-retained attempt;
- the preparation request kinds and their ingress lowering: project opening, Source Change (Patch),
  project operations (template fills, blueprint and catalog-instance updates, NF operation
  batches), native reconciliation of saved files, upgrade, restore, relink;
- the revision preparer: incremental derivation, the affected closure, no-op settlement, explicit
  cold recovery and the analysis snapshot;
- the native workspace binding of a folder-sourced project: capture, the change monitor, the
  content acknowledgement and three-way reconciliation;
- the prepared revision and the identities it binds;
- the admission gate, admission policy, admission reasons and confirmation;
- effect inference over the NF record, impact gaps and the blast-radius budget;
- type checking: checker selection and the installed type verdict;
- interpreter preparation: execution units, NF records, interface summaries and their cutoff;
- covered project fills;
- the native compile witness and action-occurrence conservation;
- the browser host-path admission refusal (KST_ROUTE_IN_HOST_NAMESPACE).

It hands the prospective occurrence request and the assessment to [Accepted history](accepted-history.md), which
projects the occurrence and commits. It hands accepted delivery intents to [Client delivery](client-delivery.md). What
TypeScript and Solid an author may write is [Authored dialect](dialect.md)'s; normal form, codecs, the correspondence
matcher and site identity are [NF / IR](nf-ir.md)'s; style preparation inside the preparer is [Styling](styling.md)'s;
protocol wire formats, working drafts, `application_write` and the lowering of agent tools are [Authoring
surface](authoring-surface.md)'s; writer modes and configuration acceptance are [Project](project.md)'s; executors and
host-side installation and update of interpreter instances are [Execution](execution.md)'s; misfit and rename semantics
are [Data](data.md)'s; the authored `node:` import policy (KST_NODE_BUILTIN_IMPORT, `execution.nodeBuiltinImports`) is [Authored
dialect](dialect.md)'s; the browser runtime is [Browser runtime](browser-runtime.md)'s.

Packages:

- `packages/authoring/src/`: `project-authoring.ts` (coordinator, Session FIFO binding), `project-authoring-input.ts`
  (request kinds), `project-revision-preparer.ts` (preparer core), `project-revision-preparer-join.ts` (the one join of
  preparer, owners, style and checker), `project-owner-outputs.ts` (owner-output type and check),
  `project-preparation-foundation.ts`, `project-revision-values.ts`, `project-revision-codecs.ts`,
  `project-source-change.ts`, `project-change-codecs.ts`, `project-release-upgrade.ts`,
  `project-template-fill.ts`, `project-derive.ts`, `semantic-invalidation-basis.ts`, `project-analysis-snapshot-v2.ts`,
  `project-analysis-cache.ts`, `project-content-index.ts`, `project-resolution-index.ts`; the gate in
  `project-admission-gate.ts`, `project-authoring-proof.ts`, `project-admission-policy.ts`,
  `project-admission-policy-facts.ts`, `project-admission-object-facts.ts`, `project-admission-impact-gaps.ts`,
  `authoring-policy.ts`; the owner provider in `project-owner-provider.ts`; impact in `authoring-impact*.ts`; the
  checker in `project-installed-checker-verdict.ts`; interpreter preparation in `interpreted-successor.ts`,
  `interpreted-successor-application.ts`; the host-path refusal in `browser-host-path-admission.ts`; the compile witness
  in `native-router-query-census.ts` and action transfers in `native-router-action-census.ts`.
- `packages/nf-interpreter/src/record/`: `unit-preparation.ts`, `nf-record.ts`,
  `cold-preparation.ts`, `admission.ts`, `record-view.ts`, `qualification.ts`, `nf-projections.ts`.
- `packages/nf-effects/src/`: `analyze.ts`, `record-effects.ts`, `model.ts`, `callable.ts`,
  `project-callable.ts`.
- `packages/ts-checker/src/`: `installed-checker-lsp-verdict.ts`, `lsp-transport.ts`,
  `strada-lsp-server.ts`, `verdict.ts`, `witness-renderer.ts`.
- `packages/project-service/src/`: `installed-checker-authority.ts`, `template-expression-check.ts`,
  `project-shape-rename-admission.ts`, and the source-target and native ingress callers.

## Contract

### Configuration

The keys below are accepted by [Project](project.md); this spec owns their effect on admission.

| Key | Default | Behaviour |
|---|---|---|
| `admission.confirmations` | `false` | `true` or `{ enabled: true, removals?, blastRadius? }` holds a successor with admission reasons for confirmation; `false` allows it and reports the reasons as KST_ADMISSION_REASONS_REPORTED. See Policy and confirmation. |
| `admission.typeChecker` | `tsrs`; Strada in the browser runtime | The installed checker whose verdict gates admission. Startup-bound. See Type checking. |
| `admission.effectsAnalysis` | `true` | Whether admission runs effects analysis. Startup-bound; a change takes effect through startup successor admission. Off, admission, preview and selected-image re-derivation run no effects analysis ([Effects](#effects)); the artifact records `effectsAnalysis: false`. `false` with `admission.confirmations` on makes the start log one `verification` warning that the `external-auth-effect-widening` reason cannot fire; the blast-radius budget is unaffected. |

The admission configuration (`AdmissionConfigurationV1`, `nf-core/src/execution-selection.ts`) is
the normalized subset of configuration that admitted execution and artifact producers consume; its
codec is at encoding revision 5. `admission.effectsAnalysis`
is recorded only when `false` (revision flag bit 1024, so a default-on project keeps its bytes and
ids) and read only through `effectsAnalysisEnabledV1`. It enters the
derivation context and the prepared revision; the checker selection does not.

### Coordinator

`ProjectAuthoringCoordinator` (`project-authoring.ts`, `createProjectAuthoring`) is the only entry.
The project-service host (`project-authoring-host.ts`) serializes every call on one queue.

| Operation | Result |
|---|---|
| `assess(request, signal)` | `ready` · `confirmation-required` (both carry an owner-retained candidate) · `unchanged` · `refused` (a gate assessment, or `stage: "preparation"` with diagnostics) · `cold-required` (a cold reason) · `stale` · `cancelled` · `held`, each with its stage (`basis`, `preparation`, `projection`, `gate`, `settlement`) and the work report. |
| `commit(candidate, confirmation, signal, origin)` | Only through `bindProjectAuthoringSessionFifo`, inside the Session FIFO. `origin` is the caller's [revision origin](accepted-history.md#revision-origin). `accepted` · `held-after-commit` · `refused` (`preparation-changed`, `assessment-changed`, `missing-confirmation`, `confirmation-mismatch`, or diagnostics at `preparation`/`commit`) · `stale` · `cancelled` · `cold-required` · `held`. |
| `recoverAccepted(...)`, `recoverNative(...)` | Explicit cold recovery for a named cold reason: `recovered` · `refused` · `held` · `stale` · `cancelled`. |
| `configureOperations(service)` | Trusted host composition installs the one project fill service; never a wire capability. |
| `abandonProjectAuthoringAttemptV1`, `disposeProjectAuthoringAttemptsV1` | Release one or all pending attempts: `released` · `absent` · `held`. |

Request kinds (`FinalProjectAuthoringRequestV1`), each with optional revision metadata, restore
provenance and library change:

| Kind | Carries | Ingress |
|---|---|---|
| `project-opening` | Complete canonical source and assets, derivation context. Only while history is unopened. | Project opening, starter producer, portable eject. |
| `project-source` | One `ProjectChange`: a `source-change`, or an `asset-change` against a bound snapshot. | Patch, source targets and drafts, NF operations (as printed source); an agent's asset save. |
| `project-operations` | Template fills, blueprint creates, catalog-instance and assembly updates, or one NF batch, against a project snapshot. A batch may carry its call session's operations chain, which the gate hands to the fill service unread ([Catalog](catalog.md#catalog-operations)). | Catalog and authoring tools. |
| `native-reconciliation` | A saved workspace revision with its acknowledgement and evidence. | Folder saves. |
| `project-upgrade`, `project-restore` | A complete source and asset snapshot against the current accepted head, under the candidate derivation context. | Release upgrade; a startup configuration change or installed-authority drift; a dependency revision; a library swap under a changed context, or one whose basis retains no facts; restore as latest. |
| `project-relink` | The accepted snapshot, unchanged, under the accepted derivation context. | A library swap that keeps the context: client owners are emitted again, facts, checker, style and server parts stay warm. A context that differs from the accepted one refuses; such a swap goes through `project-upgrade`. |

### Preparer

`createProjectRevisionPreparer` (`project-revision-preparer-join.ts`) composes the core
(`project-revision-preparer.ts`), the release-upgrade core (`project-release-upgrade.ts`) and the
owner, checker, style and claim producers. The release-upgrade core derives `project-upgrade` and
`project-restore`; the core holds the accepted facts every other request starts from
([Cold recovery](#cold-recovery-and-the-analysis-snapshot)).

| Operation | Result |
|---|---|
| `prepare(request, signal, fill?)` | `prepared` · `normalized-source-noop` (the bound snapshot) · `refused` · `held` (with typed repairs) · `stale` (repair `refresh-project-snapshot`) · `cold-required` · `cancelled`. Every arm carries the work report. |
| `draftDerivedFiles(request, signal, reportSystemFaults)` | The derived files of a draft a dirty catalog call works on, or null, and the caller then normalizes the draft whole. Null when `autoReprint` or auto-repair is on (they prepare other bytes than the draft), when `prepare` answers anything but `prepared` (its `system`-fault rows go to `reportSystemFaults`, which the dirty read turns into a `draft-read` error note on the activity output, because the read's answer stays correct), or when the facts hold a KST_UNRESOLVED_IMPORT row or a module retains an unresolved import or re-export (preparation retains these for later stages; whole normalization refuses them). The candidate leaves the decoded facts. |
| `recover(basis, reason, signal)` | `recovered` (the accepted fact snapshot; for a native basis also the acknowledged-ancestor snapshot) · `refused` · `held` · `stale` · `cancelled`. |
| `settlement.settle(prepared, committed \| not-committed)` | Package-private to the coordinator: `settled` · `already-settled` · `absent` · `held`. |
| `preparedHandoff`, `acceptedInspection`, `flushAnalysisSnapshot` | The prepared material behind a candidate; whether accepted facts are loaded; write the analysis snapshot. |

Cold reasons (`ColdReason`, `project-revision-values.ts`): `project-opening`,
`accepted-facts-missing`, `acknowledged-content-facts-missing`,
`incremental-resolution-proof-missing`, `derivation-context-changed`, `observation-gap`,
`style-compiler-frontier-missing`, `installed-checker-state-missing`.

### Gate

`ProjectAdmissionGate.assess(revision, occurrence, basis, policy, signal)` (`project-admission-gate.ts`) is the gate's
one operation. `basis` (`GateAssessmentBasisV1`) is `{ kind: "opening" }` for an opening or `{ kind: "accepted",
acceptedRevisionId }` naming the loaded accepted predecessor, which the prepared occurrence must follow. Results
(`GateAssessmentAttempt`, `project-authoring-proof.ts`): `allow` and `confirmation-required` (assessment) · `refused`
(assessment) · `stale` (refresh repair) · `cancelled` · `held` (diagnostics and repairs whose ids correspond exactly).
Every arm carries the gate work report. The constructor rejects an extra field or an unknown arm.

The assessment (`AdmissionAssessmentV2`) has outcome `allow`, `confirmation-required` (with sorted
reasons) or `refuse` (with diagnostics).

The policy (`project-admission-policy.ts`) is a pure comparison of prepared policy facts: callables
with their effect edges, authored objects (file, declaration, element and
binding sites, each with a revision), impact gaps and diagnostics, for the current candidate and
its accepted counterpart. Its reasons:

| Reason | Raised when |
|---|---|
| `impact-gaps-relevant` | Either side has an unresolved project-module or stylesheet import gap; or the session holds no facts of the head and the complete-snapshot successor changes a non-dependency path (`unknownImpact`: a held start's repair, whose head was never recovered under the session context). Independent of the confirmation selection. |
| `removes-authored-objects` | `removals` is selected and an accepted authored object has no successor. A removed site is a replacement, not a removal, when an added site of the same kind and event appears under the corresponding declaration. |
| `blast-radius-budget-exceeded` | `blastRadius` is selected and removed plus updated authored objects exceed 32. |
| `external-auth-effect-widening` | A callable gains a `calls` edge, or an edge whose subject starts with `env.` or `ctx.`, other than a `foreign:` or `grant:` subject. |

`ProjectAuthoringConfirmationV2` is `{ assessmentId, confirmationId, rowRules?, renames? }`. Row
rules answer misfit rows and renames answer rename questions.

### Identities

Ids are BLAKE3. Codecs are in `project-revision-codecs.ts`, `project-revision-values.ts` and
`project-authoring-proof.ts`. The prepared revision's codec domain is `prepared-revision-v6` and the
assessment's `admission-assessment-v4`.

| Id | Prefix | Commits to | Excludes |
|---|---|---|---|
| Derivation context | `dc1_b3:` | The admission configuration and seven derivation authorities (`parser-compiler`, `catalog-contracts`, `import-resolution`, `correspondence-impact`, `claim-extraction` (algorithm `project-owner-provider/1`), `authority-input-derivation`, `preparation-algorithm`), each `da1_b3:` over its named, versioned, content-addressed components. The installed checker's authority enters `parser-compiler` and `import-resolution`. | Admission policy, served guidance. |
| Project snapshot | — | The accepted selector (`apr2_b3:`, `aprr3_b3:`), the full head and the derivation context id. | Policy, guidance. |
| Project change | `b3:` | The bound snapshot, change kind, every edit with its bytes, correspondence hints and origin maps; catalog evidence is folded in when present. An asset change: the snapshot, its path and the asset's content id. | Protocol wire metadata. |
| Native candidate key, native evidence | `b3:` | The candidate key (saved workspace, head, derivation context); the workspace, acknowledgement, accepted authority interval and observation attestation. | — |
| Occurrence request | `paor2_b3:` | Opening: complete source, assets and normalized id. Successor: the `from` endpoint, the source and asset deltas and the normalized id. | Every history-produced value: target manifests, head, accepted revision id. |
| Project fact snapshot | `b3:` | The context, source, asset and normalized identities and the roots of changed seeds, affected closure, read set, impact report, diagnostics, query and Router action use sites. | Telemetry, cache identities. |
| Prepared revision | `prep3_b3:` | Admission configuration, derivation context, input (opening, change id, or native key and evidence), occurrence request, normalized project and derived manifest, correspondence index (`pci1_b3:`), the semantic fact roots, ecosystem, style binding. | Policy, outcome, confirmation, guidance, revision metadata, restore provenance, rewritten paths, work. |
| Policy context | `b3:` | Gate rule epoch, executor tiers, confirmation selection, the blast-radius budget. | — |
| Admission assessment | `aa2_b3:` | Prepared id, projected occurrence, policy basis, outcome with reasons or diagnostics. | Confirmation. |
| Execution unit | `b3:` | `nf-unit/7` over the unit's canonical JSON: projection, ABI, path, module id, profile, imports, owned rows, bindings, environment, initialization dependencies, `import()` targets, cross-host, operation, query, action, query read and server rows, wire site rows, interface summary. | Other modules' NF, the site roster, target digests, host values. |
| NF record (`NfRecordId`) | `b3:` | `nf-record/6` over header, unit roster, entries, external targets, partition edges, the ids of the per-module host-binding parts ([NF IR](nf-ir.md)), call grants, initialization order, site roster id (an application client record's is the roster content id over its units, never the head's roster id) and a server record's default commit mode. | Route and query rows (in server units). |

The accepted revision, accepted record and admission proof ids are
[Accepted history](accepted-history.md)'s.

Three identities answer three different questions and never substitute for one another: the
prepared revision is what the complete project and its gate inputs are; the assessment is what one
gate and policy basis decides about it; the accepted revision is which history occurrence it
became. A policy-only change leaves the snapshot and prepared revision unchanged; a guidance-only
change leaves both the prepared revision and the assessment unchanged; a derivation-context change
makes every earlier snapshot stale.

### Native reconciliation inputs

- `WorkspaceRevisionRefV2` (`project-preparation-foundation.ts`): attachment id, binding incarnation, generation,
  content id. Every stable capture mints a new generation. The content id hashes every source `(path, kind, hash)` and
  asset `(path, contentId, byteLength, mime)` row.
- `CandidateKey` (`atlas/src/reconcile-identity.ts`): the saved workspace, accepted head and derivation context id. The
  project's one attachment is `project-source`, rooted at `src`/`public`.
- `SavedWorkspaceCaptureV2`: `captured` · `cancelled` · `transient-failure` (`enumeration-timeout`, `file-io`,
  `watcher-disconnected`, `unstable-snapshot`) · `observation-gap` (`recrawl`, `fresh-instance`, `cursor-lost`, with the
  current revision).
- `ProjectContentAcknowledgementV2`: the workspace and accepted head last proved to correspond, with every source and
  asset row and its blob reference. `advance(expected, next)` returns `advanced` · `stale-expected` ·
  `unreadable-content` (population, path, blob) · `non-monotonic`.
- `NativeReconciliationRequest.sourceObservation` (`project-authoring-input.ts`): a `SourceObservationAttestation`
  (`unchanged-since-acknowledgement` · `newer-saved-revision`) or an `observation-gap` with the workspace revision, the
  acknowledgement revision and its durable observation proof.
- `AcceptedWorkspaceAuthorityV3` (`atlas/src/final-project-transition-codecs.ts`): the accepted transitions from the
  acknowledged head to the current head, built by history (`loadNativeAcceptedBasis`), never assembled by a caller.
- The binding's phases (`NativeWorkspaceBindingPhaseV2`): `attaching`, `synchronized`, `assessing`,
  `awaiting-confirmation`, `cold-required`, `acknowledgement-required`, `refused`, `stale`, `cancelled`, `paused`,
  `held`, `detached`. A step whose signal aborted ends `cancelled` and adds no diagnostic row; other uncoded outcomes
  stay as rows, and status prints them as KST_PROJECT_HOST_OPERATION_FAILED with their kind and reason.

### Installed type verdict

- Checkers (`ts-checker/src/installed-checker-lsp-verdict.ts`): Strada (the release's `dist/typescript/`
  `typescript@6.0.3` behind the Karst Strada LSP server script) and tsrs (`tsrs@0.23.0-ts7.1.0-beta`, native
  only), resolved by `installed-checker-authority.ts`.
- The checker authority identity names the checker, its server revision or tsrs version, the compiler identity (release
  digest, else dependency identity), protocol `lsp-stdio-v1`, the full compiler options, the generated declaration
  files, the project dialect and the dependency identity. The file-routes declaration is among the generated files
  exactly when the admission configuration selects file pages (`routing.pages: "files"`). Installation paths and the
  client library roster are excluded: the roster is bound by the prepared ecosystem, so a first library import keeps the
  context and the live checker. Its id (`authorityId`) is `b3:` over that descriptor under
  `installed-checker-authority-v4`; the parser-compiler id (`parserCompilerAuthorityId`) is `b3:` over the same
  identity without the dependency identity, under `installed-checker-parser-compiler-v1`. The session keeps one checker
  per file-pages setting; a request's roster selects only the ecosystem evidence beside it.
- The provider (`project-installed-checker-verdict.ts`) returns `checked` · `refused` · `held` · `cold-required`. Its
  proof binds the authority id, the source manifest, the queried paths, the invalidation kind (`affected` or
  `complete`), the collection declarations and its `verdict` (`checked`, or `adopted` by a [recovery
  open](#cold-recovery-and-the-analysis-snapshot)).
- The backend settles an abandoned candidate without a compiler request: its documents stay installed and the accepted
  ones become current again. The next `prepare` writes its changes over them. If it leaves an abandoned path alone or
  its change there fails preflight, it first writes every abandoned path back and holds (KST_TYPE_CHECKER_FAILED) unless each restored
  document queries diagnostic-free.
- Component result targets come only from normalization's component population (`componentResultVerdictInput`,
  `component-result-verdict.ts`): each normalized component needs exactly one valid source span, and the spans name no
  other component. The witness checks each target's return type against Solid's `Element` (`ComponentResult`,
  `ts-checker/src/witness-renderer.ts`). A projection mismatch (`missing-source-span`, `source-span-mismatch`,
  `duplicate-target`, `duplicate-file`) is a KST_TYPE_CHECKER_FAILED system fault.

### Interpreter preparation

`@karst/nf-interpreter` (`record/index.ts`) mints units and records; nothing else does.

| Operation | Result |
|---|---|
| `prepareNfUnit(basis, input)` | `ok` (unit, canonical bytes, id, node, source module id, rows used) or refused at `validation` or `resolution`. |
| `prepareNfRecord(units, ...)` | `ok` (record, bytes, id, slot map) or diagnostics. |
| `updateNfRecord(predecessor, changed, ...)` | The same result, byte for byte; re-checks changed keys and recomputes initialization order only when membership or initialization dependencies change. It applies the changed keys to the predecessor's unit and slot maps, splices the roster and keeps unchanged tables and rows, so encoding validates and writes only new rows; a module whose host-binding rows are unchanged keeps its encoded part. |
| `prepareNfRecordCold(...)` | Every unit and the record from one exact input. |
| `admitNfRecordView(record, units)` | The record view, assembled by reference without encoding or hashing and deep-frozen by construction (a unit's view rows are frozen once, so a successor's unchanged units are not walked); KST_ADMISSION_ARTIFACT_MISMATCH on failure. |
| `qualifyNfUnitAtIssuer`, `qualifyNfRecordAtIssuer` | Issuer qualification; reuses a unit's facts by unit id, profile header and coverage verdict (a process-wide map of 4,096 entries), and the predecessor state's execution profile, unencoded, while the profile header, roster, module profiles, host bindings and grants are equal. For a record `updateNfRecord` derived from the predecessor state's record, under its profile header, with no coverage exemption on the predecessor or an unchanged unit, it visits only the changed units and carries the others' facts and refusals, per-module composition facts and initializer steps. Reports `cold`, `incremental` or `whole-program`. |

Project preparation runs one `applicationInterpretedSessionV1` per owner pass
(`authoring/src/interpreted-successor-application.ts`): it stages the successor once
(`interpretedSuccessorStageV1`) and prepares each projection once with
`prepareInterpretedProjectionV1`, the client at client emission and the server inside the
partitioned build, so the two settle apart. `interpretedSuccessorV1`
(`authoring/src/interpreted-successor.ts`), which drives both projections in one call, is program
assembly's. Either way a projection is `ok` (basis, successor, report) or refused at `rows`,
`validation`, `resolution`, `unsupported`, `record`, `admission`, `effects` or `qualification`.
Cold reasons are `opening`, `recovery`, `retained-basis-missing`, `no-predecessor-record`,
`execution-configuration`, `abi-change`; a warm run reports closure `local` or `whole-program`.

### Authored index and impact model

`buildAuthoredIndex` (`authored-index.ts`) builds one immutable `AuthoredIndex` over a fact set and its
`ProjectSnapshotV3`: `list()` and `impactSeeds()` return the same sorted entry population, and
`resolve(ref)` finds one entry. An `AuthoredRef` (`project-authoring-wire-contracts.ts`) has the closed
arms `project`, `file`, `module-declaration`, `component-declaration` and `site`; it is scoped to its
snapshot and grants no authority. The population is the project, every module file and every stylesheet
source file, every declaration of the `AUTHORED_DECLARATION_KINDS` families at module and component scope,
and the element sites the authored walk finds (`walkAuthoredProject`) whose owning declaration is indexed.
Each element adds one `binding` site per `on[A-Z]` attribute. Each entry carries its family, parent, owner
and object revision. A duplicate ref is KST_INTERNAL_FAULT.

The impact model (`authoring-impact.ts`) answers one `ImpactRequestV1`: snapshot, roots, direction (`dependencies`,
`dependents`, `both`), depth (`direct`, `transitive`) and axes from `IMPACT_AXES` (`references`, `imports`, `calls`,
`instantiations`, `bindings`, `reads`, `writes`, `queries`, `effects`, `policy`). Its provider matrix
(`phase1AuthoredImpactMatrix`) holds one cell per impact seed and axis. A cell's knowledge is `exact` (present relations
only), `conservative` (a complete sound superset of present and possible relations) or `unknown` (relations plus at
least one gap or declared limitation). A gap has a stable id and names its subject, axis, phase and diagnostic. A
declared limitation is a subject-free row (id over phase, axes and reason) in the matrix's `declaredLimitations` roster;
cells cite it by id. Both carry KST_IMPACT_EVIDENCE_INCOMPLETE, a `system` `notice` row: incomplete evidence refuses
nothing, so a result carrying it (a `dryRun`'s preview) has no `stop` in its `diagnosticGuide`. The matrix carries one membership-testable `mayTarget` domain shared by every gap; the provider's
is the project's declarations of the authored kinds. `analyzeAuthoredImpact` returns a report of edges, each with its
evidence (`present` or `possible`), path (`certain` or `possible`), reason and distance, the coverage, the gap ledger
(`gaps`) and the request-scoped `relevantGaps`, per-axis summaries and an evidence digest. Coverage omits cells equal to
`coverageDefault` (exact, no relations, no non-authored names) and carries the subject roster, so `expandImpactCoverage`
restores every cell on the requested axes. A malformed request (another snapshot, no root, an unresolved root, an
unknown direction or depth, an empty, repeated or unknown axis) is `refused` with KST_PROJECT_CHANGE_INVALID. `authoredImpactDelta`
compares two reports, and `serveImpactDelta` (`authoring-impact-serve.ts`) serves the delta without the coverage: rows
over an indexed ref list, the relevant gaps and every gap a row cites in `blockingGaps` resolved (an id neither side's
coverage holds is served as a KST_INTERNAL_FAULT `provider` gap), the declared limitations either side's coverage cites, and the
after side's digest.

With `authoring.previewImpact: true`, the model serves a `dryRun`'s project impact (`previewFacts`,
`project-authoring-host.ts`), between the accepted facts and the candidate's facts; a bare snapshot
compares the accepted facts with themselves. Off (the default), a preview builds no index, matrix or
report and its result has no `impact`. Each side's `ModuleEffects` come from analyzing every
module of that side (`projectAuthoringImpactEffectsV1`). The preview's request is fixed: root
`project`, direction `both`, depth `transitive`, all ten axes. Both sides are indexed under the
accepted snapshot, so after-side refs carry it. A refused report throws.

The gate does not read the impact model. The policy's `impact-gaps-relevant` reads the prepared
import-gap facts (`project-admission-impact-gaps.ts`): one per distinct unresolved `project-module`
or `stylesheet` import query at an addressed path, its candidate domain as `mayTargetPaths`. The
current side addresses the affected closure (every unit for an opening); the accepted side adds
the predecessor path of each module declaration that corresponds with `equal` identity to one in
the closure. The prepared revision's `impactReportId` binds the normalized project revision, the
changed seeds, the affected closure and the current side's gaps.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_INTERNAL_FAULT | An authoring or preparation invariant failed (system). |
| KST_TYPE_ERROR | The selected checker reported a type error in authored source; carries `tsCode`. |
| KST_TYPE_CHECKER_FAILED | Checker lane failure: authority acquisition, process exit, protocol drift, a program-wide or non-authored-file error. |
| KST_UNRESOLVED_IMPORT | An authored import does not resolve. |
| KST_EXECUTION_PROFILE_UNSUPPORTED / KST_ADMISSION_ARTIFACT_MISMATCH | NF qualification refusal / envelope mismatch: [NF / IR](nf-ir.md#diagnostics). |
| KST_AUTHORING_COORDINATION_FAILED | Coordinator, join, gate or policy fault, or malformed accepted-history input, reported as held. |
| KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH | Cold recovery rebuilt a client or server artifact authority id other than the accepted record's (`client-artifact-authority`, `server-artifact-authority`); recovery holds. |
| KST_AUTHORED_SITE_MATCH_AMBIGUOUS | Authored-site correspondence ambiguity report; informational, never a refusal. |
| KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED | `durable-acknowledgement` `future-binding-incarnation`: the durable acknowledgement names a later binding incarnation than the live lease (system). |
| KST_PROJECT_CHANGE_INVALID | Malformed Project Change, failed basis presence or hash, an edit the bound snapshot cannot take, overlapping native reconciliation, or a malformed impact request. |
| KST_COLLECTION_DECLARATIONS_INVALID | `fix-collection-decl`: the candidate's collection declarations cannot produce collection typings (user). |
| KST_CONFIGURATION_INVALID | `unsupported-type-checker`: a browser checker other than Strada; it never falls back. |
| KST_SOURCE_INSTALL_HELD / KST_SOURCE_INSTALL_CONTRACT_FAILED | Accepted content not installed into the folder (`basis-stale`, `new-plan-required`) / installation contract failure. |
| KST_ADMISSION_REASONS_REPORTED | Admission reasons reported without a hold (confirmations off). |
| KST_ROUTE_IN_HOST_NAMESPACE | A browser-profile route or public asset claims a host path. |
| KST_COMPILE_WITNESS_INVALID | Compile witness or action-occurrence conservation refused (system): `identity-mismatch` when a module the witness read is absent or has another NF id or imports; source text is not compared, so a comment-only edit admits. |
| KST_ACTION_TRANSFER_UNSUPPORTED | A managed action, `useAction` invoker or `useSubmissions` value moved where its call cannot be tied to one action root. |
| KST_ACTION_PENDING_SIGNAL_UNSUPPORTED | A `createSignal` pending flag is set and reset around a Router action call in one tick, so the action's transition hides it. |
| KST_OPTIMISTIC_MAPPING_UNSUPPORTED | An optimistic-mapping witness is unsupported, including one the renderer cannot place (`unsupported-template`). |
| KST_SOURCE_TARGET_STALE | Source target is stale; maps to the `stale` arm. |
| KST_TEMPLATE_FILL_TYPE_MISMATCH / KST_TEMPLATE_FILL_SCOPE_MISMATCH | A fill expression's type, or its scope binding, does not check. |

A system-fault row, and KST_AUTHORING_COORDINATION_FAILED, KST_HISTORY_INTEGRITY_FAILED, KST_HISTORY_WRITE_OUTCOME_UNKNOWN, KST_DELIVERY_PENDING, KST_DELIVERY_INTEGRITY_FAILED and KST_TOOL_INVOCATION_OUTCOME_UNKNOWN, make a result
`held` rather than `refused`. A coded producer error that names no repair, such as one whose row has `repairId: null`, keeps its code and fault and carries none (`ColdFactDiagnostic.repair` is optional); fact diagnostics, style warnings and checker rows always carry one, so an assessment diagnostic always names its `repairId`, and the gate holds a row without one as a gate fault.

## Rules

### One preparation path

- Every ingress reaches the coordinator, and every request reaches the one preparer join. Portable
  eject is the one caller that builds its own preparer and prepares an opening directly.
- No ingress derives a project, keeps a semantic cache, computes impact or blast radius, or names
  an authoritative invalidation set. An adapter validates its wire input and lowers it to one
  request; paths it names are applicability evidence, not seeds.
- Typed NF operations apply in the authoring surface and enter as the printed Source Change.
- The coordinator owns the sequence: load the basis, prepare, project the occurrence through
  history, assess, then commit in the FIFO. The preparer never loads a basis and never projects an
  occurrence; the gate never constructs a head.

### Basis and staleness

- For a successor the gate's basis is `accepted`, naming the current accepted record's revision.
- An opening is prepared only while `accepted()` is `null`; afterwards it is stale. It carries no
  snapshot, basis, predecessor or correspondence edge, and is derived cold over the whole corpus.
- `basis: "current"` is allowed only for a create-only change. The host binds it to one exact
  snapshot before preparation.
- When the request's derivation context differs from the accepted one, a changed admission
  configuration derives cold under `derivation-context-changed`; any other difference refuses
  (KST_INTERNAL_FAULT). The import-resolution authority is the installed checker authority: the dependency state (a
  project upgrade, admitted cold), the checker (`admission.typeChecker`), the release's compiler identity, the project
  dialect and `routing.pages` (a configuration change). A configuration-only successor is a real successor with unchanged manifests; it never
  fabricates a source edit or bypasses the gate.
- Staleness is checked at coordinator entry, at preparer entry, after derivation, after the gate and
  inside commit. The coordinator's checks after the gate and inside commit, and its settlement of
  pending attempts after a commit, use one function (`attemptMatchesAcceptedRecordV1`): the same
  accepted revision, record, head and derivation context, and a basis `accepted` naming the current
  record's revision. A stale result carries `refresh-project-snapshot` and nothing is rebased. After
  each commit, every pending attempt not matching the accepted head settles `not-committed`.

### Source changes

- A `SourceChangeV1` (`project-source-change.ts`) holds `create-source-unit`, `replace-source-unit`
  and `remove-source-unit` rows. Every row is read against the same bound snapshot, never against an
  earlier row. Paths are canonical and unique; create needs an absent path, replace and remove a
  present one with the exact `expectedContentHash`. Sources are strict UTF-8. All rows validate
  before any applies; the change lands whole or not at all. Caller order has no meaning. Limits are
  `ACCEPTED_PROJECT_SOURCE_LIMITS_V1` (512 files and delta rows, 16 MiB per blob and in aggregate).
- A refused change is KST_PROJECT_CHANGE_INVALID with a closed reason and the path.
- Dependency files (`package.json`, lockfiles, `.karst/vendor/`) never change through a Source Change; they change
  through upgrade, restore or the dependency transaction ([Project](project.md)).
- Rows whose bytes equal the accepted bytes are dropped. When repairs or reprint leave no module mutation, no asset
  change and an unchanged admission configuration, preparation returns `normalized-source-noop` and the coordinator
  settles `unchanged` with the bound snapshot: no candidate, occurrence or assessment. Raw byte-identical requests
  settle at the ingress before preparation. Equal NF or normalized identity never establishes a no-op.
- An `AssetChangeV1` (`project-asset-change.ts`) creates or replaces one asset, owned by `savedProjectAssetV1`; a path
  or bytes it refuses, a path outside `src/` and `public/`, or a resulting set over `PROJECT_ASSET_LIMITS_V2`'s count
  or total, is KST_PROJECT_CHANGE_INVALID.
  It keeps the accepted source and changes one asset path; bytes equal to the accepted asset's are
  `normalized-source-noop`.

### Project operations and covered fills

- The coordinator runs the installed fill service against the accepted NF inside assessment. The
  service returns `refused`, `unchanged` or `applied`; an applied fill is assessed as the Source
  Change it produced, carrying its derivation.
- A fill is covered when the service reports it covered and qualified; a covered fill requires trusted NF verification.
  The gate keeps the executor's NF for a covered fill and for an exact `trusted` or `checked` outcome
  (`isKeptNfOutcomeV1`). A `checked` batch holds no operand and only operations of `CHECKED_OPERATIONS`
  (`nf-operations/apply.ts`): `jsx.remove`, `jsx.property.remove`, `jsx.move`, `component.extract` (unless a prop type
  is written, or looked up as other than `unknown`), `declaration.remove`, `module.create`, `module.remove`,
  `module.import.ensure`, `rename`, `parameter.remove`, `route.create`, `route.layout`, `route.record`, `route.remove`,
  `route.link`, `module.assembly.set` without a record, `jsdoc.tag.set`, `jsdoc.tag.remove`, `area.record.set`,
  `area.record.remove`, `jsx.content.set` (unless its text is white space only) and `collection.field.add` (caller text
  or fields the executor checks whole). A kept batch first passes `checkKeptProjectNfV1` over the candidate: the source
  envelope (KST_PROJECT_TOO_LARGE; a module's AST nodes are bounded by the count recorded on its file when normalization, or an
  earlier gate check, counted that exact text, else by 2 per character; past the AST node bound it counts every source's
  nodes as normalization does, parsing only a text it holds no count for), each changed module's binder names under
  normalization's rule (`bindingNameRefusalV1`, KST_RESERVED_BINDING_NAME: no strict-mode word, derived identity prefix or, except as
  Solid's own import, platform control name), `validateNormalizedProjectV1` over the changed modules and every module
  whose imports reach one through any chain or name no module (any other module reads only modules it read in the
  basis), with the changed modules' data classification and a value import of a type-only re-export (KST_UNRESOLVED_IMPORT), each
  changed module's JSX references resolved as normalization's project lane resolves them (KST_UNRESOLVED_IDENTIFIER), and KST_SERVER_FUNCTION_INVALID
  placement over the whole project, unless the direct modules' normalization below judged it over the same candidate.
  The executor has refused, for every batch, a `"use strict"` prologue of a function with non-simple parameters
  (KST_UNSUPPORTED_SOURCE_FORM), an emptied spread element still holding a comment (KST_JSX_TEXT_NOT_PRINTABLE) and a moved or inserted unit past
  `MAX_NF_DEPTH` (KST_SOURCE_NESTING_DEPTH_EXCEEDED, as is a tree too deep for its walks); a prop renamed onto an `on[A-Z]` name where a use
  passes a literal or JSX value (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD); and a package import without `localName` whose export name cannot be its
  local (KST_RESERVED_BINDING_NAME). Its changed modules are then not normalized, and its printed source is parsed only when that node
  count needs it. Only a covered fill's new module that imports no project module skips its own type check, and only
  under `affected` invalidation; a `complete` invalidation checks it. Existing parents, importers, routes, effects,
  capabilities, publication, correspondence and recording are checked as for any change. The result reports the paths
  actually skipped in `skippedChecks.normalization` and `skippedChecks.moduleTypeChecks`. When a fill is covered is
  [Catalog](catalog.md#covered-fills)'s.
- A `direct` batch names `directPaths`: the changed modules whose own operations, and those of code moved in from
  another module, give `direct` by the batch rule. If others remain, the gate normalizes these against the candidate; if
  each equals the executor's (`nfModuleParityV1`), the batch is kept as above. A difference or refusal, any other
  `direct` batch, dirty drafts, recovery and replay take ordinary preparation. A later prefix takes the previous
  prefix's verdict for a direct module equal there if its import closure, policy, paths, export names and records match.
- Under `KARST_NF_PARITY=assert`, set in every Vitest lane, the gate also normalizes each kept batch
  cold and throws a system fault on a difference from the kept NF or a refusal its checks missed.
- A type error in a file a covered library fill wrote is the system fault KST_TYPE_ERROR_IN_GENERATED_TEMPLATE_CODE (`generated-template-code`); in a batch only if
  each entry is a catalog create/update/detach, area create/update/dissolve or member entry, every create's slots are
  covered (an update's are not counted), and no caller content reached the file: any changed file of a `trusted` batch,
  or one of a `direct` batch's `trustedPaths` (a blueprint's assembly record makes its batch `direct`; its pages stay
  trusted). In a `direct` batch a file a `checked` operation wrote stays the caller's: that operation may carry caller
  text.
- The source written for a fill is the canonical source for history, recovery and replay.

### Incremental derivation

- Preparation is warm by default, and its work is bounded by the changed units plus their real affected closure:
  1. a changed admission configuration derives cold;
  2. an asset-only change updates the asset leaves and retargets the facts;
  3.one isolated source path derives that path alone. Isolated means, among other checks: a retained resolution index
    under the request's derivation context; no change in existence with importers or
    candidate hits; no outgoing module edges before or after; equal import nodes; unchanged semantic-reference targets
    at the path; and, when the path has importers or candidate hits, an unchanged public contract and classification
    surface and no query or Router action rows before or after. A public contract (`semanticDeclarationFactsV1`)
    hashes a function's or component's header (with body, named private declarations and imports if
    `mayReturnSolidPrimitiveV1`), else the node;
  4. otherwise the invalidation schedule (`semantic-invalidation-basis.ts`) runs to a least fixed point over
     `source-content`, `asset-content`, `dependency`, `resolution-change` and `semantic-reference` reasons. Every
     reason but `semantic-reference` propagates a `dependency` reason to the owner's importers along the predecessor's
     and the prospective resolution edges; a reference or cross-module call target that appears or disappears at a
     scheduled owner adds that target as `semantic-reference`, which does not propagate. Its owners are the affected
     closure; the checker's scope is the schedule. On a changed public contract, an importer re-derives (with its
     transitive importers) only if it binds a changed export or imports the module for effect; the rest re-key their
     rows. An export changes with its summary rows, existence or default binding, and with any declaration spelling a
     changed name (`changedPublicExportsV1`); a changed module atom (`"use server"`, a reference) changes every export.
- Resolution records both successful and failed lookups. Creating, deleting or moving a unit reconsiders every query
  whose candidate domain contains its path, so a new `foo.ts` reaches an existing unresolved `import "./foo"`.
- An edit that removes what another module imports is the author's mistake, never a missing proof. Cold normalization
  retains the import binding or named re-export, and owner preparation refuses it KST_UNRESOLVED_IMPORT `fix-import`
  (`refuseUnresolvedProjectImportV1`) before executable consumers join it. A bounded derivation reads outside modules'
  imports against current exports (`declImportResolves`) for KST_SERVER_FUNCTION_INVALID placement and support indexing; a broken one
  binds nothing until its module refuses.
- Capture admission (`enforceCapturePlanAdmission`) follows a client handler or element child into helpers of its own
  module, never into another module's helper body: an imported callable binds as its export. A verdict reads only the
  module and its imports' exports, which a changed export re-derives, so an edit to an imported helper's body admits warm
  as cold. Client placement of `process` (KST_CLIENT_READS_PROCESS) stays whole-project.
- A closure reaching the whole project derives warm over it, reports `wholeProjectAffected` and is no cold reason.
- A call session's preparation may derive from its kept candidate (`derivationBasis`): facts, owners, emission and
  checker start from it, Tier 0, `checkOwnerOutputsV1` and the checker cover paths affected since; impact, schedule
  (endpoint-based), transition outputs and style are the accepted revision's. A tip whose style kept the accepted
  accumulator (`accumulatorReset` `none`) settles it first, handing back any accepted compiler it took; a tip whose
  style reset the accumulator settles it after the step, which may continue its discovery and take its compiler ([Warm
  successors](styling.md#warm-successors)). A cold need yields. A step's candidate the checker refused after a complete
  emission, or the gate after a passing check, is kept (`keepRefused`) without checker candidate and never commits;
  successors check from the accepted proof. A checker-refused one keeps its handle's policy facts, style binding and
  handoff (a failure keeps nothing); when every row is KST_TYPE_ERROR outside `TS_RUNTIME_FATAL_CODES_V1` and no
  component query read of its interpreted client passes, at its call, an argument count its query's transport contract
  refuses (`breaksQueryArity`: that read throws KST_SERVER_OPERATION_INPUT_REFUSED `tuple-arity` before it sends),
  authoring gate-assesses it and, on allow or ask, attaches the assessment as `preview`, which no commit accepts.
- A missing resolution proof returns `cold-required` (`incremental-resolution-proof-missing`); the caller recovers and
  reassesses once. Preparation never falls back silently to a full derivation.
- A reusable unit is keyed by path, kind, content id, the seven authority ids, resolved dependencies and the normalized
  identity codec revision. Content hash alone is never a key. A successor shares the predecessor's unit at a path whose
  key, NF leaf and resolution and diagnostic rows are unchanged: the key holds the public contract id of each module a
  unit names, which a re-export keeps when the module behind it gains `"use server"`, while the importer's NF changes. A
  changed module normalizes again, also when its bytes equal an earlier revision's. A module holds only its own
  retained-callable rows; losing one, or changing a non-component one, re-analyzes the rows that read the module. On the
  isolated path, with no moved semantic reference or gained row, the roots are the module and the importers owning a row
  that lists one of its callables (`reachedCallables` lists reach through other callables too), analyzed over their
  outgoing import closure. The rows written back are those of the declarations whose rows read the module or reach such
  a row, by a call or a traced value. When one of those declarations lies in a module that is not a root, and on every
  other path, the rebind takes the whole import component. Effects analysis reads each module's retained-callable rows
  as the producer built them and does not derive them again; the producer reuses a closure's analysis, frozen as built,
  while its owner's node, site and each index entry and fact it read hold (`closure-analysis-memo.ts`).
- Warm server analysis (complete owner passes too; only an opening or a recovery derives all) reuses a part while the
  derivation context and its read modules' keys (with table imports) hold, and a root's closure while its read key
  holds: all it read but re-checked stores and looked-up collections, unreached function and class bodies, and
  statements the server module omits (components, module elements, route descriptors, client-lowered Router queries and
  actions, statements no server code needs) with their callable occurrences. Its operation row names no carrier and is
  versioned by `operationVersion`; it is reused while the closure, declaration, callable id, commit and activation hold.
  The host re-derives no issuer-signed row (store paths recompute) and checks its binding (references, declaration or
  inline site, transport, route) again only when its row piece, a route piece at its path, the root of a module its
  references name, those references, the activation id, or the server-record or ESM flags differ from a row whose checks
  passed (`operationRowKeys`); callable sets, pins and the declaration index are checked every time. The Router action
  and query census keep one part per module, reused while the NF ids and source text of the module and of the modules
  its resolved rows read (`view.reads`, transitively for actions) and the census-wide inputs (path sets; every query's
  record, target and contract, declared targets, preload routes) hold. Parts that do not hold are derived (the action
  rules: roots, transfers, KST_ACTION_TRANSFER_UNSUPPORTED, over the census modules they read; a reused query part replays its witness reads),
  then concatenated and sorted as the whole census, which is the frame's last one when equal to it; a refusal derives
  it whole, in cold order. The Router tree is reused while its witness rows and each read it recorded hold, the
  native data while its producer rows do (a cutoff hit takes both, below). The callable analysis carries the project's
  combined module stores and their summaries only when it read them, as a derivation without retention does; the next
  analysis that reads them recombines them.
- An affected owner pass takes the server attempt when an affected path touches the server
  (`globalOwnerRebuildRequiredV1`) or is a module the optimistic census reads, whose NF derives the witness's mappings
  and the checker's targets (one the predecessor's census read: a site's module, or an alias, re-export hop or
  declaring module on a vehicle path, `optimisticReadPathsOfCompileWitness`; or one that now holds a site), and under
  file pages when the generated route manifest changes: a changed route
  inventory, or an affected page whose default-export declaration, which names its route component, changed
  (`fileRouteStructureChangedV1`). An edited module the predecessor's image does not load, that holds a statement
  KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE refuses against the modules the server runs (`editedPathsWriteServerStateV1`: those the image loads or
  reads and, with a server NF record, those the server interprets), takes the attempt and always builds the artifact,
  whose check refuses it. An image that loads no authored module is never refused, nor under a server NF record is a
  module the server interprets, so these force nothing. Under CSR an **unchanged importer** (source text and NF id equal the
  predecessor's) counts only when its anchored routes, query and Router action use sites, calls, server-or-data calls
  or render edges differ. When nothing takes the attempt, one whose claim-partition key (its and its native closure's
  NF ids, import target slots and placements, admitted entities, native evidence and target paths) holds keeps its
  client partition and is not compiled; one whose key changed is tested as an edited path. An interpreted one's client
  unit is the session's, re-prepared on its own unit input key. Under SSR or a changed derivation context every
  affected path is tested as an edited path.
- The pass reads the client library roster by change (`installedRosterChangeV1`) from each edited module's roster part before and after (`clientModuleRosterSpecifiersV1`); a native witness, which always derives a Router tree, keeps `@solidjs/router`. An added specifier grows the predecessor's roster, linked by change as cold links it (`clientRevisionGrownLinkV1`) when the builder admits the roster and every root the old link served keeps its URL and export limit, since retained chunks import those URLs; else the complete pass, which reports a server refusal first, as cold does; a module's part counts when one of its statements projects and is empty when none does (only imports, directives, server functions, collection declarations and overload signatures, or a `"use server"` module), a fact of its own statements; a server-only specifier (`karst/db`, a capability) is in it when a projected statement reads its binding outside a server function's source; a specifier no counting module still names, one only a constant `import()` adds, or an edited module that reads a server-only binding in a statement holding a server function takes the complete pass, as do a successor whose native witness presence differs from its predecessor's and a module entering or leaving the server-only set beside an unedited client importer. Under `KARST_REUSE_ASSERT` the roster must equal its modules' parts (`checkRosterPartsV1`).
- When the attempt runs under CSR, the **carrier** (the entry, whose emission also replaces the generated owners and
  the entry) is `retained`, not compiled, while its source is unchanged and its key
  (`clientClaimPartitionCarrierKeyV1`: NF id, compilation facts, entities, native evidence, target paths, slots, and
  every native row its lane input reads, only through `claimPartitionNativeInputsV1`) equals its last emission's. The
  key's read plans, delivery and publication are its last ones while the census (deeply frozen) and data operations
  artifact are the same objects; a carrier whose key changed compiles its lane from the key's projection. A complete
  pass (restart included) keys its carrier on first read; under SSR or an entry change it is always compiled.
- With interpreted code the pass also takes the attempt when the edit can change an input of a server unit or a row of
  the native witness (`interpretedServerAttemptReasonsV1`): under SSR; on a changed client entry or derivation
  context; on a refused or cold successor stage, a module joining, leaving or switching server host, or interpretation
  turned off; when a module enters or leaves the server-only set; when server ownership or a server entry id changes;
  when an edited path is a module the predecessor witness read (`readPaths`) whose NF id or imports changed (what
  KST_COMPILE_WITNESS_INVALID admission compares; a comment edit keeps both) or there is no retained witness; when a work-item owner or
  affected path has a server unit before or after, or a server unit read its summary; and when an edited path uses a
  server function as a value, or an unchanged importer's such uses change (KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE). Otherwise the edit skips the
  attempt: the session carries the predecessor's server projection basis (`carryServerBasis`), the client transport
  plans from the predecessor's witness, Router tree and data operations, and the owner outputs keep the predecessor's
  server owner, NF record and effects.
- An attempt **carries the server owner** (no artifact build; the client takes the attempt's witness, Router tree and
  data operations; `serverOwnerBuildReasonV1`) when: no edited module forced it for KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE (above); its analysis is
  a cutoff hit (below) whose basis is the analysis the predecessor's client took; delivery is CSR with the same client
  entry, derivation context and module paths; only the witness-read and server-reference interpreted conditions fired;
  no module differing from the basis is in the predecessor artifact's canonical project or its owner's source,
  contributor, entity or carrier paths; and the data operations encode to the predecessor's bytes. Under ESM the path,
  configuration and data-operation checks carry it.
- An addressed server analysis reuses the provider's last projection (`server-analysis-cutoff.ts`) when the pins,
  configuration, addressed paths, rewrites, routing, route projection, HTTP roots and module paths are equal, each
  module keeps its imports, callable placements and lifted handlers, and one tier holds. **Text**: every changed
  module differs only in `JsxText` text, and the projection names no NF id the change replaced and no position in a
  changed module; it is reused whole. **Rows**: no changed module holds server code (server function, `"use server"`,
  execution or delivery directive, entity, route row) or is a source, contributor, entity or carrier path of the
  predecessor server owner or an HTTP file; it and each module whose resolved rows read it keep their server rows
  (view rows with owners and violations, declaration-index part, exports, imports) once the changed modules' positions are removed: spans dropped, and `occurrence`, `owner`,
  `call`, `scope`, `binder`, a target's `within` and `…occurrencePath` replaced by a stand-in that keeps the names the enclosing top-level statement declares and the
  occurrences' nesting and order, every other value verbatim; and the kept outputs (all but the witness, its query census and the optimistic targets) name no replaced NF id
  and no position in a changed module. A basis keeps the compared server rows of each changed module and reader for one set of changed modules: a comparison with the same
  set reads them (`service.server-analysis.cutoff.rows.kept`) and derives the basis side only for a path not kept. The position rows are then derived again in cold order
  (KST_UNRESOLVED_IMPORT, the action census and KST_ACTION_TRANSFER_UNSUPPORTED, KST_ACTION_PENDING_SIGNAL_UNSUPPORTED, the witness, KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE
  and KST_SERVER_MODULE_VALUE_READ_BY_CLIENT, the optimistic candidates), and each changed module's census rows must equal the basis's without positions. Both tiers
  re-register the rows, closures and policy analyses the projection's derivation read to the current project, and admit the witness, correspondences recomputed. Under Vitest
  (`serverAnalysisCutoffCheck`) every reuse also derives the projection and every kept row, refusing any difference. A hit takes its basis attempt's Router tree and data
  operations while the witness rows the tree joins and its reads of the changed modules and readers hold, and its closure when the tree was taken and the closure read no changed module's NF (audit: `KARST_REUSE_ASSERT`).
- Warm server emission (the same passes) reuses a module's emission while its source digest (covering its literal-only
  collections), classification, imports and resolutions, the re-export rows it imports through, exports, native
  references, emission options, derivation context and bare-import rule identity (the only guard on a dependency
  change) hold; it reads no other module's collections. Roster checks run every build. Route metadata keys every
  collection and is derived again on every complete pass but a relink.
- The join runs in order: fact derivation; a successor's early check ([Type checking](#type-checking)); owner
  preparation; checker selection, `stale` (refresh the snapshot) when its context differs from the request's; the
  checker verdict concurrently with style preparation, server and client emission, the catalog Tier-0 check and the
  owner-output check; the ecosystem check (emission must report the selected checker's roster); revision binding.
- Emission's owner outputs (client, server, NF, effects, capability receivers, ecosystem) complete the raw facts through
  one constructor, `withOwnerOutputsV1` (`project-revision-preparer.ts`), which also retains the raw fact snapshot they
  were emitted for. It first checks the outputs against the facts (`checkOwnerOutputsV1`, `project-owner-outputs.ts`):
  constructor provenance, client source modules and the server operation roster (over the affected paths for a warm
  preparation), the client carrier and server pins, the NF/effects selection, that each reserved capability import sits
  in a module an admitted executor owns (every import on each preparation, warm ones included) and the client ecosystem.
  Delivery, previews, policy facts (including each module's linked effect definitions), the analysis snapshot and the
  next warm preparation read them from `ownerOutputs`, for the prepared facts and for the predecessor's `acceptedFacts`.
- The catalog Tier-0 check resolves each JSX Element occurrence against the session's catalog membership, over every
  file for an opening or cold derivation and over the affected paths for a warm one, and refuses the first failing
  occurrence with KST_ELEMENT_BINDING_INVALID.
- When the project enables repairs, preparation applies them and derives once more; a second pass that still needs
  repairs holds with KST_INTERNAL_FAULT (`authoring repairs did not converge`). Which repairs exist and how they apply is [Authoring surface](authoring-surface.md)'s.
- Cancellation is checked between phases and returns `cancelled`; the checker's own signal never aborts, and an abort
  after it abandons the checked candidate. The client compile reads the signal after each reply. A stopped compile's sent
  jobs run out and their outputs are kept. An emission failure after an abort is `cancelled`. Staged facts are never published. After a checked verdict every non-success arm
  abandons the checker candidate and discards staged style; a failed cleanup makes it `held`, diagnostics unchanged.
- Preparation diagnostics refuse; system-fault and indeterminate-acceptance codes hold, at the top.

### Cold recovery and the analysis snapshot

- Cold work runs only for a named cold reason: opening, missing accepted or acknowledged facts, a context change, an
  observation gap, a missing style frontier, missing checker state, or a missing resolution proof. `recover` rebuilds
  the accepted fact snapshot (for a native basis also the acknowledged-ancestor one); the caller retries the request.
- Recovery trusts the head's type-check verdict from history: it passed under its derivation context, whose id binds
  the checker's compiler and installed declaration authorities ([Installed type verdict](#installed-type-verdict)) but
  not the realm, so a starter verdict native Node reached on the build host holds in a browser Worker. Recovery does
  not open the checker: it selects it under the basis's context with the prepared roster, holds unless the selected
  context id equals the recovered facts', and requires the emitted ecosystem to name the selection's evidence. What the id does not bind
  (`node_modules` drift under an unchanged lockfile, checker code without a revision bump) is outside the model:
  nothing re-checks the head for it, and an edit's check sees it only inside the edit's closure. A live accepted proof
  of the same facts and context is reused, and so is such an entry whose checker was never opened. Recovery keeps the
  head's `{acceptedRevisionId, facts, targets}` on its retained entry until a replacement or failed recovery; a
  checker reset leaves it.
- The open after recovery loads compiler state so the first edit checks only its own closure; it is not a re-proof.
  `openAcceptedChecker(signal)` adopts the kept inputs: it installs every document and the collection typings as an
  opening does, sends one diagnostic request for a generated declaration so the compiler builds its program, queries
  no document, and settles an `adopted` passing proof, which publishes `karst-env.d.ts`. A preflight finding or
  typings refusal on the head is drift and holds (KST_TYPE_CHECKER_FAILED); under `freshOpeningRequired`, `adopting` runs the
  complete check and holds its KST_TYPE_ERROR refusals as KST_TYPE_CHECKER_FAILED. Results: `opened` · `none` (the checker retains the
  accepted revision, nothing or another revision is kept, or a preparation, recovery or unsettled candidate holds the
  checker) · `held` · `cancelled`. A background hold shows only in `observe().warmReady`; under `authoring.warmUp:
  "first-use"` the first edit adopts and its result drops the KST_TYPE_CHECKER_FAILED, so only the whole-candidate check reports,
  with its repair, an error the drift causes. It runs after `authoring-ready` by default ([Warm
  work](project.md#service-lifecycle)), outside the host queue, one open in flight a second caller joins; `prepare`
  and `recover` wait for it before any checker call (`select` can close the backend; the provider has no lock), a
  caller whose signal aborts returns `cancelled`, and the open keeps its lifetime. It holds the mutation gate shared,
  since a dependency change closes the checker; a failure resets it and keeps inputs.
- A full check runs only for an opening, a `project-upgrade`, a derivation context change, a changed checker authority
  (`adopting` included) and every edit of a head whose adoption held, over the candidate, the last with the head's
  optimistic targets for modules the edit did not re-derive, so the edit that repairs the drift lands. Restart,
  same-context recovery, a reopen after reset or process loss, and `installed-checker-state-missing` adopt; a
  successor with kept inputs and no retained proof waits for an open in flight, adopts if none holds, and checks as
  its successor.
- A committed settlement makes the candidate's facts the core's head only when they pass its guards: the record is the
  current accepted revision, under the facts' derivation context, a successor of the head the candidate was prepared
  from, and its roots and correspondence agree with the facts. The facts of a restore and of a `project-upgrade`
  marked `startupConfiguration` (a start admitting a changed configuration without installed-authority drift, or
  the repair that lifts a history-sourced start held by such a change), both from the release-upgrade core, are leased
  to the core at that settlement and pass the same guards. A guard refusal
  changes nothing in the core: it releases the lease, which forgets the facts, and counts
  `gate.restore-facts.dropped`. Any other failure there discards the core's retained facts and counts
  `gate.restore-facts.failed`; both counters keep the restore name for either request. Either way the revision stays
  settled and the next change recovers the head (`accepted-facts-missing`). Of the upgrades, only one marked
  `startupConfiguration` keeps its facts: a start that admits a changed configuration, and the repair of a
  history-sourced start held by one ([Project](project.md#service-lifecycle), Held history-sourced start). Every other
  upgrade's are not kept. A release upgrade recovers its new head
  before it returns ([Project](project.md#create-upgrade-and-eject)), a start with installed-authority drift recovers
  after admitting it, and after a dependency revision or a library swap admitted as an upgrade the next change
  recovers the head.
- Retained facts are disposable and grant nothing: at most the current head plus one earlier head and the
  candidates whose lease holds; releasing a candidate's lease forgets its facts. Only a native reconciliation reads an
  earlier head, as its acknowledged floor; an older floor is `cold-required` `acknowledged-content-facts-missing`, and
  native recovery derives it and keeps it beside the head for the preparation that follows. The project's 128 MiB analysis cache, shared with the UI and server pieces, charges a
  snapshot 4 KiB plus, per semantic unit, 8 KiB and twice the unit's bytes, and fewer stay when they do not fit.
  Eviction changes only work, except that a native save whose acknowledged floor no longer fits beside the head is
  held. What a new head displaces goes once it is served, or before the core's next use.
- The analysis snapshot is written in its own transaction after one second of quiet or a thirty-second cap, never
  during a preparation or a write (operations phase through commit), on clean shutdown and before `karst upgrade`
  closes ([Project](project.md#create-upgrade-and-eject)); a failed write is ignored and the next start rebuilds. A
  flush reports its outcome (`AnalysisSnapshotFlushV1`): written, unchanged, stale, failed, or skipped (nothing
  accepted, or the head's facts not retained). The browser runtime's starter producer ([starter
  bundles](browser-runtime.md#starter-bundles)), whose inputs are fixed, fails the release build naming the missing
  part unless its flush wrote a snapshot binding the head's context with the normalization and the frame. Only the
  latest is kept. It stores derived state only: client compile units (each partition's browser and native SSR compile
  outputs, the island closure facts read from its browser outputs, its SSR owner link's scans and rename rewrites, and
  those of the browser whole-root or island link), the accepted server artifact's module emissions (each emitted
  module's source, edges, re-import facts, resolutions and entity statements), its module statement and operation-row
  pieces (`[path, moduleId, pieceId, callableId?]` rows, a module's statements in order and all naming its module id,
  each piece's bytes an entry whose id is the piece id) and route metadata (`[path, version, metadata]` rows), the
  accepted UI plan's owner pieces (`[path, piece]` rows), the server-analysis frame, and the normalization,
  referencing accepted source, assets and NF by id. The normalization holds the rewrite journal, for an accepted
  revision only `className-to-class` rows (auto-repair off refuses a missing import; on repairs the source). It is
  absent if normalization did not issue a file (`projectNormalizationSnapshotV1`). Each module's normalization unit
  also holds its KST_SERVER_FUNCTION_INVALID statement reach and placement uses, keyed by its own `karst/db`, `karst/storage` and
  `karst/auth` bindings, and its `process` and `import.meta.env` reads (`moduleAnalysisTablesV1`); restore seeds them
  after the NF id check, so the first save walks only the modules it changed. The project analysis part holds the
  last published units' environment names by projection and unit id. A module's closure analyses are one part
  (`closureAnalysisPartV1`), kept by id until an owner's first lookup reads it; an entry is reused when its owner id,
  key and reads replay (a declaration by issued content id). The frame is one unit (`project-executable-projection.ts`,
  encoded by `server-analysis-frame-codec.ts`): the complete executable projection, its rows' and closures' provenance,
  UI placement's component analyses and each module's Router render edges. A flush derives it over the retained
  contributions and the accepted placement's analyses, since a warm edit's projection covers only its addressed owners;
  a frame that fails to derive or encode is not stored and restart derives server analysis. Only the flush at the cap
  and a requested flush (a clean close on SIGINT, SIGTERM or a lifecycle restart, and a one-shot writer's) carry the
  frame, since it costs a complete projection and a whole-entry rewrite on the main thread; the flush after a quiet
  period leaves it out and the cap stays armed across it. A process killed outright keeps the last snapshot written; one
  without a frame restores the rest, derives server analysis cold (no result changes) and stores the frame at its next
  cap or clean close. Other entries are content-addressed, so a flush writes only entries the store lacks; the frame is
  one entry, written whole when it changes. A restart analysis part retained from an earlier flush keeps its id and
  source value, not its bytes; a flush encodes it again, and checks its id, only when the store lacks it. It never holds
  ASTs, process handles, checker or Tailwind instances. Another codec epoch is rebuilt, never migrated. A change to a
  restored analysis bumps `PROJECT_ANALYSIS_SNAPSHOT_EPOCH_V2`; `project-analysis-snapshot-epoch.test.ts` pins a digest
  of one fixture's stored tables and closure parts and of producer sources; any pin change requires the bump.
- History keys the snapshot by accepted revision id and record id; its root is at revision 24, and a root of another
  revision is refused and restores nothing. Restore requires it to bind the derivation context, and the owners built
  from restored compile outputs, server module emissions or restored facts to reproduce the accepted record's client
  and server artifact authority ids. The server id hashes the artifact bytes, which cover each restored module's
  source, re-import facts and project edges exactly; its capability names and package edges only as the union over all
  modules; and its schema import names and specifier resolutions not at all. Those restored values are trusted as any
  snapshot entry matching its content id is (below); warm edits reuse a restored emission by the same key and
  resolution check as an emitted one. A restore attempt skips the checks the artifact comparison proves equal and uses
  the stored server-analysis frame, module and row pieces, route metadata and UI owner pieces under one guard ([client
  delivery](client-delivery.md#compilation)); an attempt that used it is compared even without other restored values.
  A frame of another normalized revision, program or activation id, or UI plan choice, or one that fails to decode, is
  not used: the attempt derives server analysis and counts `analysisSnapshotsRejected`, as does one whose aggregates,
  closures or operation rows do not have the code's exact keys; nested records have no such check, so a changed record
  shape needs the epoch bump. A used frame replaces `projectExecutableProjectionV1` and the environment-read refusals.
  Restart therefore does not run KST_UNSUPPORTED_SOURCE_FORM, KST_VALUE_HELD_IN_MODULE_STATE, KST_UNRESOLVED_IDENTIFIER, KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE, KST_DUPLICATE_DECLARATION, KST_UNRESOLVED_IMPORT, KST_SERVER_FUNCTION_INVALID, KST_DUPLICATE_IMPORT_LOCAL, KST_DUPLICATE_TYPE_NAME, KST_HELPER_CALL_TARGET_UNRESOLVED, KST_SERVER_READS_CLIENT_ONLY_CODE, KST_CLIENT_READS_PROCESS, KST_STRICT_MODULE_READS_ENV,
  KST_INLINE_HANDLER_INVALID, KST_EMPTY_INSERT, KST_ROUTER_QUERY_SOURCE_INVALID, KST_ROUTER_QUERY_KEY_INVALID, KST_QUERY_CACHE_ACCESS_UNSUPPORTED, KST_ROUTER_FORM_BINDING_INVALID, KST_ACTION_TRANSFER_UNSUPPORTED, KST_OPTIMISTIC_MAPPING_UNSUPPORTED, KST_SERVER_MODULE_VALUE_READ_BY_CLIENT, KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE or KST_ACTION_PENDING_SIGNAL_UNSUPPORTED: they read only
  NF, authored source, resolved import bindings and admission configuration, which the accepted normalized revision
  and the derivation context bind, and the revision passed them. A change to what one refuses bumps
  `FINAL_DERIVATION_VERSION` (`session-authorities.ts`), which the `preparation-algorithm` authority and so the
  context id names; `refusal-corpus.test.ts` holds a case and a near miss for each and fails until it does. The same
  code also holds KST_INTERNAL_FAULT, KST_INLINE_HANDLER_ID_MISMATCH and KST_QUERY_CAPABILITY_INVALID, system faults that no authored input reaches, and KST_AMBIENT_AUTHORITY_FORBIDDEN, which
  complete preparation's server analysis never raises because it admits free call roots at runtime. A relaxed server
  unit's free call root outside its table (`queueMicrotask`) refuses KST_AMBIENT_AUTHORITY_FORBIDDEN in publish's linked analysis
  (`analyzeLinkedModuleFacts`, `publish.ts`), which complete preparation does not run, so the corpus admits it. Route
  refusals, the compile witness's check of the NF ids and imports of the modules it read (KST_COMPILE_WITNESS_INVALID) and the Router
  tree's own refusals run on restart. The Router tree and the native data rows are assembled from the restored witness
  and render edges. Declaration-index parts, callable-analysis inputs and inline sources are not stored: each is a
  pure function of its module, derived at its first read. Census parts are not stored; a restored frame's first warm
  edit derives them. The warm item `server-analysis-parts` ([warm work](project.md)) derives them after
  `accepted-checker`, over the accepted revision's frozen values, one module at a time, and stops on abort or once the
  accepted revision moves. Under `authoring.warmUp: "first-use"`, or for what it has not reached, the first edit reads
  the callable inputs and inline sources of every module and the declaration parts of the modules it analyzes.
  Counters keep this apart from restoration: `service.server-analysis.modules.restored` counts a module with a part
  decoded from stored bytes, `parts.adopted-lazy` and `parts.assembled` count what a restart left underived and what
  it assembled, and `parts.materialized` and `modules.materialized` count those first reads. A restored closure holds
  no read key (above): the first edit to a module it read analyzes it again. The artifact references each module
  statement and row piece by its id. Every field of a UI owner piece joins the plan the UI artifact encodes, and the
  server artifact names that UI artifact; plan rows are sorted by site, so the seal also requires a piece's rows to be
  its owner's declarations, crossings and regions, in order. A served route's fields and each module's entities reach
  the server artifact. A handler's module is replaced at publication and a record entry's route drops its handler, so
  adoption requires each route's path, export, handler module and id to equal the module's derivation. A route the
  artifact does not serve reaches no id: a module with one stores no row and derives its metadata on restart, and an
  adopted module with one rejects the attempt. A restored piece, route or closure part enters the process caches, under
  the key a cold derivation retains it by, only once recovery accepts the attempt; the rejected attempt leaves none
  behind. A snapshot that fails to load or bind is not used (recovery runs without it), nor is a stored list, unit or
  row that fails to decode (the rest restores); each counts `analysisSnapshotsRejected` once and reruns nothing, except
  a closure part that fails to verify or decode, a miss (`nf-core.closure-analysis.parts-rejected`). A refused or held
  result after restoring (any throw while emitting restored modules, or any failure after reading a stored closure fact
  or after using the guard), reruns fully cold and counts `analysisSnapshotsRejected` in the work report.
- A snapshot entry that matches its content id is trusted as the output of the producer that wrote it. Each entry is
  read and verified once (`decodeProjectAnalysisSnapshotV2`) and decoded into the same objects a cold derivation
  produces, which the owning modules' restore entry points register as authentic. The restore guard compares only what
  reaches an artifact id, and a frame's operation rows and source paths, compile witness census, bindings, read
  modules and correspondences, native server reference projection, native action records, roots and emission, UI plan
  and render edges on the way to a query read do. These frame values reach none of them and are covered only by the
  entry's hash: callable closures with their effects, envelopes, reach and imports, including inline closures, and the
  callable analysis snapshot; each row's contributor paths, read by the server contributor projection
  (`project-server-contributor-projection.ts`), and the row-by-closure map; the query reference projection, the
  witness's source authorities, action roots and action uses, and the query callables; render-edge reads and render
  edges leading to no query read; UI component analyses; and optimistic check targets. A wrong one is restored
  silently until an edit reads it (BACKLOG #1402). The root and every entry are hashed. Restore
  decodes NF from accepted history and does not parse, normalize or compile again (`restoreProjectFactAnalysisV1`).
  The snapshot never certifies acceptance or freshness.
- Recovery requires the rebuilt owners' client and server artifact authority ids to equal the record's, holding with
  KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH otherwise. That check runs on every recovery that rebuilds owners, cold or from a restored snapshot; a
  native observation-gap recovery that reuses the retained checker's outputs rebuilds none and runs no check.

### Native reconciliation

- Capture (`portable-workspace-snapshotter.ts`) selects `.ts`, `.tsx` and `.css` sources (not
  `.d.ts` or `.module.css`) and [project assets](project.md#source-modes) under `src/` and
  `public/`. A pass lists every directory and `lstat`s every entry once; a capture is two equal
  passes (the folder at their boundary), a verification one pass equal to it; a later write is the
  next scan's. A pass reuses earlier-read bytes of a file whose stat fingerprint is unchanged since
  a pass that read it while its mtime and ctime were two seconds older than that pass's start. A symlink or other non-file invalidates the scan; an error holds.
- The Chokidar monitor (`native-chokidar-workspace-binding.ts`) audits every 30 s and hints again 75 ms
  after the last `change` (its 50 ms throttle drops one); while the status judges the last capture, that
  hint reconciles only if verifying it fails. A continuity break makes `captured` `observation-gap`
  `cursor-lost`; `CHOKIDAR_USEPOLLING` selects timer-only capture. No hint proves unobserved bytes.
- A hint starts a capture at once; hints during a capture rerun it after it settles. This includes a
  refresh another caller started (start, resume, a direct refresh): one requested after that run left
  the queue joins it and runs once more after it, changed-only if every join was; one requested before
  is covered by its capture (full if any was). There is no debounce or multi-file grouping: writes one
  capture reads share a candidate; separate stable writes give separate candidates and accepted heads.
- A capture is unchanged only when its ref equals the acknowledged one; equal content at a newer generation re-advances
  the acknowledgement, or, behind a newer accepted head and newest known (below), becomes the status's workspace.
- A refresh reconciles a newer save in the same run in two places: when verifying a capture whose
  acknowledgement is exact finds the folder changed, and when the check before committing a ready
  candidate does (the candidate is released first). It captures the folder once more and
  reconciles that capture. It does not recapture, and ends with no diagnostic, when the new
  capture would equal the superseded one, or when the binding is paused or closed.
  After the decision to recapture, a pause or close seen before the recapture or before its
  assessment ends the run with no diagnostic; once assessment has started, the commit proceeds.
- Every other path that finds the folder changed after it advanced an acknowledgement (accepted
  installation, post-commit settlement, a generation advance over equal content, a retained
  prospective acknowledgement, identical content after observation-gap recovery) ends
  `acknowledgement-required` with no diagnostic and leaves the save to the next refresh. A change
  before `confirm` commits ends `stale` with a diagnostic: the confirmation no longer names the folder's content.
- The binding submits a `native-reconciliation` request, never a Source Change diffed from the accepted head.
- The preparer reconciles three ways: the acknowledged content as common ancestor, the accepted
  revision with the accepted transitions since the acknowledged head, and the saved revision.
  Disjoint changes fold, identical changes coalesce, and overlap holds (KST_PROJECT_CHANGE_INVALID) with
  `resolve-native-overlap` choices `keep-workspace`, `accept-session`, `manual-combination`.
  Missing transitions or an unknown origin never become a deletion or an overwrite.
- No acknowledgement is `cold-required` `acknowledged-content-facts-missing`. An observation gap
  enters native recovery, then preparation.
- A durable acknowledgement whose workspace names a later binding incarnation than the live lease
  means the lease metadata was rolled back beneath it. The binding holds with KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED
  `durable-acknowledgement` `future-binding-incarnation` before reading any acknowledged content;
  nothing is reconciled or installed.
- The acknowledgement advances only forward: incarnation, then generation; an equal generation
  requires an identical ref; the head keeps session and WAL epoch with a non-decreasing sequence. A
  store instance verifies each blob it names once (readable; sources UTF-8), so a blob lost after
  its check surfaces at the next process's first advance or the next load that reads it. Advances
  are serialized per attachment and written atomically; a failure keeps the prior record. The
  opening's installation writes the first one. An advance to a new head syncs history first
  ([Physical store](accepted-history.md#physical-store)).
- After a commit the binding publishes the record (phase `assessing`), then settles the
  acknowledgement, which the source step queues behind: delivery and serving may precede
  `synchronized`. A source step for a verified record and capture only re-checks the folder.
- A commit whose prospective content differs from the captured content ends `acknowledgement-required`, and accepted
  content is installed into the folder (`installAccepted`, `bounded-local-dogfood-installer.ts`). Installation writes
  only when the binding's last capture equals the saved revision the delivery intent bound when its candidate was
  built, or holds, at its attachment and incarnation and a higher generation, the newest content the binding knows is
  there from an earlier revision of the plan's session and WAL epoch, which the plan then expects: its last
  installation while that head is later than the durable acknowledgement's, else the acknowledged content, and none
  from an installation's first write until a recapture shows the target or unchanged content or an acknowledgement
  lands; after a landed write, a capture of the acknowledged content holds KST_SOURCE_INSTALL_HELD `partial`. A refresh
  first re-acknowledges an installation whose acknowledgement failed. After a restart (a new incarnation) such a
  delivery holds KST_SOURCE_INSTALL_HELD (`new-plan-required`) until repaired by hand. Otherwise nothing is written,
  and the folder's content (an undo or revert included) is a save that stays on disk for native authoring to reconcile.
  The installer then requires the binding's workspace to be the expected revision and a stable double scan of the
  folder to reproduce its content id, rescans the whole folder and checks each path's expected content before writing
  it, and writes through a temporary file and `rename`. A difference before a write holds with KST_SOURCE_INSTALL_HELD
  (`basis-stale`, `external-writer-observed`, `partial`); a difference in the final scan holds `indeterminate`.
- With confirmations enabled, a candidate that needs confirmation is held `awaiting-confirmation`,
  and project status reports `{kind: "required", patchId, candidateKey}` with the assessment id as
  `patchId`. `karst confirm` answers `stale` unless the binding's current candidate key equals
  the named one; the binding then requires the assessment to be current and the folder unchanged
  (`stale` otherwise) before it commits. While a file-change hint is not yet covered by a capture,
  the binding reports `assessing` and no confirmation.
- While the binding is paused for an agent writer it captures and reports saves but never authors.
  Writer modes are [Project](project.md)'s.

### Correspondence

- Preparation runs the declaration and authored-site matchers once per edit over the whole project
  ([NF / IR](nf-ir.md) owns them). Policy, plans, authoring checks and release upgrades all read
  that one result.
- Unresolved or ambiguous correspondence yields complete remove and add rows and the informational
  KST_AUTHORED_SITE_MATCH_AMBIGUOUS; it never refuses, holds, asks for confirmation or delays activation.
- Correspondence pairs sources only; it never authorizes state transfer. The retained index is
  [Accepted history](accepted-history.md)'s.

### Gate assessment

- `assess` runs in order: abort check; authentic handoff (else `held`); the occurrence matches the
  prepared request (else `stale`); handoff verification; abort check; policy over the bound policy
  facts; diagnostics from facts, style warnings and policy, sorted by canonical bytes and
  deduplicated; the assessment. Any thrown fault is `held` with KST_AUTHORING_COORDINATION_FAILED.
- Handoff verification requires authentic owner outputs, and the basis `opening` for an opening or
  `accepted` naming the occurrence's predecessor otherwise.
- The projected occurrence must echo the prepared occurrence request id; the gate never accepts an
  occurrence, head or accepted revision id the preparer supplied.
- Policy facts bind the prepared fact snapshot; the policy reads no source and no mutable cache.

### Policy and confirmation

- Current diagnostics refuse. An opening allows with no reasons. A successor's reasons are sorted;
  with confirmations enabled they require confirmation, else KST_ADMISSION_REASONS_REPORTED carries them on an allow.
- A confirmation binds one assessment id, is consumed with its attempt before publication (no
  replay) and never transfers to another assessment: a streamed preview's consent carries to its
  save as a new one ([Authoring surface](authoring-surface.md#mutation-and-recovery)). An `allow`
  accepts a confirmation only when it carries row rules or renames.
- `admissionReasonSubjectsV1` lists each reason's `{reason, key, label}` subjects from the verdict's
  rows; an object's key is its accepted row's (an updated one's counterpart's), stable at one basis.
  A preview without `confirmation.subjects` (no live plan or port; a reason has none) covers none.
- Misfits are counted outside the gate, by the source-target and restore paths in project-service,
  against a fresh read of the realized database at every attempt; row rules and renames enter the
  admission proof. What a misfit is, that it forces confirmation, who may answer, and the misfit and
  rename diagnostics are [Data](data.md#shape-transitions-and-cleanup)'s.

### Commit handoff

- Commit runs inside the Session FIFO and only on an owner-retained attempt; a copied or decoded candidate is never
  authoritative, and the attempt is consumed before any publication work, so a second commit of it refuses
  `preparation-changed`. It requires the same accepted revision, record, head and derivation context (else `stale`), an
  assessment that still names the prepared id, the projected occurrence and the coordinator's policy basis (else
  `assessment-changed`), and a matching confirmation (`missing-confirmation`, `confirmation-mismatch`). Owner-retained
  results are reused; nothing is prepared, projected or assessed a second time. An attempt kept live between operations
  (`keepProjectAuthoringAttemptV1`, a preview candidate held for its call's save) never blocks other work: the
  lifecycle's next assessment or recovery, from any caller, first releases it and tells its keeper; taking it
  (`takeKeptProjectAuthoringAttemptV1`) and that release are synchronous, so exactly one of them gets it. `commit`
  may take revision metadata, which preparation never reads, in place of the candidate's.
- The coordinator builds the admission proof and, in serving mode, the delivery intent, and gives history the project,
  projection, assessment, style publication and normalized tree (read only where the head lacks it) in one `commit`.
- Settlement is `committed` when history accepts; the coordinator takes history's record as
  returned, since history is its only writer and binds it to the projected occurrence. Once history
  accepts, the result is never `held`: a throw after acceptance is `held-after-commit` at stage
  `commit`, and a failed settlement `held-after-commit` at stage `settlement`; either carries history's
  record. Every other outcome or throw, and a released attempt, settles `not-committed` and discards
  the prospective style frontier and checker candidate, and a failed settlement then turns the
  result `held`. A consumer delivers a held-after-commit's record and reports its diagnostics.
- A refused COMMIT is history's `held`, and nothing is accepted; a delivery failure is
  [Client delivery](client-delivery.md)'s and never reported as keeping the previous head.

### Type checking

- One checker per project service, bound at startup: `admission.typeChecker` (`strada` or `tsrs`),
  else the profile default, tsrs everywhere but the browser runtime (`typeCheckerForConfiguration`,
  `definition.ts`). It enters the configuration digest only when it differs from the profile
  default. A changed selection changes the derivation context, and startup re-admits accepted source
  with a complete check. A refused re-check holds the start with KST_STARTUP_UPGRADE_HELD
  `type-checker` and its own refusal rows until a repair passes: a folder save (`sourceMode`
  `folder`), or the project agent's draft edit (`history`)
  ([Project: Service lifecycle](project.md#service-lifecycle)).
- Both checkers come from the installed `karst` release at exact pins, never from the project's
  dependencies. tsrs's executable is in its host platform package (`@tsrs/<platform>-<arch>[-<libc>]`),
  found from the installed `tsrs` package; a host it has no platform package for holds with
  KST_TYPE_CHECKER_FAILED, and no other checker substitutes.
- The checker runs as an LSP process over stdio. The handshake requires server name `typescript` and the exact
  version; for tsrs that is the TypeScript base it reports (`7.1.0-beta`), and the authority records both the tsrs
  version and that base, so a TypeScript build reporting the same version never shares tsrs's authority. It reads a
  scratch directory holding the authored sources, the generated declarations and the collection typings, with
  `node_modules` linked to the installed tree; declarations are read on demand, never copied. Options are fixed:
  `strict` with `noImplicitAny`, `noEmit`, `skipLibCheck`, target ES2022, `module: "ESNext"`, `moduleResolution:
  "Bundler"`, `moduleDetection: "force"`, `allowImportingTsExtensions`, `jsx: "preserve"` with `jsxImportSource:
  "@solidjs/web"`, `lib: ["ES2022", "DOM", "DOM.Iterable"]`, `types: []`, plus `paths` for typed vendored URL imports.
- Implicit `any` is allowed: `IMPLICIT_ANY_TS_CODES` are dropped; other `tsc --strict` refusals (TS7009) stay.
- The generated declarations are `process.env` and `import.meta.env` (read-only `string | undefined`
  values; only `PUBLIC_` names on `import.meta.env`), a `*.css` module declaration, the file-routes
  module under file pages (`routing.pages: "files"`), and the collection typings. A vendored URL import
  without types is declared as a shorthand ambient module, so its uses are typed `any`.
- An authored `/// <reference types>` directive refuses KST_TYPE_ERROR (`authored type reference ... is not supported`) at
  preflight; that document is not checked and its path holds the accepted one. `/// <reference lib>` is allowed.
- The checked document is the authored source plus compiler-only witnesses (`witness-renderer.ts`): component-result
  checks and optimistic-mapping checks, inserted without moving authored text and mapped back to authored coordinates. A
  witness that cannot be placed refuses KST_OPTIMISTIC_MAPPING_UNSUPPORTED `unsupported-template`. A module whose
  optimistic-target digest changed (a view key, query result or action contract edited in another file) is re-sent as
  `changed` though its own bytes did not change.
- Errors and warnings in authored files are KST_TYPE_ERROR; errors elsewhere, without a location, or a missing
  `karst/catalog` are KST_TYPE_CHECKER_FAILED and hold. The message is the checker's plus four hints: a missing `A`,
  `Link` or `NavLink` export of `@solidjs/router` (TS2305, TS2724) appends one for `<a href>`; a Promise read in a
  component's JSX outside handlers (an intrinsic or flow-component attribute valued `Promise<…>` where no function fits,
  or TS2339 on a `Promise<…>`, which on a `<Show>`/`<Match>` callback's value traces to its `when`) leads with one to
  add a `createMemo` (`promise-read-hint.ts`), dropping repeat rows on the read and a hinted `<For>`'s `Accessor<any>`
  item rows unless it has `keyed`; a call, in the same JSX, on that component's `const` holding a Promise from a call
  (TS2349, `const rows = tasks(); … rows()`) leads with one to wrap that call in `createMemo`, dropping later rows on
  the same `const`; a relationship key used like a stored field (`relation-hint.ts`) leads with one to filter its stored key
  (`class: { equals: id }`, TS2353 on `Where<"…">`: `classId`) or to nest its fields under `select`
  (`volunteer: { name: true }`, TS2353 on `{ select?: Select<"…">`: `volunteer: { select: { name: true } }`).
- A program-wide error (configuration, options, a missing standard library, global diagnostics) is
  never a clean verdict; it holds with KST_TYPE_CHECKER_FAILED `program-wide TypeScript errors`. Strada fails every
  request while one exists. tsrs reports none over pull diagnostics, so its backend checks at start:
  every configured library and every library it references through `/// <reference lib>` must exist
  beside the tsrs executable, then one `tsrs -p <workdir>/tsconfig.json --noEmit --pretty false` run
  must exit 0; its output lines are the reported errors. Either failure holds the backend's creation.
  Both run before any source is written, so a process skips them for a configuration (authority,
  installed root, executable and vendored URL types) that already passed; an injected launcher always runs them.
- A successor sends deltas with `affected` invalidation from the accepted proof or, derived from a tip, from the tip's
  pending verdict-ok proof: the change and affected closure since the tip, over its documents and targets. It supersedes
  the tip, which can no longer settle; touched paths accumulate, so the chain settles as one; a refusal abandons it, and
  the tip's next successor checks from the accepted proof. Under `KARST_REUSE_ASSERT` each chained check is compared
  with a complete one on a fresh backend (`auditChained`). Changed collection typings (per candidate;
  KST_COLLECTION_DECLARATIONS_INVALID `fix-collection-decl` refuses, other failures hold)
  add the modules that can read an affected collection. The provider keeps the basis candidate's per-collection typings
  entries (`emitCollectionDtsV1`). A collection is changed when one side lacks it or its `KarstCollectionRegistry` or
  `KarstCollectionTitles` entry differs, and affected when it is changed or a relationship or join field of it, on
  either side, names an affected collection (`affectedCollectionsV1`). A change elsewhere in the file (the blob
  capability), or no retained entries, affects every collection; a change only to the `karst/db/schema` block or the
  `// Projection:` line affects none, and reaches the `karst/db/schema` importers, which are never narrowed.
- The added modules are: an importer of `karst/db` or `karst/db/schema` whose normalized module names an affected
  collection or cannot be narrowed (`collectionTypingsUsesV1`); a module naming `KarstCollection*` or holding a `\u`
  escape; and their transitive importers. A module is narrowed when it reaches `karst/db` only through named value
  imports of the operations, `collection` and `transaction`, every reference to one is a call's callee, and each
  operation call has no type arguments and one object-literal argument whose single `collection` member is a string
  literal, as is each `from` of a `rollups` member (`rollups` and each entry object literals). Its set is those
  literals and its `collection(...)` names. The release build refuses any other declaration reading the typings.
  Project-installed packages and vendored URL types are not scanned: a module that imports one exposing the typings (a
  re-export of `CollectionName`) and `karst/db` is re-checked only for its own `karst/db` calls.
- A created module the template proof covers is queried only when it is in that added set. A lib reference change, a
  changed module with a `declare global` block before or after (its globals reach modules that do not import it), or no
  dependency index, forces `complete`. A type error refuses (KST_TYPE_ERROR).
- A successor but an opening, upgrade, restore, relink or audit shadow, under an unchanged context and checker with no
  open owed and no changed path owning basis optimistic targets (`gate.checker.early.declined`), sends its check
  (`earlySuccessor`) under the basis targets before owner preparation. A hold, a cold check or owner targets keeping
  its roster adopt it; others abandon it and re-check from the accepted proof (`checker-recheck`). Other owner exits
  await and abandon it; if both refuse, owner rows report.
- Loss of the checker process holds with KST_TYPE_CHECKER_FAILED. The next change adopts the head from inputs recovery
  kept ([Cold recovery](#cold-recovery-and-the-analysis-snapshot)); with none, it is `cold-required`
  `installed-checker-state-missing`, recovery keeps them without re-accepting history, and the retried change adopts.
  A `reset()`, or an accepted candidate forgotten while the backend is open, leads the next change the same way.
- After acceptance and after a recovered revision's open the checker publishes `karst-env.d.ts` for
  that revision into a folder-sourced project root; a restart writes it only at that open, and
  nothing on the restart path reads it. A failed or `obsolete` publication closes the backend and
  forgets its accepted state: the commit settles `held-after-commit` with the accepted revision and
  the diagnostic, the preparer does not retain that revision's facts, and the next change recovers
  and adopts it. A changed checker authority opens the checker with a complete check.
- Fill expressions are checked by a second process on the same selected checker with a fixed
  `karst/db` roster (KST_TEMPLATE_FILL_TYPE_MISMATCH, KST_TEMPLATE_FILL_SCOPE_MISMATCH). A held check leaves the slots uncovered.
- In the browser runtime the Strada server runs as a browser-runtime Worker and reads the installed
  packages through the shared filesystem by link.

### Interpreter preparation

- The preparer owns the affected set; the interpreted pass consumes its work items (`project-owner-provider.ts`). Only
  `@karst/nf-interpreter` mints units.
- A module is re-prepared for its own `source-content` or `asset-content` reason, or when its canonical input key
  changes (profile, resolved imports, owned rows, entries, external targets, cross-host, operation, query, action,
  server, site and query read rows, initialization dependencies). Its importers are reconsidered only when its
  reader-visible interface summary changes; module-private cells are outside it. The loop runs in the predecessor's
  initialization order; a module without a position there (an added module) runs just before its earliest importer, so
  the importer reads its summary on its first preparation.
- One issuer unit store per owner provider (`InterpretedUnitStoreV1`) records each unit preparation by projection
  context, module path and input key, with the basis answers it read (ownership, resolution, declarations by NF id;
  with effects, callee signatures, bound modules' NF ids, collection reads), at most 4 per key and 4,096 keys. Any pass
  takes a dirty unit, with its effects, from the first entry whose answers hold now (audit: `KARST_REUSE_ASSERT`).
- Other work items: with `routing.pages: "files"`, a changed route inventory, page or root file adds a
  `semantic-reference` item (source `virtual:file-routes`) for each route root whose module id changed; server route
  modules are volatile on every successor; a module entering or leaving the server-only set is a work item; a changed
  host-binding inputs key (installed libraries) refreshes every unit's rows.
- The interpreted client transport (`InterpretedClientTransportV1`, `interpreted-client-transport.ts`) holds what the
  client producer binds server calls by: stubs, module-scope record names, file remaps, the server identity table and
  site roster. A cold image projects it from the compiled lane input. An addressed edit builds no lane input: it admits
  the compile witness against the modules it read (KST_COMPILE_WITNESS_INVALID), takes the server attempt's admitted references, Router
  tree and data operations (on a skipped attempt, the predecessor's), and joins one contribution per client module,
  planned from its input record alone (`clientModulePlanV1`, `ClientModulePlanInputV1`). The attempt checks those rows'
  rosters; with the witness admitted, every row names the current source. The transport runs the per-module checks
  (KST_DUPLICATE_LOCAL_BINDING, KST_RESERVED_BINDING_NAME, KST_UNLOADABLE_IMPORT_SPECIFIER, planner lookups) and the Router preload owner check; the compiled lane runs its own for
  the partitions it compiles. A retained carrier ([Incremental derivation](#incremental-derivation)) runs none: each
  reads keyed or attempt-checked rows, and its key derivation runs the census, delivery and publication checks.
- The provider retains each module's contribution and derives it again only when its key changes: the module's path, NF
  id and import manifest and its input record, whose server rows name callables by callable key, not by reference id or
  version, so a server function's body edit leaves its callers' keys equal. A complete preparation hands the provider
  the plan inputs and plans of its lane input (`adoptPlans`); the next edit builds a module's contribution from that
  plan when its key equals the lane's (the edit plans the barrel-applied project, `clientCompiledProjectV1`). Under
  Vitest (`interpretedTransportCheck`) every edit also builds the lane input and refuses a differing transport.
- The interpreted client transport's read rows (`NfQueryReadRowV1`, `interpretedQueryReadRowsV1`) are derived once per
  edit for the whole project: one per census component use that has a delivery row, keyed by its use-site id, at the
  census `sourceUse.occurrencePath`, grouped by its owner module. An edit takes the delivery rows from the server
  attempt's artifact, a cold image from its lane input (`deriveNativeActiveKeyDelivery`); the agreement of reads, plans
  and census is the attempt's to check. The client views keep every authored statement at its index, so the census path
  names the read in the unit's module NF; the producer drops a row whose path names no `Call`, `ChainCall` segment or
  `Ident` argument below a module-level component there (`nfQueryReadSiteV1`), and that read runs unclassified. A
  compiled owner link plans no managed read of an interpreted owner.
- The interpreted basis is retained in memory per fact snapshot, once the client projection succeeds and the server
  projection succeeds or, on an edit that skips the server attempt, its basis is carried from the predecessor
  (`carryServerBasis`; a cold stage has none to carry). An empty interpreted set retains an empty basis. Otherwise the
  next successor is cold `retained-basis-missing`.
- Server ownership is reachability over the reference graph, recomputed incrementally; a changed entry identity marks
  the client units that call it. An operation or query identity the client transport no longer issues marks the client
  units naming it; an operation the transport newly grants at a module's scope (a client starts calling a server
  function) marks that module, whose unit carries the grant as an operation row. A module whose read rows the transport
  changes marks that module, though another module's edit made the change (a query's identity, a route's active leaves).
  A collection-roster change marks every server unit volatile. A server unit's effects analysis reads the roster only by
  name, so the basis records, per unit, each collection name it looked up with the declarations that name read
  (`collectionReads`); a unit whose other inputs are equal is prepared again only when one of those names reads
  differently, including a name that read nothing before. The linked analysis cache reuses an analysis on the same rule.
- A top-level statement that declares nothing runs, in source order, on each host that needs it
  (`partitionStatementIndices`, `deriveNfProjections`). The client runs every one outside a `"use server"` module. The
  server runs every load-time statement of a `"use server"` module, and elsewhere one whose reach, not through a
  `"use server"` function, holds a server-owned declaration or a binding the ESM image runs (a `"use esm"` module's, or
  a compiled-server module's), so `m.set(...)` on a map a server function reads, `alias.x = 1` where `const alias = cfg`
  and a server function reads `cfg`, and a load-time `bump()` whose `bump` writes one run there, and own what they
  reach. A variable whose initializer is not a function (`const ok = m.set("a", 5)`) joins the server by the same reach
  while staying client-owned. A route declaration that runs no project code at load (only Router code) is no such
  variable: `const Router = createRouter({ routes: [{ component: Page, preload: () => load() }] })` or
  `defineRoutes([...])` only names its components and functions (`inertRouteDeclarations`), so `Page` and its actions
  stay in the browser. The server also runs every statement that declares nothing of a module whose declarations are all
  server-owned, which no client unit runs. A browser-only line beside a `"use server"` function
  (`window.addEventListener(...)`) stays off the server. An application's server NF record has a unit only for a module
  the server runs something of (`interpretedServerUnitPathsV1`): one with a server-owned declaration or a server-run
  statement, one with a reserved capability import (its unit is that import's receiver), and, transitively, a module one
  of these imports for its load-time effect (`import "./x"`). So a `"use server"` module imported only for its load-time
  effect runs, and a client-only module has no server unit: its edit leaves the server record id as it was. A module
  gains or loses its unit on the edit that changes one of these, warm as cold. An interpreted module without a unit
  stays interpreted: no candidate row names it as an ESM export, and it is no root of the ESM server image. The image's
  analysis project (`canonicalProject`) is the server contributor projection, as an ESM image's is: the operation and
  callable closures, emitted ESM modules and collection owners, so a client-only module's edit leaves the server
  artifact as it was. An image built without server analysis keeps the complete project; one whose analysis found no
  operation, collection, closure or emitted module carries none. A program's server record keeps a unit for every
  module. Qualification takes the server's choice of these statements from the unit body; the client's it derives. The
  ESM server image decides per module from that module's code alone, and loads only modules server code imports; a
  statement of another module that changes state the server reads refuses KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE ([Server
  execution](execution.md#server-execution)).
- A unit embeds no other module's NF or contents, no site roster, no external target digest and no
  host value, so equal inputs give equal ids and an edit back returns the earlier unit.
- Record effects are composed from the units' effect rows, recomputed only for changed units.
- Units and records are prepared and issuer-qualified before acceptance; serving waits for them.
  Unless the predecessor state or the request's coverage exempts an unchanged unit, issuer qualification visits only the units a record update changed. It keeps a compatible
  predecessor's execution profile, digest and admission host registry while the profile input (header, module
  profiles, host bindings, grants) is equal, else encodes only changed rows; with none, every row.
  Hosts install received units and qualify the record without preparing ([NF IR](nf-ir.md#linking));
  delivery of changed units is [Client delivery](client-delivery.md)'s.
- Programs use the same unit and record preparation; at activation external targets are rewritten
  for the served image. What a covered program fill skips is [Catalog](catalog.md#covered-fills)'s.
- Selection, profile and linking refusals are KST_EXECUTION_PROFILE_UNSUPPORTED with a closed reason.

### Effects

- `@karst/nf-effects` infers effect edges per callable. Database and collection calls are decoded
  into read and write edges per entity and field; payload expressions are still interpreted, so a
  capability call inside one is not lost.
- Every edge carries a precision tier: `exact` (an entity field or capability path), `entity`
  (aliasing degrades a field to its entity), `envelope` (computed access, unknown callees and
  unmodellable binds; a reach into foreign code charges every grant the module holds at this
  tier). Edges dedupe by kind and subject and the most precise tier wins; a laundered capability
  widens toward its envelope and never disappears.
- `db.*` is the wildcard data subject: unresolved table values decode to it; it covers all entities.
- With `admission.effectsAnalysis: false`, `openProjectCallables` (`nf-effects/src/open-authority.ts`) replaces
  `analyzeProjectCallables` in authoring and in app-host re-derivation, and interpreted unit facts skip
  `analyzeLinkedModuleFacts` and ESM export summaries. Every root gets one constant open authority (`reads ctx.*`,
  `reads db.*`, `writes db.*`, envelope tier; an empty direct slice; a roster of every capability root). Its closure is
  the root's reference reach: reached declarations, nameless statements (`reachedStatements`) and the table and Drizzle
  operator imports reached code names, and its operation version covers those ids (`closureReachableIds`). A
  server-module route no root names (a callable-less export no client calls) gets the same authority with its module's
  table and operator imports. Reached server code with an `import()` other than a constant `import("karst/db")` refuses
  KST_UNSUPPORTED_SOURCE_FORM, as analysis does. The open authority states no fact, so consumers that read one take the mode instead: the
  commit-mode crossing check (KST_COMMIT_MODE_CONFLICT) and the query census `effectful` refusal do not run and decide at run time,
  policy callable facts carry no effects, and the preview leaves signature axes `unknown` under one declared limitation
  that opens no gap. Under `writes db.*` the host prepares every selected table's insert context before a route runs
  (`routeShapeEntities`), so `create` and a Drizzle insert need no per-entity edge. Lexical call facts feed only effect
  rows, so the `unresolved-edge` KST_EXECUTION_PROFILE_UNSUPPORTED check does not run.
- An authored object, array or function becomes foreign-held when code the analyzer cannot read
  receives it: as an argument of an opaque call or nested in one, as a value an escaped callback
  returns, as a value written into a foreign-held object, or as the receiver of a method that code
  runs. That code may replace or add members at any later time, so a foreign-held value stays held:
  each member read of an object is unknown (calling it is an opaque call whose arguments escape), a
  value written into it at any depth escapes, and a method call on it, built-in names (`push`,
  `map`, `call`, `bind`) included, escapes its arguments.
- One predicate decides whether a callable is code the analyzer does not read where it runs: an
  imported or declared ambient binding, an unknown value, another module's authored function (for
  callbacks passed to it), or a plain value other than an inherited built-in or realm global (a
  parameter another module's caller may fill, for what it is handed). Every site applies it: callee
  dispatch (computed-key calls included), built-in methods' callbacks, conversion methods, an
  awaited `then`, `instanceof`'s right operand (its `Symbol.hasInstance`) and possible iterators.
- Such code run as a method gets its receiver as `this`, and the receiver escapes: a callee called
  as a method, a conversion method (`toString`, `valueOf`, `Symbol.toPrimitive`) a conversion or
  `++` runs, and an array's possible hand-written iterator. A callback such code may call gets
  unmodelled-data arguments and `this`, except that a method of an object it holds gets that object
  as `this`: what that code holds was charged where it escaped, or the call refuses KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS at run
  time. Capability, Solid, analyzer-owned and unescaped-receiver calls pass unknown (KST_UNSUPPORTED_SOURCE_FORM) arguments.
- An implicit conversion (binary and relational operators other than `===`, `!==` and
  `instanceof`, the key of `in`, numeric `+` and `-`, template literals, computed keys, update
  operators, a sort's comparison) runs the converted object's own conversion methods that are
  authored functions or capabilities, with it as `this`, as an explicit `String(o)` call does:
  `toString` and `valueOf` with no arguments, an array's own `join` (which the realm's array
  `toString` calls) and a computed-key method (a possible `Symbol.toPrimitive`) with the hint.
  Converting an array, or calling its `join`, converts its elements. `!`, `typeof`, `void`, strict
  equality and `instanceof` only read their operands. `instanceof` runs the right operand's
  authored computed-key method (a possible `Symbol.hasInstance`) with the left value.
- A parameter default is the function's effect where a call runs it. An omitted or `undefined`
  argument runs it; a function, object, array, number, string, `null` or boolean value skips it; for
  any other, its effects are charged and the state it writes joins the state before it. A read that
  may hold nothing (an unshaped value's or function's key, an array or callback element, an optional
  client prop) also joins the default's value. A destructuring default always runs this way. A
  default using a parameter not yet bound refuses KST_UNSUPPORTED_SOURCE_FORM `fix-parse-error` `{name}`.
- Module initialization binds a top-level `let` without an initializer to `undefined`. Callable and linked analysis
  model a top-level `let` as a live cell. Ordinary analysis (preview impact) treats a top-level `let`, and a container a
  top-level binding holds, as an effect channel: every definition starts from the initial module environment. A function
  or capability written there that a later reader could call (a Promise executor's `resolve`) does not refuse: the cell
  is unmodeled, with every top-level binding holding the same container, so impact reports `unknown` for every
  declaration that reads one (a plain `cell = value` write is not a read) or reaches one through a call. A module whose
  ordinary analysis hits a budget or convergence bound has no effect facts, so impact reports `unknown` for its
  declarations; the gate's own analysis decides admission. Linked analysis refuses with KST_VALUE_HELD_IN_MODULE_STATE
  `keep-value-out-of-module-state` `{cell}` such a value written into a module-held container or used as a `let`
  initializer, and authority the reading route is not charged for written into module state through any alias: callback
  data (what unread code hands a callback), another module's function, class or value, and what holds or is made of
  these (closures, getters, iteration; primitive conversions aside; a `let` write ignores closure captures, #1355).
  Stored parameters (below), methods of module state but non-storing built-ins, and calls given module state first or of
  an unmodelled function made from it (`box.push.bind(box)`) write there; other unmodelled calls pass the mark to the
  local containers they are given.
- A Solid store setter's draft takes `=` writes along a path from its parameter (`d.quotes.a.price = x`), through a
  computed key (`d.quotes[s].price = x`, which then any key of the draft may read) and through a `const` naming such a
  path while its root stays in scope (`const q = d.quotes[s]; q.price = x`).
- An exported `let` imported by another module, directly or through re-exports, is plain data only when its module
  provably stores primitives there: its initializer and every value that module assigns to the name with `=` are
  primitive expressions (literals, templates, unary, arithmetic and comparison results, the identifier `undefined` when
  no scope of that module binds the name, and conditionals or logical expressions of those), and its other writes are
  arithmetic compound assignments or updates. The check is syntactic, so a write to a shadowing local of the same name
  fails it. Any other imported `let` may hold a function, an object with authored methods, accessors
  (`Object.defineProperty`, `__defineGetter__`) or a Proxy. Ordinary analysis treats it as an unmodeled cell, so its
  readers in the importing module are `unknown`. Linked analysis, for ESM server modules and interpreted units alike,
  reads it as data only for strict equality (`switch` included), `typeof`, `!`, `void`, truthiness and `??`. Every use
  that may run what it holds refuses KST_VALUE_HELD_IN_MODULE_STATE `keep-value-out-of-module-state` `{cell}`: calling
  it, or passing it as a built-in callback, Promise executor or Solid setter argument; returning or throwing it;
  converting it implicitly; making it the conversion method, `then`, computed-key iterator or `Symbol.hasInstance` of an
  object the engine converts, awaits, iterates or tests; iterating it (`for…of`, spread, array destructuring,
  `Array.from`, `yield*`) or awaiting it; reading a member, destructuring or spreading it (a getter or Proxy trap); and
  using it as the object of `in` or the left operand of `instanceof` (Proxy traps). Publication keeps that code and
  repair on every executor. An imported `const` follows the rules below.
- Module initialization re-evaluates forward-referencing top-level bindings until they stop
  changing. Bindings still changing after `ENV_JOIN_BOUND` rounds refuse KST_UNSUPPORTED_SOURCE_FORM.
- A string literal's canonical key is its length. A value past the depth, node or canonical key bounds
  (`MAX_ABS_DEPTH`, `MAX_ABS_NODES`, `MAX_CANONICAL_KEY_LEN`) refuses KST_ANALYZED_VALUE_TOO_LARGE
  `write-large-value-as-literal-data` `{localName, modulePath}`, naming the declaration analyzed (a server callable's
  root, or the top-level binding whose initializer built the value) and its module. Analyses that do not reach that
  value are unaffected.
- Analysis follows literal data exactly. A top-level `const` written as literal data (literals, templates, operators,
  conditionals, array and object literals and spreads of those, `undefined`, `NaN`, `Infinity`, and earlier such
  `const`s) holds no authority. When an analysis refuses at a budget and its module writes such a `const` with more
  than `MAX_EXACT_LITERAL_DATA_NODES` (64) container and string literals, it reruns with each such `const` whose value
  has more than 64 containers and strings kept as its outer container: same shape and identity, every member plain
  data, as an importer reads it (`withLiteralDataFallback`). A built-in method call on a member is then a call on plain
  data. An assignment into a member read from one refuses with the exact run's refusal, naming those `const`s and
  saying to copy a record before changing it or keep changing state in a `let` or the database. A budget refusal in
  the rerun refuses as the exact run; any other rerun refusal keeps its own code and repair.
- On the compiled tiers, Array `map`, `filter`, `find`, `findLast`, `findIndex`, `findLastIndex`,
  `flatMap`, `every`, `some`, `reduce`, `reduceRight`, `forEach`, `sort`, `toSorted`, `toReversed`,
  `with` and `toSpliced` are modelled: callbacks run with the elements and results keep them. Any other
  method of a built-in receiver that the analyzer does not model (an array, Set, string or number
  method missing from its tables, or `toLocaleString`, `__defineGetter__`, `__defineSetter__` on an
  object) is an opaque call: the receiver escapes as `this`, the arguments escape with unmodelled-data
  callback arguments, and the result is unknown. An object's inherited `valueOf` returns the receiver.
  A relaxed unit's linked analysis (`relaxedMembers`, set by publish, read by `summary.effects`) models
  those Array callbacks and analyzes `RELAXED_NATIVE_MEMBERS` this way in every function, helpers and
  class methods included, so a callback on a helper's parameter (`function h(rows) { return
  rows.map((r) => r.name); }`) is analyzed with plain elements. A capability the caller puts in that
  array escapes where the caller builds it: the caller is charged its whole subtree at envelope tier
  (`storage.*`), and the helper's own row has none. Route envelopes come from callable analysis, which
  runs without that flag, on the native model. On either path, such a member read as a value is defined
  and escapes its receiver, because the interpreter binds it.
- A top-level class is a module function value. `new C()` runs instance field initializers (before the body in a base
  class, after `super(...)` returns in a derived one) on a fresh local object that carries a class mark, separate from
  its brand; writes to it admit everywhere but generic callable analysis. The result is that object joined with any
  returned value that may be an object. `super(...)` into an authored base constructs the same object. `super(...)` into
  a heritage the analysis cannot read (`Error`, an imported class) passes the object as `this`, so it escapes and
  becomes foreign-held, and later writes to it admit and escape. Member reads, calls, assignments and destructuring on a
  marked object, and on a class, resolve against the declared heritage chain: an own field first, then `constructor`
  (the class), then a method, getter or setter (a getter or setter runs with that receiver; a getter without a setter
  takes no write), then unknown past a host heritage. `super.m` reads the home class's heritage. Statics resolve the
  same way on the class; a static field is a module cell. A foreign holder of a marked object or class can run every
  member on its chain with it as `this`; a holder of a class also holds every static field's value, and a holder of a
  marked object also holds its class, which it constructs with plain arguments as a Karst entry does. A value without a
  mark that may be an instance (a parameter, a signal or collection read, a server result) is never effect-free: a
  member read, call or assignment by a name some class declares also runs every authored getter or setter of that name,
  and yields every authored method of that name, with it as `this`; `await` and implicit conversion run every authored
  `then`, `toString` or `valueOf`. Engine code (`String`, `Number`, `Math.max`, `Object.assign`, `Promise.resolve`,
  `JSON.stringify`, a built-in method) given such a value as receiver or argument, or nested in one, runs every authored
  `toString`, `valueOf`, `then`, `toJSON`, getter and setter on it; code the analysis cannot read runs every authored
  member. A marked object converts and awaits through its chain. `instanceof` with a class reads nothing. A `#private`
  member resolves as others do, keyed `#name`; a class redeclaring a private name of its authored base chain refuses
  KST_UNSUPPORTED_SOURCE_FORM. Iterating a marked object runs each `[Symbol.iterator]` or `[Symbol.asyncIterator]` method on its chain with
  it as `this`, yielding unknown values; a computed field or accessor there makes it escape. `Object.setPrototypeOf(o,
  C.prototype)` re-marks a local object as `C`. These refuse KST_UNSUPPORTED_SOURCE_FORM: a write to `C.prototype`
  (`unsupported-member-write`), any other read of `C.prototype`, a computed member access on a marked object or class, a write
  to a static field, a static field initialized to a function, `extends` naming an authored class through anything but
  its declared name, cyclic heritage, and module-level destructuring of a marked object, a class, or a key an authored
  getter declares.
- Linked and project-callable analysis treat a class as one definition whose row charges every member: the class is held
  at a Karst entry, which constructs it with plain arguments and runs each instance member on the constructed object and
  each static member on the class, and holds each static field's value, repeatedly until the object's fields stop
  changing. A caller that constructs the class, reads a static or extends it (in any module) reaches that row through
  its call fact; a caller's arguments escape there as for any linked callee. A static read past a host heritage (an
  imported base's static through a local subclass) is a call of the subclass, whose row reaches the base through
  `super(...)`. A value read from an imported class (`C.kind`, `C.make`) is the class's code: calling or returning it
  reaches the row as a call. An interpreted unit reads another unit's declaration with the kind project-callable
  analysis gives it (`projectImportKinds`): a plain `const` as data, a function as a callable, a class as a class, any
  other `const` as a value; an ESM import is never a class. Each exported value and callable-less `"use server"` export
  gets a row, and `linkedValueCalls` adds syntactic calls: an owner reaches each value import it names, directly or
  through its module's data, and a held value or data an owner reads reaches each function it names (a load-time call's
  closure is module initialization's code). These rows feed policy facts; a route's envelope is its callable closure,
  whose refusals hold on both executors. Project-callable analysis resolves an imported class as a callable, and every
  other definition's module view drops the module's classes as it drops its sibling functions. Writes to a class
  receiver (field definitions and `this.x = …`) admit in linked analysis, interpreted units that reject free call roots
  included, and in ordinary analysis; generic callable analysis refuses them. Linked analysis also admits a write into
  a plain local object, by a literal or computed key (`out[s] = v`); generic callable analysis keeps refusing it.
- The analysis assumes the engine's own built-in prototypes and globals. An installed package that
  replaces one when it loads (`Array.prototype.map = …`) is outside the threat model: installed
  packages are trusted code on the permissive tier and already hold ambient authority at load.
- Iteration (`for…of`, `for await`, array destructuring, array or argument spread) may run a hand-written protocol
  installed under any computed key. Iterating an object with a computed callable member refuses KST_UNSUPPORTED_SOURCE_FORM. For an array
  with a callable left by a computed-key write or append, the array escapes as that protocol's receiver, so what it
  yields is charged at envelope, and the elements are also unknown.
- A free undeclared call root (timers) refuses KST_AMBIENT_AUTHORITY_FORBIDDEN `remove-ambient-authority` `{name}` on every
  executor, except where the selected executor leaves free call roots to the JavaScript runtime
  (native compiled modules) or binds the name: a relaxed server unit admits every row of its ambient
  table (`fetch`, `parseInt`, `new TextEncoder()`). An authored callback or conversion method passed
  to a row reaches it as opaque code, so its capability effects reach the caller. A reference to the
  `arguments` object, which the analysis does not model, refuses KST_UNRESOLVED_IDENTIFIER
  `declare-element-reference` `{name: "arguments"}` on every executor, as client normalization
  refuses it. The analyzer's other refusals become the executor's unsupported-construct refusal.
- Edges feed the policy's callables. Only a new `calls`, `env.` or `ctx.` edge raises a reason; data reads and writes
  never do.
- The server callable analysis covers each server root and the declarations it reaches; a server route's envelope and
  import authorities come from it. In its own module a module-scope function value (`const h = () => act()`) has no
  closure row: its row, calls and imports are charged to each declaration that reaches it (`project-callable.ts`). A
  callback's direct effects are its lexical owner's, whichever definition's walk calls it. A value computed by a call at
  module load (`wrap(() => act())`, `mk()`, `act.bind(null)`), and an alias, member, array element or conditional of one
  (`const h = i`, `{h: i}`, `[i]`, `c ? i : null`), is opaque to this analysis: a body that reads it is charged
  everything its initializer names, called or not, except module-cell writes inside a closure it holds; an arrow keeps
  its exact edges. Another module's `const` is plain data when built only from literals and plain `const`s
  (`moduleConstClassifier`); a function value has a row that a call or a use as a value reaches; any other has a row any
  read reaches, in which code the analysis cannot read holds it and runs its functions with unmodelled data, a record's
  methods with the record as `this`. Reading a module value refuses KST_VALUE_HELD_IN_MODULE_STATE `keep-value-out-of-module-state` `{cell}`
  when some module clearly stores in it a function that makes a call or a non-plain import (`combineModuleStores`):
  given to a store call (below), assigned to a member, given as a stored parameter, or held by a `let`; or when a `let`
  is reassigned and called. Plain data built on one refuses too. A storing function keeps each parameter used except as
  a callee (`fn(…)`, also in an iteration callback on an array, Map or Set literal, unshadowed `new`, built-in array
  result or a local bound only to one; else refusals suggest `for…of`), and a called one whose result may be stored
  (`list.push(fn())`, or a helper's returning it); it may store when it writes a value naming its own bindings, `this`
  or `arguments` into a module value (own or imported) or a local, destructured or module alias of one (by assignment
  bar a primitive `let` rewrite, a call through it, through a function made from it or given it first, or a method but a
  built-in value's own non-storing one, also on a copy one returns: `list.filter(f).map(g)`), or passes such a value at a kept position to any module's storing function, or
  to a method of an import, top-level class or method-holding `const` or an instance of one, which keeps arguments in
  its holder only by writing `this` or letting it escape. Another module's function, class or value, and callback data
  given to project code, go only to a proven consumer, also iterated into one (`refuseDataPassedOn`: Karst capability,
  primitive conversion, built-in collection's non-storing method, or project code keeping neither it nor a call's
  result), else refuse KST_VALUE_HELD_IN_MODULE_STATE `{cell}` at a known store, as a function literal does, or KST_HELPER_CALL_TARGET_UNRESOLVED for an imported
  function or class or a static read from one (`C.kind`, opaque because linked facts carry no static shapes; the message
  names the read and suggests a primitive made from it), or KST_UNSUPPORTED_SOURCE_FORM. Missed forms lose the edge (#1355). In its own
  module a `const` function record (`isFunctionRecordInitializer`: plain keyed methods, async included, and fields that
  are function literals, primitives, bindings or such records) is charged like a function value with exact edges, `this`
  being the receiver its call site passes; a function literal in any other object literal refuses KST_UNSUPPORTED_SOURCE_FORM unsupported
  fork-local callable. The interpreter refuses every load-time call of this kind KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct`,
  carrying the analyzer's reason as `cause`. An `NfPublicationError` refuses unless one of its rows has `fault:
  "system"`, which holds (`adaptPreparationFailureV1`). `act.bind(null)`, `const h = act`, `{h: act}` and `wrap(act)`
  use the server function as a value, so they refuse KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE on either tier and configuration unless client code calls
  `act` directly, binding its server reference. A declaration's own analysis leaves out a module value that reaches that
  declaration unless the declaration reads it. Publication summarizes a plain ESM export that interpreted server code
  calls from the declarations that export reaches plus its module's top-level code that runs at load (`publish.ts`),
  refusing KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-external-binding` when that analysis refuses; a declaration it does not reach (a client
  component) is not analyzed. Admission never effect-analyzes client code, whether or not its file also declares server
  code. Module initialization analyzes top-level `if`, `for`, `for…of`, `while`, `switch`, `try`, blocks and member
  writes as it analyzes a function body's (`MODULE_INIT_STATEMENT_KINDS`), charging what they reach to module
  initialization; the interpreter's initializer analysis joins a loop's iterations until its state settles, a `switch`'s
  clauses, and a callable's early returns with its end. Preview impact analyzes every module ([Authored index and impact
  model](#authored-index-and-impact-model)).

### Impact evidence

- The authored-impact producer (`authoring-impact.ts`) reports one cell per `(subject, axis)` with
  precision `exact`, `conservative` (a complete sound superset) or `unknown` (with gaps or declared
  limitations). The preview's project impact is the delta of two such reports.
- A cell never reports `exact` and empty for a construct the producer did not resolve:
  - the walked declaration population comes from total classifications over the declaration and
    authored-reference kinds (`seedWalkCoverage`, `walkedDeclarationSubject`), joined to the impact
    seeds by one key (`declarationWalkKeyOf`);
  - every node in a field-value position has a declared disposition (`fieldValueDisposition`,
    total over `NormKind`), and an `opaque` one records a degradation;
  - every observed target passes one chokepoint (`recordObservedTarget`): a resolved target becomes
    a relation, a `non-authored` one is recorded as such and leaves the cell `exact`, and an
    unresolved one makes the cell `unknown` with a `resolution` or `observation` gap, never a
    conservative edge to a project sink.
- A gap records what this analysis ran into; a declared limitation records an analyzer limit that
  holds for a whole class of subject or construct. Cells citing one report `unknown`, with cause
  `gaps` when they also carry gaps and `declared-limitation` otherwise. The limitations are:
  stylesheet files on every axis; component bodies on the five body axes (`calls`, `reads`,
  `writes`, `effects`, `policy`); a component-scope declaration (which never has a `ModuleEffects`
  signature) or a server operation without one, on `reads`, `writes`, `effects` and `policy`; a
  declaration with a signature on `policy`, since nothing produces policy relations; a member callee
  on `calls`; a component-scope query with no addressable source on `queries`. A seed no walk
  covered carries a `population` gap on every axis instead. A cell visited without accounting for
  any target is a producer fault and throws. A walk that completed is not degraded: the `calls` axis
  reads the call walk, the other body axes read the effect signature (`bodyAxisEvidenceSource`).
- `references` is derived from every other axis of the same subject: each relation, gap and cited limitation there
  reappears on `references`, except the `policy` limitation, which stays on `policy`. A non-`exact` effect tier is the
  only source of `possible` relations, so it alone makes a cell `conservative`.
- `buildAuthoredImpactModel` derives the expected cells from `impactSeeds()` and the axes. A
  missing, duplicate or foreign cell, a relation to a ref the index cannot resolve, an `exact`
  cell with a possible relation or a gap, non-authored names on a cell that is not `exact`, a
  `conservative` cell with a gap, an `unknown` cell with neither a gap nor a declared limitation or
  with a cause that contradicts them, a cited limitation the roster does not declare for that
  axis, a gap for another subject or axis, or one gap id in two cells is a system fault
  (KST_INTERNAL_FAULT), never an answered report.
- Dependency traversal follows a cell's relations; dependent traversal follows the known incoming
  relations plus, as possible edges, every gap on the axis when the matrix's `mayTarget` contains
  the queried target, so a target outside the domain is never degraded by a gap. `both` unions
  two independent directed closures and never changes direction between hops. A path is
  `certain` only while every hop is a present relation.
- A report's `gaps` list every gap on the requested axes; its `relevantGaps` are scoped to what
  the request consulted: a gap counts when its subject was consulted or the domain contains a
  consulted ref. The delta carries the union of both sides' relevant gap ids.
- The delta matches relations by axis, subject and target; a relation present on both sides is no
  row, whatever its certainty or reasons. It reports `added` or `removed` only when the other side
  proves absence: an `exact` or `conservative` cell that omits the relation, or a subject that side
  never had. Beside an `unknown` cell a present relation is `possibly-added` or `possibly-removed`
  and a possible one `indeterminate`, each with its blocking gaps; a possible relation where the
  other side proves absence is `possibly-added` or `possibly-removed` with no blocking gaps.

### Admission refusals

- The authored `node:` import refusal (KST_NODE_BUILTIN_IMPORT) and `execution.nodeBuiltinImports` are
  [Authored dialect](dialect.md#modules-and-imports)'s.
- Under the browser profile, in both origin layouts, explicit route declarations, file routes and
  public asset URLs at or under `/host` (`BROWSER_HOST_ROOT`, `packages/os/src/browser-layout.js`),
  refuse with KST_ROUTE_IN_HOST_NAMESPACE `{kind, path, file}` (`kind` `route` or `public-asset`). Catch-all routes
  stay admissible and yield to host routing.
- A module holding `import "server-only"`, and each module only it or HTTP handlers reach, stays off
  the browser (`fileRouteClientProjectV1`); server emission drops the marker. Client code reads its
  exports only inside `"use server"` functions: any other client read, an `import()` of it anywhere
  (a `"use server"` body included), or a marked file page, layout or client entry refuses KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE
  `server-only-client-import` `{file, importers}` (`file-route-inventory.ts`).

### Compile witness and action transfers

- The native data compile witness records the modules its derivation read (`readPaths`): each module whose facts give
  a row it consumes or carries, whose NF it reads at an occurrence, and each module that row's resolution read on the
  way (`nativeFactReadsV1`). That covers a query's declaring module and its source's, a query key's `const` chain, a
  use site and the re-exports its import passes, every query operation's closure contributors, server code the
  query-value check walks, the action census's modules, and the route projection's modules, which the Router tree
  reads. A module scanned without a row is not read. Its two correspondences (canonical and compile project) hash, per
  read module, an entry digest (path, NF id, imports, class degradations) memoized on the normalized file, the digest by
  its entries and degradations; the restart snapshot stores the read paths and both, so a change bumps the epoch.
- Before each emission the witness is re-admitted against the compile project (`admitNativeSolidDataCompileWitness`,
  `native-router-query-census.ts`): both correspondences are recomputed over its read modules, so KST_COMPILE_WITNESS_INVALID means a
  module the witness read changed; a module it did not read may differ. The comparison is at NF level (path, NF id,
  imports), not source text: an edit the NF does not see, such as a comment, admits, though use rows carry source
  spans (`sourceUse`) the edit moved. A malformed or mismatched witness, a read module absent from the project, a lost
  source correlation, a malformed detached occurrence roster, or emitted occurrence bytes that change before
  transformation refuse KST_COMPILE_WITNESS_INVALID (system).
- A managed action, `useAction` invoker or `useSubmissions` value may be called directly, through a `const` alias,
  through a static-named closure property of a plain object literal, or through a synchronous same-module factory
  whose body only returns the calling callback (the value passed positionally or as a closed object member). A private
  same-module helper may take an invoker as a plain positional parameter used only as a direct callee. Any other
  transfer refuses KST_ACTION_TRANSFER_UNSUPPORTED (`native-router-action-census.ts`). The data declarations themselves are
  [Data](data.md)'s.
- A Router action's transition holds every plain signal write made in the tick of its call, so a `createSignal` pending
  flag written around the call never shows. Preparation refuses KST_ACTION_PENDING_SIGNAL_UNSUPPORTED (user, repair `use-create-optimistic`;
  `native-router-action-pending-flag.ts`) when, in one module, an unexported `const [g, S] = createSignal(...)`
  (`createSignal` imported from `solid-js`) has an expression statement `S(true)` that reaches an imperative,
  non-delegated census `call` row in the same function in straight-line order (later statements of its list, `try` and
  plain blocks, `if` tests and operands, passing no `await`, `yield`, `return`, `throw`, `break`, `continue`, branch
  body, nested function, `&&`/`||`/`??` right operand or `?:` arm, and none in the call's own callee or arguments); an
  expression statement `S(false)` in that function runs after the call on every normal path (directly in the `finally`
  of a `try` whose block holds the call, or a later statement of a list holding the call with no `return`, `throw`,
  `break` or `continue` from the call's statement to it); and every reference to `S` is such a Set or Reset. The call
  may also be a call `p(...)` of a parameter of the Set's own function `H` (a helper): `H` is an unexported
  non-generator function declaration, or an arrow or non-generator function expression initializing an unexported
  `const`; every reference to `H` in the module is the callee of a direct call; `p` is a plain parameter (no pattern, no
  rest) and every reference to it is the callee of a direct call; and every call of `H` passes, at `p`'s index with no
  spread before it, an inline arrow or non-generator function expression whose body reaches a census `call` row in
  straight-line order from its start. The refusal's `call` is then the action call in the first such callback, and the
  message names `H`. The rule reads the census rows, the native-fact view's references and owners, and NF of the modules
  with such rows; it reads authored text only for the refusal's line and column.

## Limits

- The preparer does not settle a Source Change whose every row equals the accepted bytes; the
  ingress settles raw no-ops first.
- Warm and cold results are compared in tests only; nothing compares them at runtime.
- KST_ACTION_PENDING_SIGNAL_UNSUPPORTED checks only its one flag shape. A held write without a reset or with a reset on only some
  paths (`catch`, a branch), a non-boolean status, a setter reached through an object, prop or
  alias, an exported flag, a flag with any other reference, a call reached through a callback other
  than an inline callback passed to such a helper, a helper that is exported or escapes or has a
  call passing any other argument, an `onSubmit`/`onSettled` callback and a store setter are
  admitted.
- Blast radius counts authored objects, not effects or data writes.
- A default stays unbound for `a.pop(); inner(...a)`, and where a catch state ignores a throw from an
  unmodelled call: `let v = fn; try { v = undefined; p(); v = fn2; } catch {} inner(v)`. A read that
  holds a value (`[fn][0]`, `g.name`) over-charges its default, as a module function's row does.
- A folder save never counts misfits; only the source-target and restore paths do.
- Folder installation is not an atomic expected-old replace: a save that lands between the
  installer's last pre-write scan and its `rename` is overwritten without detection.
- Upgrade and restore derive through the release-upgrade core without URL-import rule or reprint.
- Checker calls have no timeout; only cancellation stops them. TypeScript 6 runs in-process for
  witness rendering, the type-reference directive scan and source type lookup whatever checker is
  selected. A session runs up to two checker processes. Fill expression checks cannot resolve
  project-local type imports.
- The typings publisher only publishes a fresh file.
- The interpreted cutoff loop is bounded and throws an uncoded error past its bound. Serving waits
  for complete preparation; units are not staged on hosts before target selection.
- One attachment (`project-source`). The agent's basis is the accepted snapshot; the saved revision
  is compared only at writer handoff.

## Decisions

- A dry run computes its project impact only with `authoring.previewImpact`, off by default: no consumer reads it (the
  agent's text, Helm, chat and the gate), and it costs about 7 s of CPU per dry run on a 45-module project. Rejected:
  removing the model, and caching it.

- A large literal-data `const` is summarized only after its analysis exceeds a bound, keeping its outer container with
  plain members. Rejected: summarizing every `const` past a fixed size, which refused writes into mid-size records that
  exact analysis admits, and plain data outright (a `map` result or its identity would stop being a container).
  Preview impact skips a module past a budget instead of refusing, because it analyzes every module of both sides and
  so refused every dry run, a deletion of that module included.

- Capture admission stops at the module boundary (#1580, #1581). Rejected: indexing a bounded derivation's outside
  modules whole, which adds per-edit analysis work and still lets a body-only helper edit admit warm what cold refuses.
- An acknowledgement store verifies each blob once per instance, as the source blob store does. Rejected: re-reading
  every blob on every advance.
- A dirty catalog call takes its NF from `prepare` and falls back to whole normalization on any other outcome: a draft
  may prepare differently from how it normalizes (an unbound component tag refuses bounded and admits whole), and
  retaining candidates grew the heap about 1 MB per call at 123 modules against a cache charge of about 150 KB.
  Rejected: a per-generation cache, which misses after every write, and answering from the preparer's refusal.
- Impact populations are derived from total, `never`-guarded classifications, and every observation passes one resolving
  chokepoint, because a hand-written enumeration that misses a case reports a false exact-empty that looks like proof.
  Rejected: patching each missed site as found, which kept the defect reappearing one layer up.
- Hash-verified analysis snapshot entries are trusted and restored into ordinary objects, so a restart resumes warm work
  without re-parsing or re-normalizing. Rejected: re-deriving at restart (repeats the cold work) and lazy page-backed
  views (every later read decodes and re-checks pages).
- A workspace pass stats each entry once; its instant comes from its pair (two passes, or a pass and its capture).
  Rejected: reusing a listing while its directory's stat holds (unreliable timestamps on FAT, NFS, HFS+, browser mounts)
  and scanning only the watcher's paths (a hint is not proof).
- A covered fill keeps the NF the fill constructed and is not normalized or parsed, while the gate still checks its
  integration, since template coverage proves only the fill's own module. Rejected: normalizing the printed source,
  which repeats template-proven work.
- The browser runtime runs Strada because no TypeScript 7 checker serves LSP in the browser; tsrs is the default
  elsewhere, and a project may select either there. The checker's identity enters the derivation context, so switching
  checkers re-checks accepted source instead of letting two checkers disagree silently.
- Impact is subject-scoped evidence over one authored index: a cell per subject and axis whose knowledge is exact,
  conservative or unknown with its gaps, closures that keep certain and possible paths apart, and a delta that says
  added or removed only where the other side proves absence, so a preview says what is unknown. Rejected: a single
  impact radius per change, which collapses relation evidence, coverage and closure into one verdict.
- Publication runs no whole-module effects analysis: its result named no route envelope the server callable analysis
  does not already give, and it cost about 1.2 s per save on a page with catalog objects. Rejected: keeping it for its
  refusals, which applied to client code only when the same file held server code.
- Every stable capture of a saved folder is its own candidate, started at the first hint with no debounce, because the
  folder carries no writer protocol that says where a multi-file save ends. Rejected: a debounce window or an atomic
  multi-file promise, which would guess at editor transactions and still split a slow save.
- The checker open after a restart adopts the head's recorded verdict: a re-check repeated work the first edit
  discarded, and its refusal of an unchanged head blocked every edit, even the fix. Rejected: re-checking for unbound
  drift. The first edit then runs a successor check, so a refused edit rolls back to a live proof; only after a held
  adoption does an edit check its candidate whole. Rejected: whole-candidate checks always, which restart the backend
  per refused repair.
- Admission keeps no certified per-owner claim trees, transition proofs or authority roots, because nothing decided
  anything from them and they cost heap and edit time. Cold recovery checks the rebuilt client and server artifact
  authority ids against the record instead (KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH); facts that reach no artifact id are not checked (BACKLOG
  #1402). Rejected: keeping claims behind a setting, or the claim rows without the trees, which have no
  reader either.
- Effects analysis is on by default (`admission.effectsAnalysis`; only `false` is recorded): it is about 1.5% of a
  typical edit's CPU, so off made edits no faster while dropping derived route authority and publish-time refusals.
  Rejected: off by default.
- The server-analysis frame is stored at the cap and on a clean close, not at the quiet flush after each edit, which
  would add a complete projection and a whole-frame rewrite to every edit. Rejected: storing it per edit, whose only
  gain is a warm restart after a kill.
- A restart restores the complete server-analysis frame and does not run the refusals in it: the accepted revision
  passed them under inputs its context binds, and `FINAL_DERIVATION_VERSION` plus a golden refusal corpus keep that
  binding. Rejected: rerunning them on restart, which costs most of what the frame saves.
- An interpreted edit's client transport checks each system invariant once, at its owner (the server attempt checks its
  rows' rosters; the witness admission makes every row name the current source); user-fault checks all stay. Rejected:
  rebuilding the compiled lane input on every interpreted edit to rerun its checks (54 ms of 471 ms of gate CPU per edit
  at 321 modules, growing with the project).
- An edit of a module the witness read keeps the server attempt, with a row cutoff and an owner carry: its position rows
  (spans, occurrence paths, use-site ids) go stale, and the client and data operations print from them. Rejected: a skip
  (stale positions); shifting spans by the edit's offset (occurrence paths change and ids hash them); per-module parts
  for every other producer (more key audits than the cutoff's one).
- The isolated path rebinds only the callable rows that read the edited module, not its import component: a module
  importing no project module reaches only itself. Rejected: carrying the predecessor's reached rows (stale once a body
  moves a reference) and a reverse reached-by index for the other paths (per-edit state no measured edit needs).
- Effects analysis trusts each module's retained-callable rows: every producer derives them with the same analysis
  (`deriveRetainedCallableFacts`) over the project or the rebind's roots and support, a warm rebind carries them under
  its warm = cold rule, and a restart restores the accepted ones from a hash-verified snapshot entry bound to the
  derivation context id (`FINAL_DERIVATION_VERSION`) and the snapshot epoch. Rejected: re-deriving the whole project's
  rows on every save to compare (about 13 ms per warm save), a second proof of what the producer already establishes.
- The installed checker authority, and so the context, binds the file-pages bit instead of the client library roster
  (roster-free context design): no derivation reads the roster through the context, and the prepared ecosystem binds it,
  so a first library import keeps the context, the warm facts and the live checker. Rejected: relaxing each
  context-keyed cache per component (five owners, each a place a stale fact could pass).
- A direct-module verdict carries from the last prepared prefix when the candidate equals that prefix in everything the
  module's normalization reads. Rejected: carrying it for a module changed since, which needs its own parity proof.
