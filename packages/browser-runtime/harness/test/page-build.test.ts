// The launcher page in Chrome during a rollout: the launcher document names one page build, and a
// file of that build answers 404 as a Worker version without the build does. The tab reloads, and
// once its reloads are spent it shows a coded screen instead of staying on `checking`.
// Also, behind a proxy that sends each request to one of two images' sites, the page's preview
// Service Worker is its own image's or none, during the rollout and after it.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import { startOrigins } from "../../src/origins";
import { IMAGE_RELOAD_DELAYS_MS } from "../../web/page-launch.js";
import { launchArgs } from "../src/harness";
import { expected113 } from "./expected-headers";

let context: BrowserContext;
let profile: string;
const open: Array<{ close(): Promise<unknown> }> = [];

beforeAll(async () => {
  profile = await mkdtemp(join(tmpdir(), "karst-page-build-profile-"));
  context = await chromium.launchPersistentContext(profile, {
    channel: "chrome",
    headless: true,
    args: launchArgs(),
  });
}, 120_000);

afterEach(async () => {
  for (const resource of open.splice(0).reverse()) await resource.close();
});

afterAll(async () => {
  await context?.close();
  if (profile) await rm(profile, { recursive: true, force: true });
});

/** A tab on the launcher whose page build answers 404 for `name`; `spent`: its reloads are spent. */
async function launch(name: string, spent: boolean) {
  const origins = await startOrigins({ expected: expected113, karstbox: () => ({}) });
  open.push(origins);
  const page: Page = await context.newPage();
  open.push(page);
  if (spent) {
    await page.addInitScript((count) => {
      sessionStorage.setItem("karst:image-reload", JSON.stringify({ since: Date.now(), count }));
    }, IMAGE_RELOAD_DELAYS_MS.length);
  }
  const missing: string[] = [];
  await page.route(`**/host/b/*/${name}`, (route) => {
    missing.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 404, body: "" });
  });
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  await page.goto(`${origins.sandbox}/projects/one`);
  return { page, missing, warnings };
}

const screen = (page: Page) =>
  page.evaluate(() => ({
    screen: document.documentElement.dataset.pageScreen,
    code: document.getElementById("page-code")?.textContent,
  }));

it.each(["page.js", "lifecycle.js", "config.json"])(
  "reloads when %s of the launcher's page build answers 404",
  async (name) => {
    const { page, missing, warnings } = await launch(name, false);
    await expect
      .poll(() => warnings, { timeout: 30_000 })
      .toContainEqual(expect.stringContaining(`reloading in ${IMAGE_RELOAD_DELAYS_MS[0]} ms`));
    expect(missing[0]).toMatch(new RegExp(`^/host/b/[0-9a-f]{32}/${name.replace(".", "\\.")}$`));
    // The reload asks the launcher document again.
    await page.waitForEvent("framenavigated", { timeout: IMAGE_RELOAD_DELAYS_MS[0]! + 10_000 });
  },
  60_000,
);

it.each(["page.js", "lifecycle.js", "config.json"])(
  "shows page-unavailable once its reloads are spent and %s still answers 404",
  async (name) => {
    const { page } = await launch(name, true);
    await expect
      .poll(() => screen(page), { timeout: 30_000 })
      .toEqual({
        screen: "unconfigured",
        code: expect.stringMatching(
          new RegExp(
            `^KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID: browser runtime page-unavailable \\(.*${name.replace(".", "\\.")}.*\\); reload the page$`,
          ),
        ),
      });
    expect(await page.locator('[data-page-action="reload"]').isVisible()).toBe(true);
  },
  60_000,
);

/**
 * An image's preview Service Worker. `which` answers its image. Image `x` speaks the page's
 * registration protocol; image `y` changed it and never answers a registration.
 */
const previewWorker = (image: string) => `const image = ${JSON.stringify(image)};
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("message", (event) => {
  const port = event.ports[0];
  if (event.data?.type === "which") port?.postMessage(image);
  else if (image === "x" && event.data?.type === "karst-preview:http-register")
    port?.postMessage({ type: "karst-preview:http-ready", serverId: event.data.serverId, worker: image });
});
`;

/** Two images' sites behind one origin; `reach(image)` sends every later request to that site. */
async function rollout() {
  const work = await mkdtemp(join(tmpdir(), "karst-preview-rollout-"));
  open.push({ close: () => rm(work, { recursive: true, force: true }) });
  let target = "";
  const proxy = createServer((request, response) => {
    const upstream = httpRequest(
      `${target}${request.url}`,
      { method: request.method, headers: request.headers },
      (answer) => {
        response.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(response);
      },
    );
    upstream.on("error", (error) => response.destroy(error));
    request.pipe(upstream);
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  open.push({
    close: () =>
      new Promise<void>((done) => {
        proxy.closeAllConnections();
        proxy.close(() => done());
      }),
  });
  const origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const sites = new Map<string, { version: string; sandbox: string }>();
  for (const [image, version] of [
    ["x", "e".repeat(64)],
    ["y", "f".repeat(64)],
  ] as const) {
    const dir = join(work, image);
    await mkdir(join(dir, "host/preview"), { recursive: true });
    await writeFile(join(dir, "host/preview/service-worker.js"), previewWorker(image));
    // Image assembly writes the launcher view's preload list; the launcher document reads it.
    await writeFile(
      join(dir, "host/page-view-preload.json"),
      JSON.stringify({ modules: [], stylesheets: [], font: "/font.woff2" }),
    );
    const origins = await startOrigins({
      expected: expected113,
      imageDir: dir,
      imageVersion: version,
      karstbox: () => ({ imageVersion: version, originMode: "single", previewOrigin: origin }),
    });
    open.push(origins);
    sites.set(image, { version, sandbox: origins.sandbox });
  }
  const reach = (image: string) => void (target = sites.get(image)!.sandbox);
  return { origin, reach, version: (image: string) => sites.get(image)!.version };
}

// A rollout answers one tab's requests from both images' Worker versions. The page registers the
// preview Service Worker as the supervisor does (`createPreview`) and asks the registration's
// active worker which image it is.
it("runs only its own image's preview Service Worker during a rollout and after a redeploy", async () => {
  const site = await rollout();
  const own = site.version("x");
  site.reach("x");
  const page = await context.newPage();
  open.push(page);
  await page.goto(`${site.origin}/host/terms.html`);
  // A string expression: a function would be compiled by Vitest, which rewrites `import()`.
  await page.evaluate(`(async () => {
    const launcher = await (await fetch("/host/index.html")).text();
    const base = /data-page-base="([^"]+)"/u.exec(launcher)[1];
    globalThis.previewModule = await import(base + "preview.js");
    // The local preview host serves only the launcher (connectLocalPreviewHost).
    document.documentElement.dataset.pageScreen = "running";
    globalThis.events = [];
    globalThis.expose = async (serverId) => {
      const preview = globalThis.previewModule.createPreview({
        connectHttp: () => { throw new Error("this test runs no runtime"); },
        imageVersion: ${JSON.stringify(own)},
        imageBase: "/host/image/",
        onEvent: (event) => globalThis.events.push(event.workerScriptUnavailable ? event.type + ":worker-script-unavailable" : event.type),
      });
      preview.observe({ type: "http-serve", port: 3000, host: "127.0.0.1", serverId });
      await preview.registered();
    };
    globalThis.which = async () => {
      const registration = await navigator.serviceWorker.getRegistration("/");
      const worker = registration?.active;
      if (!worker) return null;
      const channel = new MessageChannel();
      const answer = new Promise((resolve) => {
        channel.port1.onmessage = (event) => resolve(event.data);
        setTimeout(() => resolve("silent"), 5000);
      });
      worker.postMessage({ type: "which" }, [channel.port2]);
      return { image: await answer, script: worker.scriptURL };
    };
  })()`);
  const events = () => page.evaluate("globalThis.events");
  const which = () => page.evaluate("globalThis.which()");
  const ownScript = `${site.origin}/host/image/${own}/host/preview/service-worker.js?originMode=single`;

  // The registration reaches the next image's site, which serves no file of this image: it fails
  // as an image file that did not load, which a first start reloads for (`imageFileUnavailable`).
  site.reach("y");
  await page.evaluate("globalThis.expose('one')");
  expect(await which()).toBeNull();
  expect(await events()).toEqual(["preview-error:worker-script-unavailable"]);

  // It reaches this image's site: this image's worker serves the route.
  site.reach("x");
  await page.evaluate("globalThis.expose('two')");
  await expect
    .poll(events, { timeout: 15_000 })
    .toEqual(["preview-error:worker-script-unavailable", "preview-ready"]);
  expect(await which()).toEqual({ image: "x", script: ownScript });

  // The redeploy finished: the site serves only the next image. The tab's worker keeps its image,
  // since its script's URL answers 404 now.
  site.reach("y");
  const update = await page.evaluate(
    "navigator.serviceWorker.getRegistration('/').then((r) => r.update()).then(() => 'updated', (error) => String(error))",
  );
  expect(update).toMatch(/404/u);
  expect(await which()).toEqual({ image: "x", script: ownScript });
}, 60_000);
