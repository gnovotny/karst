#!/usr/bin/env node
/**
 * Live warm-edit work harness (shares `live-common.mjs` with `interpreter-edit.mjs`).
 *
 *   node tools/work-counters/live-edit.mjs --output NEW_DIR [--pages 32] [--delivery ssr|csr]
 *     [--edits server,island,client,page] [--runs 3] [--cpu-profile 1] [--allocation-profile 1]
 *     [--service-flags "FLAGS"] [--executor esm|interpreter|split] [--memory-every K]
 *     [--snapshot-at N[,M...]] [--edit-gap-ms 300] [--final-idle-ms 0]
 *     [--effects-analysis on|off] [--arrows ROOTSxDEPTH] [--service source|release]
 *     [--source-mode folder|history] [--reopen DIR [--crud-start N]] [--database pglite|sqlite] [--stream [--stream-chunk-bytes 4 | --stream-chunks N]
 *     [--stream-interval-ms 18] [--stream-split] [--stream-metadata] [--last-at MS]]
 *
 * `--source-mode history` (default `folder`) measures a history-sourced project, the default
 * source mode: `authoring.nativeFilesystem` is absent, the sources open from `.karst/opening.json`
 * and no `src/` exists. Each edit is then the `source_edit` call a terminal agent makes (control
 * `attach-agent` once after the opening, then MCP `tools/call` on `agent.sock`), one `replace` of
 * the changed lines per file, instead of a file write the folder watcher captures. `editAtMs` is
 * when the call is sent; `editToReturnedMs` when its reply arrives. A save replies only after its
 * revision is committed and served (`project-source-target.ts` `save`): its delivery starts after
 * the commit. The agent path has no `edit-stage` marks before delivery; its
 * `project-service.source-target.*` spans (lower, prepare, save, state writes) are in each
 * sample's service row. History mode takes no `--routing`. In history mode the service also marks
 * each `project-service.source-target.{prepare,prepare-batch,lower,save}` span on its timeline
 * (`KARST_WORK_SPAN_MARKS`, `preload.mjs`).
 *
 * `--stream` (history mode only) sends each edit's call as a model client streams it through the
 * Pi bridge (`packages/cli/src/project/pi-mcp-extension.ts`, `message_update`): a
 * `notifications/karst/source-preview` `start`, the argument JSON text as `delta` events,
 * `arguments-end`, then the `tools/call` under the same invocation id and attachment key, and
 * `settled` once it returns. The service decodes the deltas as partial JSON and prepares each new
 * prefix early (`project-service/src/source-target-previews.ts`); a one-file `source_edit` yields a
 * prefix when its file entry closes and again when the arguments close. The text is cut into one
 * delta per `--stream-chunk-bytes` bytes (default 4) or into `--stream-chunks N`, sent
 * `--stream-interval-ms` apart (default 18). `--stream-split` sends the arguments' closing `}` as a
 * delta of its own, so the `files[]` entry (or `operations[]`, or the metadata) and the arguments
 * close in different deltas, as when a model's tokens split `}]` from `}`. `--stream-metadata` adds
 * `metadata: { title }` after the entries of every streamed call (#1435's Wm). `--last-at MS` holds
 * the last entry of a `crud` or `files*` call (its `operations[]` or `files[]`) and sends it whole,
 * with the rest of the text (or up to the metadata, which streams after it), at MS after the stream
 * starts, or at its turn if the deltas before it run later (`held.sentAfterStartMs`): #1435's Wh
 * (MS while the two-entry prefix prepares) and Wi (MS after it is delivered) for `crud`, Wh-f and
 * Wi-f for `files`, Wr (MS while the refusing first candidate prepares) for `files-forward`, Wc (MS
 * while the refusing projection prepares) for `files-checker`, Wl (MS while the refusing middle
 * step prepares: A8's not-clean wait) for `files-late-refuse`. A forced cut adds a delta to
 * `--stream-chunks N`. The defaults are the live Pi run of 2026-11-12 (`gpt-6-luna`, 25 streamed
 * calls, receipts/application-write-previews-live-2026-11-12.md): 3.2-4.9 bytes and 16-23 ms per
 * delta, about 200 bytes/s. `editAtMs` is then the final call's send, so
 * `editToServingMs`, `editToReturnedMs`, `editToVisibleMs` (negative when a preview painted the text
 * first) and every mark's `afterEditMs` count from it, as unstreamed; the window (process work,
 * marks, browser work) opens at the stream's start. `sample.stream` adds the delta times
 * (`deltaAfterStartMs`), `finalCallAfterStartMs`, `streamStartToServingMs`, `-ToReturnedMs`,
 * `-ToVisibleMs`, each preview publication's time, `visibleBy` (`preview` when the page's last
 * `browser.preview-applied` mark in the window lands at or before the visible time with no
 * `browser.revision-applied` after it, else `release`; null when no text shows the edit),
 * `publishToVisibleMs` (the visible time less the last preview publication before it; null when
 * none), the window's preview counters and
 * `preparations`: each preparation in start order (the save's is the last before its `save` span
 * unless it adopted; earlier ones are prefixes'), the candidates the call decoded, the adoption
 * counters, the last prefix's duration and how long it ran past the final call, the save's wait
 * and its own preparation, `repeated` (the save prepared again after a prefix did: BACKLOG
 * #1435), and `arrival`: when the service first read the call and the stage spans of the
 * preparation running then. `saveArrival` names what the save found running and the step that
 * ran then (`step`, `stepWaitMs`, `notCleanWaitMs`).
 *
 * `crud` (history mode) is an `application_write` of three entries, the shape
 * #1435 measured: a CRUD assembly of a new collection `crud<r>`, a `RecordList` of it in `Page0`,
 * and a `title` property on `#title0` (W changed its h1 text). It waits for the list's empty text. A
 * one-entry write previews nothing (the write routes it), so the plain
 * edits are never sent as `application_write`. The generated sources do not model its writes, so
 * only `client` and `server` edits, whose files it leaves alone, may follow it in `--edits`:
 * `--edits crud,client` makes client-only edits on the page that shows the lists the CRUD edits
 * placed.
 *
 * `files`, `files-forward`, `files-checker` and `files-late-refuse` (history mode, `--delivery csr`, `--executor interpreter` or `split`:
 * a projection runs only for a module the client interprets) are multi-file `source_edit` calls.
 * With any selected, `/p0` renders `Badge<n>` from `src/badge<n>.tsx` and an `#subtitle0`
 * heading. Run n (counted over the four kinds) writes `src/badge<n>.tsx` whole, so it projects while it
 * streams. `files` is `[write badge<n>, replace page0's import, replace its render and subtitle]`:
 * two replaces of one path. `files-forward` is `[replace page0's import, render and subtitle, write
 * badge<n>]`, whose first candidate refuses (the import names a missing module). `files-checker`
 * is `files` with `Badge<n>` rendering a `label` helper declared below it, so a projection of the
 * badge without the helper refuses at the checker (TS2304). `files-late-refuse` is `[write
 * badge<n>, replace page0's import and render, remove a type]`: the middle step, derived from the
 * badge's tip, adds a slow type-only error (`LATE_REFUSAL`): its checker, out of process, refuses
 * hundreds of ms after the stages that block the event loop, so a save sent then arrives while it
 * runs. Each waits for `#badge0`'s new text.
 *
 * `--service release` (default `source`) runs the service from a packed local release of HEAD
 * instead of `tools/karst-source.mjs`, which loads the service's TypeScript through `tsx` and keeps
 * `tsx`'s transform cache and the sources in its heap. Use it for memory and GC questions. It builds
 * HEAD with `buildLocalRelease` (cached per commit; the first build takes minutes), installs the
 * archive into `.karst/performance-work/release-prefix/<version>` (reused; never the global npm
 * prefix) and starts `dist/bin.js`. It measures the committed tree only, not uncommitted changes.
 * A new release's first run would follow its build and prefix install and compile the prefix's
 * modules without a compile cache (keyed by path; no `karst create` warms the prefix), which later
 * runs do not (`release-warm-up.mjs`). Before the counted run the tool therefore makes one
 * uncounted warm-up run of the same settings (`--runs 0`, no profiles, a fresh project) into
 * `<output>/warmup` and prints a `live-edit: warm-up` line; a marker in the prefix records the
 * boot, Node, `NODE_COMPILE_CACHE` and arguments it warmed under, and a run warms up again when one
 * of them is new. `--no-warmup` skips it. The warm-up starts a service of its own first, so a CPU
 * watcher that takes the first `start --port` process measures the warm-up: read
 * `report.serviceCpuS` instead.
 *
 * `--reopen DIR` (`crud`, `server` and `client` edits) starts the service on the project of an
 * earlier run (`<output>/project`) instead of generating one, and edits that project in place (not a
 * copy: its database directory is bound to its path). `--crud-start N` numbers its first collection `crud<N+1>`, after the N an earlier run added.
 * Only `crud` continues from earlier edits: `server` and `client` edits rebuild their old text from
 * an unedited model, so they work only on a project those kinds never edited (else KST_REPLACEMENT_MATCH_COUNT_MISMATCH). With
 * `--memory-every`, a reopened run's heap after its first edit is a cold service's at that project
 * size, against which the earlier run's last sample shows what the edits retained beyond the
 * project's own growth.
 *
 * `--probe-serving 1` (history mode) measures how long requests wait while an edit is in flight.
 * The driver records the page's own requests (headers and bodies), clicks `#button0` once, and
 * after the warm-up edit picks the serving set from them (`probeSet`): the `/p0` document, the UI
 * revision record (`/assets/client-revision.json`), a published client data file, a `/_server` GET
 * and POST, Helm's conversation list and the feed snapshot. A Worker thread (`serving-prober.mjs`)
 * sends one of them every 10 ms (`--probe-every-ms`), round-robin and open loop, from
 * `--probe-idle-ms` (default 5,000) of idle before the first warm edit to as much idle after the
 * last; requests carry the page's newest release headers. `report.probe` holds the set, each
 * probe's first answer (`check`) and `summary`: per kind, p50, p95 and max of the wait (send to
 * last byte, `probe.ndjson`) in the edits' flights (stream start to the last of serving, reply,
 * visible text and browser outcome) and in the idle stretches, and the same of the service threads'
 * event-loop delay (`KARST_WORK_EVENT_LOOP`, `preload.mjs`). `--program 1` mounts the durable
 * program `tool` in the shell (`interpreter-workloads.mjs`' fixture, created through the agent
 * before the browser opens) and probes the program's author requests every 20 ms: program `open`,
 * `styles`, `status`, `call`, `update`, `stream` and a `/m/` library module. Every sample also
 * records `flight`, and `report.serviceResident` the service's resident size and thread count after
 * the first load and after each edit (no collection).
 *
 * `--helm-resources-poll 1` has the page read Helm's Resources route (`/__karst/project/resources`)
 * every 2 s with its client id from the first load to the end of the edits, as Helm's footer and
 * Resources tab do while Helm is open: the resource monitor's cost arm on Node.
 * `report.helmResourcesPoll` counts the reads and the 200s.
 * Every run records `report.serviceTreeCpuS`: utime + stime, in s, of the service process and its
 * descendants (host children, checker; an exited child's through its parent's cutime and cstime)
 * from the first load's end to the last edit's end, and `report.serviceCpuS`, the same from the
 * service's spawn to the last edit's end.
 *
 * `--boundary-timing 1` asks the boundary channel for its clone timing (`KARST_WORK_MEASURE`): one
 * `boundary.clone` mark per message (kind, bytes, serialize and deserialize ms) on the sending
 * thread. It doubles each message's clone work, so such a run is not latency evidence.
 *
 * `--database` writes `data.database.kind` (default `pglite`).
 *
 * `--effects-analysis` writes `admission.effectsAnalysis`; absent leaves the project setting's default.
 * `--arrows 40x2` adds `src/arrows.ts`, a `"use server"` module of ROOTS exports each calling its own
 * chain of DEPTH `const` arrows, called from a client button in the shell (not with `--routing`).
 *
 * `--executor` writes `execution.defaultExecutor`: `"esm"` (default), `"interpreter"`, or the
 * per-host split `{ client: "interpreter", server: "esm" }`; the last two need `--delivery csr`.
 *
 * Generates a `5 × pages + 1` module Router project, serves it from checkout source
 * (`tools/karst-source.mjs start`) with every Node process and worker observed by
 * `preload.mjs`, opens it in system Chrome with the same sink injected, then applies each edit kind
 * `runs + 1` times (the first is a warm-up). Per edit it records edit-to-serving (the service's
 * `serving` milestone for the next head), edit-to-visible (the browser observing the edited text),
 * edit-to-applied (the browser's `browser.revision-applied` mark), browser timeline marks and the
 * work counters of every process inside the edit window. `--cpu-profile 1` also writes a V8 CPU
 * profile per Node process and thread under `cpu/` (a separate profiled run: it slows every edit).
 * Under `--service source` the source runtime is built (unprofiled) or reused before the service
 * starts, so a stale runtime's build never enters the opening timer. If the service builds it
 * anyway (the checkout changed meanwhile), the report sets `openingIncludesRuntimeBuild`.
 * `--request-log 1` records each page request in the edit window as `sample.requests` (method, path,
 * start and finish from the edit, failure), from Playwright's request events.
 * Every sample reports `sample.serverReads`: its `/_server` reads by the trigger the page counted,
 * with the host's binding fences (`serverReads`); the edit's line prints them.
 * Every sample reports `sample.browser.renderer`: the page's `Performance.getMetrics` deltas over the
 * window (script, style recalculation, layout and task ms; DOM nodes and listeners at its end).
 * `--browser-profile 1` profiles the page per edit: a V8 CPU profile sampled every 100 µs
 * (`cpu/browser-<id>.cpuprofile`) and a `devtools.timeline` trace (`cpu/browser-<id>.trace.json`)
 * that holds every sink mark and the visible time as `blink.user_timing` marks (`w01:<name>`), so
 * `browser-window.mjs` can cut both to the interval between two marks. Not latency evidence.
 * `--allocation-profile 1` samples each edit's JS allocations in each service thread (`main`, and
 * `karst-authoring` in `worker` boundary mode), including collected objects, under
 * `work/allocation-*-stop.<thread>.json`. It excludes external buffer storage.
 * `KARST_WORK_ALLOCATION_KEEP=survivors` keeps only what reached the old generation, `retained` only
 * what outlives the window (`allocation-preload.mjs`). The service runs the
 * caller's `KARST_BOUNDARY_MODE`, else its default (`worker`), recorded as `report.boundaryMode`.
 * `--memory-every K` forces GC and samples retained memory in every Node process after every `K`th
 * edit (counted across all kinds, warm-ups included), reported as `report.memorySamples`: per
 * process role and pid, the main thread's heap, external, arrayBuffers and rss, and per Worker
 * thread id its own heap figures. The host child's module-executor Workers are found by tracking
 * the Workers the process starts (`KARST_WORK_TRACK_WORKERS`); a live Worker that does not answer
 * within 15 s is reported as `{ threadId, missing: true }`. A recycled Worker has a new thread id,
 * so growth per edit and the drop at a recycle read off the series. The forced collections perturb
 * the next edit, so a memory run is not latency evidence (`report.latencyEvidence: false`): run
 * latency separately without this flag.
 * `--snapshot-at N,M` writes a V8 heap snapshot of each service thread, one after the other, after
 * edits N and M (counted like `--memory-every`), after two forced collections, to
 * `work/eN.<thread>.heapsnapshot`. The edit loop waits for each; a large heap takes minutes, so it
 * is not latency evidence either.
 * `--edit-gap-ms N` waits N ms before each edit (default 300): above the service's idle period
 * (`SERVICE_IDLE_MS`) every edit is a first edit after idle. `--final-idle-ms N` holds the service
 * idle for N ms after the last edit, before the retained-memory sample.
 * `--service-flags` reaches only the service process; `LIVE_EDIT_EXTRA_NODE_OPTIONS` is appended to
 * the `NODE_OPTIONS` every process inherits (`LIVE_EDIT_SERVICE_LD_PRELOAD` sets `LD_PRELOAD` for the
 * service and its children only), e.g. a preload that profiles the host child, whose
 * `--cpu-prof` output is lost because the run ends by killing it.
 * `LIVE_EDIT_SPAN_MARKS=<regex>` replaces the history mode's span timeline selection
 * (`KARST_WORK_SPAN_MARKS`) in every process: `.` marks every span with its start and length, so a
 * report can place each span of an edit on one clock (the source-target `preparations` still read
 * their own spans from it). A history-mode regex must keep matching those spans.
 *
 * Edit kinds (default list: ssr `server,island,client,page`, csr `server,client,page`):
 *   `server`  the query edit: the `load0` body in `src/ops0.ts` (a `GET(...)` server function) that `/p0` renders;
 *   `island`  the server-only helper of `/p0`'s server-owned heading, leaving its client modules
 *             unchanged (SSR only);
 *   `helper`  the same file (`src/format0.ts`) under CSR, where it is a client helper with no
 *             server or Router call: an edit ESM's server criteria skip (CSR only);
 *   `client`  the text of the `/p0` client island (`src/button0.tsx`);
 *   `page`    a text node of the server-owned page (`src/page0.tsx`, `#note0`), leaving the island
 *             module and every server module unchanged;
 *   `action`  the `save0` body in `src/ops0.ts`, the server function behind `/p0`'s island action
 *             (`act0`, called by `button0`), plus the `#note0` page text as the visible marker;
 *   `spare`   the control for `action`: the body of `spare0`, a `"use server"` function nothing
 *             calls, plus the `#note0` text. A new server image that changes no query or action
 *             identity. `spare0` is generated only when `--edits` names `spare`.
 *   `arrows`  the last arrow of root 0's chain in `src/arrows.ts` (needs `--arrows`); no DOM text
 *             shows it, so the sample waits for the `serving` milestone only.
 *   `export-add`, `export-remove`  add an unused `extra<n>` export to `src/shared.ts`, whose
 *             `sharedLabel` the shell (`src/app.tsx`) and every page import, or remove the last
 *             one added (name `export-add` first); the sample waits for `serving` only.
 * `action` and `spare` run under both deliveries: under CSR the page text is a client module edit.
 *
 * Per sample it also records `hashedBytes` (bytes fed to content hashes, summed over every process
 * and the browser; see `hashed-bytes.mjs`). After the last edit it forces GC in every observed Node
 * process (`preload.mjs` heap request) and in the browser, reported as `report.retainedMemory`.
 *
 * `--routing files|explicit` generates instead a routed project
 * with `routing: { directory: "src/routes", pages }`: the same per-page modules, the pages under
 * sections of ten (`/s<j>/p<i>`, root shell and section layouts), a filtered `/s0/item/:id` page,
 * `--api K` mixed page/POST files and `K` plain GET/POST HTTP files (default `ceil(pages / 10)`),
 * each POST writing one row. `files` makes each page a route file; `explicit` keeps the pages in
 * `src/pages` under a `createRouter` table, a mixed file's POST in its own route file. It opens
 * `/s0/p0`. Extra edit kinds (default list: `page,route,filter,handler,handler-helper,add-page,add-api`):
 *   `route`           `/s0/p0`'s route config (`info`): its page file, or the `createRouter` table;
 *   `filter`          the match-filter helper `src/filters.ts` admits a new `/s0/item/:id` value;
 *   `handler`         the GET body of `src/routes/api/h0.ts`;
 *   `handler-helper`  `src/http-helper.ts`, which only the handlers import;
 *   `add-page`        a new page `/s0/added<r>` (explicit: its module plus the tree entry);
 *   `add-api`         a new GET file `src/routes/api/added<r>.ts`.
 * Edits without a DOM text wait for an HTTP probe of the project URL instead (a page probe needs
 * SSR) and do not wait for a browser revision. `report.firstLoad` records the opening document's
 * CDP network bytes and `Performance.getMetrics` script and task time; each sample's `routeWork`
 * sums the route, compile, type-check and publication counters over every process.
 * `report.firstLoad.browserWork` holds the browser sink's counters and spans once the opening
 * document settles: the client's boot work.
 * `--generate-only 1` writes the project and exits.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, readdirSync, readFileSync } from "node:fs";
import { appendFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BROWSER_INIT,
  HERE,
  REPOSITORY,
  SOURCE_CLI,
  attachAgent,
  chromium,
  inspect,
  milestone,
  now,
  pause,
  readWork,
  reservePort,
  roleOf,
  snapshotAt as workSnapshotAt,
  windowWork,
} from "./live-common.mjs";
import { hashedBytes } from "./hashed-bytes.mjs";
import { probeSummary, startServingProber } from "./serving-prober.mjs";
import { serviceThreadsOf } from "./service-thread.mjs";
import { createBrowserLifetimeProbe } from "./interpreter-lifetime.mjs";
import { PROGRAM_ROOT, programApplicationFiles, programFiles } from "./interpreter-workloads.mjs";
import { workDelta } from "./sink.mjs";
import { warmUpArguments, warmUpState, warmedUnder } from "./release-warm-up.mjs";

/** Options that may stand alone (`--stream`), meaning `1`. */
const FLAGS = new Set(["--stream", "--stream-split", "--stream-metadata", "--no-warmup"]);

function options(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length;) {
    const value = argv[index + 1];
    if (FLAGS.has(argv[index]) && (value === undefined || value.startsWith("--"))) {
      values.set(argv[index], "1");
      index += 1;
    } else {
      values.set(argv[index], value);
      index += 2;
    }
  }
  const output = values.get("--output");
  if (output === undefined) throw new Error("--output NEW_DIR is required");
  const delivery = values.get("--delivery") ?? "ssr";
  if (delivery !== "ssr" && delivery !== "csr") throw new Error("--delivery is ssr or csr");
  const routing = values.get("--routing");
  if (routing !== undefined && routing !== "files" && routing !== "explicit")
    throw new Error("--routing is files or explicit");
  const edits = (
    values.get("--edits") ??
    (routing !== undefined
      ? ["page", ...ROUTED_EDIT_KINDS].join(",")
      : delivery === "ssr"
        ? "server,island,client,page"
        : "server,client,page")
  ).split(",");
  for (const edit of edits) {
    if (
      ![
        "server",
        "island",
        "helper",
        "client",
        "page",
        "action",
        "spare",
        "arrows",
        "crud",
        ...FILES_EDIT_KINDS,
        ...(routing === undefined ? EXPORT_EDIT_KINDS : ROUTED_EDIT_KINDS),
      ].includes(edit)
    ) {
      throw new Error(
        `unknown edit ${edit}${routing === undefined && ROUTED_EDIT_KINDS.includes(edit) ? " (needs --routing)" : ""}`,
      );
    }
    if (edit === "island" && delivery !== "ssr")
      throw new Error("island edits need --delivery ssr");
    if (edit === "helper" && (delivery !== "csr" || routing !== undefined))
      throw new Error("helper edits need --delivery csr and no --routing");
  }
  if (
    edits.includes("export-remove") &&
    edits.indexOf("export-add") > edits.indexOf("export-remove")
  )
    throw new Error("export-remove removes what export-add added: name export-add first");
  const executor = values.get("--executor") ?? "esm";
  if (!["esm", "interpreter", "split"].includes(executor))
    throw new Error("--executor is esm, interpreter or split");
  // A relaxed mixed route file is refused (KST_HTTP_HANDLER_PROFILE_UNSUPPORTED `interpreted-page`).
  if (routing !== undefined && executor !== "esm")
    throw new Error("--routing needs --executor esm");
  // Interpreted SSR is deferred: an SSR-rendered module must be ESM on both hosts (KST_EXECUTION_PROFILE_UNSUPPORTED).
  if (delivery === "ssr" && executor !== "esm")
    throw new Error(`--executor ${executor} needs --delivery csr`);
  const memoryEvery = values.get("--memory-every");
  const memoryEveryValue = Number(memoryEvery);
  if (
    memoryEvery !== undefined &&
    !(Number.isSafeInteger(memoryEveryValue) && memoryEveryValue > 0)
  )
    throw new Error("--memory-every is a positive integer");
  const snapshotAt = (values.get("--snapshot-at") ?? "")
    .split(",")
    .filter((edit) => edit !== "")
    .map(Number);
  if (!snapshotAt.every((edit) => Number.isSafeInteger(edit) && edit > 0))
    throw new Error("--snapshot-at is a comma-separated list of positive integers");
  const editGapMs = Number(values.get("--edit-gap-ms") ?? "300");
  const finalIdleMs = Number(values.get("--final-idle-ms") ?? "0");
  if (
    !Number.isSafeInteger(editGapMs) ||
    editGapMs < 0 ||
    !Number.isSafeInteger(finalIdleMs) ||
    finalIdleMs < 0
  )
    throw new Error("--edit-gap-ms and --final-idle-ms are non-negative integers");
  const effectsAnalysis = values.get("--effects-analysis");
  if (effectsAnalysis !== undefined && effectsAnalysis !== "on" && effectsAnalysis !== "off")
    throw new Error("--effects-analysis is on or off");
  const arrowsValue = values.get("--arrows");
  const arrowsMatch = arrowsValue === undefined ? undefined : /^(\d+)x(\d+)$/u.exec(arrowsValue);
  if (
    arrowsValue !== undefined &&
    (arrowsMatch === null || Number(arrowsMatch[1]) < 1 || Number(arrowsMatch[2]) < 1)
  )
    throw new Error("--arrows is ROOTSxDEPTH, e.g. 40x2");
  if (arrowsValue !== undefined && routing !== undefined)
    throw new Error("--arrows needs no --routing");
  if (edits.includes("arrows") && arrowsValue === undefined)
    throw new Error("arrows edits need --arrows");
  const service = values.get("--service") ?? "source";
  if (service !== "source" && service !== "release")
    throw new Error("--service is source or release");
  const releaseCommit = values.get("--release-commit");
  if (releaseCommit !== undefined && service !== "release")
    throw new Error("--release-commit needs --service release");
  const warmUp = values.get("--no-warmup") !== "1";
  if (!warmUp && service !== "release") throw new Error("--no-warmup needs --service release");
  const sourceMode = values.get("--source-mode") ?? "folder";
  if (sourceMode !== "folder" && sourceMode !== "history")
    throw new Error("--source-mode is folder or history");
  if (sourceMode === "history" && routing !== undefined)
    throw new Error("--source-mode history needs no --routing");
  // A projection runs only for a module the client interprets.
  if (
    edits.some((edit) => FILES_EDIT_KINDS.includes(edit)) &&
    (sourceMode !== "history" || delivery !== "csr" || executor === "esm")
  )
    throw new Error(
      "files edits need --source-mode history, --delivery csr and --executor interpreter or split",
    );
  // A `crud` edit is an `application_write` the generated sources do not model: only edits of
  // files it leaves alone follow it.
  if (
    edits.includes("crud") &&
    (sourceMode !== "history" ||
      edits
        .slice(edits.lastIndexOf("crud") + 1)
        .some((edit) => edit !== "client" && edit !== "server"))
  )
    throw new Error(
      "crud edits need --source-mode history, and only client or server edits may follow them",
    );
  const stream = values.get("--stream") === "1";
  if (stream && sourceMode !== "history") throw new Error("--stream needs --source-mode history");
  const streamChunks = values.get("--stream-chunks");
  const streamChunkBytes = Number(values.get("--stream-chunk-bytes") ?? "4");
  const streamIntervalMs = Number(values.get("--stream-interval-ms") ?? "18");
  if (
    (streamChunks !== undefined &&
      !(Number.isSafeInteger(Number(streamChunks)) && Number(streamChunks) > 0)) ||
    !(Number.isSafeInteger(streamChunkBytes) && streamChunkBytes > 0) ||
    !(Number.isFinite(streamIntervalMs) && streamIntervalMs >= 0)
  )
    throw new Error(
      "--stream-chunks and --stream-chunk-bytes are positive integers; --stream-interval-ms is a non-negative number",
    );
  if (streamChunks !== undefined && values.has("--stream-chunk-bytes"))
    throw new Error("--stream-chunks and --stream-chunk-bytes exclude each other");
  const streamSplit = values.get("--stream-split") === "1";
  const streamMetadata = values.get("--stream-metadata") === "1";
  const lastAt = values.get("--last-at");
  if ((streamSplit || streamMetadata || lastAt !== undefined) && !stream)
    throw new Error("--stream-split, --stream-metadata and --last-at need --stream");
  if (
    lastAt !== undefined &&
    (!edits.some((edit) => LAST_AT_KINDS.has(edit)) ||
      !(Number.isSafeInteger(Number(lastAt)) && Number(lastAt) >= 0))
  )
    throw new Error("--last-at is a non-negative integer and needs a crud or files* edit");
  const reopen = values.get("--reopen");
  const crudStart = Number(values.get("--crud-start") ?? "0");
  if (reopen !== undefined && edits.some((edit) => !["crud", "server", "client"].includes(edit)))
    throw new Error("--reopen needs crud, server or client edits only");
  if (!Number.isSafeInteger(crudStart) || crudStart < 0)
    throw new Error("--crud-start is a non-negative integer");
  if (values.has("--crud-start") && reopen === undefined)
    throw new Error("--crud-start needs --reopen");
  const probeServing = values.get("--probe-serving") === "1";
  const program = values.get("--program") === "1";
  const boundaryTiming = values.get("--boundary-timing") === "1";
  const helmResourcesPoll = values.get("--helm-resources-poll") === "1";
  const probeIdleMs = Number(values.get("--probe-idle-ms") ?? "5000");
  if (!Number.isSafeInteger(probeIdleMs) || probeIdleMs < 0)
    throw new Error("--probe-idle-ms is a non-negative integer");
  if ((probeServing || program) && (sourceMode !== "history" || routing !== undefined))
    throw new Error("--probe-serving and --program need --source-mode history");
  if (values.has("--probe-idle-ms") && !probeServing)
    throw new Error("--probe-idle-ms needs --probe-serving");
  const probeEveryMs = Number(values.get("--probe-every-ms") ?? "10");
  if (!Number.isSafeInteger(probeEveryMs) || probeEveryMs < 1)
    throw new Error("--probe-every-ms is a positive integer");
  if (values.has("--probe-every-ms") && !probeServing)
    throw new Error("--probe-every-ms needs --probe-serving");
  // The program is created on a fresh project, before the browser opens.
  if (program && reopen !== undefined) throw new Error("--program needs no --reopen");
  const database = values.get("--database") ?? "pglite";
  if (database !== "pglite" && database !== "sqlite")
    throw new Error("--database is pglite or sqlite");
  const pages = Number(values.get("--pages") ?? "32");
  const api = Number(values.get("--api") ?? String(Math.ceil(pages / 10)));
  if (!Number.isSafeInteger(api) || api < 1) throw new Error("--api is a positive integer");
  return {
    output: resolve(output),
    reopen: reopen === undefined ? undefined : resolve(reopen),
    crudStart,
    service,
    releaseCommit,
    warmUp,
    sourceMode,
    stream,
    streamChunks: streamChunks === undefined ? undefined : Number(streamChunks),
    streamChunkBytes,
    streamIntervalMs,
    streamSplit,
    streamMetadata,
    lastAtMs: lastAt === undefined ? undefined : Number(lastAt),
    pages,
    database,
    delivery,
    edits,
    executor,
    routing,
    api,
    effectsAnalysis,
    arrows:
      arrowsMatch === undefined
        ? undefined
        : { roots: Number(arrowsMatch[1]), depth: Number(arrowsMatch[2]) },
    probeServing,
    probeIdleMs,
    probeEveryMs,
    program,
    boundaryTiming,
    helmResourcesPoll,
    generateOnly: values.get("--generate-only") === "1",
    runs: Number(values.get("--runs") ?? "3"),
    memoryEvery: memoryEvery === undefined ? undefined : memoryEveryValue,
    editGapMs,
    finalIdleMs,
    snapshotAt,
    cpuProfile: values.get("--cpu-profile") === "1",
    allocationProfile: values.get("--allocation-profile") === "1",
    requestLog: values.get("--request-log") === "1",
    browserProfile: values.get("--browser-profile") === "1",
    // Node and V8 flags for the service process alone, on its command line: `--trace-gc` writes
    // each collection to service.log. Setting a V8 flag after startup slows the service by itself.
    serviceFlags: (values.get("--service-flags") ?? "").split(" ").filter((flag) => flag !== ""),
  };
}

/**
 * Each edit introduces a word the project has not contained. A new word is a new Tailwind candidate:
 * it changes the style compile input but not the CSS bytes, so the stylesheet path stays and a
 * UI-island page takes its successor.
 */
const editWord = (kind, revision) => `${kind}${revision}`;

/** `/p0`'s `#note0` text: the `page`, `action` and `spare` edits each show their revision in it. */
const noteText = (revision) =>
  `note 0${["page", "action", "spare"]
    .map((kind) => (revision[kind] > 0 ? ` ${editWord(kind, revision[kind])}` : ""))
    .join("")}`;

/** The multi-file `source_edit` kinds (`filesCall`). */
const FILES_EDIT_KINDS = ["files", "files-forward", "files-checker", "files-late-refuse"];
/** Edits of `src/shared.ts`, which `src/app.tsx` and every page import: an export added, or removed. */
const EXPORT_EDIT_KINDS = ["export-add", "export-remove"];
/** The kinds whose last entry `--last-at` holds. */
const LAST_AT_KINDS = new Set(["crud", ...FILES_EDIT_KINDS]);

/** The badge the `files` kinds wrote last: run n of any of them writes `src/badge<n>.tsx`. */
const badgeCount = (revision) => FILES_EDIT_KINDS.reduce((sum, kind) => sum + revision[kind], 0);

/**
 * One Router project: per page a server module, its Router action, a client island, a server-only
 * helper and a server-owned page. The island module holds no server declaration, so editing it is
 * client-only; the helper keeps island edits out of the module holding the island's call site.
 * `spare` adds the uncalled server function `spare0` to `src/ops0.ts`. `badges` adds the newest
 * `src/badge<n>.tsx`, which `Page0` renders above its `#subtitle0` heading (the `files` kinds).
 * `shared` adds `src/shared.ts`, whose `sharedLabel` the shell and every page render, and one
 * unused `extra<n>` export per `export-add` not yet removed by an `export-remove`.
 */
function projectFiles(
  pages,
  revision = emptyRevision(),
  executor = "esm",
  spare = false,
  badges = false,
  shared = false,
) {
  const files = {};
  const sharedImport = shared ? `import { sharedLabel } from "./shared";\n` : "";
  if (shared) {
    const extras = revision["export-add"] - revision["export-remove"];
    files["src/shared.ts"] =
      `export function sharedLabel(text: string): string { return "shared " + text; }\n${Array.from(
        { length: extras },
        (_, n) =>
          `export function extra${n + 1}(text: string): string { return "extra ${n + 1} " + text; }\n`,
      ).join("")}`;
  }
  const badge = badgeCount(revision);
  const word = `"badge ${editWord("badge", badge)}"`;
  if (badges)
    files[`src/badge${badge}.tsx`] = revision.checkerBadge
      ? `export function Badge${badge}() {
  return <span id="badge0">{label()}</span>;
}
function label() {
  return ${word};
}
`
      : `export function Badge${badge}() {
  return <span id="badge0">{${word}}</span>;
}
`;
  for (let i = 0; i < pages; i++) {
    const tag = (kind) =>
      i === 0 && revision[kind] > 0 ? ` ${editWord(kind, revision[kind])}` : "";
    // The edited `save0` body reads its word, so the callable version changes.
    const saveWord =
      i === 0 && revision.action > 0
        ? ` && "${editWord("action", revision.action)}".length > 0`
        : "";
    // `load${i}` is a `query()` source read from the page's module, so it declares `GET(...)` at
    // its definition (KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION), which a module-level `"use server"`
    // file cannot hold: each function carries its own directive.
    files[`src/ops${i}.ts`] =
      `${executor === "esm" ? '"use esm";\n' : ""}import { GET } from "@solidjs/web/server-functions";
export async function save${i}(id: string): Promise<boolean> { "use server"; return id.length > ${i}${saveWord}; }
export const load${i} = GET(async (key: string): Promise<string> => { "use server"; return key + "-value ${i}${tag("server")}"; });
${i === 0 && spare ? `export async function spare0(key: string): Promise<string> { "use server"; return key + "-spare 0${tag("spare")}"; }\n` : ""}`;
    // An island module's scope may hold only bindings the browser reads (KST_UI_PLAN_INVALID): the action
    // module holds only the action, and the query lives with the server-owned page.
    files[`src/action${i}.ts`] = `import { action } from "@solidjs/router";
import { save${i} } from "./ops${i}";
export const act${i} = action(save${i}, "act${i}");
`;
    files[`src/button${i}.tsx`] = `import { useAction } from "@solidjs/router";
import { createSignal } from "solid-js";
import { act${i} } from "./action${i}";

export function Button${i}() {
  const run = useAction(act${i});
  const [n, setN] = createSignal(0);
  return <button id="button${i}" onClick={() => { setN(n() + 1); void run("a"); }}>{"button ${i}${tag("client")} " + n()}</button>;
}
`;
    files[`src/format${i}.ts`] =
      `export function heading${i}(label: string): string { return "title " + label + "${tag("island")}${tag("helper")}"; }
`;
    const badged = badges && i === 0;
    const badgeImport = badged ? `import { Badge${badge} } from "./badge${badge}";\n` : "";
    const badgeRender = badged
      ? `      <Badge${badge} />\n      <h2 id="subtitle0">{"subtitle ${editWord("subtitle", badge)}"}</h2>\n`
      : "";
    files[`src/page${i}.tsx`] = `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { load${i} } from "./ops${i}";
import { heading${i} } from "./format${i}";
import { Button${i} } from "./button${i}";
${badgeImport}${sharedImport}
const q${i} = query(load${i}, "q${i}");

export function Page${i}() {
  const value = createMemo(() => q${i}("k"));
  return (
    <article id="page${i}">
      <h1 id="title${i}">{heading${i}("${i}")}</h1>
${badgeRender}      <p id="value${i}">{value()}</p>
      <p id="note${i}">{"${i === 0 ? noteText(revision) : `note ${i}`}"}</p>
${shared ? `      <p id="shared${i}">{sharedLabel("${i}")}</p>\n` : ""}      <Button${i} />
    </article>
  );
}
`;
  }
  files["src/app.tsx"] = `import "./App.css";
import { createRouter, type RouteSectionProps } from "@solidjs/router";
${sharedImport}${Array.from({ length: pages }, (_, i) => `import { Page${i} } from "./page${i}";`).join("\n")}

export function Shell(props: RouteSectionProps) {
  return <div id="shell"><nav><a id="home" href="/p0">p0</a>${shared ? '<span id="shared">{sharedLabel("app")}</span>' : ""}</nav>{props.children}</div>;
}

const Router = createRouter({ routes: [{ component: Shell, children: [
${Array.from({ length: pages }, (_, i) => `  { path: "/p${i}", component: Page${i} },`).join("\n")}
] }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;
  return files;
}

/** The edited file and the `/p0` text that shows its revision. */
const EDITS = {
  server: {
    path: "src/ops0.ts",
    selector: "#value0",
    text: (r) => `k-value 0 ${editWord("server", r)}`,
  },
  island: {
    path: "src/format0.ts",
    selector: "#title0",
    text: (r) => `title 0 ${editWord("island", r)}`,
  },
  helper: {
    path: "src/format0.ts",
    selector: "#title0",
    text: (r) => `title 0 ${editWord("helper", r)}`,
  },
  client: {
    path: "src/button0.tsx",
    selector: "#button0",
    text: (r) => `button 0 ${editWord("client", r)} `,
  },
  page: { path: "src/page0.tsx", selector: "#note0", text: (_r, revision) => noteText(revision) },
  action: { path: "src/ops0.ts", selector: "#note0", text: (_r, revision) => noteText(revision) },
  spare: { path: "src/ops0.ts", selector: "#note0", text: (_r, revision) => noteText(revision) },
  arrows: { path: "src/arrows.ts" },
  // No text shows an unused export: the sample waits for the `serving` milestone only.
  "export-add": { path: "src/shared.ts" },
  "export-remove": { path: "src/shared.ts" },
  // The new list's empty text, placed last in `/p0`'s article.
  crud: { selector: "#page0", text: (r) => `No ${editWord("crud", r)} yet` },
  ...Object.fromEntries(
    FILES_EDIT_KINDS.map((kind) => [
      kind,
      {
        selector: "#badge0",
        text: (_r, revision) => `badge ${editWord("badge", badgeCount(revision))}`,
      },
    ]),
  ),
};

/**
 * `--arrows`: `src/arrows.ts` holds `roots` server exports, each calling its own chain of `depth`
 * `const` arrows; `src/arrowsButton.tsx` calls every export, and the shell renders it. The `arrows`
 * edit changes the last arrow of root 0's chain.
 */
function withArrows(files, arrows, revision) {
  if (arrows === undefined) return files;
  const lines = ['"use server";', '"use esm";'];
  for (let root = 0; root < arrows.roots; root++) {
    for (let step = 0; step < arrows.depth; step++) {
      const body =
        step + 1 < arrows.depth
          ? `a${root}_${step + 1}(n + 1)`
          : `n + ${root}${root === 0 && revision > 0 ? ` + ${revision}` : ""}`;
      lines.push(`const a${root}_${step} = (n: number): number => ${body};`);
    }
    lines.push(
      `export async function r${root}(n: number): Promise<number> { return a${root}_0(n); }`,
    );
  }
  const names = Array.from({ length: arrows.roots }, (_, root) => `r${root}`);
  return {
    ...files,
    "src/arrows.ts": `${lines.join("\n")}\n`,
    "src/arrowsButton.tsx": `import { ${names.join(", ")} } from "./arrows";
export function ArrowsButton() {
  return <button id="arrows" onClick={() => { ${names.map((name) => `void ${name}(1);`).join(" ")} }}>arrows</button>;
}
`,
    "src/app.tsx": files["src/app.tsx"]
      .replace(
        'import "./App.css";\n',
        'import "./App.css";\nimport { ArrowsButton } from "./arrowsButton";\n',
      )
      .replace(
        '<a id="home" href="/p0">p0</a></nav>',
        '<a id="home" href="/p0">p0</a><ArrowsButton /></nav>',
      ),
  };
}

/** `--program`: the durable program the shell mounts (`interpreter-workloads.mjs`' fixture, one unit). */
const PROGRAM_ID = "tool";

/**
 * `--program`: the shell mounts `<Program id="tool" />` beside the routed page, and `src/labels.ts`
 * holds the label its component imports from the application. Its own files (`programSources`)
 * are written by the agent before the browser opens.
 */
function withProgram(files, program) {
  if (!program) return files;
  return {
    ...files,
    "src/labels.ts": programApplicationFiles({ "app-export": 0 })["src/labels.ts"],
    "src/app.tsx": files["src/app.tsx"]
      .replace(
        'import "./App.css";\n',
        'import "./App.css";\nimport { Program } from "karst/programs";\n',
      )
      .replace(
        "{props.children}</div>;",
        `{props.children}<section id="program"><Program id="${PROGRAM_ID}" /></section></div>;`,
      ),
  };
}

/**
 * The program's files. Its title has a class, so the mount asks for its styles, and it renders a
 * `Meta` of `@solidjs/meta`, which the application does not import, so the program's
 * library closure has modules of its own (`/m/` fetches its activation owner answers).
 */
function programSources() {
  const files = programFiles(
    PROGRAM_ID,
    1,
    { plain: 0, helper: 0, server: 0 },
    { data: false, lifetime: false },
  );
  const c0 = `${PROGRAM_ROOT(PROGRAM_ID)}/c0.tsx`;
  files[c0] = `import { Meta } from "@solidjs/meta";\n${files[c0].replace(
    '<h2 id="mtitle0">',
    '<Meta name="probe" content="tool" /><h2 id="mtitle0" class="font-bold">',
  )}`;
  return files;
}

const ROUTED_EDIT_KINDS = ["route", "filter", "handler", "handler-helper", "add-page", "add-api"];

/**
 * A routed project (`--routing`) of `pages` pages and `api` mixed and plain HTTP files. The
 * per-page server, action, island and helper modules are `projectFiles`' own; the page modules
 * keep its bodies under `<dir>/s<j>/p<i>.tsx`, with `dir` the route directory for file pages and
 * `src/pages` for an explicit tree. Page 0 carries the route config the `route` edit changes.
 */
function routedProjectFiles(pages, routing, api, revision, spare) {
  const base = projectFiles(pages, revision, "esm", spare);
  const files = {};
  const filePages = routing === "files";
  const dir = filePages ? "src/routes" : "src/pages";
  const sections = Math.ceil(pages / 10);
  const exported = (name) =>
    filePages ? `export default function ${name}` : `export function ${name}`;
  const tag = (kind) => (revision[kind] > 0 ? ` ${editWord(kind, revision[kind])}` : "");
  const routeInfo = `{ rev: "route${revision.route}" }`;
  const POST = `export async function POST(event: { request: Request }) {
  const body = await event.request.json() as { name: string };
  await create({ collection: "hits", data: { name: body.name } });
  return { saved: body.name };
}`;
  const tree = [];
  for (let j = 0; j < sections; j++) tree.push({ section: j, children: [] });
  for (let i = 0; i < pages; i++) {
    for (const kind of ["ops", "action", "button", "format"]) {
      const path = `src/${kind}${i}.${kind === "button" ? "tsx" : "ts"}`;
      files[path] = base[path];
    }
    const j = Math.floor(i / 10);
    const page = base[`src/page${i}.tsx`]
      .replaceAll('from "./', 'from "../../')
      .replace(`export function Page${i}`, exported(`Page${i}`));
    files[`${dir}/s${j}/p${i}.tsx`] =
      i === 0 && filePages ? `${page}\nexport const route = { info: ${routeInfo} };\n` : page;
    tree[j].children.push({
      path: `/p${i}`,
      component: `Page${i}`,
      module: `s${j}/p${i}`,
      ...(i === 0 ? { config: `info: ${routeInfo}` } : {}),
    });
  }
  for (let j = 0; j < sections; j++) {
    files[`${dir}/s${j}.tsx`] = `${exported(`Section${j}`)}(props: { children?: unknown }) {
  return <section id="section${j}"><h2>{"section ${j}"}</h2>{props.children}</section>;
}
`;
  }
  files["src/shell.tsx"] = `export function Shell(props: { children?: unknown }) {
  return <div id="shell"><nav><a id="home" href="/s0/p0">p0</a></nav>{props.children}</div>;
}
`;
  // The match-filter helper the `filter` edit extends with a new admitted value.
  const admitted = [
    "1",
    "2",
    ...Array.from({ length: revision.filter }, (_, r) => editWord("filter", r + 1)),
  ];
  files["src/filters.ts"] = `const allowed: string[] = ${JSON.stringify(admitted)};
export function accepted(value: string): boolean { return allowed.includes(value); }
`;
  files[filePages ? "src/routes/s0/item/[id].tsx" : "src/pages/s0/item.tsx"] =
    `import { useParams } from "@solidjs/router";
${filePages ? 'import { accepted } from "../../../filters";\n\nexport const route = { matchFilters: { id: accepted } };\n' : ""}
${exported("Item")}() {
  const params = useParams();
  return <h1 id="item">{"item " + params.id}</h1>;
}
`;
  tree[0].children.push({
    path: "/item/:id",
    component: "Item",
    module: "s0/item",
    config: "matchFilters: { id: accepted }",
  });
  // Rows the POST handlers write.
  files["src/hits.ts"] = `"use server";
import { collection, find } from "karst/db";
const Hits = collection("hits", { name: { type: "text", required: true } });
export async function hitCount(): Promise<number> { return (await find({ collection: "hits", select: { name: true } })).length; }
`;
  files["src/http-helper.ts"] =
    `export function reply(name: string): string { return "reply " + name + "${tag("handler-helper")}"; }
`;
  for (let k = 0; k < api; k++) {
    const j = k % sections;
    const mixedPage = `${exported(`Mixed${k}`)}() { return <section id="mixed${k}">{"mixed ${k}"}</section>; }\n`;
    if (filePages) {
      files[`src/routes/s${j}/m${k}.tsx`] =
        `import { create } from "karst/db";\n${POST}\n${mixedPage}`;
    } else {
      files[`src/pages/s${j}/m${k}.tsx`] = mixedPage;
      files[`src/routes/s${j}/m${k}.ts`] = `import { create } from "karst/db";\n${POST}\n`;
    }
    tree[j].children.push({ path: `/m${k}`, component: `Mixed${k}`, module: `s${j}/m${k}` });
    files[`src/routes/api/h${k}.ts`] = `import { create } from "karst/db";
import { reply } from "../../http-helper";
export function GET() { return { file: "h${k}", text: reply("h${k}${k === 0 ? tag("handler") : ""}") }; }
${POST}
`;
  }
  for (let r = 1; r <= revision["add-page"]; r++) {
    files[`${dir}/s0/added${r}.tsx`] =
      `${exported(`Added${r}`)}() { return <section id="added${r}">{"added page ${r}"}</section>; }\n`;
    tree[0].children.push({ path: `/added${r}`, component: `Added${r}`, module: `s0/added${r}` });
  }
  for (let r = 1; r <= revision["add-api"]; r++) {
    files[`src/routes/api/added${r}.ts`] =
      `export function GET() { return { text: "added api ${r}" }; }\n`;
  }
  if (filePages) {
    files["src/router.ts"] = `import { createRouter } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { pageRoutes } from "virtual:file-routes";
export const Router = createRouter({ routes: fileRoutes(pageRoutes) });
`;
    files["src/app.tsx"] = `import "./App.css";
import { Router } from "./router";
import { Shell } from "./shell";

export default function App() {
  return <Router>{(props) => <Shell>{props.children}</Shell>}</Router>;
}
`;
  } else {
    const imports = tree.flatMap(({ section, children }) => [
      `import { Section${section} } from "./pages/s${section}";`,
      ...children.map((child) => `import { ${child.component} } from "./pages/${child.module}";`),
    ]);
    files["src/app.tsx"] = `import "./App.css";
import { createRouter } from "@solidjs/router";
import { Shell } from "./shell";
import { accepted } from "./filters";
${imports.join("\n")}

const Router = createRouter({ routes: [{ component: Shell, children: [
${tree
  .map(
    ({ section, children }) => `  { path: "/s${section}", component: Section${section}, children: [
${children.map((child) => `    { path: "${child.path}", component: ${child.component}${child.config === undefined ? "" : `, ${child.config}`} },`).join("\n")}
  ] },`,
  )
  .join("\n")}
] }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;
  }
  return files;
}

/** A word of `text` (not a prefix of a longer word such as `handler1` of `handler10`). */
const hasWord = (text, word) =>
  new RegExp(`(^|[^\\w-])${word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}($|[^\\w-])`, "u").test(
    text,
  );

/**
 * How each edit of a routed project is seen: a DOM text of `/s0/p0` (then the browser must apply
 * the revision), or an HTTP probe of the project URL. A page probe reads the SSR document.
 */
const ROUTED_EDITS = {
  server: { selector: "#value0", text: (r) => `k-value 0 ${editWord("server", r)}` },
  island: { selector: "#title0", text: (r) => `title 0 ${editWord("island", r)}` },
  client: { selector: "#button0", text: (r) => `button 0 ${editWord("client", r)} ` },
  page: { selector: "#note0", text: (_r, revision) => noteText(revision) },
  action: { selector: "#note0", text: (_r, revision) => noteText(revision) },
  spare: { selector: "#note0", text: (_r, revision) => noteText(revision) },
  route: {},
  filter: {
    probe: (r) => ({
      path: `/s0/item/${editWord("filter", r)}`,
      accept: "text/html",
      word: `item ${editWord("filter", r)}`,
      ssr: true,
    }),
  },
  handler: {
    probe: (r) => ({ path: "/api/h0", accept: "application/json", word: editWord("handler", r) }),
  },
  "handler-helper": {
    probe: (r) => ({
      path: "/api/h0",
      accept: "application/json",
      word: editWord("handler-helper", r),
    }),
  },
  "add-page": {
    probe: (r) => ({
      path: `/s0/added${r}`,
      accept: "text/html",
      word: `added page ${r}`,
      ssr: true,
    }),
  },
  "add-api": {
    probe: (r) => ({ path: `/api/added${r}`, accept: "application/json", word: `added api ${r}` }),
  },
};

/** Route, compile, type-check and publication counters (and span calls) summed over every process of a window. */
const ROUTE_WORK =
  /^(file-routes\.|installed-checker\.source-paths-read$|client-executor\.compile-jobs\.issued$|service\.server-artifact-|server-host\.routes-json-serialize\.bytes$|project-service\.publication-write\.)/u;
function routeWork(processes) {
  const sums = {};
  for (const row of Object.values(processes)) {
    for (const [name, value] of Object.entries(row.counts))
      if (ROUTE_WORK.test(name)) sums[name] = (sums[name] ?? 0) + value;
    // A matcher compile, hold or path is a span: its call count.
    for (const [name, { calls }] of Object.entries(row.spans)) {
      if (ROUTE_WORK.test(name)) sums[`${name}.calls`] = (sums[`${name}.calls`] ?? 0) + calls;
    }
  }
  return Object.fromEntries(
    Object.entries(sums).sort(([left], [right]) => (left < right ? -1 : 1)),
  );
}

/**
 * The configuration, `tsconfig.json` and `files` plus the Tailwind stylesheet: under `src/` for a
 * folder-sourced project, or as the `.karst/opening.json` a history-sourced one opens from
 * (`readProjectOpening`, `source-mode.ts`; hashed as `starterContentHash`, `catalog/starters.ts`).
 */
async function writeProject(
  root,
  { delivery, executor, routing, effectsAnalysis, sourceMode, database },
  files,
) {
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify(
      {
        data: { database: { kind: database } },
        agent: {
          // History mode edits through `source_edit`, which only the `source-edit` grammar serves.
          protocols: sourceMode === "history" ? ["patch", "source-edit"] : ["patch"],
        },
        ...(sourceMode === "folder" ? { authoring: { nativeFilesystem: true } } : {}),
        ...(effectsAnalysis === undefined
          ? {}
          : { admission: { effectsAnalysis: effectsAnalysis === "on" } }),
        ...(delivery === "ssr" ? { delivery: { ssr: true } } : {}),
        // Every mode names its executor: an absent one is the interpreter on both hosts.
        execution:
          executor === "esm"
            ? { defaultExecutor: "esm" }
            : {
                // The split is an interpreted client over compiled server code.
                defaultExecutor:
                  executor === "interpreter"
                    ? "interpreter"
                    : { client: "interpreter", server: "esm" },
                interpreterProfile: "relaxed",
              },
        ...(routing === undefined ? {} : { routing: { directory: "src/routes", pages: routing } }),
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(root, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
        },
        include: ["src"],
      },
      null,
      2,
    )}\n`,
  );
  // A Tailwind stylesheet keeps the compiled stylesheet path stable across text edits.
  const sources = { "src/App.css": '@import "tailwindcss";\n', ...files };
  if (sourceMode === "folder") {
    await writeSources(root, sources);
    return;
  }
  const opened = Object.entries(sources)
    .map(([path, content]) => ({ path, content }))
    .sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  const contentHash = `sha256:${createHash("sha256")
    .update(
      JSON.stringify({ routing: null, files: opened.map(({ path, content }) => [path, content]) }),
    )
    .digest("hex")}`;
  await mkdir(join(root, ".karst"), { recursive: true });
  await writeFile(
    join(root, ".karst/opening.json"),
    `${JSON.stringify({
      schema: "karst.opening.v4",
      starter: "live-edit",
      contentHash,
      routing: null,
      dependencies: {},
      configuration: {},
      files: opened,
      assets: [],
    })}\n`,
  );
}

const emptyRevision = () =>
  Object.fromEntries(
    [
      "server",
      "island",
      "helper",
      "client",
      "page",
      "action",
      "spare",
      "arrows",
      "crud",
      ...FILES_EDIT_KINDS,
      ...EXPORT_EDIT_KINDS,
      ...ROUTED_EDIT_KINDS,
    ].map((kind) => [kind, 0]),
  );

async function writeSources(root, files) {
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
}

/**
 * The `source_edit` files that turn `previous` into `next` at the `written` paths, as an agent
 * sends a small change: a new file is a `write`, a changed one a single `replace` of its changed
 * lines, widened a line at a time until its old text occurs once.
 */
function sourceEditFiles(previous, next, written) {
  return written.map((path) => {
    if (previous[path] === undefined) return { kind: "write", path, source: next[path] };
    const before = previous[path].split("\n");
    const after = next[path].split("\n");
    let head = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) head++;
    let tail = 0;
    while (
      tail < before.length - head &&
      tail < after.length - head &&
      before.at(-1 - tail) === after.at(-1 - tail)
    )
      tail++;
    for (;;) {
      const oldText = before.slice(head, before.length - tail).join("\n");
      if (oldText !== "" && previous[path].split(oldText).length === 2) {
        const newText = after.slice(head, after.length - tail).join("\n");
        return { kind: "replace", path, replacements: [{ oldText, newText }] };
      }
      if (head === 0 && tail === 0) return { kind: "write", path, source: next[path] };
      head = Math.max(0, head - 1);
      tail = Math.max(0, tail - 1);
    }
  });
}

/**
 * `files-late-refuse`'s type-only checker refusal (TS2344: `0` is no such tuple). Each element is
 * its own 65,536-member template literal union, so the checker runs long (its time grows with the
 * 1M members: 0.3-0.6 s in the service) after the stages that block the service's event loop.
 */
const LATE_REFUSAL = `type LateDigit = ${Array.from({ length: 16 }, (_, i) => `"${i.toString(16)}"`).join(" | ")};
type LateUnion<P extends string> = \`\${P}\${LateDigit}\${LateDigit}\${LateDigit}\${LateDigit}\`;
type LateIs<T, U extends T> = U;
export type LateRefusal = LateIs<[${Array.from({ length: 16 }, (_, i) => `LateUnion<"${i}">`).join(", ")}], 0>;`;

/**
 * A `files` kind's `source_edit` entries from `previous` to `next`, with no `mode`: `files` writes
 * the new badge, then replaces `Page0`'s import and, separately, its render and subtitle;
 * `files-forward` replaces all three first, so its first candidate names a missing module;
 * `files-late-refuse` writes the badge, then replaces the import (adding `LATE_REFUSAL` after it)
 * and the render in one entry, which the checker refuses late, and last removes `LATE_REFUSAL`. A
 * `write` entry's keys are `kind`, `path`, `source`, the order a projection needs.
 */
function filesCall(previous, next, kind) {
  const page = "src/page0.tsx";
  const badge = Object.keys(next).find((path) => /^src\/badge\d+\.tsx$/u.test(path));
  const lines = (files, pattern) =>
    files[page]
      .split("\n")
      .filter((line) => pattern.test(line))
      .join("\n");
  const replacement = (pattern) => ({
    oldText: lines(previous, pattern),
    newText: lines(next, pattern),
  });
  const imported = replacement(/^import \{ Badge\d+ \}/u);
  const rendered = replacement(/<Badge\d+ \/>|id="subtitle0"/u);
  const write = { kind: "write", path: badge, source: next[badge] };
  if (kind === "files-late-refuse") {
    const late = `\n${LATE_REFUSAL}`;
    return [
      write,
      {
        kind: "replace",
        path: page,
        replacements: [{ ...imported, newText: `${imported.newText}${late}` }, rendered],
      },
      { kind: "replace", path: page, replacements: [{ oldText: late, newText: "" }] },
    ];
  }
  return kind !== "files-forward"
    ? [
        write,
        { kind: "replace", path: page, replacements: [imported] },
        { kind: "replace", path: page, replacements: [rendered] },
      ]
    : [{ kind: "replace", path: page, replacements: [imported, rendered] }, write];
}

/** A `source_edit` or `application_write` reply that did not save, as an error with its status and diagnostics. */
function unsaved(id, tool, returned) {
  if (returned.error !== undefined) return returned.error;
  const status = returned.result?.structuredContent?.status;
  if (status === "saved") return undefined;
  const detail = returned.result?.structuredContent?.diagnostics ?? returned.result?.content;
  return new Error(
    `${id}: ${tool} ${status ?? "failed"}: ${JSON.stringify(detail).slice(0, 4000)}`,
  );
}

/**
 * The `crud` edit: the three-entry `application_write` of BACKLOG #1435 (call W of the
 * [server preview delivery receipt](../../docs/receipts/server-preview-delivery-2026-11-13.md)): a
 * CRUD assembly of a new collection `crud<r>`, a `RecordList` of it placed last in `Page0`, and
 * a `title` property set on `#title0`. `title` is the h1's element address, read before the edit.
 */
function crudWrite(r, title) {
  const name = editWord("crud", r);
  return {
    operations: [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: name,
          titleField: "title",
          fields: [{ name: "title", type: "text", required: true }],
        },
      },
      {
        kind: "instance.create",
        template: { library: "RecordList" },
        fills: {
          collection: { kind: "literal", value: name },
          titleField: { kind: "field-path", path: ["title"] },
          presentation: { kind: "literal", value: "table" },
          emptyText: { kind: "literal", value: `No ${name} yet` },
        },
        placement: {
          kind: "jsx",
          parent: { kind: "component", path: "src/page0.tsx", name: "Page0" },
          placement: { kind: "last" },
        },
      },
      // A client-only entry, like W's text change; the fixture's h1 holds an expression, which
      // `jsx.content.set` refuses (KST_SOURCE_OPERATION_INAPPLICABLE), so it sets a property.
      {
        kind: "jsx.property.set",
        target: title,
        name: "title",
        valueExpression: JSON.stringify(name),
      },
    ],
  };
}

/** `#title0`'s element address in `Page0`, read through the attached agent's `application_read`. */
async function titleAddress(agent) {
  const read = await agent.call("application_read", { node: "decl:page0#Page0", elements: true });
  const sites = read?.structuredContent?.elements;
  const h1 = Array.isArray(sites) ? sites.filter((site) => site.head?.tag === "h1") : [];
  if (h1.length !== 1)
    throw new Error(
      `application_read of Page0 found ${h1.length} h1: ${JSON.stringify(read).slice(0, 2000)}`,
    );
  return h1[0].address;
}

/**
 * Streams one tool call as a model client does through the Pi bridge (`pi-mcp-extension.ts`, its
 * `message_update` handler): source-preview `start`, the argument JSON text in `delta` pieces (one
 * per provider `toolcall_delta`, about one model token), `arguments-end`, then the `tools/call` with
 * the same invocation id, and `settled` once that returns. The text is cut into `chunks` near-equal
 * pieces (default one per `chunkBytes` bytes), each sent `intervalMs` after the one before, the
 * first `intervalMs` after `start`. `split` cuts the arguments' closing `}` into a delta of its own,
 * so the last entry (or the metadata) and the arguments close in different deltas. `hold` ({ from,
 * to, atMs }) sends the text from `from` to `to` as one delta, not before `atMs` after `start`; the
 * deltas after it keep the interval. Resolves once the call is sent, with the timeline and the
 * call's reply.
 */
async function streamCall(agent, tool, args, { chunks, chunkBytes, intervalMs, split, hold }) {
  const id = agent.invocation();
  // Pi's provider tool-call id; the host takes any 1-256 characters.
  const toolCallId = `live-edit-${id.slice(-12)}`;
  const text = JSON.stringify(args);
  const count = Math.min(text.length, chunks ?? Math.ceil(text.length / chunkBytes));
  const cuts = new Set();
  for (let index = 1; index < count; index++) cuts.add(Math.floor((index * text.length) / count));
  if (hold !== undefined) {
    for (const cut of cuts) if (cut > hold.from && cut < hold.to) cuts.delete(cut);
    cuts.add(hold.from);
    cuts.add(hold.to);
  }
  if (split) cuts.add(text.length - 1);
  cuts.delete(0);
  cuts.delete(text.length);
  const bounds = [0, ...[...cuts].sort((left, right) => left - right), text.length];
  const startAtMs = now();
  agent.preview({ phase: "start", toolName: tool }, id, toolCallId);
  const deltaAfterStartMs = [];
  let held;
  let due = startAtMs;
  for (let index = 0; index + 1 < bounds.length; index++) {
    due += intervalMs;
    const holding = hold !== undefined && bounds[index] === hold.from;
    if (holding) due = Math.max(due, startAtMs + hold.atMs);
    if (due > now()) await pause(due - now());
    agent.preview(
      { phase: "delta", delta: text.slice(bounds[index], bounds[index + 1]) },
      id,
      toolCallId,
    );
    deltaAfterStartMs.push(+(now() - startAtMs).toFixed(1));
    if (holding)
      held = {
        delta: index,
        bytes: bounds[index + 1] - bounds[index],
        dueAfterStartMs: hold.atMs,
        sentAfterStartMs: deltaAfterStartMs.at(-1),
      };
  }
  // The provider's last chunk carries `toolcall_end`; Pi runs the call once the message is done.
  agent.preview({ phase: "arguments-end" }, id, toolCallId);
  const finalCallAtMs = now();
  const reply = agent.call(tool, args, id).finally(() => {
    agent.preview({ phase: "settled" }, id, toolCallId);
  });
  return {
    reply,
    timeline: {
      tool,
      argumentBytes: Buffer.byteLength(text),
      deltas: bounds.length - 1,
      intervalMs,
      ...(split ? { split: true } : {}),
      ...(args.metadata === undefined ? {} : { metadata: true }),
      ...(held === undefined ? {} : { held }),
      startAtMs,
      deltaAfterStartMs,
      finalCallAtMs,
      finalCallAfterStartMs: +(finalCallAtMs - startAtMs).toFixed(1),
    },
  };
}

/**
 * `--last-at`: the last entry of the call's first key (`operations` or `files`), held whole. With
 * metadata it ends at the array's `]` and the metadata streams after it; otherwise the rest of the
 * text goes with it.
 */
function lastEntryHold(args, atMs) {
  const text = JSON.stringify(args);
  const [key] = Object.keys(args);
  const entries = args[key];
  const last = JSON.stringify(entries.at(-1));
  const head = `{"${key}":[${entries
    .slice(0, -1)
    .map((entry) => `${JSON.stringify(entry)},`)
    .join("")}`;
  if (!text.startsWith(`${head}${last}]`))
    throw new Error("--last-at: the entries are not the arguments' first key");
  const from = head.length;
  return {
    from,
    to: args.metadata === undefined ? text.length : from + last.length + 1,
    atMs,
  };
}

/** A source call's preparation and an `application_write`'s batch preparation, each a prefix's or the save's. */
const PREPARE_SPANS = /^project-service\.source-target\.prepare(-batch)?$/u;
/** A preparation's stage spans (`projectStageTimings`): the gate's preparation and assessment stages. */
const STAGE_SPANS = /^gate\.(prepare|assess)\./u;
/** The agent-path and stage spans the service marks on its timeline in history mode (`preload.mjs`). */
const SOURCE_TARGET_SPAN_MARKS =
  "^(project-service\\.source-target\\.(prepare|prepare-batch|lower|save)|gate\\.(prepare|assess)\\..+)$";

/** Each counter of a window whose name `pattern` matches, summed over its processes. */
function windowCounts(processes, pattern) {
  const sums = {};
  for (const row of Object.values(processes))
    for (const [name, value] of Object.entries(row.counts))
      if (pattern.test(name)) sums[name] = (sums[name] ?? 0) + value;
  return sums;
}

/**
 * Each `/_server` read of an edit's window and why it was sent: `requests` the page's logged GETs
 * (`--request-log`), `sent` the transport's count, `page` the reasons the live query coordinators
 * counted (`client-runtime.query-read.<reason>`, `not-live.<reason>` for a GET no live session
 * claimed; summed in `attributed`), `bindings` the page's
 * binding events, and `service` the host's binding mints, fences and retirements with the
 * gateway's KST_IMAGE_TRANSITION_PENDING refusals. A reload adds the replaced document's counts.
 *
 * Reasons are counted when the coordinator captures the read, `sent` when the transport hands it
 * to the fetch: a `prepareRequest` refusal has a reason and no `sent`, and a read the browser shell
 * answers locally (a closed operation) has both but no logged request. Page counts and logged
 * requests use the browser's counts window, `service` the processes' window, so a host fence
 * from a late read can land in the next edit, and a GET at a window edge can be in one count and
 * not the other. A reason a session records for the read it asks for (a `readAgain`, a refetch)
 * lasts until a `setTimeout(0)`, because the Router sends that read some microtasks later: a read
 * of the same session from a task queued before that timer still carries the label.
 * At an image switch the host counts each binding `carried` or `fenced.<reason>`; `released` counts
 * a binding its disconnect lease disposed, `live` the net change of the host's bindings (`liveAtEnd`
 * is its running total at the window's end), `retired` the bindings still attached when the host
 * stops, and `fenced.shape-at-attach` a binding a `shape` fact fenced before it attached.
 */
/**
 * The host's live bindings at `atMs`: each thread's cumulative `live` count from its start, so work
 * between edit windows counts too.
 */
function liveBindingsAt(directory, atMs) {
  let live = 0;
  for (const lines of readWork(directory).values())
    live += workSnapshotAt(lines, atMs)?.counts["server-host.query-binding.live"] ?? 0;
  return live;
}

function serverReads(requests, browser, processes) {
  const counts = { ...browser.counts };
  if (browser.replacedDocument && browser.replacedDocument !== "not-delivered")
    for (const [name, value] of Object.entries(browser.replacedDocument.counts))
      counts[name] = (counts[name] ?? 0) + value;
  const page = {};
  const bindings = {};
  for (const [name, value] of Object.entries(counts)) {
    if (name.startsWith("client-runtime.query-read.") && name !== "client-runtime.query-read.sent")
      page[name.slice("client-runtime.query-read.".length)] = value;
    else if (name.startsWith("client-runtime.query-binding."))
      bindings[name.slice("client-runtime.query-binding.".length)] = value;
  }
  return {
    requests:
      requests === undefined
        ? undefined
        : requests.filter((row) => row.method === "GET" && row.path.startsWith("/_server")).length,
    sent: counts["client-runtime.query-read.sent"] ?? 0,
    attributed: Object.values(page).reduce((sum, value) => sum + value, 0),
    page,
    bindings,
    service: windowCounts(
      processes,
      /^server-host\.query-binding\.|^project-service\.gateway\.successor-pending$/u,
    ),
  };
}

/** A window's `project-service.call-session.<name>` marks (`source-target-call-session.ts`). */
function sessionMarks(processes, name) {
  return Object.values(processes)
    .flatMap((row) => row.marks)
    .filter((mark) => mark.name === `project-service.call-session.${name}`);
}

/**
 * The preview candidates a streamed call decoded, by kind: one `call-session.step` mark per step
 * that reached an outcome.
 */
function decodedCandidates(processes) {
  const kinds = { partial: 0, source: 0, application: 0 };
  for (const mark of sessionMarks(processes, "step")) kinds[mark.fields.kind] += 1;
  return kinds;
}

const relative = (atMs, originMs) => +(atMs - originMs).toFixed(1);

/**
 * The step outcomes that leave a clean candidate (`source-target-previews.ts`). `TIP_STEPS` are
 * clean only when the step prepared nothing: a projection skip, or a lowering that refused, threw
 * or changed nothing, leaves a project's tip, and only a step that prepares releases it
 * (`prepareOnTip`). Every other outcome is not clean:
 * `not-current`, `basis-moved`, `stopped`, `draft-moved`.
 */
const CLEAN_STEPS = new Set([
  "painted",
  "delivery-held",
  "held",
  "admission",
  "shape",
  "renames-open",
  "not-owner",
  "ended",
  "saving",
]);
const TIP_STEPS = new Set([
  "refused",
  "unchanged",
  "failed",
  "forward-reference",
  "pending",
  "ineligible",
  "invalid",
]);

/**
 * A streamed edit's preparations in start order, from the service's `span` marks
 * (`KARST_WORK_SPAN_MARKS`) of `project-service.source-target.prepare` and `.prepare-batch`. The
 * target's queue runs one at a time, so a save that prepares does so last before its
 * `project-service.source-target.save` span; every earlier one is a preview prefix's (a prefix the
 * save overtakes refuses before it prepares). A save that adopted its call's last prefix
 * (`call-session.saved` `adopted`, BACKLOG #1435) prepares nothing; `adoption` names it by its
 * save path's `kind` (`project-service.source-target.adopted.<application|source>`). The start time does
 * not tell them apart: the last prefix of a call usually closes in the stream's last delta, so it
 * starts after the final call is sent. `saveWaitMs`: final call to the save's preparation start
 * (its queue wait behind a running prefix and that prefix's delivery, plus its own lowering);
 * `saveStartAfterFinalCallMs`: to its `save` span. `repeated`: the save prepared after a prefix of
 * the call had prepared.
 *
 * `arrival`: the service's first read of the call (`agent.call-read`, `preload.mjs`), before it
 * decodes and dispatches the call, and the preparation running then with its `gate.prepare.*` and
 * `gate.assess.*` stage spans.
 * `saveArrival`: when the save arrived on its call session (`project-service.call-session.arrived`,
 * the exact arrival) and what it found running: `none` or `waited` (a step the save waits for,
 * then adopts or derives from; `call-session.saved` `adopted` says whether it adopted); `step`,
 * the `kind` and `outcome` of the first `call-session.step` mark at or after the arrival (null
 * when none ran); `stepWaitMs`, the arrival to that mark; `notCleanWaitMs`, `stepWaitMs` when that
 * step was not clean (`CLEAN_STEPS`, or a `TIP_STEPS` outcome with a preparation span after the
 * previous step mark), else null. The mark does not say whether a step prepared, so the span
 * decides. Caveats: a step that ended with no mark (cancelled) lends its span to the next, and a
 * program target releases its tip before it lowers, so there every `TIP_STEPS` outcome is not clean
 * though this counts it clean. `savePaint`: what the call's view did with the save's plan
 * (`call-session.saved` `paint`: `painted`, why not, or `none`).
 */
function preparations(processes, streamStartMs, finalCallMs) {
  const marks = Object.values(processes).flatMap((row) => row.marks);
  const spans = marks
    .filter((mark) => mark.name === "span")
    .sort((left, right) => left.fields.startAtMs - right.fields.startAtMs);
  const saved = spans.find((mark) => mark.fields.name === "project-service.source-target.save");
  const prepared = spans.filter(
    (mark) =>
      PREPARE_SPANS.test(mark.fields.name) &&
      (saved === undefined || mark.fields.startAtMs < saved.fields.startAtMs),
  );
  const saves = sessionMarks(processes, "saved");
  const decoded = decodedCandidates(processes);
  const adopting = saves.find((mark) => mark.fields.adopted === true);
  const adopted = adopting !== undefined;
  const adoption = adopted
    ? { [`project-service.source-target.adopted.${adopting.fields.kind}`]: 1 }
    : {};
  const saveOwnPreparation = saved !== undefined && !adopted;
  const rows = prepared.map((mark, index) => ({
    span: mark.fields.name,
    by: saveOwnPreparation && index === prepared.length - 1 ? "save" : "prefix",
    startAfterStreamMs: relative(mark.fields.startAtMs, streamStartMs),
    endAfterStreamMs: relative(mark.atMs, streamStartMs),
    startAfterFinalCallMs: relative(mark.fields.startAtMs, finalCallMs),
    endAfterFinalCallMs: relative(mark.atMs, finalCallMs),
    ms: +mark.fields.ms.toFixed(1),
  }));
  const prefixes = rows.filter((row) => row.by === "prefix");
  const save = rows.find((row) => row.by === "save");
  const last = prefixes.at(-1);
  const read = marks
    .filter((mark) => mark.name === "agent.call-read" && mark.atMs >= finalCallMs - 1)
    .sort((left, right) => left.atMs - right.atMs)[0];
  const arrived = sessionMarks(processes, "arrived")
    .filter((mark) => mark.atMs >= finalCallMs - 1)
    .sort((left, right) => left.atMs - right.atMs)[0];
  const saveArrival = (() => {
    if (arrived === undefined) return undefined;
    const running = arrived.fields?.running ?? null;
    const steps = sessionMarks(processes, "step").sort((left, right) => left.atMs - right.atMs);
    const index = steps.findIndex((mark) => mark.atMs >= arrived.atMs);
    const step = steps[index];
    const after = index > 0 ? steps[index - 1].atMs : -Infinity;
    const stepWaitMs = step === undefined ? null : relative(step.atMs, arrived.atMs);
    const outcome = step?.fields.outcome;
    const prepares =
      step !== undefined &&
      spans.some(
        (mark) =>
          PREPARE_SPANS.test(mark.fields.name) &&
          mark.fields.startAtMs >= after &&
          mark.atMs <= step.atMs,
      );
    const clean = CLEAN_STEPS.has(outcome) || (TIP_STEPS.has(outcome) && !prepares);
    return {
      afterFinalCallMs: relative(arrived.atMs, finalCallMs),
      ...(read === undefined ? {} : { afterCallReadMs: relative(arrived.atMs, read.atMs) }),
      running,
      step: step === undefined ? null : { kind: step.fields.kind, outcome },
      stepWaitMs,
      notCleanWaitMs: step === undefined || clean ? null : stepWaitMs,
    };
  })();
  let arrival;
  if (read !== undefined) {
    const index = prepared.findIndex(
      (mark) => mark.fields.startAtMs <= read.atMs && mark.atMs >= read.atMs,
    );
    const running = prepared[index];
    const stages =
      running === undefined
        ? []
        : spans
            .filter(
              (mark) =>
                STAGE_SPANS.test(mark.fields.name) &&
                mark.fields.startAtMs >= running.fields.startAtMs - 0.5 &&
                mark.atMs <= running.atMs + 0.5,
            )
            .map((mark) => ({
              stage: mark.fields.name,
              startAfterArrivalMs: relative(mark.fields.startAtMs, read.atMs),
              endAfterArrivalMs: relative(mark.atMs, read.atMs),
              ms: +mark.fields.ms.toFixed(1),
            }));
    const next = prepared.find((mark) => mark.fields.startAtMs > read.atMs);
    arrival = {
      callReadAfterFinalCallMs: relative(read.atMs, finalCallMs),
      callReadAfterStreamMs: relative(read.atMs, streamStartMs),
      ...(running === undefined
        ? {
            running: null,
            ...(next === undefined
              ? {}
              : {
                  nextPreparation: rows[prepared.indexOf(next)].by,
                  nextStartAfterArrivalMs: relative(next.fields.startAtMs, read.atMs),
                }),
          }
        : {
            running: {
              row: index,
              by: rows[index].by,
              startAfterArrivalMs: relative(running.fields.startAtMs, read.atMs),
              leftMs: relative(running.atMs, read.atMs),
              stageAtArrival: stages
                .filter((stage) => stage.startAfterArrivalMs <= 0 && stage.endAfterArrivalMs >= 0)
                .map((stage) => ({ stage: stage.stage, leftMs: stage.endAfterArrivalMs })),
              stages,
            },
          }),
    };
  }
  return {
    prefixPreparations: prefixes.length,
    decodedCandidates: decoded,
    adoption,
    savePaint: saves.map((mark) => mark.fields.paint),
    ...(last === undefined
      ? {}
      : {
          lastPrefixMs: last.ms,
          // Positive: the last prefix started or was still preparing after the final call's send.
          lastPrefixStartAfterFinalCallMs: last.startAfterFinalCallMs,
          lastPrefixEndAfterFinalCallMs: last.endAfterFinalCallMs,
        }),
    ...(saved === undefined
      ? {}
      : { saveStartAfterFinalCallMs: relative(saved.fields.startAtMs, finalCallMs) }),
    ...(save === undefined
      ? {}
      : { saveWaitMs: save.startAfterFinalCallMs, savePrepareMs: save.ms }),
    repeated: prefixes.length > 0 && save !== undefined,
    ...(arrival === undefined ? {} : { arrival }),
    ...(saveArrival === undefined ? {} : { saveArrival }),
    rows,
    // Every marked agent-path span of the window (lower, prepare, save), from the final call.
    timeline: spans
      .filter((mark) => !STAGE_SPANS.test(mark.fields.name))
      .map((mark) => ({
        span: mark.fields.name,
        startAfterFinalCallMs: relative(mark.fields.startAtMs, finalCallMs),
        ms: +mark.fields.ms.toFixed(1),
      })),
  };
}

/** A window's renderer work from two `Performance.getMetrics` readings (cumulative seconds). */
function rendererDelta(before, after) {
  const ms = (name) => +((after[name] - before[name]) * 1000).toFixed(1);
  return {
    scriptMs: ms("ScriptDuration"),
    recalcStyleMs: ms("RecalcStyleDuration"),
    recalcStyles: after.RecalcStyleCount - before.RecalcStyleCount,
    layoutMs: ms("LayoutDuration"),
    layouts: after.LayoutCount - before.LayoutCount,
    taskMs: ms("TaskDuration"),
    nodes: after.Nodes,
    listeners: after.JSEventListeners,
    jsHeapUsedBytes: after.JSHeapUsedSize,
  };
}

/** First-load cost of one document: CDP network bytes and the renderer's script and task time. */
async function firstLoad(context, page, open) {
  const session = await context.newCDPSession(page);
  const requests = new Map();
  let lastEventMs = now();
  const row = (id) => {
    let value = requests.get(id);
    if (value === undefined) requests.set(id, (value = { decoded: 0 }));
    lastEventMs = now();
    return value;
  };
  session.on("Network.responseReceived", ({ requestId, type, response }) => {
    Object.assign(row(requestId), { type, url: response.url });
  });
  session.on("Network.dataReceived", ({ requestId, dataLength }) => {
    row(requestId).decoded += dataLength;
  });
  session.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
    row(requestId).encoded = encodedDataLength;
  });
  await session.send("Network.enable");
  await session.send("Performance.enable");
  const startedMs = now();
  await open();
  const visibleMs = now();
  // Network quiet for one second (a revision stream stays open and never finishes).
  while (now() - lastEventMs < 1_000 && now() - visibleMs < 15_000) await pause(100);
  const { metrics } = await session.send("Performance.getMetrics");
  await session.detach();
  const values = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
  const finished = [...requests.values()].filter((request) => request.encoded !== undefined);
  const byType = {};
  for (const request of finished) {
    const type = (byType[request.type ?? "Other"] ??= {
      requests: 0,
      transferredBytes: 0,
      decodedBytes: 0,
    });
    type.requests++;
    type.transferredBytes += request.encoded;
    type.decodedBytes += request.decoded;
  }
  return {
    method:
      "CDP Network.loadingFinished encodedDataLength (transferred, with headers) and dataReceived dataLength (decoded); Performance.getMetrics after one quiet second",
    visibleAfterNavigationMs: +(visibleMs - startedMs).toFixed(1),
    requests: finished.length,
    unfinishedRequests: requests.size - finished.length,
    transferredBytes: finished.reduce((sum, request) => sum + request.encoded, 0),
    decodedBytes: finished.reduce((sum, request) => sum + request.decoded, 0),
    byType,
    scriptDurationMs: +(values.ScriptDuration * 1000).toFixed(1),
    taskDurationMs: +(values.TaskDuration * 1000).toFixed(1),
    layoutDurationMs: +(values.LayoutDuration * 1000).toFixed(1),
    jsHeapUsedBytes: values.JSHeapUsedSize,
    nodes: values.Nodes,
  };
}

/**
 * Retained memory after the steady edits: every Node process's main thread runs two forced GCs on a
 * `heap-request` (see `preload.mjs`) and the browser document runs `HeapProfiler.collectGarbage`.
 * Worker threads answer the same request on their own timers.
 */
/** A main thread can answer before its workers collect, so resident size is read once all have. */
function residentAfterWorkers(pid, fallback) {
  try {
    const match = /^VmRSS:\s+(\d+) kB$/mu.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
    return match === null ? fallback : Number(match[1]) * 1024;
  } catch {
    return fallback;
  }
}

/**
 * One forced-GC sample of every live Node process (main thread) and, where the process reports its
 * live Workers, of each of those Workers. Results are keyed by process role and pid, Workers by
 * thread id; a Worker or process that did not answer is listed as missing.
 */
async function sampleProcesses(directory) {
  const requestId = `heap-${Date.now()}`;
  const expected = new Set();
  for (const file of readWork(directory).keys()) {
    const match = /^(\d+)-0\.ndjson$/u.exec(file);
    if (match === null) continue;
    try {
      process.kill(Number(match[1]), 0);
      expected.add(Number(match[1]));
    } catch {
      /* exited */
    }
  }
  await writeFile(join(directory, "heap-request"), requestId);
  const responses = new Map();
  const workers = new Map();
  const answered = () => {
    for (const name of readdirSync(directory)) {
      const match = /^heap-(\d+)(?:-(\d+))?\.json$/u.exec(name);
      if (match === null) continue;
      try {
        const body = JSON.parse(readFileSync(join(directory, name), "utf8"));
        if (body.requestId !== requestId) continue;
        if (match[2] === undefined) responses.set(body.pid, body);
        else workers.set(`${body.pid}-${body.threadId}`, body);
      } catch {
        /* being replaced */
      }
    }
  };
  const pending = () =>
    [...expected].some((pid) => !responses.has(pid)) ||
    [...responses.values()].some((body) =>
      (body.liveWorkers ?? []).some((id) => !workers.has(`${body.pid}-${id}`)),
    );
  // Counting buffers (`KARST_WORK_COUNT_BUFFERS=1`) takes the service several seconds.
  const deadline = now() + 60_000;
  let workersBy;
  while (now() < deadline) {
    answered();
    if (!pending()) break;
    if (workersBy === undefined && [...expected].every((pid) => responses.has(pid)))
      workersBy = now() + 15_000;
    if (workersBy !== undefined && now() > workersBy) break;
    await pause(100);
  }
  // Without worker tracking, Workers answer on their own timers and are not waited for beyond this.
  if ([...responses.values()].every((body) => body.liveWorkers === undefined)) {
    await pause(500);
    answered();
  }
  const processes = [...responses.values()]
    .map((body) => {
      const tracked = body.liveWorkers !== undefined;
      const threadIds = tracked
        ? [...body.liveWorkers]
        : [...workers.values()].filter((worker) => worker.pid === body.pid).map((w) => w.threadId);
      return {
        role: roleOf([{ argv1: body.argv1, threadId: 0 }]),
        pid: body.pid,
        heapUsed: body.heapUsed,
        heapTotal: body.heapTotal,
        external: body.external,
        arrayBuffers: body.arrayBuffers,
        rss: residentAfterWorkers(body.pid, body.rss),
        typedArrayCount: body.typedArrayCount,
        arrayBufferCount: body.arrayBufferCount,
        workers: threadIds
          .sort((a, b) => a - b)
          .map((threadId) => {
            const worker = workers.get(`${body.pid}-${threadId}`);
            return worker === undefined
              ? { threadId, missing: true }
              : {
                  threadId,
                  heapUsed: worker.heapUsed,
                  heapTotal: worker.heapTotal,
                  external: worker.external,
                  arrayBuffers: worker.arrayBuffers,
                };
          }),
      };
    })
    .sort((a, b) => a.role.localeCompare(b.role) || a.pid - b.pid);
  const missing = [...expected].filter((pid) => !responses.has(pid));
  return { requestId, processes, ...(missing.length > 0 ? { missingPids: missing } : {}) };
}

/** The headers that name the page's release; a program request must carry the current ones. */
const RELEASE_HEADERS = new Set([
  "x-karst-project-id",
  "x-karst-project-version",
  "x-karst-project-publication",
  "x-karst-project-revision",
  "x-karst-project-stylesheet",
]);
/** Headers the replaying client sets itself. */
const DROPPED_HEADERS = new Set(["host", "content-length", "connection", "accept-encoding"]);
const replayHeaders = (headers) =>
  Object.fromEntries(
    Object.entries(headers ?? {}).filter(
      ([name]) => !DROPPED_HEADERS.has(name) && !name.startsWith(":") && !RELEASE_HEADERS.has(name),
    ),
  );

/**
 * CPU seconds (utime + stime) of `pid` and its live descendants, from `/proc`: a process that
 * exited meanwhile is not counted.
 */
function treeCpuSeconds(pid) {
  const rows = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/u.test(name)) continue;
    let stat;
    try {
      stat = readFileSync(`/proc/${name}/stat`, "utf8");
    } catch {
      continue;
    }
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    rows.push({
      pid: Number(name),
      ppid: Number(fields[1]),
      // utime, stime, and cutime, cstime: the CPU of the children this process reaped.
      ticks: Number(fields[11]) + Number(fields[12]) + Number(fields[13]) + Number(fields[14]),
    });
  }
  const tree = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows)
      if (!tree.has(row.pid) && tree.has(row.ppid)) {
        tree.add(row.pid);
        grew = true;
      }
  }
  // USER_HZ is 100 on Linux.
  return rows.filter((row) => tree.has(row.pid)).reduce((sum, row) => sum + row.ticks, 0) / 100;
}

/**
 * `--helm-resources-poll`: run in the page, Helm's read of the Resources route every 2 s with the
 * page's client id, counted across documents in `sessionStorage`.
 */
function helmResourcesPoll() {
  const start = () => {
    if (globalThis.__w01HelmResources) return;
    globalThis.__w01HelmResources = true;
    // Helm's own reading (`readHelmClientId`): the bootstrap, else the attribute the shell left.
    const bootstrap = document.querySelector(
      "script[type='application/json'][data-project-bootstrap]",
    );
    const client = bootstrap?.textContent
      ? JSON.parse(bootstrap.textContent).browserClientId
      : document.documentElement.getAttribute("data-project-client");
    const count = (served) => {
      const state = JSON.parse(
        sessionStorage.getItem("w01-helm-resources") ?? '{"reads":0,"served":0}',
      );
      state.reads += 1;
      if (served) state.served += 1;
      sessionStorage.setItem("w01-helm-resources", JSON.stringify(state));
    };
    const read = async () => {
      let served = false;
      try {
        const response = await fetch("/__karst/project/resources", {
          headers: { "x-karst-project-client": client },
          cache: "no-store",
        });
        served = response.status === 200;
        await response.arrayBuffer();
      } catch {
        // Counted as a read without an answer.
      }
      count(served);
      setTimeout(() => void read(), 2_000);
    };
    void read();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

/** The service process's resident size and thread count, from `/proc` (no collection). */
function serviceResident(pid) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    return {
      atMs: now(),
      rssBytes: Number(/^VmRSS:\s+(\d+) kB$/mu.exec(status)?.[1]) * 1024,
      threads: Number(/^Threads:\s+(\d+)$/mu.exec(status)?.[1]),
    };
  } catch {
    return { atMs: now(), missing: true };
  }
}

/**
 * `--probe-serving`: the requests the prober replays, picked from the page's own captured traffic
 * (method, path, headers, body), each sent once first to record its status (`check`).
 *
 * Serving set (answered on serving without crossing): the `/p0` document; the UI
 * revision fetch the warm-up edit made; a published file the first load fetched; a `/_server` GET
 * (the page's query) and POST (`#button0`'s action); Helm's conversation list; the feed snapshot.
 * Program set (with `--program`): program `open` (each answer's activation released, untimed),
 * `styles`, `status`, `call`, `update`, `stream` against one activation of the prober's own, and a
 * `/m/` library fetch.
 */
async function probeSet(origin, captured, release, settings, warmUpFrom) {
  const answered = captured.filter(
    (row) => row.headers !== undefined && row.status !== undefined && row.status < 400,
  );
  const find = (test) => answered.find(test);
  const findLast = (test) => answered.findLast(test);
  // A captured request is replayed with the page's newest release headers.
  const asProbe = (kind, row, { drop = [], ...extra } = {}) =>
    row === undefined
      ? undefined
      : {
          kind,
          method: row.method,
          path: row.path,
          headers: Object.fromEntries(
            Object.entries(replayHeaders(row.headers)).filter(([name]) => !drop.includes(name)),
          ),
          ...(row.postData === undefined ? {} : { body: row.postData }),
          release: true,
          ...extra,
        };
  const clientRow = find((row) => row.headers["x-karst-project-client"] !== undefined);
  const base = replayHeaders(clientRow?.headers);
  const serving = [
    { kind: "document", method: "GET", path: "/p0", headers: { accept: "text/html" } },
    // The interpreted client's revision record, which a page reads to apply a revision.
    asProbe(
      "ui-revision",
      findLast((row) => row.method === "GET" && row.path === "/assets/client-revision.json"),
    ),
    // A content-addressed client data file of the publication (one of the 63 pages no edit
    // changes: the first load's last one).
    asProbe(
      "published-file",
      answered
        .filter(
          (row) =>
            row.method === "GET" &&
            row.atMs < warmUpFrom &&
            /^\/m\/b3-[0-9a-f]+\.json$/u.test(row.path),
        )
        .at(-1),
    ),
    asProbe(
      "server-get",
      find((row) => row.method === "GET" && row.path.startsWith("/_server")),
    ),
    // The action as a plain server-function POST: a single-flight one names the page's active
    // query keys, which a replay does not hold.
    asProbe(
      "server-post",
      find((row) => row.method === "POST" && row.path.startsWith("/_server")),
      { drop: ["x-single-flight", "x-karst-active-query-keys", "x-karst-submission-correlation"] },
    ),
    {
      kind: "helm-get",
      method: "GET",
      path: "/__karst/conversations",
      headers: { ...base, accept: "application/json" },
    },
    asProbe(
      "feed-snapshot",
      find((row) => row.method === "GET" && row.path.startsWith("/__karst/project/snapshot")),
    ) ?? {
      kind: "feed-snapshot",
      method: "GET",
      path: "/__karst/project/snapshot",
      headers: { ...base, accept: "application/json" },
    },
  ].filter((probe) => probe !== undefined);
  const a12 = [];
  if (settings.program) {
    const openRow = find((row) => row.path === "/__karst/program/open");
    const programHeaders = {
      ...replayHeaders(openRow?.headers ?? clientRow?.headers),
      "content-type": "application/json",
      "x-karst-interpreted-have": "none",
    };
    const post = (kind, path, body, extra = {}) => ({
      kind,
      method: "POST",
      path,
      headers: programHeaders,
      body: JSON.stringify(body),
      release: true,
      ...extra,
    });
    const callRow = find((row) => row.path === "/__karst/program/call");
    const stylesRow = find((row) => row.path === "/__karst/program/styles");
    a12.push(
      post(
        "open",
        "/__karst/program/open",
        { revision: 1, programId: PROGRAM_ID },
        { opens: true },
      ),
      stylesRow === undefined
        ? post("styles", "/__karst/program/styles", {
            epochId: "{epochId}",
            classes: ["font-bold", "text-sm"],
          })
        : { ...asProbe("styles", stylesRow), headers: programHeaders },
      post("status", "/__karst/program/status", { revision: 1, programIds: [PROGRAM_ID] }),
      ...(callRow === undefined
        ? []
        : [
            {
              ...asProbe("call", callRow),
              headers: programHeaders,
              body: JSON.stringify({
                ...JSON.parse(callRow.postData),
                activationId: "{activationId}",
              }),
              release: true,
              activation: true,
            },
          ]),
      post(
        "update",
        "/__karst/program/update",
        { revision: 1, activationId: "{activationId}" },
        { activation: true },
      ),
      post(
        "stream",
        "/__karst/program/stream",
        { revision: 1, activationId: "{activationId}" },
        { activation: true },
      ),
      // A module of the program's library closure: not in the publication, so the gateway asks
      // the activation owner (authoring) for it.
      ...[
        asProbe(
          "library",
          find(
            (row) =>
              row.method === "GET" &&
              row.atMs > (openRow?.atMs ?? 0) &&
              /^\/m\/b3-[0-9a-f]+\.js$/u.test(row.path),
          ),
        ),
      ].filter((probe) => probe !== undefined),
    );
  }
  // Each once, in order: the open's activation serves the activation probes, then is released.
  const check = [];
  let activationId;
  let epochId;
  for (const probe of [...serving, ...a12]) {
    const body =
      probe.body === undefined
        ? undefined
        : probe.body
            .replaceAll("{activationId}", activationId ?? "{activationId}")
            .replaceAll("{epochId}", epochId ?? "{epochId}");
    const startedMs = now();
    try {
      const response = await fetch(`${origin}${probe.path}`, {
        method: probe.method,
        headers: { ...probe.headers, ...(probe.release === true ? release : {}) },
        ...(body === undefined ? {} : { body }),
      });
      const text = await response.text();
      if (probe.opens === true) {
        activationId = /"activationId":"([^"]+)"/u.exec(text)?.[1] ?? activationId;
        epochId = /"epochId":"([^"]+)"/u.exec(text)?.[1] ?? epochId;
        // A library module the program's own closure names, which only its activation owner
        // serves; the page's first load fetched shell modules under `/m/` too.
        const named = text.match(/\/m\/b3-[0-9a-f]+\.js/gu);
        const library = a12.find((entry) => entry.kind === "library");
        if (named !== null && library !== undefined) {
          library.path = named[0];
          library.from = "open";
        } else if (named !== null)
          a12.push({ kind: "library", method: "GET", path: named[0], headers: base, from: "open" });
      }
      check.push({
        kind: probe.kind,
        method: probe.method,
        path: probe.path,
        status: response.status,
        ms: +(now() - startedMs).toFixed(1),
        ...(response.status >= 400 ? { body: text.slice(0, 300) } : {}),
      });
    } catch (error) {
      check.push({ kind: probe.kind, path: probe.path, error: String(error) });
    }
  }
  if (activationId !== undefined)
    await fetch(`${origin}/__karst/program/release`, {
      method: "POST",
      headers: { ...a12[0].headers, ...release },
      body: JSON.stringify({ revision: 1, activationIds: [activationId] }),
    }).catch(() => undefined);
  // The prober's requests carry the style epoch the check's open was answered with.
  for (const probe of a12)
    if (probe.body !== undefined && epochId !== undefined)
      probe.body = probe.body.replaceAll("{epochId}", epochId);
  return {
    serving,
    a12,
    check,
    captured: captured.map((row) => `${row.method} ${row.path} ${row.status ?? "-"}`),
  };
}

/** The service threads' event-loop delay files (`eld-<pid>-<threadId>.txt`), by thread. */
function eventLoopFiles(servicePid) {
  const files = {};
  for (const name of readdirSync(workDirectory)) {
    const match = /^eld-(\d+)-(\d+)\.txt$/u.exec(name);
    if (match !== null && Number(match[1]) === servicePid)
      files[`thread${match[2]}`] = readFileSync(join(workDirectory, name), "utf8");
  }
  return files;
}

/** A one-line digest of a sample for the console. */
function memoryLine(sample) {
  const mb = (bytes) => (bytes === undefined ? "?" : `${(bytes / 1048576).toFixed(1)}`);
  return sample.processes
    .map(
      (row) =>
        `${row.role}#${row.pid} heap ${mb(row.heapUsed)} rss ${mb(row.rss)} MB` +
        row.workers
          .map((w) =>
            w.missing === true
              ? ` [worker${w.threadId} MISSING]`
              : ` [worker${w.threadId} heap ${mb(w.heapUsed)} MB]`,
          )
          .join(""),
    )
    .join("; ");
}

async function retainedMemory(directory, context, page) {
  await pause(1_000);
  const { requestId, processes, missingPids } = await sampleProcesses(directory);
  const probe = await createBrowserLifetimeProbe(context, page);
  try {
    await probe.capture("retained-warmup");
    const sample = await probe.capture("retained");
    return {
      method: "forced GC (two gc() per Node thread; HeapProfiler.collectGarbage in the browser)",
      requestId,
      processes,
      ...(missingPids === undefined ? {} : { missingPids }),
      browser: {
        jsHeapUsedBytes: sample.jsHeapUsedBytes,
        jsHeapTotalBytes: sample.jsHeapTotalBytes,
        documents: sample.documents,
        nodes: sample.nodes,
      },
    };
  } finally {
    await probe.close().catch(() => undefined);
  }
}

/** The browser's outcome of a revision: applied in place, held, refused or a chosen reload. */
const BROWSER_OUTCOME =
  /^browser\.(revision-applied|revision-held|revision-refused|revision-terminal|reload-chosen)$/u;

/** When the HTTP probe first returns `probe.word` after `editMs`, polled every 25 ms. */
async function probeUntil(origin, probe, editMs) {
  let last = "no response";
  for (;;) {
    if (now() - editMs > 60_000) {
      throw new Error(
        `${probe.path} did not answer ${JSON.stringify(probe.word)} within 60 s; last: ${last.slice(0, 2000)}`,
      );
    }
    const atMs = now();
    try {
      const response = await fetch(`${origin}${probe.path}`, { headers: { accept: probe.accept } });
      const body = await response.text();
      if (response.ok && hasWord(body, probe.word)) return atMs;
      last = `${response.status} ${body}`;
    } catch (error) {
      last = String(error); /* the gateway is switching images */
    }
    await pause(25);
  }
}

/** The opening's handlers answer: a GET, a plain POST with its write and a mixed file's POST. */
async function httpCheck(origin) {
  const call = async (method, path) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        accept: "application/json",
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify({ name: `check ${path}` }) } : {}),
    });
    const body = await response.text();
    if (response.status !== 200)
      throw new Error(`${method} ${path} answered ${response.status}: ${body.slice(0, 1000)}`);
    return { method, path, status: response.status, body: JSON.parse(body) };
  };
  return [
    await call("GET", "/api/h0"),
    await call("POST", "/api/h0"),
    await call("POST", "/s0/m0"),
  ];
}

const settings = options(process.argv.slice(2));
const project = settings.reopen ?? join(settings.output, "project");
const workDirectory = join(settings.output, "work");
/** One allocation request, answered by every service thread: its answer file by thread. */
async function allocationRequest(id, action) {
  await writeFile(join(workDirectory, "allocation-request"), JSON.stringify({ id, action }));
  const targets = {};
  const deadline = now() + 30_000;
  for (const thread of serviceThreadsOf(boundaryMode)) {
    const target = join(workDirectory, `allocation-${id}.${thread}.json`);
    while (!existsSync(target)) {
      if (now() > deadline) throw new Error(`${thread}'s allocation profiler did not answer ${id}`);
      await pause(25);
    }
    const response = JSON.parse(readFileSync(target, "utf8"));
    if (response.error !== undefined) throw new Error(`${thread}: ${response.error}`);
    targets[thread] = target;
  }
  return targets;
}
const spare = settings.edits.includes("spare");
const filesAt = (revision) =>
  settings.routing === undefined
    ? withProgram(
        withArrows(
          projectFiles(
            settings.pages,
            revision,
            settings.executor,
            spare,
            settings.edits.some((edit) => FILES_EDIT_KINDS.includes(edit)),
            settings.edits.some((edit) => EXPORT_EDIT_KINDS.includes(edit)),
          ),
          settings.arrows,
          revision.arrows,
        ),
        settings.program,
      )
    : routedProjectFiles(settings.pages, settings.routing, settings.api, revision, spare);
/**
 * The packed release of HEAD (or `commit`), installed into a task-owned prefix: the CLI script the
 * service runs from. The install is reused per version and replaced atomically, so a failed one is
 * not kept.
 */
async function releaseServiceCli(commit) {
  const { buildLocalRelease } = await import(
    new URL("../../packages/karst/scripts/setup-local-release.mjs", import.meta.url)
  );
  process.stderr.write(`live-edit: building or reusing the local release of ${commit ?? "HEAD"}\n`);
  const release = await buildLocalRelease(commit === undefined ? {} : { commit });
  const prefix = join(REPOSITORY, ".karst/performance-work/release-prefix", release.version);
  const cli = join(prefix, "node_modules/karst/dist/bin.js");
  if (!existsSync(cli)) {
    const staging = `${prefix}.installing-${process.pid}`;
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    // npm refuses `--allow-scripts` in a project-scoped install: the release's bootstrap lifecycle
    // policy (`--allow-scripts=a,b`) goes into the prefix's `package.json#allowScripts` instead.
    const allowed = release.lifecyclePolicyArgument.replace(/^--allow-scripts=/u, "").split(",");
    await writeFile(
      join(staging, "package.json"),
      `${JSON.stringify({
        name: "live-edit-release-prefix",
        private: true,
        allowScripts: Object.fromEntries(
          allowed.filter((name) => name !== "").map((name) => [name, true]),
        ),
      })}\n`,
    );
    const { execFileSync } = await import("node:child_process");
    execFileSync(
      "npm",
      [
        "install",
        "--prefix",
        staging,
        "--no-audit",
        "--no-fund",
        // The release's cutoff (`npmGlobalReleaseInstallArguments`); an older release has none.
        ...(release.resolutionCutoff === undefined ? [] : ["--before", release.resolutionCutoff]),
        join(release.cache, "karst.tgz"),
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    await rm(prefix, { recursive: true, force: true });
    await rename(staging, prefix);
  }
  return { cli, version: release.version, prefix };
}

/**
 * A release-run project is created by the release's own `karst create` (npm, the local release
 * archive as its `karst` dependency, a lockfile, installed packages): an installed service refuses
 * a project no package manager owns (KST_DEPENDENCY_NOT_INSTALLED). The starter's sources and state are removed; the
 * generated project is written over the manifest, lockfile and packages that remain.
 */
async function createReleaseProject(cli, root) {
  const { execFileSync } = await import("node:child_process");
  execFileSync(process.execPath, [cli, "create", root, "--use-npm"], {
    cwd: dirname(root),
    stdio: ["ignore", "ignore", "inherit"],
  });
  const kept = new Set([
    "package.json",
    "package-lock.json",
    "node_modules",
    ".gitignore",
    ".npmrc",
  ]);
  for (const entry of readdirSync(root)) {
    if (!kept.has(entry)) await rm(join(root, entry), { recursive: true, force: true });
  }
}

const release =
  settings.service === "release" ? await releaseServiceCli(settings.releaseCommit) : undefined;
const serviceCli = release?.cli ?? SOURCE_CLI;
await mkdir(settings.output);
/** `ran` (this invocation warmed the release), `warm` (a marker says it is), `off` (`--no-warmup`). */
let warmUp;
if (release !== undefined && !settings.generateOnly) {
  const marker = join(release.prefix, ".live-edit-warm-up");
  const state = warmUpState(process.argv.slice(2));
  if (!settings.warmUp) warmUp = "off";
  else if (warmedUnder(marker, state)) warmUp = "warm";
  else {
    const output = join(settings.output, "warmup");
    const startedMs = now();
    const log = createWriteStream(join(settings.output, "warmup.log"));
    const warm = spawn(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        ...warmUpArguments(process.argv.slice(2)),
        "--output",
        output,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    warm.stdout.pipe(log, { end: false });
    warm.stderr.pipe(log, { end: false });
    const [code, signal] = await new Promise((done) =>
      warm.once("exit", (exitCode, signalCode) => done([exitCode, signalCode])),
    );
    await new Promise((done) => log.end(done));
    if (code !== 0) throw new Error(`warm-up run failed (${code ?? signal}); see ${output}`);
    await appendFile(marker, `${state}\n`);
    warmUp = "ran";
    process.stdout.write(
      `live-edit: warm-up run of release ${release.version} (not counted) in ${((now() - startedMs) / 1000).toFixed(1)} s: ${output}\n`,
    );
  }
  if (warmUp !== "ran")
    process.stdout.write(
      `live-edit: warm-up ${warmUp === "off" ? "off (--no-warmup)" : `skipped: release ${release.version} is warm`}\n`,
    );
}
if (settings.reopen === undefined) {
  if (release !== undefined) await createReleaseProject(release.cli, project);
  await writeProject(project, settings, filesAt(emptyRevision()));
}
if (settings.generateOnly) {
  process.stdout.write(
    `${JSON.stringify({ project, modules: Object.keys(filesAt(emptyRevision())).length })}\n`,
  );
  process.exit(0);
}
// The service's boundary mode: the caller's, else the native service default. The allocation
// profiles and heap snapshots cover each service thread (`serviceThreadsOf`).
const boundaryMode = process.env.KARST_BOUNDARY_MODE || "worker";
const report = {
  schema: "karst.live-edit-work.v1",
  startedAt: new Date().toISOString(),
  boundaryMode,
  modules:
    settings.routing === undefined
      ? 5 * settings.pages + 1
      : Object.keys(filesAt(emptyRevision())).length,
  ...(settings.routing === undefined
    ? {}
    : { routing: settings.routing, pages: settings.pages, apiFiles: settings.api }),
  delivery: settings.delivery,
  database: settings.database,
  executor: settings.executor,
  ...(settings.effectsAnalysis === undefined ? {} : { effectsAnalysis: settings.effectsAnalysis }),
  ...(settings.arrows === undefined ? {} : { arrows: settings.arrows }),
  runs: settings.runs,
  editGapMs: settings.editGapMs,
  finalIdleMs: settings.finalIdleMs,
  node: process.version,
  service: settings.service,
  sourceMode: settings.sourceMode,
  ...(settings.stream
    ? {
        stream:
          settings.streamChunks === undefined
            ? { chunkBytes: settings.streamChunkBytes, intervalMs: settings.streamIntervalMs }
            : { chunks: settings.streamChunks, intervalMs: settings.streamIntervalMs },
        ...(settings.streamSplit ? { streamSplit: true } : {}),
        ...(settings.streamMetadata ? { streamMetadata: true } : {}),
        ...(settings.lastAtMs === undefined ? {} : { lastAtMs: settings.lastAtMs }),
      }
    : {}),
  ...(release === undefined ? {} : { releaseVersion: release.version, warmUp }),
  checkoutHead: (await import("node:child_process"))
    .execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPOSITORY, encoding: "utf8" })
    .trim(),
  edits: {},
  ...(settings.memoryEvery === undefined
    ? {}
    : {
        memoryEvery: settings.memoryEvery,
        latencyEvidence: false,
        memorySamples: [],
      }),
};
if (settings.memoryEvery !== undefined) {
  process.stdout.write(
    "note: --memory-every forces GC between edits; latency in this run is not evidence. Measure latency in a separate run.\n",
  );
}
if (settings.service === "source") {
  // The service builds a stale source runtime before it opens the project (about 30 s after a
  // merge), inside the opening timer; under `--cpu-prof` the build's type checker also dies of
  // SIGPROF. Build it here, unprofiled, first.
  const { prepareStoredSourceRuntimeInChild } = await import(
    new URL("../../packages/karst/scripts/prepare-source-runtime.mjs", import.meta.url)
  );
  let built = false;
  let runtime;
  // A runtime built while the checkout changed is not kept, so the service would build again.
  for (let attempt = 1; runtime?.kept !== true; attempt += 1) {
    if (attempt > 3) throw new Error("the checkout kept changing while the source runtime built");
    runtime = await prepareStoredSourceRuntimeInChild((digest) => {
      built = true;
      process.stderr.write(`live-edit: building the source runtime for ${digest}\n`);
    });
  }
  process.stdout.write(
    `live-edit: source runtime ${built ? "built" : "reused"} before the timed opening (${runtime.sourceDigest})\n`,
  );
}
const serviceLog = createWriteStream(join(settings.output, "service.log"));
const port = await reservePort();
// The CLI's own re-exec would add this flag; `MALLOC_ARENA_MAX` below skips that re-exec. The
// service trims freed memory through FFI once idle, so without it a run keeps memory the product
// gives back.
const serviceFfiFlag =
  process.allowedNodeEnvironmentFlags.has("--experimental-ffi") &&
  !settings.serviceFlags.includes("--experimental-ffi")
    ? ["--experimental-ffi"]
    : [];
const child = spawn(
  process.execPath,
  [...serviceFfiFlag, ...settings.serviceFlags, serviceCli, "start", "--port", String(port)],
  {
    cwd: project,
    env: {
      ...process.env,
      NO_COLOR: "1",
      KARST_BOUNDARY_MODE: boundaryMode,
      NODE_OPTIONS: [
        `--import=${join(HERE, "preload.mjs")}`,
        ...(settings.allocationProfile ? [`--import=${join(HERE, "allocation-preload.mjs")}`] : []),
        ...(settings.cpuProfile
          ? [
              `--cpu-prof`,
              `--cpu-prof-dir=${join(settings.output, "cpu")}`,
              "--cpu-prof-interval=500",
            ]
          : []),
        ...(process.env.LIVE_EDIT_EXTRA_NODE_OPTIONS
          ? [process.env.LIVE_EDIT_EXTRA_NODE_OPTIONS]
          : []),
      ].join(" "),
      // Set here so `tools/karst-source.mjs` does not re-exec itself, which a `--cpu-prof` process
      // does not survive (SIGPROF); the value is the one that re-exec would set.
      MALLOC_ARENA_MAX: "2",
      KARST_WORK_OUTPUT: workDirectory,
      // History mode: each preparation and save of an agent call on the timeline (`preparations`).
      // `LIVE_EDIT_SPAN_MARKS` widens it (any mode), e.g. `.` for every span's start and end.
      ...(process.env.LIVE_EDIT_SPAN_MARKS
        ? { KARST_WORK_SPAN_MARKS: process.env.LIVE_EDIT_SPAN_MARKS }
        : settings.sourceMode === "history"
          ? { KARST_WORK_SPAN_MARKS: SOURCE_TARGET_SPAN_MARKS }
          : {}),
      // Streamed: the service's first read of each call (`preparations` `arrival`).
      ...(settings.stream ? { KARST_WORK_CALL_READ_MARKS: "1" } : {}),
      ...(settings.memoryEvery === undefined ? {} : { KARST_WORK_TRACK_WORKERS: "1" }),
      // `--probe-serving`: each service thread's event-loop delay (`preload.mjs`).
      ...(settings.probeServing ? { KARST_WORK_EVENT_LOOP: "1" } : {}),
      // `--boundary-timing`: the boundary channel's clone timing, a mark per message.
      ...(settings.boundaryTiming ? { KARST_WORK_MEASURE: "boundary-channel.clone" } : {}),
      ...(settings.snapshotAt.length === 0 ? {} : { KARST_WORK_SNAPSHOT_SCRIPT: serviceCli }),
      // A native preload for the service and its children only; the browser would refuse it.
      ...(process.env.LIVE_EDIT_SERVICE_LD_PRELOAD
        ? { LD_PRELOAD: process.env.LIVE_EDIT_SERVICE_LD_PRELOAD }
        : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
child.stdout.pipe(serviceLog, { end: false });
child.stderr.pipe(serviceLog, { end: false });
let browser;
let agent;
/** `--probe-serving`: the prober Worker, from the warm-up edit to the end of the edits. */
let prober;
const pageErrors = [];
const consoleProblems = [];
try {
  const startedMs = now();
  let opened;
  let controlSocket;
  while (opened === undefined) {
    // A death by signal leaves `exitCode` null; without this check startup waits 15 minutes.
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(
        `service exited (${child.exitCode ?? child.signalCode}) during startup; see service.log`,
      );
    if (now() - startedMs > 900_000) throw new Error("project did not serve within 15 minutes");
    // A long project path moves the socket to a short runtime directory; the service prints it.
    const printed = /^control: (\S+)$/mu.exec(
      existsSync(join(settings.output, "service.log"))
        ? readFileSync(join(settings.output, "service.log"), "utf8")
        : "",
    )?.[1];
    controlSocket = printed ?? join(project, ".karst/sockets/control.sock");
    const status = await inspect(controlSocket);
    if (
      status?.session?.head?.seq !== undefined &&
      status.promotion?.acceptedHead?.seq === status.session.head.seq
    ) {
      opened = status;
    } else await pause(250);
  }
  report.openingServedAfterLaunchMs = +(now() - startedMs).toFixed(1);
  // The prebuild above is current unless the checkout changed since; then the opening timed a build.
  if (
    readFileSync(join(settings.output, "service.log"), "utf8").includes(
      "source: building the runtime",
    )
  ) {
    report.openingIncludesRuntimeBuild = true;
    process.stderr.write(
      "live-edit: the service built the source runtime during the opening; openingServedAfterLaunchMs is not opening evidence\n",
    );
  }
  report.openingSeq = opened.session.head.seq;
  if (settings.sourceMode === "history") {
    const attachStartedMs = now();
    // A reopened project's history holds earlier runs' invocation ids: start past them.
    agent = await attachAgent(controlSocket, settings.reopen === undefined ? 0 : Date.now());
    report.agentAttachMs = +(now() - attachStartedMs).toFixed(1);
  }
  if (settings.program) {
    const createdMs = now();
    const created = await agent.call("source_edit", {
      target: { kind: "program", programId: PROGRAM_ID },
      basis: { kind: "program", intent: "create", head: null },
      files: Object.entries(programSources()).map(([path, source]) => ({
        kind: "write",
        path,
        source,
      })),
    });
    const failure = unsaved("program-create", "source_edit", { result: created });
    if (failure !== undefined) throw failure;
    report.programCreateMs = +(now() - createdMs).toFixed(1);
  }
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext();
  const browserMarks = [];
  const unloadSnapshots = [];
  await context.exposeBinding("__w01Mark", (_source, mark) => {
    browserMarks.push(mark);
  });
  await context.exposeBinding("__w01Unload", (_source, snapshot) => {
    unloadSnapshots.push(snapshot);
  });
  await context.addInitScript({ content: BROWSER_INIT });
  const page = await context.newPage();
  /** `--request-log`: each page request with its start and finish on the edit clock. */
  const requests = [];
  if (settings.requestLog) {
    const started = new Map();
    page.on("request", (request) => {
      const row = { method: request.method(), path: new URL(request.url()).pathname, atMs: now() };
      started.set(request, row);
      requests.push(row);
    });
    const finish = (request, failed) => {
      const row = started.get(request);
      if (row === undefined) return;
      started.delete(request);
      row.endMs = now();
      if (failed) row.failed = request.failure()?.errorText ?? "failed";
    };
    page.on("requestfinished", (request) => finish(request, false));
    page.on("requestfailed", (request) => finish(request, true));
  }
  /** `--probe-serving`: every page request with its headers and body, for the probe set. */
  const captured = [];
  /** The page's newest release headers, which program requests must carry. */
  let releaseHeaders = {};
  if (settings.probeServing) {
    const rows = new WeakMap();
    page.on("request", async (request) => {
      const row = {
        method: request.method(),
        path: `${new URL(request.url()).pathname}${new URL(request.url()).search}`,
        atMs: now(),
        postData: request.postData() ?? undefined,
      };
      captured.push(row);
      rows.set(request, row);
      row.headers = await request.allHeaders().catch(() => request.headers());
      const release = Object.fromEntries(
        Object.entries(row.headers).filter(([name]) => RELEASE_HEADERS.has(name)),
      );
      if (
        release["x-karst-project-revision"] !== undefined &&
        row.atMs >= (releaseHeaders.atMs ?? 0)
      ) {
        releaseHeaders = { atMs: row.atMs, headers: release };
        prober?.headers(release);
      }
    });
    page.on("response", (response) => {
      const row = rows.get(response.request());
      if (row !== undefined) row.status = response.status();
    });
  }
  page.on("pageerror", (error) => pageErrors.push(String(error?.message)));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()) && consoleProblems.length < 200) {
      consoleProblems.push(`${message.type()}: ${message.text().slice(0, 4000)}`);
    }
  });
  // A console resource error names no URL; record each failed response with its URL and body.
  page.on("response", async (response) => {
    if (response.status() < 400 || consoleProblems.length >= 200) return;
    const body = await response.text().catch(() => "");
    consoleProblems.push(
      `response ${response.status()} ${response.request().method()} ${response.url()}: ${body.slice(0, 1000)}`,
    );
  });
  const origin = `http://127.0.0.1:${port}`;
  report.firstLoad = await firstLoad(context, page, async () => {
    await page.goto(`${origin}${settings.routing === undefined ? "/p0" : "/s0/p0"}`);
    await page.locator("#title0").waitFor({ timeout: 60_000 });
  });
  // The page's renderer metrics per edit and, with `--browser-profile`, its CPU profile and trace.
  const renderer = await context.newCDPSession(page);
  await renderer.send("Performance.enable");
  const rendererMetrics = async () =>
    Object.fromEntries(
      (await renderer.send("Performance.getMetrics")).metrics.map(({ name, value }) => [
        name,
        value,
      ]),
    );
  if (settings.browserProfile) {
    await mkdir(join(settings.output, "cpu"), { recursive: true });
    await renderer.send("Profiler.enable");
    await renderer.send("Profiler.setSamplingInterval", { interval: 100 });
    report.latencyEvidence = false;
  }
  // The opening document's boot work: the browser sink's totals after the first load settles.
  report.firstLoadEndMs = now();
  report.firstLoad.browserWork = await page.evaluate(() => {
    const { counts, spans } = globalThis.__karstWorkSinkV1.snapshot();
    return { counts, spans };
  });
  if (settings.routing !== undefined) report.httpCheck = await httpCheck(origin);
  if (settings.stream) {
    // Hold the measured page: preview following never leaves a page whose control was edited.
    await page.evaluate(() => {
      document.body.appendChild(document.createElement("input")).id = "w01-hold";
    });
    await page.locator("#w01-hold").focus();
    await page.keyboard.press("x");
  }
  if (settings.probeServing) {
    // A server-function POST and, with a program, a program call to replay.
    await page.locator("#button0").click();
    if (settings.program) {
      await page
        .locator("#mtitle0")
        .waitFor({ timeout: 60_000 })
        .catch(async (error) => {
          const mount = await page
            .locator("#program")
            .innerText()
            .catch(() => "(no #program)");
          throw new Error(`the program did not mount; #program reads ${JSON.stringify(mount)}`, {
            cause: error,
          });
        });
      await page.locator("#mcall0").click();
      await page.locator("#mreply0").filter({ hasText: "server 0" }).waitFor({ timeout: 60_000 });
    }
    await pause(1_500);
  }
  report.serviceResident = [{ afterEdit: 0, ...serviceResident(child.pid) }];
  if (settings.helmResourcesPoll) {
    // In this document now and in every later one (an edit may replace it), as Helm runs in each.
    await page.addInitScript(helmResourcesPoll);
    await page.evaluate(helmResourcesPoll);
  }
  const treeCpuFrom = treeCpuSeconds(child.pid);
  const revision = emptyRevision();
  revision.crud = settings.crudStart;
  let seq = report.openingSeq;
  let editsApplied = 0;
  for (const kind of settings.edits) {
    const edit = settings.routing === undefined ? EDITS[kind] : ROUTED_EDITS[kind];
    const samples = [];
    for (let run = 0; run <= settings.runs; run++) {
      const previous = filesAt(revision);
      if (FILES_EDIT_KINDS.includes(kind)) revision.checkerBadge = kind === "files-checker";
      revision[kind]++;
      const id = `${kind}-${revision[kind]}`;
      const next = filesAt(revision);
      // New files first, so an edited importer never names a missing module.
      const written = [
        ...Object.keys(next).filter((path) => previous[path] === undefined),
        ...Object.keys(next).filter(
          (path) => previous[path] !== undefined && previous[path] !== next[path],
        ),
      ];
      const text = edit.text?.(revision[kind], revision);
      const probe = edit.probe?.(revision[kind]);
      const httpVisible =
        probe !== undefined && (probe.ssr !== true || settings.delivery === "ssr");
      await page.evaluate(
        ({ id, selector, text }) =>
          sessionStorage.setItem("w01-expect", JSON.stringify({ id, selector, text })),
        { id, selector: edit.selector ?? "#none", text: text ?? "\u0000" },
      );
      const countsFromMs = now();
      const browserBefore = await page.evaluate(() => ({
        origin: performance.timeOrigin,
        snapshot: globalThis.__karstWorkSinkV1.snapshot(),
      }));
      // History mode: the agent call that makes the edit (read outside the window).
      const tool = kind === "crud" ? "application_write" : "source_edit";
      const args =
        agent === undefined
          ? undefined
          : {
              ...(kind === "crud"
                ? crudWrite(revision[kind], await titleAddress(agent))
                : {
                    files: FILES_EDIT_KINDS.includes(kind)
                      ? filesCall(previous, next, kind)
                      : sourceEditFiles(previous, next, written),
                  }),
              // `--stream-metadata`: streamed after the last entry (#1435's Wm).
              ...(settings.streamMetadata ? { metadata: { title: `Streamed ${id}` } } : {}),
            };
      await pause(settings.editGapMs);
      if (settings.allocationProfile) await allocationRequest(`${id}-start`, "start");
      if (settings.browserProfile) {
        await browser.startTracing(page, {
          categories: [
            "devtools.timeline",
            "disabled-by-default-devtools.timeline",
            "blink.user_timing",
            "v8.execute",
          ],
        });
        await renderer.send("Profiler.start");
      }
      const rendererBefore = await rendererMetrics();
      // Streamed: `editMs` is the final call's send, `windowMs` the stream's start; otherwise both
      // are the call's send (or the file write's start).
      const windowMs = now();
      const streamed = settings.stream
        ? await streamCall(agent, tool, args, {
            chunks: settings.streamChunks,
            chunkBytes: settings.streamChunkBytes,
            intervalMs: settings.streamIntervalMs,
            split: settings.streamSplit,
            hold:
              LAST_AT_KINDS.has(kind) && settings.lastAtMs !== undefined
                ? lastEntryHold(args, settings.lastAtMs)
                : undefined,
          })
        : undefined;
      const editMs = streamed?.timeline.finalCallAtMs ?? windowMs;
      // History mode: the call's reply, once it arrives.
      let returned;
      const call = (streamed?.reply ?? agent?.call(tool, args))?.then(
        (result) => {
          returned = { result, atMs: now() };
        },
        (error) => {
          returned = { error, atMs: now() };
        },
      );
      if (agent === undefined) {
        for (const path of written) {
          await mkdir(dirname(join(project, path)), { recursive: true });
          await writeFile(join(project, path), next[path]);
        }
      }
      let serving;
      while (serving === undefined) {
        if (now() - editMs > 60_000) throw new Error(`${id} was not served within 60 s`);
        const refused = returned === undefined ? undefined : unsaved(id, tool, returned);
        if (refused !== undefined) throw refused;
        serving = milestone(workDirectory, "serving", editMs);
        if (serving === undefined) await pause(25);
      }
      while (call !== undefined && returned === undefined) {
        if (now() - editMs > 60_000) throw new Error(`${id}: ${tool} did not reply within 60 s`);
        await pause(25);
      }
      const failure = returned === undefined ? undefined : unsaved(id, tool, returned);
      if (failure !== undefined) throw failure;
      // A CSR page keeps its loaded query value across a server edit: no text shows that revision.
      const textVisible = text !== undefined && !(kind === "server" && settings.delivery === "csr");
      if (textVisible)
        await page.locator(edit.selector).filter({ hasText: text }).waitFor({ timeout: 60_000 });
      const visibleMs = textVisible
        ? Number(await page.evaluate((id) => sessionStorage.getItem(`w01-visible-${id}`), id))
        : httpVisible
          ? await probeUntil(origin, probe, editMs)
          : undefined;
      // An edit no DOM text shows need not reach the open document; its outcome is read after the window.
      let applied;
      while (text !== undefined && applied === undefined) {
        if (now() - editMs > 60_000)
          throw new Error(`${id} was not applied in the browser within 60 s`);
        applied = browserMarks.find(
          (mark) => mark.name === "browser.revision-applied" && mark.atMs >= editMs,
        );
        if (applied === undefined) await pause(25);
      }
      // Let trailing admission, delivery and browser work finish inside the window.
      let quietSince = now();
      let lastSize = -1;
      while (now() - quietSince < 1_000 && now() - editMs < 20_000) {
        const size = [...readWork(workDirectory).values()].reduce(
          (sum, lines) => sum + lines.length,
          0,
        );
        if (size !== lastSize) {
          lastSize = size;
          quietSince = now();
        }
        await pause(150);
      }
      const endMs = now();
      const rendererAfter = await rendererMetrics();
      if (settings.browserProfile) {
        const { profile } = await renderer.send("Profiler.stop");
        await writeFile(
          join(settings.output, "cpu", `browser-${id}.cpuprofile`),
          JSON.stringify(profile),
        );
        await writeFile(
          join(settings.output, "cpu", `browser-${id}.trace.json`),
          await browser.stopTracing(),
        );
      }
      applied ??= browserMarks.find(
        (mark) => BROWSER_OUTCOME.test(mark.name) && mark.atMs >= editMs && mark.atMs <= endMs,
      );
      const allocationProfile = settings.allocationProfile
        ? await allocationRequest(`${id}-stop`, "stop")
        : undefined;
      const browserAfter = await page.evaluate(() => ({
        origin: performance.timeOrigin,
        snapshot: globalThis.__karstWorkSinkV1.snapshot(),
      }));
      const countsToMs = now();
      const reloaded = browserAfter.origin !== browserBefore.origin;
      const browserDelta = workDelta(
        reloaded ? undefined : browserBefore.snapshot,
        browserAfter.snapshot,
      );
      // A reload splits the window: the replaced document's work up to its pagehide, when delivered.
      const replaced = unloadSnapshots.filter((snapshot) => snapshot.atMs >= windowMs).at(-1);
      const processes = windowWork(workDirectory, windowMs, endMs, editMs);
      const stream =
        streamed === undefined
          ? undefined
          : (() => {
              const { startAtMs, finalCallAtMs, ...timeline } = streamed.timeline;
              const published = Object.values(processes)
                .flatMap((row) => row.marks)
                .filter((mark) => mark.name === "project-service.preview-published")
                .map((mark) => mark.atMs);
              const visibleBy = (() => {
                if (visibleMs === undefined) return null;
                const marks = browserMarks.filter(
                  (mark) => mark.atMs >= windowMs && mark.atMs <= visibleMs,
                );
                const preview = marks.findLast((mark) => mark.name === "browser.preview-applied");
                if (preview === undefined) return "release";
                return marks.some(
                  (mark) => mark.name === "browser.revision-applied" && mark.atMs > preview.atMs,
                )
                  ? "release"
                  : "preview";
              })();
              const lastPublished =
                visibleMs === undefined
                  ? undefined
                  : published.filter((atMs) => atMs <= visibleMs).at(-1);
              return {
                ...timeline,
                streamStartAtMs: startAtMs,
                streamStartToServingMs: +(serving.atMs - startAtMs).toFixed(1),
                ...(returned === undefined
                  ? {}
                  : { streamStartToReturnedMs: +(returned.atMs - startAtMs).toFixed(1) }),
                streamStartToVisibleMs:
                  visibleMs === undefined ? null : +(visibleMs - startAtMs).toFixed(1),
                // Each preview publication, from the final call (negative: before it).
                previewsPublishedAfterFinalCallMs: published.map(
                  (atMs) => +(atMs - finalCallAtMs).toFixed(1),
                ),
                visibleBy,
                publishToVisibleMs:
                  lastPublished === undefined ? null : +(visibleMs - lastPublished).toFixed(1),
                previewCounts: windowCounts(processes, /preview/u),
                preparations: preparations(processes, startAtMs, finalCallAtMs),
              };
            })();
      const sample = {
        id,
        warmup: run === 0,
        editAtMs: editMs,
        ...(stream === undefined ? {} : { stream }),
        ...(returned === undefined
          ? {}
          : { editToReturnedMs: +(returned.atMs - editMs).toFixed(1) }),
        ...(allocationProfile === undefined ? {} : { allocationProfile }),
        editToServingMs: +(serving.atMs - editMs).toFixed(1),
        // The edit in flight, absolute: from its stream's (or call's) start to the last of its
        // serving, reply, visible text and browser outcome (`--probe-serving` windows).
        flight: {
          fromAtMs: windowMs,
          toAtMs: Math.max(serving.atMs, returned?.atMs ?? 0, visibleMs ?? 0, applied?.atMs ?? 0),
        },
        servingSeq: serving.fields?.seq,
        editToVisibleMs: visibleMs === undefined ? null : +(visibleMs - editMs).toFixed(1),
        editToAppliedMs: applied === undefined ? null : +(applied.atMs - editMs).toFixed(1),
        ...(settings.requestLog
          ? {
              requests: requests
                .filter((row) => row.atMs >= windowMs)
                .map(({ atMs, endMs, ...row }) => ({
                  ...row,
                  afterEditMs: +(atMs - editMs).toFixed(1),
                  ...(endMs === undefined ? {} : { endAfterEditMs: +(endMs - editMs).toFixed(1) }),
                })),
            }
          : {}),
        appliedPath: applied?.fields?.path,
        ...(settings.routing === undefined
          ? {}
          : { written, browserOutcome: applied?.name ?? null }),
        reloaded,
        browser: {
          ...browserDelta,
          renderer: rendererDelta(rendererBefore, rendererAfter),
          ...(reloaded
            ? {
                replacedDocument:
                  replaced === undefined
                    ? "not-delivered"
                    : workDelta(browserBefore.snapshot, replaced),
              }
            : {}),
          marks: browserMarks
            .filter((mark) => mark.atMs >= windowMs && mark.atMs <= endMs)
            .map((mark) => ({ ...mark, afterEditMs: +(mark.atMs - editMs).toFixed(1) })),
        },
        processes,
      };
      // Bytes hashed in the window: every process, the browser, and a replaced document's work.
      sample.hashedBytes =
        Object.values(sample.processes).reduce((sum, row) => sum + hashedBytes(row.counts), 0) +
        hashedBytes(sample.browser.counts) +
        (sample.browser.replacedDocument && sample.browser.replacedDocument !== "not-delivered"
          ? hashedBytes(sample.browser.replacedDocument.counts)
          : 0);
      sample.routeWork = routeWork(sample.processes);
      sample.serverReads = serverReads(
        settings.requestLog
          ? requests.filter((row) => row.atMs >= countsFromMs && row.atMs <= countsToMs)
          : undefined,
        sample.browser,
        sample.processes,
      );
      sample.serverReads.liveAtEnd = liveBindingsAt(workDirectory, countsToMs);
      if (sample.servingSeq !== seq + 1) {
        sample.seqWarning = `expected seq ${seq + 1}, served ${sample.servingSeq}`;
      }
      if (sample.servingSeq !== undefined) seq = sample.servingSeq;
      samples.push(sample);
      editsApplied++;
      process.stdout.write(
        `${id}: serving ${sample.editToServingMs} ms,${
          returned === undefined ? "" : ` returned ${sample.editToReturnedMs} ms,`
        } visible ${sample.editToVisibleMs} ms, applied ${sample.editToAppliedMs} ms (${sample.appliedPath}), hashed ${sample.hashedBytes} B${
          settings.routing === undefined
            ? ""
            : ` ${sample.browserOutcome ?? "no browser outcome"} ${JSON.stringify(sample.routeWork)}`
        }\n`,
      );
      {
        const reads = sample.serverReads;
        process.stdout.write(
          `${id}: /_server GET ${reads.requests ?? "-"} logged, ${reads.sent} sent, ${reads.attributed} attributed ${JSON.stringify(reads.page)}; bindings ${JSON.stringify(reads.bindings)}; service ${JSON.stringify(reads.service)}; host live bindings ${reads.liveAtEnd} at the window's end\n`,
        );
      }
      if (stream !== undefined) {
        const prepared = stream.preparations;
        const savePaint = prepared.savePaint;
        process.stdout.write(
          `${id}: stream ${stream.argumentBytes} B in ${stream.deltas} deltas over ${stream.finalCallAfterStartMs} ms; stream start → serving ${stream.streamStartToServingMs} ms, visible ${stream.streamStartToVisibleMs} ms; visible by ${stream.visibleBy}, publish → visible ${stream.publishToVisibleMs ?? "-"} ms; save paint ${savePaint.length === 0 ? "none" : savePaint.join(", ")}; previews published at ${JSON.stringify(stream.previewsPublishedAfterFinalCallMs)} ms from the final call; ${prepared.prefixPreparations} prefix preparations (last ${prepared.lastPrefixMs ?? "-"} ms, from ${prepared.lastPrefixStartAfterFinalCallMs ?? "-"} to ${prepared.lastPrefixEndAfterFinalCallMs ?? "-"} ms after the final call); the save prepared after ${prepared.saveWaitMs ?? "-"} ms for ${prepared.savePrepareMs ?? "-"} ms; repeated ${prepared.repeated}\n`,
        );
        const running = prepared.arrival?.running;
        process.stdout.write(
          `${id}: decoded ${JSON.stringify(prepared.decodedCandidates)}; adoption ${JSON.stringify(prepared.adoption)}; save span ${prepared.saveStartAfterFinalCallMs ?? "-"} ms after the final call; ${
            stream.held === undefined
              ? ""
              : `last entry sent ${stream.held.sentAfterStartMs} ms after start (asked ${stream.held.dueAfterStartMs}); `
          }call read ${prepared.arrival?.callReadAfterFinalCallMs ?? "-"} ms after its send; at the read ${
            running === undefined
              ? "-"
              : running === null
                ? "no preparation running"
                : `${running.by} row ${running.row} running, ${running.leftMs} ms left, in ${JSON.stringify(running.stageAtArrival)}`
          }; save arrived ${prepared.saveArrival?.afterFinalCallMs ?? "-"} ms after the final call (${prepared.saveArrival?.running ?? "-"}; step ${
            prepared.saveArrival?.step == null
              ? "-"
              : `${prepared.saveArrival.step.kind} ${prepared.saveArrival.step.outcome}`
          }, step wait ${prepared.saveArrival?.stepWaitMs ?? "-"} ms, not-clean wait ${prepared.saveArrival?.notCleanWaitMs ?? "-"} ms)\n`,
        );
        process.stdout.write(
          `${id}: preparations ${prepared.rows.map((row) => `${row.by} ${row.span.replace("project-service.source-target.", "")} ${row.startAfterFinalCallMs}..${row.endAfterFinalCallMs}`).join(", ")} ms from the final call\n`,
        );
      }
      report.serviceResident.push({ afterEdit: editsApplied, id, ...serviceResident(child.pid) });
      if (
        settings.probeServing &&
        prober === undefined &&
        run === 0 &&
        kind === settings.edits.at(-1)
      ) {
        report.probe = await probeSet(
          origin,
          captured,
          releaseHeaders.headers ?? {},
          settings,
          samples[0].flight.fromAtMs,
        );
        prober = startServingProber(origin);
        prober.headers(releaseHeaders.headers ?? {});
        prober.start([
          { name: "serving", everyMs: settings.probeEveryMs, probes: report.probe.serving },
          { name: "a12", everyMs: 20, probes: report.probe.a12 },
        ]);
        const idleFromMs = now();
        await pause(settings.probeIdleMs);
        report.probe.idle = [[idleFromMs, now()]];
      }
      if (settings.memoryEvery !== undefined && editsApplied % settings.memoryEvery === 0) {
        const memory = {
          afterEdit: editsApplied,
          id,
          ...(await sampleProcesses(workDirectory)),
        };
        report.memorySamples.push(memory);
        process.stdout.write(`memory after edit ${editsApplied} (${id}): ${memoryLine(memory)}\n`);
      }
      // One service thread at a time, so two snapshots never build at once.
      for (const thread of settings.snapshotAt.includes(editsApplied)
        ? serviceThreadsOf(boundaryMode)
        : []) {
        const name = `e${editsApplied}.${thread}`;
        await writeFile(join(workDirectory, "snapshot-request"), name);
        const done = join(workDirectory, `snapshot-done-${name}`);
        const deadline = now() + 1_200_000;
        while (!existsSync(done)) {
          if (now() > deadline) throw new Error(`heap snapshot ${name} did not finish`);
          await pause(500);
        }
        process.stdout.write(
          `heap snapshot of ${thread} after edit ${editsApplied}: ${readFileSync(done, "utf8")}\n`,
        );
      }
    }
    report.edits[kind] = samples;
  }
  const serviceCpuS = treeCpuSeconds(child.pid);
  report.serviceTreeCpuS = +(serviceCpuS - treeCpuFrom).toFixed(2);
  report.serviceCpuS = +serviceCpuS.toFixed(2);
  if (settings.helmResourcesPoll)
    report.helmResourcesPoll = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("w01-helm-resources") ?? "null"),
    );
  if (prober !== undefined) {
    const idleFromMs = now();
    await pause(settings.probeIdleMs);
    report.probe.idle.push([idleFromMs, now()]);
    const { results, unanswered } = await prober.stop();
    prober = undefined;
    report.probe.unanswered = unanswered;
    report.probe.requests = results.length;
    await writeFile(
      join(settings.output, "probe.ndjson"),
      results.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
    report.probe.summary = probeSummary(
      report.probe.idle,
      Object.values(report.edits)
        .flat()
        .filter((sample) => !sample.warmup)
        .map((sample) => [sample.flight.fromAtMs, sample.flight.toAtMs]),
      results,
      eventLoopFiles(child.pid),
    );
    process.stdout.write(`probe: ${JSON.stringify(report.probe.summary)}\n`);
  }
  await pause(settings.finalIdleMs);
  try {
    report.retainedMemory = await retainedMemory(workDirectory, context, page);
  } catch (error) {
    report.retainedMemory = { error: error instanceof Error ? error.stack : String(error) };
  }
  report.outcome = "measured";
} catch (error) {
  report.outcome = "failed";
  report.error = error instanceof Error ? error.stack : String(error);
  process.exitCode = 1;
} finally {
  report.pageErrors = pageErrors;
  report.consoleProblems = consoleProblems;
  await prober?.terminate();
  await browser?.close();
  await agent?.close().catch(() => undefined);
  if (child.exitCode === null) {
    child.kill("SIGINT");
    await Promise.race([new Promise((done) => child.once("exit", done)), pause(15_000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  await new Promise((done) => serviceLog.end(done));
  report.finishedAt = new Date().toISOString();
  await writeFile(join(settings.output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify({ output: settings.output, outcome: report.outcome, error: report.error })}\n`,
  );
}
