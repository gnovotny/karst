#!/usr/bin/env node
/**
 * Garbage collection per edit and per thread of a `live-edit.mjs` run.
 *
 *   node tools/work-counters/gc-report.mjs RUN_DIR [--json] [--majors]
 *
 * For each edit kind's warm samples it reports, per thread, the collections inside the edit →
 * serving window (for a streamed edit also inside stream start → serving): scavenges and
 * mark-compacts per edit with their pause, the mean and largest pause, and per edit the serving
 * time, the save's part of it (`--stream`), the authoring thread's pause and whether a
 * mark-compact fell inside it.
 *
 * Two sources:
 * - the `gc` marks every thread records (`preload.mjs`, pauses of 0.2 ms or more, placed by
 *   `startAtMs`, not by when the observer ran), in every run;
 * - V8's own line per collection in `service.log`, when the run loaded `gc-trace-preload.mjs`
 *   (`LIVE_EDIT_EXTRA_NODE_OPTIONS=--import=<it>`), for the service process's isolates. Each isolate is matched to a thread by the clock offset most of
 *   its collections share with that thread's marks. It adds the bytes promoted and survived per
 *   scavenge, the semi-space capacity, and for a mark-compact the incremental marking steps this
 *   thread ran before the pause (`incremental`, spread over `incremental_walltime_duration`) and
 *   the helper threads' marking time (`background.mark`); a `gc` mark shows only the start of
 *   incremental marking.
 *
 * Which pauses delay the edit: in `worker` boundary mode the authoring Worker (`karst-authoring`)
 * prepares and commits the edit, so its pauses in the window are on the critical path. The host
 * child's count only while the edit waits on it (`hostOnPath`: inside a
 * `project-service.successor-admission` or `successor-host-activate` interval). Other threads'
 * pauses run beside the edit unless it happens to wait on them.
 *
 * `--majors` lists every mark-compact of the traced isolate with the most collections (the
 * authoring Worker) with its phases. Pause times grow under machine load; counts, promoted and
 * survived bytes do not.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { AUTHORING_THREAD } from "./service-thread.mjs";

const directory = process.argv[2];
if (directory === undefined || directory.startsWith("--")) {
  process.stderr.write("usage: gc-report.mjs RUN_DIR [--json] [--majors]\n");
  process.exit(2);
}
const asJson = process.argv.includes("--json");
const report = JSON.parse(readFileSync(join(directory, "report.json"), "utf8"));
const work = join(directory, "work");
const AUTHORING = `service/${AUTHORING_THREAD}`;
const HOST = "host-child/main";

/** Every thread's marks: `{ key, role, pid, marks, gc: [{ kind, startAtMs, durationMs }] }`. */
const threads = [];
for (const name of readdirSync(work)) {
  if (!name.endsWith(".ndjson")) continue;
  const text = readFileSync(join(work, name), "utf8");
  const lines = text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (lines.length === 0) continue;
  const first = lines[0];
  const argv1 = first.argv1 ?? "";
  const worker = first.threadId === 0 ? "/main" : `/worker${first.threadId}`;
  const role =
    first.threadName === AUTHORING_THREAD
      ? AUTHORING
      : argv1.endsWith("tools/karst-source.mjs") || argv1.endsWith("node_modules/karst/dist/bin.js")
        ? `service${worker}`
        : argv1.includes("host-child") || argv1.includes("app-host")
          ? `host-child${worker}`
          : `${argv1.split("/").at(-1)}${worker}`;
  const marks = lines.flatMap((line) => line.marks ?? []);
  threads.push({
    key: name,
    role,
    pid: first.pid,
    marks,
    gc: marks.filter((mark) => mark.name === "gc").map((mark) => mark.fields),
    spans: marks.filter((mark) => mark.name === "span").map((mark) => mark.fields),
  });
}

/** V8's trace lines of the service process by isolate: `[pid:0xisolate:n] T ms: GC: {...}`. */
const isolates = new Map();
const segments = new Map();
const logFile = join(directory, "service.log");
if (existsSync(logFile)) {
  for (const line of readFileSync(logFile, "utf8").split("\n")) {
    const match = /^\[(\d+):(0x[0-9a-f]+):\d+\]\s+(\d+) ms: GC: (\{.*\})\s*$/u.exec(line);
    if (match === null) continue;
    let fields;
    try {
      fields = JSON.parse(match[4]);
    } catch {
      continue;
    }
    // A later Worker's isolate can reuse an address; its clock restarts, so it is a new segment.
    const base = `${match[1]}:${match[2]}`;
    let segment = segments.get(base) ?? 0;
    const endMs = Number(match[3]);
    const previous = isolates.get(`${base}#${segment}`)?.events.at(-1);
    if (previous !== undefined && endMs < previous.endMs - 50) {
      segment += 1;
      segments.set(base, segment);
    }
    const key = `${base}#${segment}`;
    if (!isolates.has(key)) isolates.set(key, { pid: Number(match[1]), events: [] });
    isolates.get(key).events.push({ endMs, ...fields });
  }
}
// One thread per isolate: the trace counts ms from the isolate's start and prints at a
// collection's end, a mark carries the epoch time of its start. The offset most pairs of equal
// pause agree on (to 4 ms) names the thread; the pairs with the most agreement are taken first.
const pairs = [];
for (const [key, isolate] of isolates) {
  const events = isolate.events.filter((event) => event.pause >= 0.3).slice(0, 400);
  for (const thread of threads) {
    if (thread.pid !== isolate.pid || thread.gc.length === 0) continue;
    const votes = new Map();
    for (const event of events)
      for (const mark of thread.gc) {
        if (Math.abs(mark.durationMs - event.pause) > Math.max(0.3, event.pause * 0.25)) continue;
        const offset = Math.round((mark.startAtMs + mark.durationMs - event.endMs) / 4);
        votes.set(offset, (votes.get(offset) ?? 0) + 1);
      }
    let best;
    for (const [offset, count] of votes)
      if (best === undefined || count > best.count) best = { offsetMs: offset * 4, count };
    if (best !== undefined) pairs.push({ key, isolate, thread, ...best });
  }
}
pairs.sort((a, b) => b.count - a.count);
for (const pair of pairs) {
  if (pair.isolate.matched || pair.thread.trace !== undefined || pair.count < 2) continue;
  pair.isolate.matched = true;
  pair.thread.trace = pair.isolate.events.map((event) => ({
    ...event,
    startAtMs: event.endMs + pair.offsetMs - event.pause,
  }));
  pair.thread.isolate = `${pair.key}, ${pair.count} of ${pair.isolate.events.length} collections matched`;
}

const round = (value, digits = 1) => (value === null ? null : +value.toFixed(digits));
const mib = (bytes) => bytes / 2 ** 20;
const mean = (values) =>
  values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;
const median = (values) => {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** One thread's collections overlapping [from, to]; a pause counts only its part inside. */
function windowGc(thread, from, to) {
  const row = { scavenges: 0, scavengeMs: 0, majors: 0, majorMs: 0, otherMs: 0, pauseMs: 0 };
  for (const mark of thread.gc) {
    const end = mark.startAtMs + mark.durationMs;
    if (end < from || mark.startAtMs > to) continue;
    const inside = Math.min(end, to) - Math.max(mark.startAtMs, from);
    if (mark.kind === "minor") {
      row.scavenges += 1;
      row.scavengeMs += inside;
    } else if (mark.kind === "major") {
      row.majors += 1;
      row.majorMs += inside;
    } else row.otherMs += inside;
    row.pauseMs += inside;
  }
  if (thread.trace === undefined) return row;
  const trace = {
    promoted: 0,
    survived: 0,
    allocated: 0,
    semiSpace: 0,
    incrementalMs: 0,
    backgroundMarkMs: 0,
  };
  for (const event of thread.trace) {
    // A mark-compact's incremental marking ran in steps over the wall time before its pause: the
    // share of that time inside the window counts, whether or not the pause does.
    if (event.is_incremental === true && (event.incremental_walltime_duration ?? 0) > 0) {
      const markFrom = event.startAtMs - event.incremental_walltime_duration;
      const overlap = Math.min(event.startAtMs, to) - Math.max(markFrom, from);
      if (overlap > 0) {
        const share = overlap / event.incremental_walltime_duration;
        trace.incrementalMs += (event.incremental ?? 0) * share;
        trace.backgroundMarkMs += (event["background.mark"] ?? 0) * share;
      }
    }
    if (event.startAtMs + event.pause < from || event.startAtMs > to) continue;
    if (event.gc === "s") {
      trace.promoted += event.promoted ?? 0;
      trace.survived += event.new_space_survived ?? 0;
    }
    trace.allocated += event.allocated ?? 0;
    trace.semiSpace = Math.max(trace.semiSpace, event.new_space_capacity ?? 0);
  }
  return { ...row, trace };
}

const authoring = threads.find((thread) => thread.role === AUTHORING);
const host = threads.find((thread) => thread.role === HOST);
/** When an edit waits on the host child: its admission and activation intervals. */
const hostWaits = [];
for (const name of [
  "project-service.successor-admission",
  "project-service.successor-host-activate",
]) {
  let start;
  for (const mark of host?.marks ?? []) {
    if (mark.name === `${name}.start`) start = mark.atMs;
    else if (mark.name === `${name}.finish` && start !== undefined) {
      hostWaits.push([start, mark.atMs]);
      start = undefined;
    }
  }
}

const out = {
  directory,
  boundaryMode: report.boundaryMode,
  threads: Object.fromEntries(
    threads
      .filter((thread) => thread.gc.length > 0)
      .map((thread) => [
        `${thread.role} ${thread.key}`,
        {
          gcMarks: thread.gc.length,
          ...(thread.isolate === undefined ? {} : { trace: thread.isolate }),
        },
      ]),
  ),
  kinds: {},
};
for (const [kind, all] of Object.entries(report.edits ?? {})) {
  const samples = all.filter((sample) => !sample.warmup);
  if (samples.length === 0) continue;
  const rows = {};
  const perEdit = [];
  for (const sample of samples) {
    const from = sample.editAtMs;
    const to = sample.editAtMs + sample.editToServingMs;
    const streamFrom = sample.stream?.streamStartAtMs;
    const saveAfter = sample.stream?.preparations?.saveStartAfterFinalCallMs;
    const saveFrom = saveAfter === undefined ? undefined : from + saveAfter;
    const prepare = (authoring?.spans ?? []).findLast(
      (span) =>
        span.name.endsWith("source-target.prepare") &&
        span.startAtMs + span.ms >= (streamFrom ?? from) &&
        span.startAtMs <= to,
    );
    const edit = {
      id: sample.id,
      servingMs: sample.editToServingMs,
      prepareMs: prepare === undefined ? null : round(prepare.ms),
      saveMs: saveFrom === undefined ? null : round(to - saveFrom),
      authoringPauseMs: 0,
      authoringMajors: 0,
      savePauseMs: 0,
      saveMajors: 0,
      hostOnPathMs: 0,
      otherThreadsMs: 0,
    };
    for (const thread of threads) {
      const row = windowGc(thread, from, to);
      const stream = streamFrom === undefined ? undefined : windowGc(thread, streamFrom, to);
      if (row.pauseMs === 0 && (stream?.pauseMs ?? 0) === 0) continue;
      (rows[thread.role] ??= []).push({ row, stream });
      if (thread === authoring) {
        edit.authoringPauseMs = round(row.pauseMs, 2);
        edit.authoringMajors = row.majors;
        if (saveFrom !== undefined) {
          const save = windowGc(thread, saveFrom, to);
          edit.savePauseMs = round(save.pauseMs, 2);
          edit.saveMajors = save.majors;
        }
        continue;
      }
      edit.otherThreadsMs = round(edit.otherThreadsMs + row.pauseMs, 2);
      if (thread !== host) continue;
      for (const mark of thread.gc)
        for (const [start, end] of hostWaits) {
          const inside =
            Math.min(mark.startAtMs + mark.durationMs, end, to) -
            Math.max(mark.startAtMs, start, from);
          if (inside > 0) edit.hostOnPathMs = round(edit.hostOnPathMs + inside, 2);
        }
    }
    perEdit.push(edit);
  }
  const n = samples.length;
  const threadRows = {};
  for (const [role, list] of Object.entries(rows)) {
    // Means over every warm sample: a sample where the thread collected nothing counts zero.
    const per = (read, digits = 2) =>
      round(list.reduce((total, entry) => total + (read(entry) ?? 0), 0) / n, digits);
    const traced = list[0].row.trace !== undefined;
    threadRows[role] = {
      scavenges: per((entry) => entry.row.scavenges),
      scavengeMs: per((entry) => entry.row.scavengeMs),
      majors: per((entry) => entry.row.majors),
      majorMs: per((entry) => entry.row.majorMs),
      pauseMs: per((entry) => entry.row.pauseMs),
      pauseMaxMs: round(Math.max(...list.map((entry) => entry.row.pauseMs)), 2),
      ...(traced
        ? {
            promotedMiB: per((entry) => mib(entry.row.trace.promoted)),
            survivedMiB: per((entry) => mib(entry.row.trace.survived)),
            semiSpaceMiB: round(mib(Math.max(...list.map((entry) => entry.row.trace.semiSpace)))),
            incrementalMs: per((entry) => entry.row.trace.incrementalMs),
            backgroundMarkMs: per((entry) => entry.row.trace.backgroundMarkMs, 1),
          }
        : {}),
      ...(list[0].stream === undefined
        ? {}
        : {
            stream: {
              scavenges: per((entry) => entry.stream.scavenges),
              majors: per((entry) => entry.stream.majors),
              pauseMs: per((entry) => entry.stream.pauseMs),
              ...(traced
                ? {
                    promotedMiB: per((entry) => mib(entry.stream.trace.promoted)),
                    survivedMiB: per((entry) => mib(entry.stream.trace.survived)),
                    allocatedMiB: per((entry) => mib(entry.stream.trace.allocated), 1),
                    incrementalMs: per((entry) => entry.stream.trace.incrementalMs),
                  }
                : {}),
            },
          }),
    };
  }
  out.kinds[kind] = {
    n,
    servingMedianMs: round(median(perEdit.map((edit) => edit.servingMs))),
    prepareMedianMs: round(median(perEdit.map((edit) => edit.prepareMs))),
    saveMedianMs: round(median(perEdit.map((edit) => edit.saveMs))),
    authoringPauseMedianMs: round(median(perEdit.map((edit) => edit.authoringPauseMs)), 2),
    authoringPauseMeanMs: round(mean(perEdit.map((edit) => edit.authoringPauseMs)), 2),
    editsWithAuthoringMajor: perEdit.filter((edit) => edit.authoringMajors > 0).length,
    hostOnPathMeanMs: round(mean(perEdit.map((edit) => edit.hostOnPathMs)), 2),
    otherThreadsMeanMs: round(mean(perEdit.map((edit) => edit.otherThreadsMs)), 2),
    perEdit,
    threads: threadRows,
  };
}

/** `--majors`: the mark-compacts of the traced isolate with the most collections. */
const PHASES = [
  "mark",
  "mark.ephemeron.marking",
  "clear",
  "clear.weak_collections",
  "evacuate",
  "sweep",
  "incremental",
  "incremental_steps_count",
  "incremental_walltime_duration",
  "background.mark",
];
if (process.argv.includes("--majors")) {
  const events =
    [...isolates.values()].sort((a, b) => b.events.length - a.events.length)[0]?.events ?? [];
  const scavenges = events.filter((event) => event.gc === "s");
  const sum = (list, name) => list.reduce((total, event) => total + (event[name] ?? 0), 0);
  out.majors = {
    scavenges: scavenges.length,
    scavengePauseMs: round(sum(scavenges, "pause")),
    promotedMiB: round(mib(sum(scavenges, "promoted"))),
    survivedMiB: round(mib(sum(scavenges, "new_space_survived"))),
    semiSpaceMiB: [...new Set(scavenges.map((event) => mib(event.new_space_capacity)))],
    markCompacts: events
      .filter((event) => event.gc !== "s")
      .map((event) => ({
        atMs: event.endMs,
        reason: event.reason,
        pauseMs: round(event.pause),
        objectsMiB: [round(mib(event.start_object_size)), round(mib(event.end_object_size))],
        oldGenerationLimitMiB: round(mib(event.old_gen_allocation_limit)),
        ...Object.fromEntries(PHASES.map((name) => [name, round(event[name] ?? 0)])),
      })),
  };
}

if (asJson) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
else {
  process.stdout.write(`${directory} (boundary mode ${out.boundaryMode})\n`);
  for (const [name, thread] of Object.entries(out.threads))
    process.stdout.write(
      `thread ${name}: ${thread.gcMarks} gc marks${thread.trace === undefined ? "" : `; trace ${thread.trace}`}\n`,
    );
  for (const [kind, row] of Object.entries(out.kinds)) {
    process.stdout.write(
      `\n${kind} (${row.n} warm): serving median ${row.servingMedianMs} ms, prepare ${row.prepareMedianMs}, save ${row.saveMedianMs}; ` +
        `authoring pause in edit → serving median ${row.authoringPauseMedianMs} mean ${row.authoringPauseMeanMs} ms, ` +
        `${row.editsWithAuthoringMajor} of ${row.n} edits with an authoring mark-compact; ` +
        `host child on the path mean ${row.hostOnPathMeanMs} ms; other threads mean ${row.otherThreadsMeanMs} ms\n` +
        `  per edit [serving, save, authoring pause, mark-compacts]: ${row.perEdit
          .map(
            (edit) =>
              `[${edit.servingMs}, ${edit.saveMs}, ${edit.authoringPauseMs}, ${edit.authoringMajors}]`,
          )
          .join(" ")}\n`,
    );
    for (const [role, { stream, ...window }] of Object.entries(row.threads)) {
      process.stdout.write(`  ${role.padEnd(34)} ${JSON.stringify(window)}\n`);
      if (stream !== undefined)
        process.stdout.write(
          `  ${"  stream start → serving".padEnd(34)} ${JSON.stringify(stream)}\n`,
        );
    }
  }
  if (out.majors !== undefined) {
    const { markCompacts, ...scavenges } = out.majors;
    process.stdout.write(
      `\nscavenges of the largest traced isolate: ${JSON.stringify(scavenges)}\n`,
    );
    for (const event of markCompacts)
      process.stdout.write(`mark-compact ${JSON.stringify(event)}\n`);
  }
}
