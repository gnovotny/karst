/**
 * Lucide as a release package ([Lucide icons](../../../docs/plan/archive/lucide-icons.md) stages 2, 3
 * and 5): a project imports `Bell` from its per-icon subpath with no dependency change. The
 * installed checker resolves Lucide's declarations, the library partition serves the icon root, and
 * the icon renders in Chrome, compiled CSR and server-rendered from the release's Lucide assets then
 * hydrated. A catalog icon inside the project's `LucideProvider` shares its context on the server
 * and in the browser.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { TEST_LUCIDE_PACKAGE } from "./project-dependencies-fixture.js";
import {
  cleanupLifecycle,
  type Lane,
  lifecycleFixture,
  startRuntime,
  submitSource,
  waitForServed,
} from "./helpers/program-lifecycle.js";

const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as typeof import("playwright");
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
}, 120_000);

const app = (size: string) => `import Bell from "@lucide/solid/icons/bell";
export default function App() {
  return <main><p id="label">Alerts</p><Bell id="bell" size={${size}} class="size-4" /></main>;
}
`;

test("a project imports Bell from its icon subpath: it type-checks and renders from the partition", async () => {
  const selected = await lifecycleFixture(
    { "src/app.tsx": app("20") },
    { delivery: { ssr: false }, execution: { defaultExecutor: "esm" } },
    [],
    { packages: [TEST_LUCIDE_PACKAGE] },
  );
  const lane = await startRuntime(selected);
  await waitForServed(lane, 0);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const modules: string[] = [];
  page.on("request", (request) => {
    if (/\/m\/b3-[0-9a-f]+\.js$/u.test(new URL(request.url()).pathname))
      modules.push(request.url());
  });
  await page.goto(lane.runtime.browserUrl);
  await page.waitForFunction(
    () => document.querySelector("div[data-project-application]:not([inert])") !== null,
  );
  expect(await page.locator("output[data-project-diagnostic]").allTextContents()).toEqual([]);
  const bell = page.locator("svg#bell");
  await expect.poll(() => bell.count(), { timeout: 30_000 }).toBe(1);
  expect(await bell.getAttribute("class")).toMatch(/\blucide\b.*\blucide-bell\b.*\bsize-4\b/u);
  expect(await bell.getAttribute("width")).toBe("20");
  expect(await bell.locator("path").count()).toBeGreaterThan(0);
  // The icon root's closure (icon, `Icon`, context, lazy registration) plus the page's own
  // libraries; the `@lucide/solid` entry root alone is 2,296 modules.
  expect(modules.length).toBeGreaterThan(0);
  expect(modules.length).toBeLessThan(30);
  expect(errors).toEqual([]);
  // The checker reads Lucide's declarations: a size of the wrong type refuses.
  const refused = await submitSource(lane, "wrong size type", { "src/app.tsx": app("{}") }).then(
    () => "accepted",
    (error: unknown) => String(error),
  );
  expect(refused).toMatch(
    /"code":"KST_TYPE_ERROR".*"tsCode":2322,"candidateFile":"src\/app\.tsx"/u,
  );
  await page.close();
}, 300_000);

const SSR_APP = `import { createSignal, Show } from "solid-js";
import { LucideProvider } from "@lucide/solid";
import Bell from "@lucide/solid/icons/bell";
import { CodeBlock } from "karst/catalog";
export default function App() {
  const [size, setSize] = createSignal(20);
  const [late, setLate] = createSignal(false);
  return <main><button id="grow" onClick={() => setSize(32)}>Grow</button>
    <button id="late" onClick={() => setLate(true)}>Late</button>
    <Bell id="bell" size={size()} class="size-4" />
    <LucideProvider size={40}><div id="served"><CodeBlock code="npm install" language="text" /></div>
      <Show when={late()}><div id="created"><CodeBlock code="npm test" language="text" /></div></Show>
    </LucideProvider></main>;
}
`;

/** One SSR project for both server-render cases; the CSR case above ran on its own fixture. */
let ssrLane: Promise<Lane> | undefined;
const startSsrLane = async (): Promise<Lane> => {
  await cleanupLifecycle();
  const selected = await lifecycleFixture(
    { "src/app.tsx": SSR_APP },
    { delivery: { ssr: true }, execution: { defaultExecutor: "esm" } },
    [],
    { builtCatalog: true, packages: [TEST_LUCIDE_PACKAGE] },
  );
  const lane = await startRuntime(selected);
  await waitForServed(lane, 0);
  return lane;
};

/**
 * Opens the SSR page in a fresh context. `capture` names selectors whose first node, as the server
 * delivered it, is kept on `window.serverNodes` before any client code runs.
 */
async function openSsrPage(lane: Lane, capture: readonly string[]) {
  browser ??= await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /hydrat/iu.test(message.text())) errors.push(message.text());
  });
  await page.addInitScript((selectors) => {
    const scope = window as unknown as { serverNodes?: Record<string, Element> };
    const nodes: Record<string, Element> = (scope.serverNodes = {});
    new MutationObserver(() => {
      for (const selector of selectors) {
        const node = document.querySelector(selector);
        if (node !== null) nodes[selector] ??= node;
      }
    }).observe(document, { subtree: true, childList: true });
  }, capture);
  const response = await page.goto(lane.runtime.browserUrl);
  const html = await response!.text();
  expect(html).toContain("data-ssr-root");
  await page.waitForFunction(
    () => document.querySelector("div[data-project-application]:not([inert])") !== null,
  );
  expect(await page.locator("output[data-project-diagnostic]").allTextContents()).toEqual([]);
  /** Whether hydration adopted the server's node for `selector`. */
  const adopted = (selector: string) =>
    page.evaluate((selector) => {
      const node = (window as unknown as { serverNodes: Record<string, Element> }).serverNodes[
        selector
      ];
      return node !== undefined && node === document.querySelector(selector);
    }, selector);
  return { context, page, errors, html, adopted };
}

test("the server renders Bell from the release's Lucide assets and the browser hydrates it", async () => {
  const { context, page, errors, html, adopted } = await openSsrPage(
    await (ssrLane ??= startSsrLane()),
    ["svg#bell"],
  );
  const served = html.match(/<svg\b[^>]*\bid="bell"[^>]*>.*?<\/svg>/su)?.[0];
  expect(served).toMatch(/\bclass="lucide lucide-bell\b[^"]*\bsize-4"/u);
  expect(served).toMatch(/\bwidth="20"/u);
  expect(served).toMatch(/<path\b/u);
  // Hydration adopts the server's node and makes it reactive.
  expect(await adopted("svg#bell")).toBe(true);
  await page.locator("#grow").click();
  await expect.poll(() => page.locator("svg#bell").getAttribute("width")).toBe("32");
  expect(await page.locator("svg#bell").count()).toBe(1);
  expect(errors).toEqual([]);
  await context.close();
}, 300_000);

test("a catalog icon inside a project LucideProvider takes its size on the server and after hydration", async () => {
  // CodeBlock renders its copy and check icons together and cross-fades them.
  const copy = '#served [data-slot="code-block"] button svg.lucide-copy';
  const { context, page, errors, html, adopted } = await openSsrPage(
    await (ssrLane ??= startSsrLane()),
    [copy],
  );
  // The catalog's server render reads the project's provider: one Lucide context on the server.
  const served = html.match(
    /<div\b[^>]*\bdata-slot="code-block"[^>]*>.*?(<svg\b[^>]*>.*?<\/svg>)/su,
  )?.[1];
  expect(served).toMatch(/\bclass="lucide lucide-copy\b/u);
  expect(served).toMatch(/\bwidth="40"/u);
  expect(served).toMatch(/\bheight="40"/u);
  // Hydration adopts the server's svg, and the client catalog's icon reads the same provider.
  expect(await adopted(copy)).toBe(true);
  expect(await page.locator(copy).getAttribute("width")).toBe("40");
  // The hydrated copy button shows its check icon once copied.
  await page.getByRole("button", { name: "Copy code" }).click();
  const check = page.locator('#served [data-slot="code-block"] [data-visible] > svg.lucide-check');
  await expect.poll(() => check.count(), { timeout: 10_000 }).toBe(1);
  expect(await check.getAttribute("width")).toBe("40");
  // A catalog icon created on the client after hydration takes the provider's size too.
  await page.locator("#late").click();
  const created = page.locator('#created [data-slot="code-block"] button svg.lucide-copy');
  await expect.poll(() => created.count(), { timeout: 10_000 }).toBe(1);
  expect(await created.getAttribute("width")).toBe("40");
  expect(errors).toEqual([]);
  await context.close();
}, 300_000);
