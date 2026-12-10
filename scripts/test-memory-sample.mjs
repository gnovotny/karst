#!/usr/bin/env node
/**
 * test-memory-sample.mjs — run a Vitest command and report each test file's peak memory.
 *
 *   node scripts/test-memory-sample.mjs --out <dir> -- pnpm test:browser
 *
 * Every second it reads PSS (proportional set size: shared pages split among the processes that
 * map them) from /proc for the command's process tree. `scripts/test-memory-log.ts`, enabled by
 * the KARST_TEST_MEMORY_LOG this script sets, logs each Vitest worker as it loads (before the
 * test file's imports) and the files it runs. Peaks are kept per worker subtree (the worker, its
 * Chrome, project service, Pi and other children) and reported against the files that worker ran:
 * one each in an isolated pool. Linux only. A 1s sample can miss a shorter spike.
 *
 * Writes <dir>/files.jsonl (the workers' log), <dir>/samples.jsonl and <dir>/report.json, and
 * prints a table of files by peak subtree PSS. Exits with the command's status.
 */
import { spawn } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  existsSync,
} from "node:fs";
import { join, relative } from "node:path";

const args = process.argv.slice(2);
const split = args.indexOf("--");
const outIndex = args.indexOf("--out");
if (split === -1 || outIndex === -1 || outIndex > split || args.length === split + 1) {
  console.error("usage: node scripts/test-memory-sample.mjs --out <dir> -- <command...>");
  process.exit(2);
}
const out = args[outIndex + 1];
const command = args.slice(split + 1);
mkdirSync(out, { recursive: true });
const fileLog = join(out, "files.jsonl");
const sampleLog = join(out, "samples.jsonl");
writeFileSync(fileLog, "");
writeFileSync(sampleLog, "");

const MB = 1024;
/** kB of PSS, or 0 for a process that has exited or is not readable. */
function pss(pid) {
  try {
    const line = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8")
      .split("\n")
      .find((l) => l.startsWith("Pss:"));
    return line === undefined ? 0 : Number.parseInt(line.split(/\s+/u)[1], 10);
  } catch {
    return 0;
  }
}

function processes() {
  const parents = new Map();
  const commands = new Map();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/u.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
      commands.set(
        Number(entry),
        readFileSync(`/proc/${entry}/cmdline`, "utf8").replaceAll("\0", " "),
      );
    } catch {
      // Exited between the listing and the read.
    }
  }
  const children = new Map();
  for (const [pid, parent] of parents) children.set(parent, [...(children.get(parent) ?? []), pid]);
  return { children, commands };
}

function subtree(children, root) {
  const found = [root];
  for (let index = 0; index < found.length; index += 1)
    found.push(...(children.get(found[index]) ?? []));
  return found;
}

function memAvailableKb() {
  const line = readFileSync("/proc/meminfo", "utf8")
    .split("\n")
    .find((l) => l.startsWith("MemAvailable:"));
  return Number.parseInt(line.split(/\s+/u)[1], 10);
}

/** Worker pids that loaded the setup file, and the files each started, from the workers' log. */
function workerLog() {
  const files = new Map();
  if (!existsSync(fileLog)) return files;
  for (const line of readFileSync(fileLog, "utf8").split("\n")) {
    if (line === "") continue;
    const entry = JSON.parse(line);
    if (!files.has(entry.pid)) files.set(entry.pid, []);
    if (entry.event === "start") files.get(entry.pid).push(entry.file);
  }
  return files;
}

const child = spawn(command[0], command.slice(1), {
  stdio: "inherit",
  env: { ...process.env, KARST_TEST_MEMORY_LOG: fileLog },
});

/** Per worker pid: peak subtree PSS and its split at that sample. Isolated files get a worker each. */
const peaks = new Map();
let runPeak = { totalKb: 0 };
let minAvailableKb = Number.POSITIVE_INFINITY;

function sample() {
  const { children, commands } = processes();
  if (!commands.has(child.pid)) return;
  const tree = subtree(children, child.pid);
  const sizes = new Map(tree.map((pid) => [pid, pss(pid)]));
  const totalKb = [...sizes.values()].reduce((sum, size) => sum + size, 0);
  const availableKb = memAvailableKb();
  minAvailableKb = Math.min(minAvailableKb, availableKb);
  const workers = {};
  let workersKb = 0;
  for (const pid of workerLog().keys()) {
    if (!sizes.has(pid)) continue;
    let chromeKb = 0;
    let childrenKb = 0;
    for (const member of subtree(children, pid)) {
      if (member === pid) continue;
      const size = sizes.get(member) ?? 0;
      if (/chrom|headless_shell/u.test(commands.get(member) ?? "")) chromeKb += size;
      else childrenKb += size;
    }
    const workerKb = sizes.get(pid);
    const subtreeKb = workerKb + chromeKb + childrenKb;
    workersKb += subtreeKb;
    workers[pid] = subtreeKb;
    const peak = peaks.get(pid);
    if (peak === undefined || subtreeKb > peak.subtreeKb)
      peaks.set(pid, { subtreeKb, workerKb, chromeKb, childrenKb });
  }
  if (totalKb > runPeak.totalKb)
    runPeak = { totalKb, outsideWorkersKb: totalKb - workersKb, availableKb };
  appendFileSync(
    sampleLog,
    `${JSON.stringify({ t: Date.now(), totalKb, availableKb, workers })}\n`,
  );
}

const timer = setInterval(sample, 1000);
child.on("exit", (code, signal) => {
  clearInterval(timer);
  const ownPeaks = new Map();
  for (const line of readFileSync(fileLog, "utf8").split("\n")) {
    if (line === "") continue;
    const entry = JSON.parse(line);
    if (entry.event === "end")
      ownPeaks.set(entry.pid, Math.max(ownPeaks.get(entry.pid) ?? 0, entry.maxRssMB));
  }
  const files = workerLog();
  const rows = [...peaks]
    .map(([pid, peak]) => ({
      file:
        (files.get(pid) ?? []).map((file) => relative(process.cwd(), file)).join(", ") ||
        `(worker ${pid}, no file started)`,
      peakMB: Math.round(peak.subtreeKb / MB),
      workerMB: Math.round(peak.workerKb / MB),
      chromeMB: Math.round(peak.chromeKb / MB),
      childrenMB: Math.round(peak.childrenKb / MB),
      workerMaxRssMB: ownPeaks.get(pid) ?? null,
    }))
    .sort((a, b) => b.peakMB - a.peakMB);
  const report = {
    command: command.join(" "),
    runPeakMB: Math.round(runPeak.totalKb / MB),
    outsideWorkersAtPeakMB: Math.round((runPeak.outsideWorkersKb ?? 0) / MB),
    minAvailableMB: Math.round(minAvailableKb / MB),
    files: rows,
  };
  writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    `\ntest-memory-sample: run peak ${report.runPeakMB} MB (outside file workers ${report.outsideWorkersAtPeakMB} MB), ` +
      `min MemAvailable ${report.minAvailableMB} MB`,
  );
  console.log("| File | Peak MB | Worker | Chrome | Other children | Worker max RSS |");
  console.log("|---|---:|---:|---:|---:|---:|");
  for (const row of rows) {
    console.log(
      `| \`${row.file}\` | ${row.peakMB} | ${row.workerMB} | ${row.chromeMB} | ${row.childrenMB} | ${row.workerMaxRssMB ?? ""} |`,
    );
  }
  process.exit(code ?? (signal === null ? 1 : 128));
});
