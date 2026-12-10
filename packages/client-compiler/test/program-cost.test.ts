/**
 * Runtime cost of the interpreted client versus native, measured in
 * the same Chrome page and Solid runtime. Measurement only: it asserts DOM
 * parity between the arms, never a timing threshold. Skipped unless
 * `KARST_MEASURE_PROGRAM` is set; the record is printed to the console.
 *
 * Each arm mounts the same authored component over its own store (app/bench.ts
 * hands out one store per component instance in mount order: native 0, program
 * 1), so writes to one arm never touch the other. Timed windows run in the page
 * with `performance.now()` and end when the DOM reflects the write.
 *
 * (a) "render": the store's rows go from empty to 1,000; the `For` creates 1,000
 *     `<li>` rows inside the already-mounted component. This is list render cost,
 *     not the probe's boot-time mount, which the harness does not expose.
 * (b) "update": one row's label is written through the store.
 */
import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { runProgramProbe, type ProgramProbe, type ProbeModule } from "./program-probe/harness";
import type { EntryCounts } from "./program-probe/harness";

const BROWSER_TIMEOUT_MS = 600_000;
const NESTING_TIMEOUT_MS = 1_800_000;
const HIGH_ENTRY_CAP = 100_000;
const ROWS = 1_000;
const WARMUP = 1;
const REPETITIONS = 5;
const UPDATED_INDEX = 500;
const ARMS = ["native", "program"] as const;
type Arm = (typeof ARMS)[number];

const BENCH_MODULE: ProbeModule = {
  path: "app/bench.ts",
  source: `import { createStore } from "solid-js";

interface Row {
  id: number;
  label: string;
}

interface BenchState {
  rows: Row[];
  selected: number;
}

const stores: { state: BenchState; set: (fn: (draft: BenchState) => void) => void }[] = [];

export function openStore() {
  const [state, set] = createStore<BenchState>({ rows: [], selected: 3 });
  stores.push({ state, set });
  return state;
}

export function fill(index: number, count: number, tag: string): void {
  const rows: Row[] = [];
  for (let i = 0; i < count; i++) rows.push({ id: i, label: tag + " " + i });
  stores[index].set((draft) => {
    draft.rows = rows;
  });
}

export function clearRows(index: number): void {
  stores[index].set((draft) => {
    draft.rows = [];
  });
}

export function relabel(index: number, row: number, label: string): void {
  stores[index].set((draft) => {
    draft.rows[row].label = label;
  });
}
`,
};

const TABLE_SOURCE = `import { For } from "solid-js";
import { openStore } from "./bench";

export function Table() {
  const state = openStore();
  return (
    <ul>
      <For each={state.rows}>
        {(item) => <li class={state.selected === item.id ? "row selected" : "row"}>{item.label}</li>}
      </For>
    </ul>
  );
}
`;

interface Stats {
  readonly median: number;
  readonly min: number;
  readonly max: number;
  readonly samples: readonly number[];
}

function stats(samples: readonly number[]): Stats {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return { median, min: sorted[0]!, max: sorted[sorted.length - 1]!, samples: [...samples] };
}

const delta = (after: EntryCounts | null, before: EntryCounts | null): EntryCounts | null =>
  after === null || before === null
    ? null
    : {
        component: after.component - before.component,
        read: after.read - before.read,
        callback: after.callback - before.callback,
      };

interface PageBench {
  __PROBE: { app: Record<string, Record<string, (...args: unknown[]) => void>> };
}

/**
 * Runs one bench call in the page and returns the milliseconds until the DOM
 * reflects it. Yields by microtask first (Solid flushes in a microtask), then
 * by macrotask.
 */
async function timed(
  probe: ProgramProbe,
  arm: Arm,
  call: { readonly fn: string; readonly args: readonly unknown[] },
  wanted: { readonly rows: number; readonly text: string | null },
  updatedIndex: number,
): Promise<number> {
  return probe.page.evaluate(
    async ([armIndex, id, request, expectation, rowIndex]) => {
      const bench = (globalThis as unknown as PageBench).__PROBE.app["app/bench.ts"]!;
      const container = document.getElementById(`mount-${id}`)!;
      const reflected = (): boolean => {
        const rows = container.querySelectorAll("li");
        if (rows.length !== expectation.rows) return false;
        return expectation.text === null || rows[rowIndex]!.textContent === expectation.text;
      };
      const yieldTask = () =>
        new Promise<void>((resolve) => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => resolve();
          channel.port2.postMessage(0);
        });
      const start = performance.now();
      bench[request.fn]!(armIndex, ...request.args);
      for (let i = 0; i < 50 && !reflected(); i++) await Promise.resolve();
      for (let i = 0; i < 1_000 && !reflected(); i++) await yieldTask();
      const end = performance.now();
      if (!reflected()) throw new Error("DOM never reflected the write");
      return end - start;
    },
    [ARMS.indexOf(arm), arm, call, wanted, updatedIndex] as const,
  );
}

const macrotask = (probe: ProgramProbe) =>
  probe.page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

async function measureArm(probe: ProgramProbe, arm: Arm, cycle: number) {
  const before = await probe.entries(arm);
  const render = await timed(
    probe,
    arm,
    { fn: "fill", args: [ROWS, "row"] },
    { rows: ROWS, text: null },
    UPDATED_INDEX,
  );
  const afterRender = await probe.entries(arm);
  const label = `updated ${cycle}`;
  const update = await timed(
    probe,
    arm,
    { fn: "relabel", args: [UPDATED_INDEX, label] },
    { rows: ROWS, text: label },
    UPDATED_INDEX,
  );
  const afterUpdate = await probe.entries(arm);
  await probe.page.evaluate(
    ([index]) => {
      (globalThis as unknown as PageBench).__PROBE.app["app/bench.ts"]!.clearRows!(index);
    },
    [ARMS.indexOf(arm)] as const,
  );
  await macrotask(probe);
  await macrotask(probe);
  return {
    render,
    update,
    renderEntries: delta(afterRender, before),
    updateEntries: delta(afterUpdate, afterRender),
  };
}

// ---------------------------------------------------------------------------
// Nesting headroom: one page per probe run, one mount per candidate depth.
// ---------------------------------------------------------------------------

const TREE_SOURCE = `import { Errored } from "solid-js";
import { describe, openDepth } from "./depth";

function Tree(props: { n: number }) {
  return <div>{props.n > 0 ? <Tree n={props.n - 1} /> : <span class="leaf">leaf</span>}</div>;
}

export function Host() {
  const n = openDepth();
  return (
    <Errored fallback={(err) => <p class="err">{describe(err())}</p>}>
      <Tree n={n} />
    </Errored>
  );
}
`;

function depthModule(depths: readonly number[]): ProbeModule {
  return {
    path: "app/depth.ts",
    source: `const depths: number[] = ${JSON.stringify(depths)};
let next = 0;

export function openDepth(): number {
  const depth = depths[next];
  next += 1;
  return depth;
}

export function describe(error: unknown): string {
  return (error instanceof Error ? error.name : "other") + "|" + ((error as Error | null)?.message ?? "no-message");
}
`,
  };
}

interface DepthResult {
  readonly n: number;
  readonly ok: boolean;
  readonly error: string | null;
  readonly entries: EntryCounts | null;
}

async function runDepths(
  arm: Arm,
  maxEntryDepth: number | undefined,
  depths: readonly number[],
): Promise<{ results: DepthResult[]; pageErrors: readonly string[] }> {
  const mounts = depths.map((_, i) => ({
    id: `m${i}`,
    arm,
    ...(maxEntryDepth === undefined ? {} : { maxEntryDepth }),
  }));
  const { observed, errors } = await runProgramProbe({
    appModules: [depthModule(depths)],
    program: { path: "app/host.tsx", source: TREE_SOURCE, component: "Host" },
    mounts,
    bootTimeoutMs: 300_000,
    observe: async (probe) => {
      const results: DepthResult[] = [];
      for (const [i, n] of depths.entries()) {
        const leaf = await probe.page.locator(`#mount-m${i} .leaf`).count();
        const error =
          (await probe.page.locator(`#mount-m${i} .err`).count()) === 0
            ? null
            : await probe.text(`m${i}`, ".err");
        results.push({
          n,
          ok: leaf === 1 && error === null,
          error,
          entries: await probe.entries(`m${i}`),
        });
      }
      return results;
    },
  });
  return { results: observed, pageErrors: errors };
}

/** Coarse grid, then repeated even subdivisions of the (largest ok, smallest failing) bracket. */
async function findLimit(
  arm: Arm,
  maxEntryDepth: number | undefined,
  coarse: readonly number[],
  entryCounts: Map<number, EntryCounts>,
) {
  const runs: { depths: number[]; pageErrors: readonly string[] }[] = [];
  const seen = new Map<number, DepthResult>();
  const run = async (depths: number[]) => {
    const { results, pageErrors } = await runDepths(arm, maxEntryDepth, depths);
    runs.push({ depths, pageErrors });
    for (const result of results) {
      seen.set(result.n, result);
      if (result.ok && result.entries !== null) entryCounts.set(result.n, result.entries);
    }
  };
  const bracket = () => {
    const failing = [...seen.values()].filter((r) => !r.ok).map((r) => r.n);
    const firstFail = failing.length === 0 ? undefined : Math.min(...failing);
    const ok = [...seen.values()]
      .filter((r) => r.ok && (firstFail === undefined || r.n < firstFail))
      .map((r) => r.n);
    return { lo: ok.length === 0 ? -1 : Math.max(...ok), hi: firstFail };
  };
  await run([...coarse]);
  for (let guard = 0; guard < 6; guard++) {
    const { lo, hi } = bracket();
    if (hi === undefined || hi - lo <= 1) break;
    const points: number[] = [];
    const steps = Math.min(14, hi - lo - 1);
    for (let k = 1; k <= steps; k++) points.push(lo + Math.round((k * (hi - lo)) / (steps + 1)));
    await run([...new Set(points)].filter((n) => n > lo && n < hi));
  }
  const { lo, hi } = bracket();
  return {
    largestOkN: lo,
    smallestFailingN: hi ?? null,
    firstFailure: hi === undefined ? null : seen.get(hi)!.error,
    probedRuns: runs.length,
    pageErrors: [...new Set(runs.flatMap((r) => r.pageErrors))].slice(0, 5),
  };
}

function sh(command: string): string {
  try {
    return execSync(command, { encoding: "utf8" }).trim();
  } catch (error) {
    return `unavailable: ${(error as Error).message}`;
  }
}

describe.skipIf(!process.env.KARST_MEASURE_PROGRAM)("program F4: runtime cost", () => {
  let recorded: Record<string, unknown> = {};

  it(
    "measures list render and single-row update, interpreted versus native",
    async () => {
      const loadBefore = sh("uptime");
      const { observed, errors } = await runProgramProbe({
        appModules: [BENCH_MODULE],
        program: { path: "app/table.tsx", source: TABLE_SOURCE, component: "Table" },
        observe: async (probe) => {
          const samples: Record<Arm, { render: number[]; update: number[] }> = {
            native: { render: [], update: [] },
            program: { render: [], update: [] },
          };
          let programEntries: { render: EntryCounts | null; update: EntryCounts | null } = {
            render: null,
            update: null,
          };
          // Warm-up, then repetitions with the arms alternating to spread drift evenly.
          for (let cycle = 0; cycle < WARMUP + REPETITIONS; cycle++) {
            for (const arm of ARMS) {
              const result = await measureArm(probe, arm, cycle);
              if (cycle < WARMUP) continue;
              samples[arm].render.push(result.render);
              samples[arm].update.push(result.update);
              if (arm === "program")
                programEntries = { render: result.renderEntries, update: result.updateEntries };
            }
          }
          // Parity: leave both arms in the same final state and compare DOM.
          for (const arm of ARMS) {
            await probe.page.evaluate(
              ([index, rows]) => {
                const bench = (globalThis as unknown as PageBench).__PROBE.app["app/bench.ts"]!;
                bench.fill!(index, rows, "row");
              },
              [ARMS.indexOf(arm), ROWS] as const,
            );
          }
          await macrotask(probe);
          await macrotask(probe);
          for (const arm of ARMS) {
            await probe.page.evaluate(
              ([index]) => {
                (globalThis as unknown as PageBench).__PROBE.app["app/bench.ts"]!.relabel!(
                  index,
                  500,
                  "final",
                );
              },
              [ARMS.indexOf(arm)] as const,
            );
          }
          await macrotask(probe);
          await macrotask(probe);
          return {
            samples,
            programEntries,
            html: { native: await probe.html("native"), program: await probe.html("program") },
            rows: {
              native: await probe.page.locator("#mount-native li").count(),
              program: await probe.page.locator("#mount-program li").count(),
            },
            chrome: probe.page.context().browser()?.version() ?? "unknown",
          };
        },
      });
      const loadAfter = sh("uptime");

      expect(errors).toEqual([]);
      expect(observed.rows).toEqual({ native: ROWS, program: ROWS });
      expect(observed.html.program).toBe(observed.html.native);
      expect(observed.html.native).toContain(">final<");
      expect(observed.html.native).toContain('class="row selected">row 3<');

      const summary = (arm: Arm) => ({
        render: stats(observed.samples[arm].render),
        update: stats(observed.samples[arm].update),
      });
      const native = summary("native");
      const program = summary("program");
      const record = {
        timestamp: new Date().toISOString(),
        question:
          "Runtime cost: interpreted (relaxed shared evaluator) versus native, same page and Solid runtime",
        method: {
          rows: ROWS,
          warmupCycles: WARMUP,
          repetitions: REPETITIONS,
          updatedRowIndex: UPDATED_INDEX,
          clock: "performance.now() in the page, from the store write to the DOM reflecting it",
          render:
            "store rows empty -> 1000 inside the mounted component (For creates 1000 li rows); not the boot-time mount",
          update: "one row's label written through the store",
          order: "arms alternate per cycle in one page; each arm has its own store",
          unit: "ms",
        },
        machine: {
          cpu: sh("lscpu | head -20"),
          nproc: sh("nproc"),
          chrome: observed.chrome,
          loadBefore,
          loadAfter,
        },
        native,
        program,
        ratio: {
          renderMedian: program.render.median / native.render.median,
          updateMedian: program.update.median / native.update.median,
        },
        programEntries: observed.programEntries,
        parity: "final DOM of both arms identical (asserted)",
      };
      recorded = record;
      console.log(
        `program F4 render/update: ${JSON.stringify({
          ratio: record.ratio,
          medianMs: {
            native: { render: native.render.median, update: native.update.median },
            program: { render: program.render.median, update: program.update.median },
          },
          programEntries: record.programEntries,
          load: { before: loadBefore, after: loadAfter },
        })}`,
      );
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "finds component nesting headroom for the native arm and the program arm",
    async () => {
      const caps: Record<string, unknown> = {};
      const entryCounts = new Map<number, EntryCounts>();
      const programHigh = await findLimit(
        "program",
        HIGH_ENTRY_CAP,
        [0, 10, 20, 40, 80, 160, 320, 640, 1_280, 2_560, 5_120],
        entryCounts,
      );
      const programDefault = await findLimit(
        "program",
        undefined,
        [0, 1, 2, 4, 8, 16, 24, 32, 48, 64, 96],
        new Map(),
      );
      const native = await findLimit(
        "native",
        undefined,
        [0, 10, 100, 1_000, 2_000, 4_000, 8_000, 16_000, 32_000],
        new Map(),
      );
      const perLevel = (kind: keyof EntryCounts) =>
        (entryCounts.get(10)![kind] - entryCounts.get(0)![kind]) / 10;
      Object.assign(caps, {
        question:
          "Largest n of `Tree n={n}` (div > Tree > ... > leaf span) that renders before failure; n counts nested component levels",
        programHighCap: { maxEntryDepth: HIGH_ENTRY_CAP, ...programHigh },
        programDefaultCap: { maxEntryDepth: 128, ...programDefault },
        native,
        programEntriesPerLevel: {
          component: perLevel("component"),
          read: perLevel("read"),
          callback: perLevel("callback"),
          note: "slope of entries(mount) between n=0 and n=10 mounts of the high-cap arm",
        },
      });
      console.log(`program F4 nesting headroom: ${JSON.stringify(caps)}`);
      const full = { ...recorded, nestingHeadroom: caps };
      console.log(`program F4 summary: ${JSON.stringify(full)}`);
    },
    NESTING_TIMEOUT_MS,
  );
});
