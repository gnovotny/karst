/**
 * The longest run of consecutive non-idle samples in a `.cpuprofile`, and inclusive and self time
 * per function inside it. Usage: node tools/classifier-turn-probe/longest-block.mjs <profile> [top=25]
 */
import { readFileSync } from "node:fs";

const profile = JSON.parse(readFileSync(process.argv[2], "utf8"));
const top = Number(process.argv[3] ?? 25);
const byId = new Map(profile.nodes.map((node) => [node.id, node]));
const parent = new Map();
for (const node of profile.nodes)
  for (const child of node.children ?? []) parent.set(child, node.id);
const name = (id) => byId.get(id).callFrame.functionName || "(anon)";
const idle = (id) => name(id) === "(idle)";
const deltas = profile.timeDeltas;
let best = { start: 0, end: 0, ms: 0 };
let start = 0;
let ms = 0;
for (let index = 0; index < profile.samples.length; index += 1) {
  if (idle(profile.samples[index])) {
    if (ms > best.ms) best = { start, end: index, ms };
    start = index + 1;
    ms = 0;
  } else ms += (deltas[index + 1] ?? deltas[index] ?? 0) / 1000;
}
if (ms > best.ms) best = { start, end: profile.samples.length, ms };
console.log("longest block ms", best.ms.toFixed(1), "samples", best.end - best.start);
const inclusive = new Map();
const self = new Map();
for (let index = best.start; index < best.end; index += 1) {
  const t = (deltas[index + 1] ?? deltas[index] ?? 0) / 1000;
  const leaf = profile.samples[index];
  self.set(name(leaf), (self.get(name(leaf)) ?? 0) + t);
  const seen = new Set();
  for (let at = leaf; at !== undefined; at = parent.get(at)) {
    const frame = name(at);
    if (seen.has(frame)) continue;
    seen.add(frame);
    inclusive.set(frame, (inclusive.get(frame) ?? 0) + t);
  }
}
const show = (times) =>
  [...times]
    .sort((left, right) => right[1] - left[1])
    .slice(0, top)
    .map(([frame, t]) => `${t.toFixed(1).padStart(6)} ms ${frame}`)
    .join("\n");
console.log(`--- inclusive\n${show(inclusive)}`);
console.log(`--- self\n${show(self)}`);
