/**
 * The catalog Tabs pill in Chrome, with the catalog's built stylesheet: it sits under the selected
 * tab in a left-to-right and a right-to-left locale (Kobalte reads the direction from
 * `navigator.language` when the app has no I18nProvider), and it follows that tab when a tab is
 * inserted before it or an earlier label grows.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT } from "../../style-engine/src/catalog-style-contract.gen";
import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const TABS = fileURLToPath(new URL("../../catalog/src/solid/ui/tabs.tsx", import.meta.url));

const SOURCE = `import { createSignal, For } from "solid-js";
import { render } from "@solidjs/web";
import { Tabs, TabsList, TabsTrigger } from ${JSON.stringify(TABS)};
const [tabs, setTabs] = createSignal(["inbox", "plan", "ask"]);
const [unread, setUnread] = createSignal("");
globalThis.__insert = () => setTabs(["drafts", ...tabs()]);
globalThis.__grow = () => setUnread(" (12)");
function App() {
  return (
    <Tabs defaultValue="ask">
      <TabsList aria-label="Mode">
        <For each={tabs()}>
          {(tab) => <TabsTrigger value={tab}>{tab === "inbox" ? "Inbox" + unread() : tab}</TabsTrigger>}
        </For>
      </TabsList>
    </Tabs>
  );
}
render(() => <App />, document.getElementById("root"));`;

/** Catalog `.tsx` and Kobalte's `.jsx` through the native client backend, as an app's are. */
const nativeDom: Plugin = {
  name: "catalog-native-dom",
  setup(api) {
    api.onLoad(
      { filter: /(\/packages\/catalog\/src\/.*\.tsx|\/node_modules\/.*\.jsx)$/ },
      async (args) => ({
        contents: await nativeUiBackendTransform(
          await readFile(args.path, "utf8"),
          args.path,
          "dom",
        ),
        loader: "js",
        resolveDir: args.path.replace(/\/[^/]*$/u, ""),
      }),
    );
  },
};

let browser: Browser;
let script: string;
beforeAll(async () => {
  const fork = solidForkEsbuild("client");
  const built = await build({
    stdin: {
      contents: await nativeUiBackendTransform(SOURCE, "fixture.tsx", "dom"),
      resolveDir: HERE,
      sourcefile: "fixture.js",
      loader: "js",
    },
    bundle: true,
    write: false,
    logLevel: "silent",
    platform: "browser",
    format: "iife",
    conditions: ["solid", "browser", "import"],
    ...fork,
    plugins: [nativeDom, ...fork.plugins],
    define: { ...fork.define, __DEV__: "true", __OBSERVE__: "true" },
  });
  script = new TextDecoder().decode(built.outputFiles[0]!.contents);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
});
afterAll(async () => {
  await browser?.close();
});

/** The pill's and the selected tab's left edge and width, in page pixels. */
async function geometry(locale: string, steps: readonly ("insert" | "grow")[]) {
  const context = await browser.newContext({ locale, viewport: { width: 800, height: 300 } });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
      `<!doctype html><html><head><style>${GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css}</style></head><body><div id="root" style="padding:40px"></div></body></html>`,
    );
    await page.addScriptTag({ content: script });
    await page.waitForSelector('[role="tab"][data-selected]');
    // Kobalte places the pill after mount and the list lets it transition a frame later.
    await page.waitForFunction(() => !document.querySelector("[data-initializing]"));
    for (const step of steps) {
      await page.evaluate(
        (name) => (globalThis as unknown as Record<string, () => void>)[`__${name}`]!(),
        step,
      );
      await page.waitForTimeout(400);
    }
    const measured = await page.evaluate(() => {
      const box = (selector: string) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect();
        return { x: Math.round(rect.left), width: Math.round(rect.width) };
      };
      return {
        pill: box('[role="tablist"] > [role="presentation"]'),
        tab: box('[role="tab"][data-selected]'),
        direction: document.querySelector('[role="presentation"]')!.getAttribute("data-direction"),
      };
    });
    expect(errors).toEqual([]);
    return measured;
  } finally {
    await context.close();
  }
}

describe("catalog Tabs pill in Chrome", () => {
  it("sits under the selected tab left to right and right to left", async () => {
    const ltr = await geometry("en-US", []);
    expect(ltr.direction).toBe("ltr");
    expect(ltr.pill).toEqual(ltr.tab);
    const rtl = await geometry("ar-EG", []);
    expect(rtl.direction).toBe("rtl");
    expect(rtl.pill).toEqual(rtl.tab);
  });

  it("follows the selected tab when a tab is inserted before it or an earlier label grows", async () => {
    for (const locale of ["en-US", "ar-EG"]) {
      const inserted = await geometry(locale, ["insert"]);
      expect(inserted.pill).toEqual(inserted.tab);
      const grown = await geometry(locale, ["grow"]);
      expect(grown.pill).toEqual(grown.tab);
    }
  });
});
