// Discovery (no karstbox callback) is the explicit embedding-test entry: separate origins and an
// outer app frame run steps in the sandbox. karstbox/public callers select the top-level launcher
// and default to single origin with one project frame. Isolation must come from headers, so no
// launch flag that enables `SharedArrayBuffer` is ever passed.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { BROWSER_HOST_ROOT } from "@karst/os/browser-layout";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Frame,
  type Page,
  type Request,
} from "playwright";

import type { HeaderTable, OriginUrls, SandboxConnectOrigins } from "../../src/headers";
import { ensureImage, ImageBlockedError, type ImageBootConfig } from "../../src/image";
import { ensureStarterBundle } from "../../src/starter-bundles";
import { startOrigins, type Origins, type RouteHandler } from "../../src/origins";

export interface HarnessOptions {
  readonly originMode?: "single" | "separate";
  /** Explicit outer embedding for isolation/discovery tests. */
  readonly embedding?: boolean;
  /** Additional host asset roots, served beneath /host/. */
  readonly webRoots?: readonly string[];
  readonly expected: (origins: OriginUrls) => HeaderTable;
  /** Origins the sandbox CSP admits besides its own (see `SandboxConnectOrigins`). */
  readonly connect?: SandboxConnectOrigins;
  /** Build or reuse the pinned image and serve it at `/host/image/`. */
  readonly image?: boolean;
  /** Explicit disposable image for compatibility probes; the caller owns its verification. */
  readonly imageOverride?: { readonly dir: string; readonly boot: ImageBootConfig };
  /**
   * The starter bundle directories served with the image, by starter name; defaults to
   * `HARNESS_STARTER`'s. The karstbox configuration offers them and forces the first, so a
   * journey opens it without the picker; a test's `karstbox` fields replace these.
   */
  readonly starterBundles?: ReadonlyMap<string, string>;
  readonly routes?: Parameters<typeof startOrigins>[0]["routes"];
  readonly args?: readonly string[];
  /** Show the Chrome window; defaults to headless. */
  readonly headless?: boolean;
  /**
   * karstbox mode: the sandbox origin serves the launcher at `/` with this configuration (its page
   * build's `config.json`). The page starts on `about:blank`; the test navigates it (the
   * karstbox starts a runtime as soon as it loads). `sandbox` is the page's main frame, and `run`
   * imports the step module into the page's current sandbox-origin document. Uses a disposable
   * regular Chrome profile so storage/lifecycle tests exercise normal-profile OPFS.
   */
  readonly karstbox?: (origins: OriginUrls) => Readonly<Record<string, unknown>>;
}

export interface Harness {
  readonly origins: Origins;
  readonly browser: Browser;
  readonly page: Page;
  readonly sandbox: Frame;
  readonly log: readonly string[];
  readonly boot: ImageBootConfig | undefined;
  /** Import `/host/steps/<module>` in the sandbox document and call its default export. */
  run<T>(module: string, args?: unknown): Promise<T>;
  close(): Promise<void>;
}

export type { RouteHandler };

export function launchArgs(extra: readonly string[] = []): string[] {
  const args = [...extra];
  const forbidden = args.find((arg) => /sharedarraybuffer|cross-?origin-?isolat/iu.test(arg));
  if (forbidden !== undefined) {
    throw new Error(`launch flag ${forbidden} would fake isolation; it must come from headers`);
  }
  return args;
}

/** The starter whose bundle the harness serves with the image unless a test names another. */
export const HARNESS_STARTER = "empty";

/**
 * The project configuration of `HARNESS_STARTER`'s bundle, which karstbox writes for it: a
 * journey's `karst.config.json` override starts from it, so the starter's routing stays.
 */
export async function harnessStarterConfiguration(image: {
  readonly dir: string;
  readonly boot: ImageBootConfig;
}): Promise<Record<string, unknown>> {
  const { dir } = await ensureStarterBundle(image, HARNESS_STARTER);
  return JSON.parse(await readFile(join(dir, "karst.config.json"), "utf8")) as Record<
    string,
    unknown
  >;
}

/** Prefix `web/lib.js` puts on a missing image artifact (`IMAGE_BLOCKED`). */
const IMAGE_BLOCKED = "IMAGE_BLOCKED:";

export async function openHarness(options: HarnessOptions): Promise<Harness> {
  // A failed image acquisition must still yield a `blocked` record, which only a step can write:
  // the harness opens without the image and every `run` rethrows the cause inside `recordStep`.
  let image: Awaited<ReturnType<typeof ensureImage>> | undefined = options.imageOverride;
  let imageBlocked: ImageBlockedError | undefined;
  if (options.image && image === undefined) {
    try {
      image = await ensureImage();
    } catch (error) {
      if (!(error instanceof ImageBlockedError)) throw error;
      imageBlocked = error;
    }
  }
  const starterBundles =
    image === undefined
      ? undefined
      : (options.starterBundles ??
        new Map([[HARNESS_STARTER, (await ensureStarterBundle(image, HARNESS_STARTER)).dir]]));
  const starterNames = [...(starterBundles?.keys() ?? [HARNESS_STARTER])].sort();
  const origins = await startOrigins({
    expected: options.expected,
    originMode: options.originMode ?? (options.karstbox === undefined ? "separate" : "single"),
    embedding: options.embedding ?? options.karstbox === undefined,
    ...(options.connect === undefined ? {} : { connect: options.connect }),
    webRoots: [fileURLToPath(new URL("../web", import.meta.url)), ...(options.webRoots ?? [])],
    ...(image ? { imageDir: image.dir, imageVersion: image.boot.version } : {}),
    ...(starterBundles === undefined ? {} : { starterBundles }),
    ...(options.karstbox === undefined
      ? {}
      : {
          karstbox: (origins: OriginUrls) => ({
            starters: starterNames.map((name) => ({ name, title: name, description: name })),
            defaultStarter: starterNames[0],
            forceStarter: starterNames[0],
            ...options.karstbox!(origins),
            originMode: options.originMode ?? "single",
          }),
        }),
    ...(options.routes === undefined ? {} : { routes: options.routes }),
  });
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let profileDirectory: string | undefined;
  const close = async () => {
    try {
      if (context) await context.close();
      else await browser?.close();
    } finally {
      try {
        await origins.close();
      } finally {
        if (profileDirectory) await rm(profileDirectory, { recursive: true, force: true });
      }
    }
  };
  try {
    const launchOptions = {
      channel: "chrome",
      headless: options.headless ?? true,
      args: launchArgs(options.args),
    };
    // Every harness opens a fresh regular profile, as a visitor's browser is. An Incognito context
    // (`newContext()`, `browser.newPage()`) keeps OPFS in memory: Chrome 149 loses live OPFS files
    // after ten idle minutes (#1009), and refuses OPFS writes with "no space" (`base::File` error -8)
    // when the machine's available memory runs low, as under the concurrent browser lane. A
    // regular profile also lets second tabs share the same origin storage.
    profileDirectory = await mkdtemp(join(tmpdir(), "karst-browser-harness-"));
    context = await chromium.launchPersistentContext(profileDirectory, launchOptions);
    browser = context.browser()!;
    await collectBrowserNodeTrace(context);
    const page: Page = context.pages()[0] ?? (await context.newPage());
    const log: string[] = [];
    page.on("console", (message) => log.push(`[${message.type()}] ${message.text()}`));
    page.on("pageerror", (error) => log.push(`[pageerror] ${error.stack ?? error.message}`));
    // Chrome reports a module that failed anywhere in an `import()` graph under the top URL, so the
    // log names each failed request and error answer itself, from the pages, their Workers and the
    // Service Workers.
    const source = (request: Request) => (request.serviceWorker() ? "service-worker" : "page");
    context.on("requestfailed", (request) =>
      log.push(
        `[requestfailed] ${source(request)} ${request.method()} ${request.url()}: ${request.failure()?.errorText}`,
      ),
    );
    context.on("response", (response) => {
      if (response.status() >= 400)
        log.push(
          `[response ${response.status()}] ${source(response.request())} ${response.request().method()} ${response.url()}${response.fromServiceWorker() ? " (from service worker)" : ""}`,
        );
    });
    let sandbox: Frame;
    if (options.karstbox === undefined) {
      await page.goto(`${origins.app}/`);
      sandbox = await sandboxFrame(page, origins.sandbox);
    } else {
      sandbox = page.mainFrame();
    }
    const karstbox = options.karstbox !== undefined;
    return {
      origins,
      browser,
      page,
      sandbox,
      log,
      boot: image?.boot,
      run: async <T>(module: string, args?: unknown) => {
        if (imageBlocked) throw imageBlocked;
        try {
          if (karstbox) {
            // The karstbox page has no discovery entry; import the step into the current document.
            // A string expression: a function would be compiled by Vitest, which rewrites `import()`.
            return (await page
              .mainFrame()
              .evaluate(
                `import(${JSON.stringify(`${BROWSER_HOST_ROOT}/steps/${module}`)}).then((step) => step.default(${JSON.stringify(args ?? {})}))`,
              )) as T;
          }
          return (await sandbox.evaluate(
            ([name, input]) =>
              (globalThis as unknown as DiscoveryWindow).discovery.run(name, input),
            [module, args] as const,
          )) as T;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message.includes(IMAGE_BLOCKED))
            throw new ImageBlockedError(message, { cause: error });
          throw error;
        }
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Latest snapshot sequence written per traced process, across every harness of this Vitest worker. */
const traceSeq = new Map<string, number>();

/**
 * Under KARST_BROWSER_NODE_TRACE_DIR, writes each runtime process's member trace snapshot
 * (a `KARST_BROWSER_NODE_TRACE=1` image, `src/node/guest/trace.ts`) to `<dir>/<key>.json`. Every
 * document of the context relays the trace channel; the newest snapshot of a process wins.
 */
async function collectBrowserNodeTrace(context: BrowserContext): Promise<void> {
  const dir = process.env.KARST_BROWSER_NODE_TRACE_DIR;
  if (dir === undefined) return;
  await mkdir(dir, { recursive: true });
  const label = process.env.KARST_BROWSER_NODE_TRACE_LABEL ?? "";
  await context.exposeBinding("__karstBrowserNodeTrace", async (_source, text: string) => {
    const { inventory, ...snapshot } = JSON.parse(text) as {
      key: string;
      seq: number;
      inventory?: unknown;
    };
    // Every process of one image offers the same inventory; its first snapshot carries it.
    if (inventory !== undefined)
      await writeFile(join(dir, "inventory.json"), JSON.stringify(inventory));
    if ((traceSeq.get(snapshot.key) ?? 0) >= snapshot.seq) return;
    traceSeq.set(snapshot.key, snapshot.seq);
    await writeFile(join(dir, `${snapshot.key}.json`), JSON.stringify({ label, ...snapshot }));
  });
  await context.addInitScript(() => {
    const relay = (globalThis as unknown as { __karstBrowserNodeTrace(text: string): unknown })
      .__karstBrowserNodeTrace;
    new BroadcastChannel("karst-browser-node-trace").onmessage = (event: MessageEvent) => {
      relay(event.data as string);
    };
  });
}

interface DiscoveryWindow {
  discovery: { run(module: string, args: unknown): Promise<unknown> };
}

async function sandboxFrame(page: Page, sandboxOrigin: string): Promise<Frame> {
  const handle = await page.waitForSelector("iframe#sandbox");
  const frame = await handle.contentFrame();
  if (frame === null || !frame.url().startsWith(sandboxOrigin)) {
    throw new Error(`sandbox iframe did not load ${sandboxOrigin}`);
  }
  await frame.waitForSelector("html[data-discovery-ready=true]", { state: "attached" });
  return frame;
}
