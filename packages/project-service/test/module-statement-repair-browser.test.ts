/**
 * What an accepted edit does to a page after a thrown module statement or component, in Chrome. A
 * statement the browser already ran and threw under an authored `Errored` heals on a fixing edit of
 * it or of a function it calls (`retryScopeFailureReaders`). Content the server rendered as failed runs on the first patch
 * that lands code (`retryHydratedErrors`). A component that throws at first load shows its
 * boundary's fallback and installs. Each case needs its own sources, so each starts its own
 * project; the file shares one browser.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  submitSource,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";

const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as typeof import("playwright");
type Browser = Awaited<ReturnType<typeof chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

let browser: Browser;
let context: Awaited<ReturnType<Browser["newContext"]>> | undefined;
beforeAll(async () => {
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
});
afterEach(async () => {
  await context?.close();
  context = undefined;
  await cleanupLifecycle();
}, 120_000);
afterAll(async () => {
  await browser?.close();
}, 120_000);

const CSS = '@import "tailwindcss";\n';
const FALLBACK_CSS = `${CSS}#f { color: rgb(1, 2, 3); }\n`;
const app = (errored: boolean) => `import "./App.css";
import "./comp";
import { ${errored ? "Errored, " : ""}createSignal } from "solid-js";
import { Row } from "./row";
export default function App() {
  const [n, setN] = createSignal(0);
  return <main id="m"><button id="inc" onClick={() => setN(n() + 1)}>{n()}</button>
    ${errored ? '<Errored fallback={(e) => <b id="f">caught</b>}><Row /></Errored>' : "<Row />"}</main>;
}
`;
const row = (head: string) =>
  `${head}export function Row() { return <span id="row">row</span>; }\n`;
const throwingBody = (message: string) =>
  `export function Row() { throw new Error("${message}"); return <span id="row">row</span>; }\n`;

const BOOM = 'throw new Error("boom");\n';
const SERVER_BOOM = 'if (typeof window === "undefined") throw new Error("boom");\n';
const CLIENT_BOOM = 'if (typeof window !== "undefined") throw new Error("boom");\n';
const COUNT = "(globalThis as any).__runs = ((globalThis as any).__runs ?? 0) + 1;\n";

interface Shown {
  readonly inc: string | null;
  readonly fallback: boolean;
  readonly row: boolean;
  /** How many times the fixed statement ran in this document. */
  readonly runs: number | null;
  /** The code of the page's diagnostic notice. */
  readonly notice: string | null;
}

const shown = (page: Page): Promise<Shown> =>
  page.evaluate(() => ({
    inc: document.querySelector("#inc")?.textContent ?? null,
    fallback: document.querySelector("#f") !== null,
    row: document.querySelector("#row") !== null,
    runs: (globalThis as { __runs?: number }).__runs ?? null,
    notice:
      document
        .querySelector("output[data-project-diagnostic]")
        ?.textContent?.match(/KST_[A-Z0-9_]+/u)?.[0] ?? null,
  }));
/** The slots whose component boundary shows its fallback. */
const componentFallbacks = (page: Page): Promise<(string | null)[]> =>
  page
    .locator("[data-component-error]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-component-error")));

async function pageShows(page: Page, expected: Shown): Promise<void> {
  await expect.poll(() => shown(page), { timeout: 60_000 }).toEqual(expected);
}

/** A fallback showing the unchanged shell, after `clicks` clicks of its counter. */
const onFallback = (clicks: number, notice: string | null = null): Shown => ({
  inc: String(clicks),
  fallback: true,
  row: false,
  runs: null,
  notice,
});

/** What the page posted: its diagnostics' codes and its client states' kinds, in order. */
interface Posted {
  readonly diagnostics: string[];
  readonly states: string[];
}

async function open(
  sources: Readonly<Record<string, string>>,
  options: {
    readonly ssr: boolean;
    readonly errored?: boolean;
    readonly executor?: "esm" | "interpreter";
  },
): Promise<{ lane: Lane; page: Page; posted: Posted }> {
  const selected = await lifecycleFixture(
    {
      "src/app.tsx": app(options.errored ?? true),
      "src/comp.tsx": "export function Comp() { return <i>c</i>; }\n",
      "src/App.css": CSS,
      ...sources,
    },
    {
      ...(options.ssr ? { delivery: { ssr: true } } : {}),
      execution: { defaultExecutor: options.executor ?? "esm", interpreterProfile: "relaxed" },
    },
  );
  const lane = await startRuntime(selected);
  await waitForServed(lane, 0);
  context = await browser.newContext();
  const page = await context.newPage();
  const posted: Posted = { diagnostics: [], states: [] };
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    if (path === "/__karst/project/diagnostics")
      posted.diagnostics.push((request.postDataJSON() as { code: string }).code);
    else if (path === "/__karst/project/client-state")
      posted.states.push((request.postDataJSON() as { kind: string }).kind);
  });
  const response = await page.goto(lane.runtime.browserUrl);
  expect(response?.status()).toBe(200);
  return { lane, page, posted };
}

async function edit(lane: Lane, seq: number, changes: Readonly<Record<string, string>>) {
  await submitSource(lane, `edit ${seq}`, changes);
  await waitForServed(lane, seq);
}

/** A reload shows the fixed app, working and with no notice. */
async function reloadShowsFixedApp(page: Page, runs: number | null) {
  await page.reload();
  await pageShows(page, { inc: "0", fallback: false, row: true, runs, notice: null });
  await page.click("#inc");
  await pageShows(page, { inc: "1", fallback: false, row: true, runs, notice: null });
}

describe("a statement that threw in the browser under an authored Errored", () => {
  test.each<{
    readonly name: string;
    readonly bad: Readonly<Record<string, string>>;
    readonly good: Readonly<Record<string, string>>;
  }>([
    {
      name: "in the component's file",
      bad: { "src/row.tsx": row(BOOM) },
      good: { "src/row.tsx": row(COUNT) },
    },
    {
      name: "in a file it imports for effect",
      bad: { "src/row.tsx": row('import "./setup";\n'), "src/setup.ts": `${BOOM}export {};\n` },
      good: { "src/setup.ts": `${COUNT}export {};\n` },
    },
    {
      name: "in a function it calls from another file",
      bad: {
        "src/row.tsx": row('import { setup } from "./setup";\nsetup();\n'),
        "src/setup.ts": `export function setup() { ${BOOM} }\n`,
      },
      good: { "src/setup.ts": `export function setup() { ${COUNT} }\n` },
    },
  ])(
    "$name heals on a fixing edit on CSR",
    async ({ bad, good }) => {
      const { lane, page } = await open(bad, { ssr: false });
      await pageShows(page, onFallback(0));
      await page.click("#inc");
      await pageShows(page, onFallback(1));

      await edit(lane, 1, good);
      await pageShows(page, { inc: "1", fallback: false, row: true, runs: 1, notice: null });
      await page.click("#inc");
      await pageShows(page, { inc: "2", fallback: false, row: true, runs: 1, notice: null });
      await reloadShowsFixedApp(page, 1);
    },
    200_000,
  );

  test("a value initializer heals on a fixing edit on CSR, because its reader lands with it", async () => {
    const { lane, page } = await open(
      {
        "src/row.tsx": `const k = (() => { throw new Error("boom"); })();\nexport function Row() { return <span id="row">{k}</span>; }\n`,
      },
      { ssr: false },
    );
    await pageShows(page, onFallback(0));
    await page.click("#inc");
    await pageShows(page, onFallback(1));

    await edit(lane, 1, {
      "src/row.tsx": `const k = "row";\nexport function Row() { return <span id="row">{k}</span>; }\n`,
    });
    await pageShows(page, { inc: "1", fallback: false, row: true, runs: null, notice: null });
    await reloadShowsFixedApp(page, null);
  }, 200_000);

  test("that threw only in the browser heals on a fixing edit on a served page", async () => {
    const { lane, page } = await open({ "src/row.tsx": row(CLIENT_BOOM) }, { ssr: true });
    await pageShows(page, onFallback(0, "KST_HYDRATION_FAILED"));

    await edit(lane, 1, { "src/row.tsx": row(COUNT) });
    await pageShows(page, { inc: "0", fallback: false, row: true, runs: 1, notice: null });
    await reloadShowsFixedApp(page, 1);
  }, 200_000);
});

describe("content the server rendered as failed under an authored Errored", () => {
  test("a statement that threw on the server heals on a fixing edit, not on a style edit", async () => {
    const { lane, page } = await open(
      // Throws on the server alone, so a retry in the browser would show the content.
      { "src/row.tsx": row(SERVER_BOOM) },
      { ssr: true },
    );
    await pageShows(page, onFallback(0));
    await page.click("#inc");
    await pageShows(page, onFallback(1));

    await edit(lane, 1, { "src/App.css": FALLBACK_CSS });
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.querySelector("#f")!).color), {
        timeout: 60_000,
      })
      .toBe("rgb(1, 2, 3)");
    await pageShows(page, onFallback(1));

    await edit(lane, 2, { "src/row.tsx": row(COUNT) });
    await pageShows(page, { inc: "1", fallback: false, row: true, runs: 1, notice: null });
    await reloadShowsFixedApp(page, 1);
  }, 300_000);

  test("a component that threw heals on a fixing edit, keeping the page's state", async () => {
    const { lane, page } = await open({ "src/row.tsx": throwingBody("boom") }, { ssr: true });
    // It throws in the browser too: the app's Errored shows its fallback and the page reports it.
    await pageShows(page, onFallback(0, "KST_UNCAUGHT_REACTIVE_ERROR"));
    await page.click("#inc");
    await pageShows(page, onFallback(1, "KST_UNCAUGHT_REACTIVE_ERROR"));

    await edit(lane, 1, { "src/row.tsx": row("") });
    await pageShows(page, { inc: "1", fallback: false, row: true, runs: null, notice: null });
    await reloadShowsFixedApp(page, null);
  }, 200_000);

  test("an unrelated edit shows it in the open tab, and a reload shows the fallback again", async () => {
    const { lane, page } = await open(
      {
        "src/row.tsx": row(SERVER_BOOM),
        "src/note.tsx": "export function Note() { return <i>1</i>; }\n",
      },
      { ssr: true },
    );
    await pageShows(page, onFallback(0));

    await edit(lane, 1, { "src/note.tsx": "export function Note() { return <i>2</i>; }\n" });
    await pageShows(page, { inc: "0", fallback: false, row: true, runs: null, notice: null });

    await page.reload();
    await pageShows(page, onFallback(0));
  }, 200_000);

  test("a statement that still throws keeps the last good page, and the next fixing edit heals", async () => {
    const { lane, page } = await open({ "src/row.tsx": row(BOOM) }, { ssr: true });
    await pageShows(page, onFallback(0));

    await edit(lane, 1, { "src/row.tsx": row('throw new Error("still");\n') });
    await pageShows(page, onFallback(0, "KST_ACTIVATION_TRANSACTION_FAILED"));

    await edit(lane, 2, { "src/row.tsx": row(COUNT) });
    await pageShows(page, { inc: "0", fallback: false, row: true, runs: 1, notice: null });
    await reloadShowsFixedApp(page, 1);
  }, 300_000);

  test("a component that still throws keeps the last good page, and the next fixing edit heals", async () => {
    const { lane, page } = await open({ "src/row.tsx": throwingBody("boom") }, { ssr: true });
    await pageShows(page, onFallback(0, "KST_UNCAUGHT_REACTIVE_ERROR"));

    await edit(lane, 1, { "src/row.tsx": throwingBody("still") });
    await pageShows(page, onFallback(0, "KST_ACTIVATION_TRANSACTION_FAILED"));

    await edit(lane, 2, { "src/row.tsx": row("") });
    await pageShows(page, { inc: "0", fallback: false, row: true, runs: null, notice: null });
    await reloadShowsFixedApp(page, null);
  }, 300_000);
});

describe("a thrown statement outside every authored Errored", () => {
  test.each([
    { name: "on CSR", ssr: false },
    { name: "on a served page", ssr: true },
  ])(
    "$name, a fixing edit shows the app and clears the load's notice",
    async ({ ssr }) => {
      const { lane, page, posted } = await open(
        { "src/row.tsx": row(BOOM) },
        { ssr, errored: false },
      );
      await pageShows(page, {
        inc: null,
        fallback: false,
        row: false,
        runs: null,
        notice: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      });
      // No component boundary contained it: the load holds.
      if (!ssr) {
        await expect.poll(() => posted.states, { timeout: 60_000 }).toContain("held");
        expect(posted.states).not.toContain("installed");
      }

      await edit(lane, 1, { "src/row.tsx": row(COUNT) });
      await pageShows(page, { inc: "0", fallback: false, row: true, runs: 1, notice: null });
      await page.click("#inc");
      await pageShows(page, { inc: "1", fallback: false, row: true, runs: 1, notice: null });
      await reloadShowsFixedApp(page, 1);
    },
    200_000,
  );
});

test("an edit that makes a working statement throw keeps the last good page, and a fix lands", async () => {
  const { lane, page } = await open({ "src/row.tsx": row(COUNT) }, { ssr: false });
  await pageShows(page, { inc: "0", fallback: false, row: true, runs: 1, notice: null });
  await page.click("#inc");
  await pageShows(page, { inc: "1", fallback: false, row: true, runs: 1, notice: null });

  // Restoring the last good scope runs its statement again.
  await edit(lane, 1, { "src/row.tsx": row(BOOM) });
  await pageShows(page, {
    inc: "1",
    fallback: false,
    row: true,
    runs: 3,
    notice: "KST_ACTIVATION_TRANSACTION_FAILED",
  });

  await edit(lane, 2, { "src/row.tsx": row(COUNT) });
  await pageShows(page, { inc: "1", fallback: false, row: true, runs: 4, notice: null });
  await reloadShowsFixedApp(page, 1);
}, 300_000);

test("an unrelated edit keeps the notice of a failure it did not heal", async () => {
  const { lane, page } = await open(
    { "src/row.tsx": row(BOOM), "src/note.tsx": "export const note = 1;\n" },
    { ssr: false, errored: false },
  );
  const failed = {
    inc: null,
    fallback: false,
    row: false,
    runs: null,
    notice: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
  };
  await pageShows(page, failed);

  await edit(lane, 1, { "src/note.tsx": "export const note = 2;\n" });
  await pageShows(page, failed);

  await edit(lane, 2, { "src/row.tsx": row(COUNT) });
  await pageShows(page, { inc: "0", fallback: false, row: true, runs: 1, notice: null });
}, 300_000);

test("an unrelated landing keeps the notice while a statement still throws", async () => {
  const { lane, page } = await open(
    { "src/row.tsx": row(BOOM), "src/note.tsx": "export function Note() { return <i>1</i>; }\n" },
    { ssr: false },
  );
  await pageShows(page, onFallback(0));

  await edit(lane, 1, { "src/row.tsx": row('throw new Error("still");\n') });
  await pageShows(page, onFallback(0, "KST_ACTIVATION_TRANSACTION_FAILED"));

  await edit(lane, 2, { "src/note.tsx": "export function Note() { return <i>2</i>; }\n" });
  await pageShows(page, onFallback(0, "KST_ACTIVATION_TRANSACTION_FAILED"));

  await edit(lane, 3, { "src/row.tsx": row(COUNT) });
  await pageShows(page, { inc: "0", fallback: false, row: true, runs: 1, notice: null });
}, 300_000);

// The interpreter loads a file's scope with its importer, so a thrown statement escapes an authored
// Errored around the component to the importer's boundary; SSR renders no interpreted module
// (KST_EXECUTION_PROFILE_UNSUPPORTED).
describe("a thrown statement in an interpreted client module", () => {
  test.each<{
    readonly name: string;
    readonly bad: Readonly<Record<string, string>>;
    readonly good: Readonly<Record<string, string>>;
  }>([
    {
      name: "in the component's file",
      bad: { "src/row.tsx": row(BOOM) },
      good: { "src/row.tsx": row(COUNT) },
    },
    {
      name: "in a file it imports for effect",
      bad: { "src/row.tsx": row('import "./setup";\n'), "src/setup.ts": `${BOOM}export {};\n` },
      good: { "src/setup.ts": `${COUNT}export {};\n` },
    },
  ])(
    "$name fails visibly, then heals on a fixing edit",
    async ({ bad, good }) => {
      const { lane, page, posted } = await open(bad, { ssr: false, executor: "interpreter" });
      await pageShows(page, {
        inc: null,
        fallback: false,
        row: false,
        runs: null,
        notice: "KST_UNCAUGHT_REACTIVE_ERROR",
      });
      // The component boundary around `App` contained it: the load installs with its fallback.
      await expect.poll(() => posted.states, { timeout: 60_000 }).toContain("installed");
      expect(posted.states).not.toContain("held");
      expect(posted.diagnostics).toEqual(["KST_UNCAUGHT_REACTIVE_ERROR"]);
      expect(await componentFallbacks(page)).toEqual(["src/app.tsx#App"]);

      await edit(lane, 1, good);
      await pageShows(page, { inc: "0", fallback: false, row: true, runs: 1, notice: null });
      await page.click("#inc");
      await pageShows(page, { inc: "1", fallback: false, row: true, runs: 1, notice: null });
      await reloadShowsFixedApp(page, 1);
    },
    200_000,
  );
});

// The cold install keeps a component boundary's report: the page shows the fallback, installs, and
// keeps the notice until a fixing edit lands.
describe("a component that throws at first load, outside every authored Errored", () => {
  test.each([
    { executor: "interpreter" as const, code: "KST_AUTHORED_CODE_FAILED" },
    { executor: "esm" as const, code: "KST_UNCAUGHT_REACTIVE_ERROR" },
  ])(
    "$executor: shows the fallback, installs with one $code, and a fixing edit heals",
    async ({ executor, code }) => {
      const { lane, page, posted } = await open(
        {
          "src/app.tsx": app(false).replace(
            "  return <main",
            "  const v = undefined as unknown as () => void;\n  v();\n  return <main",
          ),
          "src/row.tsx": row(""),
        },
        { ssr: false, executor },
      );
      await expect.poll(() => posted.states, { timeout: 60_000 }).toContain("installed");
      expect(posted.states).not.toContain("held");
      expect(posted.diagnostics).toEqual([code]);
      expect(await componentFallbacks(page)).toEqual(["src/app.tsx#App"]);
      // The boot that showed the fallback finished without clearing its notice.
      await pageShows(page, { inc: null, fallback: false, row: false, runs: null, notice: code });

      await edit(lane, 1, { "src/app.tsx": app(false) });
      await pageShows(page, { inc: "0", fallback: false, row: true, runs: null, notice: null });
      expect(await componentFallbacks(page)).toEqual([]);
      expect(posted.diagnostics).toEqual([code]);
    },
    200_000,
  );
});
