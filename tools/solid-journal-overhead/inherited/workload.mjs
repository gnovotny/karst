// INHERITED PROBE — copied 2026-08-15 from the 2026-08-14 session scratchpad `solid-divergence/bench/workload.mjs`.
// Divergence-test evidence: the W1–W3 timing workloads behind the 4–19% read-hook and ≤2% journal-overhead measurements.
// Consumed by tools/solid-journal-overhead. Runs against an ESM index passed on argv; no repo package imports it.

// Timing harness. Usage: node workload.mjs <path-to-dist-prod-index.js> <reps>
// Prints JSON: { workload: medianMs }
const [, , distPath, repsArg] = process.argv;
const REPS = Number(repsArg ?? 9);
const S = await import(distPath);
const { createSignal, createMemo, createEffect, createRoot, flush } = S;

const COUNT = 10_000;
const FANOUT = 1_000;
const DEPTH = 100;
const WIDTH = 10;

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function time(fn) {
  const t0 = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - t0) / 1e6;
}

const results = {};

function record(name, samples) {
  results[name] = +median(samples).toFixed(3);
}

// ---- W1: update1to1 — 10k independent signal->memo pairs, all written per rep.
{
  const setters = new Array(COUNT);
  createRoot(() => {
    for (let i = 0; i < COUNT; i++) {
      const [source, setSource] = createSignal(i);
      const m = createMemo(() => source() + 1);
      m();
      setters[i] = setSource;
    }
  });
  flush();
  const samples = [];
  let v = 0;
  for (let r = 0; r < REPS; r++) {
    v++;
    samples.push(
      time(() => {
        flush(() => {
          for (let i = 0; i < COUNT; i++) setters[i](v + i);
        });
      }),
    );
  }
  record("W1_update1to1", samples);
}

// ---- W2: wideRead — one memo reading FANOUT signals; one write invalidates it.
{
  let setOne;
  const reads = new Array(FANOUT);
  createRoot(() => {
    for (let i = 0; i < FANOUT; i++) {
      const [s, set] = createSignal(i);
      reads[i] = s;
      if (i === 0) setOne = set;
    }
    const m = createMemo(() => {
      let sum = 0;
      for (let i = 0; i < FANOUT; i++) sum += reads[i]();
      return sum;
    });
    createEffect(
      () => m(),
      () => {},
    );
  });
  flush();
  const samples = [];
  let v = 0;
  for (let r = 0; r < REPS; r++) {
    samples.push(
      time(() => {
        for (let k = 0; k < 200; k++) {
          v++;
          setOne(v);
          flush();
        }
      }),
    );
  }
  record("W2_wideRead", samples);
}

// ---- W3: deepChain — DEPTH x WIDTH grid, each layer reads the layer above.
{
  let setRoot;
  createRoot(() => {
    const [src, set] = createSignal(0);
    setRoot = set;
    let layer = [src];
    for (let d = 0; d < DEPTH; d++) {
      const next = new Array(WIDTH);
      const prev = layer;
      for (let w = 0; w < WIDTH; w++) {
        next[w] = createMemo(() => {
          let sum = 0;
          for (let i = 0; i < prev.length; i++) sum += prev[i]();
          return sum & 0xffff;
        });
      }
      layer = next;
    }
    for (let w = 0; w < WIDTH; w++) {
      const leaf = layer[w];
      createEffect(
        () => leaf(),
        () => {},
      );
    }
  });
  flush();
  const samples = [];
  let v = 0;
  for (let r = 0; r < REPS; r++) {
    samples.push(
      time(() => {
        for (let k = 0; k < 10; k++) {
          v++;
          setRoot(v);
          flush();
        }
      }),
    );
  }
  record("W3_deepChain", samples);
}

// ---- W4: create1to1 — construction path (one link per memo).
{
  const samples = [];
  for (let r = 0; r < REPS; r++) {
    const sources = new Array(COUNT);
    for (let i = 0; i < COUNT; i++) sources[i] = createSignal(i)[0];
    samples.push(
      time(() => {
        createRoot((dispose) => {
          for (let i = 0; i < COUNT; i++) {
            const source = sources[i];
            createMemo(() => source());
          }
          dispose();
        });
      }),
    );
  }
  record("W4_create1to1", samples);
}

console.log(JSON.stringify(results));
