// karstbox opens the starter bundle the server offers, on a fresh
// origin and again after Reset; a bundle whose bytes differ from its manifest refuses the start; a
// launcher view that cannot load leaves a coded screen while the project still runs.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, it } from "vitest";
import type { Frame, Locator, Page } from "playwright";

import { ensureImage, IMAGE_ROOT } from "../../src/image.js";
import { ensureStarterBundle } from "../../src/starter-bundles.js";
import type { OriginUrls } from "../../src/headers.js";
import { openHarness, type Harness } from "../src/harness.js";
import { expected113 } from "./expected-headers.js";
import { EMPTY_STARTER_PAGE } from "./starter-page.js";

const BOOT_MS = 300_000;

async function openStarter(name: string, dir: string): Promise<Harness> {
  const image = await ensureImage();
  return await openHarness({
    originMode: "single",
    expected: (origins) => expected113(origins),
    imageOverride: image,
    starterBundles: new Map([[name, dir]]),
    karstbox: (origins: OriginUrls) => ({
      imageVersion: image.boot.version,
      previewOrigin: origins.preview,
      originMode: "single",
    }),
  });
}

async function screen(page: Page, name: string): Promise<void> {
  try {
    await page.waitForSelector(`html[data-page-screen="${name}"]`, {
      state: "attached",
      timeout: BOOT_MS,
    });
  } catch (error) {
    const state = await page
      .evaluate(() => ({
        // oxlint-disable-next-line typescript/no-misused-spread -- copies a DOMStringMap's data attributes
        ...document.documentElement.dataset,
        code: document.getElementById("page-code")?.textContent,
      }))
      .catch(() => undefined);
    throw new Error(`karstbox screen ${name} not reached: ${JSON.stringify(state)}`, {
      cause: error,
    });
  }
}

/** The project frame once the application of the running project has mounted. */
/** What each starter shows once its application runs. */
type Shown = (main: Locator) => Locator;
const text =
  (value: string): Shown =>
  (main) =>
    main.getByText(value, { exact: true });
/** The empty starter's home page, which holds no text. */
const emptyPage: Shown = (main) => main.locator(EMPTY_STARTER_PAGE);

async function application(page: Page, shown: Shown): Promise<Frame> {
  await screen(page, "running");
  const frame = await (
    await page.waitForSelector("iframe#host-page-preview", { timeout: BOOT_MS })
  ).contentFrame();
  if (!frame) throw new Error("preview frame is absent");
  await shown(frame.locator("div[data-project-application]")).first().waitFor({ timeout: BOOT_MS });
  return frame;
}

/** The editor's Reset request, over the same bridge handshake the editor uses. */
async function reset(frame: Frame, origin: string): Promise<void> {
  await frame.evaluate(
    (origin) =>
      new Promise<void>((resolve, reject) => {
        const browserClientId = document.documentElement.getAttribute("data-karstbox-client");
        const timer = setTimeout(() => reject(new Error("bridge bind timed out")), 10_000);
        // The frame's Helm answers the same challenge, so the page posts `bound` once per `ready`:
        // the first one sends the one Reset.
        const listener = (event: MessageEvent) => {
          if (
            event.origin !== origin ||
            event.source !== parent ||
            event.data?.type !== "host-karstbox"
          )
            return;
          if (event.data.action === "hello-required") {
            parent.postMessage(
              {
                type: "host-karstbox",
                action: "hello",
                browserClientId,
                helloToken: event.data.helloToken,
              },
              origin,
            );
          }
          if (event.data.action === "challenge" && event.data.browserClientId === browserClientId) {
            parent.postMessage(
              {
                type: "host-karstbox",
                action: "ready",
                generation: event.data.generation,
                browserClientId,
              },
              origin,
            );
          }
          if (event.data.action === "bound" && event.data.browserClientId === browserClientId) {
            clearTimeout(timer);
            removeEventListener("message", listener);
            parent.postMessage(
              {
                type: "host-karstbox",
                action: "reset",
                generation: event.data.generation,
                browserClientId,
              },
              origin,
            );
            resolve();
          }
        };
        addEventListener("message", listener);
        parent.postMessage({ type: "host-karstbox", action: "hello", browserClientId }, origin);
      }),
    origin,
  );
}

/**
 * ui-demo's explicit `createRouter` table: the layout's nav link serves `/dashboard` in place,
 * inside the layout the Router's render prop wraps every page in.
 */
async function uiDemoDashboard(frame: Frame): Promise<void> {
  const main = frame.locator("div[data-project-application]");
  await main.locator('a[href="/dashboard"]').click();
  await main.getByText("Total Revenue", { exact: true }).waitFor({ timeout: BOOT_MS });
  expect(new URL(frame.url()).pathname).toBe("/dashboard");
  await main.getByText("UI Demo", { exact: true }).waitFor({ timeout: BOOT_MS });
}

it.each([
  ["empty", emptyPage, undefined],
  // ui-demo's layout (its nav names Authentication) shows at `/`, and its table serves `/dashboard`.
  ["ui-demo", text("Authentication"), uiDemoDashboard],
] as const)(
  "opens the %s starter on a fresh origin and after Reset",
  async (name, shown, visit) => {
    const { dir } = await ensureStarterBundle(await ensureImage(), name);
    const harness = await openStarter(name, dir);
    try {
      await harness.page.goto(`${harness.origins.sandbox}/`);
      const frame = await application(harness.page, shown);
      await reset(frame, harness.origins.sandbox);
      await harness.page.waitForFunction(
        () => document.documentElement.dataset.pageScreen !== "running",
        undefined,
        { timeout: BOOT_MS },
      );
      const opened = await application(harness.page, shown);
      await visit?.(opened);
    } finally {
      await harness.close();
    }
  },
  900_000,
);

it("refuses a bundle whose bytes differ from its manifest", async () => {
  const { dir } = await ensureStarterBundle(await ensureImage(), "empty");
  const tampered = await mkdtemp(join(IMAGE_ROOT, "tampered-bundle-"));
  try {
    await cp(dir, tampered, { recursive: true });
    const opening = join(tampered, "opening.json");
    await writeFile(
      opening,
      (await readFile(opening, "utf8")).replace("min-h-screen", "min-h-screem"),
    );
    const harness = await openStarter("empty", tampered);
    try {
      await harness.page.goto(`${harness.origins.sandbox}/`);
      await screen(harness.page, "failed");
      const state = await harness.page.evaluate(() => {
        const details = document.getElementById("page-details")!;
        return {
          // oxlint-disable-next-line typescript/no-misused-spread -- copies a DOMStringMap's data attributes
          ...document.documentElement.dataset,
          code: document.getElementById("page-code")?.textContent,
          detailsHidden: details.hidden,
          // The view's Details is a catalog Collapsible, open while it carries `data-expanded`.
          detailsOpen: details.hasAttribute("data-expanded"),
        };
      });
      expect(state).toMatchObject({
        pageCode: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        detailsHidden: false,
        detailsOpen: false,
      });
      expect(state.code).toContain("starter-bundle-invalid");
    } finally {
      await harness.close();
    }
  } finally {
    await rm(tampered, { recursive: true, force: true });
  }
}, 900_000);

it("shows a coded screen when the launcher view cannot load, and still runs the project", async () => {
  const { dir } = await ensureStarterBundle(await ensureImage(), "empty");
  const harness = await openStarter("empty", dir);
  try {
    await harness.page.route("**/host/page-view.js", (route) => route.fulfill({ status: 404 }));
    await harness.page.goto(`${harness.origins.sandbox}/`);
    await screen(harness.page, "unconfigured");
    const state = await harness.page.evaluate(() => ({
      // oxlint-disable-next-line typescript/no-misused-spread -- copies a DOMStringMap's data attributes
      ...document.documentElement.dataset,
      code: document.getElementById("page-code")?.textContent,
      message: document.getElementById("page-message")?.textContent,
      reload: !document.querySelector<HTMLElement>('[data-page-action="reload"]')!.hidden,
      launcher: document.querySelector("[data-launcher]") !== null,
    }));
    expect(state).toMatchObject({
      pageCode: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      message: "Couldn't load the page.",
      reload: true,
      launcher: false,
    });
    expect(state.code).toContain("page-view-unavailable");
    await application(harness.page, emptyPage);
  } finally {
    await harness.close();
  }
}, 900_000);
