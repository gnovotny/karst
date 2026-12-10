/**
 * The rendered Studio and dock keep their look beside an app that uses the whole catalog
 * (BUGS #6498). Helm's stylesheet and the app's put their utilities in the same layer, the app's
 * later, so an app class can beat a Helm class meant to override it (`border` over `border-b-0`,
 * `rounded-2xl` over a user bubble's `rounded-br-none`). This case renders the real Helm in
 * Chrome, with one sent message, reads each element's computed style without any app utilities
 * and again with the catalog stylesheet's and the app's own, and expects no difference. A new
 * difference names the element and the property; the fix is to mark the losing Helm class
 * important (`border-b-0!`).
 *
 * `style-engine/test/helm-panel-cascade.test.ts` owns the theme, layer and scope rules on a fixed
 * page. Not covered here: an app's other utilities than the catalog's and `APP`'s, and closed
 * menus and dialogs.
 */
import { afterAll, expect, it } from "vitest";
import type { Page } from "playwright";

import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../../style-engine/src/catalog-style-contract-value";
import { cleanupLifecycle, waitForServed } from "./helpers/program-lifecycle.js";
import {
  chromium,
  cleanupSurfaces,
  embeddedPanel,
  ensureConversation,
  failFastOn,
  openTab,
  sendPrompt,
  startConversationProvider,
  startSurfacesRuntime,
  surfacesFixture,
  untilReply,
  type ConversationProvider,
  type PwBrowser,
} from "./helpers/program-surfaces.js";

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

// `rounded-2xl`: a class Helm's user bubble shares, whose shorthand would round its square corner.
const APP = `import "./App.css";
export default function App() {
  return <main><h1 id="title" class="rounded-2xl">Home</h1></main>;
}
`;
const PROMPT = "make the heading bigger";
const REPLY = "The heading is bigger now.";

/** Helm elements whose computed style changes when the catalog's and the app's utilities join the page. */
function clashes(page: Page): Promise<{ elements: number; changed: string[] }> {
  return page.evaluate((catalog) => {
    const hosts =
      ":is([data-helm-shell], [data-helm], [data-helm-overlay], [data-helm-dock], [data-helm-toasts], [data-helm-shell-resize])";
    const elements = [...document.querySelectorAll(`${hosts}, ${hosts} *`)];
    const sheet = (rules: readonly CSSRule[]) => {
      const made = new CSSStyleSheet();
      made.replaceSync(rules.map((rule) => rule.cssText).join("\n"));
      return made;
    };
    const utilities = (rule: CSSRule) =>
      rule instanceof CSSLayerBlockRule && rule.name === "utilities";
    const whole = new CSSStyleSheet();
    whole.replaceSync(catalog);
    const fromCatalog = [...whole.cssRules].filter(utilities);
    if (fromCatalog.length === 0) throw new Error("the catalog stylesheet has no utilities layer");
    // The page's own app styles without their utilities: the theme and base stay in both readings.
    const adopted = document.adoptedStyleSheets;
    const own = adopted.flatMap((one) => [...one.cssRules].filter(utilities));
    if (own.length === 0) throw new Error("the app's stylesheet has no utilities layer");
    const added = [...fromCatalog, ...own];
    const bare = adopted.map((own) => sheet([...own.cssRules].filter((rule) => !utilities(rule))));
    // Neither reading may start a transition, or find an animation at another time.
    const still = document.createElement("style");
    still.textContent =
      "*, ::before, ::after { transition: none !important; animation-play-state: paused !important; }";
    document.head.append(still);
    const read = () =>
      elements.map((element) => {
        const style = getComputedStyle(element);
        // Custom properties: the two sheets spell one value apart (`150ms`, `.15s`).
        return new Map(
          [...style]
            .filter((name) => !name.startsWith("--"))
            .map((name) => [name, style.getPropertyValue(name)]),
        );
      });
    document.adoptedStyleSheets = bare;
    const alone = read();
    document.adoptedStyleSheets = [...bare, sheet(added)];
    const beside = read();
    document.adoptedStyleSheets = adopted;
    still.remove();
    const changed = elements.flatMap((element, index) => {
      const differences = [...alone[index]!].flatMap(([name, value]) => {
        const other = beside[index]!.get(name);
        return other === value ? [] : [`${name}: ${value} -> ${String(other)}`];
      });
      return differences.length === 0
        ? []
        : [
            `<${element.localName} class="${element.getAttribute("class") ?? ""}"> ${differences.slice(0, 4).join("; ")}`,
          ];
    });
    return { elements: elements.length, changed };
  }, CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css);
}

it("the catalog's utilities change no element of Studio's tabs, the dock or the launcher", async () => {
  provider = await startConversationProvider([
    { prompt: PROMPT, steps: [{ kind: "text", chunks: [REPLY] }] },
  ]);
  failFastOn(() => provider?.failure);
  const runtime = await startSurfacesRuntime(
    await surfacesFixture({ "src/app.tsx": APP, "src/App.css": '@import "tailwindcss";\n' }),
    provider,
  );
  closeRuntime = runtime.close;
  await waitForServed(runtime.lane, 0);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const tab = await openTab(browser, runtime.lane.runtime.browserUrl);
  const page = tab.page as unknown as Page;
  await embeddedPanel(tab);

  const found: Record<string, string[]> = {};
  const check = async (view: string, shows: string) => {
    await page.locator(shows).first().waitFor({ state: "visible" });
    const { elements, changed } = await clashes(page);
    expect(elements, view).toBeGreaterThan(20);
    if (changed.length > 0) found[view] = changed.slice(0, 12);
  };
  const tabs = await page
    .locator("[data-helm-tab]")
    .evaluateAll((all) => all.map((one) => one.getAttribute("data-helm-tab")!));
  expect(tabs).toContain("settings");
  // One sent message, so the chat shows the person's bubble and a finished turn.
  await ensureConversation(tab);
  await sendPrompt(tab, PROMPT);
  await untilReply(tab, REPLY);
  for (const name of tabs) {
    await page.locator(`[data-helm-tab="${name}"]`).click();
    await check(`Studio ${name}`, `#helm-section-${name}`);
  }
  await page.locator('[data-helm-shell-action="hide"]').click();
  await check("launcher", '[data-helm-shell-action="open"]');
  await page.locator('[data-helm-dock-action="expand"]').click();
  await check("dock expanded", '[data-helm-dock-action="collapse"]');
  expect(await page.locator('[data-helm-message="user"]').count()).toBeGreaterThan(0);
  expect(found).toEqual({});
}, 240_000);
