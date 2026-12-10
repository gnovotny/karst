/**
 * Dormant attachment cost: the dormant
 * runtime rows (heap, DOM/SSR bytes, emitted code, mount/hydration and all-row update compute).
 * Measurement only: it asserts arm validity and DOM/SSR identity, never a budget. Skipped unless
 * `KARST_MEASURE_ATTACHMENT_COST=1`; the record goes to `KARST_ATTACHMENT_COST_OUTPUT`
 * (default: a temporary directory). Shared-library and compile/edit rows are separate tools beside the record.
 *
 * Arms: the same source compiled by the production path with `execution.attachmentHooks` off
 * (`off`) and on with nothing attached (`on`). Blocks alternate arm order; each sample is a fresh
 * browser context. Environment: `ATTACHMENT_COST_BLOCKS` (measured blocks, default 100),
 * `ATTACHMENT_COST_WARMUP` (discarded blocks, default 4).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { cpus, loadavg, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const ENABLED = process.env.KARST_MEASURE_ATTACHMENT_COST === "1";
const BLOCKS = Number(process.env.ATTACHMENT_COST_BLOCKS ?? 100);
const WARMUP = Number(process.env.ATTACHMENT_COST_WARMUP ?? 4);
const UPDATES = 20;
const UPDATES_DISCARDED = 5;
const MB = 1024 * 1024;
/** One-minute load average bound of the supplementary load-filtered analysis. */
const LOAD_BOUND = Number(process.env.ATTACHMENT_COST_LOAD_BOUND ?? 2);

describe.skipIf(!ENABLED)("dormant attachment cost", () => {
  it("measures attachment support off against on-but-empty, CSR and hydration", async () => {
    const { FIXTURE, ROWS, compileArm } = await import("./attachment-cost/fixture");
    const harness = await import("./attachment-cost/harness");
    const stats = await import("./attachment-cost/stats");
    const { newChromeContext } = await import("./shared-chrome");
    const { transform } = await import("esbuild");
    const repo = join(import.meta.dirname, "../../..");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    const loadAtStart = loadavg();

    const arms = [
      { name: "off", compiled: await compileArm(FIXTURE, false) },
      { name: "on", compiled: await compileArm(FIXTURE, true) },
    ] as const;
    const [off, on] = arms;

    // Emitted code: the workload's application modules (cold plus any dynamic modules).
    const code = Object.fromEntries(
      await Promise.all(
        arms.map(async (arm) => {
          const modules = [arm.compiled.emitted.cold, ...arm.compiled.emitted.dynamicModules];
          const text = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
          const minified = (
            await transform(text, { minify: true, format: "esm", target: "es2022" })
          ).code;
          return [
            arm.name,
            {
              modules: modules.length,
              bytes: Buffer.byteLength(text),
              gzip: gzipSync(text, { level: 9 }).length,
              minifiedBytes: Buffer.byteLength(minified),
              minifiedGzip: gzipSync(minified, { level: 9 }).length,
              ecosystemBytes: arm.compiled.emitted.ecosystem?.bytes.length ?? 0,
              libraryHash: arm.compiled.emitted.library.hash,
            },
          ];
        }),
      ),
    );
    const onCold = new TextDecoder().decode(on.compiled.emitted.cold.bytes);
    const offCold = new TextDecoder().decode(off.compiled.emitted.cold.bytes);
    expect(offCold).not.toContain("_$attach(");
    const support = [...on.compiled.emitted.attachmentSupport!].map(([slot, table]) => {
      const anchors = table.anchors;
      const supportedSides = anchors
        .flatMap((row) => [row.before, row.after])
        .filter((side) => "placement" in side).length;
      return {
        slot,
        anchors: anchors.length,
        retainedElements: anchors.filter((row) => row.element !== null).length,
        supportedPositions: supportedSides,
        handlers: anchors.flatMap((row) => row.handlers).filter((handler) => "handler" in handler)
          .length,
      };
    });
    const sites = {
      registrations: (onCold.match(/= _\$attach\(/g) ?? []).length,
      elementSites: (onCold.match(/\.e\(\d+, /g) ?? []).length,
      handlerSites: (onCold.match(/\.h\(\d+, /g) ?? []).length,
    };
    const row = support.find((entry) => entry.slot === "app/main.tsx#Row")!;
    const app = support.find((entry) => entry.slot === "app/main.tsx#App")!;
    expect(row.retainedElements).toBe(10);
    const instances = {
      registrations: ROWS + 1,
      retainedElements: ROWS * row.retainedElements + app.retainedElements,
      dispatchers: ROWS * row.handlers,
    };

    // SSR: the production render adapter over each arm's sealed plan.
    const documents = new Map(
      await Promise.all(
        arms.map(async (arm) => [arm.name, await harness.serverDocument(arm.compiled)] as const),
      ),
    );
    const ssr = {
      htmlBytes: Object.fromEntries(
        arms.map((arm) => [arm.name, Buffer.byteLength(documents.get(arm.name)!.html)]),
      ),
      scriptBytes: Object.fromEntries(
        arms.map((arm) => [arm.name, Buffer.byteLength(documents.get(arm.name)!.script)]),
      ),
      identicalHtml: documents.get("off")!.html === documents.get("on")!.html,
      identicalScript: documents.get("off")!.script === documents.get("on")!.script,
      identicalServerModules:
        JSON.stringify(off.compiled.artifact.serverModules) ===
        JSON.stringify(on.compiled.artifact.serverModules),
    };
    expect(documents.get("off")!.html).toContain(`data-row="${ROWS - 1}"`);

    const served = await harness.serveArms(arms, documents);
    const samples: (Awaited<ReturnType<typeof harness.timedSample>> & {
      readonly load1: number;
    })[] = [];
    const validation: Awaited<ReturnType<typeof harness.validate>>[] = [];
    let chrome = "";
    try {
      for (const mode of ["csr", "hydrate"] as const) {
        for (const arm of arms) {
          const context = await newChromeContext();
          chrome ||= context.browser()?.version() ?? "";
          try {
            validation.push(await harness.validate(context, served.origin, arm, mode));
          } finally {
            await context.close();
          }
        }
      }
      for (const mode of ["csr", "hydrate"] as const) {
        for (let block = -WARMUP; block < BLOCKS; block++) {
          for (const [position, arm] of harness.blockOrder(arms, block).entries()) {
            const context = await newChromeContext();
            try {
              const sample = await harness.timedSample(
                context,
                served.origin,
                arm,
                mode,
                block,
                position,
                UPDATES,
              );
              // One-minute load average when the sample ends: supplementary load filtering only.
              if (block >= 0) samples.push({ ...sample, load1: loadavg()[0]! });
            } finally {
              await context.close();
            }
          }
        }
      }
    } finally {
      await served.close();
    }

    // Validation: identical DOM, hydration identity and event behavior across arms.
    const pick = (arm: string, mode: string) =>
      validation.find((row) => row.arm === arm && row.mode === mode)!;
    const dom = Object.fromEntries(
      (["csr", "hydrate"] as const).map((mode) => {
        const [a, b] = [pick("off", mode), pick("on", mode)];
        return [
          mode,
          {
            identicalHtmlAfterMount: a.htmlAfterMount === b.htmlAfterMount,
            identicalHtmlAfterEvents: a.htmlAfterEvents === b.htmlAfterEvents,
            domNodes: { off: a.dom.nodes, on: b.dom.nodes },
            jsEventListeners: { off: a.dom.jsEventListeners, on: b.dom.jsEventListeners },
            claims: {
              off: {
                serverKeys: a.claims.serverKeys,
                claimed: a.claims.claimed.length,
                misses: a.claims.misses.length,
                serverNodesKept: `${a.claims.serverNodesKept}/${a.claims.serverNodes}`,
              },
              on: {
                serverKeys: b.claims.serverKeys,
                claimed: b.claims.claimed.length,
                misses: b.claims.misses.length,
                serverNodesKept: `${b.claims.serverNodesKept}/${b.claims.serverNodes}`,
              },
            },
            identicalClaims: JSON.stringify(a.claims) === JSON.stringify(b.claims),
            events: { off: a.events, on: b.events },
            handlerNames: { off: a.handler, on: b.handler },
            errors: { off: a.errors, on: b.errors },
          },
        ];
      }),
    );
    for (const mode of ["csr", "hydrate"] as const) {
      const row = dom[mode]!;
      expect(row.identicalHtmlAfterMount).toBe(true);
      expect(row.identicalHtmlAfterEvents).toBe(true);
      expect(row.events.on).toEqual({ edit: "editing", rank: String((500 % 7) + 1), draft: "x" });
      expect(row.events.off).toEqual(row.events.on);
      expect(row.errors).toEqual({ off: [], on: [] });
    }
    expect(dom.hydrate!.identicalClaims).toBe(true);
    expect(dom.hydrate!.claims.on.misses).toBe(0);

    // Paired estimates per mode.
    const results: Record<string, unknown>[] = [];
    const summary: Record<string, unknown> = {};
    for (const mode of ["csr", "hydrate"] as const) {
      const at = (arm: string, block: number) =>
        samples.find(
          (sample) => sample.mode === mode && sample.arm === arm && sample.block === block,
        )!;
      const allBlocks = Array.from({ length: BLOCKS }, (_, block) => block);
      // Supplementary only: blocks whose two samples both ended under the load bound.
      const quietBlocks = allBlocks.filter(
        (block) => at("off", block).load1 <= LOAD_BOUND && at("on", block).load1 <= LOAD_BOUND,
      );
      const paired = (
        extract: (sample: (typeof samples)[number]) => readonly number[],
        statistic: (values: readonly number[]) => number,
        blocks = allBlocks,
      ) =>
        stats.pairedBootstrap(
          blocks.map((block) => extract(at("off", block))),
          blocks.map((block) => extract(at("on", block))),
          statistic,
        );
      const p95 = (values: readonly number[]) => stats.quantile(values, 0.95);
      const mountedHeap = paired(
        (sample) => [sample.heap.mounted - sample.heap.loaded],
        stats.mean,
      );
      const retainedHeap = paired(
        (sample) => [sample.heap.mounted - sample.heap.start],
        stats.mean,
      );
      const loadedHeap = paired((sample) => [sample.heap.loaded - sample.heap.start], stats.mean);
      const mount = paired((sample) => [sample.mount.mountMs], p95);
      const reveal = paired((sample) => [sample.mount.revealMs], p95);
      const mountMedian = paired((sample) => [sample.mount.mountMs], stats.median);
      const update = paired((sample) => sample.updateMs.slice(UPDATES_DISCARDED), p95);
      const updateMedian = paired(
        (sample) => sample.updateMs.slice(UPDATES_DISCARDED),
        stats.median,
      );
      const mountLimit = Math.min(Math.max(5, 0.1 * mount.baseline), 25);
      const quiet =
        quietBlocks.length < 10
          ? { blocks: quietBlocks.length }
          : {
              blocks: quietBlocks.length,
              loadBound: LOAD_BOUND,
              mount: paired((sample) => [sample.mount.mountMs], p95, quietBlocks),
              mountMedian: paired((sample) => [sample.mount.mountMs], stats.median, quietBlocks),
              update: paired(
                (sample) => sample.updateMs.slice(UPDATES_DISCARDED),
                p95,
                quietBlocks,
              ),
            };
      summary[mode] = {
        mountedHeap,
        retainedHeap,
        loadedHeap,
        mount,
        reveal,
        mountMedian,
        update,
        updateMedian,
        supplementaryLoadFiltered: quiet,
      };
      results.push(
        {
          row: "Dormant retained JS heap (mounted, after GC)",
          mode,
          unit: "bytes",
          ...mountedHeap,
          budget: "<= 4 MB and <= 25%",
          verdict: stats.combine(
            stats.verdict(mountedHeap.ci95, 4 * MB),
            stats.verdict(mountedHeap.ratioCi95, 0.25),
          ),
        },
        {
          row: "Dormant retained JS heap (code load + mount)",
          mode,
          unit: "bytes",
          ...retainedHeap,
          budget: "<= 4 MB and <= 25%",
          verdict: stats.combine(
            stats.verdict(retainedHeap.ci95, 4 * MB),
            stats.verdict(retainedHeap.ratioCi95, 0.25),
          ),
        },
        {
          row: "Loaded code heap (cold module evaluated)",
          mode,
          unit: "bytes",
          ...loadedHeap,
          budget: "reported",
          verdict: "REPORTED",
        },
        {
          row: "Dormant mount/hydration compute, p95",
          mode,
          unit: "ms",
          ...mount,
          budget: `<= ${mountLimit.toFixed(2)} ms (max(5, 10% baseline p95), ceiling 25)`,
          verdict: stats.verdict(mount.ci95, mountLimit),
        },
        {
          row: "Dormant all-row signal update, p95",
          mode,
          unit: "ms",
          ...update,
          budget: "<= 1 ms",
          verdict: stats.verdict(update.ci95, 1),
        },
      );
    }

    const record = {
      schema: "karst.attachment-dormant-cost.v1",
      date: new Date().toISOString(),
      commit: git("rev-parse", "HEAD"),
      dirty: git("status", "--porcelain", "--", "packages").split("\n").filter(Boolean),
      environment: {
        cpu: cpus()[0]?.model,
        logicalCpus: cpus().length,
        memoryBytes: totalmem(),
        node: process.version,
        chrome,
        loadAtStart,
        loadAtEnd: loadavg(),
      },
      method: {
        workload: `${ROWS} native Row instances; 3 signals + nested store per row via _$origin; 10 retained <td> anchors and 2 dispatchers per row`,
        blocks: BLOCKS,
        warmupBlocks: WARMUP,
        order: "ABBA by block; fresh browser context per sample",
        mount:
          "reveal + flush + settleHydration + finalize + 32 drained promise turns (dormant settlement inside; browser rendering outside)",
        update: `${UPDATES} all-row count writes + flush per page; first ${UPDATES_DISCARDED} discarded; p95 over pooled writes`,
        heap: "CDP HeapProfiler.collectGarbage x2 then Runtime.getHeapUsage.usedSize; mean of per-page deltas",
        ci: "percentile bootstrap over paired blocks, 10,000 resamples, seed 1",
      },
      code,
      support,
      sites,
      instances,
      ssr,
      dom,
      results,
      summary,
      samples,
    };
    const outputDir =
      process.env.KARST_ATTACHMENT_COST_OUTPUT ?? mkdtempSync(join(tmpdir(), "attachment-cost-"));
    mkdirSync(outputDir, { recursive: true });
    const text = `${JSON.stringify(record, null, 2)}\n`;
    writeFileSync(join(outputDir, "runtime.json"), text);
    console.log(`attachment dormant cost: ${join(outputDir, "runtime.json")}`);
  }, 3_600_000);
});
