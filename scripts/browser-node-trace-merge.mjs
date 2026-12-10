#!/usr/bin/env node
// Merges browser-node member trace snapshots (one `<key>.json` per traced process, written by the
// browser harness under KARST_BROWSER_NODE_TRACE_DIR from a KARST_BROWSER_NODE_TRACE=1 image) into
// one JSON: per process, per module, the members it used with their counts by kind
// (packages/browser-runtime/src/node/guest/trace.ts names the kinds).
//
//   node scripts/browser-node-trace-merge.mjs <trace dir>... > merged.json
//
// A process is named by its entry module and its first arguments; a worker thread by its entry
// with a `thread ` prefix. Snapshots of processes with the same name merge. `inventory` is what the
// traced build offers (`inventory.json`): each module's export names by kind (`refuse` marks a
// KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE stub).
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** `fs.promises.readFile` → [`fs`, `promises.readFile`]; `events()` → [`events`, `()`]. */
export function splitMember(member) {
  const at = member.search(/[.(#]/u);
  return at === -1 ? [member, ""] : [member.slice(0, at), member.slice(at).replace(/^\./u, "")];
}

/** The image module URL prefix (`<origin>/image-v/<version>/browser`) and per-run ids, removed. */
const normalize = (text) =>
  text
    .replace(/^https?:\/\/[^/]+\/image-v\/[0-9a-f]+\/browser/u, "")
    .replace(/[0-9a-f]{8,}|(?<=generation-|program-realms-)[A-Za-z0-9]{6}|(?<=\/g-)\d+/gu, "*");

/** A process's name: its entry and up to three arguments after the script, run ids as `*`. */
export function processName(snapshot) {
  const target = typeof snapshot.target === "string" ? normalize(snapshot.target) : "(no entry)";
  const argv = Array.isArray(snapshot.argv) ? snapshot.argv.map(String) : [];
  const args = normalize(argv.slice(2, 5).join(" "));
  return `${snapshot.thread ? "thread " : ""}${target}${args === "" ? "" : ` ${args}`}`;
}

function add(into, kinds) {
  for (const [kind, count] of Object.entries(kinds)) into[kind] = (into[kind] ?? 0) + count;
}

export function merge(snapshots, inventory = {}) {
  const processes = {};
  const union = {};
  for (const snapshot of snapshots) {
    const name = processName(snapshot);
    const entry = (processes[name] ??= { snapshots: 0, labels: [], modules: {} });
    entry.snapshots += 1;
    if (snapshot.label && !entry.labels.includes(snapshot.label)) entry.labels.push(snapshot.label);
    for (const [member, kinds] of Object.entries(snapshot.members ?? {})) {
      const [module, rest] = splitMember(member);
      add(((entry.modules[module] ??= {})[rest] ??= {}), kinds);
      add(((union[module] ??= {})[rest] ??= {}), kinds);
    }
  }
  const sorted = (object) =>
    Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, object[key]]),
    );
  for (const entry of Object.values(processes)) {
    entry.labels.sort();
    for (const module of Object.keys(entry.modules))
      entry.modules[module] = sorted(entry.modules[module]);
    entry.modules = sorted(entry.modules);
  }
  for (const module of Object.keys(union)) union[module] = sorted(union[module]);
  return { schema: 1, processes: sorted(processes), union: sorted(union), inventory };
}

if (import.meta.main) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error("usage: browser-node-trace-merge.mjs <trace dir>...");
    process.exit(2);
  }
  const snapshots = [];
  let inventory;
  for (const dir of dirs)
    for (const name of (await readdir(dir)).sort()) {
      const value = JSON.parse(await readFile(join(dir, name), "utf8"));
      if (name === "inventory.json") inventory = value;
      else if (name.endsWith(".json")) snapshots.push(value);
    }
  process.stdout.write(`${JSON.stringify(merge(snapshots, inventory), null, 2)}\n`);
}
