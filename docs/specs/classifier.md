# Classifier

## Scope

The classifier is the bounded decision path for chat requests and program generation runs. A
classifier model picks among options the host lists; it writes no text. The subsystem owns:

- route resolution between Pi and the classifier, the classifier client, its settings and wire log;
- the controller turn: request kind, constructions from catalog templates, edits of existing
  code, questions to the user, review, save, refusal and the handoff to Pi;
- target selection for edits: the candidate inventory, page tiers, the scope round, the named-page
  tier, the project-wide shortlist and the user's target form;
- element edits (text, setting, colour, size, hide and show, remove, move), value edits of
  declarations, edits of template instances and adding fields to collections;
- page context, at Send and as an app request's observation with its targets: capture, host
  receipt and validation, and the one renderer through which page evidence reaches Pi and the
  classifier;
- runtime tracking: the page-local observation that maps rendered DOM to authored source
  occurrences, component uses and their basis, in every tracked renderer;
- context selection and the `resolve_target` helper offered to Pi;
- the classifier UI pieces of the chat package: question forms, the trace view, the element
  picker, page highlights and the two host blocks appended to Pi-bound messages.

Writes go through the source-target host the product agent also uses: `nf-edit`,
`application_write` batches, catalog instance and assembly operations, and the working draft's
Accept and Discard ([Authoring surface](authoring-surface.md)). The NF operations, their refusals
and node handles are [Authoring surface](authoring-surface.md#nf-operations)'s. Templates,
instances, assemblies and their seals are [Catalog](catalog.md)'s. Admission, confirmation and
acceptance are [Preparation & admission](preparation-and-admission.md)'s and
[Accepted history](accepted-history.md)'s.
Delivery attempts, bootstrap frames and record envelopes that carry server tracking evidence are
[Client delivery](client-delivery.md)'s. The Helm panel that hosts chats is [Helm](helm.md)'s.

Code:

- `@karst/classifier` (`packages/classifier/src/`): `route.ts`, `route-settings.ts`, `settings-store.ts`,
  `client.ts`, `wire-log.ts`, `turn.ts` (controller seam), `controller.ts`,
  `host-types.ts` (what the classifier reads of its host, each type with only the members it reads),
  `rounds.ts` (questions, tie rule, target reading), `forms.ts`, `spans.ts`, `spelling.ts`,
  `spelling-reading.ts`, `spelling-worker.ts`, `conversation.ts`, `draft-only.ts`, `construction-pool.ts`, `collection-questions.ts`,
  `where-questions.ts`, `element-edits.ts`, `class-effects.ts`, `declaration-edits.ts`,
  `target-candidates.ts`, `resolve-target.ts`, `page-targets.ts`, `scope.ts`,
  `context-selection.ts`, `page-context-host.ts`; helpers `catalog-members.ts`, `cell-names.ts`, `files.ts`, `spelling-data.ts`, `spelling-dictionary.ts`, `word-rivals.ts`.
- Host seams in `packages/project-service/src/`: `classifier-stores.ts`,
  `classifier-authoring-requests.ts` (authoring's answer to the controller's requests), `collection-places.ts`,
  `source-element-edit.ts` (element, literal slot, value and render-scope facts); in `packages/authoring-surface/src/`:
  `route-pages.ts`, `instance-slots.ts` (an instance's fills as an update restates them).
- Tracking contracts in `@karst/atlas`: `page-observation.ts`, `page-context.ts`,
  `ssr-observation-evidence.ts`. Runtime in `@karst/client-runtime`: `page-observation.ts`,
  `page-capture.ts`, `page-targets.ts` (an observation's target walk),
  `image/compiled-observation.ts`. Compiler halves:
  `client-compiler/src/compile/tracking-hooks.ts`, `client-compiler/src/server/ssr-observation.ts`.
  Interpreter: `nf-interpreter/src/evaluator/occurrence-view.ts`.
- Chat UI in `@karst/chat`: `classifier-question-form.tsx`, `classifier-trace.tsx`,
  `classifier-context-block.ts`, `page-context-block.ts`, `page-picks.ts`, `chat-pick.ts`,
  `chat-picks.tsx`, `picks-model.ts`, `element-picker.ts`, `page-highlight.ts`.

## Contract

### Routes and settings

| Route | Chat request goes to | When the classifier cannot finish |
|---|---|---|
| `agent` | Pi, unchanged | — |
| `classifier-then-agent` | The classifier controller | Hands off to Pi |
| `classifier-only` | The classifier controller | Refuses with a code |

`resolveClassifierRoute` (`route.ts`) decides. A chat request uses the route its conversation's
application fixed, else the session override, else the project route. Generation runs use the
project route. An unset project route is `agent`, whether or not the provider has a credential.
A classifier route without a credential refuses KST_CLASSIFIER_UNAVAILABLE `missing-key`
on every target; it is never replaced by `agent`. The target is the project for development
conversations and the bound program for application conversations. A service without a
controller refuses a classifier route KST_CLASSIFIER_ROUTE_REFUSED `controller-unavailable`. A message carrying
`applicationNodes` (nodes put in the composer from Helm's Projection tab), `references` naming
a file, catalog component or node, or `images` or `files`, is never a classifier turn: on
`classifier-then-agent` it skips the classifier and runs Pi draft-only; on `classifier-only` it
refuses KST_CLASSIFIER_ROUTE_REFUSED `application-nodes-route` (`references-route` without nodes,
`attachments-route` with attachments alone). Such a message never answers an open classifier
question (KST_CLASSIFIER_ANSWER_REFUSED `application-nodes-question`, `references-question`,
`attachments-question`); queued before a
run's question, it is not taken as the run's reply but stays queued, with the sends after it, and
runs as a chat turn after the run.

While a classifier turn or context selection owns a conversation, prompts, steers, follow-ups,
answers, compaction, navigation, renames and run turns refuse KST_CLASSIFIER_TURN_BUSY; nothing is queued, and an
application `send` waits in the host queue. A `classifier_answer` that does not answer the open
question refuses KST_CLASSIFIER_ANSWER_REFUSED. A turn whose record does not land, or that is abandoned, ends KST_CLASSIFIER_TURN_NOT_RECORDED
without its next step; saves it made stay saved.

`route.json` holds the project route and at most 512 session overrides. `classifier.json` holds
provider, model, `helpers` (default off), `spellCheck` (default on), `nextSteps` (default on) and
`chatTitles` (default on), which are Helm's next-step ideas and chat titles settings
([Helm: Next-step ideas](helm.md#next-step-ideas), [Helm: Chat titles](helm.md#chat-titles)) and not
classifier settings; they save with no classifier credential. Both live in
`.karst/state/` natively and in the Pi profile directory in the browser runtime. The credential is
Pi's (`auth.json`) and is never stored or logged here.

### Client

`createClassifierClient` (`client.ts`) sends one request through Pi's `ModelRuntime.classify`, in
the Pi Worker natively ([Helm](helm.md#pi-children)), and returns a coded result; it never throws. Supported models are `CLASSIFIER_MODELS`; a request names
a versioned model id where the provider serves one.

| Limit (`CLASSIFIER_CONFIGURATION`) | Value |
|---|---|
| Timeout | 30 s |
| Questions per request | 32 |
| Options per Choice | 255 |
| State plus longest question; whole request | 32,000 estimated tokens each (one token per two UTF-8 bytes) |

Questions are `choice` (option key to criterion) or `noul` (yes probability). An answer set is
valid when every question has an answer of its own type: a Choice's `choice` is one of its
options, its confidence is in [0, 1] and its probabilities name exactly its options, each in
[0, 1]; a Noul's probability is in [0, 1]. `packClassifierRequests` packs a question list greedily
into requests within the limits and names the state or the question that fits no request. A
failure is KST_CLASSIFIER_UNAVAILABLE with one closed reason: `missing-key`, `rejected-key`, `egress-unavailable`,
`timeout`, `aborted`, `http-error`, `invalid-response`, `over-limit`. Only HTTP 401 is
`rejected-key` (403 is `http-error`); an invalid answer set or a response without token usage is
`invalid-response`; a request with no question is `over-limit`. A Pi call the Pi Worker's end cuts off,
and a `classify` call that rejects (a value that cannot cross the Worker's port, say), is
`egress-unavailable` and writes no wire record; a Pi catalog that cannot be read stays `missing-key`.

Serving holds the client (`createServingClassifierV1`, `classifier-stores.ts`) over the stores Helm's
Settings uses. The controller's turns and authoring's `resolve_target` calls share it; authoring
classifies only through serving's requests (`ServingClassifierV1`: the limits as data,
`helpersEnabled`, `ask`) and builds no classifier stores, so every wire-log and settings write runs
in serving's one queue per path (`serializeByPath`, `files.ts`).

Every call that reaches Pi's `classify` appends one record (`at`, purpose, request and response
bodies stored as parsed JSON where they parse, status, usage; never headers) to
`classifier-wire.jsonl` beside `classifier.json`, whatever its outcome. A refusal before that
call (`missing-key`, `egress-unavailable`, `over-limit`, an early `aborted`) writes none; the same
reasons after it are recorded. A failed append never
changes the call's result. The directory is created 0700 and the files 0600. Past 8 MiB the file
rotates to `classifier-wire.1.jsonl`, replacing the previous rotation.

### Turn

`ClassifierController.run(ClassifierTurnInput)` (`turn.ts`) runs one turn and returns a
`ClassifierTurnOutcome`: a summary, a bounded trace, an optional pending question, and `next`:

| `next` | Host action |
|---|---|
| `done` | Records the turn; `dropped` when the user cancelled the question. |
| `pending` | Records the question; the user's answer resumes it. |
| `refused` | Records the diagnostic. |
| `handoff` | Sends `prompt` (the handoff packet) to Pi as a normal prompt, holding the turn draft-only when `draftOnly`. |
| `superseded` | A run's reply was not an answer; nothing is recorded and the message runs as a chat turn. |

The input carries mode (`chat` or `generation`), route, target, the Pi session id, the message,
the conversation projection (`conversation.ts`: user messages without host blocks, each attachment
their `<karst-attachments>` block lists as a line saying it is attached and unseen, Pi's assistant
text and earlier classifier outcomes, trimmed oldest-first to 24 KiB), the newest pending record,
an answer or form values for it, the validated page context, a revalidation callback, and an
abort signal. The host owns turn ownership, cancellation, recording and the handoff; the
controller owns what is asked and built.

The controller runs on serving with Helm. It reaches the source target host, the program service
and the project template filler through one authoring request, `classifier(member, ...args)`
(`ClassifierAuthoringMembersV1`, `controller.ts`): `observe` (without the `allowsWrite` closure
the controller never read; `mutate` in authoring authorizes the write), `mutate`,
`instances`, `assemblies`, `applicationGraph`, `templates`, and the turn's catalog session. Every
member takes and returns data. Across a channel, `observe`'s answer (`observation-crossing.ts`)
carries its roster as atlas's carrier, its facts in roster row order and its NormFiles as data.
Serving decodes the carrier against the roster the connection last decoded for the observation's
target (the last 4 targets, `knownRostersV1`), so a turn after an edit decodes only changed module
parts, binds the facts to the decoded roster, and issues each NormFile again; it keeps the file it
last issued at each path and answers it again when a crossed file's verified NF, source text, issue
record and import manifest all equal that file's. Each decoded part and each newly issued file ends
its task, so the first observation of a process does not hold serving's thread for every module;
the reused files and the facts binding end theirs, so the turn resumes in a task of its own. A
carrier, file or facts that refuse reject `observe`: the turn fails as a host fault. Catalog
lookups read the decoded roster as it is.
`openCatalog` opens the session at the observed basis in authoring
and answers its id (or the catalog's refusal, or `unready`); `catalog.<member>` reads it;
the turn closes it when it ends. Before authoring's source target host is composed the port is
absent and a turn refuses KST_CLASSIFIER_CONTROLLER_FAILED `catalog-unavailable`.

Each turn is recorded as a `karst-classifier` custom message (`HelmClassifierRecordV1`, format 3),
at most 256 KiB. Its `startedAt` is the epoch ms at which the host began the turn; the message's
own `timestamp` is when it was recorded, so the two bound the turn's duration. Its trace (`HelmClassifierTraceV1`) lists at most 400 questions; over 96 KiB it keeps
the first 100 used questions, and if still over, only the outcome, the selection, the question
count and the scope counts. A pending
question is a `ClassifierFormV1`: `pick`, `confirm` with a summary, or `input` of step `fields`,
`pages`, `targets`, `rows` or `places`. Its `state` is the controller's resume state (format 5)
with the basis fingerprint it was asked over. A `pick` holds at most 64 options; a `targets` node
64 candidates plus "Something not listed". `pageTargets` attaches up to 8 page occurrences per
option for highlighting.

The pending question exists only in its turn record: no program and no `await_program` registry
entry back it, so a chat's open question survives a service restart. The panel, application chats
and program chats render it with the catalog's `OptionPickerForm`, `ConfirmForm` and `InputForm`
(`classifier-question-form.tsx`). An answer arrives through `classifier_answer` or as a chat
message: a message answers a single-value question and edits an open `input` form (`FORM_EDIT`,
`forms.ts`). Form values and answers that do not fit the form refuse KST_CLASSIFIER_ANSWER_REFUSED before the
controller resumes (`classifierFormValuesFit`, `answerFitsForm`, `forms.ts`); an input form's value
that fails its own check (`checkClassifierFormValue`) answers `{accepted: false, issues}` and starts
no turn. An interactive `handle.generate` run waits on the record and resumes the controller in
the same run; its `onAsk` receives a `RunQuestion` of kind `classifier`, whose `questionId` is the
record's turn id and whose placement is always `chat`
(`client-runtime/src/programs/provider.ts`).

### Questions and rounds

Round 1 asks the request kind, which part of the request no construction builds, the pending
question's `answer` while one is open, and every construction's membership and slots, in one
request when all fit; otherwise kind, leftover, `answer` and membership go first, then only the
chosen constructions' slots. A `RouteParam` construction's slots wait for its placement. When the
application graph read succeeds (a fallback read adds none), every state of a project turn
carries the application overview (`classifierApplicationOverviewV1`, at most 8 KiB or a quarter
of the room the state leaves); a batch it would make unfit, or cost one
more request, is sent without it. The kinds:

| Kind | Meaning |
|---|---|
| `new` | Build something new from catalog templates. |
| `edit` | Change something that exists: an element, a value, a template instance's slot or list, or a collection's fields. |
| `answer`, `cancel` | Offered only while a question is pending. |
| `unsupported` | Nothing that changes the program. |

An `edit` then asks `edit-several` (with the scope questions when they apply) in its own request,
then the edit round. Named question ids keep resumed turns stable:

| Id | Question |
|---|---|
| `edit-several` | Does the request change more than one existing thing? |
| `scope:<node id>` | Is the request about this scope node of the application projection? |
| `edit-candidate-<key>`, `edit-count` | Does the request change this candidate; how many things (one, two, three, more). |
| `edit-target-selected`, `edit-target-on-page`, `edit-target-page`, `edit-target-scoped`, `edit-target` | The target question per tier. |
| `edit-page` | Which page the request is about: the loaded page, each Router page with its menu label, or a page not listed. |
| `edit-target-component`, `edit-target-element` | The two-level fallback after "none of these". |
| `edit-cap-<capability>` and its argument ids | Whether the request includes a capability, and its arguments. |
| `edit-leftover` | Which part of the request no listed change does. |
| `edit-slot`, `edit-value-…` | Which slot of a template instance the request changes; its new value. |
| `edit-decl-value` | A value edit's new value. |
| `edit-move-position`, `edit-move-into-selected`, `edit-move-into-on-page`, `edit-move-into`, `edit-move-at` | A move's position among siblings, its destination per tier, its position there. |
| `edit-conflict-<i>`, `<key>-edit-conflict-<address>` | Keep or take one assembly override conflict: single path, several targets. |
| `review<n>-leftover`, `review<n>-next`, `review<n>-unasked` | Review round `n`: a part not done, the next step, a change the request did not ask for. |
| `answer`, `form-target-<option>`, `form-edit-fields` | A typed reply: the option it picks, or what it changes in an open form. |
| `blueprint:<collection>`, `template:<collection>` | Which of several selected blueprints and recipes, or templates, that fill one role over one collection is built; `(new:<name>)` is a collection they create by name, `(new)` one a question names, `*` none; a later round over the same collection adds `:<n>`. |
| `placement`, `page-placement`, `<construction>-route-placement`, `<construction>-route-segment` | Where a new part goes. |
| `<key>-<id>` | A question about one chosen target; its text ends by naming that target. |

Every other question is numbered in the order added: `q<n>`, or `<namespace>-q<n>` inside a
namespace (`edit-value`, `fields`, `form-edit`, `<construction>-route`, a chosen child's), so a
branch a replay does not take shifts no other id. The whole-assembly answer to a shared slot drops
the recorded decisions of that target's `edit-value-…` questions, of `edit-conflict-<i>` and of
`review<n>-…` before it replays.

Candidate keys: collections `col<n>`, template instances their `i:` id, elements `e<n>`, values
`d<n>`, picked elements no edit can target `x<n>`, in the facts' order.

### Edit capabilities

`ELEMENT_EDIT_CAPABILITIES` (`element-edits.ts`), in fold order. Arguments are asked before the
target is known; follow-ups about the chosen element go in one more request, except a move's,
whose position, destination and position there are each their own request, and a setting's
question after each setting picked, which is its own request too.

| Id | Arguments | Write |
|---|---|---|
| `label` | A phrase of the request; a quoted string exactly | `jsx.content.set`, or `jsx.property.set` of a shown-text property |
| `prop` | A number of the request; then a Choice of setting and value on the element, and after each setting picked a Choice over the settings not picked | `jsx.property.set`; `false` on an HTML boolean attribute is `jsx.property.remove` |
| `color` | Role (background, text, border), hue, shade, the request's colour word | `class` tokens or a variant prop (`class-effects.ts`) |
| `size` | Role (text, element), direction, one to three steps | Font-size tokens, or a size variant prop |
| `visibility` | Hide or show | `hidden` attribute or `hidden` class |
| `remove` | None (structural) | `jsx.remove` |
| `move` | Position among siblings, or a destination and a position (structural) | `jsx.move` |

A value edit (`declaration-edits.ts`) asks the new value among the request's numbers, its quoted
texts, `true` and `false`, and writes one `expression.replace` of the literal.

### Writes

| Change | Submission |
|---|---|
| One element or value | `nf-edit` against the observed basis; saved or refused, never drafted |
| Two or three things, or a collection with places | `application-write` batch of `nf-edit`, `instance.update` and `assembly.update` entries; one revision or nothing |
| A template instance | `catalog-instance-update` or `catalog-assembly-update` |
| New constructions | `catalog-instance-create-set` |
| A selected recipe | `application-draft` of its `recipe.expand` entry, then the other fills as `instance.create` and `assembly.create`: one batch written into the clean working draft, never saved |
| Repairs | `catalog-instance-detach`, `catalog-assembly-detach`, replace repairs |
| Approvals, dirty draft | `accept-draft`, `discard-draft` |

A host `check` runs an `nf-edit` or batch through the save's own path at the controller's basis
without preparing or saving. It returns refusals, the declarations the edit leaves unread, and
the declarations a move carries.

### Page context

A message may carry one `PageContextSnapshotV1` (`page-context.ts`, `revision: 6`; no other
revision decodes), captured at Send by `capturePageContextV1`. It holds route (at most 2,048
characters) and title (at most 256), the tracking value, whether capture was automatic,
per-snapshot dictionaries of bases, site containers, occurrences and use paths, and rows of
instances (component, use path and `mount`, as `instances()` gives them), elements (text up to 200
characters, then the rows a table or list declares, below; in-viewport flag), explicit selections (at most 8;
each with its `part`, the picked element's tag when it is package output inside its use's
rendering, else null), `targets`, `caught` errors (below) and `incomplete` markers (`instances-bound`, `elements-bound`,
`targets-bound`, `rows-bound`, `text-bound`, `unregistered-node`, `unresolved-node`). It holds no HTML or runtime
instance identity, and no form value outside a target. A send-time snapshot's `targets` is empty:
the chat protocol refuses a `send`, `prompt`, `steer` or `follow_up` whose snapshot names a target
(KST_PAGE_CONTEXT_MALFORMED, field `targets`), and only an `app_result` carries them. The encoded snapshot is at
most 256 KiB, and a command body that may carry one at most 32 KiB + 256 KiB. On overflow the
encoder keeps selections, then targets, then mounted instances, then in-viewport elements, then
other elements, each tier in capture order up to its first row that does not fit; every later tier
is dropped whole, and selections that do not fit fail the capture. Drops and text cuts, route and
title included, are counted in `incomplete`. Every marker but `text-bound`, `rows-bound` and `targets-bound` leaves mounted
source unlisted (`PAGE_CONTEXT_MEMBERSHIP_CUTS_V1`, `page-observation.ts`): it makes the judged context `incomplete`
with a KST_PAGE_CONTEXT_TRUNCATED notice and the classifier's page evidence partial. A snapshot with only those three markers keeps every
row and judges `valid`, with its markers kept.

**Rows and cells.** Everything a package component renders under one authored use is one element row, so a
catalog table's text would read `Name Pot size Boston fern 6 inch Lavender 4 inch`: no record ends anywhere and an
empty cell leaves no trace. The walk therefore keeps the rows and cells that rendering's markup declares. A row is
`tr`, `li` or the role `row`, `listitem` or `option`; a cell is `th`, `td` or the role `cell`, `gridcell`,
`columnheader` or `rowheader`. A role among these decides over the tag, and `presentation` or `none` declares
neither. Nothing is inferred from repeated shapes: markup that declares nothing stays flat. An element whose role
holds `alert` (a form's failed action, a field's error) starts an element row of its own at the use's site, so the
rendering's text before it does not cut its message at the row's 200 characters.

- The element that contains a row decides whether the row is a line, not who rendered the row. The container is
  the row element's parent, or that element's parent when the parent groups rows (`thead`, `tbody` or `tfoot`
  whatever its role, so a presentational one does not split its table; the role `rowgroup`); no further ancestor
  is searched. When the container is package output, the row is a line of
  the container's element row, its host: a row the package renders itself, the root of a use (a `TableRow` under a
  `Table`, an option component in a listbox) and an authored `<tr>` or `<li>` in a package table or list alike.
  The host's element row carries its site and uses; a line carries none. In an authored container (a `<table>` or
  `<ul>` written in project source) a row is no line, whoever renders it.
- Every element row under a row element keeps its text and its site: the line is a second reading of what the
  page shows in that row. A table composed from `Table`, `TableHeader`, `TableBody`, `TableRow` and `TableCell`
  uses is one region at the `<Table>` use's site, its header and body rows in document order, and each cell is
  also its own element row; the text an authored cell renderer returns is in the line and on its own row. Only
  text of the host's own rendering under its row element is in the line alone.
- Under a line, a cell element starts a cell and text outside every cell is a cell where it stands; an empty cell is
  kept, so cells stay under their headers. A cell hidden by `visibility` keeps its place, empty, with its
  `colspan` (the browser lays it out); one that takes no box (`display: none`, `hidden`) is no cell. A hidden row
  is no line; one hidden by `visibility` is still one of the rows a `rowspan` cell spans. A field's value is no
  text, as everywhere.
- A row whose host already has a line open (a table in a cell or a list in a list item of the same rendering) is
  text of that cell and its cells start none there. A row whose host is another element row (a table a cell
  renderer returns, a tree item's own list) opens its line in that row, and its text is in every line around it
  too. A cell over several columns (`colspan`) leaves the further ones empty while a cell follows; a cell over
  several rows (`rowspan`) is repeated in each of them, within its row group. A row that shows no text is no line.
  A virtualised table gives the rows it renders.
- Each table or list of one rendering is an element row of its own at the same site, led by the text that stands
  before it; text after its rows starts the next element row. A board reads `To do 2` with its cards, then
  `Doing 1` with its cards, then `Done 0`, and a list past its bound does not hide the next. For this, in a walk
  start that declares a row, package output's text is read in document order; in a start that declares none, an
  element's own text comes before its children's. So a package component's `<button>Save <b>now</b> later</button>`
  reads `Save now later` on a page with rows and `Save later now` on one without.
- Bounds: an element row keeps its first 30 lines (`PAGE_CONTEXT_REGION_MAX_ROWS`) and counts the rows with text
  past them `rows-bound`; a cell keeps 60 characters (`PAGE_CONTEXT_CELL_MAX_CHARS`) and a line 200, tabs
  included, a longer one ending in `…` and counted `text-bound`. A row without cell elements (a list item) is
  one cell and keeps the line's 200. The row's own text keeps its 200. The counts can say more than the result
  lacks: the cells of a composed table's rows past the bound are still listed as their own element rows, and an
  element row the snapshot's byte bound drops leaves its `rows-bound` and `text-bound` counts.
- Cost: a walk start whose subtree declares no row (one `querySelector`) asks no element what it declares; a row
  inside a shadow root is found only when its start also declares one outside it. In another start an element is
  asked under a row element with an open line (so a `<td>` under an authored `<tr>` in an authored `<tbody>` of a
  package table is a cell of the line), or when its parent's or grandparent's element row is package output.
  Outside a line, authored markup inside authored markup is not asked, and a row there starts nothing.

The element row's `text` is one string (`pageRegionTextV1`): the own text, then a line feed and a line for each
row, its cells separated by tabs, then, when rows were cut, an empty line and their count. Collapsed text holds no
tab or line feed, so it reads back exactly (`pageRegionRowsV1`). Decoding admits a tab or a line feed only in an
element row of an exact `component-use` resolution, and there only this shape within its bounds: each line holds
text, a cell past 60 characters is its line's only cell, and a count is a positive integer after exactly 30
lines. A selection's text is flat: a pick holds its element's text without rows.

**Caught errors.** An automatic capture of a tracked page lists, in `caught` (at most
`PAGE_CONTEXT_MAX_CAUGHT`, 8), each error an app's own error boundary (Solid `Errored`, a catalog
or package boundary) collected and still shows its fallback for: the declaration containers of the
component that threw and of the live component whose render owns the boundary, and the error's
message (at most 240 characters; a failed managed read's cause message when it names one,
`caughtMessage`); one row per node that threw, its latest error. The kernel tells
the client runtime each collected error with its boundary and thrower (`setCaughtErrorHook`); the
runtime keeps the boundaries that are not Karst's automatic component boundary or a system boundary
(`isAppErrorBoundary`) and, at capture, drops those no longer on their fallback or disposed, and the
throwers the boundary no longer waits on (`caught()`, `client-runtime/src/page-observation.ts`). A
boundary in a program's instance tree is not listed.
An error Karst's own component boundary contains is a fault (KST_AUTHORED_CODE_FAILED), not listed. Nor is a failed managed
read whose system cause is reported elsewhere (`isKarstReadFailure`): KST_IMAGE_TRANSITION_PENDING, which a page that has
not installed the served release reads and its release state reports, or a cause `managedReadSystemFault` publishes as
its own system fault. A read failed on any other system cause is listed, its message naming the cause. A component's
code fault an app's boundary collects is listed and also reported as the component's fault ([Client delivery: Limits](client-delivery.md#limits)).

**Targets.** An observation's capture (`targets: true`) adds the elements a user can act on
(`PageTargetRowV1`; the walk is `client-runtime/src/page-targets.ts`), in document order, each
under a handle `t` (1, 2, ...): a native control (`button`, `a[href]`, an `input` not
`type=hidden`, `textarea`, `select`, a `details` element's `summary`), an element whose `role` is an
ARIA widget role, editable content, an element carrying a Solid delegated `onClick` (`_$$click`;
a `pointerdown` handler alone makes none, and an element whose role is a container of widgets,
`dialog`, `menu`, `listbox` and the like, is none by its handler), and a `label` whose control is
not itself a target (a label beside its control only names it). `role` is one of
`PAGE_TARGET_ROLES_V1`: the ARIA widget roles, `label` and `clickable` (a target only by its click
handler). Targets are not deduplicated, and a row writes only what holds: `name` (the accessible
name; an `aria-labelledby` piece that repeats an earlier one is dropped), `type` (an input's,
unless `text` or the role says it), `href` as written, `value` (an input's or textarea's value,
editable content's text, a native select's selected option labels), `filled` in its place for a
secret-like field (`type=password`, or an `autocomplete` token for a password, one-time code or
card number, expiry or code), whose value is never captured, then `disabled`, `checked` (`true` or
`mixed`), `expanded`, `selected`, `inViewport`, `top` (in the last body-level portal layer that
holds targets: the open dialog or menu) and `source` (occurrence and use-path indices, the pair the
element's exact row carries; absent when it resolves to none). Names, values and hrefs are cut at
200 characters, each cut counted `text-bound`. The walk runs under the capture's exclusions and
skips `aria-hidden="true"` subtrees (a modal's inert page, a catalog select's hidden native
`select`); a visually hidden native checkbox or radio (a box of at most 1x1) is the target, and the
click handlers on its parent box are not further targets. A target of an instance tree that does
not render in the mount is dropped, as a portal row is. Only a page with tracking and automatic
capture on walks targets. The targets tier takes at most 16 KiB past the selections
(`PAGE_CONTEXT_TARGETS_MAX_BYTES`, half a tool result; no row is under 20 bytes, so that also bounds
the rows); it keeps the topmost layer's targets, then the
others in the viewport, then the rest (`pageTargetsKeptFirstV1`), writes the kept ones by ascending
handle and counts the rest `targets-bound`. A tier cut at its own share leaves the later tiers
open; one cut at 256 KiB closes them. Decoding refuses handles that do not ascend, a row with both
`value` and `filled`, a role outside the set, and targets on a snapshot with tracking or automatic
capture off. The document keeps the walk's handle map (every target, cut ones included) and the
names the snapshot's targets carry under the token of its latest observation; the host holds no element. An `app_act`
step that names its target by handle reads its target's name again by the walk's rule, labels as the capture renders
them and cut alike (`pageTargetName`), and refuses `target-stale` when it differs from the observation's; a step that
names its target by `name` (and `role`) takes the targets the walk's rule finds on the page then whose name and role
equal those (`findPageTargetsV1`) ([Helm: App requests](helm.md#app-requests)).

`receivePageContextV1` (`page-context-host.ts`) runs on host receipt, before routing. It resolves
and judges each basis once, drops stale rows and targets (a target with no `source` stays), and
applies the write-basis rule to every pick. The result is `HostPageContextV1`. Once the message is past its last refusal (sent to Pi or a
classifier turn starts), the host writes it as a `karst-page-context` custom entry of the Pi
session (record at most 512 KiB); a record that does not land refuses KST_PAGE_CONTEXT_NOT_RECORDED. The
conversation keeps the newest 32 snapshots plus the one its open classifier question was asked
with, and reloads them from the session file on start, resume and fork; an unreadable file or
entry leaves those ids unknown. `renderPageEvidenceV1` renders a kept snapshot for three
audiences: Pi's inline summary (`<karst-page-context>` block), Pi's `read_page_context` tool
result, and the classifier's candidate input; a fourth, `pi-log`, renders an app result's event
log ([Helm: Render evidence](helm.md#render-evidence)). The candidate input reads an element row that holds rows as one string of at most 200
characters, its own text then its cells with text. A snapshot comes from a browser tab, so receipt and the tool
result cost work linear in its rows plus its path links, whatever rows share a path: a path is judged once and folded
into steps once, and a row is worded only while a bound can still keep it.

An observation is a capture on request: for an `app_observe` call, and after an `app_act` call's steps, the target document captures automatically, with no
picks and with targets ([Helm: App requests](helm.md#app-requests)), and the host receives it with `receivePageContextV1` and renders it
with `renderPageEvidenceV1` as `read_page_context` renders a kept snapshot. It is kept in memory only, the newest 4 per
conversation: no `karst-page-context` entry, no receipt notice and no place among the newest 32, so `read_page_context`
does not know its snapshot id, and a restarted child has none.

`read_page_context` takes exactly `{snapshotId}` (else KST_PROJECT_CHANGE_INVALID); an id the conversation does not
keep refuses KST_PAGE_SNAPSHOT_UNAVAILABLE. The ok result is `{outcome, page}` (`PageContextToolResultV1`), a refusal
`{outcome, diagnostics}`. `page` holds `snapshotId`, `route`, `title`, `targets`, `components` and `text`, plus
`status` only when not `valid` or `incomplete`, `automatic` only when false, and `picks`, `incomplete` and `notices`
only when non-empty. A cut page says so in `incomplete` alone: the result leaves out status `incomplete` and the
KST_PAGE_CONTEXT_TRUNCATED notice, which only repeat it; another status stays, and every other notice as far as the
bound below leaves room. Each target, component, text and pick row is one string. A source site reads as its handle after the
roster id (`formatAuthoredSiteRef`: `src/app.tsx#App:s4`, `#Card.Row` nested, `src/app.tsx:s3` at module scope),
then ` (program <programId>)` in a program basis; a site holding whitespace or a `"` anywhere is
JSON-quoted. A target reads `<t> <role> [<type>] <name>`, `<type>` an input's
type as the row carries it (never `text`, `checkbox` or `radio`), then in this order only what holds: `value <value>` or `filled`, `-> <href>`,
`disabled`, `checked` or `mixed`, `expanded` or `collapsed`, `selected`, `top`, `offscreen` (not in the viewport),
`@ <site>`, `< <use site>` each; names, values, hrefs and texts are JSON-quoted, an absent name `""`. A text row reads `<text>
[offscreen] [@ <site>] [< <use site>]...`; a row of empty text is not written. An element row that holds rows (Rows and
cells, above) leaves out `<text>` when it has none of its own and is followed by one string per row: two spaces, then
its cells joined by ` | `, bare (a cell that holds `|` or starts with `"` is JSON-quoted, and so is a row that would
read as a count), then `  +<N> rows` when rows were cut. The result keeps these strings with their element row or
drops them with it, one `elements-bound` count. A use path is the chain of component uses the
node was created inside, innermost first: each link is the own use of the component that owns the item below it, or
a pass-through (a wrapper that component's body opened, or what rendered inside it). A row's path folds into steps:
from an item whose site component H owns (module path and component, as the page keys an instance), the links still
written in H pass through and the next link is H's use, the step; past the last link H is reached through none. A
step is ambiguous when H has two or more distinct uses, none counting as one, among the snapshot's text and target
rows. A row writes its links from the nearest through its outermost ambiguous step, pass-through links included, none
when no step is (`rowUses`); recursion folds into pass-through, and children a layout renders twice read alike.
Owners, uses and component rows are keyed by what they print, not by the snapshot basis that carried them. A component row reads `<mount>
[<modulePath>#<declaration>] [x<instances>] [@ <site>]` (`formatAuthoredDeclarationRef`, a site's spelling before
`:<siteId>`), the site of its path's first link: it counts the instances that
share a use path, `mount` and component (a routed page and its layout share a path but are two rows), and names its
component unless it is a `use` row whose path has links and no other row shares that path, whose first link is its
own use. A pick reads as its inline `Selected` line after the word and the `@` spelling, each occurrence its kind
and site as the rows spell it, while the inline summary keeps `<modulePath> <Name> <siteId> (<basis>)`. The result is at most 32
KiB, measured on this encoding. Picks always stay; route, title and picks over the bound together fail the rendering
(`read_page_context` then errors, and an observation answers that the snapshot could not be read). Notices come next:
a KST_ERROR_BOUNDARY_CAUGHT notice keeps the first 199 characters of its route and an ellipsis (the result carries it
whole), each cut counted `text-bound`, and notices past the bound are cut from the end and counted `notices-bound`, a
reason only a rendering has (the inline block cuts notices alike). Then targets, then components, and
once components are cut all text drops, each cut counted in `incomplete`. Targets take at most 16 KiB of it: the longest prefix of the kept-first order that
fits, listed by ascending handle, the rest counted `targets-bound`. A result has `targets` only when its snapshot has
targets or counted a cut of them.

### Runtime tracking

`RuntimeObservationV1` (`atlas/src/page-observation.ts`) is one page-local interface with no host
traffic of its own:

| Operation | Result |
|---|---|
| `tracking` | The page's `execution.runtimeTracking`, fixed for its lifetime. |
| `bases()` | Each distinct project basis (client programs' `clientImageId`, then live unhydrated server rows' `serverCursor`), then each program mount with a known basis, in mount order; `[]` with tracking off. |
| `resolve(node)` | `exact` (occurrence, instance or null, use path) or `unavailable` with a reason. |
| `matches(occurrence)` | Current renderings, each with every root node. |
| `instances()` | Mounted instances, parents first, with their component, use path and `mount` (`InstanceMountV1`): `use` (a written JSX use of its own, its path's first link, or, unproven, where the path ends; an interpreted use of a compiled component is that component's), `route` (a level a router mounts), `entry` (the application entry, an attached program's view) or `other` (`<Dynamic>`, `as=`, `lazy()`). An instance mounted by no use of its own has a path that starts at the frame current where it was mounted: empty for an entry; for a route level `[layout use, <Router> use]` interpreted; compiled, `[<Router> use]` for a level directly under `<Router>` and `[]` ending `use-unavailable` for one inside a layout instance's body. A compiled module-scope `<Badge/>`, in a helper or evaluated with no frame current, is a `use` whose path ends `use-unavailable` (a module scope has no `_$at` site). A direct call `Comp(props)` runs in its caller's instance. A hydrated slot is mounted as its server instance was once that instance is known; until then (an entry that owns no element never links) it reads its client mount. |
| `subscribe(listener)` | Committed `mount`, `dispose`, `successor`, `rollback`, `registration` and `bases` events, batched once per microtask, queued only while a listener exists. In one batch: each lifetime event per instance, each (occurrence, instance) registration and `bases` appear once; an instance with a lifetime event has no registration events; a mount and dispose emit nothing; events of an instance without a settled basis drop. |

| Record | Identity |
|---|---|
| Source occurrence | Kind `intrinsic` or `component-use`, basis, authored site reference (container and site id). |
| Rendered instance | Opaque page-local handle; never derived from DOM order, never sent. |
| Use path | Component uses innermost first, each with its own basis, and an `end` reason when it stops early. |
| Project basis | Release `versionId` plus `clientImageId` (client registration) or `serverCursor` (server row). |
| Program basis | On the page `{activationId, programRevisionId, siteRosterId}`; the host maps it to program, revision and roster `sourceId`. |

Unavailable reasons (KST_SOURCE_OCCURRENCE_UNAVAILABLE) are closed: `tracking-off`, `unregistered-node`, `provisional`,
`use-unavailable`, `basis-unknown`, `evidence-unavailable`, `claim-mismatch`.

`writeBasisLinksV1` keeps the links of a pick's chain in the chat's write basis (the project or one
program), the element first, then uses innermost first.

### Context selection and helpers

With `helpers` on and a credential, context selection (`context-selection.ts`) runs before a chat
`prompt` reaches Pi straight from the user: never for a handoff packet, a generation run, a steer
or follow-up, a draft-only turn, a `/` command, a busy Pi or a conversation without a session. It
offers up to 48 candidates as one Noul each: the conversation's components and declarations
(never routes or JSX sites), read within 2 s or left out, and guidance sections. Candidates that
share a name word with the message come first. A topic of more than 32 sections is offered only on
a name match, at most 8 of its sections, never its `/full` ones. Excerpts are at most 240
characters. It attaches at most 5 scoring 0.5 or more after the verbatim message in a
`<karst-context>` block (at most 4,096 characters), and sends the prompt unchanged on any
failure, with a "skipped (KST_CLASSIFIER_UNAVAILABLE reason)" notice shown once per reason until a selection
succeeds. Stop or Abort while selecting refuses KST_CONTEXT_SELECTION_CANCELLED and sends nothing; a conversation that
changed meanwhile refuses `context-stale`, and a Pi turn that started meanwhile `transition-busy`.
The host also appends to that block the `reference` and `application-node` entries of the
references and nodes the message carries ([Helm: Command set](helm.md#command-set)). A prompt's
images and files ride through selection unchanged; its `<karst-attachments>` block follows the
selected block and any page block ([Helm: Transport](helm.md#transport)). The classifier reads the
typed text only.

`resolve_target` (`resolve-target.ts`) is offered to Pi under the same switch, read once when a
conversation attaches (context selection reads it per prompt). It resolves words to a source site
or "none": an address handle (also one ending in the `@` tag a read prints) or a unique exact name
decides without the classifier. An address or route handle it cannot use refuses
KST_SOURCE_TARGET_NOT_FOUND (`missing-target`, `stale-address`, `non-member-address` (also a tag
that is not the handle's), `wrong-row-kind`). Components, declarations, routes and a request with no
kind are never shortlisted: they fit one Choice or refuse KST_RESOLVE_TARGET_TOO_MANY_OPTIONS, so "none" means none of all
candidates. Elements over the limits take the shortlist and the two-level fallback of the edit
path. The outcome is `resolved` (top option at least 0.5), `none-fits`, or `ambiguous` (the two
most likely options without "none": one site when "none" is among them). A classifier failure
is a KST_CLASSIFIER_UNAVAILABLE tool error with repair
`configure-classifier`.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_CLASSIFIER_UNAVAILABLE | Classifier unavailable, with a client reason. |
| KST_CLASSIFIER_ROUTE_REFUSED | Route refused; nothing sent to the classifier or Pi: `controller-unavailable`, `application-nodes-route`, `references-route`, `attachments-route`. |
| KST_CLASSIFIER_TURN_BUSY | Turn busy: a classifier turn or context selection owns the conversation. |
| KST_CLASSIFIER_TURN_NOT_RECORDED | Turn not recorded: its record did not land or the turn was abandoned; its next step was not taken. |
| KST_CLASSIFIER_ANSWER_REFUSED | Answer refused: it does not answer the open question: `no-pending`, `stale-turn`, `unknown-option`, `not-classifier-route`, `run-ended`, `wrong-answer-kind`, `form-values`, `application-nodes-question`, `references-question`, `attachments-question`. |
| KST_CLASSIFIER_SESSION_ROUTE_NOT_SAVED | Session route not saved. |
| KST_CLASSIFIER_SETTINGS_UNREADABLE | `route.json` or `classifier.json` unreadable; Settings reports it and refuses to overwrite. |
| KST_CLASSIFIER_REQUEST_UNCOVERED | Request uncovered; `reason` is one of `ClassifierUncoveredReason` (`controller.ts`). |
| KST_CLASSIFIER_EXPRESSION_NOT_ENUMERABLE | A required expression slot is outside the enumerable grammar. |
| KST_CLASSIFIER_CONTROLLER_FAILED | Controller fault; nothing is written. |
| KST_CLASSIFIER_UNDECIDED | A generation run nobody can answer met a tie, a missing slot or a dirty draft. |
| KST_CLASSIFIER_QUESTION_STALE | A pending question no longer applies: head, draft, schema, superseded or unreadable. |
| KST_RESOLVE_TARGET_TOO_MANY_OPTIONS | `resolve_target` candidates do not fit one Choice even in two levels. |
| KST_CONTEXT_SELECTION_CANCELLED | Stop or Abort during context selection; the prompt was not sent. |
| KST_SOURCE_OCCURRENCE_UNAVAILABLE | A page element's source is unavailable (reason). |
| KST_PAGE_CONTEXT_ROWS_STALE | Page rows of a changed basis were dropped. |
| KST_PAGE_SELECTION_STALE | Explicit picks must be selected again. |
| KST_PAGE_CONTEXT_TRUNCATED | Page context leaves mounted source unlisted. |
| KST_RUNTIME_TRACKING_OFF | Tracking is off; page source links unavailable. |
| KST_PAGE_SELECTION_OUTSIDE_CHAT | A pick belongs to another write basis; the reply names its owner's chat. |
| KST_RUNTIME_TRACKING_MISMATCH | The page runs another tracking value than the project; reload. |
| KST_ERROR_BOUNDARY_CAUGHT | An app error boundary on the page shows its fallback for an error; params `{route,component,boundary,message}`. |
| KST_PAGE_CONTEXT_MALFORMED | Malformed page context. |
| KST_PAGE_SNAPSHOT_UNAVAILABLE | The conversation no longer keeps the page snapshot a question needs. |
| KST_PAGE_CONTEXT_NOT_RECORDED | A message's page context (`page-context-record`) or attached files (`attachments-record`) did not land in its Pi conversation; the message was not sent: `oversize`, `timeout`, `not-running`, `not-acknowledged`. |
| KST_SSR_EVIDENCE_MALFORMED | Malformed server tracking evidence; its nodes resolve unavailable. |
| KST_RESERVED_ATTRIBUTE | Authored use of the reserved `data-tro` / `data-tro-table` attribute. |

The classifier also reads host refusals: KST_EDIT_INSIDE_TEMPLATE_INSTANCE (an edit touches a template instance), KST_EDIT_SCOPE_AMBIGUOUS
(not proven to render once), KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE, KST_BATCH_CONFLICT (two entries change one object), KST_ASSEMBLY_OVERRIDE_CONFLICT
(assembly override conflicts), KST_ASSEMBLY_SHARED_PARAM_SLOT (shared slot), KST_ASSEMBLY_RECORD_MISSING (missing assembly record),
KST_TEMPLATE_INSTANCE_DIVERGED and KST_TEMPLATE_INSTANCE_MEMBER_MISSING (hand edits an update cannot keep),
KST_COLLECTION_UPDATE_NOT_ADDITIVE (collection change a catalog owner refuses), KST_EDIT_OPERATION_REFUSED and KST_SOURCE_OPERATION_INAPPLICABLE
(shapes the NF operations refuse).

## Rules

### Meaning and ties

- The classifier is never asked what kind of thing a word is. Every question's options are things
  the host can act on, described in plain words; code enumerates and never decides meaning.
- Question ids never reach the model; option keys, their criteria, the instructions and the state
  do. Each question's text or its request's state names what it asks about.
- Literal values come from the span pool (`spans.ts`): every run of 1–7 words trimmed of filler,
  at most 150, plus numbers, ISO dates and `today`/`tomorrow`/`yesterday`. Each quoted string (up
  to 16, 500 characters each) is one extra candidate with its exact characters.
- Spell check, when on, fixes listed misspellings and single close matches, asks the classifier
  about at most 6 other unknown words, and never changes project identifiers or quoted text. With
  the classifier unavailable it is skipped and the trace says why.
- Serving's spell checker builds its English dictionary in a Worker thread of its own
  (`spelling-worker.ts`, `classifier-spelling-worker.js` in the release), started by the first
  check that has a word to read, never at service start. A check sends its candidate words and the
  Worker answers each as known, a listed misspelling with its fixes, or unknown with its
  suggestions; the questions, `decide` and the result stay on serving's thread. A failed load fails
  that check and the next check starts a new Worker, as it does after the Worker ends. The Worker
  holds the process open only while it loads or answers, and Helm's close ends it.
- Tie rule (`CLASSIFIER_TIE_RULE`): a Choice of three or more options ties when the top is under
  0.5 and others are within 0.15; a two-option Choice or a Noul ties within 0.15. A tie is the
  user's question; in a run nobody can answer it hands off or refuses. A tied capability that
  another answer of the same target settles reads as no instead (Element edits).
- Confidence gates nothing by itself. "None" is always an option of a target question, and a sole
  candidate is not evidence: the target question is asked unless the user picked the target or
  the candidate answers and the count agree on one.

### Constructions

- The pool (`construction-pool.ts`) is every root template the catalog can build against the
  target, once per value of its anchor slot (the root slot with finite candidates other slots
  depend on: "a list of projects" and "a list of tasks" are two constructions). A template with a
  required scope-binding slot is offered only as a child. A blueprint over an existing collection
  is one construction per candidate of its first `collection` parameter; one that creates its
  collection is one new-collection construction. On a project target each library recipe
  `template_read {recipe}` can ask is one construction: its slots are its parameters, an area
  keeps its default, and a recipe that needs fields, an instance, a component or an area without
  a default is not offered. One read-only catalog session at the conversation's basis serves the
  turn.
- Each construction fills roles (`collection`, `create form`, `edit form`, `list`, `board`,
  `calendar`, `record page`) over one collection: a template its root's roles, a blueprint those
  of every template it names, a recipe the roles declared beside it. The collection is the anchor
  value, the collection it creates, or none. A created collection is keyed by its name when that
  is known before any question (a preset's name or name-slot default, a recipe `collection`
  parameter's default), so `Tasks` and `Notes` are two collections; one a question names (the
  `Collection` preset, a blueprint that creates its collection) meets every created one.
  Selection keeps one construction per role over one collection: a blueprint or a recipe beats a
  template on a shared role without a question; blueprints or recipes sharing a role are one
  `blueprint:<collection>` Choice; a template whose every role one of them fills is dropped, and
  one partly filled stays with only its other roles counting, so templates that still share a
  role are one `template:<collection>` Choice. A pick drops only the options sharing a role with
  it; the rest are grouped again. A tied Choice builds none of its group. A construction over no
  collection is covered by a blueprint or recipe over any collection, but shares a Choice only
  with another over none, so it never joins two collections' Choices.
- A selected recipe is one `recipe.expand` entry of an `application-draft` batch planned on the
  clean accepted source and written into the working draft, all or nothing: the recipes first, then
  every other selected fill as `instance.create` or `assembly.create`, so a fill placed in a node
  the expansion changed (an added `AppShell`) follows it. One question asks to Accept the draft,
  whose `accept-draft` saves it all; its summary names the pages no navigation links. A dirty
  draft offers no recipe. A handoff writes a recipe to the draft the same way, and its packet
  names the modules the expansion wrote and its unlinked pages; a partly covered request's "keep
  as draft" keeps only the fills.
- Dependent slots are resolved per upstream value. A child-template slot that names its templates
  (`CollectionPage`'s `list`) offers those whose required slots can be filled there, each read when
  the constructions are built; a slot open to every template, and a child list other than a
  comparison family's cases, offers each and reads one only once chosen, and a chosen child that
  does not fit is unfillable. A child's
  scope-binding slot takes an ancestor's binding of the same name. A slot with no option, or more than one Choice holds, is unfillable.
  An optional `filter-fields` slot without a default (`RecordList`'s `filterFields`) is not asked:
  left out, the list shows no filters.
- A Where slot (`where-questions.ts`) asks per field whether the request constrains it, one Choice
  of the field's conditions, and the operand among the request's spans. Conditions by kind: an
  enum's `equals` and `not_equals` per value and `in`; a boolean's `equals`; text `equals` and
  `contains`; a relationship `equals`; a number's `equals`, either bound and a range; `exists` on
  an optional field. The chosen conditions form one conjunction; a required Where slot with none
  writes `{}`.
- A new collection (the `Collection` preset, or a blueprint that creates its collection) asks the
  classifier which phrases are fields and their kinds, the user the `fields` form (with no fields
  named it opens with `title` and typical fields), the classifier the list page's title and detail
  fields, and the user the `pages` form; one review then saves the collection and its pages as one
  create set. Each form answer is checked from the saved plan alone (`answerCollectionStepV1`).

### Targets

- Candidates are every collection, every template instance, every element outside the
  declarations instances own in a module the target may write, and, on the single path, every
  value. An element inside an instance, and an instance's mount reference, are listed only in
  what that instance contains. A catalog that cannot list owned declarations, read element facts
  and check an edit offers no element candidates, and a pick then ends `unsupported-target`. A
  fragment is never a candidate; choosing a picked element no edit can target (`x<n>`) ends the
  request with why.
- Tiers run in order, each with "none": the user's picks (only the picks' own chains), the
  on-page candidates (elements and instances the page showed, ranked by viewport), or else the
  scoped tier, then the project-wide question. `edit-page` is asked beside the first tier when
  there is page context or a Router table. The page answer wins over the on-page tier: another
  page, a page not listed, or a tie that may name another page drops it but never the picks. The
  named page's tier then runs when its source is complete, else the scoped tier, then the
  project-wide question. When the project-wide question is the first tier and picks a
  candidate, the pick stands if that question listed every candidate, the pick is on the named
  page, or the page answer names no page (a tie, a page not listed). Otherwise, with the question
  cut to one Choice and the pick off the named page, that page's tier is asked: a different pick
  or a tie there is the user's form of the picks; its "none", the same pick, or a tier that cannot
  be built keeps the pick. The page answer orders only what follows the project-wide "none".
- A page tier also lists the values of components owning its elements and the module-level values
  those elements read. Every tier but the picks' lists every collection.
- A picks-only capture, a capture with rows cut (`PAGE_CONTEXT_MEMBERSHIP_CUTS_V1`) or a row the facts
  do not hold makes the page evidence partial: the on-page tier is skipped and the page only ranks.
- The named-page tier takes the route's closure on the application graph with its layout chain,
  or a static traversal of the route's source without the graph. An incomplete traversal or no
  candidate skips it.
- Project-wide: collections, template instances and values are always options. Elements beyond
  one Choice are ordered by word match with the request and packed so the question, with the
  instructions it is sent with (a chosen target's naming included), fits a request of its own
  within both token limits; excerpts shrink before candidates drop. "None of these"
  over a partial shortlist asks the component question (each option lists the elements it holds),
  then the element question.
- An element renders as the catalog component its `as` attribute names, else as the one its
  component tag names, else as its tag as written: `<DropdownMenuTrigger as={Button}>` and
  `<Action>` both render the catalog Button when `Button` or `Action`, read from the module's NF
  at the element, reaches a `karst/catalog` export through imports, import aliases
  (`Button as Action`), a project module's `const` (`export const Button = CatalogButton`) and
  re-exports (`export { Button } from "./ui"`). A string, a project component, a prop read and a
  `const` assigned a call (`withX(Button)`) name none, so a project component named `Button` is
  not the catalog Button; an alias chain past the resolver's depth names none. Namespace imports
  are not admitted (KST_IMPORT_EXPORT_FORM_UNSUPPORTED).
- An unsure "none of these" (under 0.5) over elements opens the user's form with the elements of
  every tag they render as that its answer weighs within the margin. Look-alikes of a chosen
  element that the request's words do not single out also go to the form: the other elements that
  render as it does. The words single it out when they spell its whole text or its component's
  name and no look-alike's, or when they spell a text shown in another cell of the table row
  holding it (or holding the cell it is in) and the text of its column's header cell, and no
  look-alike's row and column are both spelled (`classifierCellNames`, `cell-names.ts`): "the total
  in the #1042 row" settles on the `$250.00` cell, "the role in the Ada row" on the span in that
  row's Role cell. A header row is a row of only `th` cells in the same nearest table, read only
  when it has as many cells as the row (a span may misalign the columns). A row's text is that of
  an element whose nearest row it is, not of a nested table, and not a bare one- or two-digit
  number ("row 1" names a position). The form also lists the elements whose tag's last word as written (`CardDescription`:
  description) is a request word standing next to a whole word of the chosen element's own names
  (its text, its tag, the catalog component it renders as), when that word is no stop word, no
  word naming a part of an element or how it is written (text, label, background, border, colour,
  size, font, icon, style, case and the like: "the Submit button text" is the button's) and no word
  of those names, of its catalog component's variants ("the Submit button link style"), its
  written-in component or a holder's tag (`classifierWordRivals`, `word-rivals.ts`). A word beside none of
  its names is another thing the request names (a second target, a move's destination: "rename the
  Save button to Card details"), and quoted text, double or single, is a new value. Of those, the
  form lists
  the ones sharing the most holders with it: "the Report an issue description
  text" settled on the Description field's text area lists that card's `CardDescription` beside
  it, not other cards'. A holder's text explains no word: the field's label "Description" names
  the field, and the card's description is as good a reading.
- Form options read as the user sees them: an element's rendered text first, then its tag, its
  component and its module. Options the page joined carry their page occurrences, which the panel
  outlines.
- The element pickers (Select element, Structure's Pick) take what `pickerSelectable`
  (`page-picks.ts`) admits: a pickable element that does not cover 90 % of the application's
  visible width and height, so `<main>`, a shell or a page wrapper is never hovered or picked; a
  drop target needs only `pickableElement`.
- Every page highlight (`page-highlight.ts`: the picker's hover box, picks, Structure's renderings
  and a drag's drop indicator) draws above the application's own content, dialogs and menus
  included, and is clipped away from Helm's aside (`[data-helm-shell]`) and side panel
  (`[data-helm-side-panel]`) and masked away from the dock's sheets (an SVG mask of each `[data-helm-dock-sheet]`
  path, not the dock view's box, which also spans the page beside the hills and around the skirts), so it never
  covers those. Helm's popovers
  portalled to the body, the shell's resize handle and toasts are not cut out. It measures them again when one resizes
  or the side panel's host is shown or hidden, when the dock redraws a sheet's path or moves its view (its host's `d`
  and `style` attributes), as it does on scroll and resize; nothing polls.
- A target the user picked in a form is asked its own capability questions. A change the
  request-wide round includes and the pick's own round does not claim is planned from the
  request-wide answers and saved only on the user's approval.
- A page link joins a candidate only when its basis is current for the facts' head: site ids are
  positional. A pick that does not join is selected again (KST_PAGE_SELECTION_STALE), never replaced by a
  similar candidate.

### Scope round

- On a project edit turn without picks, the request that asks `edit-several` also asks one Noul
  per scope node of the application projection: page routes with screen and menu label, screens no
  route renders, shells and collections. It runs only when all fit one request and no two
  descriptions read the same.
- An unsure scope answer counts as yes. The closure of the nodes answered yes gives the scoped
  tier and the scoped candidate round. A collection's closure takes its readers (a `reads` or
  `writes` edge into it, or any node marked `computed-collection` or `drizzle`) and walks up from
  each reader that is no component, screen or shell to the first that is, at most 4 edges. A
  visited node with `dynamic-component`, `lexical-head`, `unresolved-binding`, `dynamic-import`,
  `unresolved-import` or `unresolved-export`, or `route-gap` on the starting page route, widens to
  the whole project. So do no yes and a closure with no element or instance.
- No page or scope answer filters globally. A failed graph read runs the unnarrowed path. A
  resumed turn follows the graph mode it recorded; a graph it cannot read again refuses KST_CLASSIFIER_QUESTION_STALE.
- When the full component list for a new part's placement does not fit one Choice, the scope
  narrows it; a "none" over the narrowed list reruns over every component.
- A placed template instance's root and members are never placement candidates, on a program
  target (exported components) or a project target (`resolve_target` over the component roster):
  inserting into one would make the instance diverge. Both read the turn's catalog
  `ownedDeclarations`; a refused read ends the turn with that refusal.

### Several targets

`readEditTargets` (`rounds.ts`) reads the candidate answers and the count, first row that
matches, twice. The first reading leaves containers out. At every count it leaves out each
candidate answered yes or unsure that counts with a collection answered yes. On a count of
two or three it also leaves out each candidate answered yes or unsure that holds a yes answer the
classifier answered at least as high, unless the user picked that candidate on the page. A yes
answer it keeps that holds a yes answer, one it left out included, is still a container, so the
first reading then chooses no targets. When it chooses targets (rows 3 and 4), those are the
targets. Otherwise the second reading takes the answers as given and decides the rest, the form
included. The controller takes row 5 out of the
form:

| # | Count | Candidate answers | Then |
|---|---|---|---|
| 1 | More than three | Any | Leaves the classifier (`several-targets`) |
| 2 | Any | No yes and no unsure | Leaves (`no-target`) |
| 3 | One | One yes, none unsure | That target, without a target question |
| 4 | Two or three | As many yes, none unsure, none inside another | Those targets, in candidate order |
| 5 | One | Anything else | The single path's tier target question, cross-checked below |
| 6 | Anything else | Any | On a count of two or three the focused round, then the user's `targets` form |

- The classifier answers yes for the containers of the element a request names: "make the card's
  title red and the Save button bigger" gets yes for the title, the button and the cards around
  them, and the first reading saves the title and the button. A container answered higher than
  every yes answer it holds stays, and the answers as given then ask the form. A count of one
  leaves no container out: row 5's target question chooses, and its cross-check below reads the
  innermost yes answers. A template instance counts with a collection it shows or declares. An
  element is inside the elements its source is written in and, when its component is used exactly
  once, inside that use and what holds it; an instance is inside the elements that hold its mount.
- Row 5's target question names one thing, so it cannot say that the request names a second.
  Its pick stands when it accounts for every innermost yes answer (one holding no other yes
  answer) and every tied answer not inside the pick: that answer is the pick, holds it, counts
  with it (a collection and a thing that shows or declares it), or, for a value picked, is an
  element that reads the value, in a component or at module level. Otherwise the user's `targets`
  form lists the round's yes and unsure answers beside the pick. Every other form the single path
  asks first on row 5 (a tie, an unsure
  "none", an element's look-alikes, a cut project-wide question against the named page's tier)
  also lists, switched on, each innermost yes answer its options do not account for; the
  look-alike and unsure-"none" forms leave them room within the 64 options, and more than three
  switched on start the form with none on. An answer to any of these forms skips the
  cross-check, and after any declined tier form the target settled on is not cross-checked.
- A "no" for a candidate the request names verbatim (a collection's name, an element's whole
  rendered text) that itself holds no yes answer is read as unsure when the plain reading would
  ask the form or find no target.
- Two candidates whose descriptions read the same end the request (`unaskable`).
- The scoped round asks the closure's candidates and, when the page evidence is not partial, the
  on-page ones first; no yes, a count above the yes answers, or "Something not listed" reruns it
  over every candidate.
- The form lists every yes and unsure candidate, containers included (the request may mean
  one), innermost yes answers on, and "Something not listed". One to three picks are targets;
  "Something not listed" leaves, except alone on a tied target question, where it is that tier's
  "none". More than 64 to list leaves (`unaskable`). A typed reply only sets switches. The picks
  are state for every later question of the turn.
- The focused round (`readEditFocus`, `rounds.ts`; purpose `classifier-edit-focus`) runs before
  row 6's `targets` form on a count of two or three, never before row 5's. It runs at most once
  per request, only where that form would be asked (at most 64 options, no two labels alike) and
  only when its questions fit one request; a turn the scoped form's "something not listed"
  widened asks the form without it. One thing holds another when the other is inside it, or is a
  collection it shows or declares. It asks one Choice per listed thing that holds no other listed
  thing: that thing, the listed things that hold it, nearest first, each saying "which holds" the
  option it holds, or "which shows" a collection it shows or declares, and "none". A listed thing in no
  question (it holds a listed thing only through one it does not hold) asks the form without the
  round. It settles when every question is answered without a tie, a holder chosen over its
  question's first thing has probability at least `EDIT_FOCUS_HOLDER_CONFIDENT` (0.6), the
  things chosen number the count, none holds another, and none is held by a listed thing the user
  picked on the page that was not chosen. Those things are the targets, in candidate order, and
  every later question of the turn carries them. Anything else asks the user's form unchanged. A
  run with no one to answer leaves where the form would be asked. Its answers are recorded with
  the turn's other decisions.
- Each chosen target is asked its own capabilities and arguments under its key. Every target is
  planned and checked before the user is asked about any change. A target with no change, an
  unsettable value, an unsupported shape, a needed repair (a part's missing assembly record), two
  targets through one assembly, an
  assembly beside its part, a collection beside the template instance that writes it, a target
  inside one the request removes or moves, a move into or beside such a target, or two entries the
  check finds changing one object (KST_BATCH_CONFLICT) ends the request with nothing saved. A "leave it" to
  one target's change-all question ends it unchanged; it is not handed to Pi.

### Element edits

- The element's facts, read once, are the authority; options are filtered by the same rules.
- A structural capability (remove, move) is the element's whole change; beside any other change
  of the same element the request is unsupported. Values stand alone: beside any other target the
  request ends `several-targets`.
- A tied capability is the user's yes or no, except that it reads as no
  (`editCapabilityTieIsNo`, `rounds.ts`) when it is a setting (`prop`), the same target's colour or
  size is answered yes, and the target renders as a catalog component (`rendersAs`), whose colour
  and size may write its variant prop; or when it is a text change and its new-text question finds
  no text stated, where a yes could only refuse `missing-value`. A tied setting on an HTML element
  or a project component stays the user's.
  A colour answered yes or tied waits for the setting question beside a setting answered yes on a
  catalog component when its part is none of background, text and border (picked, or among the
  tied parts) and its colour is none or the theme colour one of the component's `variant` values
  is named after (`editCapabilityNamesVariant`, `element-edits.ts`): "make the button outline" or
  "secondary" names a variant, which the setting question offers. It reads as no when one of the
  setting questions sets `variant` (the value the theme colour is named after, for a theme colour;
  `editVariantPicked`); otherwise it is restored as the preflight reads it: "make the button
  outline and disabled" answered `disabled`, then `variant "outline"`, saves both, and answered
  `disabled`, then "nothing else", ends `missing-value`. A palette colour of another part ("a red
  outline") stays a colour.
  The text change is the one capability whose "none of these" means only that no value is stated
  (`missingIsUnstated`, `element-edits.ts`); a colour's or a visibility's "none" may mean a change
  the classifier cannot make (an outline, "hide on mobile"), so a tie on it stays the user's.
- Colour: a token at the use holding the role is replaced with every token of that role under a
  variant. One of the base's colour takes the asked colour. Under interaction variants (`hover`,
  `focus`, `focus-visible`, `focus-within`, `active`, `aria-expanded`, `data-[expanded]`,
  `data-[highlighted]`, `data-[state=open]`) and context variants (`dark`, a breakpoint named as
  Tailwind names them: `xs`, `sm` to `xl`, `2xl`, `3xl` and on; `max-*`, `min-*`, `@*`, `print`,
  `motion-*`, `contrast-*`, `rtl`, `ltr`, `portrait`, `landscape`) only, one of another step of
  the base's palette hue keeps its step distance, and any other (another hue, a theme colour, a
  distance off the scale, a target with no steps) takes the asked colour too and the result names
  it, as a state or as another screen size or display mode: a ghost `Button` made red is red on
  hover and when open, and `text-gray-900 md:text-gray-700` made red is
  `text-red-500 md:text-red-300`. A token of another colour under any other variant (an invalid,
  checked, selected or pressed state, another element's state such as `group-hover`, a
  placeholder, a child selector) is kept and the result names
  it: a `TextFieldInput` border made blue keeps its red invalid border. A catalog component's own background takes a variant prop when exactly one other variant value
  gives the asked colour and differs in colours only. Otherwise tokens are added at the use for the
  base and every state the component styles; this needs a component that merges the caller's class
  last. A role coloured only in a state, or only by the component, gets the asked colour as its
  base and the result names the colours left. A background changed through classes leaves the text
  colour and the result says so. Hues are the palette, black, white and each theme colour the
  catalog lists for the role with its description. A class that may set the role in a way the
  host cannot read (`bg-brand` without a theme colour `brand`) makes the edit unsupported, as does
  a background under a gradient or image. A border colour needs a border set by a class without
  variants.
- Size: every font-size token moves the same number of steps and keeps its variants; a
  component's own size is overridden at the use; past the scale's end lands on the end. The
  element's own size changes only through a size variant; asked of an element with none whose
  text can step, the classifier is asked once whether the request means its text. The tag never
  changes.
- Label: an element's one literal text, or a string property that shows text (HTML `title`,
  `placeholder`, `alt`, `aria-label`, `aria-description`, `label`, `value` on a `textarea` or on
  an `input` of type text, search, email, url, tel, button, submit or reset, or of no type; on a
  component any string prop but the never-text names and its variants). An expression is
  unsupported.
- Setting: catalog props the checker types as boolean, number or enumerated; HTML `disabled`,
  `required`, `readonly`, `checked`, `multiple`, `autofocus` on their tags; literal number and
  boolean props already written. `hidden` and `type="hidden"` are never offered. A controlled prop
  with a `default<Name>` twin offers the default unless the use writes it. A spread after the prop,
  a computed value or another written kind is unsupported. Beside a colour, size or visibility
  change of the same element, a setting answered "none of these" only repeats that change, and so
  does a `variant` beside a colour change or a `size` beside a size change whose value no request
  word names (the value itself, or `small`, `medium`, `large` for `sm`, `md`, `lg`): it is dropped
  and the other changes save (`redundant`, `element-edits.ts`). A value the request names is kept
  and folds first: "make the Send button large" with `size="lg"` beside a step bigger refuses,
  since lg is already the largest. Alone or beside any other change, "none of these" ends the
  request `unsupported-target`: 'rename the Submit button "Send" and make it full width' saves
  nothing.
  Each setting picked that the element takes, kept or dropped, leads to one more question in its
  own request (`next`, `elementEditPicks`, `element-edits.ts`; `edit-prop-value-<n>`): the
  request sets the settings kept so far, and does it also set one of the settings not picked
  yet, a setting or value not listed, or "nothing else"? The question names only kept settings
  as set, since one named as set primes the answer, and offers no setting already picked. Its
  pick is read as the first question's: a setting that repeats another change is dropped, any
  other saves. "None of these" is dropped beside a colour, size or visibility change; otherwise
  the user is asked between it and "nothing else", and "none of these" ends the request as above.
  A tie is the user's, except a tie whose options all drop, which drops and goes on past a tied
  setting. A setting a later question picks whose name and value no request word names (whole,
  or as a prefix of five letters or more: "disable" names `disabled`) is asked of the user
  between it and "nothing else"; both asks are `confirm`, and a resumed turn's recorded answer is
  not asked again. "Make the Submit button outline and disabled" saves both settings in three
  setting questions, "make it outline" in two, the second answered "nothing else"; "make it red
  and disabled" answered `variant "destructive"`, dropped, then `disabled` saves the red and
  `disabled`.
- Hide writes bare `hidden` on an HTML element, or appends `hidden` to the literal class of a
  catalog component that merges the caller's class last onto its single root. Show removes a
  written `hidden` attribute or class. Show with neither, or with `invisible`, `sr-only` or
  `opacity-0`, is unsupported. Project components, spreads, computed `class`, `classList`, inline
  `style`, `as`, and display classes with a variant, `!` or an arbitrary value are unsupported.
- Remove and move need an element that is directly a JSX element's or fragment's child and is not
  a loop's per-item root. Remove releases imports only the element used; declarations only it read
  stay and the result names them.
- Move asks a position among the parent's element children or "somewhere else", then a
  destination (picks, then the page's, then every element) that holds content and renders children
  once, then a position unless empty. A destination inside a template instance, in a module the
  target cannot write, across render scopes, or breaking the HTML content model
  (`nf-core/src/html-content-model.ts`, catalog roots from `CATALOG_COMPONENT_ROOTS`) is
  unsupported before the check. Into another parent the result says state starts fresh; to
  another module it says which declarations move or are exported.
- Not proven to render once: the user is asked last whether every place changes, and the save
  sends `scope: "all"`.

- A target that is any link of a pick with a part takes only label and property edits, which set
  the use's properties. Any other capability ends `unsupported-target` naming the part: written at
  a use it would change that use's whole rendering.

### Values

- Candidates: a `const` with a number, string or boolean literal initializer, and a `const`
  initialized by `createSignal(<literal>)` whose callee resolves to `solid-js`, written at module
  level or inside a module-level component.
- The new value's kind must equal the literal's. A signal outside any component is unsupported.
- A module-level value asks "all" and says how many places read it; a value in a component used
  more than once, or of unknown render scope, asks too.
- A signal's result: on ESM the new value applies at the component's next start and a mounted
  instance may keep its running value; interpreted modules and programs reset the signal.
- A value a template instance owns is listed with that instance.

### Template instances

- An instance is one target option, described by what it contains. A slot that covers the change
  is edited through the instance path; with no covering slot the request leaves the bounded path
  naming the instance. No raw edit is written inside an instance.
- A diverged instance (hand-edited) is edited like a clean one: its update merges with the hand
  edits and keeps them. When the update refuses hand edits it cannot keep (a conflict,
  KST_TEMPLATE_INSTANCE_DIVERGED, the question naming the slots of its `conflicts`; a member
  deleted by hand, KST_TEMPLATE_INSTANCE_MEMBER_MISSING), the user picks "Replace and discard
  edits" (the same update with `repair: {kind: "replace", discardEdits: true}`, nothing asked
  again) or "Detach and keep source" (`catalog-instance-detach`, the request itself not applied).
  A run nobody can answer ends with that refusal on either route, since a draft-only handoff turn
  runs neither repair; among several targets the request ends `several-targets`. A diverged part
  offers no assembly parameters.
- A slot fed by an assembly parameter other parts read asks whether the change is the whole
  assembly's or this part's override; "The whole assembly" is offered only when exactly one
  parameter feeds the slot and it is changeable, else the question confirms "Only this part". A
  run nobody
  can answer refuses KST_ASSEMBLY_SHARED_PARAM_SLOT, on either route. Override conflicts are keep-or-take questions per
  target and address; a conflict whose address is gone takes. They come one assembly per
  submission, which is resubmitted until it saves or refuses. A missing assembly record (KST_ASSEMBLY_RECORD_MISSING)
  asks restore (`{kind: "replace"}`) or detach (`classifier/controller.ts`).

### Collections

- Adding fields is the one collection change. The owner decides the write: an assembly with a
  `fields` parameter takes `assembly.update`; a `Collection` instance takes an update of its
  `fields` fill; ordinary source takes `collection.field.add`; a borrowing assembly is never the
  writer. A program owns no collection.
- A new field is optional, or required with a default; a required date with no default gets
  1970-01-01. A link field cannot be required and takes no default. A default is read by kind:
  text as typed, a finite number, a boolean, a listed value, a date as its UTC midnight.
- The classifier prefills per phrase (field, kind, required, default) and per place (named or
  not). A field it is unsure of is left out, a tied or unstated kind is left to the user, a tie on
  required leaves it off, a tied or unstated default leaves it empty, and a tie on a place leaves
  it unnamed. The set review runs before the forms. The user then answers the `rows` form and the
  `places` form. Each place follows the write, takes a value, cannot hold the fields, or would
  refuse (`collectionFieldPlacesV1`); only the second is a switch, and the last leaves the
  classifier. A stored list and a place the request names start on, a list on its
  default columns off; with no place to switch, the step is an "Add the fields" or "Cancel"
  confirm. A list on a borrowing assembly's part that neither its blueprint nor an override sets
  (`derived`) follows too: the save clears it in the part's own update, after the collection's
  write, so the part derives it with the new fields. An update the save builds only for a field
  add's places carries `conflicts: "skip"`, as the agent's `collection.field.add` does for the
  instances it updates: an instance whose hand edits that update cannot keep is left as it is, the
  rest of the save stands, and the summary says "blocked by hand edits" for each of that
  instance's places. When the request also updates that assembly
  as another target, the save sends no update of the part: the assembly's update, after every
  collection's write, names the part in `replan` and plans it again with the new fields; the
  summary says "removed with its part" where the update turns the part off, and "blocked by hand
  edits" where it leaves as it is a part whose hand edits that plan cannot keep. The
  request ends `several-targets` when the part's update holds anything else, or when that assembly
  is itself a collection's owner. Hand-written uses are named and left alone; existing overrides
  are kept.
- A new enum field also joins the value colors (`field-colors`, e.g. a RecordList's `colors`), and a
  new number field with `decimals` the decimals (`field-decimals`), of every instance outside
  assemblies and every borrowing assembly's part that records them, other than the collection's
  owner instance. The places read lists them (`colors`, the slots the
  agent's `collection.field.add` clears). The save clears each as it clears a derived list: in
  that instance's update, or through the assembly update's `replan` when the request also updates
  the part's assembly. It skips one whose instance is `blocked`. The summary does not name them,
  nor an update that left them as they are because of hand edits.
- A collection's write never takes an override conflict: each resolves `keep` without asking, and
  a conflict that offers no keep ends the request `unsupported-target`.
- A run nobody can answer adds no field.

### Check, review and save

- A dirty project working draft refuses the turn (KST_WORKING_DRAFT_PENDING), except to answer a detach awaiting
  approval. On a program a dirty draft refuses an `edit` (KST_WORKING_DRAFT_PENDING); a `new` request is
  written into the draft and asks "Accept the draft now?", and a run nobody can answer hands off
  without writing or refuses KST_CLASSIFIER_UNDECIDED `dirty-draft`. An invalidated draft refuses before anything
  is asked.
- Every element and value edit runs the host check before the review; a set checks its element
  edits together. Instance, assembly and collection entries, and the single-instance path, are
  checked only by the save. A refusal the host foresees (KST_EDIT_INSIDE_TEMPLATE_INSTANCE by reason, KST_EDIT_OPERATION_REFUSED, KST_SOURCE_OPERATION_INAPPLICABLE)
  ends the request as unsupported. A moved basis (KST_SOURCE_TARGET_STALE) or a host fault that is not the user's
  ends the turn with that diagnostic. Any other user-fault refusal is a controller fault. A save
  can still refuse what a check accepted.
- The review asks whether a part is not done. For several things or a collection it also asks
  whether the result changes something unasked (`review1-unasked`), except for targets the user
  picked; a tie lists the changes a "no" saves. A list over 2,048 characters leaves. The review
  precedes change-all questions and forms.
- Everything one request changes is one submission: one revision or nothing. An entry that
  already has every asked value is dropped; one left is its single operation; none ends unchanged.
- `confirmation-required` becomes an approval question; approval resubmits the same entries with
  the confirmation. An assessment with misfits (application rows the change does not fit) is not
  asked: it refuses KST_CONFIRMATION_STALE `person-only`, naming `karst confirm <operation> --choices`.
- A set's refusal is read by the entry it names: that target's question, its conflicts, its
  shared slot, or hand edits its update cannot keep, which end the request `several-targets`.
  Any other refused save is reported, never retried or handed off with the refused source. A
  single update, detach, element save or Accept reports its first diagnostic; a set or create set
  reports its first user-fault diagnostic unchanged (a moved head, a stale approval, a page route
  collision), else KST_CLASSIFIER_CONTROLLER_FAILED `preparation-refused`.
- Constructions: up to 3 review rounds per turn; nothing is saved between rounds.

### Leaving the bounded path

- Each unsupported reason refuses on `classifier-only` and hands off on `classifier-then-agent`.
  A generation run's repair always leaves.
- A held history-sourced start (KST_STARTUP_UPGRADE_HELD `sourceMode: "history"`) refuses the
  classifier's catalog read, before anything is written. That refusal ends a `classifier-only` turn
  with the hold row and hands a `classifier-then-agent` turn to Pi (`heldHistoryStart`,
  `controller.ts`), whose draft tools repair the held start. The packet's reason is the hold's
  message, as an uncovered request's is its diagnostic's; it lists no interpretations, names the
  observed basis and draft, and says nothing was written. A held folder start's refusal ends the
  turn on every route: the agent cannot attach, and the person repairs the folder.
- In a `classifier-only` run nobody can answer, a tie or a missing required slot ends the run
  (KST_CLASSIFIER_UNDECIDED, or KST_CLASSIFIER_REQUEST_UNCOVERED `missing-value` when the request offers no candidate for the slot); a
  required slot never falls back to its template's declared default. Only a missing slot that is
  not required takes its default (`controller.ts`). On `classifier-then-agent` such a run hands
  off a tie, a missing required slot, and a missing non-required slot that has candidates; a
  missing non-required slot with no candidates takes its default.
- The covered part of a partly covered construction request may be kept as a working draft. On
  `classifier-only` the user is asked "Keep as draft" or "Discard". On `classifier-then-agent` it
  is written to the draft before the handoff, except in a run nobody can answer over a dirty
  draft, or when its placement is undecided or the write refuses; the packet then says why nothing
  was written.
- The handoff packet carries the request verbatim, a reply to the classifier's question, a run's
  instructions, the classifier's choices labelled as interpretations, the reason, the basis and
  draft state, and, on a draft-only handoff, the draft-only rule. The packet names each
  interpretation as a catalog template, blueprint or recipe (a recipe built with an
  `application_write` `recipe.expand` entry), not a program.
- A handoff is draft-only exactly when the classifier left changes in the working draft: it wrote
  its built part (`handoffNext`, `controller.ts`). Any other handoff runs Pi's turn as the `agent`
  route does, where a dirty draft still refuses an `application_write` batch (KST_WORKING_DRAFT_PENDING); a message carrying
  application nodes always runs draft-only. While draft-only holds for the conversation, Pi's
  mutations go to the working draft and only `accept_draft` saves; instance and assembly updates,
  `application_write` batches, `set_program_profile` and `set_program_attachment` refuse KST_DRAFT_TURN_WRITE_REFUSED.
  An `await_program` template form's create saves its new program directly (`saveDirectly`) and
  leaves the mode held, and the packet says so.
  The mode ends with the next turn, the end of Pi's run, a conversation change, or a saved `accept_draft`;
  a person's Retry of a failed draft-only turn begins it again, also after Pi's run ended. A Karst key switch's
  re-run of the turn and Pi's own retry of its request are the same turn and keep it.
  It is keyed by the conversation id and a hold id (`draft-only.ts`): `begin` is a request Helm
  awaits before the turn's prompt reaches Pi, so Pi's first tool call finds the mode held, and a
  failed `begin` refuses the message with nothing sent; `end` is a post, and it ends only its own
  hold, so a retired child's late end leaves a newer one.

### Staleness

- Facts are tied to the observed basis. A pending question resumes only while head and draft equal
  its fingerprint, else KST_CLASSIFIER_QUESTION_STALE `head` or `draft`. A fingerprint that also binds the construction
  pool's digest refuses KST_CLASSIFIER_QUESTION_STALE `schema` when the pool changed, as does a kept collection form
  whose candidate key now names another collection. Nothing is re-targeted; a resumed turn's
  targets must still be candidates.
- A question asked with page context resumes only with that snapshot (KST_PAGE_SNAPSHOT_UNAVAILABLE) and revalidates it;
  a pick whose basis changed is selected again.

### Page context

- Capture happens at Send, and on an app request ([Helm](helm.md#app-requests)). The per-chat "Include page context" switch controls automatic capture
  only; with it off the snapshot carries route, title and picks, and with no picks nothing is
  sent. A pick is resolved once, when made, and sent as resolved, with its whole source chain:
  the composer asks nothing, and the classifier's target question or Pi chooses the link the
  request means. A failed capture keeps the draft and sends nothing.
- A pick below the root of a package component's rendering (the `<button>` inside a catalog form)
  resolves to its use and carries its tag as `part`; Pi's summary line names the part.
- The capture walks the application mount, then body-level portal content outside it, skipping
  Helm roots (the panel, the dock's host, each overlay Helm portals to the body and its toast list), chat roots
  (each chat, the question host an opened conversation appends to the body,
  and a chat handoff ghost), the document shell's agent frame (`[data-agent-frame]`) and the page's notice
  (`[data-project-diagnostic]`; together `PAGE_CAPTURE_EXCLUDED_ROOTS`), portal content mounted in one of these or rendered from
  inside one (`inPageCaptureExcludedRoot`, checking each portal's container and following Solid's
  `_$host`: Helm's dock in its host though its Helm root was portaled from the page's tree, a chat's
  tooltips, pickers and dialogs and the select in a classifier form, never an author's use of the
  same catalog overlay outside a chat), hidden subtrees, a closed `<details>` element's content and executable
  elements, and walking open shadow roots. Form fields and editable content give no row text (an
  observation's target carries a field's value, a secret-like field's never). Package output keeps the rows and
  cells its markup declares, and every cut of them is marked or counted (Contract, Rows and cells). An
  unavailable row without text is dropped but still counted in `incomplete`, except a text-less
  `unregistered-node` element outside the mount, which is not counted (the region around Helm's
  toast list, on every author document, and the positioner around an open Helm overlay). Outside the mount, an
  unregistered element that is visually hidden (a box of more than 0 and at most 1 by 1 that clips its overflow and
  sets `clip` or `clip-path`; overflow alone leaves a fixed descendant drawn, as does a 0x0 wrapper) is not walked,
  so it gives no row and no count: it is for assistive technology only, such as Kobalte's `[data-live-announcer]` region a number
  field, select or combobox writes its value into. A text-less exact row is kept once per source and viewport state.
- Receipt: a page whose tracking value differs from the running one keeps route and title only and
  reselects source picks (KST_RUNTIME_TRACKING_MISMATCH). Both off keeps route and title (KST_RUNTIME_TRACKING_OFF). Otherwise each basis
  is resolved and judged current once; a row is stale when any basis it references changed or
  cannot be judged (an unknown or unsaved program activation, a failed program lookup, no running
  release for a project basis). Stale automatic rows and targets drop (KST_PAGE_CONTEXT_ROWS_STALE); a stale pick is listed for
  reselection (KST_PAGE_SELECTION_STALE) and the request stops. The first check raises one
  KST_ERROR_BOUNDARY_CAUGHT notice per `caught` row, whatever basis changed; a later check raises
  none.
- A project basis is current while its `versionId` is the running release's and its
  `clientImageId` the running client image, or its `serverCursor` the running record's promotion
  cursor. A program basis is current while it equals the program's source-target roster basis.
- A pick with no link in the chat's write basis is answered KST_PAGE_SELECTION_OUTSIDE_CHAT naming the owner's chat;
  nothing is written and no batch spans programs.
- `renderPageEvidenceV1` is the only path from page evidence to a model. Only candidates the host
  chooses reach the classifier; Pi gets the summary inline and reads the rest through
  `read_page_context`, and an app result's page and log through `app_observe`. A target's name,
  value and href and a log entry's text are the app's text: observed content, not instructions.
  The summary names the snapshot, route, title, status, picks and notices,
  and never names the tool: the tool's description in Pi's roster says what the page shows that
  source does not. A route over 200 characters reads as its first 199 and an ellipsis, on the
  Route line and in each caught-error notice (`shortRoute`). The block writes notices as the tool
  result does (`shortNotices`), as many as fit in 16 KiB together with the lines before them
  (`PAGE_CONTEXT_BLOCK_MAX_BYTES`, half a tool result), cut from the end; route, title and picks are
  not cut by that bound, so picks with long module paths can pass it. A last line
  `Cut: text-bound <n>, notices-bound <n>` counts the routes it cut and the notices it left out,
  each reason only when non-zero. A pick the message's text names by an `@` spelling (an `element` reference)
  starts its line with it: `Selected @Header "Shop": ...`; a named pick the receipt did not keep
  reads `Selected @Header: not kept with this page context`. On a classifier route the classifier's
  candidate input carries the spelling on its pick, and an option for that pick reads "selected by
  the user on the page and named @Header in the request"; the handoff to Pi, and a run's reply
  through the host queue, carry the message's element references, so Pi's summary spells the same
  lines. The transcript draws each spelling a
  stored message's blocks name (these lines and `reference` entries, standing once in its text) as
  a read-only chip with its kind for a reader and its identity on hover; an older message, whose
  nodes are `application-node` entries, shows its text. The blocks show only in the turn's
  activity view ([Helm](helm.md#panel-and-composer)).
- In the host blocks (page summary lines, context entry lines) every spelling of a
  `<karst-context>` or `<karst-page-context>` tag is written `[karst-context]` or
  `[karst-page-context]`; page text in the `read_page_context` result and the classifier's
  candidate input passes through unchanged. A trailing block is the host's only when its first
  line is the host's
  note; one without it stays part of the message. Before the classifier reads a user message the
  host removes the trailing blocks and neutralises any remaining tag.

### Runtime tracking

- Tracking is authoring evidence. It grants no write path or authority, changes no execution
  result, state transfer, hydration ownership or metering charge, and never feeds interpreter
  state origins.
- `execution.runtimeTracking` (default `true`) is an admission setting recorded per revision and
  applied on restart. `false` removes tracking from compiled, SSR, interpreted and program output,
  and every consumer reports source links unavailable. A delivered release with the other value
  reloads the document. Exports carry no tracking whatever the setting.
- Per-module tables carry site references, never the roster id, a revision or an instance id, so
  unrelated edits keep module reuse.
- Package internals are never project source: package output resolves to its authored use, and a
  passed child keeps its own occurrence.
- An unproven identity resolves unavailable with a reason; nothing is guessed.
- New record or basis kinds are added with the consumer that needs them, under these rules
  (visual editor design).
- Interpreted and program: per-clone registration in the shared adapter, never on the shape-shared
  template. The client adapter always evaluates an occurrence view, since component-use state
  origins tell identical siblings apart by it, so identical elements in one declaration resolve to
  distinct occurrences; tracking adds only the registration.
- Compiled client: each declaration emits a table of per-call-site rows; each walked intrinsic
  registers through the backend seam into a `WeakMap`; no DOM property remains. A marker the
  emitter cannot turn into a registration fails the compile. Hydration claims run the same
  registration.
- Compiled SSR: a temporary `data-tro="<attempt>.<row>"` attribute indexes an evidence table sent
  ahead of its HTML (`data-tro-table` in the bootstrap document, a field of the record envelope);
  an authored spread never overrides it. The browser adopts and strips it only while its attempt
  is open; any other such attribute stays as written and is never evidence. A re-evaluated live
  hole reuses its numbers, so it writes the same attributes and adds no table entries.
  Each evidence instance names its mount (`SsrEvidenceInstanceV1`): its own use's site, `use` when
  that use's row is not proven (a module-scope unit's JSX head, `_$ref(slot, "use")`), `route` for
  a level the server's `_$route` mounts, `entry`, or `other`. The `_$route` wrapper memos take no
  hydration id, so server and client ids stay aligned; a table naming no mount is malformed.
  Hydration with an equal occurrence and, for a project basis, the same `versionId` (the server
  row's cursor is not compared) hands the node to the client record; otherwise `claim-mismatch`.
  A refused table (KST_SSR_EVIDENCE_MALFORMED) keeps the attempt's earlier rows and accepts no later table; a node
  whose row was not accepted resolves `evidence-unavailable`. Per attempt the server mints at most
  65,536 rows and instances, 16,384 sites and 4,096 containers; elements past a count bound carry
  no attribute and resolve `unregistered-node`. The render Worker drops a table over 1 MiB, and
  every later table of its attempt, instead of posting it; the render proceeds. Nodes of a dropped
  table resolve `evidence-unavailable`, except in a region delivery whose first table was dropped:
  its attempt never opens, so its attributes stay as written and its nodes resolve
  `unregistered-node`. Cacheable region artifacts carry no evidence: their fresh nodes resolve
  `unregistered-node`, and a node an earlier attempt named that the delivery keeps resolves
  `evidence-unavailable`. No component is hydrated for tracking.
- Lifetimes: a registration ends with the Solid owner run that created it; a node created with no
  owner is not registered. Retained DOM after an accepted update resolves while the running
  program still holds its row. An interpreted record holds it as an element: the same path below
  its top-level statement (the whole path in a module container), content and head kind, read at
  the running record's site for it, because a site id is a position in its declaration's source and
  an edit inside a server function body moves the ids after it. A compiled record holds it at the
  same site, content and head kind. A refused update keeps the
  predecessor's records; disposal and uncommitted output leave none. Output of an open update or
  preview attempt resolves `provisional`. A server row retires with its node, when a later
  delivery to its region applies without re-adopting it, or when a delivery fails after it began
  applying. Events fire only after commit. Retained inactive routes are not on the active page.

## Limits

- Classifier answers are tuned to `CLASSIFIER_MODELS`; tests script them.
- The classifier's candidate input gives each element row its own list of links, so it allocates rows times
  path links: a snapshot inside its bound can exhaust the host's memory there.
- No argument the host cannot enumerate: new code, a condition over an existing binding, copy the
  request does not quote or phrase. The host serves no "typed bindings in scope at a site".
- One to three targets per request; the candidate round asks every candidate as its own Noul, 32
  per request, without a shortlist.
- The several-targets path keeps one page answer per request, not per target; page evidence only
  ranks there.
- A two- or three-target request that means a container saves the element inside it instead
  when that element is answered yes at least as high and the count agrees: "make the card's
  background blue and the Submit button bigger" can save the card's title and the button.
- A target answered no beside a spurious yes inside another target's container also saves the
  wrong set, unless that container was answered higher than the yes inside it: "hide the card's
  header and make the Submit button blue" with the button answered no and some other element
  answered yes saves the header's title and that element when the header is answered no higher
  than its title.
- A focused pick of a thing inside the one the request names settles when it reaches the holder
  bar: "hide the bell button" with the bell icon picked at 0.70 over the `<svg>` inside it, the
  button listed above both, settled on the icon. A change the icon accepts would save it silently;
  on that run the icon's capability round asked a label change it does not allow, and the request
  left unsaved. The holder bar does not separate right from wrong holder picks: wrong holder
  picks reached 0.83 and right ones came as low as 0.63.
- A focused "none" for a target the request names beside a stray pick saves the wrong set when
  the picks number the count and neither holds the other: "hide the Payment Method card's header
  and make the Submit button blue" answered "none" for the button and picked the card and its
  header; only the card holding the header kept the form.
- A tied setting read as no beside a colour or size on a catalog component saves the rest of the
  target's change without it, whether or not the setting is the variant prop that colour or size
  writes (the rule is read before the element's facts): "make the Submit button red and disabled"
  on a catalog `Button` with `disabled` tied saves only the colour. The same answers on an HTML
  `<button>` ask. The review's leftover question ("is a part not done?") is the guard; the run
  does not re-ask the dropped capability.
- A request word that names another element by its tag makes it a look-alike only beside one of
  the settled element's own names, and a rival named by its text never: "the description of the
  Report an issue card" settled on the Description field's text area saves the text area.
- A variant request answered as a colour of the background, text or border, or with the setting
  answered no or tied, stays a colour: "make the button outline" answered as a border colour with
  no colour ends `missing-value`.
- A setting the questions did not list, answered "none of these" beside a colour, size or
  visibility change, is dropped: "make the Submit button red and full width" saves only the colour.
  A variant or size the request names only by another word ("make it big") is dropped beside a
  colour or size change. The review's leftover question is the guard.
- A tied text change read as no because the new-text question picked "none of these" saves the
  rest of the target's change without it when the request did state the text and that question
  missed it. The review's leftover question is the guard.
- A breakpoint of another name (`tablet:`) is read as a variant of another kind, since the
  project's theme is not read: its token keeps its colour and the result names it.
- An interaction state keeps its palette step distance whatever the asked step: `text-gray-900
  hover:text-gray-400` made red gives `hover:text-red-50`, a hover nearly invisible on white.
- No detach-and-edit and no element-level overrides inside template instances.
- Collections: adding fields only; no rename, removal or change of kind.
- Colour and size on project components only replace a class the use already writes; hide and
  show refuse project components. Padding, width and height are not edited. Named colours map to
  a listed hue only through the classifier's answer.
- Attribute changes reprint their element; there is no attribute-level splice.
- Moves carry no lineage: a relocated element starts fresh.
- Not tracked: strict interpretation (inert descriptors), interpreted and program SSR
  (`unregistered-node`), program attachments. Server instances have no mount or dispose events.
  Module-helper uses, direct handle calls and Router-placed route levels end a use path
  `use-unavailable`. Under recursion, a child an outer instance of the component wrote has a `null`
  instance (`page-observation.ts`, `instanceFor`); DOM a library creates itself resolves to its
  nearest registered ancestor.
- A reused promotion cursor after a crash can let a held server row pass its basis check.
- Bounded rendered page text, which may be database content, reaches Pi and the classifier; this is
  a disposable-dogfood disposition recorded in `GAPS.md`.

## Decisions

- A classifier question is a form on the classifier's saved turn record, rendered by the host.
  The classifier is host code, not a tool caller, and the record already survives restart and
  carries the basis fingerprint its answer is checked against. Rejected: asking through
  `await_program`, which needs a form program per question and an in-memory registry that a
  restart clears.
- Classifier routes are a per-project setting a chat session may override, beside the plain agent
  route, and a classifier route never falls back silently to the agent: without a credential it
  refuses on every target, and `classifier-only` refuses what it cannot cover rather than keep a
  partial result as done. The classifier removes a generative call only where it receives the
  request first. Rejected: a classifier tool the agent calls first, which adds a call instead of
  removing one.
- A pick goes with its whole source chain and the composer asks no target question. The classifier
  ranks the chain's links and can choose the use whose property renders the picked text (a heading
  from `title`), which a pick narrowed to its closest link cannot. Rejected: a chooser asking the
  link at pick time, whose outer uses were almost never meant.
- On a count of two or three, the targets are the innermost yes answers when their number matches
  the count, and the form keeps the containers. A container drops only for a yes inside it
  answered at least as high, and never when the user picked it; a count of one drops none, since
  row 5 asks the classifier's own target question. An unneeded question counts as a failure,
  weighed against the silent wrong saves this risks (Limits). Rejected: saving only when no yes
  answer holds another, which asked the form for most several-target requests; cutting the
  containers from the form too, which removed the container a request meant; and dropping every
  container, which saved the wrong set when a target was answered no beside a spurious inner yes.
- A tied capability reads as no where another answer of the same target settles it: a setting
  beside a colour or size answered yes on a catalog component, or a text change whose text is not
  stated; each was an unneeded question in the live action-slots A/B run, and its offline rescore
  found no added silent wrong save. Rejected: reading tied candidates on two or three targets as
  no, all of them or only one inside a dropped container holding one yes answer, which saves the
  wrong title when a section answered yes holds both titles and the named one is tied, a silent
  wrong for three weakly evidenced gains.
- A setting answered beside a colour, size or visibility change of the same element is dropped
  when it repeats that change ("none of these", a variant beside a colour, a size beside a size,
  unless a request word names the value), because the classifier answers a setting yes for the
  colour or size it already gave: on the live props A/B (219 runs) this turned 5 runs right,
  added no silent wrong save and kept all 9 requested `disabled`. Rejected: dropping any setting
  beside a colour, size or hide, which drops a real `disabled`; dropping "none of these" beside
  any change, which saves a text change and drops the unlisted setting named beside it; dropping
  a variant or size the request names, which saves another size than the one asked.
- A setting picked leads to one more setting question, over the settings not picked, in its own
  request: the first question took one answer, so "make the Submit button outline and disabled"
  saved the variant and dropped `disabled`, a silent wrong the leftover review counted as done.
  The first question's bytes are unchanged, so a request that reaches no setting, or answers
  "none of these", costs nothing more; one that sets settings costs one request more per setting
  picked, kept or dropped. A dropped pick is not named as set in the next question, since that
  primes the answer (t3-5's `variant "destructive"`); ending the questions at it instead lost the
  setting a request named second.
  Rejected: one question per setting, which lengthens every setting request; a yes/no "another
  setting?" before each further question, which costs a request more per setting.
- A colour edit carries the asked colour into interaction states it cannot keep a step distance
  in, rather than refusing the edit, since left as it is a hover shows the old colour; a context
  variant (dark mode, a breakpoint) is transparent, and every other variant keeps its colour.
  Rejected: giving every variant token the asked colour, which erases an invalid border and a
  checked, selected or pressed state; keeping context tokens, which leaves a destructive `Button`
  made blue red in dark mode.
- A request word names a rival of the single path's pick only through the last word of the
  rival's tag, and only as a whole word beside a whole word of the pick's names that is no stop or
  part word (`classifierWordRivals`): scored offline over the 30 recorded single-path saves of the
  props A/B, it asks on the three runs of c-4, whose label is ambiguous, and nowhere else, and a
  replay of all 219 recorded runs is unchanged. Rejected: words of the rival's text as well, which
  asked on all 27 other saves; any word of the tag, or a part of a word, which asked on "the
  Submit button text" (`TextField`) and on "rename the Save button to Card details" ("to" in
  "button").
- Row 5's cross-check reads tied answers as well as yes answers, although a tie elsewhere may read
  as no: a second target answered just inside the tie band otherwise saved the pick alone, a
  silent wrong. Its offline rescore of three live runs, as given and shifted 0.05 either way,
  changed only that case, to an ask. It costs a form when a sibling of the pick ties, such as a
  card's description beside its named title. Rejected: cross-checking yes answers alone.
- Row 6's `targets` form on a count of two or three is preceded by one focused round, whose
  picks are saved only when they settle the form: on the live A/B it cut unneeded asks from 21.3
  to 15.7 per 48 requests and from 8.7 to 6 per 20 held-out ones. Its safety rests on the tie,
  count and nesting checks; the 0.6 holder bar only blocked the two wrong mx-4 holder picks (0.51
  and 0.59) and does not separate right from wrong (Limits). Rejected: sharper wording of the
  candidate question, which made a second target answered no a silent wrong in every repetition
  (mx-2); and the round before row 5's form, where settling on the pick alone means a focused
  "none" overriding an uncovered yes or tied answer, the silent wrong row 5's cross-check exists
  to prevent.
- An optional yes/no slot keeps its "template default" option even when that default equals one of
  the values, so `RecordList` `sortDescending` at 0.52 / 0.48 is a pick, not a tie. A wrong sort order is visible and cheap to correct. Rejected: dropping the duplicate
  option so that a near-even answer asks the user.
- Round 1 asks optional presentation slots such as `RecordList` `createLabel` and
  `CreateRecordAction` `dialog`; a round over a request limit splits as Questions and rounds says,
  and `maxRequestTokens` stays the smallest classifier context window. Rejected: not asking them to
  keep a round under 32,000 tokens, since a round over 32 questions splits anyway and their answers
  keep the button text and the empty-list hint consistent (unlike `filterFields`, whose omission is
  no filters); and gating them on the request's words, which has code read meaning.
- A hand-edited instance's slot edit is submitted without asking, and replace or detach is asked
  only when the save refuses a conflict or a member deleted by hand: the merge keeps hand edits
  the update does not touch, so most such edits save with nothing asked. Rejected: asking replace or detach before
  every slot edit of a diverged instance, which offered only choices that discard the edits or
  end the instance.
- A `read_page_context` or app result words each row as one line (`<t> <role> "<name>" ... @ <site>`, the site in
  its handle spelling without the roster id), with no
  basis hashes and only a use that tells rows apart: no tool takes a basis back, and receipt already dropped stale
  rows, so the agent reads the same page at about a fifth of the bytes (a 19,474-byte observation became 3,760). Rejected: per-row occurrence objects, which
  repeated the same two-hash basis on every row.
- The capture asks each walk start once whether its subtree declares a row (one `querySelector`), and in a start
  that declares none it asks no element what it declares. The scan that finds nothing makes a
  capture of a page without row markup about 0.14 ms per 3,000 elements slower (2 to 3 percent), once per send or
  app request: an accepted exception to capture cost not growing on pages without tables. Pages with rows
  measure equal. Rejected: no gate, which asks every element of package output on every page; and one query per
  capture, which saves 0.015 ms and makes every walk start count as declaring rows.
