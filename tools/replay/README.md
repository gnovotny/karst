# replay

Reads a finished agent run in a dogfood project, writes it out as a scenario file, and runs it again against a
fresh project with no model call leaving the machine. Design: [run replay](../../docs/design/archive/run-replay.md).

```bash
node tools/replay/cli.mjs show PROJECT [--conversation ID] [--transcript] [--prompt]
node tools/replay/cli.mjs extract PROJECT --output FILE [--conversation ID] [--rebase-start [--starter NAME]]
  [--curated [--title TEXT --description TEXT]] [--bash-as-source]
node tools/replay/cli.mjs revisions PROJECT --output FILE
node tools/replay/cli.mjs trim FILE --output FILE [--cap-ms 300] [--reasoning-chars N] [--write-ms N]
  [--shown-write-ms N --report FILE]
```


## What a finished run holds

`finished-run.mjs` reads these; none is written into the project.

- `.karst/state/conversations/<time>_<uuid>.jsonl`: Pi's session entries. Each entry after the `session` header
  names its `parentId`; a Helm rewind (`navigate_tree`) continues from an earlier entry, so the file is a tree, and
  only the branch from the last entry back to the root is read. A `user` message is the person's prompt
  followed by the `<karst-page-context>` block Karst appended, which is stripped; the `karst-page-context` entry
  before it gives the page's `route`. An `assistant` message has `text`, `thinking` (kept as `reasoning` when not
  redacted) and `toolCall` parts with whole `arguments`; its `timestamp` is its request, its entry's `timestamp` its
  end, `durationMs` the time between. A `toolResult` has `durationMs`, `isError` and `details`: for an MCP tool
  `{mcpTool, result: {content, structuredContent}}`, for Pi's own tools (`update_plan`, `load_tools`) the tool's
  value. A result reads as `outcomeOf({isError, structuredContent: details.result?.structuredContent ?? details})`.
  A `karst-turn-end` entry closes a turn; its `details.ends[].endedAt` (else its own time) is the turn's end, and a
  turn without one ends at its last message. A turn is one prompt with the messages up to the next prompt; a call's
  id is `t<turn>.s<step>`, the step counting the turn's calls from 1. A turn's kind is `prompt`; `continuation`
  when Karst sent it (a `karst-continuation` entry, its `details` kept, or a message starting "Automatic
  continuation; the person did not write this message."); `steer` when the person sent it before the previous turn ended (no
  `karst-turn-end` since). With several conversation files, `--conversation ID` (uuid or file name) picks one.
- `.karst/logs/activity.log`: one line per event, `YYYY-MM-DD HH:MM:SS <mark> <message> [<JSON>]`, stamped in
  whole seconds of the recording host's local time (`logStamp`, `packages/cli/src/project/dev-output.ts`). That
  host's offset comes from an `agent-turn: finished` line (its detail holds the turn's epoch `startedAt` and
  `wallMs`), else this host's zone is assumed.
- `.karst/runtime/sqlite`, table `karst_invocation_journal`: a SQLite project's app database. Without a `-wal`
  beside it, it is opened with `node:sqlite` read-only and immutable. With one (a service that stopped without a
  checkpoint), the rows may be only in the `-wal`, and even a read-only open writes a `-shm` beside it, so `sqlite`
  and `sqlite-wal` are copied to a temporary folder, read there and removed. A project with no database file or
  no journal table yet has run no server function: its journal is empty. Another database kind gets the note
  `journal not read: <kind>`.
- `.karst/logs/agent-prompts/<hex>.md`: the system prompt of each grant; the `agent attached` lines of the activity
  log name the conversation's grants and their `sha256:<hex>` digests.
- `.karst/state/accepted-history/`: the first accepted revision (history sequence 0), for `extract`.

## Show

```bash
node tools/replay/cli.mjs show PROJECT [--conversation ID] [--transcript] [--prompt]
```

Starts nothing, writes nothing, prints to stdout. A row per call:

| Column | Holds |
|---|---|
| `call`, `tool` | the call's id and tool |
| `names` | the paths, node, guidance topic and section, collection or tool groups its arguments name, clipped |
| `status`, `codes`, `rendered` | the recorded result: `outcomeOf`'s status, diagnostic codes, and a save's render outcome and reason |
| `ms` | the result's `durationMs`, the tool's own time |
| `model ms` | the assistant message's `durationMs`: the model's time to stream the message with all its calls |
| `serving`, `updated` | for a saved write, the `revision N serving` line of its accepted record and the first `client updated` line of its head, in whole seconds after the result (the log has whole seconds; a negative value is a line logged before the result returned, such as a save whose render evidence waited) |
| `rejected` | rejected journal rows from the message's request to the call's result: what the page's calls met while the call streamed and ran |

A turn's header names its kind when it is not `prompt` (`turn 3 (continuation)`, `turn 4 (steer)`) and its start
and end. Under each turn, the journal rows of the turn (its prompt to its end) by terminal kind, and the rows that
did not succeed by diagnostic code and callable; then, when there are any, the rows after it, up to the next
prompt or, for the last turn, the journal's end (`journal after turn N:`; the last one also holds rows of later
service starts). `journalWindows` in `finished-run.mjs` computes both. The totals count the calls by tool, the
whole journal, and the rows before the first prompt.

`--transcript` prints the conversation as text instead: each prompt, each assistant message with its time,
duration, stop reason, reasoning and text, each call with its compact arguments and each result's status line;
long texts are clipped with their length. `--prompt` prints each grant's system prompt. Both may be given.

## Extract

```bash
node tools/replay/cli.mjs extract PROJECT --output FILE [--conversation ID] [--rebase-start [--starter NAME]]
  [--curated [--title TEXT --description TEXT]] [--bash-as-source]
```

Writes the scenario of the run to `FILE`, which must not exist and must lie outside `PROJECT`; a scenario extracted
from a run is not committed (D6). `pnpm spawn --replay PROJECT` extracts the scenario of the project's first
chat with a prompt in memory (`checkedScenarioOf`) and plays it in Helm without writing a file; a later chat would start without the
earlier chats' edits, so it does not replay. Like `run`, it continues past a divergence unless `--stop-on-divergence`;
`--speed N` divides the recorded pace. Fields:

- `source`: `project`, the folder name the conversation's `session` entry records (else the project's folder
  name); `model`, each `provider/model` of the conversation; `name`, the chat's name (its last `session_info`
  entry), when it has one, which Helm's dock shows before the replay starts. No file in a project records the Karst
  commit it ran on, so `karst` is absent.
- `start`: `starter` from `.karst/starter.json`; `files`, the source files of the first accepted revision; `database`
  from `karst.config.json` `data.database.kind`; `sourceMode: "folder"` when `authoring.nativeFilesystem` is true;
  `envKeys`, the key names of the project's `.env`, each once.
- `turns[]`: `prompt` and `route`; a continuation turn `kind: "continuation"`, its note as `prompt` exactly as
  recorded and its `details`, and no `route`; `stopped: true` on a turn the person stopped (its last message is
  Pi's empty `aborted` one, and no continuation follows), that empty message not written; and per assistant message `{ms, text?, reasoning?, calls?}`, each call `{id,
  tool, arguments, recorded, answer?, result?}` with `arguments` exactly as the conversation file holds them and
  `recorded` the result's `outcomeOf`. Call ids number the scenario's own turns, so they equal `show`'s until a turn is left out.
- `answer`, on a call that waits for the person, from its result's `structuredContent`: `ask_questions` `answered`
  gives `{answers}` (the result's `answers`, unchanged), `skipped` gives `{skipped: true}`; `await_program`
  `answered` gives `{value}` (the result's JSON copy), with `encoded`, the result's codec bytes
  (`_meta["io.karst/await-program-result"]`), which keep what the JSON copy loses (a Date, an undefined field);
  `cancelled` with reason `user` gives `{cancelled: true}`. A `data_update` or `data_remove` that held rows gives
  `{confirm: true}` when it `completed` with an operation id (a fill of empty values and a change to rows the chat
  created, whose warnings "Fills empty values only; …", "Changes only rows this chat created." and "Deletes only rows
  this chat created." say they ran without a hold, and a request that matched nothing get none) and `{decline: true}` when `declined`; any other outcome gets none
  (a refusal cannot be told from one before a hold). A call whose arguments were refused opened no question and
  gets none. Any other result (`replied`, the person typed a message instead; a cancel the person did not make; a
  row hold declined by a typed message) gets none and warns. A streamed save (`source_edit`, `application_write`,
  `apply_patch`) whose result carries a KST_PREVIEW_ANSWERS_AT_SAVE note gives `{preview}`, the note's `consent`,
  `choices` and `renames`; a note that records none of them (a run recorded before notes held answers) gets none and
  warns. Only that note shows a preview question: the conversation file records no question or `answer_preview`.
  So a save the person answered during its preview but whose result has no note gets no answer and no warning:
  a refused save, one that asks again with nothing declined, one under a relayed confirmation, and one whose only
  answer was a consent its save did not carry. A replay has no answer for that question.
- `result`, on a `photo_search` or `photo_use` call, its result's `structuredContent` (an `ok` or `refused` outcome
  with its photos and diagnostics); on a `data_create`, `{ids}`, the row ids its result created; on an `app_act`
  with a step whose outcome is not `ok`, `{steps}`, its result's step results unchanged. A tool error, a
  `data_create` that created nothing, and an `app_act` whose steps all ran `ok` keep none.
- `translate`, on a call that sends a value a service minted (Unreplayable calls, below) that an earlier result
  returned: `[{path, from, at}]`, the argument's path, the call whose result returned the value, and the value's JSON
  pointer in that result. Only results of earlier messages count (the model had read no result of its own
  message), the latest first, and in a result the text the model read: its text blocks joined with a newline, the
  first line read as JSON (a tool's JSON result is one line; a block after it, such as an element list, is not
  searched). A value holding a roster id `b3:<32 hex>:` is found by that roster id inside any string, any other
  by an equal string; a number or object is not looked up, nor a text holding two distinct roster ids. Snapshot ids (`app_act`, `read_page_context`
  `snapshotId`), template instance and assembly ids, milestone and assessment ids and site handles all take this
  path.
- `app`, the person's writes through the app (design [replay fidelity](../../docs/design/archive/replay-fidelity.md) 4.6),
  from the SQLite journal (`readJournalWrites`): its rows whose binding has a `writes` effect, from the conversation
  file's time to the next conversation file's (else the journal's end). A row is the person's when its `requester`
  is `person`; a journal that records no requester (a run before stage 3) counts a row the person's when no
  `app_act`, `app_observe` or `read_page_context` was running at its `createdAt` (from the call's result time less
  its `ms` to its result time). Reads are not written. Each is `{after, invocationId, callableId, version, args, meaning, recorded:
  {terminalKind, code?}}`, `after` the last place at or before the row: a call's result, `t<N>` (turn N's prompt) or
  `start`. A row with no terminal is not written and warns; a row written while a call ran (its place before or
  after that call is a guess) and a row after the last turn's end (a click after the run, or one on a later start
  before the next conversation) are written and warn.

Extract prints one `extract:` warning line to stderr for each of these. Not written: a `continuation` turn that would
be the scenario's first, a turn with no assistant message, a message with no text, reasoning or call (a
reasoning-only message is kept; a turn's last one stopped `stop` is written empty, unwarned, so the replay
answers the turn's last request with it), a prompt's images, redacted reasoning. Written: a `steer` (as an ordinary turn), a call with no result (an interrupted run; it has no `recorded`), a message whose stop reason is neither `toolUse`
nor `stop`, an unreplayable call (below), a call that waits for the person and gets no `answer`. Refused, writing
nothing: a continuation with no recorded `details` (no `karst-continuation` entry), which no replay can send; the
format checks `details` by the rules Helm's service decodes them with.

**`--curated`** writes a scenario for karstbox's replays (design
[Karstbox replays](../../docs/design/archive/karstbox-replays.md) section 4): `source` without `project`, `start` without
`files` and without an empty `envKeys`, and with `--title` and `--description` (given together) a `replay` head.
It refuses, listing every fault before anything is written: a start that is not a bare starter (no `starter`, or
first-revision files that differ from that starter's own `src/` files in this checkout's catalog), a `.env` with
any key, and each call no replay can answer (`heldCallFault` of the replay core, which karstbox's build applies
too): a held call with no `answer`, a `replied` result, an `await_program` that sends a minted `programId`, a
photo call with no `result`. A held call is an `ask_questions` or `await_program` not refused, a streamed save whose `recorded.codes` name
KST_PREVIEW_ANSWERS_AT_SAVE, a row request `declined` (or `confirmation-required`, `unknown`), and any call with an
`answer`. A confirmed row hold records `completed`, as a row request that held nothing does, so only a replay shows
one that lacks its answer: Helm then finds no answer for its question and stops. A curator can also write or edit the `replay` head
by hand.

The first revision is read with `@karst/authoring`'s read-only opener (`openAcceptedProjectHistoryReadOnlyInternal`,
loaded through `tsx`) from a temporary copy of `.karst/state/accepted-history/`: no lease, no service, nothing
written into the project. A store this checkout cannot open (another Karst format, KST_HISTORY_INTEGRITY_FAILED) refuses: extract that
project from a checkout of the commit that ran it. `karst.config.json` is not a source file of the revision, so
`run` writes `start.starter`'s scaffold and then replaces its source files with `start.files`.

**`--rebase-start`** (design D24) writes a bare start, `start` with no `files`, and never refuses over the history
store, so it also extracts a run whose store this checkout cannot open. The starter is the one `.karst/starter.json`
records; `--starter NAME` names it when the project records none, and refuses when it names another or one this
checkout's catalog does not hold. Everything else comes from the conversation file, `karst.config.json` and `.env`
as above. The recording ran on its own first revision, so whether it still replays from today's starter is for a
replay to show; extract warns that the start was rebased and that the release check compares only each call's
status, codes and answer (a rendered outcome or a page run's ending only as a note). When the store opens, it also prints the paths at which revision 0
differs from today's starter, or that none differ (the rebase was not needed); otherwise it says the comparison was
skipped. With `--curated` the rebased start passes the bare-starter check.

Refusals, each before anything is written:

- **A `.env` value.** When any non-empty value of the project's `.env` (each value of a repeated key) appears in
  any text of the scenario (a prompt, a message, an argument, a photo call's `result`, a start file), extract names each key and where it
  appears, such as `API_KEY in
  t2.s4 arguments.files[0].source`, never the value. A short value (`PORT=3000`) refuses many scenarios: remove the
  key from a copy of the project.
- A source file that is not UTF-8 text, named by its path. Binary assets are out of scope.

**Unreplayable calls.** A value a service minted for the project (a program id, a draft basis, a cursor, an
assessment or milestone id, a page snapshot id, a site handle carrying the roster id `b3:<32 hex>:`) differs in a
fresh project, so a call that sends one cannot be re-sent unchanged. `unreplayable` (the replay core, below) names
them per tool (its `MINTED` table, read from each tool's input schema, plus any string with a roster id), less the
paths the call's `translate` takes from an earlier result (design [replay fidelity](../../docs/design/archive/replay-fidelity.md)
R5). Extract writes `translate` for each value an earlier result returned, prints one `extract:` line to stderr
per call left with a value none returned, and still writes it; `run` reports such a call as `unreplayable`. A value given as a reference (`{"$result":
...}`, `{"$text": ...}`, or a write's `{"ref": <number>}`) is not minted. Edit such a call to take the value by
reference.

**`--bash-as-source`** (`bash-as-source.mjs`) rewrites each `bash` call that wrote project source as the
`source_edit` call that makes the same change, so the replay streams it: a preview tool's argument stream paints
the app, and a bash script is opaque until it runs. `pnpm spawn --replay PROJECT --bash-as-source` does the same in
memory; with a scenario file or a curated name it refuses. The draft is simulated call by call from the first
accepted revision: each bash script runs again with the agent's own runner (`runAgentBashV1`) over the simulated
draft, and after a saved call the draft is the history's head when the result returned (the latest revision whose
`acceptedAt` is at or before it). A run must write exactly the recorded edit's paths. The written files become
`source_edit` entries: a new file `write`, a delete `delete`, a changed file `replace` entries, one per changed
run of lines widened by context lines until its `oldText` is unique, with `mode: "original"` (written whole when
no such set rebuilds the file, and, over `source_edit`'s 128 replacements a call, the files with the most until the
rest fit). The call's `recorded` becomes `outcomeOf` the bash result's edit (`rows[0].edit`),
and its `answer` that edit's preview answer. Conversions are confirmed by the next save: a bash save whose
simulated draft equals the head confirms every conversion since the last save. Each of these leaves its calls as
bash and prints an `extract:` line naming them: a head that differs, a save by another tool, a `drafted` result of
another source tool (the simulation does not follow it), a run that writes other paths, a script naming `/app`,
`/guidance` or `/attachments` (the rerun mounts none), a bash call on a program, and conversions no save follows.

## Scenario

JSON, checked by `checkScenario` (the replay core, `packages/project-service/src/replay-responses.ts`); a field it does not name refuses.

    { "replay": { "title": "Task tracker", "description": "A team's tasks, each with an owner and a due date." },
      "source": { "project": "...", "karst": "<commit>", "model": "provider/model" },
      "start":  { "starter": "empty", "files": { "src/app.tsx": "..." }, "database": "sqlite",
                  "sourceMode": "folder", "envKeys": ["API_KEY"] },
      "turns":  [ { "prompt": "build a task tracker", "route": "/",
                    "messages": [ { "ms": 9100, "text": "...", "reasoning": "...",
                                    "calls": [ { "id": "t1.s3", "tool": "source_edit", "arguments": { },
                                                 "recorded": { "status": "refused", "codes": ["KST_TYPE_ERROR"] } } ] } ] } ],
      "expect": [ { "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" } ],
      "nodes":  [ "decl:tasks#listTasks" ] }

- `replay` is optional: `{title, description}`, both text, what karstbox's replays screen shows. `source` is
  optional, each field text. `start` holds `files`, a `starter`, or both.
- A turn's `messages` are its assistant messages in order; a message is one model step, its `calls` the calls it
  made together. A call holds exactly one of `arguments` and `fixedBytes`; ids are unique.
- `arguments` is the request, sent unchanged. A field the tool does not know passes through, so a scenario can
  use a request field a later stage adds.
- `recorded` is `{status?, codes?, rendered?: {outcome, reason?}}`, compared on the fields it states (design 3.5).
- `answer` is the person's recorded answer, taken only by a call that waits for them: on `ask_questions`
  `{"answers": [{"question", "selected", "custom"}]}`, one per question of `arguments.questions` with its text,
  or `{"skipped": true}`; on `await_program` `{"value": <JSON>, "encoded"?: <codec bytes of the result>}` or
  `{"cancelled": true}`; on `data_update` and `data_remove` `{"confirm": true}` or `{"decline": true}`; on a streamed save
  (`source_edit`, `application_write`, `apply_patch`) `{"preview": {"consent"?, "choices"?, "renames"?}}`, what the
  person sent with `answer_preview` to the questions the call's preview asked, less `questionId`: `consent` a
  boolean, `choices` a misfit choice (`{action: "map-value", to}`, `{action: "set-value", value}`, or a bare
  `{action}` of `delete-rows`, `keep-one`, `delete-retained-column`, `delete-removed`) by misfit id, `renames`
  `{action: "rename", to}` or `{action: "unrelated"}` by rename question id; at least one of the three. The `helm`
  driver gives none itself: Helm's replay mode answers each question from it (The helm driver, Answers).
- `result` is taken only by `photo_search`, `photo_use`, `data_create` and `app_act`. A photo call's is the recorded
  `structuredContent`, `{revision?, outcome: "ok" | "refused", photos, diagnostics}`: a replay answers the call with
  it and never searches (The helm driver, Photo and row calls). A photo call without one fails in a replay: Pi's
  tool error, a divergence against its `recorded`. A `data_create`'s is `{ids}`, one non-empty string per row
  of its `data`: the replay's host checks each is a row id (as `mintRowId` mints them) and writes those ids in
  place of new ones (design R4). A `data_create` without one (a refused one, a hand-written scenario) mints new ids,
  as the tool does. An `app_act`'s is `{steps}`, a non-empty list of step results, each with a text `kind` and
  `outcome`: the replay's host checks them exactly (`AppStepResultV1`), and the tab answers each step recorded with
  an outcome other than `ok` with its recorded result instead of running it (The helm driver, Photo, row and act
  calls).
- `translate` is `[{path, from, at}]` (Extract): `path` a text value of the call's `arguments`, as `unreplayable`
  names it (`arguments.operations[0].id`); `from` a sent call of an earlier message; `at` a JSON pointer.
- `app` lists the person's writes through the app in recorded order (Extract): `after` is `start`, `t<N>` of a
  turn or a sent call, never before the write before it; `invocationId` is unique; `args` the row's encoded
  arguments. The `helm` driver's replay runs each (The helm driver, The person's writes).
- `expect` lists checks, each a bare name (`"no-refused-write"`, `"no-console-error"`) or a one-key object with
  its value (`{"no-diagnostic": "KST_TYPE_ERROR"}`, `{"no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS"}`, `{"rendered": "shown"}`); see
  Expect. `nodes` lists declaration ids whose counts a run records.
- References and `group`: see Result bytes.

## Trim

```bash
node tools/replay/cli.mjs trim FILE --output FILE [--cap-ms 300] [--reasoning-chars N] [--write-ms N]
  [--shown-write-ms N --report FILE]
```

Writes `FILE`'s scenario to the output, which must not exist, with these changes:

- The `ms` of every message that makes no `source_edit`, `application_write` or `apply_patch` call is lowered to
  `--cap-ms` (default 300 ms) (design [Karstbox replays](../../docs/design/archive/karstbox-replays.md) D11: a
  preview tool's argument stream paints the app, the others' only wait).
- A message that makes such a call keeps its `ms` unless a write cap is given:
  - `--write-ms N` caps it at `N`;
  - `--shown-write-ms N` caps it at `N` instead when one of its calls is `rendered: shown` in `--report FILE`, a
    run's `report.json` (Run), so a write that painted the page can stream longer than one that did not.
- `--reasoning-chars N` cuts each longer reasoning at its last sentence end within `N` characters, else at `N`
  with `…`. Reasoning and text stream at `TEXT_CHARS_PER_SECOND` (100 characters a second) times the speed,
  independent of `ms` (`packages/project-service/src/replay-responses.ts`), so long reasoning is the other thing
  that makes a replay slow.

A message with no `ms` stays without. It prints, per turn, how many messages it capped and how many reasonings it
cut, then the paced time at speed 1: the sum of `ms`, and the reasoning and text at the reading rate; the tools'
own run time is not in it. The curator reviews the result and may tune any `ms` by hand.

## Revisions

```bash
node tools/replay/cli.mjs revisions PROJECT --output FILE
```

Writes every accepted revision of `PROJECT`'s history to `FILE`, which must not exist and must lie outside
`PROJECT`, as JSON: `[{sequence, origin, acceptedAt, files}]` in sequence order, `files` path → text
(`readRevisions`). It prints one line per revision. A scenario edit that needs the source as some save left it (a
refused write and its repair collapsed into one write) reads it here, from the run's project or from a replay's
kept `project/` folder.

## Run

```bash
node tools/replay/cli.mjs run FILE --output NEW_DIR [--driver helm|agent]
  [--stream] [--chunk-bytes N] [--interval-ms N] [--speed N] [--stop-on-divergence]
  [--expect CHECK[=VALUE]]... [--until TURN.STEP] [--keep]
  [--vary ID=FILE]... [--drop ID]... [--page hidden|stall:MS@ID|cpu:RATE]...
  [--runs N] [--database KIND] [--executor esm|interpreted] [--service source|release] [--watch]
  [--headed] [--random-seed N|off] [--spans] [--cpu-profile]
node tools/replay/cli.mjs run tools/replay/scenarios/task-tracker.json --driver agent --output NEW_DIR
```

The default driver is `helm` (D2). An unknown flag refuses, `--output` must name a folder that does not exist,
and a scenario, check, call id or flag the driver cannot take refuses before anything starts. `run` exits 1 when
the driver ended the run early (the report then holds `error` and what the run reached) or an `expect` check
failed.

**Start** (`project.mjs`, shared by both drivers). `writeProject` writes `start.starter` (default: the default
starter) to `NEW_DIR/project` as `scripts/spawn.mjs --source` does (`writeSourceProject`). With `start.files`, each
source root a path names (`src/`, `public/`) is emptied of the starter's files and the files are written; with
`start.database`, `data.database.kind` of `karst.config.json` is set when it differs. A `start.sourceMode` other
than `folder` refuses. `startService` starts the project from checkout source (`tools/karst-source.mjs start --port
<free port>`) in its own process group, with an `env` and extra start arguments a driver may pass, and writes its
output to `service.log`, which the service holds open itself; `served(ms)` waits until the accepted head is
served. `stop()` sends SIGINT and, once the launcher exits or after its grace, SIGKILL to the whole process group,
so no runtime, host child or Pi outlives it. SIGINT or SIGTERM to `run` kills every started service's group that
is not kept and exits 130 or 143. The start has a 15-minute deadline. The start flags, each recorded in the
report head:

- `--database KIND` sets `start.database` over the scenario's.
- `--executor esm|interpreted` sets the project's default executor (`setProjectExecutor`, `scripts/spawn.mjs`).
- `--service release` creates the project with the installed release's `karst create` (`projectCreateArguments`)
  and starts it with `karst start`, as `pnpm spawn` without `--source` does; it refuses when no `karst` answers
  `karst create --version` (`pnpm release:local` installs this checkout's), and records that version as
  `release`. `--service head` does the same with a release of HEAD's commit: built by `pnpm release:local`'s build
  (or taken from its cache, `~/.local/share/karst/releases/`) and installed once per version under
  `~/.local/share/karst/private-releases/` ([`tools/private-release.mjs`](../private-release.mjs), which
  live-brief's release start shares), never globally, whose `bin` leads PATH for the run. It is the start for
  a chat the source start cannot replay, such as one calling `dependency_add` (a source start installs nothing, so
  its conversations are offered no dependency tools); uncommitted changes are not in it, and a new commit's
  first run builds for minutes. It keeps the three installs used last (about 550 MB each) and any used within 24 hours, and removes older ones. `--service source`, the default, is the start above. The `helm` driver needs a release with the
  replay product path (karstbox replays stages 1-4): one installed before it (such as `f6daa07`) serves no
  replay, and the run fails at the page with "the service serves no replay".
- `--watch` passes `--watch` to the source start; it refuses with `--service release`.
- `--spans` loads the work-counter preload (`tools/work-counters/preload.mjs`) into every Node process and thread
  the service starts, writing `NEW_DIR/work/<pid>-<threadId>.ndjson` with every span marked by its start and
  length and each MCP call's first read; `--cpu-profile` adds a V8 CPU profile per thread into `NEW_DIR/cpu/`
  (500 µs), and the page's as `NEW_DIR/cpu/page.cpuprofile` with its scripts in `NEW_DIR/cpu/scripts/` (helm driver) and implies `--spans`. `profile-window.mjs` slices a profile to an epoch window with its thread's work
  file. Both slow the service: a profiled run is not latency evidence. Recorded as `profile` in the report head.
- `--runs N` runs the scenario N times in sequence, each in `NEW_DIR/run-<n>/` with its own report, then prints
  a table over the runs (also `NEW_DIR/runs.txt`): per run the 1-minute load before it, its divergences, its
  journal rows and rejected rows, and each save's `result/serving/install/report` ms after its last delta. A
  run that throws (the service does not start, a file cannot be written) is a row reading `failed` with its
  error under the table, and the later runs go on. The exit code is the highest of the runs'.

**Stop and keep.** `--until TURN.STEP` (the call's place, as the table's `at` column prints it) ends the run after
that call's result: the `agent` driver sends nothing after it; under `helm` the replay core serves the call's
message only up to it (the replay file's `until`), and answers the request that carries its result, and every
later one, with the stop line, so Pi's turn ends, and a save's result has its settle in it (it returns after its
render evidence); the driver sends no later prompt. The report holds
the rows up to it and `until: {id, reached}`; `helm` reads it reached only when the call's arguments reached Pi
whole. A call that is never sent (dropped, or unreplayable) refuses as an `--until` or stall id before the
start. `--keep` leaves the service running (for `helm`, Chrome closes): stderr names its URL and
how to stop it as soon as it is kept, and the summary again: `kill -INT <pid>` and for anything left `kill -KILL
-- -<pid>` (the process group); `run`'s own exit and signal path leave it alone. The report's journal is then
read from a running service, which may still write. Under `helm` the kept service still serves its replay: after
the last turn Helm shows the connect tabs, and with no credential nothing else answers. `--keep` takes no
`--runs`.

**Control runs.** `--vary ID=FILE` replaces call ID's `arguments` with the JSON object in FILE (a `fixedBytes`
call gets arguments); its `recorded` stays, so it normally diverges. `--drop ID` leaves call ID out of what is
sent: its row reads `sent: false, skipped: "dropped"` and is no divergence; under `helm` it is the replay file's
`dropped` (the call stays in the scenario, so no later id shifts), its message's other calls are served and a
message left with no call is not served, as for an unreplayable call. Both repeat; an id that is
no call of the scenario, or one named twice, refuses. The report records `control: {varied: [{id, file}],
dropped: [id]}`, and `compare` notes a control run.

**Divergence** (design 3.5, D7). Each result is read as `{status, codes, rendered?}` (`outcomeOf`, `packages/chat/src/replay.ts`)
and compared with the call's `recorded` on the fields `recorded` states. An `app_act`'s `codes` also name each step
that did not run `ok` (`step-1:target-covered`), so a click that did nothing in the recording and acts in the replay
differs, though both results are `ok`; and a run of an `app_act` or `app_observe` that did not end `completed`
(`ended:interrupted-by-user`). A difference that only describes the person's tab or navigation, which a
replay cannot reproduce, is no divergence: `rendered` (which page the tab was on) and the `ended:` code (how the
person's navigation or input ended a page run). The row's `note` (`replayNote`) says it ("Rendered differently: shown
→ not-shown", "Ended differently: document-replaced → completed"), and also names each step the replay answered
with its recorded refusal ("Step 1's failure replayed, not reproduced"); beside a divergence on another field the note
stays. A recorded diagnostic code that today's registry no longer holds is no divergence either: the service marks it
`retired` in Helm's view and a run marks it in what it compares (`withRetiredCodes`, `comparedScenario` in
`scenario.mjs`), and the note says "KST_READ_INSIDE_TEMPLATE_INSTANCE is no longer in Karst". A run recorded before a
notice was removed then plays past every call that carried it. A `step-<n>:` code stays a divergence: it records what
the agent's actions did. The first differing call is marked
`divergence: "first"`, each later one `"downstream"`, and the run goes on; `--stop-on-divergence` ends at the
first (under `helm`, Helm's stop: see Turns). A tool error on a call with no `recorded` is a row with status `error`, not a divergence. A call that is
not sent because `unreplayable` flags it, an argument a service minted for its own project,
reads `sent: false, skipped: "unreplayable: <paths>"` and differs on `sent`, with or without a `recorded`.

**Pace** (D3). A streamed call's argument JSON text goes in deltas of `--chunk-bytes` characters (default 4). Each
delta waits `--interval-ms` after the one before; by default the message's `ms` spread evenly over the argument
bytes of all the message's sent calls, so a delta of `n` bytes waits `ms × n / bytes`, and 0 when the message has
no `ms` (`paceOf`, the replay core). Both drivers spread it so; the `agent` driver streams only the
preview tools' arguments, so its message takes the share of those calls and returns the rest at once. A
recorded `ms` runs from the request to the message's end and includes the time to the first token, so this pace
is slower than the live one: a guess, not a record. `--speed N` (N > 0) divides that recorded pace, so a message
streams in `ms / N` with the same shape: previews still interleave with the deltas as they did, only sooner (at
`--speed 10` the CRM run's 148 s call streams in about 15 s). It takes no `--interval-ms`, which replaces the pace;
`--interval-ms 0` with large `--chunk-bytes` is the fastest run, and then preparation cannot keep up, so far fewer
previews paint. The report head records `speed`; under `helm` it is always written (default 1). Under `helm`, a
message's reasoning and text stream too, in
deltas of the same size at `TEXT_CHARS_PER_SECOND` (100) characters a second times `--speed`, independent of
`ms` and `--interval-ms` (karstbox replays D14).

### The helm driver

`drivers/helm.mjs` (its report from what the run left: `drivers/helm-report.mjs`), the default: Pi's streamed
calls and their previews, the save, delivery, the page's install and render report, Helm's turns. It refuses,
before anything starts, a scenario with a `fixedBytes` call or a `$result` reference (`unservable`): those are
measuring scenarios' forms, which only the `agent` driver resolves, since the model's input carries no
`structuredContent`. A `$text` reference it serves: the provider resolves it from the request's
`function_call_output` of the named call, which holds the result's text blocks joined with a newline, as the
`agent` driver joins them. It refuses one that names a call of the same message (no output yet) or a dropped
call; one whose call's output does not match (an earlier result differs) answers the request as unscripted, logged
`unresolved` with the reference's error.

- **Provider: the product path** (karstbox replays D20). The driver writes the scenario, unchanged but for
  `--vary`, as the project's replay file `.karst/state/replay.json` (`writeReplayFiles`, `scripts/spawn.mjs`,
  as `pnpm spawn --replay` does), its flags as options: `onDivergence` (`stop` with `--stop-on-divergence`,
  else `continue`), `dropped`, `until`, `holdBefore` (a `--page stall` call), `chunkBytes`, `intervalMs` and
  `speed`. While the file exists the service serves `karst-replay`: Pi's `karst-replay/replay` model posts to
  the service's own loopback replay route, which answers from the replay core (`replayResponder`,
  `packages/project-service/src/replay-responses.ts`; Helm and the service read results with `@karst/chat`'s
  `replay.ts`). Its control is `/__karst/project/replay`. A held answer gets an SSE keepalive comment every 15 s,
  so a long `--page stall` hold or ordered-stop wait outlives Pi's body timeout. The service's environment is this process's without
  any variable that could carry a credential (API keys, any name ending `_KEY` such as `UNSPLASH_ACCESS_KEY`,
  tokens, auth, provider-named variables, `PI_*`), plus
  `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1` and an empty Pi directory `NEW_DIR/pi-agent/`
  (`PI_CODING_AGENT_DIR`), as `pnpm spawn --no-credentials` starts one: no saved login or model of this
  machine reaches it. No model call leaves the machine.
- **Photo, row and act calls.** The service has no photo search (no key reaches it), yet a scripted `photo_search` or
  `photo_use` is answered with its `result` (`replay-tools.ts`): Pi posts the call to the replay route's
  `/result`, never to Unsplash or a Worker route. The photos it names still load from `images.unsplash.com`. A
  scripted `data_create` asks `/result` the same way for its recorded `{ids}` (`null` when it has none) and runs on
  the host, with the ids in the call's private `_meta` (`io.karst/replay-row-ids`, which Karst's Pi extension
  sends and the agent MCP proxy refuses from a `proxy-owned` client): `insertProjectServiceRows` writes them in
  place of minting. A malformed list refuses KST_TOOL_INVOCATION_CONTEXT_INVALID, a count other than the rows'
  KST_INTERNAL_FAULT, and an id listed twice or one a row already holds (a turn replayed again in one project)
  KST_DATABASE_EXECUTION_FAILED; nothing is written. Later rows, routes, prompts and app code that name a recorded
  id then find it. A scripted `app_act` asks `/result` for its recorded `{steps}` (`null` without them) and runs on
  the tab with them in `_meta` `io.karst/replay-step-outcomes` (sent and refused as the row ids are): a step
  recorded with an outcome other than `ok` (`target-covered`, `target-stale`) is not run. The tab answers its
  recorded result, `detail` included, marked `replayed: true`, and stops there, as a refused step stops a run; the
  steps before it run, and the page is observed after. A step refused in the recording failed because of the
  person's tab at that moment (where it was scrolled, what a menu showed); run in a replay, it can succeed and change
  data the recording never changed. Its row's note says "Step 1's failure replayed, not reproduced".
- **Minted values.** A served call's `translate` entries are applied to its arguments as the request is answered,
  after its references: each takes the value at `at` of the `from` call's `function_call_output` in the request (Pi
  sends each earlier result in every request, across turns and continuations; the replay reports a token usage of
  2, so Pi never compacts its conversation), or for a roster-id value only the roster id. An output missing or
  without the value leaves the recorded one, and the request's log row lists it under `untranslated`
  (`<call id> <path>`); the service then refuses the call as any foreign id: a divergence. The divergence compares
  results only, never arguments, so a translated argument is no divergence.
- **The person's writes** (design [replay fidelity](../../docs/design/archive/replay-fidelity.md) R6). The core runs each
  `app` entry once its place is reached, one at a time in order: once Helm's `checkedThrough` reaches its call or a
  later one, or a request past its results hold reaches past the place (turn N's prompt for `t<N>`, a later result
  for a call, so an entry after a call the replay never serves runs before the next request). A request whose place follows an entry that has not run
  waits for it (hold `{kind: "app", after}`). The service sends the entry to the app's host with the host's bearer
  (`/__karst/replay/invoke`, [Data: Invocation journal](../../docs/specs/data.md#invocation-journal)), which runs
  it under the recorded invocation id, so its rows get the recorded ids. A refusal, or a terminal kind other than
  the recorded one, is a divergence: its report row (id `app <meaning> <invocation id>`, tool `app`) differs on `app`, and under
  `onDivergence: stop` the replay stops. An entry the replay never reached reads `not reached`. The page's
  navigation is not replayed, so a save the person watched on another route still renders elsewhere.
- **Replay log.** The core appends `.karst/logs/replay.ndjson` in the project: a row per answered request
  (`number`, `at`, its placement `kind`, `turn`, `position`, `message`, `retry`, `mismatch`, `stopped`, `aborted`,
  `error`, per call `streamStartAt` and `argumentsDoneAt`, the holds it waited on), a row as each hold starts, and a
  row per `app` entry as it ran (`app` its meaning, `after`, `invocationId`, `recorded`, `outcome`, `divergence`).
  The report's `provider` (unscripted, mismatched, retried and aborted requests), each call's stream times and each
  turn's `complete` come from it. While a turn runs the driver samples the service's CPU time and the load every
  10 ms; a request's `cpu` is read between the samples around its `at`, a call's `load` from the last before its
  last delta.
- **Placement.** Pi sends one request per assistant message, carrying the whole history. The server places a
  request by that history, never by a counter: its turn is how many of the scenario's prompts the `user` items
  hold in order (a `user` item is turn k's prompt only when it holds turn k's prompt text, a continuation turn's note
  included; else one that starts "Automatic continuation; the person did not write this message." is an
  unscripted continuation; any other is foreign, such as a Karst message Pi sends as a `user` item, and counted in the request's `foreign`), its
  position the count of `function_call_output` items after the turn's prompt item; the message whose served calls
  before it number that position answers. A retry of the same place gets the same message and call ids. Outputs
  whose `call_id`s are not the ones issued, or another model, is a mismatch: logged, and still answered.
- **A message** streams its `reasoning` as a reasoning item and its `text` as a `commentary` message when it calls,
  each in deltas at the reading rate above,
  and each call as its own `function_call` item (`call_t<turn>_m<message>_c<index>`, item `fc_…`), its arguments
  in `function_call_arguments.delta`s at the pace above; a message with no call streams its `text` as the
  `final_answer`. A call `unreplayable` flags (a minted value its `translate` does not take) is left out of its message (a message left with no call is not
  served; positions count served calls only) and its row reads `unreplayable`.
- **Unscripted requests.** A request whose last `user` item is an unscripted continuation, or foreign with no
  `function_call_output` after it (a foreign item the model went on calling after is placed in its turn), a
  position past the
  turn's last message, or a request it cannot place (no prompt of the scenario, a position inside a message) gets
  the one line "Replay: the scenario holds no message for this request." and is reported; no `POST /responses`
  gets an HTTP error or text Pi's retry pattern matches (any other route answers 404). After a stop every
  request gets "Replay: the run stopped before this request.", which ends Pi's turn. The request past the end of a
  `stopped` turn is not unscripted: the core holds it as the view's `stop` hold, Helm cancels the turn as the
  Stop button does, and Pi records the aborted message.
- **Continuations.** Karst's service decides no continuation in the replay's conversation. When a turn settles and
  the next scenario turn is a continuation, it asks the core: if the turn's last message was served whole and
  the turn settled finished (or an argument guard aborted it, its run holding the guard's record), not stopped or
  refused, and the recorded continuation is `stopped-call` exactly when a guard stopped the turn, the service sends
  that turn's recorded note and `details` as its `karst-continuation`, numbered by its place in the recorded chain;
  otherwise the core stops the replay, logging why (a refused round: a message waits, or a question or dialog is open). A continuation handed out that
  does not start (a refused or failed round, Pi's end, details that do not decode) stops the replay too, logged
  `replay: the continuation of turn N (turn N+1) did not start: <why>; the replay stops`. Any other settle gets none.
- **Page.** Headless Chrome (Playwright, a clean profile; `--headed` instead starts the system `google-chrome`
  detached and maximized on its own profile under `NEW_DIR/chrome-profile`, connected over CDP, its page sized to the
  window; the run ends and reports as usual, the window stays open and its service is kept, and a detached watcher
  stops the service once that Chrome exits or after 24 hours; it takes no `--runs`; `helm` only, recorded as `headed: true`) on the shell at the first turn's `route` (default `/`),
  Helm linked. The page reads the replay control's view; an answer other than 200 fails the run, naming the
  answer: the service refused the replay file (its fault reaches `service.log` once Pi posts to the replay route)
  or is a release from before the replay product path. Then it waits for replay mode's composer: Helm opens the replay chat itself, created, started
  and on `karst-replay/replay`, and the driver takes Helm's selection. An init script
  reads a copy of the page's conversation stream (it wraps the stream carrier and `fetch`): each `agent_start`,
  `agent_settled` and `continuation` decision, and each history status's served revision. The page reads its
  own copy unchanged.
- **Turns.** Per prompt turn (the service sends the continuation turns): when the scenario names a `route` and the page is elsewhere, the page is opened there (a
  navigation, not an in-app link); replay mode's composer (the first visible one, the dock's while Studio is
  closed) must show the turn's prompt as the next one, and the driver presses its Send (Autoplay stays off); while the turn runs it presses Play again
  whenever replay mode holds at a question (`data-helm-replay-held`), as Autoplay off does at each one; the driver waits for the turn's `agent_start`, then for Helm to settle the turn (`turnSettled`): its own `agent_start`
  after the prompt, its `agent_settled` and the `continuation` decision Helm publishes behind every settle (a
  `starting` one runs the next scripted continuation turn and waits for its own settle). A turn whose settle
  started fewer continuations than the scenario's continuation turns after it (a `starting` decision followed by
  `not-started` counts none) ends the run with an error naming the core's last stop line in `service.log`. A page that reloads
  mid-turn (a save it cannot update in place) gets a snapshot in place of the records it missed; its `connection`
  stands in: `running` is a started turn, `idle` a settle whose decision may be lost, which settles the turn 2 s
  after it unless a later record arrives. A turn is
  `complete` when the replay log shows its last message served. The turn's deadline is 10 minutes per turn, its continuation turns
  included, plus twice their stream time; a timeout names what it awaited, saves `timeout-<what>.png` and ends the run. Helm compares each
  result with its `recorded` and posts `checkedThrough`; with `--stop-on-divergence` (`onDivergence: stop`) the
  core holds each request that carries results Helm has not checked, and at the first that differs Helm posts
  `stop`: the held request gets the stop line, and Helm shows its notice ("Replay stopped: step ID (TOOL) differs
  from the recording."), recorded as the report's `notice`. After a turn that ended stopped (a stopped request in
  the replay log, or the notice) no later prompt is sent; the report's `stopped` is the first call whose result
  differs. Helm compares only calls it was sent, so for an unreplayable call the driver writes `until` as the last
  served call before the first one (unless `--until` comes first): the run stops there, and `stopped` names the
  unreplayable call. With no served call before it, no prompt is sent.
- **Answers** (D16, D25). The driver answers nothing: Helm's replay mode answers each question a replayed call
  opens from the call's `answer` in the control view (`replay-answers.ts`, `docs/specs/helm.md`), a dialog
  1.5 s / speed after it opens (held by Pause), a misfit question at once; a save with `answer.preview` waits after
  its last argument delta until every preview question Helm posted for it (`asked`) is `answered` and the answers
  cover the recorded ones, at most 10 s of play (then logged, and the save goes on); a stop meanwhile ends the
  answer as `response.failed` (`replay_stopped`), the call unfinished, so Pi's turn ends in that error.
  While the replay plays, its chat's question forms are inert. An answered `ask_questions` result whose answers
  are not the recorded ones differs (`answers`). The turn stays running while a question is open, so the
  driver's wait for its settle covers it. A question
  with no matching call or answer, or an answer the service refuses, makes Helm stop the replay with "Replay
  stopped: step ID (TOOL) ..." and end the turn; the driver records the notice, names its step as `stopped`,
  prints it in the summary, and sends no later prompt.
- **Rows.** Results come from the replay project's own conversation file, read as `show` reads one
  (`readConversation`, `outcomeOf`): the replay is itself a finished run. A call pairs with its result by the call
  id the provider issued. Scenario turn N pairs with the replay's turn N when their kinds agree: a prompt turn's row
  comes from the driver's send, a continuation turn's from the replay's conversation. A save's result reaches the conversation
  after its serving, install and render report: the save waits for render evidence before it returns. A stream
  the page closed before the answer's end (mid-reasoning, mid-text, on the stop or unscripted line, or before a
  call's arguments were done) is logged `aborted`, and nothing after the close is sent. When the run
  fails (a timeout, a lost page), each call after the last one with a result reads `not reached` with no
  divergence; the report's `error` says why and `run` exits 1.
- **Tripwire.** After the run, a message in the replay's conversation of any model but `karst-replay/replay`
  fails the run: its `error` names the models.
- **Page conditions** (`--page`, `helm` only; repeatable, one of each kind). `hidden`: once the conversation is
  started, focus emulation is turned off and a second tab is brought in front, as `repro.mjs` did, and the
  page's `visibilityState` is read. A run reports no condition it did not create: when it is not `hidden` the run
  fails before the first turn with "--page hidden: the tab stayed visible; headless Chrome keeps a background
  tab visible, and a really hidden tab needs Chrome started as a person starts it with the driver detached,
  which this tool does not do". Headless Chrome, which this driver launches, always keeps it visible.
  `stall:MS@ID`: call ID is the replay file's `holdBefore`, so the core holds it before its first event; once the
  replay log shows the hold, the page's main thread is blocked for MS ms (a busy loop in the page) and 100 ms into
  it the driver posts `release` for the call, so its arguments stream while the page is stalled; the report
  records `requestedAt` (when the driver saw the hold) and the page's own `startMs` and `endMs`. `cpu:RATE`: `Emulation.setCPUThrottlingRate` on the
  page for the whole run. The report records them as `page`.
- **Seeded `Math.random`** (`--random-seed N|off`, `helm` only, default 1). An init script
  (`seededRandomInit`) makes mulberry32 seeded with N the `Math.random` of every document the run's Chrome
  loads, before any of its scripts run: the shell, each reload and navigation, every frame. An app that moves on
  random draws (prices, shuffles, delays) then draws the same numbers in every run. Each document starts again
  from N: a reload comes at a moment that varies between runs, so a sequence continued from the old document would
  depend on how many draws that document made. Helm's own code draws from the same sequence; its ids also carry
  `Date.now()`, so a reload repeats none. Workers keep the native one (an init script reaches documents only; a
  native start runs no project code in a worker), and so do `crypto.getRandomValues` and `crypto.randomUUID`, with
  which Karst mints ids. The draws repeat, not their timing: an app that draws on a timer has drawn a number that
  depends on elapsed time when a later step runs, so a step after a long wait can still meet another state. `off`
  leaves the native one. The report head records `randomSeed` (N or `off`). Only this tool's Chrome gets it, never
  a person's page or karstbox's replays in the product. karstbox's release replay check
  (`deploy/karstbox/worker/replays.mjs`) runs this tool, so it plays at the default seed; a scenario names none.

### The agent driver

`drivers/agent.mjs` attaches as a terminal agent (`attachAgent`, `tools/work-counters/live-common.mjs`; no Pi, no
page) and sends the calls in order, each with its references resolved (see Result bytes), waiting for the accepted
head to be served again after each sent call. Each call has a 5-minute deadline from when it is sent. Then it
reads each of `nodes` with `application_read {node}` (not counted) and stops the service.

- The first call goes out as soon as the head is served, before the service's idle warm list (library-template
  admission, the checker open; `projectWarmItemsV1`) has run, so it pays work a live session has done long before:
  time a first write with the `helm` driver ([receipt](../../docs/receipts/first-write-replay-2026-11-27.md#3-a-replay-trap)).
- A call with `fixedBytes` is counted, not sent.
- A photo call goes to no attachment: its `result` is the answer, its text the one Pi's replay path gives
  (`modelToolContentV1`), compared and counted as any result, and its row reads `sent: true`. One with no `result` is
  `sent: false, skipped: "no recorded result: a replay searches no photos"`, and with a `recorded` differs on `sent`.
- A call's `translate` takes each value from the earlier call's text as the `helm` provider does; a `data_create`
  mints new ids (an attachment sends no `io.karst/replay-row-ids`), so a later call that names a recorded row id
  diverges; an `app_act` runs every step (no `io.karst/replay-step-outcomes`).
- The person's writes (`app`) never run: this driver has no replay route. Each reads `not reached`, a divergence,
  after the call rows.
- Pi's own `update_plan` and `load_tools`, which only the Pi bridge registers, are offered to the attachment,
  which refuses them as tools outside its grant (KST_TOOL_OUTSIDE_CONVERSATION_GRANT, repair `use-conversation-tools`; an ungranted surface
  answers `unknown-tool`): `sent: false, skipped: "not an attachment tool"`, 0 bytes, no divergence. Any other
  tool the attachment refuses so reads the same and differs on `sent`: a mistyped or renamed tool.
- References resolve before any call of the message is sent, as in Pi, whose message holds every call's
  arguments before the first runs. A call whose reference finds nothing (an earlier result differs) is not sent;
  with a `recorded` it differs on `sent`.
- No render evidence: a terminal attachment has no question host, so a saved write carries no `rendered`
  (`withRenderEvidence`, `project-service/src/agent-composition.ts`), and a recorded one reads as a note
  ("Rendered differently: shown → none"). In a Helm conversation it does, about 57 bytes with no page open and up to
  2 KiB with pages; two agent-driver runs compared with each other both lack it alike.
- **`--stream`** sends each message as Pi does: for each of its `source_edit`, `application_write` or
  `apply_patch` calls (the tools whose previews the agent server admits, `SOURCE_PREVIEW_TOOL_NAMES_V1`) in order,
  a `notifications/karst/source-preview` `start`, the argument text in `delta` events at the pace above and
  `arguments-end`; then each call of the message in order, a streamed one as a `tools/call` under its previews'
  invocation id followed by `settled` once it returns. Here `--chunk-bytes` and `--interval-ms` need `--stream`.

**Output**, in `NEW_DIR`:

- `report.json`: `scenario` (the file's name), `scenarioDigest` (`sha256:` of the file), `driver`, `stream`,
  `commit`, `dirty` (tracked files modified), `host`, `load` (1-, 5-, 15-minute averages `before` and `after`),
  `steps` (the scenario's messages), `calls`, `bytes` (`groups` and `total`, see Result bytes), `divergences` (how
  many calls differ), `stopped` (the call a `--stop-on-divergence` run ended at) and `error` (why a run ended
  early). Per call: `id`, `turn`, `step` (its place among the turn's calls), `message` (its model step), `tool`,
  `sent`, `skipped` (why not: `fixed bytes`, `not an attachment tool`, `unreplayable: <paths>`, the reference
  that found nothing, `dropped`; `helm` also `not reached`), `sentAt` (the first byte sent, the stream's start
  when streamed), `returnedAt` (`helm`: the conversation file's time of the result), `servedAt`, `status`,
  `codes`, `rendered`, `recorded`, `differs` (the fields that differ from `recorded`; `sent`, or `result` for a
  sent call with no result), `divergence`, `note` (when `rendered` or the run's ending differs, see
  Divergence), `bytes`, `weighted`, `group`, `blocks`. Times are epoch ms. A field a
  driver cannot know is absent, never null.
- `helm` adds per call: `argumentsDoneAt` (its last delta); `servedAt`, the first history status the page
  received that serves the save's accepted record; `installedAt`, the page's first `client-state` report of the
  save's head `installed` or `active`; `reportedAt`, the page's render report for that install's cursor;
  `journal`, the journal rows from `sentAt` to `returnedAt` counted (`journalCounts`, `finished-run.mjs`);
  `console`, the page's console errors from its `sentAt` to its `returnedAt`; `cpuMs`, the
  service process tree's CPU time (user and system, from `/proc`, sampled as above) from the call's request to
  the next request;
  `load`, the 1-minute load at its last delta. Top level: `conversation` (the replay's file), `pace`, `randomSeed`, `turns`
  (per reached scenario turn `kind` on a continuation, `prompt`, `route`, `stopped`, `sentAt`, `settledAt`,
  `wallMs`, `complete`, `continuations` on a prompt turn, `unscripted`, `journal` `{in, after}` of the
  replay's turn (`journalWindows`),
  `serverFailures` (the page's `/_server` requests from the turn's prompt to the next that failed or answered 400
  or above, to set beside the journal's rows), `cpuMs` and `load` on a prompt turn, its continuations included), `provider` (`model`, `requests`, the
  `unscripted`, `mismatches`, `retries` and `aborted` requests with their places, the `omitted` and `dropped`
  calls), `journal` (the replay's whole journal counted, with `before`, the rows before the first turn), `console`
  (`errors`, the run's; `outsideCalls`, those in no call's window) and `page`.
- Both drivers add to the head: `service`, `release`, `watch`, `database`, `executor`, `run` and `runs`,
  `control`, `until`, `kept` (`{url, pid}`), `journal` (the `agent` driver's: the project's journal counted
  after the run), and `expect` (see Expect).
- `modules.json`: `{path, bytes, lines}` of every file under `src/` after the last call, sorted by path.
- `nodes.json`, when the scenario has `nodes` (`agent` driver): per node `{elements, values, locals}`, the read's
  `counts` when it states them (a plain `{node}` read after generated code S1), else the three lists' lengths
  summed over every page; null when the read does not succeed.
- `summary.txt`, also printed: the commit, host and load, a row per call (result, divergence and note,
  bytes), the group table and one line of blocks and bytes per kind. `helm`'s rows set the record beside the replay
  and give each save's times in ms after its last delta (`result`, `serving`, `install`, `report`) and the call's
  rejected journal rows; under them each turn's wall time, journal and failed `/_server` responses, the provider's
  unscripted and mismatched requests, the whole journal, the console errors and the page condition. Last: the
  divergences and where the run stopped, the calls with a note, each `expect` check's pass or failures, and
  a kept service's URL and how to stop it.
- `texts/<id>.txt`: each sent call's text blocks, separated by a `---- block ----` line; `project/`;
  `service.log`. `helm` adds `provider.json` (the replay log: `log`, its request rows with the sampled `cpu`, and
  `holds`), `stream.jsonl` (the page's
  stream rows), `requests.jsonl` (the page's requests; a `client-state` or `render-report` request with its
  body's `kind`, `cursor` and `projectId`), `console.jsonl`, `after-turn-<n>.png` and `pi-agent/` (empty).

### Expect

A fixed set of checks (design 3.6), no expression language: the scenario's `expect` and each `--expect
CHECK[=VALUE]` on the command line (repeatable, added to the scenario's list; a bad name or value is a flag
fault). A check given twice is evaluated once. Each is evaluated over the finished report (`checks.mjs`),
written to `report.json` as `expect: [{check, value, pass, failures}]` and printed under the table; a failed
check makes `run` exit 1.

- `no-diagnostic=CODE`: no replayed result carries CODE. `failures`: the call ids.
- `no-refused-write`: no replayed write (`source_edit`, `application_write`, `apply_patch`) is `refused`,
  answered `stale`, or a tool error (`error`). `failures`: the call ids.
- `no-journal=CODE`: no journal row of the replay carries CODE, and no failed `/_server` answer the page
  received does (a native query writes no journal row, so its refusal shows only there; the `agent` driver
  opens no page and reads the journal alone). `failures`: `{callable, rows}` per callable and
  `{path, responses}` per `/_server` path. A project with no database yet has an empty journal and passes;
  the check refuses before the start for a project whose database is not SQLite (the scenario's
  `start.database` or `--database`), whose journal is not read.
- `rendered=shown`: every saved write that carries render evidence reads `shown`, except one whose evidence
  reads `not-observed` for `no-component` (the saved files declare no component, so no page can show them;
  `render-evidence.ts`). `failures`: the call ids.
- `no-console-error`: the page logged no console error. `failures`: the call ids whose window has one, and
  `{outsideCalls: n}` for those in no call's window.
- `no-divergence`: no call's replay differs from the recording (no row has `differs`, an unsent or unreached
  recorded call included; an `ask_questions` result with other answers than its `answer` differs, `answers`; a
  `note` passes), and Helm showed no stop notice. `failures`: the call ids, and `{notice}` for a notice.
- `no-unscripted`: the provider answered no request as unscripted (a stopped turn's held request is not) and saw no mismatch (the report's
  `provider.unscripted` and `provider.mismatches` are empty). `failures`: `{request, kind, turn?, mismatch?,
  error?}` per request, once each.

The `agent` driver opens no page and has no model provider: it refuses `rendered`, `no-console-error` and
`no-unscripted` before anything starts, naming them. It reads the project's journal after the run, so it takes `no-journal`.

Two runs of one scenario on one tree give equal byte data: `scenario`, `steps`, `bytes`, `modules.json`,
`nodes.json`, and per call `id`, `turn`, `step`, `message`, `tool`, `sent`, `skipped`, `bytes`, `weighted`,
`group` and `blocks`. Times, `host`, `load`, `commit` and `dirty` differ between runs; `texts/` holds ids that
differ. Bytes do not depend on load.

## Result bytes

The UTF-8 bytes of each result the model reads, from the replay of [generated code read
cost](../../docs/plan/archive/generated-code-read-cost.md) (D8, P1): bytes only, no tokenizer. A stage takes its
base and its candidate with the same scenario in one session, in a worktree of its own.

- **Groups.** A call's `group` is the design's §2 source: `source-read`, `guidance`, `node-read` (an
  `application_read {node}` of a declaration), `module-text` (an `application_write` that creates modules),
  `template-search`, `template-read`, `other` (other reads and writes, data calls, Pi's tools, refusals). A call
  without one is counted under its tool's: `source_read` `source-read`, `get_guidance` `guidance`, `template_search`
  `template-search`, `template_read` `template-read`, any other `other`. A group holds its calls' whole results.
- **Weight.** A result read first in model step `message` is read by the `later = steps − message` steps that
  follow (at least 1): once as new input, then cached at a tenth of the price (design §2). Its weighted bytes are
  `bytes × (1 + 0.1 × (later − 1))`, summed in tenths so the totals are exact.
- **`fixedBytes`**, in place of `arguments`: a call the attachment cannot send (a refusal that happened in Pi or
  that today's tree no longer gives). It is counted with these bytes and not sent.
- **References.** A site address carries the project's roster id, and instance keys and row ids are fresh per
  project, so they differ between two runs (their lengths do not, so the bytes repeat). A call that sends a value
  an earlier sent call returned takes it by reference: `{"$result": "<call id>", "pointer": "<JSON pointer>"}`
  anywhere in `arguments` takes the value at that pointer in the named call's `structuredContent`, such as
  `{"$result": "read-home", "pointer": "/elements/0/address"}`; `{"$text": "<call id>", "match": "<regular
  expression>"}` takes capture group 1 of the expression's first match (flags `m` and `u`) in the named call's text
  blocks joined with a newline, such as `{"$text": "read-list", "match": "^(#\\S+) header"}` for a handle a node
  read prints. Declaration ids (`decl:...`), paths and collection names are stable and are written directly.
- **Blocks and kinds.** `blocks` keeps each text block's `bytes`, `kind` and, but for the JSON, its first line
  (`head`), so a write's `*** Add File` blocks can be told from its JSON and update hunks. The kind is read from
  the block's own text: `json` (the result as JSON), `module-add` (a module a write reported as `*** Add File`),
  `module-update` (as `*** Update File`), `module-head` (a module's head line alone, as a previewed module prints,
  and as a created one does once generated code S2 prints `, generated` in place of its text), `source-row` (a
  `source_read` row), `site-list` (a node read's elements, values or locals, or an attachments read's anchors,
  under one base; the head drops the roster id), `other` (such as `template_search`'s template list).

## Compare

```bash
node tools/replay/cli.mjs compare BASE_DIR NEW_DIR
```

Reads each side's `report.json`, `modules.json` and `nodes.json` and prints: each side's commit, driver, host,
load, divergence count and the call it stopped at; per call both sides' result (status, codes, `rendered`), `*`
where they differ, and each side's divergence from the record and note, then the count of differing calls beside each
side's divergences (two runs that diverge alike from the record read so); for each call that saved on both sides,
the save's times in ms, base / new, as the run table measures them: `stream` from the call's item start
(`sentAt`) to its last delta, `result`, `serving`, `install` and `report` after its last delta; each turn's
journal in the turn and after it, on both sides; each call's bytes with the change, each group's bytes and
weighted bytes, the totals; each module under `src/` whose bytes differ or that one side lacks;
each node count that differs (a failed read prints as such). It refuses two outputs whose `scenario`,
`scenarioDigest` or `steps` differ, or whose `driver` differs, and notes when one streamed and the other did not
and when a side is a control run.

## Adding a measuring scenario

Add a JSON file under `scenarios/`; no code changes. Name every file by path and every declaration by its `decl:`
id, take addresses and instance ids by reference, put a call that cannot be sent in as `fixedBytes`, and give each
sent call the `recorded` it must answer, so a call that stops succeeding shows as a divergence. Run it twice and
check with `node tools/replay/cli.mjs compare` that the two runs' bytes agree before using it as a base.

## Measuring scenarios

The first four files under `scenarios/` are hand-written measurement inputs, committed (D6), converted from the
`result-bytes` tool's call lists: a model step is a message, each turn ends with a message that calls nothing,
and each sent call records the `status` and `codes` it answers on today's tree (a `saved` write, a `read`, a
`served` guidance read; the `data` guidance miss a `refused` `KST_GUIDANCE_TOPIC_NOT_FOUND`), so a call that stops succeeding is a
divergence.

- `task-tracker.json`: the run design §2 measured, reconstructed below.
- `element-placement.json`: the TaskArea recipe, the list page read plain and then with `elements: true`, and
  one write that places a CountCard after the page's `header`, its parent and sibling taken from that read.
- `crud-two-collections.json`: a CRUD `projects` assembly, then the LinkedRecords recipe whose `tasks` link to
  it, with `targetDetail` the projects record page's part, so a RelatedRecordList is generated into
  `src/routes/projects/[id].tsx`.
- `charts.json`: an `expenses` collection with a date field, then a CollectionChart by month and a DataSource
  whose view is a RowsChart by week. The collection is its own write: created in the same save, the DataSource
  module's `sort` cast refuses KST_TYPE_ERROR (the cast BUGS #1403 names).

The prompts of the last three are written for the file; only the `helm` driver sends them.

Two more are extracted from recorded CRM runs (2026-11-22, projects `karst-20261122t104349z-01f6fb` and
`karst-20261122t185101z-5598db`), with `listContacts` and `listDeals` rewritten to `GET(async () => { "use server"; ... })`
because the recorded form now refuses KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION (the rule landed after the runs):
`crm-dashboard.json` and `crm-sample-data.json`. Each replays the same bytes twice with the `agent` driver and the
interpreted executor; under `--executor esm` the service dies after the first save prepares (BUGS #1600). In
`crm-sample-data.json`, `t1.s37`'s `deals` take each `contactId` from `t1.s36`'s created `ids` by `$text`
reference: the recorded ids are minted per project, so sent unchanged they name no contact and the create refuses
KST_REFERENCE_CONSTRAINT_VIOLATED.

Two hand-written scenarios replay calls that wait for the person, each answered from its `answer` by the
`helm` driver's Helm (stage 6): `ask-questions.json` asks one `ask_questions` question on the empty starter and
answers Blue; `row-confirm.json` creates a CRUD `projects` assembly, adds two rows, and confirms the
`data_remove` of one (`answer: {confirm: true}`). Run each with the `helm` driver.

### The task-tracker scenario is reconstructed

`scenarios/task-tracker.json` stands for the 2026-11-20 Helm run of
[the design's §1](../../docs/design/archive/generated-code-read-cost.md) (project `karst-20261120t092734z-0b432c`; turns
"build a simple task tracker app", "add some sample data", "add kanban board"; 35 calls, 30 steps). That run's
transcript is not in this repository or on the machine that built this tool, so the call list is rebuilt from
the records: the design's §1 trace and §2 table, the trace of
[task tracker run fixes](../../docs/plan/archive/task-tracker-run-fixes.md) §1, the
[list composites](../../docs/design/archive/list-composites.md) trace, and the recipe write that `tools/generated-bytes.mjs`
held verbatim (`write-recipe` here).

Kept from the records: the counts per source (3 `source_read` with 5, 4 and 2 rows; 9 `get_guidance`; 3
`application_read`, one of them the list page's declaration; 3 `application_write`, 2 of them creating modules; 1
`template_search`; 4 `template_read`; 6 `update_plan` and 1 `load_tools`; 3 refusals; 2 data calls), the turn order,
the recipe write, the kanban placed last in the list page through a `{kind: "component"}` parent with three colour
entries, the kanban read with the list page's first 65 lines, and the `data` guidance miss "Collections and
durable operations".

Today's tree, not the run's: the list page is `src/routes/tasks/index.tsx` and there is no overview page (run fixes
S5a), so the reads name today's files.

Chosen, because the records do not say:

- Steps. Turn 1 is steps 1-16, turn 2 17-21, turn 3 22-30; the last step of each turn calls nothing, and 8 calls
  share a step with another. The design's §2 records tokens and weighted shares, so steps are placed to match
  them, with its 110,545 weighted tokens as the whole: `template_search` at step 2 gives 8.01 % (recorded 8.0 %);
  the list page's node read at 24 gives 11.38 % (11.4 %); the three `source_read` calls, at 11, 14 and 27 with
  §1's 8,176, 4,437 and 2,620 tokens, give 33.59 % (33.6 %). The design records no per-call tokens for the other
  groups, so today's bytes stand in for the split: the two creating writes at 8 and 26 give 10.58 % (10.5 %), the
  nine guidance reads 28.30 % (28.3 %). The four template reads give 4.11 % (4.8 %): with the two `RecordKanban`
  reads in turn 3, 4.12 % is the most this split allows. The rest follow the trace's order.
- Guidance, in order: `templates` and `design` (step 1), `application` "Recipes and contributions" and `solid`
  "What changed from 1.x (the AI footgun list)" (5), `design` again (6), `gaps-and-restrictions` (7), `templates`
  again (10), the `data` miss (17, recorded `refused` with `codes: ["KST_GUIDANCE_TOPIC_NOT_FOUND"]`), `data` "starting data" (18). The design counts
  two repeated reads, 22.7 % of the guidance tokens; the two repeats here are 22.8 % of the guidance bytes.
- Catalog reads: the `TaskArea` recipe, then with the run's parameters; `RecordKanban`, then with `collection` and
  `statusField`.
- The first `source_read` reads the list page, the record page, the home page, `src/app.tsx` and the collection
  module `src/server/tasks/tasks.ts`, which takes the overview page's row. The second reads the list page from line
  40 (the run's page was 232 lines and was read again from line 120; today's is 103), the record page, the home
  page and the app shell.
- "Edits only the starter's home page" is the third `application_write`, which creates no module: a
  `jsx.content.set` and a `jsx.property.set` on the home page's `<main>`, whose address `read-home`, the first
  `application_read`, gives. The third `application_read` is the overview at step 28, after the kanban read: turn
  3 needs a call on each step from 22 to 29.
- Data: `data_count`, then `data_create` of five tasks.
- The refusals: the kanban write with a `decl:` parent (KST_SOURCE_REQUEST_INVALID, run fixes §1.3), the attachments read with hooks
  off (KST_ATTACHMENT_HOOKS_OFF, §1.4), and a data call before `load_tools` loaded its group. The design gives these, the plan
  calls and `load_tools` only as part of one token total ("everything else", 1,548 tokens), so each
  `fixedBytes` is the text today's code prints for it instead: `update_plan` 26 (`Plan updated: N of M done.`,
  `planResultTextV1`), `load_tools` 177 (its `loaded` JSON for group `data`), the not-found answer 140
  (`withGroupNamedNotFound`), the write refusal 344 (Pi's KST_SOURCE_REQUEST_INVALID body for `operations[0].placement.parent must
  be of type object`), the attachments refusal 495 (KST_ATTACHMENT_HOOKS_OFF's hooks-off body). Together 1,312 bytes.

## Limits

- Row ids a data tool's `where` or `data` copies from an earlier result are minted per project too, but cannot be
  told from authored values, so `unreplayable` does not report them. Under `helm` the recorded ids are written
  (`result.ids`); under the `agent` driver a scenario that copies one diverges until the call takes it by `$text`
  reference.
- A minted value that an earlier result printed only in a text block after its JSON line (an element list's
  `rosterId:modulePath` head), or only in an argument, gets no `translate`, nor does a text holding two distinct
  roster ids: extract warns, and the call stays unreplayable.
- Translation is positional: `at` points into the replay's own result. A result that lists its values in another
  order gives the call another valid id at that place, and no divergence shows it: divergence compares results,
  never arguments.
- Binary assets of the first revision are not read; a scenario's `start.files` are text.
- The activity log has whole seconds, so `serving` and `updated` are good to a second.
- A project with no `agent-turn: finished` line in its log is read in this host's zone; on another host's log the
  delivery columns can then be off by the zones' difference.
- The journal after the last turn runs to the journal's end, so it also counts rows a later service start wrote.
- A `steer` replays as an ordinary turn after the previous one ends, not in the middle of it. The scenario format
  has no field for it.
- Who asked is told by the page, which the agent and the person share: a server call the page starts while an
  `app_act` or `app_observe` runs on it is the agent's, from the run's start to its end. So the person's click
  during an agent's action is labeled `agent` and not replayed, and a write the agent's action set off that starts
  after the run ended (a debounced save) is labeled `person` and runs twice in a replay: once from the replayed
  action, once as an `app` entry.
- The person's clicks and navigation are not replayed, so an `app_act` or `app_observe` they ended in the recording
  (`ended:interrupted-by-user`, `ended:document-replaced`) runs to its end in the replay: a note, not a divergence;
  a step that did not run in the recording and runs in the replay with an outcome other than `ok` differs on its
  `step-<n>:` code. A step the recording refused is not run under `helm` (Photo, row and act calls), so what the
  agent learned from that failure (a covered target, a menu entry renamed) is not checked against today's page.
- The person's tab state (an open menu or dialog, scroll, window size) is not recorded. When it changed the page
  between two agent calls in the recording, the replay's page differs: a menu the recording's tab closed stays open,
  and the agent's next step can miss its target (`step-invalid`), a divergence. The CRM run's `t7.s29` stops there.
