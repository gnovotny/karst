// @vitest-environment jsdom
/**
 * Interpreted attachment registration render cost (plan interpreted-attachment-bases, D8): render
 * time, CPU time and retained heap of one interpreted application render with
 * `execution.attachmentHooks` on and nothing attached, against off, in one process. Measurement
 * only: it asserts that both arms render the same DOM, never a budget. Skipped unless
 * `KARST_RECORD_MEASUREMENTS=1`; writes one JSON summary to `RENDER_COST_OUTPUT` (default: the
 * temporary directory) that the receipt quotes. Environment: `RENDER_COST_BLOCKS` (measured blocks, default 30),
 * `RENDER_COST_WARMUP` (discarded blocks, default 5), `RENDER_COST_ROWS` (rows, default 300).
 *
 * Each block installs a fresh store per arm (outside the timed region), alternates arm order, and
 * times `render` plus `flush`. Heap is `heapUsed` after a forced GC with the tree mounted, minus
 * the same before rendering.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";
import { describe, expect, it } from "vitest";

const ENABLED = process.env.KARST_RECORD_MEASUREMENTS === "1";
const BLOCKS = Number(process.env.RENDER_COST_BLOCKS ?? 30);
const WARMUP = Number(process.env.RENDER_COST_WARMUP ?? 5);
const ROWS = Number(process.env.RENDER_COST_ROWS ?? 300);
const MAIN = "app/main.tsx";

const SOURCE = `import { For, createSignal } from "solid-js";
import { rows } from "probe";
function Item(props: { name: string }) {
  const [count, setCount] = createSignal(0);
  let local = 0;
  return (
    <li class="item">
      <b onClick={() => setCount(count() + 1)}>{props.name}</b>
      <span>{count()}</span>
      <button onMouseEnter={() => { local = local + 1; }}>go</button>
    </li>
  );
}
export default function App() {
  return <main><h1>Rows</h1><ul><For each={rows}>{(row) => <Item name={row} />}</For></ul></main>;
}
`;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

describe.skipIf(!ENABLED)("interpreted attachment render cost", () => {
  it("measures attachment hooks off against on with nothing attached", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const solid = await import("solid-js");
    const solidWeb = await import("@solidjs/web");
    const { defineInterpretedSlots } = await import("@karst/client-runtime/application-client");
    const { installInterpreterInstance } =
      await import("@karst/client-runtime/shared-client-adapter");
    const { normalizeProjectModules } = await import("@karst/nf-transform");
    const { decodeNfRecordV1, decodeNfUnitV1, NO_CATALOG_RECORDS_V1 } =
      await import("@karst/nf-core");
    const { deriveAuthenticatedAuthoredSiteRoster } =
      await import("../../authoring/src/authored-site-occurrences");
    const { prepareApplicationClient } = await import("../src/compile/application-interpreter");
    const { installClientExecution } = await import("../../client-runtime/src/image/install");

    const project = await normalizeProjectModules([{ path: MAIN, source: SOURCE }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "render-cost",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"a".repeat(32)}`,
    });
    const prepared = (hooks: boolean) =>
      prepareApplicationClient({
        project,
        defaults: {
          defaultExecutor: { client: "interpreter", server: "interpreter" },
          interpreterProfile: "relaxed",
          ...(hooks ? { attachmentHooks: true } : {}),
        },
        ssr: false,
        entry: `${MAIN}#App`,
        installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
        transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
      })!;
    const arms = { off: prepared(false), on: prepared(true) };
    const native = { ...solidWeb, ...solid };
    const rows = Array.from({ length: ROWS }, (_, i) => `row ${i}`);
    const unexpected = (): never => {
      throw new Error("unexpected host port use");
    };

    const sample = async (arm: "off" | "on") => {
      const record = arms[arm];
      const store = installClientExecution(undefined, undefined, false);
      const successor = (
        await installInterpreterInstance({
          kind: "application",
          recordId: record.id,
          release: {
            versionId: `b3:${"9".repeat(32)}`,
            clientImageId: `b3:${"d".repeat(32)}`,
          },
          record: decodeNfRecordV1(record.recordBytes, { verify: "issuer" }, record.recordParts),
          units: new Map(
            [...record.units.values()].map((row) => [
              row.id,
              decodeNfUnitV1(row.bytes, { verify: "issuer" }),
            ]),
          ),
          library: native,
          importLibrary: async (binding: { readonly specifier: string }) =>
            binding.specifier === "probe" ? { rows } : native,
          store: store._$clientStore!,
          ref: store._$ref,
        } as never)
      ).successor;
      defineInterpretedSlots(successor, store, {
        bindServerOperation: unexpected,
        bindManagedRouterAction: unexpected,
        bindNativeRouterQuery: unexpected,
      } as never);
      const host = document.createElement("div");
      document.body.append(host);
      const app = store._$ref(`${MAIN}#App` as never) as (props: object) => unknown;
      gc();
      gc();
      const heapBefore = process.memoryUsage().heapUsed;
      const cpuBefore = process.cpuUsage();
      const start = performance.now();
      const dispose = solidWeb.render(() => app({}) as never, host);
      solid.flush();
      const wall = performance.now() - start;
      const cpu = process.cpuUsage(cpuBefore);
      gc();
      gc();
      const heap = process.memoryUsage().heapUsed - heapBefore;
      const html = host.innerHTML;
      dispose();
      host.remove();
      store.dispose();
      solid.flush();
      return { wall, cpu: (cpu.user + cpu.system) / 1000, heap, html };
    };

    type Sample = { wall: number; cpu: number; heap: number };
    const samples: Record<"off" | "on", Sample[]> = { off: [], on: [] };
    const html: Record<"off" | "on", string> = { off: "", on: "" };
    const procLoad = { start: readFileSync("/proc/loadavg", "utf8").trim(), end: "" };
    const cpuStart = process.cpuUsage();
    for (let block = 0; block < WARMUP + BLOCKS; block += 1) {
      const order: ("off" | "on")[] = block % 2 === 0 ? ["off", "on"] : ["on", "off"];
      for (const arm of order) {
        const { html: out, ...measured } = await sample(arm);
        html[arm] = out;
        if (block >= WARMUP) samples[arm].push(measured);
      }
    }
    const cpuTotal = process.cpuUsage(cpuStart);
    procLoad.end = readFileSync("/proc/loadavg", "utf8").trim();
    expect(html.on).toBe(html.off);
    expect(html.on).toContain(`row ${ROWS - 1}`);

    const summary = (arm: "off" | "on") => ({
      wallMs: {
        median: median(samples[arm].map((s) => s.wall)),
        min: Math.min(...samples[arm].map((s) => s.wall)),
      },
      cpuMs: {
        median: median(samples[arm].map((s) => s.cpu)),
        min: Math.min(...samples[arm].map((s) => s.cpu)),
      },
      heapBytes: { median: median(samples[arm].map((s) => s.heap)) },
    });
    const off = summary("off");
    const on = summary("on");
    const result = {
      schema: "attachment-interpreted-render-cost",
      rows: ROWS,
      elementsPerRow: 4,
      blocks: BLOCKS,
      warmup: WARMUP,
      node: process.version,
      procLoadavg: procLoad,
      processCpuMs: (cpuTotal.user + cpuTotal.system) / 1000,
      off,
      on,
      delta: {
        wallMedianPct: ((on.wallMs.median - off.wallMs.median) / off.wallMs.median) * 100,
        cpuMedianPct: ((on.cpuMs.median - off.cpuMs.median) / off.cpuMs.median) * 100,
        heapMedianBytes: on.heapBytes.median - off.heapBytes.median,
        heapMedianPct: ((on.heapBytes.median - off.heapBytes.median) / off.heapBytes.median) * 100,
      },
    };
    const output = process.env.RENDER_COST_OUTPUT ?? join(tmpdir(), "attachment-render-cost.json");
    writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
  }, 600_000);
});
