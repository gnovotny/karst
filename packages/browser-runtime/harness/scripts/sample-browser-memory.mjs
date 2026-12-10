// Linux PSS samples for one disposable browser process tree. PSS apportions shared pages instead
// of counting them once per process. Includes browser, renderers/Workers, GPU and utility processes.
// Usage: node sample-browser-memory.mjs <browser-root-pid> <output.jsonl>
import { readdir, readFile, appendFile } from "node:fs/promises";
import { loadavg } from "node:os";

const rootPid = Number(process.argv[2]);
const output = process.argv[3];
if (!Number.isSafeInteger(rootPid) || rootPid <= 0 || !output)
  throw new Error("browser PID and output.jsonl required");
await appendFile(
  output,
  JSON.stringify({
    schema: "karst.browser-process-memory.v1",
    rootPid,
    intervalMs: 500,
    units: "bytes",
    scope:
      "sum of Linux smaps_rollup Pss/Rss for browser-root descendants; PSS apportions shared pages; RSS double-counts shared pages",
  }) + "\n",
);
async function sample() {
  const pending = [rootPid];
  const seen = new Set();
  const rows = [];
  for (let index = 0; index < pending.length; index++) {
    const pid = pending[index];
    if (seen.has(pid)) continue;
    seen.add(pid);
    const tasks = await readdir(`/proc/${pid}/task`).catch(() => []);
    const children = await Promise.all(
      tasks.map((task) => readFile(`/proc/${pid}/task/${task}/children`, "utf8").catch(() => "")),
    );
    for (const child of children.flatMap((text) => text.trim().split(/\s+/)).filter(Boolean))
      pending.push(Number(child));
    const stat = await readFile(`/proc/${pid}/smaps_rollup`, "utf8").catch(() => undefined);
    if (!stat) continue;
    const pss = /^Pss:\s+(\d+) kB$/m.exec(stat);
    const rss = /^Rss:\s+(\d+) kB$/m.exec(stat);
    if (pss && rss)
      rows.push({ pid, pssBytes: Number(pss[1]) * 1024, rssBytes: Number(rss[1]) * 1024 });
  }
  return rows;
}
for (;;) {
  try {
    process.kill(rootPid, 0);
  } catch {
    break;
  }
  const wallMs = Date.now();
  const rows = await sample();
  if (rows.length === 0) break;
  await appendFile(
    output,
    JSON.stringify({
      wallMs,
      captureMs: Date.now() - wallMs,
      load: loadavg(),
      pssBytes: rows.reduce((sum, row) => sum + row.pssBytes, 0),
      rssBytes: rows.reduce((sum, row) => sum + row.rssBytes, 0),
      processes: rows,
    }) + "\n",
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
}
