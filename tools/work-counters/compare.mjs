#!/usr/bin/env node
/**
 * Compare warm-edit measurements.
 *   node compare.mjs <base report.json[.gz]> <cand report.json[.gz]> [--top N] [--all] [--kind server,client]
 *   node compare.mjs --bench <base.jsonl> <cand.jsonl> [--top N]
 * Live: per edit kind present in both (warm-up samples excluded) prints timing ranges, overlap and
 * per-sample appliedPath/reloaded, then counters (sum over all processes plus browser, including a
 * replaced document's work; median over samples) and span totals in ms, differing rows only, sorted
 * by absolute relative change. Also per kind: bytes hashed per edit (hashing counters summed over
 * every process, the browser and a replaced document; recomputed from counters so reports written
 * before `hashedBytes` existed still compare), and, when a report has `retainedMemory`, the forced-GC
 * heap per process role and for the browser. Bench: per-kind stage timing ranges and per-run counters.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

// The hashing-counter allowlist lives with the harness; use the same predicate for both sides.
import { hashedBytes } from "./hashed-bytes.mjs";
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  return args.splice(i, 2)[1];
};
const bool = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
};
const top = Number(flag("--top") ?? 40);
const kinds = flag("--kind")?.split(",");
const bench = bool("--bench");
const showAll = bool("--all");
const [basePath, candPath] = args;
if (basePath === undefined || candPath === undefined) {
  console.error("usage: compare.mjs [--bench] <base> <cand> [--top N] [--all] [--kind a,b]");
  process.exit(2);
}

const read = (path) => {
  const raw = readFileSync(path);
  return (path.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8");
};
const median = (xs) => {
  const s = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmt = (x) =>
  x === null || x === undefined ? "-" : Number.isInteger(x) ? x.toLocaleString("en") : x.toFixed(1);
const range = (xs) => {
  const v = xs.filter((x) => typeof x === "number");
  return v.length ? [Math.min(...v), median(v), Math.max(...v)] : null;
};
const rangeText = (r) => (r === null ? "-" : `${fmt(r[0])} / ${fmt(r[1])} / ${fmt(r[2])}`);
const overlap = (a, b) => (a && b ? (a[0] <= b[2] && b[0] <= a[2] ? "overlap" : "DISJOINT") : "-");
const pct = (a, b) => (a === 0 ? (b === 0 ? 0 : Infinity) : (b - a) / Math.abs(a));
const pctText = (p) => (p === Infinity ? "new" : `${p >= 0 ? "+" : ""}${(p * 100).toFixed(1)}%`);

/** Table of rows [name, base, cand] that differ, largest relative change first. */
function table(title, base, cand, limit) {
  const names = new Set([...Object.keys(base), ...Object.keys(cand)]);
  const rows = [...names]
    .map((n) => [n, base[n] ?? 0, cand[n] ?? 0])
    .filter(([, a, b]) => Math.abs(a - b) > (title.includes("ms") ? 0.5 : 0))
    .map((r) => ({ r, p: pct(r[1], r[2]), abs: Math.abs(r[2] - r[1]) }))
    .sort(
      (x, y) =>
        (Math.abs(y.p) === Infinity ? 1e9 + y.abs : Math.abs(y.p)) -
        (Math.abs(x.p) === Infinity ? 1e9 + x.abs : Math.abs(x.p)),
    );
  console.log(
    `  ${title}: ${rows.length} differing of ${names.size}${rows.length > limit && !showAll ? ` (showing ${limit}; --all)` : ""}`,
  );
  for (const {
    r: [n, a, b],
    p,
  } of showAll ? rows : rows.slice(0, limit)) {
    console.log(
      `    ${n.padEnd(64)} ${fmt(a).padStart(14)} ${fmt(b).padStart(14)} ${pctText(p).padStart(9)}`,
    );
  }
}

if (!bench) {
  const base = JSON.parse(read(basePath));
  const cand = JSON.parse(read(candPath));
  console.log(
    `base: ${basePath}\n  head ${base.checkoutHead?.slice(0, 9)} ${base.delivery} ${base.executor ?? "esm"} modules ${base.modules} outcome ${base.outcome}`,
  );
  console.log(
    `cand: ${candPath}\n  head ${cand.checkoutHead?.slice(0, 9)} ${cand.delivery} ${cand.executor ?? "esm"} modules ${cand.modules} outcome ${cand.outcome}`,
  );
  const collect = (sample) => {
    const counts = {};
    const spans = {};
    const spanCalls = {};
    let hashed = 0;
    const add = (w) => {
      hashed += hashedBytes(w?.counts);
      for (const [k, v] of Object.entries(w?.counts ?? {})) counts[k] = (counts[k] ?? 0) + v;
      for (const [k, v] of Object.entries(w?.spans ?? {})) {
        spans[k] = (spans[k] ?? 0) + v.ms;
        spanCalls[k] = (spanCalls[k] ?? 0) + v.calls;
      }
    };
    for (const p of Object.values(sample.processes ?? {})) add(p);
    const b = sample.browser ?? {};
    const prefix = (w) => ({
      counts: Object.fromEntries(
        Object.entries(w?.counts ?? {}).map(([k, v]) => [`[browser] ${k}`, v]),
      ),
      spans: Object.fromEntries(
        Object.entries(w?.spans ?? {}).map(([k, v]) => [`[browser] ${k}`, v]),
      ),
    });
    add(prefix(b));
    if (b.replacedDocument && b.replacedDocument !== "not-delivered")
      add(prefix(b.replacedDocument));
    // The prefixed browser counter names are not allowlist names: add the browser share by raw name.
    hashed +=
      hashedBytes(b.counts) +
      (b.replacedDocument && b.replacedDocument !== "not-delivered"
        ? hashedBytes(b.replacedDocument.counts)
        : 0);
    return { counts, spans, spanCalls, hashed };
  };
  const medianMap = (list, key) => {
    const names = new Set(list.flatMap((x) => Object.keys(x[key])));
    return Object.fromEntries([...names].map((n) => [n, median(list.map((x) => x[key][n] ?? 0))]));
  };
  for (const kind of Object.keys(base.edits).filter(
    (k) => k in cand.edits && (!kinds || kinds.includes(k)),
  )) {
    const bs = base.edits[kind].filter((s) => !s.warmup);
    const cs = cand.edits[kind].filter((s) => !s.warmup);
    console.log(
      `\n=== edit ${kind}: ${bs.length} base vs ${cs.length} cand samples (min / median / max ms) ===`,
    );
    for (const m of ["editToServingMs", "editToVisibleMs", "editToAppliedMs"]) {
      const a = range(bs.map((s) => s[m]));
      const b = range(cs.map((s) => s[m]));
      console.log(
        `  ${m.padEnd(16)} base ${rangeText(a).padEnd(32)} cand ${rangeText(b).padEnd(32)} ${overlap(a, b)}${a && b ? ` median ${pctText(pct(a[1], b[1]))}` : ""}`,
      );
      console.log(
        `    raw base [${bs.map((s) => s[m] ?? "-").join(", ")}]  cand [${cs.map((s) => s[m] ?? "-").join(", ")}]`,
      );
    }
    const path = (ss) =>
      ss.map((s) => `${s.appliedPath ?? "-"}${s.reloaded ? "(reload)" : ""}`).join(", ");
    console.log(`  appliedPath base [${path(bs)}]\n              cand [${path(cs)}]`);
    for (const [side, ss] of [
      ["base", bs],
      ["cand", cs],
    ]) {
      const w = ss.filter((s) => s.seqWarning).map((s) => `${s.id}: ${s.seqWarning}`);
      if (w.length) console.log(`  ${side} seq warnings: ${w.join("; ")}`);
    }
    const bc = bs.map(collect);
    const cc = cs.map(collect);
    {
      const a = range(bc.map((x) => x.hashed));
      const b = range(cc.map((x) => x.hashed));
      console.log(
        `  hashedBytes      base ${rangeText(a).padEnd(32)} cand ${rangeText(b).padEnd(32)} ${overlap(a, b)}${a && b ? ` median ${pctText(pct(a[1], b[1]))}` : ""}`,
      );
      console.log(
        `    raw base [${bc.map((x) => x.hashed).join(", ")}]  cand [${cc.map((x) => x.hashed).join(", ")}]`,
      );
    }
    console.log("  columns: name, base, cand, change (medians per edit)");
    table("counters", medianMap(bc, "counts"), medianMap(cc, "counts"), top);
    table("span totals ms", medianMap(bc, "spans"), medianMap(cc, "spans"), top);
  }
  // Retained memory after the steady edits: forced-GC heap per process role (summed over pids of a role) and the browser.
  if (base.retainedMemory || cand.retainedMemory) {
    console.log("\n=== retained memory after the last edit (forced GC; bytes) ===");
    const roles = (r) => {
      const out = {};
      for (const p of r?.processes ?? []) {
        const row =
          out[p.role] ??
          (out[p.role] = { n: 0, heapUsed: 0, external: 0, arrayBuffers: 0, rss: 0 });
        row.n++;
        for (const k of ["heapUsed", "external", "arrayBuffers", "rss"]) row[k] += p[k] ?? 0;
      }
      return out;
    };
    const br = roles(base.retainedMemory);
    const cr = roles(cand.retainedMemory);
    for (const err of [
      ["base", base.retainedMemory?.error],
      ["cand", cand.retainedMemory?.error],
    ]) {
      if (err[1]) console.log(`  ${err[0]} retainedMemory error: ${String(err[1]).split("\n")[0]}`);
    }
    for (const k of ["heapUsed", "external", "arrayBuffers", "rss"]) {
      console.log(`  ${k}: role (n base/cand), base, cand, change`);
      for (const role of [...new Set([...Object.keys(br), ...Object.keys(cr)])].sort()) {
        const a = br[role];
        const b = cr[role];
        const av = a?.[k];
        const bv = b?.[k];
        console.log(
          `    ${role.padEnd(40)} (${a?.n ?? 0}/${b?.n ?? 0}) ${fmt(av ?? null).padStart(14)} ${fmt(bv ?? null).padStart(14)} ${av !== undefined && bv !== undefined ? pctText(pct(av, bv)).padStart(9) : ""}`,
        );
      }
    }
    console.log("  browser: base, cand, change");
    for (const k of ["jsHeapUsedBytes", "jsHeapTotalBytes", "documents", "nodes"]) {
      const av = base.retainedMemory?.browser?.[k];
      const bv = cand.retainedMemory?.browser?.[k];
      console.log(
        `    ${k.padEnd(40)} ${fmt(av ?? null).padStart(14)} ${fmt(bv ?? null).padStart(14)} ${av !== undefined && bv !== undefined ? pctText(pct(av, bv)).padStart(9) : ""}`,
      );
    }
  }
  const missing = Object.keys(base.edits).filter((k) => !(k in cand.edits));
  if (missing.length) console.log(`\nkinds only in base: ${missing.join(", ")}`);
} else {
  const lines = (path) =>
    read(path)
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  const bl = lines(basePath);
  const cl = lines(candPath);
  console.log(`base: ${basePath} (${bl.length} rows)\ncand: ${candPath} (${cl.length} rows)`);
  for (const b of bl) {
    const c = cl.find((x) => x.modules === b.modules && x.readers === b.readers);
    if (!c) continue;
    console.log(
      `\n##### modules ${b.modules} readers ${b.readers} (base label ${b.label}, cand label ${c.label})`,
    );
    for (const kind of ["sourceBody", "routerKey", "clientOnly"]) {
      if (!b[kind] || !c[kind]) continue;
      console.log(
        `\n=== ${kind} (min / median / max ms; n ${b[kind].samples.total.length} vs ${c[kind].samples.total.length}) ===`,
      );
      const stage = (name, xs, ys) => {
        const a = range(xs);
        const d = range(ys);
        console.log(
          `  ${name.padEnd(46)} base ${rangeText(a).padEnd(28)} cand ${rangeText(d).padEnd(28)} ${overlap(a, d).padEnd(8)} ${a && d ? pctText(pct(a[1], d[1])) : ""}`,
        );
      };
      for (const m of ["total", "prep", "owners"]) stage(m, b[kind].samples[m], c[kind].samples[m]);
      const names = [
        ...new Set([
          ...Object.keys(b[kind].samples.spans ?? {}),
          ...Object.keys(c[kind].samples.spans ?? {}),
        ]),
      ]
        .filter(
          (n) =>
            Math.max(
              median(b[kind].samples.spans[n] ?? [0]),
              median(c[kind].samples.spans[n] ?? [0]),
            ) >= 1 || showAll,
        )
        .sort(
          (x, y) =>
            Math.abs(
              pct(median(b[kind].samples.spans[y] ?? [0]), median(c[kind].samples.spans[y] ?? [0])),
            ) -
            Math.abs(
              pct(median(b[kind].samples.spans[x] ?? [0]), median(c[kind].samples.spans[x] ?? [0])),
            ),
        );
      for (const n of names.slice(0, showAll ? names.length : top))
        stage(n, b[kind].samples.spans[n] ?? [], c[kind].samples.spans[n] ?? []);
      // Bench warm-up runs are already dropped; a profiled run keeps its counts but not its timings.
      const runs = (w) => w.map((r) => ({ counts: r.counts ?? {} }));
      const bw = runs(b[kind].work);
      const cw = runs(c[kind].work);
      const mm = (list) =>
        Object.fromEntries(
          [...new Set(list.flatMap((x) => Object.keys(x.counts)))].map((n) => [
            n,
            median(list.map((x) => x.counts[n] ?? 0)),
          ]),
        );
      table("per-run counters (median)", mm(bw), mm(cw), top);
    }
  }
}
