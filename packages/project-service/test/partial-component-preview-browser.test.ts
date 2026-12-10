/** Production argument notifications, authoring preparation, gateway and Chrome. */
import { readFile, rm } from "node:fs/promises";
import { afterAll, expect, it } from "vitest";
import { chromium, type Browser, type Page, type CDPSession } from "playwright";
import type { WorkSinkV1 } from "@karst/crypto/work";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
} from "./helpers/program-lifecycle.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";

const MEASURE = process.env.KARST_RECORD_MEASUREMENTS === "1";
let browser: Browser | undefined;
afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
}, 120_000);

const SETUP = `import { createSignal, createMemo, createEffect, onCleanup, For, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import { Card, Button } from "karst/catalog";
import { Row } from "./Row";
export default function App() {
  const [count, setCount] = createSignal(0);
  const doubled = createMemo(() => count() * 2);
  const options = { title: "Received card" };
  const rows = ["alpha", "beta"];
  createEffect(() => true, () => { document.body.setAttribute("data-preview-effect", "active");
    return () => document.body.removeAttribute("data-preview-effect"); });
  return <main>`;
const CONTENT = (label: string) => `<h1 id="label">${label}</h1>
<button id="increment" onClick={() => setCount(count() + 1)}>Count {count()}</button>
<output id="doubled">{doubled()}</output>
<Card {...options}><For each={rows}>{name => <Row name={name} />}</For>
<Show when={count() > 0}><p id="shown">Received conditional</p></Show>
<Button id="catalog-increment" onClick={() => setCount(count() + 1)}>Catalog increment</Button>
<Portal><button id="portal-increment" onClick={() => setCount(count() + 1)}>Portal increment</button></Portal>
<Portal mount={document.querySelector("[data-helm-shell]") as HTMLElement}>
<button id="controls-portal-increment" style={{ position: "fixed", top: "5px", left: "300px", "z-index": "9999" }}
onClick={() => setCount(count() + 1)}>Controls portal increment</button></Portal>
</Card>`;
const END = "</main>; }\n";
const source = (label: string) => SETUP + CONTENT(label) + END;
const ROW = `import { createSignal, onCleanup } from "solid-js";
export function Row(props: { name: string }) {
  const [value, setValue] = createSignal(0);
  document.body.setAttribute("data-active-rows", String(Number(document.body.getAttribute("data-active-rows") ?? "0") + 1));
  onCleanup(() => document.body.setAttribute("data-active-rows", String(Number(document.body.getAttribute("data-active-rows") ?? "0") - 1)));
  return <p data-row={props.name}>{props.name}<button onClick={() => setValue(value() + 1)}>{value()}</button></p>;
}\n`;

/** Mouse and keyboard input originate in Chrome; dispatchEvent would bypass the stated policy. */
async function trustedClick(page: Page, selector: string): Promise<void> {
  const bounds = await page.locator(selector).boundingBox();
  if (bounds === null) throw new Error(`missing hit target ${selector}`);
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
}
const opening = (prefix: string) =>
  '{"target":{"kind":"project"},"files":[{"kind":"write","path":"src/app.tsx","source":' +
  JSON.stringify(prefix).slice(0, -1);
const append = (suffix: string) => JSON.stringify(suffix).slice(1, -1);

it(
  "renders unfinished custom/catalog setup, blocks trusted portal input, restores on cancel and saves only received source",
  async () => {
    const fixture = await lifecycleFixture(
      {
        "src/app.tsx": source("Saved"),
        "src/Row.tsx": ROW,
        "src/App.css": '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
      },
      {
        delivery: { ssr: false },
        // The project's fence, which blocks the trusted input below.
        execution: {
          defaultExecutor: "interpreter",
          interpreterProfile: "relaxed",
          partialPreviewFence: true,
        },
        agent: { protocols: ["source-edit"] },
      },
      [],
      { builtCatalog: true },
    );
    const lane = await startRuntime(fixture);
    await waitForServed(lane, 0);
    const agent = await openAgent(fixture.project);
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(lane.runtime.browserUrl);
    await expect
      .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
      .toBe("Saved");
    await page.locator("#increment").click();
    await expect.poll(() => page.locator("#increment").textContent()).toBe("Count 1");
    const original = lane.session.acceptedSnapshot();
    try {
      // The source string and JSON arguments remain open after a complete Portal child.
      agent.notify({ phase: "start", toolName: "source_edit" }, 101);
      agent.notify({ phase: "delta", delta: opening(SETUP + CONTENT("Partial")) }, 101);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Partial");
      expect(await page.locator("#increment").textContent()).toBe("Count 1");
      expect(await page.locator("#doubled").textContent()).toBe("2");
      expect(await page.locator("[data-row]").count()).toBe(2);
      expect(await page.locator("body").getAttribute("data-active-rows")).toBe("2");
      expect(await page.locator("#shown").textContent()).toBe("Received conditional");
      expect(
        await page
          .locator("#portal-increment")
          .evaluate((element) => element.closest("[inert]") !== null),
      ).toBe(true);
      expect(
        await page
          .locator("#controls-portal-increment")
          .evaluate((element) => element.closest("[data-helm-shell]") !== null),
      ).toBe(true);
      await trustedClick(page, "#increment");
      await trustedClick(page, "#catalog-increment");
      await trustedClick(page, "#portal-increment");
      await trustedClick(page, "#controls-portal-increment");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      expect(await page.locator("#increment").textContent()).toBe("Count 1");
      expect(lane.session.acceptedSnapshot()).toEqual(original);

      // An unfinished new attribute holds its entire element and retains the working preview.
      agent.notify({ phase: "delta", delta: append('<input id="pending" title="') }, 101);
      expect(await page.locator("#pending").count()).toBe(0);
      agent.notify({ phase: "delta", delta: append('Received input" />') }, 101);
      await expect
        .poll(() => page.locator("#pending").getAttribute("title"), { timeout: 60_000 })
        .toBe("Received input");
      expect(await page.locator("#increment").textContent()).toBe("Count 1");
      expect(await page.locator("body").getAttribute("data-active-rows")).toBe("2");
      agent.notify({ phase: "cancel" }, 101);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Saved");
      expect(await page.locator("#increment").textContent()).toBe("Count 1");
      expect(await page.locator("#pending").count()).toBe(0);
      expect(await page.locator("body").getAttribute("data-active-rows")).toBe("2");
      expect(
        await page
          .locator("#portal-increment")
          .evaluate((element) => element.closest("[inert]") === null),
      ).toBe(true);
      await page.locator("#portal-increment").click();
      await expect.poll(() => page.locator("#increment").textContent()).toBe("Count 2");

      // Every label the page shows from the final preview on: the saved page never returns
      // between the preview and the release its save broadcasts.
      await page.evaluate(() => {
        const seen: { t: number; label: string | null }[] = [];
        (window as unknown as { __labels: typeof seen }).__labels = seen;
        let last: string | null | undefined;
        new MutationObserver(() => {
          const label = document.querySelector("#label")?.textContent ?? null;
          if (label !== last)
            seen.push({ t: Math.round(performance.now()), label: (last = label) });
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      agent.notify({ phase: "start", toolName: "source_edit" }, 102);
      agent.notify({ phase: "delta", delta: opening(SETUP + CONTENT("Final")) }, 102);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Final");
      const finalSource = source("Final");
      agent.notify({ phase: "delta", delta: append(END) + '"}]}' }, 102);
      const saved = await agent.call(
        "source_edit",
        {
          target: { kind: "project" },
          files: [{ kind: "write", path: "src/app.tsx", source: finalSource }],
        },
        102,
      );
      expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", diagnostics: [] });
      agent.notify({ phase: "settled" }, 102);
      await waitForServed(lane, 1);
      await expect
        .poll(
          () =>
            page
              .locator("#portal-increment")
              .evaluate((element) => element.closest("[inert]") === null),
          { timeout: 60_000 },
        )
        .toBe(true);
      expect(await page.locator("#increment").textContent()).toBe("Count 2");
      const labels = await page.evaluate(
        () => (window as unknown as { __labels: { t: number; label: string | null }[] }).__labels,
      );
      expect(
        labels.map((row) => row.label),
        JSON.stringify(labels),
      ).toEqual(["Final"]);
      await page.locator("#catalog-increment").click();
      await expect.poll(() => page.locator("#increment").textContent()).toBe("Count 3");
      const loaded = await lane.history.loadAcceptedRevision(
        lane.session.acceptedSnapshot().accepted,
      );
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      expect(
        new TextDecoder().decode(
          loaded.material.source.files.find((file) => file.path === "src/app.tsx")!.bytes,
        ),
      ).toBe(finalSource);
      expect(await page.locator("body").getAttribute("data-preview-effect")).toBe("active");
      expect(errors).toEqual([]);

      // A component used before its declaration arrives: the page paints through a stand-in,
      // then with the component's own received markup. It never saves.
      const finalSnapshot = lane.session.acceptedSnapshot();
      agent.notify({ phase: "start", toolName: "source_edit" }, 103);
      agent.notify(
        {
          phase: "delta",
          delta: opening(`export default function App() {
  return <main><h1 id="label">Before workspace</h1><Workspace /></main>;
}
`),
        },
        103,
      );
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Before workspace");
      // The stand-in shows where Workspace goes: a faint outline labelled with its name.
      expect(await page.locator('[data-karst-stand-in="Workspace"]').textContent()).toBe(
        "Workspace",
      );
      agent.notify(
        {
          phase: "delta",
          delta: append(`\nfunction Workspace() {\n  const name = "Received workspace";
  return <section id="workspace">{name}`),
        },
        103,
      );
      await expect
        .poll(() => page.locator("#workspace").textContent(), { timeout: 60_000 })
        .toBe("Received workspace");
      agent.notify({ phase: "cancel" }, 103);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Final");
      expect(lane.session.acceptedSnapshot()).toEqual(finalSnapshot);

      // A route streamed before its section file paints its layout through a stand-in module;
      // the section paints once the call writes its file.
      const ROUTE = `import { Section } from "./sections/Section";
export default function App() {
  return <main><h1 id="label">Layout</h1><Section /></main>;
}
`;
      agent.notify({ phase: "start", toolName: "source_edit" }, 104);
      agent.notify({ phase: "delta", delta: opening(ROUTE) }, 104);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Layout");
      expect(await page.locator('[data-karst-stand-in="Section"]').textContent()).toBe("Section");
      agent.notify(
        {
          phase: "delta",
          delta:
            '"},{"kind":"write","path":"src/sections/Section.tsx","source":"' +
            append(
              'export function Section() {\n  return <section id="section">Received section</section>',
            ),
        },
        104,
      );
      await expect
        .poll(() => page.locator("#section").textContent(), { timeout: 60_000 })
        .toBe("Received section");
      agent.notify({ phase: "cancel" }, 104);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Final");

      // The same route, complete in the delta that starts its section file with code before any
      // component: only the route's own complete preview can paint, through the stand-in.
      agent.notify({ phase: "start", toolName: "source_edit" }, 108);
      agent.notify(
        {
          phase: "delta",
          delta:
            opening(ROUTE.replace("Layout", "Complete layout")) +
            '"},{"kind":"write","path":"src/sections/Section.tsx","source":"' +
            append('const rows = ["a", "b"];\n'),
        },
        108,
      );
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Complete layout");
      expect(await page.locator('[data-karst-stand-in="Section"]').textContent()).toBe("Section");
      agent.notify({ phase: "cancel" }, 108);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Final");

      // A value imported from an unwritten file gets no stand-in: its step paints nothing.
      const steps: string[] = [];
      const workGlobal = globalThis as typeof globalThis & { __karstWorkSinkV1?: WorkSinkV1 };
      const previousSink = workGlobal.__karstWorkSinkV1;
      workGlobal.__karstWorkSinkV1 = {
        count() {},
        span() {},
        mark(name, fields) {
          if (name === "project-service.call-session.step" && fields?.kind === "partial")
            steps.push(String(fields.outcome));
        },
      };
      try {
        agent.notify({ phase: "start", toolName: "source_edit" }, 105);
        agent.notify(
          {
            phase: "delta",
            delta: opening(`import { title } from "./sections/data";
export default function App() {
  return <main><h1 id="label">{title}</h1><p id="data-route">Data route</p></main>;
}
`),
          },
          105,
        );
        await expect.poll(() => steps.length, { timeout: 60_000 }).toBeGreaterThan(0);
      } finally {
        if (previousSink === undefined) delete workGlobal.__karstWorkSinkV1;
        else workGlobal.__karstWorkSinkV1 = previousSink;
      }
      expect(steps).not.toContain("painted");
      expect(await page.locator("#data-route").count()).toBe(0);
      agent.notify({ phase: "cancel" }, 105);

      // A type imported from an unwritten file gets a stand-in `any`: its step paints.
      agent.notify({ phase: "start", toolName: "source_edit" }, 107);
      agent.notify(
        {
          phase: "delta",
          delta: opening(`import type { Tone } from "./sections/tone";
export default function App() {
  const tone: Tone = "calm";
  return <main><h1 id="label">Typed {tone}</h1></main>;
}
`),
        },
        107,
      );
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Typed calm");
      agent.notify({ phase: "cancel" }, 107);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Final");

      // A save without the section's file drafts only the route, refused KST_UNRESOLVED_IMPORT as
      // with no stand-in; the preview reverts and nothing is accepted.
      agent.notify({ phase: "start", toolName: "source_edit" }, 106);
      agent.notify({ phase: "delta", delta: opening(ROUTE) }, 106);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Layout");
      agent.notify({ phase: "delta", delta: '"}]}' }, 106);
      const unresolved = await agent.call(
        "source_edit",
        {
          target: { kind: "project" },
          files: [{ kind: "write", path: "src/app.tsx", source: ROUTE }],
        },
        106,
      );
      expect(unresolved, JSON.stringify(unresolved)).toMatchObject({
        status: "drafted",
        paths: ["src/app.tsx"],
      });
      expect(
        (unresolved as { diagnostics: { code: string }[] }).diagnostics.map((row) => row.code),
      ).toContain("KST_UNRESOLVED_IMPORT");
      agent.notify({ phase: "settled" }, 106);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Final");
      expect(lane.session.acceptedSnapshot()).toEqual(finalSnapshot);
      expect(errors).toEqual([]);

      if (MEASURE) {
        await cleanupLifecycle();
        await replayMeasurement();
      }
    } finally {
      agent.close();
      await page.close();
    }
  },
  MEASURE ? 900_000 : 180_000,
);

async function replayMeasurement(): Promise<void> {
  const trace = JSON.parse(
    await readFile(
      new URL("./fixtures/partial-component-preview/natural-replace.json", import.meta.url),
      "utf8",
    ),
  ) as {
    chunks: { atMs: number; delta: string }[];
    finalAtMs: number;
    args: { target: { kind: "project" }; files: { kind: "write"; path: string; source: string }[] };
  };
  expect(JSON.parse(trace.chunks.map((chunk) => chunk.delta).join(""))).toEqual(trace.args);
  const rows: {
    mode: string;
    saveMs: number;
    firstVisibleMs: number;
    leadBeforeDispatchMs: number;
    heapAfterBytes: number;
    preparations: number;
    prepareMs: number;
    dispatchToFinalPrepareStartMs: number;
    maxTimerDriftMs: number;
  }[] = [];
  const spans: { name: string; ms: number; start: number }[] = [];
  const memory: Record<
    string,
    { beforeBytes: number; afterReplayBytes?: number; afterDocumentReleaseBytes?: number }
  > = {};
  const workGlobal = globalThis as typeof globalThis & { __karstWorkSinkV1?: WorkSinkV1 };
  const previousSink = workGlobal.__karstWorkSinkV1;
  workGlobal.__karstWorkSinkV1 = {
    count() {},
    mark() {},
    span(name, ms) {
      spans.push({ name, ms, start: performance.now() - ms });
    },
  };
  type Stack = {
    fixture: Awaited<ReturnType<typeof lifecycleFixture>>;
    lane: Awaited<ReturnType<typeof startRuntime>>;
    agent: Awaited<ReturnType<typeof openAgent>>;
    page: Page;
    cdp: CDPSession;
    seq: number;
  };
  const stacks = new Map<string, Stack>();
  try {
    for (const mode of ["complete-file", "partial"]) {
      // Separate startup-bound configurations are required; only the partial switch differs.
      const fixture = await lifecycleFixture(
        {
          "src/app.tsx": source("Saved"),
          "src/Row.tsx": ROW,
          "src/App.css": '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
        },
        {
          delivery: { ssr: false },
          execution: {
            defaultExecutor: "interpreter",
            interpreterProfile: "relaxed",
            previews: true,
            partialComponentPreviews: mode === "partial",
          },
          agent: { protocols: ["source-edit"] },
        },
        [],
        { builtCatalog: true },
      );
      const lane = await startRuntime(fixture);
      const agent = await openAgent(fixture.project);
      const page = await browser!.newPage();
      const cdp = await page.context().newCDPSession(page);
      stacks.set(mode, { fixture, lane, agent, page, cdp, seq: 0 });
      await waitForServed(lane, 0);
      await page.goto(lane.runtime.browserUrl);
      await expect
        .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
        .toBe("Saved");
      await cdp.send("HeapProfiler.collectGarbage");
      memory[mode] = { beforeBytes: (await cdp.send("Runtime.getHeapUsage")).usedSize };
    }
    for (let pair = 0; pair < 20; pair++)
      for (const mode of pair % 2 === 0
        ? ["complete-file", "partial"]
        : ["partial", "complete-file"]) {
        const stack = stacks.get(mode)!;
        const { agent, page, lane, cdp } = stack;
        const id = 200 + rows.length * 2;
        await page.evaluate(() => {
          const facts = { at: 0 };
          Object.defineProperty(window, "__partialFirstVisible", {
            value: facts,
            configurable: true,
          });
          const observer = new MutationObserver(() => {
            if (document.querySelector("#label")?.textContent !== "Natural replay") return;
            observer.disconnect();
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                facts.at = performance.timeOrigin + performance.now();
              }),
            );
          });
          observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        });
        const spansBefore = spans.length;
        const started = performance.now();
        const startedEpoch = performance.timeOrigin + started;
        let maxTimerDriftMs = 0;
        agent.notify({ phase: "start", toolName: "source_edit" }, id);
        // Preserve every captured delta and target offset. No inserted batching or pacing.
        await Promise.all(
          trace.chunks.map(
            (chunk) =>
              new Promise<void>((resolve) =>
                setTimeout(
                  () => {
                    maxTimerDriftMs = Math.max(
                      maxTimerDriftMs,
                      performance.now() - started - chunk.atMs,
                    );
                    agent.notify({ phase: "delta", delta: chunk.delta }, id);
                    resolve();
                  },
                  Math.max(0, chunk.atMs - (performance.now() - started)),
                ),
              ),
          ),
        );
        await new Promise<void>((resolve) =>
          setTimeout(resolve, Math.max(0, trace.finalAtMs - (performance.now() - started))),
        );
        const savingAt = performance.now();
        const result = await agent.call("source_edit", trace.args, id);
        const saveMs = performance.now() - savingAt;
        expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
        agent.notify({ phase: "settled" }, id);
        await waitForServed(lane, ++stack.seq);
        await expect
          .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
          .toBe("Natural replay");
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (window as unknown as { __partialFirstVisible: { at: number } })
                  .__partialFirstVisible.at,
            ),
          )
          .toBeGreaterThan(0);
        const visibleAt = await page.evaluate(
          () =>
            (window as unknown as { __partialFirstVisible: { at: number } }).__partialFirstVisible
              .at,
        );
        await cdp.send("HeapProfiler.collectGarbage");
        const heap = await cdp.send("Runtime.getHeapUsage");
        const preparation = spans
          .slice(spansBefore)
          .filter((row) => row.name === "project-service.source-target.prepare");
        rows.push({
          mode,
          saveMs,
          firstVisibleMs: visibleAt - startedEpoch,
          leadBeforeDispatchMs: performance.timeOrigin + savingAt - visibleAt,
          heapAfterBytes: heap.usedSize,
          preparations: preparation.length,
          prepareMs: preparation.reduce((sum, row) => sum + row.ms, 0),
          dispatchToFinalPrepareStartMs: preparation.at(-1)!.start - savingAt,
          maxTimerDriftMs,
        });
        // Restore the same accepted source outside each timed sample; source bytes and natural
        // argument offsets stay identical in both modes and all repetitions.
        const restored = await agent.call(
          "source_edit",
          {
            target: { kind: "project" },
            files: [{ kind: "write", path: "src/app.tsx", source: source("Saved") }],
          },
          id + 1,
        );
        expect(restored).toMatchObject({ status: "saved" });
        await waitForServed(lane, ++stack.seq);
        await expect
          .poll(() => page.locator("#label").textContent(), { timeout: 60_000 })
          .toBe("Saved");
        expect(await page.locator("body").getAttribute("data-active-rows")).toBe("2");
      }
    for (const [mode, { page, cdp }] of stacks) {
      await cdp.send("HeapProfiler.collectGarbage");
      memory[mode]!.afterReplayBytes = (await cdp.send("Runtime.getHeapUsage")).usedSize;
      await page.goto("about:blank");
      await cdp.send("HeapProfiler.collectGarbage");
      memory[mode]!.afterDocumentReleaseBytes = (await cdp.send("Runtime.getHeapUsage")).usedSize;
    }
    const p95 = (values: number[]) =>
      values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!;
    const baseline = p95(
      rows.filter((row) => row.mode === "complete-file").map((row) => row.saveMs),
    );
    const partial = p95(rows.filter((row) => row.mode === "partial").map((row) => row.saveMs));
    const budget = Math.max(100, baseline * 0.1);
    const report = {
      fixture:
        "natural-replace.json; Pi 0.99.2/openai-codex gpt-6.1-sol exact fixture capture; 440 deltas, unchanged timestamps",
      samplesPerMode: 20,
      baselineP95SaveMs: baseline,
      partialP95SaveMs: partial,
      addedP95SaveMs: partial - baseline,
      budgetMs: budget,
      withinBudget: partial - baseline <= budget,
      rows,
      memory,
      limits: [
        "One prompted fixture capture, not representative live-project/provider qualification",
        "First visible is measured at two animation frames after the label changes; timer drift is reported",
        "Dispatch-to-final-prepare-start includes transport and source lowering, not only target queue wait",
        "Post-GC browser heap includes accumulated accepted release/history retention; no Node object-liveness claim",
        "Earlier synthetic immediate-final stress replay exceeded its budget; retained in commit c3e9512716",
      ],
    };
    console.log(`PARTIAL_PREVIEW_REPLAY ${JSON.stringify(report)}`);
    expect(report.withinBudget, JSON.stringify(report)).toBe(true);
  } finally {
    if (previousSink === undefined) delete workGlobal.__karstWorkSinkV1;
    else workGlobal.__karstWorkSinkV1 = previousSink;
    for (const { fixture, lane, agent, page, cdp } of stacks.values()) {
      agent.close();
      await cdp.detach();
      await page.close();
      await lane.service.close();
      await rm(fixture.project.root, { recursive: true, force: true });
    }
  }
}
