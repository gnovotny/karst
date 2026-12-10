#!/usr/bin/env node
/** Aggregate service allocation profiles from live-edit --allocation-profile 1, per service thread
 * (`main`, `karst-authoring`): a site is one thread's.
 * Pass only the desired edit windows (omit the *-1-stop.*.json warm-up).
 * V8 sampling estimates JS heap allocation, including collected objects; it excludes external
 * buffer storage. Report these separately from latency and retained-heap observations.
 */
import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
if (files.length === 0) throw new Error("usage: allocation-sites.mjs <allocation-*-stop.json>...");
const sites = new Map();
const windows = [];
for (const file of files) {
  const input = JSON.parse(readFileSync(file, "utf8"));
  if (input.error !== undefined || input.profile?.head === undefined)
    throw new Error(`invalid profile ${file}`);
  let bytes = 0;
  const walk = (node) => {
    const frame = node.callFrame;
    const key = JSON.stringify([
      input.thread,
      frame.functionName,
      frame.url,
      frame.lineNumber,
      frame.columnNumber,
    ]);
    bytes += node.selfSize;
    if (node.selfSize > 0) {
      const row = sites.get(key) ?? {
        thread: input.thread,
        function: frame.functionName,
        url: frame.url,
        line: frame.lineNumber + 1,
        column: frame.columnNumber + 1,
        bytes: 0,
      };
      row.bytes += node.selfSize;
      sites.set(key, row);
    }
    for (const child of node.children) walk(child);
  };
  walk(input.profile.head);
  windows.push({
    file,
    id: input.id,
    pid: input.pid,
    thread: input.thread,
    estimatedAllocatedBytes: bytes,
  });
}
const total = windows.reduce((sum, window) => sum + window.estimatedAllocatedBytes, 0);
// One edit window has one file per service thread.
const edits = new Set(windows.map((window) => window.id)).size;
process.stdout.write(
  `${JSON.stringify(
    {
      method:
        "V8 sampled JS allocations, 32768-byte interval, including minor/major collected objects; per service thread",
      windows,
      estimatedAllocatedBytesPerEdit: total / edits,
      sites: [...sites.values()]
        .sort((a, b) => b.bytes - a.bytes)
        .map((row) => ({
          ...row,
          bytesPerEdit: row.bytes / edits,
          percent: total === 0 ? 0 : (row.bytes / total) * 100,
        })),
    },
    null,
    2,
  )}\n`,
);
