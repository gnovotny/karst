/**
 * The `coder` instruction set's records example, saved as the agent saves it. The fenced
 * files are read from the variant's prompt source (and found byte for byte in its compiled render,
 * which `agent-prompt-renders.test.ts` holds to the real prompt), then written by one `source_edit`
 * through the project agent's tool surface into a fresh empty-starter project with the release's
 * typed catalog. The save must be `saved` with no diagnostics; Chrome then adds a customer on `/`
 * and an order on its record page through the example's own forms.
 *
 * In the same empty starter, one `app.update` sets the name, tagline, footer and theme; Chrome
 * reads them back from the served page: `--primary` and the button's color in each mode, the
 * opening dark mode, the serif heading font, the radius, and AppNav's tagline and footer. A second
 * `app.update` sets a catalog preset: its colors show where no override is set, and an override
 * still wins.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

import { readStarter } from "@karst/catalog/starters";
import { CATALOG_THEME_PALETTES } from "@karst/catalog/theme-palettes";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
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

const PROMPTS = join(import.meta.dirname, "../../authoring-surface/prompts");

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
}, 120_000);

/** The variant's one `tsx` fence: the example as the prompt states it. */
async function exampleFence(): Promise<string> {
  const source = await readFile(join(PROMPTS, "variants/coder/prompt.md"), "utf8");
  const fences = [...source.matchAll(/^```tsx\n([\s\S]*?)\n```$/gmu)];
  expect(fences).toHaveLength(1);
  return fences[0]![1]!;
}

it(
  "saves the coder records example with no diagnostics, and its forms add records",
  {
    timeout: 300_000,
  },
  async () => {
    const fence = await exampleFence();
    const render = await readFile(
      join(PROMPTS, "rendered/instruction-sets/coder/standard.md"),
      "utf8",
    );
    expect(render).toContain(fence);
    const files = fence
      .split(/^\/\/ file: /mu)
      .filter((part) => part.length > 0)
      .map((part) => {
        const newline = part.indexOf("\n");
        return { kind: "write", path: part.slice(0, newline), source: part.slice(newline + 1) };
      });
    expect(files.map((file) => file.path)).toEqual([
      "src/server/schema.ts",
      "src/operations.ts",
      "src/routes/index.tsx",
      "src/routes/customers/[id].tsx",
    ]);

    const starter = readStarter("empty", CHECKOUT_STARTERS);
    const lane = await startRuntime(
      await lifecycleFixture(
        Object.fromEntries(starter.files.map((file) => [file.path, file.content])),
        {
          routing: starter.routing,
          agent: { protocols: ["bash", "patch", "source-edit"], instructionSet: ["coder"] },
        },
        [],
        { builtCatalog: true, typedCatalog: true },
      ),
    );
    await waitForServed(lane, 0);
    const result = (await lane.runtime.agentComposition.surface.call(
      "source_edit",
      { metadata: { title: "Customers and orders" }, files },
      {
        revision: 1,
        transport: "mcp",
        attachment: { revision: 1, client: "pi", key: "coder-example" },
        invocationId: `ati1_b3:${"1".padStart(32, "0")}`,
      },
    )) as { structuredContent: { status: string; diagnostics: unknown[] } };
    const saved = result.structuredContent;
    expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", diagnostics: [] });
    await waitForServed(lane, 1);

    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.goto(lane.runtime.browserUrl);
      await page.getByLabel("Name").fill("Priya Natarajan");
      await page.getByRole("button", { name: "Add customer" }).click();
      await page.getByRole("link", { name: "Priya Natarajan" }).click();
      await page.getByRole("heading", { name: "Priya Natarajan" }).waitFor();
      await page.getByLabel("Item").fill("Tea set");
      await page.getByRole("button", { name: "Add order" }).click();
      await page.getByText("Tea set (open)").waitFor();
    } catch (error) {
      const body = await page.evaluate(() => document.body.outerHTML).catch(String);
      throw new Error(`${JSON.stringify(errors)}\n${body.slice(0, 8_000)}`, { cause: error });
    }
    expect(errors).toEqual([]);
  },
);

it(
  "app.update's name, tagline, footer and theme render on the served page: each color in its mode, the heading font, the radius and the opening mode",
  { timeout: 300_000 },
  async () => {
    const starter = readStarter("empty", CHECKOUT_STARTERS);
    const lane = await startRuntime(
      await lifecycleFixture(
        Object.fromEntries(starter.files.map((file) => [file.path, file.content])),
        {
          routing: starter.routing,
          agent: { protocols: ["bash", "patch", "source-edit"] },
        },
        [],
        { builtCatalog: true, typedCatalog: true },
      ),
    );
    await waitForServed(lane, 0);
    let call = 0;
    const tool = async (name: string, args: object) =>
      (
        (await lane.runtime.agentComposition.surface.call(name, args as never, {
          revision: 1,
          transport: "mcp",
          attachment: { revision: 1, client: "pi", key: "app-settings" },
          invocationId: `ati1_b3:${String(++call).padStart(32, "0")}`,
        })) as { structuredContent: Record<string, unknown> }
      ).structuredContent;
    const page = await tool("source_edit", {
      files: [
        {
          kind: "write",
          path: "src/routes/index.tsx",
          source: `import { AppNav, Button } from "karst/catalog";

export default function Home() {
  return (
    <div class="flex">
      <AppNav items={[{ label: "Home", href: "/" }]} currentPath={() => "/"} />
      <main>
        <h1 id="title">Fresh bread</h1>
        <Button id="order">Order</Button>
      </main>
    </div>
  );
}
`,
        },
      ],
    });
    expect(page, JSON.stringify(page)).toMatchObject({ status: "saved", diagnostics: [] });
    await waitForServed(lane, 1);
    const updated = await tool("application_write", {
      operations: [
        {
          kind: "app.update",
          name: "Northwind Bakery",
          tagline: "Fresh every morning",
          footer: "© 2026 Northwind",
          theme: {
            colors: { primary: "#123456" },
            darkColors: { primary: "#abcdef" },
            fonts: { heading: "serif" },
            radius: "1rem",
            mode: "dark",
          },
        },
      ],
    });
    expect(updated, JSON.stringify(updated)).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed" }],
    });
    await waitForServed(lane, 2);

    browser ??= await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    const tab = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    await tab.goto(lane.runtime.browserUrl);
    await tab.locator("#order").waitFor();
    await tab.getByText("Fresh every morning").waitFor();
    // Opens dark: the project default the stylesheet declares.
    await tab.waitForFunction(() => document.documentElement.classList.contains("dark"));
    const read = () =>
      tab.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const button = getComputedStyle(document.querySelector("#order")!);
        return {
          primary: root.getPropertyValue("--primary").trim(),
          button: button.backgroundColor,
          radius: button.borderTopLeftRadius,
          heading: getComputedStyle(document.querySelector("#title")!).fontFamily,
        };
      });
    const dark = await read();
    expect(dark).toMatchObject({
      primary: "#abcdef",
      button: "rgb(171, 205, 239)",
      radius: "16px",
    });
    expect(dark.heading).toMatch(/^ui-serif, Georgia/u);
    await tab.evaluate(() => document.documentElement.classList.remove("dark"));
    expect(await read()).toMatchObject({ primary: "#123456", button: "rgb(18, 52, 86)" });
    const nav = tab.locator("[data-sidebar='sidebar']").first();
    expect(await tab.locator("[data-sidebar='header']").first().innerText()).toBe(
      "Northwind Bakery\nFresh every morning",
    );
    expect(await nav.locator("[data-sidebar='footer']").innerText()).toBe("© 2026 Northwind");

    // A preset under the overrides: its colors show where no override is set (dark primary,
    // light background), and the light primary override still wins over the preset's.
    const preset = await tool("application_write", {
      operations: [
        { kind: "app.update", theme: { preset: "starry-night", darkColors: { primary: null } } },
      ],
    });
    expect(preset, JSON.stringify(preset)).toMatchObject({
      status: "saved",
      entries: [{ app: { theme: { preset: "starry-night", colors: { primary: "#123456" } } } }],
    });
    await waitForServed(lane, 3);
    const starry = CATALOG_THEME_PALETTES.get("starry-night")!;
    await tab.reload();
    await tab.locator("#order").waitFor();
    await tab.waitForFunction(() => document.documentElement.classList.contains("dark"));
    const background = () =>
      tab.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
      );
    expect((await read()).primary).toBe(starry.dark.primary);
    expect(starry.dark.primary).not.toBe("#abcdef");
    await tab.evaluate(() => document.documentElement.classList.remove("dark"));
    expect(await read()).toMatchObject({ primary: "#123456", button: "rgb(18, 52, 86)" });
    expect(starry.light.primary).not.toBe("#123456");
    expect(await background()).toBe(starry.light.background);
    expect(errors).toEqual([]);
  },
);
