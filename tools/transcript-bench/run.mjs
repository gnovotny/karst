#!/usr/bin/env node
// Transcript bench: builds
// `main.tsx` for production (Solid's dev and observe tokens off, minified), serves it, and drives
// it in headless Chrome through Playwright. Each run opens a fresh page, mounts a chat of N turns,
// then streams one more answer in 6-character deltas. One JSON line per run, with the load average
// and the page's main-thread task time (CDP `TaskDuration`), so contended runs can be dropped.
//
//   node tools/transcript-bench/run.mjs [--turns 1,100] [--runs 3] [--full] [--pace] [--reduced-motion]
//     [--search] [--out <dir>]
//
// `--full` mounts the transcript without a scroll context, so every row mounts: the base the
// window is measured against, in the same session. `--pace` then streams one more answer in real time
// (a 6-character delta every 8 ms) and reports Markdown renders per second and how long the shown
// text takes to reach the whole answer after `message_end`. `--reduced-motion` shows text unpaced:
// the same session's base for that. `--search`, from the bottom of the chat after the scroll,
// searches for turn 40's heading ("Change 40:") and goes to the hit (stage 5).
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { buildPage, chromium, servePage } from "./page.mjs";

const { values } = parseArgs({
  options: {
    turns: { type: "string", default: "1,100" },
    runs: { type: "string", default: "3" },
    full: { type: "boolean", default: false },
    pace: { type: "boolean", default: false },
    search: { type: "boolean", default: false },
    "reduced-motion": { type: "boolean", default: false },
    out: { type: "string", default: join(tmpdir(), "karst-transcript-bench") },
  },
});
const turnCounts = values.turns.split(",").map(Number);
const runs = Number(values.runs);

// `BENCH_MINIFY=0` keeps names, for a profile.
await buildPage({ out: values.out, minify: process.env.BENCH_MINIFY !== "0" });
const server = await servePage(values.out);
const url = server.url;

const loadavg = () => readFileSync("/proc/loadavg", "utf8").split(" ").slice(0, 3).map(Number);
const ms = (seconds) => +(seconds * 1000).toFixed(1);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (let run = 0; run < runs; run += 1)
    for (const turns of turnCounts) {
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      if (values["reduced-motion"]) await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(url);
      await page.waitForFunction(() => window.benchReady === true, null, { timeout: 30_000 });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const metrics = async () =>
        Object.fromEntries(
          (await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]),
        );
      const load = loadavg();
      const m0 = await metrics();
      const mount = await page.evaluate(
        ([n, full]) => window.bench.mount(n, full),
        [turns, values.full],
      );
      const m1 = await metrics();
      const stream = await page.evaluate((n) => window.bench.stream(n), turns);
      const m2 = await metrics();
      const scroll = await page.evaluate(() => window.bench.scroll());
      const m3 = await metrics();
      // The scroll ends at the bottom: the reader is at the last turn.
      const search =
        values.search && turns > 40
          ? await page.evaluate(() => window.bench.search("Change 40:", 40))
          : undefined;
      const m4 = await metrics();
      // A turn more, streamed in real time: renders per second and the end's delay (stage 3).
      const pace = values.pace
        ? await page.evaluate((n) => window.bench.pace(n + 1), turns)
        : undefined;
      console.log(
        JSON.stringify({
          run,
          full: values.full,
          load,
          mount: {
            ...mount,
            heapMB: +(m1.JSHeapUsedSize / 1048576).toFixed(1),
            styleMs: ms(m1.RecalcStyleDuration - m0.RecalcStyleDuration),
            layoutMs: ms(m1.LayoutDuration - m0.LayoutDuration),
            taskMs: ms(m1.TaskDuration - m0.TaskDuration),
          },
          stream: { ...stream, taskMs: ms(m2.TaskDuration - m1.TaskDuration) },
          scroll,
          ...(search === undefined
            ? {}
            : { search: { ...search, taskMs: ms(m4.TaskDuration - m3.TaskDuration) } }),
          ...(pace === undefined ? {} : { pace }),
          reducedMotion: values["reduced-motion"],
          errors,
        }),
      );
      await page.close();
    }
} finally {
  await browser.close();
  await server.close();
}
