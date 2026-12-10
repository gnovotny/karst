#!/usr/bin/env node
/**
 * Slice a `--cpu-prof` profile to one wall-clock window of a live-edit run.
 *
 *   node tools/work-counters/profile-window.mjs <profile.cpuprofile> <work/pid-thread.ndjson> <fromMs> <toMs>
 *     [--top N] [--under FUNCTION_NAME]
 *
 * `fromMs`/`toMs` are epoch milliseconds, as in `report.json` (`editAtMs` plus `afterEditMs`). The
 * work file pairs the sink clock with the monotonic clock of the profile (`hrNs`/`hrAtMs`). Reports
 * sampled self time and inclusive time per function inside the window; `--under` keeps only samples
 * with that function name on the stack.
 */
import { readFileSync } from "node:fs";

const [profileFile, workFile, fromText, toText, ...flags] = process.argv.slice(2);
if (toText === undefined)
  throw new Error(
    "usage: profile-window.mjs <profile> <work.ndjson> <fromMs> <toMs> [--top N] [--under NAME]",
  );
const flag = (name) => {
  const index = flags.indexOf(name);
  return index < 0 ? undefined : flags[index + 1];
};
const top = Number(flag("--top") ?? "30");
const under = flag("--under");
const from = Number(fromText);
const to = Number(toText);
const pairing = readFileSync(workFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .find((line) => line.hrNs !== undefined);
if (pairing === undefined) throw new Error("work file has no clock pairing");
const offsetMs = pairing.hrAtMs - Number(BigInt(pairing.hrNs) / 1000n) / 1000;

const profile = JSON.parse(readFileSync(profileFile, "utf8"));
const byId = new Map(profile.nodes.map((node) => [node.id, node]));
const parent = new Map();
for (const node of profile.nodes)
  for (const child of node.children ?? []) parent.set(child, node.id);
const label = (node) => {
  const frame = node.callFrame;
  return `${frame.functionName || "(anonymous)"} ${frame.url.split("/").slice(-2).join("/")}:${frame.lineNumber + 1}`;
};

const self = new Map();
const inclusive = new Map();
let totalMs = 0;
let atUs = profile.startTime;
for (let index = 0; index < profile.samples.length; index++) {
  atUs += profile.timeDeltas[index] ?? 0;
  const atMs = atUs / 1000 + offsetMs;
  if (atMs < from || atMs > to) continue;
  const ms = (profile.timeDeltas[index + 1] ?? profile.timeDeltas[index] ?? 0) / 1000;
  const id = profile.samples[index];
  const leaf = label(byId.get(id));
  if (leaf.startsWith("(idle)")) continue;
  if (under !== undefined) {
    let found = false;
    for (let at = id; at !== undefined && !found; at = parent.get(at))
      found = byId.get(at).callFrame.functionName === under;
    if (!found) continue;
  }
  totalMs += ms;
  self.set(leaf, (self.get(leaf) ?? 0) + ms);
  const seen = new Set();
  for (let at = id; at !== undefined; at = parent.get(at)) {
    const name = label(byId.get(at));
    if (seen.has(name)) continue;
    seen.add(name);
    inclusive.set(name, (inclusive.get(name) ?? 0) + ms);
  }
}
const sorted = (map) =>
  Object.fromEntries(
    [...map]
      .sort((a, b) => b[1] - a[1])
      .slice(0, top)
      .map(([key, value]) => [key, +value.toFixed(1)]),
  );
process.stdout.write(
  `${JSON.stringify(
    {
      profileFile,
      windowMs: +(to - from).toFixed(1),
      busyMs: +totalMs.toFixed(1),
      self: sorted(self),
      inclusive: sorted(inclusive),
    },
    null,
    2,
  )}\n`,
);
