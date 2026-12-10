#!/usr/bin/env node
/**
 * Cuts one edit's page profile (`live-edit.mjs --browser-profile 1`) to the interval between two
 * sink marks and reports where the renderer's main thread spent it.
 *
 *   node tools/work-counters/browser-window.mjs RUN_DIR EDIT_ID [--from MARK[#K]] [--to MARK[#K]]
 *     [--top 40] [--stacks FUNCTION] [--json 1]
 *
 * `RUN_DIR/cpu/browser-<EDIT_ID>.{cpuprofile,trace.json}` are the inputs. A mark is a sink mark
 * name (`browser.revision-applied`) or `visible`; `#K` picks its Kth occurrence in the trace (0
 * first, -1 last; default: `--to` the last occurrence, `--from` the last one before `--to`). With
 * neither option it lists the marks and exits.
 *
 * Output: the window's wall time; the trace's main-thread self time per event name (script,
 * style recalculation `UpdateLayoutTree`, `Layout`, `PrePaint`, `Paint`, GC, the rest of each
 * task); the profile's self time per function and per script, inclusive time per function, and with
 * `--stacks NAME` the callers of every function whose name contains NAME. The profile and the trace
 * share Chrome's monotonic clock, so one window cuts both. A profiled run is slower than an
 * unprofiled one: check each share against an unprofiled span, counter or `sample.browser.renderer`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [runDirectory, editId, ...rest] = process.argv.slice(2);
if (runDirectory === undefined || editId === undefined) {
  process.stderr.write("usage: browser-window.mjs RUN_DIR EDIT_ID [--from MARK] [--to MARK]\n");
  process.exit(2);
}
const option = (name) => {
  const index = rest.indexOf(name);
  return index === -1 ? undefined : rest[index + 1];
};
const top = Number(option("--top") ?? "40");

const trace = JSON.parse(
  readFileSync(join(runDirectory, "cpu", `browser-${editId}.trace.json`), "utf8"),
);
const events = Array.isArray(trace) ? trace : trace.traceEvents;
const profile = JSON.parse(
  readFileSync(join(runDirectory, "cpu", `browser-${editId}.cpuprofile`), "utf8"),
);

const marks = events
  .filter((event) => event.cat === "blink.user_timing" && String(event.name).startsWith("w01:"))
  .map((event) => ({ name: event.name.slice(4), ts: event.ts, pid: event.pid, tid: event.tid }))
  .sort((a, b) => a.ts - b.ts);
if (marks.length === 0) throw new Error("the trace holds no w01: marks");
const { pid, tid } = marks[0];

const pick = (text, before) => {
  const [name, index] = text.split("#");
  const named = marks.filter(
    (mark) => mark.name === name && (before === undefined || mark.ts < before),
  );
  const mark = named.at(index === undefined ? -1 : Number(index));
  if (mark === undefined) throw new Error(`no mark ${text}`);
  return mark;
};

if (option("--from") === undefined && option("--to") === undefined) {
  const zero = marks[0].ts;
  for (const mark of marks)
    process.stdout.write(`${((mark.ts - zero) / 1000).toFixed(1).padStart(9)} ms  ${mark.name}\n`);
  process.exit(0);
}
const to = pick(option("--to") ?? "visible");
const from = pick(option("--from") ?? "browser.revision-received", to.ts);
const fromTs = from.ts;
const toTs = to.ts;

// Trace: self time per event name on the page's main thread, clipped to the window.
const complete = events
  .filter(
    (event) =>
      event.pid === pid &&
      event.tid === tid &&
      event.ph === "X" &&
      event.dur !== undefined &&
      event.ts < toTs &&
      event.ts + event.dur > fromTs,
  )
  .sort((a, b) => a.ts - b.ts || b.dur - a.dur);
const traceSelf = new Map();
const traceCalls = new Map();
const open = [];
const clip = (start, end) => Math.max(0, Math.min(end, toTs) - Math.max(start, fromTs));
for (const event of complete) {
  const end = event.ts + event.dur;
  while (open.length > 0 && open.at(-1).end <= event.ts) open.pop();
  const clipped = clip(event.ts, end);
  traceSelf.set(event.name, (traceSelf.get(event.name) ?? 0) + clipped);
  traceCalls.set(event.name, (traceCalls.get(event.name) ?? 0) + 1);
  const parent = open.at(-1);
  if (parent !== undefined) traceSelf.set(parent.name, traceSelf.get(parent.name) - clipped);
  open.push({ name: event.name, end });
}

// Profile: each sample's time is the delta to the next sample.
const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
const parents = new Map();
for (const node of profile.nodes)
  for (const child of node.children ?? []) parents.set(child, node.id);
const label = (node) => {
  const frame = node.callFrame;
  const url = frame.url === "" ? "" : ` ${frame.url.replace(/^.*\//u, "")}:${frame.lineNumber + 1}`;
  return `${frame.functionName === "" ? "(anonymous)" : frame.functionName}${url}`;
};
const script = (node) =>
  node.callFrame.url === "" ? "(native)" : node.callFrame.url.replace(/^.*\//u, "");
const self = new Map();
const inclusive = new Map();
const scripts = new Map();
const callers = new Map();
const stacksOf = option("--stacks");
let sampled = 0;
let at = profile.startTime;
for (let index = 0; index < profile.samples.length; index++) {
  at += profile.timeDeltas[index];
  const next = at + (profile.timeDeltas[index + 1] ?? 0);
  const us = clip(at, next);
  if (us === 0) continue;
  const leaf = nodes.get(profile.samples[index]);
  sampled += us;
  self.set(label(leaf), (self.get(label(leaf)) ?? 0) + us);
  scripts.set(script(leaf), (scripts.get(script(leaf)) ?? 0) + us);
  const seen = new Set();
  const stack = [];
  for (let id = leaf.id; id !== undefined; id = parents.get(id)) {
    const name = label(nodes.get(id));
    stack.push(name);
    if (seen.has(name)) continue;
    seen.add(name);
    inclusive.set(name, (inclusive.get(name) ?? 0) + us);
  }
  if (stacksOf !== undefined) {
    const depth = stack.findIndex((name) => name.includes(stacksOf));
    if (depth !== -1) {
      const key = stack.slice(depth, depth + 8).join(" < ");
      callers.set(key, (callers.get(key) ?? 0) + us);
    }
  }
}

const ms = (us) => +(us / 1000).toFixed(2);
const rows = (map, limit) =>
  [...map]
    .filter(([, us]) => us > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, us]) => ({ name, ms: ms(us) }));
const result = {
  edit: editId,
  from: from.name,
  to: to.name,
  wallMs: ms(toTs - fromTs),
  marks: marks
    .filter((mark) => mark.ts >= fromTs && mark.ts <= toTs)
    .map((mark) => ({ name: mark.name, atMs: ms(mark.ts - fromTs) })),
  trace: rows(traceSelf, 60).map((row) => ({ ...row, calls: traceCalls.get(row.name) })),
  profile: {
    sampledMs: ms(sampled),
    scripts: rows(scripts, 20),
    self: rows(self, top),
    inclusive: rows(inclusive, top),
    ...(stacksOf === undefined ? {} : { stacks: rows(callers, top) }),
  },
};
if (option("--json") === "1") process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
else {
  const table = (title, list) =>
    process.stdout.write(
      `\n${title}\n${list.map((row) => `${String(row.ms).padStart(9)} ms  ${row.calls === undefined ? "" : `${String(row.calls).padStart(5)}x  `}${row.name}`).join("\n")}\n`,
    );
  process.stdout.write(`${editId}: ${result.from} → ${result.to} ${result.wallMs} ms\n`);
  table(
    "marks in the window",
    result.marks.map((mark) => ({ ms: mark.atMs, name: mark.name })),
  );
  table("trace: main-thread self time per event", result.trace);
  table(`profile: per script (sampled ${result.profile.sampledMs} ms)`, result.profile.scripts);
  table("profile: self time per function", result.profile.self);
  table("profile: inclusive time per function", result.profile.inclusive);
  if (result.profile.stacks !== undefined)
    table(`profile: stacks under ${stacksOf}`, result.profile.stacks);
}
