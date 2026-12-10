# Live brief trials

Runs a brief through a real Pi on a fresh project and checks the running app. A trial creates a
project from `--example empty` with a release of its arm's commit ([Start](#start)), starts it, drives one conversation over `/__karst/conversations`
with the brief, waits for the turn and its automatic continuations, audits the app in headless
Chrome, then sends each of the brief's follow-ups in order in the same conversation, auditing after
each. Upstream: [UPSTREAM.json](UPSTREAM.json).

Each turn runs with a page open, as a person has one: the harness opens a Chrome context on the
project before the send, with Helm's selected conversation (`karst.helm.selected-session.v1`, in
`sessionStorage`) set to the trial's conversation, and closes it after the turn. The service records
that page's render reports ([Helm](../../docs/specs/helm.md#render-evidence)) and starts no turn from them.
Each message (the brief, each follow-up) is sent from that page, as Helm sends it: the harness waits
for the page's Helm panel to link (`data-link="open"`), then sends with the page's client id
(`data-project-client`) in `x-karst-project-client`. The service runs a turn's `app_observe` and
`app_act` calls in the tab that sent its message ([Helm](../../docs/specs/helm.md#app-requests)), and
its continuations in that tab too, so the model can observe and act on its app; a message from the
harness's own client would answer them `app-detached`. The other requests (create, start, cancel,
history) stay on the harness's own client. That client has no page, and the gateway ends a client
that asked for no feed for 10 minutes, which ends its conversation stream; so the harness asks for
its feed (`/__karst/project/events`) every 2 minutes and drops the answer. In run
`20261127T150010480Z-bab75f`, before it did, `templates-first.plant-watering.1`'s stream ended 10
minutes after its client was minted, during a 9-minute `source_edit`, and the history read after
it answered 403 `project-client-refused`. After a lost stream the harness reads history as a fresh
client, and a stream lost because the service ended the harness's client says so in the reason.
A step ends when Helm decides nothing follows its last turn's `agent_settled`
([Helm](../../docs/specs/helm.md#automatic-continuation)). Each continuation Helm starts is a turn of
kind `continuation` with its `details` (`kind`: `plan`, `next-step`, `home-page`, `unfinished`, or
`stopped-call` after an argument guard stopped a call and ended the turn before it; `count`, `limit`);
one that does not start ends as `not-started` with the start `error`, or `overtaken` (a person's
command, a cancel, a restart or shutdown). A continuation counts in the totals and against
`maxToolCalls`, and one that ends other than `finished`, `not-started` or `overtaken` decides its
step. A turn a `stopped-call` continuation follows does not decide its step, though it ended
`aborted`: that continuation does (`stepTurn`). In default.editorial.1 (run
`20261129T191551823Z-912b16`) a whitespace stall ended the build turn `aborted` and nothing continued.
Each settled turn
records its `decision`, `not-seen` if the deadline or the stream ended the wait first: an arm whose
Helm publishes none waits out `deadlineMs` and is `inconclusive`. A run no turn waited for is a turn
of kind `untracked`, held to `maxToolCalls`, and makes its step `inconclusive`.

## Command

```sh
node tools/live-brief/run.mjs --manifest <path> [--arm <id>]... [--brief <id>]... [--max-load <n>] [--min-free-gb <n>] [--parallel <n>] [--source] [--confirm-model-spend]
```

| Flag | Meaning |
|---|---|
| `--manifest` | The frozen manifest. [manifests/template.json](manifests/template.json) has placeholders and cannot run. |
| `--arm`, `--brief` | Narrow the schedule; the report records the selection. |
| `--max-load`, `--min-free-gb` | The load gate's limits: a 1-minute load below 10 and 8 GiB available memory by default. |
| `--parallel` | Trials at once ([Parallel trials](#parallel-trials)): 1 by default, else a multiple of the arms per block. |
| `--source` | Start each trial's project from source instead of a release of its arm's commit ([Start](#start)). |
| `--confirm-model-spend` | Run the trials. Without it the command prints the plan and what would block a run, and stops. |

The flag refuses unless the manifest is committed and unchanged, `tools/live-brief/` has no
uncommitted files, the model is pinned, no `promptMarker` is a placeholder, every arm's ref
resolves, and, when arms run different instruction options, every arm with an option declares a
`promptMarker`. The plan lists each arm's options, the sha256 of their files and Pi's version, and
a `start` line naming the start.

**Start.** By default (HUMAN 2026-12-08) each arm's trials start from a release of the arm's
commit: `buildLocalRelease` (`pnpm release:local`'s build) clones the commit, assembles and packs it,
or reuses its archive from `~/.local/share/karst/releases/<version>/`, and
[`tools/private-release.mjs`](../private-release.mjs) installs it once per version under
`~/.local/share/karst/private-releases/<version>/`, never globally (replay's `--service head` shares
both). A trial runs that release's `karst create <project> --example empty` and `karst start`, with
its `bin` first on PATH. The start for briefs that need an npm package: a source start offers the
model no dependency tools (dependency observation refuses `sourceRuntime`), so sweep13's chess
brief failed there ([receipt](../../docs/receipts/sweep13-styling-2026-12-08.md)). `--source` starts
from the arm's clean checkout instead (`tools/karst-source.mjs start`), as runs before 2026-12-08
did.

**Holding a release.** A run holds each arm's release for hours while other runs build and install
theirs. The rule: a private install is removed only when it is beyond the three used last *and*
unused for 24 hours, and the release cache's prune (the ten newest and the global install) spares
the same 24 hours (`RECENT_RELEASE_USE_MS`, `setup-local-release.mjs`). Each trial marks its arm's
install and cache entry as used before its `karst create` (`markReleaseUsed`), so while a run goes
on no other live-brief run, `--service head` replay or `pnpm release:local` removes them. The cost:
every install used in the last day stays on disk (550 MB each).

**Load gate.** Before each trial (each block under `--parallel`) the run polls every 15 s, for up
to 10 minutes, until the 1-minute load is below `--max-load` and available memory is at least
`--min-free-gb`. A starved service misses the render-evidence and serve waits, which are guardrails,
so a busy machine changes results, not only times. On timeout the run starts nothing more, records
the remaining trials as `not-run`, lets the running ones finish and exits 3. Each trial records the
load and available memory at its start and end (`load`).

**Preparing.** Before the first trial the run prepares each arm's commit, one commit at a time:
it builds or reuses the commit's release and installs it privately, or under `--source` prepares
the arm's checkout and builds its source runtime (at most 15 minutes). Trials only create projects
and start services on them. A preparation that fails or is interrupted records every trial
`not-run`, with the reason. A release build in progress runs to its end before the first signal
stops the run.

**Exit codes.** 0 when the run went through its schedule, whatever the verdicts; 1 when the run could not start, preparing
failed, `report.json` could not be written (the run stops at once), or a trial threw outside its
state machine (its record is `inconclusive` with the error); 2 when the spend flag is refused; 3
when the load gate gave up; 130 when interrupted.

**Interrupting.** SIGINT or SIGTERM stops the run: nothing more starts, and the report is written
at once with every trial not started `not-run` (`stopped: interrupted by SIGTERM`); the running
trials are cancelled, recorded as they end, and the run exits 130. A second signal kills the run
at once; `report.json` then holds its last complete write.

**Recorded per run.** `host`: hostname, CPU model and thread count, total memory, Node and
platform; times compare only within one run on one host. `arms`: each arm's ref, commit, set, the
sha256 of the set's files (`packages/authoring-surface/prompts/variants/<id>/**` at the commit, by
path then bytes; `null` for `default`, which has none), Pi's version
(`@earendil-works/pi-coding-agent` in the commit's `pnpm-lock.yaml`), its `promptMarker`, its
`start` (`release` or `source`) and `release`, the version its trials started with (null for
`source`). The set files and Pi's version are read from git at the arm's commit, which is what its
release and clean checkout hold. A release's version names its commit (`0.0.0-dev.g<commit>`),
which the build checks against the archive's metadata at install. A trial's `sourceDigest` is null
for a release start. `orderSeed`, `loadGate` and `parallel` record the
schedule seed, the limits and the trials run at once.

Output is under `.karst/performance-work/live-brief/`: `runs/<id>/report.json`, rewritten after each
trial, and `runs/<id>/<trial>/` with the project, `frames.ndjson`, `service.log` and `screens/`.
Each rewrite goes to a temporary file beside `report.json` and is renamed over it, so a run killed
mid-write keeps its last complete report (written in place, run `20261127T133616796Z-b33f75` left
a 0-byte one) and at most a stray `.report.json.*.tmp`. The other files are appended to or written
once.
Each frame line carries `atMs`, the time the harness received it (epoch milliseconds).
Under `--source`, `checkouts/<commit>/` holds one clean checkout per arm; delete it when you are
done.

### Parallel trials

`--parallel <n>` runs up to `n` trials at once in one process, under one run id, one
`report.json` and one browser. Trials start in schedule order, and a block's trials start together
after one load gate: with `n` 2 each block's two arms run side by side, so both arms of a pair meet
the same machine load, and the next block starts when both have ended. With two arms, `n` 4 runs
two blocks at once. `n` must be 1 or a multiple of the arms per block (after `--arm`); any other
value refuses. The plan adds a `parallel` line, and the report records `parallel`. One trial's
failure, abort or `invalid` ends only that trial; its budget and deadline stay its own. Each trial
has its own directory, project, service port and Pi; `report.json` is written one write at a time,
with trials in schedule order, and each log line names its trial.

Do not use it on a loaded machine. Two services and two Pi sessions need about twice the CPU and
memory of one, and a service starved of CPU misses the render and serve waits, which are
guardrails: the verdicts change, not only the times. Above one block at a time, a block's gate also
reads the load of the blocks still running, and may hold or give up because of them. Pi's
credentials are safe to share: Pi 1.7.0 refreshes an OAuth token in `~/.pi/agent/auth.json` under
a file lock and re-checks expiry under it, so concurrent sessions refresh once. A second Ctrl-C
kills the run before it stops its trials, leaving up to `n` detached services and their Pi
sessions running; find them with `pgrep -f private-releases/` (`pgrep -f karst-source.mjs`
under `--source`) and stop them by hand.

## Manifest

Copy the template, fill it in and commit it before the run. An arm is `{id, ref, instructionSet?,
promptMarker?}`; any other key refuses, naming the key and the arm.

- `ref` is the commit the arm runs. Each arm runs from its own clean clone of it, so other sessions'
  uncommitted files reach no trial. The report records each ref's commit; a full commit hash keeps
  an arm from moving.
- `instructionSet` is the list of [instruction options](../../packages/authoring-surface/prompts/README.md)
  the trial's Helm chat is created with (the create's `instructionSet`), such as `["coder",
  "probing"]`. Without it the chat runs the project's, `[]` (the default prompt).
- `promptMarker` is text that only this arm's system prompt holds, such as a heading an include
  produces. The arm check ([Scoring](#scoring)) looks for it.

Arms that differ in instruction set name the same full commit hash, so they share one release (or
one checkout and source runtime build). Arms name different refs only when the comparison is about code.

`orderSeed` (a non-negative integer) orders each block. Without it every block runs the
manifest's arm order, as manifests frozen before the seed did; a live run refuses that when the
arms run different instruction sets. A block is one (repetition, brief) pair and
runs each arm once. Per brief, the seed shuffles the arm order of odd repetitions and even ones run
it reversed, so with two arms and an even count of repetitions each arm goes first in half of each
brief's blocks. The plan lists each trial as `block.position`, and the report records both.
`--arm` and `--brief` keep the order of what they leave.

Budgets are per trial: `maxToolCalls` over every turn, and `deadlineMs` from the first send to the
end of the last audit. Preparing a release or checkout and creating a project are outside the
deadline. A brief of
several follow-ups spends more of both.

## Briefs

[briefs.json](briefs.json): a brief is `{prompt, answer, followUps, buildAssertions?, records?,
seeds?, accounts?}`, and `followUps` lists one or more steps `{prompt, expect, assertions?, confirmData?, mapMisfits?}`. The
trial sends the brief's `prompt` and `answer` as its first message, then each step's `prompt` in
order in the same conversation. `buildAssertions` are checked after the build, a step's
`assertions` after that step. Validation refuses any other key, and requires `prompt` and `answer`
as non-blank text, at least one step, and in each step `prompt` and `expect` as non-blank text,
`expect` being whole words of its own `prompt` with the same case: it is the label the step asks
for (`plant-stock`'s `Pot (litres)` passes, since the prompt quotes it). An assertion is
`{path, contains?, link?, absent?}`: `contains` is text in the page's `<main>`, `link` an anchor in
it to that path, and `absent: true` inverts the check. The text includes the values of visible form
controls, each once: an `input` of type text (or none), search, email, tel, url or number, a
`textarea`, and a `select`'s chosen option text. The audit reads an assertion's path even
when no link reaches it (`volunteer-rota`'s `/print`); a step's `expect` counts only on pages the
crawl from `/` reaches or an assertion of that round names, so `recipe-box`'s "Used in" needs its
ingredient pages linked.
`volunteer-rota` has four steps: a filter, a rename of stored values, a per-volunteer count and a new
page. `plant-stock` changes a text field into a number and keeps the rows, `recipe-box` adds a count
over a many-to-many relation, and `tool-library` asks for a bug fix and a refusal.
`dog-walker` and `plant-watering` state little and leave the rest to the model, so it may ask;
`dog-walker` has no `buildAssertions`, so its build needs only a clean round. `editorial`'s build
also checks that `/stories?section=birds` does not link Canal Wildlife: in sweep10 every section
page listed every story, and its other checks passed.
`records: true` marks a brief whose app keeps records the person adds or edits (`todo`,
`tracker`, `customers-orders`, `reading-list`, `reading-list-not-found`, `support-dashboard`,
`class-booking`, `kanban`, `cafe-menu`, `volunteer-rota`, `plant-stock`, `recipe-box`,
`tool-library`, `plant-watering`, and the five-turn audit briefs `physio-clinic`, `flat-expenses`,
`maker-workshops` and `bike-shop`); in Karst those live in a
collection. It changes no message and no verdict; `compare.mjs` reads it
([Comparing two arms](#comparing-two-arms)). `seeds` lists sample values the brief's prompt or
answer states (`todo`: `Renew library card`; `tracker`: `AM-40217`), which a collection-backed app
should hold as rows; validation refuses a seed the brief does not state. Every `records` brief has
`seeds`. They change no message; an `ok` needs them as rows ([Scoring](#scoring)).
`accounts: true` (`maker-workshops`, whose step 2 asks for pages only signed-in staff see) starts
the trial's project with accounts on ([`accounts.mjs`](accounts.mjs)): after `karst create` the
harness sets `auth.enabled: true` in its `karst.config.json`, and after `karst start` serves it
redeems the `admin link:` line the service prints and signs up as the project's admin
(`/__karst/auth/sign-up/email`), as the sign-in page does. With auth enabled the gateway holds the
conversation, history and question routes for a signed-in account and serves Helm only in an
author's or admin's document ([Accounts: Gate](../../docs/specs/accounts.md#gate)), so the driver's
requests and the turn's page carry that session; the audit's fresh contexts do not, and read the app
as a signed-out visitor. The report records it as `accounts`. In sweep16 both `maker-workshops`
trials failed at step 2 with accounts off: the model correctly said only the user can enable them.
The four five-turn audit briefs carry correctness assertions, each text a correct app must show in
`<main>`: `flat-expenses` starts with three expenses that leave Ana +63, Ben +48, Chloe -48 and Dev
-63, so `/` shows `63` after the build and the fewest payments are exactly "Dev pays Ana" and
"Chloe pays Ben" (a greedy pass in list order makes three: Chloe pays Ana 48, Dev pays Ana 15,
Dev pays Ben 48); its
report's bars carry their totals, so `/reports` shows `84` (Food, the groceries alone). Amounts are
asserted without decimals, so `€63`, `63.00` and `63,00` all pass. `bike-shop` seeds a part below 5
(`CH-11`, 3 in stock) so its "Reorder soon" badge has a part to show on, adds the job after the stock,
so `/parts` shows `19` brake pads, and names the parts on `/reports` ("Brake pads"). An assertion
names a page, not a row, so `19` is checked on `/parts` as a whole, where no other value is 19.
A step's label must be text the crawl reads without a click: in sweep16 terra built
`physio-clinic`'s "Free slots" inside a booking dialog, so step 3 now lists them on each
practitioner's page, linked from `/`; `maker-workshops`' "Staff login" goes on the home page, since
a footer is outside `<main>`; and `bike-shop`'s board is "Status board", since terra's build already
showed "Job board".
`confirmData: true` marks a step that asks to change stored values (`bakery`'s price,
`editorial`'s story section, `cafe-menu`'s vegan mark, `volunteer-rota`'s rename, `plant-stock`'s
pot sizes): during that step the harness
confirms a data tool's held row change (a `row-hold` question) with `confirm_operation`, as the
person's card does, since the step asked for that change. A `confirmData` step may also carry
`mapMisfits`, old enum values to new ones (`volunteer-rota`'s rename: `{"front desk": "Reception"}`);
then the harness answers a save's `preview` question with `answer_preview` when every misfit is an
`enum` misfit whose old value the map names and whose `map-value` options include the new one
(HUMAN 2026-11-29). Any other misfit, a partial match, a question that also asks admission or
renames, or a step without the map cancels it: a mapping keyed on the step's label would have moved
every editorial "Waterways" story to "Brookwatch" had a model replaced that value. The build and
every other step never confirm or answer. In run
`20261126T173309015Z-abb363` both `cafe-menu` trials whose `vegan` field defaulted to `false`
failed: marking the Oat flat white vegan overwrote a stored value, the hold was cancelled and no
item showed "Plant-based". In sweep10 the `volunteer-rota` rename's misfit (a volunteer still
"front desk") was cancelled and the rename never saved. The report counts confirmed holds per
step and in all as `dataConfirmations`, and lists each answered misfit as `{misfit, to}` in
`misfitChoices`; `metrics.mjs` counts them as `misfitsMapped`, which `compare.mjs` shows (a
step's `+N mapped`, the "misfits mapped" column).

The report's `build` and `followUps` (one record per step run, in order, with its `prompt` and
`expect`) each hold the step's `turn`, `continuations` and `untracked` turns, `servedLatest`,
`revisions` (below), `questions` ([Questions](#questions)), its audit `round` and, for a
follow-up, `dataConfirmations` and `misfitChoices`. `landed` lists each step's landing (`true`, `false`, or `null` when
nothing is proved).
Each step's `observedOn` lists the paths (no query or hash) where the agent's own `app_observe` or
`app_act` results in that step showed its `expect`. The report's `diagnostics` counts diagnostic codes
once per tool result or notice: the `code` and `cause` fields of a result's structured value, the
codes in the message of a tool that threw, and the codes of system notices. Prose, such as guidance
or a source read, counts nothing, and `explain_diagnostic`'s served value is not a raised code.

## Questions

The harness answers an `ask_questions` call as a person would who takes the model's advice, so an
instruction set that asks can be measured (HUMAN 2026-11-27). It posts the answers to
`/__karst/program/questions/<id>/submit`, the route Helm's question form submits to
([`program-question.ts`](../../packages/chat/src/program-question.ts)), as
`{mountId, encodedValue}`, the answers in the server-call codec's value domain. Per question it
picks the option marked `recommended`, else the first option; a question with no options gets the
brief's `answer` as its text. If the service refuses the answers, the question is skipped ("Use
your defaults") and counted cancelled. Every other question is cancelled and counted in
`questionsCancelled`: an `await_program` form, a dialog, and a held row change or misfit question
outside a `confirmData` step.

The report's `questions`, in all and per step, counts `asked` and `answered` calls and the answered
calls' questions by answer: `recommended`, `firstOption` (no option recommended) and `freeText`.

## Scoring

`ok` needs positive proof for the build and every step: each finished, each round clean, every
assertion holds, each step saved a revision, and each step's `expect` is in a `<main>` after that
step and in none after the step before it (the build, for the first). Every round looks for every
step's label (`expectFoundOn` and `expectCaselessOn` map each label to its paths). Text already
there before the edit is `inconclusive`, never `ok`. `expect` matches with its case, on the
`<main>` text nodes when CSS `text-transform` changed the rendered text, and text found after the
step only in another case is `inconclusive`; assertions ignore case. A match ignoring case
found the follow-up's label "Spots left" in builds that showed "3 of 12 spots left", so three
`class-booking` trials of runs `20261126T173309015Z-abb363` and `20261126T170255415Z-41fd60` scored
`inconclusive` though their edit landed. A provider error, Pi's exit, a lost stream, an
unreadable `<main>` or a revision not served is `inconclusive`. Out of budget or out of time is
`failed`. The first step, or the build, that cannot end `ok` decides the trial and sends no further
step: a failed build sends no follow-up, and a failed step 2 of 4 sends neither 3 nor 4. A reason
names a step "the follow-up" in a brief of one step and "follow-up 2" in a brief of several.

When a step's `expect` is in no crawled page but its `observedOn` holds a path the crawl never
read, the failure reason adds "The agent's own observation showed it on /path, which is unreachable
from /." (a truncated crawl says "which the crawl did not reach"): the model built the text on a
page nothing links to.

Each follow-up step must save a revision, or, for a `confirmData` step, confirm a held data
change, which saves none. The trial reads the newest accepted revision's sequence from the
service's revision history (`read_history` on `/__karst/history/commands`, kind `revisions`) before
the first send, and after each step once its latest revision is served, before that step's audit;
the difference, revisions the gate accepted during the step's turn and its continuations, is the
step's `revisions` (`build.revisions` for the build). When a follow-up step's is 0 the trial is
`failed` ("The follow-up saved no revision"), whatever the pages show, unless its turn already ended
other than `finished` or that step confirmed a held data change, and `inconclusive` when the step's
`expect` was already in a `<main>` before it was sent and no check of its round failed: in run `20261127T181832856Z-08d49a`,
`hand-written.plant-watering.1`'s build already had a working "Watered today" button, the model said
so and saved nothing, and the trial scored `failed`. A page can show the follow-up's text with no
revision behind it: in run `20261126T111918968Z-803944` every follow-up write was refused ("Recover
the pending standard source invocation before another mutation"), yet the `tracker` and
`customers-orders` audits found `Insurance value` and `Paid to date` in `/`, and both scored `ok`.
A count that could not be read (`null`) is `inconclusive`.

A brief with `seeds` also needs its records in the database, since a page can show the asserted
text from a list in the source (run `20261125T200314319Z-a332b1`, `after.customers-orders.3`: `/`
showed Priya Natarajan from a literal array; the `customers` table had no row). After the
last step's audit the trial reads the project's SQLite database (`seedRows`, recorded in the
report): an otherwise `ok` trial is `failed` unless every seed is a string value, matched as whole
words ignoring case, of a row in an app table (any table but `karst_*` and `sqlite_*`; no table or
field is named, since the model chooses them), and `inconclusive` when the database is not SQLite
or cannot be read. A missing database file counts as no rows.

`invalid` means the trial cannot prove it ran its arm, and it is not counted: the summary counts it
apart from `ok`, `failed` and `inconclusive`, and a comparison drops its block. The arm check runs
before the first send and again after each step:

| Check | Fails when |
|---|---|
| `snapshot-set` | the created conversation's row names options other than the arm's, in any order (a row names none for the project's, `[]`) |
| `attached-set` | the conversation has no `agent attached` line in `.karst/logs/activity.log`, or a line names other options; after a step this catches continuations and Pi restarts |
| `prompt-file` | an attached line names no prompt, or the prompt it names is missing from `.karst/logs/agent-prompts/` |
| `prompt-marker` | that prompt lacks the arm's `promptMarker` |
| `other-marker` | that prompt holds another arm's `promptMarker` |

A check that fails before the first send spends nothing. The report records the failed check in
`armCheck`, the arm's set, the conversation id and every prompt digest the checks read
(`promptDigests`). `compare.mjs` reruns the checks over the finished project's logs, so an attach
the trial did not check (after a send that threw, during the last audit, in a run no turn waited
for) also makes it `invalid` there.

Only `<main>` counts, read in a fresh browser context (signed out, for an `accounts` brief): Helm mounts in the light DOM and its
transcript carries the prompt's words. A fetch cannot audit the app, because `delivery.ssr` defaults
off and every document is the CSR shell. An empty `<main>` (the empty starter's untouched page), an uncaught
page error, a component showing Karst's render-failure fallback (`component-fallback`, any
`[data-component-error]` outside Helm) and Karst's not-found page (`not-found`, any
`[data-karst-not-found]` outside Helm) on a crawled path or an assertion's path fail a round, and an
assertion on a not-found page fails (HUMAN 2026-11-27). The not-found page has no `<main>`: in run
`20261127T131321246Z-ee94d6` a follow-up removed `tool-library`'s home page, `/` read as unreadable
and the trial scored `inconclusive`; its text now ends the wait for a settled page, and the page
counts as read. A failed round's reason names its first issue, as "The site audit failed after the
build: / not-found.". Console errors are counted, not scored.

An audit context starts with Helm closed (`karst.helm.open` set to `false` in `sessionStorage`):
open, Helm takes a column beside the app at 1024 px and wider and covers the whole app below that.
Each of the first 8 pages read is screenshotted at 1280 and 390 px wide. While a shot is taken, the
harness hides Helm's launcher, its dock (`[data-helm-dock]`, a body child outside the shell, which
shows the chat composer over the app; in sweep16 every shot showed it) and what Helm portals to the
body, and unclips `<main>` and the elements around it vertically, because
the app scrolls inside its own pane and the document is otherwise one viewport tall. Each shot shows
the page down to any scroll area the app nests inside `<main>`.

The report's counters are attempts: `catalogOperations` counts catalog entries in `application_write`
calls (`templateReads` the `template_*` and `assembly_*` reads), `sourceEdits` counts
`apply_patch` and `source_edit` calls, and `refusedMutations` counts mutation calls that errored or came back `refused`.

## Comparing two arms

```sh
node tools/live-brief/compare.mjs --run <id> --baseline <arm> --candidate <arm> [--runs <dir>]
```

`compare.mjs` reads the run's `report.json` and, for each trial, `metrics.mjs`'s metrics
([design §3](../../docs/design/archive/prompt-variant-evals.md#3-what-to-measure)) from the trial's project
through [`tools/replay/finished-run.mjs`](../replay/finished-run.mjs). It calls no model and prints
Markdown:

- a per-trial table: block and position, load at start, verdict, the failed arm check and the
  verdict's reason, and every metric, among them `handEdits` with its build/follow-up split, the
  number of `handEditFiles` (Storage and scaffold, below) and `follow-ups run (revisions)`: the
  steps the trial ran of those its brief plans, then each step's `revisions` with its confirmed
  data changes and mapped misfits, as `3/4: 2, 0+1 confirmed, 1+1 mapped` (metrics.mjs `followUpSteps`, read from the
  report's `followUps`), and `questions answered/asked (recommended/first/free text)`, the
  report's `questions` as `2/2 (1/2/1)` (`-` for a report recorded before the harness answered);
- per block, one (repetition, brief), the candidate minus the baseline;
- the primary, model requests to the first saved write in the build step: the mean paired
  difference, its 95% paired t interval and the exact sign-flip p over all 2^n sign assignments;
- guardrail counts per arm, counting neither `invalid` nor `not-run` trials, among them the
  trials whose build step delivered no revision (`noBuildSave`; a `bash` save delivers one, and
  without the report's revision count it is a trial with no saved write), and `refusalCodes`, the
  refused or erroring `source_edit`, `apply_patch` and `application_write` calls by diagnostic
  code (once per code per call; `refused` or `error` for one with no code);
- the primary's within-cell SD (a cell is one arm and brief), per arm and pooled.

**Re-scoring seed rows.** `compare.mjs` applies the seed-row rule ([Scoring](#scoring)) to every
`ok` trial over its finished project's database, with reason `rows reread: ...`, so a run recorded
before the rule re-scores too: an `ok` whose seeds are in no app row reads `failed`, and the
per-arm `ok` and `failed` counts move with it. Only `ok` changes; a manifest's thresholds and the
other verdicts do not. The rule uses the current `briefs.json` seeds. A trial whose database
cannot be read is listed unreadable and not counted, as before.

**Collections.** A trial's `collections` is the number of `collection(` calls in the final
project's `src/**/*.{ts,tsx}` files that import from `"karst/db"`, and of `X.collection(` calls in
a file with `import * as X from "karst/db"`. It is a text scan, not an
analysis: a call in a comment counts, an aliased import (`collection as c`) is missed, and whether
the app uses the collection is not checked. For a `records` brief, `recordsInCollection` is whether
`collections` is above 0, so an app that keeps its records only in component signals or
`localStorage` reads `false` while its verdict can still be `ok`; for other briefs it is null. When
a compared trial's brief has `records`, the trial table adds a `collections` column (`0 (missing)`
for such a trial with none) and the guardrails add `noCollection`, the counted trials of a
`records` brief with no collection whose build step delivered at least one revision (the report's
`build.revisions`, exposed as `buildRevisions`), however it was written: an app built
through `bash` counts. A trial whose build step delivered nothing counts under `noBuildSave` instead.
A block leaves the primary when either trial has no saved write in the build step; a `bash` save
is not one, since the primary counts requests to a `source_edit`, `apply_patch` or
`application_write` save.
A run on other briefs prints neither.

**noCollection threshold.** A manifest states no guardrail values; its `scoring` text states the
threshold (design [judge](../../docs/design/judge.md), Status: a `noCollection` threshold), such as
"the candidate's noCollection trials exceed the baseline's by at most 1". `compare.mjs` prints each
arm's `noCollection` count in the guardrails; the reader compares their difference with the
threshold.

**Storage and scaffold.** When the compared trials carry them, a section after the within-cell SD
prints per-arm totals over counted trials (a sum with its mean per trial in parentheses) and a line
per trial:

- `storage`, for a `records` brief: `collection-with-rows` (a collection, and every one of the
  brief's `seeds` is a string value, matched as whole words ignoring case, of a row in an app table
  of `.karst/runtime/sqlite`, any table but `karst_*` and `sqlite_*`), `collection-without-rows`,
  `localStorage` (no collection, and a `src/**/*.{js,jsx,ts,tsx}` file names `localStorage`) or
  `component-state` (neither). `collection` stands for a brief with no `seeds` or a project whose
  database is not SQLite. `localStorage` and `seedRows` are also given per trial. The database is
  opened read-only, or copied with its `-wal` and read there ([`withAppDatabase`](../replay/finished-run.mjs)).
- `structuralOps` ([scaffold-first §3](../../docs/design/archive/scaffold-first.md#3-measurement)): saved
  `application_write` operations by `kind`, and refused or erroring calls by diagnostic code
  (`error` for an erroring call with no code), over the whole conversation.
- `editedScaffold`: paths of saved `source_edit` calls (`files[].path`) and `*** Update File:` and
  `*** Delete File:` headers of saved `apply_patch` calls that name a module an earlier saved
  `application_write` reported (its result's `modules[].path`). `unclassifiedEdits`:
  `bash` calls whose edit was saved after the first saved `application_write`. A `drafted`
  `application_write` that a later `accept_draft` saves is not counted in these three.
- `handEdits`: saved `source_edit` and `apply_patch` calls and `bash` calls whose edit was saved,
  over the whole conversation, whether or not a scaffold came first; split into the build step
  (the brief and its continuations) and the follow-up steps together, printed
  `total (build/follow-up)`.
  `handEditFiles`: the distinct paths those `source_edit` (`files[].path`) and `apply_patch`
  (`*** Add|Update|Delete File:` and `*** Move to:` headers) calls name; a `bash` edit counts in
  `handEdits` and names no file. A saved `accept_draft` counts once, in the step it ran in, when
  its draft holds a hand edit (a `source_edit` or `apply_patch` that came back `drafted` since the
  last saved write or `discard_draft`), and adds those calls' files; a draft only
  `application_write` made counts nothing.
- `scaffolded`: the final `src` files that carry `@template-instance` or
  `@template-instance-member`. `templateCalls`: calls of `template_*` and `assembly_*`; `searchedFirst`: whether
  `template_search` ran before the first `source_edit`, `apply_patch` or `application_write` call.

A block is dropped and listed when a trial is missing, `invalid`, `not-run` or unreadable, saved
nothing in its build step. Prompt digests decide nothing: a digest names a commit and set, and
the marker check proves the prompt. Runs recorded before 2026-11-16 logged their `agent attached`
lines without the mark `readActivityLog` expects, so the rerun arm check finds no line and marks
every trial `invalid`. `--runs` reads another checkout's runs directory.

### One arm

```sh
node tools/live-brief/compare.mjs --run <id> [--run <id> ...] --arm <arm> [--runs <dir>]
```

With `--arm` instead of `--baseline` and `--candidate`, `compare.mjs` summarizes one arm without
pairing, for a sweep that runs one arm per manifest (a model and reasoning effort each). It reads
the same per-trial metrics and prints:

- one trial table over every `--run`, with a `run` column: load at start, verdict, reason, every
  metric of the two-arm table, `refusalCodes`, `editedScaffold`, `unclassifiedEdits`,
  `templateCalls`, the report's `catalogOperations`, `storage`, `collections` when a trial's brief
  has `records`, and the trial's `totals.costTotal` and tool calls. The `arm`, `block.pos` and
  `arm check` columns are two-arm only;
- a totals table with a column per run: the trials' model and reasoning, the report's `host`, the
  cost, output tokens, tool calls and `catalogOperations` summed over every trial of the arm
  whatever its verdict, then the guardrail and storage-and-scaffold counts of the two-arm report.

## What a trial costs

- **Model tokens**: one turn per message (the brief and each follow-up), plus up to 3 automatic
  continuations after each, on the manifest's
  model, on your Pi login. The tool-call budget is
  checked as Pi reports calls, then the turn is cancelled, so calls in flight can exceed it.
- **Time**: up to `deadlineMs` per trial, plus a release build and private install when an arm's
  commit has none (39 s on 2026-12-08 with the build units cache warm; minutes cold) and a
  `karst create` per trial (about 4 s). Under `--source`: a source runtime build (half a minute or
  more) when an arm's source is new, and a `pnpm install` for a new arm's checkout.
- **Disk**: per arm commit a 25 MB archive in the release cache and a 550 MB private install; per
  trial a project of about 650 MB, all but about 40 MB of it hard links into the pnpm store, with
  screenshots. Under `--source`: one checkout with `node_modules` per arm.

## Not covered

- **Blueprints off.** This arm needs host support for hiding blueprints from `template_search`. It is
  left out; adding it means a product change.
- **Classifier route.** The conversation is created with `route: "agent"`. A classifier turn can end
  with no `agent_settled`, so "a simple todo app" through the classifier needs its own settle rule.
- **Answering forms.** An `await_program` form or a dialog is cancelled, not filled
  ([Questions](#questions)). The brief's `answer` still goes in the first message, since it holds
  facts the build's assertions rely on.
- **Held confirmations.** A change that asks for consent is counted and never confirmed, except a
  data tool's held row change, and enum misfits its `mapMisfits` names, in a `confirmData` step
  ([Briefs](#briefs)).
- **`bash`.** Its calls are not classified as edits, though it can change source; `compare.mjs`
  counts its saved edits in `handEdits`, and those after the first scaffold as `unclassifiedEdits`,
  without the files they touched.
- **Looks.** The trial measures whether the result works. Screenshots need a human or a separately
  approved judge.
- **Interaction.** The audit reads pages. It clicks nothing, so add, edit and delete are unproved;
  it sees seeded rows and labels, and form values and placeholders are not text in `<main>`.
- **Client-side 404s.** Under CSR an unknown path answers 200, so only the page tells: Karst's
  not-found page fails a round ([Scoring](#scoring)); an app's own catch-all page reads as any page.
- **`karst agent` as an arm**: stdio is inherited and it does not exit at settle.
