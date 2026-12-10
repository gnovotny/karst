/**
 * Dialect forms through the real project runtime, host Worker, gateway and browser runtime: a
 * default import of an npm package (`import clsx from "clsx"`), ref forwarding (`ref={props.ref}`,
 * `ref={slots.el}`, `ref={mk(…)}`) and constant computed JSX values (`{1 + 2}`) derive, publish and
 * render under compiled SSR with hydration, compiled CSR and interpreted CSR.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { TEST_CLSX_PACKAGE } from "./project-dependencies-fixture.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
} from "./helpers/program-lifecycle.js";

const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as typeof import("playwright");
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
afterAll(async () => {
  await browser?.close();
}, 120_000);

const APP = `import clsx from "clsx";
import { createSignal } from "solid-js";
function Field(props: { ref?: (element: HTMLInputElement) => void }) {
  return <input id="field" ref={props.ref} />;
}
function tagOf(set: (value: string) => void) {
  return (element: HTMLElement) => set(element.tagName);
}
export default function App() {
  const [forwarded, setForwarded] = createSignal("none");
  const [made, setMade] = createSignal("none");
  const [slot, setSlot] = createSignal("none");
  const slots: { el?: HTMLElement } = {};
  return <main>
    <p id="sum" class={clsx("total", { strong: true })}>{1 + 2}</p>
    <p id="title" title={"x" + "y"}>{["a", "b"].length * 2}</p>
    <Field ref={(element) => setForwarded(element.id)} />
    <section id="slot" ref={slots.el} />
    <div id="made" ref={tagOf(setMade)} />
    <button id="read-slot" onClick={() => setSlot(slots.el?.id ?? "unset")}>read</button>
    <output id="forwarded">{forwarded()}</output>
    <output id="made-out">{made()}</output>
    <output id="slot-out">{slot()}</output>
  </main>;
}
`;

type Page = Awaited<ReturnType<NonNullable<typeof browser>["newPage"]>>;
const text = (page: Page, selector: string) =>
  page.locator(selector).textContent({ timeout: 30_000 });
const ready = (page: Page) =>
  page.waitForFunction(
    () => document.querySelector("div[data-project-application]:not([inert])") !== null,
  );

describe.each([
  { mode: "SSR compiled", ssr: true, executor: "esm" },
  { mode: "CSR compiled", ssr: false, executor: "esm" },
  { mode: "CSR interpreted", ssr: false, executor: "interpreter" },
] as const)("dialect forms ($mode)", ({ ssr, executor }) => {
  afterAll(async () => {
    await cleanupLifecycle();
  }, 120_000);

  test("a package default import, forwarded refs and constant JSX values render", async () => {
    const selected = await lifecycleFixture(
      { "src/app.tsx": APP },
      {
        delivery: { ssr },
        execution: { defaultExecutor: executor, interpreterProfile: "relaxed" },
      },
      [],
      { packages: [TEST_CLSX_PACKAGE] },
    );
    const lane = await startRuntime(selected);
    await waitForServed(lane, 0);
    browser ??= await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const html = await (await page.goto(lane.runtime.browserUrl))!.text();
    if (ssr) {
      expect(html).toContain("data-ssr-root");
      expect(html).toMatch(/<p id="sum" class="total strong"[^>]*>3</u);
      expect(html).toMatch(/<p id="title" title="xy"[^>]*>4</u);
    } else {
      expect(html).not.toContain("data-ssr-root");
    }
    await ready(page);
    expect(await page.locator("output[data-project-diagnostic]").allTextContents()).toEqual([]);
    expect(await text(page, "#sum")).toBe("3");
    expect(await page.locator("#sum").getAttribute("class")).toBe("total strong");
    expect(await page.locator("#title").getAttribute("title")).toBe("xy");
    expect(await text(page, "#title")).toBe("4");
    await expect.poll(() => text(page, "#forwarded")).toBe("field");
    await expect.poll(() => text(page, "#made-out")).toBe("DIV");
    await page.locator("#read-slot").click();
    await expect.poll(() => text(page, "#slot-out")).toBe("slot");
    expect(errors).toEqual([]);
    await page.close();
  }, 240_000);
});
