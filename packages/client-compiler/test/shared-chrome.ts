/**
 * One headless Chrome per test file. Each run gets a fresh `BrowserContext` (its own storage,
 * cache and page globals), so runs stay as isolated as with a browser per run, without paying a
 * Chrome launch each time. Under Vitest the browser closes after the file's last test. Outside
 * Vitest (a `tsx` script importing a test harness), each context owns a browser of its own that
 * closes with it.
 */
import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll } from "vitest";

const launch = () => chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
const UNDER_VITEST = process.env.VITEST !== undefined;

let shared: Promise<Browser> | undefined;

function sharedBrowser(): Promise<Browser> {
  shared ??= launch().catch((error: unknown) => {
    shared = undefined;
    throw error;
  });
  return shared;
}

/** A fresh context on the file's shared browser; the caller closes it. */
export async function newChromeContext(): Promise<BrowserContext> {
  if (!UNDER_VITEST) {
    const browser = await launch();
    const context = await browser.newContext();
    context.on("close", () => void browser.close());
    return context;
  }
  return (await sharedBrowser()).newContext();
}

if (UNDER_VITEST) {
  afterAll(async () => {
    const pending = shared;
    shared = undefined;
    if (pending !== undefined) await (await pending.catch(() => undefined))?.close();
  });
}
