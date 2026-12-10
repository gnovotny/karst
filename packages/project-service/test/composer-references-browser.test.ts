/**
 * The composer's `@` references end to end, in headless Chrome on a project runtime with Pi on a
 * scripted provider: in Helm's panel, typing `@App.c` lists the project file (`source_list` with
 * `match`) and `@Bad` the catalog component (`catalog_components`); each chosen row becomes a chip;
 * Send spells them `@App.css` and `@Badge`, and Pi's request carries that text with a
 * `<karst-context>` block whose `reference` entries name the file's path and the component; the
 * sent bubble draws both spellings as chips.
 *
 * Lower layers own the rest: the editor (`chat` composer-editor-browser), ranking and sections
 * (`chat` composer-mentions), the wire and the receipt (`chat` protocol, `helm-session`).
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { afterAll, expect, test } from "vitest";
import type { Page } from "playwright";
import { cleanupLifecycle, waitForServed } from "./helpers/program-lifecycle.js";
import {
  chromium,
  cleanupSurfaces,
  embeddedPanel,
  ensureConversation,
  failFastOn,
  openTab,
  PANEL,
  startConversationProvider,
  startSurfacesRuntime,
  surfacesFixture,
  untilReply,
  type ConversationProvider,
  type PwBrowser,
} from "./helpers/program-surfaces.js";

const PROMPT = "make the heading match";
const REPLY = "The heading matches now.";
const SHOTS = process.env.KARST_COMPOSER_SHOTS;

const APP = `"use esm";
import "./App.css";
import { Badge } from "karst/catalog";
export default function App() {
  return <main><h1 id="app-title">Shop</h1><Badge>new</Badge></main>;
}
`;

let browser: PwBrowser | undefined;
let provider: ConversationProvider | undefined;
let closeRuntime: (() => Promise<void>) | undefined;

afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
  await closeRuntime?.();
  await provider?.close();
  await cleanupSurfaces();
  failFastOn(undefined);
}, 120_000);

/** Types `query` after `@` and chooses the row `key` once the picker lists it. */
async function choose(page: Page, query: string, key: string): Promise<void> {
  await page.keyboard.type(`@${query}`);
  const row = page.locator(`${PANEL} [role="option"][data-option-key="${key}"]`);
  await row.waitFor({ state: "visible", timeout: 60_000 });
  await row.click();
  await page.locator(`${PANEL} [data-conversation-picker]`).waitFor({
    state: "detached",
    timeout: 10_000,
  });
}

test("a file and a component picked with @ reach Pi as typed references and show as chips", async () => {
  provider = await startConversationProvider([
    { prompt: PROMPT, steps: [{ kind: "text", chunks: [REPLY] }] },
  ]);
  failFastOn(() => provider?.failure);
  const fixture = await surfacesFixture(
    {
      "src/app.tsx": APP,
      "src/App.css": '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
    },
    { agent: { protocols: ["source-edit"] } },
    { builtCatalog: true },
  );
  const runtime = await startSurfacesRuntime(fixture, provider);
  closeRuntime = runtime.close;
  await waitForServed(runtime.lane, 0);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const tab = await openTab(browser, runtime.lane.runtime.browserUrl);
  await tab.untilText("#app-title", "Shop", 120_000);
  await embeddedPanel(tab);
  await ensureConversation(tab);
  const page = tab.page as unknown as Page;

  // The input runs under the composer's control row, which takes the clicks there: click its
  // text area, top left, as a person does.
  await page.locator(`${PANEL} [data-conversation-input]`).click({ position: { x: 12, y: 8 } });
  await page.keyboard.type(`${PROMPT} `);
  await choose(page, "App.c", "file:src/App.css");
  await page.keyboard.type("like ");
  await choose(page, "Bad", "catalog:Badge");
  const chips = page.locator(`${PANEL} [data-conversation-input] [data-chat-chip]`);
  expect(await chips.count()).toBe(2);
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/receipt-draft.png` });
  await page.locator(`${PANEL} [data-helm-action="send"]`).click();
  await untilReply(tab, REPLY);

  const request = provider.requests.find((row) => row.prompt === PROMPT)!;
  expect(request.text).toContain(`${PROMPT} @App.css like @Badge`);
  expect(request.text).toContain("<karst-context>");
  expect(request.text).toContain("- reference @App.css file src/App.css");
  expect(request.text).toContain("- reference @Badge catalog Badge");
  const bubble = page.locator(`${PANEL} [data-helm-message="user"] [data-conversation-reference]`);
  expect(
    await bubble.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-conversation-reference")),
    ),
  ).toEqual(["@App.css", "@Badge"]);
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/receipt-sent.png` });
}, 600_000);
