// node tools/work-counters/segcpu.mjs RUN_DIR KIND[,KIND...] [--top N]
//   [--mode self|incl|file|cat|under|callers|root] [--re REGEX] [--depth N]
//   [--cats tools/work-counters/segcpu-cats.json] [--agent-cats tools/work-counters/segcpu-agent-cats.json]
//   [--from MARK] [--to MARK] [--segments [--segments-list MARK,MARK,...]] [--thread PID.TID] [--edit ID]
//   [--occurrence N]
// Windows CPU profile samples per warm edit between service marks; figures are means over the
// selected warm edits. Epoch mapping from each process's work ndjson (hrNs/hrAtMs pair).
// Marks: `edit` (0), every mark of a service thread (main, and the authoring Worker; edit-stage and delivery-step marks by their phase), and
// `returned` (the edit's `editToReturnedMs`: the agent reply). A `span` mark (`KARST_WORK_SPAN_MARKS`,
// `preload.mjs`) of span NAME gives `S>NAME` at its start and `S<NAME` at its end; a span name
// repeats within an edit (each streamed prefix's `project-service.source-target.prepare-batch`), so
// `S>`/`S<` marks select their last occurrence, or the one `--occurrence N` names (0-based; negative
// counts from the end). Every other mark selects its first occurrence.
// Modes: self (leaf frame), incl (every frame on the stack, once per sample; filter with --re),
// file, cat (first category hit walking leaf to root; --agent-cats rows are tried before --cats
// rows at each frame), under (the --depth frames below the outermost --re match), callers (the
// --depth frames above the outermost --re match, nearest first), root (outermost project frame).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const dir = args[0],
  kind = args[1];
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (k) => args.includes(k);
const top = Number(opt("--top", "20")),
  mode = opt("--mode", "self"),
  re = opt("--re") ? new RegExp(opt("--re")) : undefined;
const threadSel = opt("--thread");
const occurrence = Number(opt("--occurrence", "-1"));
if ((mode === "under" || mode === "callers") && !re) throw new Error(`--mode ${mode} needs --re`);
if (mode === "cat" && !opt("--cats") && !opt("--agent-cats"))
  throw new Error("--mode cat needs --cats and/or --agent-cats");
const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
const edits = kind
  .split(",")
  .flatMap((k) => report.edits[k])
  .filter((e) => !e.warmup && (!opt("--edit") || e.id === opt("--edit")));
// per-pid offsets
const off = new Map();
for (const f of readdirSync(join(dir, "work"))) {
  if (!f.endsWith(".ndjson")) continue;
  const lines = readFileSync(join(dir, "work", f), "utf8")
    .trim()
    .split("\n");
  const j = JSON.parse(lines.at(-1));
  if (j.hrNs) off.set(`${j.pid}.${j.threadId}`, j.hrAtMs - Number(BigInt(j.hrNs)) / 1e6);
}
const profiles = [];
for (const name of readdirSync(join(dir, "cpu"))) {
  const m = /\.(\d+)\.(\d+)\.\d+\.cpuprofile$/.exec(name);
  const th = `${m[1]}.${m[2]}`;
  if (threadSel && th !== threadSel) continue;
  const p = JSON.parse(readFileSync(join(dir, "cpu", name), "utf8"));
  const o = off.get(th) ?? off.get(`${m[1]}.0`);
  const nodes = new Map(p.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const times = [];
  let t = p.startTime;
  for (const d of p.timeDeltas) {
    t += d;
    times.push(t / 1000 + o);
  }
  profiles.push({ thread: th, p, nodes, parent, times });
}
const label = (n) => {
  const f = n.callFrame;
  return `${f.functionName || "(anon)"} ${f.url.replace(/^.*\/(packages|node_modules)\//, "$1/").replace(/^.*scratchpad\/wt-prof\//, "")}:${f.lineNumber + 1}`;
};
const fileOf = (n) => {
  const u = n.callFrame.url;
  if (!u) return `(${n.callFrame.functionName})`;
  return u
    .replace(/^.*\/(packages|node_modules)\//, "$1/")
    .replace(/^.*scratchpad\/wt-prof\//, "")
    .replace(/^node_modules\/\.pnpm\/([^/]+)\/.*$/, "pnpm/$1");
};
function marksOf(e) {
  // Every service thread's marks (`service`, and `service/karst-authoring` in `worker` mode).
  const svc = Object.entries(e.processes)
    .filter(([k]) => k.startsWith("service"))
    .flatMap(([, row]) => row.marks)
    .sort((a, b) => a.atMs - b.atMs);
  const out = [{ name: "edit", at: 0 }];
  if (e.editToReturnedMs !== undefined) out.push({ name: "returned", at: e.editToReturnedMs });
  for (const m of svc) {
    if (m.name === "gc") continue;
    const nm =
      m.name === "measure.edit-stage"
        ? m.fields.phase
        : m.name === "measure.delivery-step"
          ? m.fields.phase
          : m.name;
    out.push({ name: nm, at: m.afterEditMs });
    if (m.name === "span") {
      out.push({ name: `S>${m.fields.name}`, at: m.afterEditMs - m.fields.ms });
      out.push({ name: `S<${m.fields.name}`, at: m.afterEditMs });
    }
  }
  return out;
}
function at(e, name) {
  const marks = marksOf(e);
  const m = /^S[<>]/.test(name)
    ? marks.filter((x) => x.name === name).at(occurrence)
    : marks.find((x) => x.name === name);
  if (!m) throw new Error(`no mark ${name} in ${e.id}`);
  return m.at;
}
function window(a, b) {
  const cpu = new Map(),
    fns = new Map();
  for (const e of edits) {
    const A = e.editAtMs + a(e),
      B = e.editAtMs + b(e);
    for (const pr of profiles) {
      let busy = 0;
      for (let i = 0; i < pr.times.length; i++) {
        const t = pr.times[i];
        if (t < A || t > B) continue;
        const dt = (pr.p.timeDeltas[i + 1] ?? 500) / 1000;
        const n = pr.nodes.get(pr.p.samples[i]);
        if (n.callFrame.functionName === "(idle)") continue;
        busy += dt;
        if (mode === "self") {
          const k = `${pr.thread} ${label(n)}`;
          fns.set(k, (fns.get(k) ?? 0) + dt / edits.length);
        } else if (mode === "file") {
          const k = `${pr.thread} ${fileOf(n)}`;
          fns.set(k, (fns.get(k) ?? 0) + dt / edits.length);
        } else if (mode === "cat") {
          const cats = (globalThis.__cats ??= [opt("--agent-cats"), opt("--cats")]
            .filter((f) => f !== undefined)
            .flatMap((f) => JSON.parse(readFileSync(f, "utf8")))
            .map(([n, r]) => [n, new RegExp(r)]));
          let c = pr.p.samples[i];
          let k;
          while (c !== undefined && k === undefined) {
            const nn = pr.nodes.get(c);
            const l = label(nn);
            for (const [n, r] of cats)
              if (r.test(l)) {
                k = n;
                break;
              }
            c = pr.parent.get(c);
          }
          k ??= "other:" + label(n);
          fns.set(k, (fns.get(k) ?? 0) + dt / edits.length);
        } else if (mode === "under") {
          let c = pr.p.samples[i];
          const chain = [];
          while (c !== undefined) {
            chain.push(pr.nodes.get(c));
            c = pr.parent.get(c);
          }
          const depth = Number(opt("--depth", "1"));
          for (let j = chain.length - 1; j >= 0; j--) {
            if (re.test(label(chain[j]) + ":c" + chain[j].callFrame.columnNumber)) {
              const parts = [];
              for (let d = 1; d <= depth && j - d >= 0; d++)
                parts.push(label(chain[j - d]).replace(/ packages\//, " "));
              const k = parts.length ? parts.join(" > ") : "(self)";
              fns.set(k, (fns.get(k) ?? 0) + dt / edits.length);
              break;
            }
          }
        } else if (mode === "callers") {
          let c = pr.p.samples[i];
          const chain = [];
          while (c !== undefined) {
            chain.push(pr.nodes.get(c));
            c = pr.parent.get(c);
          }
          const depth = Number(opt("--depth", "1"));
          for (let j = chain.length - 1; j >= 0; j--) {
            if (re.test(label(chain[j]) + ":c" + chain[j].callFrame.columnNumber)) {
              const parts = [];
              for (let d = 1; d <= depth && j + d < chain.length; d++)
                parts.push(label(chain[j + d]).replace(/ packages\//, " "));
              const k = `${pr.thread} ${parts.length ? parts.join(" < ") : "(root)"}`;
              fns.set(k, (fns.get(k) ?? 0) + dt / edits.length);
              break;
            }
          }
        } else if (mode === "root") {
          let c = pr.p.samples[i];
          let best;
          const chain = [];
          while (c !== undefined) {
            const nn = pr.nodes.get(c);
            chain.push(nn);
            c = pr.parent.get(c);
          }
          for (let j = chain.length - 1; j >= 0; j--) {
            const u = chain[j].callFrame.url;
            if (/packages\/|dist\//.test(u) && !/crypto\/src\/work\.ts|chunk-IHXQ6GOQ/.test(u)) {
              best = chain[j];
              if (!re || re.test(label(best))) break;
            }
          }
          const k = `${pr.thread} ${best ? label(best) + ":c" + best.callFrame.columnNumber : "~" + label(chain[0])}`;
          fns.set(k, (fns.get(k) ?? 0) + dt / edits.length);
        } else {
          const once = new Set();
          let c = pr.p.samples[i];
          while (c !== undefined) {
            const nn = pr.nodes.get(c);
            const l = `${pr.thread} ${label(nn)}`;
            if (!once.has(l) && (!re || re.test(l))) {
              once.add(l);
              fns.set(l, (fns.get(l) ?? 0) + dt / edits.length);
            }
            c = pr.parent.get(c);
          }
        }
      }
      cpu.set(pr.thread, (cpu.get(pr.thread) ?? 0) + busy / edits.length);
    }
  }
  return { cpu, fns };
}
const fmtCpu = (cpu) =>
  [...cpu]
    .filter(([, v]) => v > 0.3)
    .map(([k, v]) => `${k}=${v.toFixed(1)}`)
    .join(" ");
console.log(
  `${kind}: ${edits.length} warm edits (${edits.map((e) => e.id).join(",")}), serving ${edits.map((e) => e.editToServingMs).join(", ")} ms`,
);
if (flag("--segments")) {
  const names = (
    opt("--segments-list") ??
    "edit,captured,gate.prepared,assessed,verified,milestone.acceptance,committed,measure.delivery-started,publication-retained,publication-committed,published,reconcile-requested,candidate-prepared,activation-intent,activation-bound,measure.host-successor-disposition,application-active,source-synchronized,milestone.serving"
  ).split(",");
  for (let i = 0; i + 1 < names.length; i++) {
    const a = names[i],
      b = names[i + 1];
    const len = edits.reduce((s, e) => s + at(e, b) - at(e, a), 0) / edits.length;
    const { cpu, fns } = window(
      (e) => at(e, a),
      (e) => at(e, b),
    );
    console.log(`\n## ${a} -> ${b}: ${len.toFixed(1)} ms; CPU ${fmtCpu(cpu)}`);
    for (const [k, v] of [...fns].sort((x, y) => y[1] - x[1]).slice(0, top))
      if (v >= 0.2) console.log(v.toFixed(1).padStart(7), k);
  }
} else {
  const from = opt("--from", "gate.prepared"),
    to = opt("--to", "milestone.serving");
  const len = edits.reduce((s, e) => s + at(e, to) - at(e, from), 0) / edits.length;
  const { cpu, fns } = window(
    (e) => at(e, from),
    (e) => at(e, to),
  );
  console.log(`${from} -> ${to}: ${len.toFixed(1)} ms; CPU ${fmtCpu(cpu)}`);
  for (const [k, v] of [...fns].sort((x, y) => y[1] - x[1]).slice(0, top))
    console.log(v.toFixed(1).padStart(7), k);
}
