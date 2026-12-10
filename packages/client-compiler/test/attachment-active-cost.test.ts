/**
 * Active attachment cost rows on the
 * reference workload, with every production hook, registry, origin, correspondence and rollback
 * capture enabled (`attachment-cost/active-harness.ts` names the production paths each step uses).
 * Measurement only: it asserts each sample's validity (placement, per-row state, installed image,
 * no diagnostics), never a budget. Skipped unless `KARST_MEASURE_ATTACHMENT_COST=1`; the record
 * goes to `KARST_ATTACHMENT_COST_OUTPUT/active.json` (default: a temporary directory).
 *
 * Rows (`ATTACHMENT_COST_ACTIVE_ROWS`, default `active,rollback`):
 * - `active`, per mode (CSR, hydration): blocks pair the dormant hooked image (`on`) with the same
 *   image and the program attached (`active`), ABBA. Each page times `ATTACHMENT_COST_EVENTS` Edit
 *   clicks (first 5 discarded) and one V1 → V2 source update; `active` also times the attach.
 * - `rollback` (CSR): one page per block; peak extra heap of the reference update and of a failing
 *   reveal above the settled active heap, then retained growth across `ATTACHMENT_COST_CYCLES`
 *   attach/update/fail/detach cycles after `ATTACHMENT_COST_CYCLE_WARMUP` warmup cycles, on the first
 *   `ATTACHMENT_COST_CYCLE_PAGES` blocks (default: every block).
 * Blocks: `ATTACHMENT_COST_BLOCKS` (default 30) after `ATTACHMENT_COST_WARMUP` (default 2) discarded.
 * Progress goes to `progress.log` beside the record; `ATTACHMENT_COST_PROFILE_FAIL=1` adds a CPU
 * profile summary (self time by function) of each page's reference failing reveal.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { cpus, loadavg, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ENABLED = process.env.KARST_MEASURE_ATTACHMENT_COST === "1";
const number = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const BLOCKS = number("ATTACHMENT_COST_BLOCKS", 30);
const WARMUP = number("ATTACHMENT_COST_WARMUP", 2);
const EVENTS = number("ATTACHMENT_COST_EVENTS", 50);
const EVENTS_DISCARDED = 5;
const CYCLES = number("ATTACHMENT_COST_CYCLES", 100);
const CYCLE_WARMUP = number("ATTACHMENT_COST_CYCLE_WARMUP", 2);
const CYCLE_PAGES = number("ATTACHMENT_COST_CYCLE_PAGES", BLOCKS);
const PROBE_EVERY = 10;
const ROWS_SELECTED = new Set(
  (process.env.ATTACHMENT_COST_ACTIVE_ROWS ?? "active,rollback").split(","),
);
const MB = 1024 * 1024;

describe.skipIf(!ENABLED)("active attachment cost", () => {
  it("measures the active event, active mount and update, and rollback capture and release rows", async () => {
    const { compileActiveWorkload } = await import("./attachment-cost/active-fixture");
    const active = await import("./attachment-cost/active-harness");
    const harness = await import("./attachment-cost/harness");
    const stats = await import("./attachment-cost/stats");
    const { newChromeContext } = await import("./shared-chrome");
    const repo = join(import.meta.dirname, "../../..");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    const loadAtStart = loadavg();

    const work = await compileActiveWorkload();
    const document = await harness.serverDocument(work.v1);
    const served = await active.serveActive(work, await active.programRuntimeBytes(), document);
    const arms = ["on", "active"] as const;
    const activeSamples: (Awaited<ReturnType<typeof active.activeSample>> & {
      readonly load1: number;
    })[] = [];
    const rollbackSamples: (Awaited<ReturnType<typeof active.rollbackSample>> & {
      readonly load1: number;
    })[] = [];
    const timing: Record<string, number> = {};
    let chrome = "";
    try {
      if (ROWS_SELECTED.has("active")) {
        const started = Date.now();
        for (const mode of ["csr", "hydrate"] as const) {
          for (let block = -WARMUP; block < BLOCKS; block++) {
            for (const [position, arm] of harness.blockOrder(arms, block).entries()) {
              const context = await newChromeContext();
              chrome ||= context.browser()?.version() ?? "";
              try {
                const sample = await active.activeSample(
                  context,
                  served.origin,
                  work,
                  arm,
                  mode,
                  block,
                  position,
                  EVENTS,
                );
                active.progress(
                  `active ${mode} ${block} ${arm}: attach ${Math.round(sample.attach?.attachMs ?? 0)} ms, update ${Math.round(sample.update.commitMs)} ms`,
                );
                if (block >= 0) activeSamples.push({ ...sample, load1: loadavg()[0]! });
              } finally {
                await context.close();
              }
            }
          }
        }
        timing.activeMs = Date.now() - started;
      }
      if (ROWS_SELECTED.has("rollback")) {
        const started = Date.now();
        // Its own browser: rollback pages collect garbage synchronously inside the reveal.
        const browser = await active.rollbackBrowser();
        chrome ||= browser.version();
        try {
          for (let block = -WARMUP; block < BLOCKS; block++) {
            const context = await browser.newContext();
            try {
              const cycles = block >= 0 && block < CYCLE_PAGES ? CYCLES : 0;
              const sample = await active.rollbackSample(
                context,
                served.origin,
                work,
                block,
                cycles,
                cycles === 0 ? 0 : CYCLE_WARMUP,
                PROBE_EVERY,
              );
              if (block >= 0) rollbackSamples.push({ ...sample, load1: loadavg()[0]! });
            } finally {
              await context.close();
            }
          }
        } finally {
          await browser.close();
        }
        timing.rollbackMs = Date.now() - started;
      }
    } finally {
      await served.close();
    }

    const p95 = (values: readonly number[]) => stats.quantile(values, 0.95);
    const results: Record<string, unknown>[] = [];
    const summary: Record<string, unknown> = {};
    if (ROWS_SELECTED.has("active")) {
      for (const mode of ["csr", "hydrate"] as const) {
        const at = (arm: string, block: number) =>
          activeSamples.find(
            (sample) => sample.mode === mode && sample.arm === arm && sample.block === block,
          )!;
        const blocks = Array.from({ length: BLOCKS }, (_, block) => block);
        const of = (
          arm: string,
          extract: (sample: (typeof activeSamples)[number]) => readonly number[],
        ) => blocks.map((block) => extract(at(arm, block)));
        const events = (sample: (typeof activeSamples)[number]) =>
          sample.eventMs.slice(EVENTS_DISCARDED);
        const paired = (
          extract: (sample: (typeof activeSamples)[number]) => readonly number[],
          statistic: (values: readonly number[]) => number,
        ) => stats.pairedBootstrap(of("on", extract), of("active", extract), statistic);
        const eventP95 = stats.bootstrap(of("active", events), p95);
        const eventMedian = stats.bootstrap(of("active", events), stats.median);
        const eventDelta = paired(events, p95);
        const attach = (key: "prepareMs" | "activateMs" | "attachMs") => ({
          median: stats.bootstrap(
            of("active", (sample) => [sample.attach![key]]),
            stats.median,
          ),
          p95: stats.bootstrap(
            of("active", (sample) => [sample.attach![key]]),
            p95,
          ),
        });
        const runtimeLoad = stats.bootstrap(
          of("active", (sample) => [sample.runtimeLoadMs!]),
          stats.median,
        );
        const update = (sample: (typeof activeSamples)[number]) => [
          sample.update.prepareMs + sample.update.commitMs,
        ];
        const updateActive = {
          median: stats.bootstrap(of("active", update), stats.median),
          p95: stats.bootstrap(of("active", update), p95),
          commitMedian: stats.bootstrap(
            of("active", (sample) => [sample.update.commitMs]),
            stats.median,
          ),
        };
        const updateDelta = {
          median: paired(update, stats.median),
          p95: paired(update, p95),
          commitMedian: paired((sample) => [sample.update.commitMs], stats.median),
        };
        const attachedHeap = paired(
          (sample) => [sample.heap.attached - sample.heap.mounted],
          stats.mean,
        );
        summary[mode] = {
          eventP95,
          eventMedian,
          eventDelta,
          attach: {
            prepareMs: attach("prepareMs"),
            activateMs: attach("activateMs"),
            attachMs: attach("attachMs"),
          },
          runtimeLoad,
          updateActive,
          updateDelta,
          attachedHeap,
        };
        results.push(
          {
            row: "Active attachment event on one row, p95",
            mode,
            unit: "ms",
            ...eventP95,
            budget: "<= 4 ms",
            verdict: stats.verdict(eventP95.ci95, 4),
          },
          {
            row: "Active event, added over the dormant native handler, p95",
            mode,
            unit: "ms",
            ...eventDelta,
            budget: "reported",
            verdict: "REPORTED",
          },
          {
            row: "Active mount (prepare + commit to settled, 1,000 environments), median",
            mode,
            unit: "ms",
            ...attach("attachMs").median,
            budget: "reported",
            verdict: "REPORTED",
          },
          {
            row: "Active source update V1 -> V2 (prepare + commit), median",
            mode,
            unit: "ms",
            ...updateActive.median,
            budget: "reported",
            verdict: "REPORTED",
          },
          {
            row: "Active source update, added over dormant, median",
            mode,
            unit: "ms",
            ...updateDelta.median,
            budget: "reported",
            verdict: "REPORTED",
          },
          {
            row: "Active retained heap (attached, after GC) over dormant",
            mode,
            unit: "bytes",
            ...attachedHeap,
            budget: "reported",
            verdict: "REPORTED",
          },
        );
      }
    }
    if (ROWS_SELECTED.has("rollback")) {
      const blocks = (
        extract: (sample: (typeof rollbackSamples)[number]) => number,
        filter = (_sample: (typeof rollbackSamples)[number]) => true,
      ) => rollbackSamples.filter(filter).map((sample) => [extract(sample)]);
      const peakUpdate = stats.bootstrap(
        blocks((sample) => sample.peakUpdate),
        stats.mean,
      );
      const peakFail = stats.bootstrap(
        blocks((sample) => sample.peakFail),
        stats.mean,
      );
      const cycled = (sample: (typeof rollbackSamples)[number]) => sample.cycleHeap.length > 1;
      const growth = rollbackSamples.some(cycled)
        ? stats.bootstrap(
            blocks((sample) => sample.growth, cycled),
            stats.mean,
          )
        : null;
      const max = (values: readonly number[]) => Math.max(...values);
      summary.rollback = {
        peakUpdate,
        peakFail,
        growth,
        peakUpdateMax: max(rollbackSamples.map((sample) => sample.peakUpdate)),
        peakFailMax: max(rollbackSamples.map((sample) => sample.peakFail)),
        growthMax:
          growth === null
            ? null
            : max(rollbackSamples.filter(cycled).map((sample) => sample.growth)),
        cyclePages: rollbackSamples.filter(cycled).length,
        cycleMsMedian: rollbackSamples.some(cycled)
          ? stats.median(rollbackSamples.filter(cycled).map((sample) => sample.cycleMs))
          : null,
      };
      results.push(
        {
          row: "Rollback capture: peak extra JS heap, reference update (mean over pages)",
          mode: "csr",
          unit: "bytes",
          ...peakUpdate,
          budget: "<= 8 MB",
          verdict: stats.verdict(peakUpdate.ci95, 8 * MB),
        },
        {
          row: "Rollback capture: peak extra JS heap, failing reveal restored (mean over pages)",
          mode: "csr",
          unit: "bytes",
          ...peakFail,
          budget: "<= 8 MB",
          verdict: stats.verdict(peakFail.ci95, 8 * MB),
        },
        growth === null
          ? {
              row: "Rollback release: retained growth across cycles",
              mode: "csr",
              budget: "<= 0.5 MB",
              verdict: "NOT RUN",
            }
          : {
              row: `Rollback release: retained growth across ${CYCLES} attach/update/fail/detach cycles after GC (mean over pages)`,
              mode: "csr",
              unit: "bytes",
              ...growth,
              budget: "<= 0.5 MB tolerance",
              verdict: stats.verdict(growth.ci95, 0.5 * MB),
            },
      );
    }
    expect(results.length).toBeGreaterThan(0);

    const record = {
      schema: "karst.attachment-active-cost.v1",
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
        workload:
          "T04 reference workload, hooks on; program `row-edit` replaces Row's Edit onClick and places a cell after it (per-row clicks signal)",
        rows: [...ROWS_SELECTED],
        blocks: BLOCKS,
        warmupBlocks: WARMUP,
        events: EVENTS,
        eventsDiscarded: EVENTS_DISCARDED,
        cycles: CYCLES,
        cycleWarmup: CYCLE_WARMUP,
        cyclePages: Math.min(CYCLE_PAGES, BLOCKS),
        probeEvery: PROBE_EVERY,
        order:
          "active: ABBA (on, active) by block, fresh browser context per sample; rollback: one page per block",
        event: "dispatchEvent(click) on one row's Edit cell + flush, per event; rows by stride 37",
        update:
          "bootClientRevision.preparePatch(V1 -> V2) + commit(participant settling the attachment) + flush + 32 promise turns",
        peak: "in-page gc() x2 then performance.memory.usedJSHeapSize (Chrome --js-flags=--expose-gc --enable-precise-memory-info) after prepare and at each reveal participant callback; max minus the settled GC'd heap before the reveal",
        growth: "same in-page reading after the warmup cycles and after the last cycle",
        ci: "percentile bootstrap over blocks, 10,000 resamples, seed 1",
      },
      timing,
      results,
      summary,
      activeSamples,
      rollbackSamples,
    };
    const outputDir =
      process.env.KARST_ATTACHMENT_COST_OUTPUT ??
      mkdtempSync(join(tmpdir(), "attachment-active-cost-"));
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, "active.json"), `${JSON.stringify(record, null, 2)}\n`);
    console.log(`attachment active cost: ${join(outputDir, "active.json")}`);
  }, 7_200_000);
});
