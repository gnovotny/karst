# Karst glossary

The vocabulary for authoring, admitting and running Karst projects. Each section links the spec
that defines its terms; a definition here summarizes that spec and never overrides it. The
[overview](specs/README.md) places each spec in the product loop.

## Actors and authoring

Defined in [Authoring surface](specs/authoring-surface.md).

**Builder Agent**:
The coding agent developing Karst itself.
_Avoid_: Product Agent

**Product Agent**:
The model inside Karst that authors a user's project through its granted tool surface.
_Avoid_: Builder Agent

**Agent Protocol**:
One model-facing tool contract (`patch`, `source-edit` or `bash`): tool names, request and result
schemas, sequencing rules and their translation into project changes. Several protocols compose
for one attachment; a protocol is not an exclusive agent mode.
See [Configuration and composition](specs/authoring-surface.md#configuration-and-composition).
_Avoid_: Tool, Instruction Set, authority mode

**Instruction Set**:
The selected operating prose, examples and workflow compiled into an agent's system prompt. It
cannot add or remove protocol tools, alter their schemas or weaken Karst authority.
_Avoid_: Agent Protocol, tool manifest

**Composed Agent Prompt**:
The static sections of the agent's system prompt, composed once at startup
(`composeAgentPrompt`) and rendered per grant into the delivered prompt.
See [Configuration and composition](specs/authoring-surface.md#configuration-and-composition).
_Avoid_: Prompt program

**Source Target**:
The project or one identified program whose source a read or mutation addresses. Reads may
see dependencies outside the target; write permission is target-specific.
See [Source targets and previews](specs/authoring-surface.md#source-targets-and-previews).
_Avoid_: Selected program, execution scope

**Working Draft**:
Editable source retained for one conversation and Source Target, bound to an exact settled basis.
It keeps refused edits for repair and carries no execution authority; Accept admits it, Discard
drops it. See [Working drafts](specs/authoring-surface.md#working-drafts).
_Avoid_: Accepted Revision, executing preview

**Executing Preview**:
A temporary run of a complete, qualified client candidate bound to its exact basis while a tool
call is unfinished. It saves no source; cancellation restores the settled code.
See [Previews](specs/execution.md#previews).
_Avoid_: Ephemeral program, Accepted Revision

**Call Session**:
One write call's state on its target's coordinator, keyed by invocation id: pinned basis and draft
generation, the person's preview answers and its live candidate; the save is its last step.
See [Executing previews](specs/authoring-surface.md#source-targets-and-previews).
_Avoid_: Preview call, answer store

**NF Operation**:
A typed structural edit (`jsx.property.set`, `jsx.move`, rename, extract and others) against one
exact project or program snapshot. Its result follows the target's admission; the
operation grants no execution authority. See [NF operations](specs/authoring-surface.md#nf-operations).
_Avoid_: PatchOp, raw node mutation

**Application Projection**:
The read model `application_read` serves: areas, nodes with kind-prefixed ids and edges from
resolved bindings, bound to a basis. `application_write` edits through it in batches.
See [Application projection](specs/authoring-surface.md#application-projection).
_Avoid_: Source tree, NF dump

**Conversation**:
One chat with its policy, grant and stored transcript in the project conversation store. Helm
presents conversations; it does not own them. See [Conversations](specs/authoring-surface.md#conversations).
_Avoid_: Pi session, Helm tab

**Classifier**:
The bounded decision path for chat requests and program generation runs: a model picks among
host-listed options and writes no text. See [Classifier](specs/classifier.md).
_Avoid_: Pi, product agent

**Runtime Tracking**:
The page-local observation that maps rendered DOM to authored source occurrences and component
uses in an exact basis. See [Runtime tracking](specs/classifier.md#runtime-tracking).
_Avoid_: Source map, DOM id

## Normal form

Defined in [NF / IR](specs/nf-ir.md).

**Normal Form (NF)**:
The one canonical tree of content-addressed nodes for admitted TypeScript/TSX source, from which
identity, analysis, printing, linking and interpretation read. Canonical printing round-trips:
`parse(print(g)) ≅ g`. See [Node model](specs/nf-ir.md#node-model).
_Avoid_: AST, second source language

**NF Record**:
The content-addressed unit the interpreter runs for one host projection: the units of its
interpreted modules, its entries, external targets, host bindings and initialization order. Its
canonical JSON bytes are its identity (`NfRecordId`). See [NF record](specs/nf-ir.md#nf-record).
_Avoid_: Program, Linked NF Program, program record, bundle, module graph

**Authored-Site Roster**:
The identified authored sites of one revision, with their addresses and handle spelling.
See [Authored-site roster](specs/nf-ir.md#authored-site-roster).
_Avoid_: Node id list

**Project Correspondence**:
The pairing of predecessor and successor declarations and authored sites across an edit, including
additions, removals and identity breaks. State continuity uses only these pairings; an ambiguous
match becomes remove and add. See [Correspondence](specs/nf-ir.md#correspondence).
_Avoid_: Name matching, per-edit certificate

## Preparation and admission

Defined in [Preparation & admission](specs/preparation-and-admission.md#identities).

**Project Snapshot**:
The exact accepted revision, its head and the derivation context a read or change is based on. It
detects stale use and grants no authority.
_Avoid_: Module id, checkpoint text

**Derivation Context**:
The admission configuration and the derivation authorities (parser and compiler, catalog
contracts, import resolution, correspondence and impact, claim extraction, authority input,
preparation algorithm) that can change a Prepared Revision. A change makes every earlier snapshot
stale.
_Avoid_: Admission policy, served guidance

**Project Change**:
One atomic request bound to an exact Project Snapshot: a Source Change, with optional
correspondence hints.
_Avoid_: Filesystem save, Accepted Revision

**Source Change**:
The one Project Change variant: it creates, replaces or removes whole source files under exact path,
basis and overlap rules. Patch, Source Edit and NF operations lower to it.
_Avoid_: Authored Object edit, arbitrary filesystem write

**Saved Workspace Revision**:
One stable observation of a folder-sourced project's files and assets, with a generation that
tells repeated equal bytes and A→B→A saves apart. Native reconciliation prepares it; it is not
accepted history. See [Native reconciliation](specs/preparation-and-admission.md#native-reconciliation).
_Avoid_: Accepted Revision, content hash alone

**Prepared Revision**:
The complete candidate project, its correspondence, impact, diagnostics and gate inputs, prepared
from one request. It carries no acceptance or execution authority.
_Avoid_: Accepted Revision, Admission Assessment

**Admission Assessment**:
The gate's allow, confirmation-required or refuse result for one Prepared Revision under one
policy basis, with its reasons. A policy-only change changes the assessment and leaves the
Prepared Revision unchanged.
_Avoid_: Prepared Revision, execution capability

**Impact Report**:
A precision-labelled account of dependencies and dependents across imports, calls, bindings,
reads, writes, queries, effects and policy; the blast-radius budget reads it.
_Avoid_: Radius

## Accepted history

Defined in [Accepted history](specs/accepted-history.md#identities).

**Accepted Revision**:
One durable occurrence of a complete accepted project: source, assets and normalized content.
Equal content at two points in history is two occurrences.
_Avoid_: Accepted Record, applied patch

**Accepted Record**:
The complete durable record of one Accepted Revision: admission evidence, correspondence, gate,
style, dependency and delivery material.
_Avoid_: Accepted Revision, Accepted Transition

**Accepted Transition**:
The opening or successor step that reaches an Accepted Revision, with its correspondence index.
_Avoid_: Replayed authoring command

**Checkpoint**:
An Accepted Revision retained with complete source and admitted artifacts for recovery and export.
See [Checkpoints and export](specs/accepted-history.md#checkpoints-and-export).
_Avoid_: Working Draft, operation-log replay

**Revision Annotation**:
The editable title, description and Milestone membership of one Accepted Revision, outside its
identity. See [Annotations and milestones](specs/accepted-history.md#annotations-and-milestones).
_Avoid_: Revision identity, admission proof

**Milestone**:
A named, open or completed group of Accepted Revisions with a designated Return Target; its members
need not be consecutive. The **Default Milestone** is the open one a new change joins without an
explicit assignment.
_Avoid_: Epoch, conversation, atomic batch

**Return Target**:
The Accepted Revision a Milestone names as the whole project version to view or restore. It
includes intervening work outside the Milestone and excludes application data.
_Avoid_: Member-only snapshot, database backup

**Restore**:
Admission of an earlier revision's source as a new Accepted Revision; later history and
application data stay. See [Restore and historical mode](specs/accepted-history.md#restore-and-historical-mode).
_Avoid_: Head rewind, database restore

**Historical Mode**:
Viewing an exact earlier Accepted Revision while the latest head and working source stay and
authoring is read-only. The **Viewing Selection** records the choice; returning to latest accepts
nothing.
_Avoid_: Restore, branch, database snapshot

## Delivery

Defined in [Client delivery](specs/client-delivery.md).

**Delivery Intent**:
The fixed record, bound at acceptance, of what an accepted revision delivers. History owns its
shape and the single pending delivery. See [Delivery sequence](specs/client-delivery.md#delivery-sequence).
_Avoid_: Publication, promotion

**Promotion Record**:
The durable record binding one ready published version, its lifecycle binding and the
browser-visible release; the active lifecycle phase alone is not a promotion.
See [Lifecycle and promotion records](specs/client-delivery.md#lifecycle-and-promotion-records).
_Avoid_: Accepted Revision, live endpoint

**Native Row Occurrence**:
One rendered row lifetime that Solid creates, reuses and ends. Two occurrences may hold the same
item or semantic row key and still keep separate state.
See [Runtime signal continuity](specs/client-delivery.md#runtime-signal-continuity).
_Avoid_: Semantic row key, array position

## Project

Defined in [Project](specs/project.md).

**Karst Configuration**:
`karst.config.json`: the portable selection of a project's authoring, data, execution and
delivery settings. It holds no secrets or machine-local identity.
See [Configuration](specs/project.md#configuration).
_Avoid_: `.karst` state, lockfile

**Project Instance Identity**:
The non-portable identity of one local project instance; cloning the configuration does not carry
it.
_Avoid_: Normalized project id, repository URL

**Project Mutation Lease**:
The exclusive claim that lets one project service change source and control state under a
validated project root. See [Mutation lease](specs/project.md#mutation-lease).
_Avoid_: Control socket bind

**Source Mode**:
Whether a project's source comes from its folder (folder-sourced) or from accepted history
(history-sourced). See [Source modes](specs/project.md#source-modes).
_Avoid_: Writer mode

**Browser Runtime**:
The technology that runs a whole project inside one browser tab, on the visitor's machine: the
in-tab Node runtime, its supervisor, image, guest and network. Projects on it run under the
`browser-runtime` profile. See [Browser runtime](specs/browser-runtime.md).
_Avoid_: Browser sandbox, Playground

**karstbox**:
The hosted site (`karstbox.port80.ch`) where each visitor's project runs on the browser runtime in
their own tab: the launcher page, starter picker, Reset, the page's storage and the editor bridge.
See [Browser runtime](specs/browser-runtime.md).
_Avoid_: Playground, Browser sandbox

**Service Process**:
The browser runtime's root process: the guest Worker running `karst start`, pid 1. It hosts
the project service and launches the host child, Pi and the language server. See
[Processes](specs/browser-runtime.md#processes).
_Avoid_: P1

## Execution and Programs

Defined in [Execution](specs/execution.md).

**Executor**:
The mechanism that runs an admitted module: compiled ESM or the interpreter. The source owner and
the interpreter profile are separate selections.
See [Executor selection](specs/execution.md#executor-selection).
_Avoid_: Source Target, trust profile

**Relaxed Interpretation**:
The default interpreter profile: live host values and ambient operations only through an exact
admitted host binding table, with Karst capabilities narrowed. It makes no confinement claim.
See [Profiles and crossings](specs/execution.md#profiles-and-crossings).
_Avoid_: Arbitrary host-global lookup

**Strict Interpretation**:
The interpreter profile with copied and frozen inputs and injected capabilities for external
effects. Calls into native or relaxed code need a host-issued grant and adapter.
_Avoid_: Importer-selected profile, ambient authority

**Interpreter Instance**:
One instantiation of an NF record in one host: its module cells and bindings. An in-place
update moves it to a successor record and keeps its state; a retired instance refuses KST_INTERPRETER_EVALUATION_INVALID.
See [Module executor](specs/execution.md#module-executor).
_Avoid_: Program instance, linked program

**Interpreted Exception**:
A value thrown by interpreted code. Authored `catch` receives it; host aborts (fuel, depth,
retirement) are coded and are never interpreted exceptions.
See [Profiles and crossings](specs/execution.md#profiles-and-crossings).
_Avoid_: Program exception

**Program**:
A program outside project source, owned by one project instance, whose revisions have client and
server projections. It is ephemeral (settled in memory under a lifetime owner) or durably saved,
independently of how it was authored.
See [program service](specs/execution.md#program-service).
_Avoid_: Generated draft, template instance

**Program Revision**:
One immutable complete source state of a program with its projections and exact
dependencies, excluding live state. The **settled head** is the latest admitted revision (in
memory or saved); the running revision may differ.
_Avoid_: Active instance, mutable draft

**Requalification**:
Re-admission of a program head's unchanged source against the current project occurrence at its
next activation. It writes a qualified or compatibility record, or a **suspension** that keeps the
head and offers a repair.
See [Requalification and suspension](specs/execution.md#requalification-and-suspension).
_Avoid_: Failed revision, automatic regeneration

**Attachment Execution Selection**:
The admitted combination of a project revision and attached program revisions, with their
placements and order, for one execution scope and epoch.
See [Attachment execution selection](specs/execution.md#attachment-execution-selection).
_Avoid_: Runtime registry

## Application data and Solid declarations

Defined in [Data](specs/data.md).

**Action Declaration** and **Query Declaration**:
An authored `action` or `query` whose resolved factory and source select one NF leaf: core action
(`solid-js`), Router client or server action, Router client or server query. Spelling, name and
arity do not select it. Calls, `useAction`, forms, `useSubmissions` and reads are use sites, not
declarations. See [Declarations](specs/data.md#declarations).
_Avoid_: Runtime action record, Router cache entry

**Server Function**:
A top-level `"use server"` function, a `"use server"` module export or the marked inline carrier;
the client reaches it over `/_server` by an admitted reference, never by a serialized object.
See [Server references and the `/_server` wire](specs/data.md#server-references-and-the-_server-wire).
_Avoid_: Public route, URL capability

**Submission Record**:
One runtime Router action attempt and result observed through the submission API. It is runtime
data, not a declaration or an NF node.
_Avoid_: Submission declaration

**Collection**:
A named set of records sharing one authored `karst/db` schema. A `relationship` field stores a
reference to one record of a target collection; a `join` field is its reverse view and stores
nothing. See [Collections](specs/data.md#collections).
_Avoid_: Entity, array

## Catalog

Defined in [Catalog](specs/catalog.md).

**Template**:
A reusable definition of one configurable construction with typed holes, filled into a project or
program. See [Templates](specs/catalog.md#templates).
_Avoid_: Template instance

**Template Instance**:
The sealed record of one filled template and its members; a **Member** is a declaration the
instance owns. See [Template instances](specs/catalog.md#template-instances).
_Avoid_: Copied snippet

**Blueprint** and **Assembly**:
A Blueprint is a reusable composition of templates in named **Parts**; an Assembly is its concrete
result in a project. See [Blueprints and assemblies](specs/catalog.md#blueprints-and-assemblies).
_Avoid_: Recipe

## Styling

Defined in [Styling](specs/styling.md).

**Style Candidate Accumulator**:
The add-only set of discovered class candidates within one style epoch; a compile input, not
evidence that current source uses a class. See [Accumulator and epochs](specs/styling.md#accumulator-and-epochs).
_Avoid_: Current-source class roster

**Accepted Style State**:
The style state an Accepted Revision retains: accumulated candidates, current evidence and the
stylesheet artifact.
_Avoid_: Style cache
