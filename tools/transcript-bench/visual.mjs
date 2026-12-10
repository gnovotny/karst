#!/usr/bin/env node
// Transcript visual check: Karst's `Helm/Transcript` stories in both themes, in headless Chrome
// (Playwright, `channel: "chrome"`). It checks the scroll-to-latest pill (place, size, count, the
// jump's motion), the edge fades, the streaming reveal's pace and the search bar; runs axe on each
// story; writes screenshots and `visual.json` under `--out`. The Storybook must already run.
//
//   node tools/transcript-bench/visual.mjs --out <dir> [--karst 6108]
import { createRequire } from "node:module";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({
  options: {
    out: { type: "string" },
    karst: { type: "string", default: "6108" },
  },
});
if (values.out === undefined) throw new Error("--out <dir> is required");
const OUT = values.out;
const { chromium } = createRequire(join(REPO, "packages/browser-runtime/package.json"))(
  "playwright",
);
// axe-core comes with Storybook's a11y addon.
const store = join(REPO, "node_modules/.pnpm");
const axeDir = readdirSync(store).find((name) => name.startsWith("axe-core@"));
if (axeDir === undefined) throw new Error("axe-core is not installed");
const AXE = readFileSync(join(store, axeDir, "node_modules/axe-core/axe.min.js"), "utf8");
mkdirSync(join(OUT, "shots"), { recursive: true });

const karst = (id, scheme) =>
  `http://127.0.0.1:${values.karst}/iframe.html?id=${id}&viewMode=story&globals=scheme:${scheme}`;
const report = { karst: {} };

const browser = await chromium.launch({ channel: "chrome", headless: true });
const deadline = (ms) =>
  new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout ${ms} ms`)), ms));
async function withPage(url, fn) {
  const page = await browser.newPage({ viewport: { width: 900, height: 760 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await Promise.race([page.goto(url, { waitUntil: "load" }), deadline(30_000)]);
    await page
      .waitForSelector(
        "[data-helm-log], .scroll-to-latest, [data-testid], main, #storybook-root > *",
        { timeout: 20_000 },
      )
      .catch(() => {});
    await page.waitForTimeout(2_500);
    return { ...(await Promise.race([fn(page), deadline(60_000)])), errors };
  } finally {
    await page.close();
  }
}
async function axe(page) {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const result = await window.axe.run(
      document.querySelector("#storybook-root") ?? document.body,
      {
        resultTypes: ["violations"],
      },
    );
    // Shiki's code colours are the catalog highlighter's theme, outside this group: listed apart.
    return result.violations.flatMap((v) => {
      const own = v.nodes.filter((n) => !n.target.join(" ").includes(".shiki"));
      const code = v.nodes.length - own.length;
      return [
        ...(own.length > 0
          ? [
              `${v.id} (${v.impact}): ${own.length} node(s): ${own
                .slice(0, 2)
                .map((n) => n.target.join(" "))
                .join(" | ")}`,
            ]
          : []),
        ...(code > 0 ? [`${v.id} in Shiki code: ${code} node(s)`] : []),
      ];
    });
  });
}

try {
  for (const scheme of ["light", "dark"]) {
    // Karst: scroll to latest.
    report.karst[`pill-${scheme}`] = await withPage(
      karst("helm-transcript--scroll-to-latest-pill", scheme),
      async (page) => {
        const state = await page.evaluate(() => {
          const log = document.querySelector("[data-helm-log]");
          const pill = document.querySelector("[data-scroll-to-latest]");
          const box = pill?.getBoundingClientRect();
          const logBox = log.getBoundingClientRect();
          return {
            following: log.scrollHeight - log.scrollTop - log.clientHeight < 80,
            fadeTop: log.hasAttribute("data-fade-top"),
            fadeBottom: log.hasAttribute("data-fade-bottom"),
            mask: getComputedStyle(log).maskImage || getComputedStyle(log).webkitMaskImage,
            pill:
              pill === null
                ? null
                : {
                    text: pill.textContent.trim(),
                    label: pill
                      .querySelector("[data-scroll-to-latest-jump]")
                      ?.getAttribute("aria-label"),
                    width: Math.round(box.width),
                    height: Math.round(box.height),
                    fromBottom: Math.round(logBox.bottom - box.bottom),
                    centred:
                      Math.abs((box.left + box.right) / 2 - (logBox.left + logBox.right) / 2) < 2,
                    background: getComputedStyle(pill).backgroundColor,
                    color: getComputedStyle(pill).color,
                  },
            mounted: document.querySelectorAll("[data-activity-turn]").length,
          };
        });
        await page.screenshot({ path: join(OUT, "shots", `karst-pill-${scheme}.png`) });
        const violations = await axe(page);
        // The jump: scrollTop over time until it stops, then the pill should be gone.
        const motion = await page.evaluate(async () => {
          const log = document.querySelector("[data-helm-log]");
          const start = performance.now();
          const samples = [];
          document.querySelector("[data-scroll-to-latest-jump]").click();
          while (performance.now() - start < 2_000) {
            await new Promise((r) => requestAnimationFrame(r));
            samples.push([Math.round(performance.now() - start), Math.round(log.scrollTop)]);
          }
          const end = samples.at(-1)[1];
          const settled = samples.find(([, top]) => Math.abs(top - end) < 2)?.[0];
          return {
            from: samples[0][1],
            to: end,
            settledMs: settled,
            frames: samples.filter(([, top], i) => i > 0 && top !== samples[i - 1][1]).length,
            atBottom: log.scrollHeight - log.scrollTop - log.clientHeight < 2,
            pillGone: document.querySelector("[data-scroll-to-latest]") === null,
            fadeBottomAfter: log.hasAttribute("data-fade-bottom"),
          };
        });
        await page.screenshot({ path: join(OUT, "shots", `karst-pill-after-${scheme}.png`) });
        return { state, motion, violations };
      },
    );
    // Karst: streaming pacing.
    report.karst[`stream-${scheme}`] = await withPage(
      karst("helm-transcript--streaming-markdown", scheme),
      async (page) => {
        const pacing = await page.evaluate(async () => {
          const answer = () => [...document.querySelectorAll("[data-activity-turn]")].at(-1);
          const lengths = [];
          const start = performance.now();
          while (performance.now() - start < 1_500) {
            await new Promise((r) => requestAnimationFrame(r));
            lengths.push([performance.now() - start, answer()?.textContent.length ?? 0]);
          }
          const changes = lengths.filter(([, l], i) => i > 0 && l !== lengths[i - 1][1]).length;
          return { changesPerSecond: Math.round((changes / 1.5) * 10) / 10 };
        });
        await page.screenshot({ path: join(OUT, "shots", `karst-stream-${scheme}.png`) });
        return { pacing, violations: await axe(page) };
      },
    );
    report.karst[`long-${scheme}`] = await withPage(
      karst("helm-transcript--long-history", scheme),
      async (page) => {
        const state = await page.evaluate(() => {
          const log = document.querySelector("[data-helm-log]");
          return {
            mounted: document.querySelectorAll("[data-activity-turn]").length,
            elements: document.getElementsByTagName("*").length,
            fromBottom: Math.round(log.scrollHeight - log.scrollTop - log.clientHeight),
            fadeTop: log.hasAttribute("data-fade-top"),
            fadeBottom: log.hasAttribute("data-fade-bottom"),
          };
        });
        await page.screenshot({ path: join(OUT, "shots", `karst-long-${scheme}.png`) });
        return { state, violations: await axe(page) };
      },
    );
    // Karst: search from the bottom for turn 40's heading, then Ctrl+F in the log reopens the bar.
    report.karst[`search-${scheme}`] = await withPage(
      karst("helm-transcript--search", scheme),
      async (page) => {
        const read = () =>
          page.evaluate(() => {
            const log = document.querySelector("[data-helm-log]");
            const bar = document.querySelector("[data-transcript-search]");
            const current = [...(CSS.highlights.get("karst-transcript-search-current") ?? [])][0];
            const box = current?.getBoundingClientRect();
            const view = log.getBoundingClientRect();
            const barBox = bar?.getBoundingClientRect();
            const hit = current?.startContainer.parentElement;
            return {
              bar:
                bar === null
                  ? null
                  : {
                      width: Math.round(barBox.width),
                      height: Math.round(barBox.height),
                      top: Math.round(barBox.top - view.top),
                      right: Math.round(view.right - barBox.right),
                      position: bar.querySelector("[data-transcript-search-position]").textContent,
                      focused: bar.contains(document.activeElement),
                      background: getComputedStyle(bar).backgroundColor,
                    },
              text: current === undefined ? null : String(current.cloneContents().textContent),
              hitTop: box === undefined ? null : Math.round(box.top - view.top),
              inView: box !== undefined && box.top >= view.top && box.bottom <= view.bottom,
              mark:
                hit === undefined
                  ? null
                  : {
                      background: getComputedStyle(
                        hit,
                        "::highlight(karst-transcript-search-current)",
                      ).backgroundColor,
                      color: getComputedStyle(hit, "::highlight(karst-transcript-search-current)")
                        .color,
                    },
              mounted: document.querySelectorAll("[data-activity-turn]").length,
            };
          });
        const found = await read();
        await page.screenshot({ path: join(OUT, "shots", `karst-search-${scheme}.png`) });
        const violations = await axe(page);
        // Escape closes and clears the marks; Ctrl+F with the focus in the log opens it again.
        await page.keyboard.press("Escape");
        const closed = await page.evaluate(() => ({
          bar: document.querySelector("[data-transcript-search]") !== null,
          marks: CSS.highlights.size,
        }));
        const focusedInLog = await page.evaluate(() => {
          const target = document.querySelector(
            "[data-helm-log] :is(button, a[href], [tabindex]:not([tabindex='-1']))",
          );
          target?.focus();
          return target !== null && document.activeElement === target;
        });
        await page.keyboard.press("Control+f");
        await page.waitForTimeout(200);
        const reopened = await page.evaluate(() => ({
          bar: document.querySelector("[data-transcript-search]") !== null,
          focused: document.activeElement?.getAttribute("aria-label") ?? null,
        }));
        return { found, closed, focusedInLog, reopened, violations };
      },
    );
  }
} finally {
  await browser.close();
}
writeFileSync(join(OUT, "visual.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
