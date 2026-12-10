/**
 * Top-level statements that declare nothing, published and run in Chrome. The server runs one only
 * when server code depends on it; the browser runs every one outside a `"use server"` module. So a
 * browser-only line beside a `"use server"` function publishes, and top-level control flow and
 * member writes answer as native JavaScript on both hosts. One project per configuration.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";

const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as typeof import("playwright");
type Browser = Awaited<ReturnType<typeof chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

/** Each control-flow form writes module state at load; both hosts read it back. */
const CONTROL_FLOW = `let total = 0;
for (let i = 0; i < 3; i++) { total += i; }
let flag = 0;
if (flag === 0) { flag = 7; } else { flag = 1; }
let picked = "";
switch (total) { case 3: picked = "three"; break; default: picked = "other"; }
const o = { n: 0 };
o.n = 1;
let xs = 0;
for (const x of [1, 2]) { xs += x * 2; }
let w = 0;
while (w < 2) { w++; }
try { o.n += 1; } catch { o.n = -1; }
{ total += 10; }
const read = () => [total, flag, picked, o.n, xs, w];
export async function controlFlow() { "use server"; return read(); }
export function ControlFlow() { return <output id="control">{JSON.stringify(read())}</output>; }
`;
const NATIVE_CONTROL_FLOW = [13, 7, "three", 2, 6, 2];

/** The browser-only lines a server copy of this mixed module must leave out. */
const BROWSER_ONLY = [
  'window.addEventListener("karst-ping", () => { document.documentElement.dataset.pinged = "yes"; });',
  'localStorage.setItem("karst-loaded", "yes");',
  'requestAnimationFrame(() => { document.documentElement.dataset.frame = "yes"; });',
  'console.log("ui loaded");',
  'setInterval(() => { document.documentElement.dataset.ticked = "yes"; }, 20);',
  'queueMicrotask(() => { document.documentElement.dataset.micro = "yes"; });',
  "document.documentElement.dataset.lang = navigator.language;",
  'function markLoaded() { document.documentElement.dataset.helper = "yes"; }\nmarkLoaded();',
];
const MIXED = `import "./effects";
import { boxed } from "./box";
${BROWSER_ONLY.join("\n")}
const seen = new Map<string, number>();
seen.set("k", 5);
export async function mixedServer() { "use server"; return [seen.get("k"), boxed("k")]; }
export function Mixed() { return <i id="mixed">mixed</i>; }
`;
/** Imported only for its load-time effect: only the server runs it. */
const EFFECTS = `"use server";
import { box } from "./box";
box("k", 9);
`;
const BOX = `const held = new Map<string, number>();
export function box(key: string, value: number) { held.set(key, value); }
export function boxed(key: string) { return held.get(key); }
`;
const APP = `import { createSignal } from "solid-js";
import { ControlFlow, controlFlow } from "./control";
import { Mixed, mixedServer } from "./mixed";
export default function App() {
  const [out, setOut] = createSignal("");
  return <main><ControlFlow /><Mixed />
    <button id="ask" onClick={async () => setOut(JSON.stringify([await controlFlow(), await mixedServer()]))}>ask</button>
    <output id="server">{out()}</output></main>;
}
`;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
});
afterAll(async () => {
  await browser?.close();
}, 120_000);

/** The ESM server image's emitted source of `module`, if it holds one. */
async function serverResidue(lane: Lane, module: string): Promise<string | undefined> {
  const selected = await waitForServed(lane, 0);
  const loaded = await lane.history.loadAcceptedRevision(selected);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined) {
    throw new Error(JSON.stringify(loaded));
  }
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact")!;
  const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
  return Object.entries(artifact.serverModules ?? {}).find(([path]) => path.includes(module))?.[1];
}

describe.each([
  [
    "an ES module server",
    { execution: { defaultExecutor: { client: "interpreter", server: "esm" } } },
    true,
  ],
  [
    "the interpreter on both hosts",
    { execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" } },
    false,
  ],
] as const)("top-level statements under %s", (_name, configuration, esmServer) => {
  let lane: Lane;
  let page: Page;
  const logs: string[] = [];

  // `waitForServed` polls with `expect.poll`, which runs only inside a test.
  test("publishes the project and loads the page", async () => {
    const fixture = await lifecycleFixture(
      {
        "src/app.tsx": APP,
        "src/control.tsx": CONTROL_FLOW,
        "src/mixed.tsx": MIXED,
        "src/effects.ts": EFFECTS,
        "src/box.ts": BOX,
      },
      configuration,
    );
    lane = await startRuntime(fixture);
    await waitForServed(lane, 0);
    page = await (await browser.newContext()).newPage();
    page.on("console", (message) => logs.push(message.text()));
    expect((await page.goto(lane.runtime.browserUrl))?.status()).toBe(200);
    await page.waitForSelector("#mixed", { timeout: 60_000 });
  }, 300_000);
  afterAll(async () => {
    await page?.context().close();
    await cleanupLifecycle();
  }, 120_000);

  test("the server runs the statements its code reads, and a side-effect module", async () => {
    await page.click("#ask");
    await expect
      .poll(() => page.textContent("#server"), { timeout: 60_000 })
      .toBe(JSON.stringify([NATIVE_CONTROL_FLOW, [5, 9]]));
  });

  test("the browser runs top-level control flow as native JavaScript", async () => {
    expect(await page.textContent("#control")).toBe(JSON.stringify(NATIVE_CONTROL_FLOW));
  });

  test("the browser runs each browser-only line of the mixed module", async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("karst-ping")));
    await expect
      .poll(
        () =>
          page.evaluate(() => ({
            ...Object.fromEntries(Object.entries(document.documentElement.dataset)),
            stored: localStorage.getItem("karst-loaded"),
          })),
        { timeout: 30_000 },
      )
      .toMatchObject({
        pinged: "yes",
        frame: "yes",
        ticked: "yes",
        micro: "yes",
        lang: await page.evaluate(() => navigator.language),
        helper: "yes",
        stored: "yes",
      });
    expect(logs).toContain("ui loaded");
  });

  test.runIf(esmServer)(
    "the ESM server copy of the mixed module leaves the browser-only lines out",
    async () => {
      const source = await serverResidue(lane, "mixed");
      expect(source).toContain("seen.set");
      for (const marker of [
        "addEventListener",
        "localStorage",
        "requestAnimationFrame",
        "ui loaded",
        "setInterval",
        "queueMicrotask",
        "navigator",
        "markLoaded",
      ])
        expect(source).not.toContain(marker);
    },
  );
});
