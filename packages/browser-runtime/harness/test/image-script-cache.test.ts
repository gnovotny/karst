// The image Service Worker's script cache, in Chrome: only real Cache Storage shows a response coming
// straight from `match()`, which is what gives it a code cache. The image is a disposable one holding
// only the Service Worker and a page under its scope, so the page's fetches reach it and the page's
// CDP session reports where each answer came from. The page holds the image's files, as a boot page
// does (`publishImageToWorkers`). Each case serves its own origin, so its storage is its own.
// Also, in the same Chrome, the Service Worker's report to the page of an image the site retired.
import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type BrowserContext, type CDPSession, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import type { SandboxConnectOrigins } from "../../src/headers";
import { startOrigins, type Origins } from "../../src/origins";
import { IMAGE_RETIRED_CONFIRM_MS } from "../../web/image-files.js";
import { launchArgs } from "../src/harness";
import { expected113 } from "./expected-headers";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const VERSION = "c".repeat(64);
const NEXT_VERSION = "d".repeat(64);
const PACK = "packs/0.js";
const SCRIPT_CACHE = (version: string) =>
  new RegExp(`^karst-image-scripts-${version}-[0-9a-f]{8}$`);

/** Where Chrome says an answer came from (CDP `Network.Response`). */
interface Answered {
  readonly source: string | undefined;
  readonly cacheName: string | undefined;
}

interface Scene {
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly origins: Origins;
  /** Each answer to `path`, in order. */
  answers(path: string): readonly Answered[];
}

let context: BrowserContext;
let profile: string;
let image: string;
const open: Array<{ close(): Promise<unknown> }> = [];

beforeAll(async () => {
  image = await mkdtemp(join(tmpdir(), "karst-script-cache-image-"));
  await mkdir(join(image, "host"));
  await mkdir(join(image, "node_modules/fzstd/esm"), { recursive: true });
  for (const name of [
    "image-service-worker.js",
    "image-files.js",
    "module-route.js",
    "runtime-image.js",
  ])
    await copyFile(join(PACKAGE_ROOT, "web", name), join(image, "host", name));
  await copyFile(
    join(PACKAGE_ROOT, "../os/src/browser-layout.js"),
    join(image, "host/browser-layout.js"),
  );
  await writeFile(
    join(image, "node_modules/fzstd/esm/index.mjs"),
    "export function decompress() { throw new Error('this test image has no packs'); }\n",
  );
  // A pack the page does not hold, as the Service Worker reads a late group, at a path that looks
  // like a script: only `rawPack` answers it, and it stays out of the cache.
  const directory = Buffer.from(JSON.stringify([{ paths: ["in-pack.js"], offset: 0, size: 2 }]));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(directory.length);
  const pack = Buffer.concat([size, directory, Buffer.from(";\n")]);
  await mkdir(join(image, "packs"));
  await writeFile(join(image, PACK), pack);
  await writeFile(
    join(image, "boot.json"),
    JSON.stringify({
      version: VERSION,
      authority: { profile: "browser-runtime" },
      packs: [
        { path: PACK, encoding: "zstd", size: pack.length, rawSize: pack.length, late: "agent" },
      ],
    }),
  );
  await writeFile(join(image, "host/client.html"), "<!doctype html><title>client</title>\n");
  await writeFile(join(image, "host/plain.js"), "export const value = 'host';\n");
  profile = await mkdtemp(join(tmpdir(), "karst-script-cache-profile-"));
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
  for (const dir of [profile, image]) if (dir) await rm(dir, { recursive: true, force: true });
});

function serve(
  version: string,
  options: { port?: number; connect?: SandboxConnectOrigins; imageDir?: string } = {},
): Promise<Origins> {
  const connect = options.connect ?? {};
  return startOrigins({
    expected: (origins) => expected113(origins, connect),
    connect,
    imageDir: options.imageDir ?? image,
    imageVersion: version,
    ...(options.port === undefined ? {} : { ports: { sandbox: options.port } }),
  });
}

/**
 * Offers `files` to the image Service Worker as the page's image files, replacing any it holds.
 * `globalThis.retired` counts the Service Worker's reports that the site retired this image.
 */
const publish = (page: Page, version: string, files: Record<string, string>) =>
  // A string expression: a function would be compiled by Vitest, which rewrites `import()`.
  page.evaluate(`import("/host/image-workers.js").then(async ({ publishImageToWorkers }) => {
    const encoder = new TextEncoder();
    globalThis.imageFiles = new Map(
      Object.entries(${JSON.stringify(files)}).map(([path, text]) => [path, encoder.encode(text)]),
    );
    globalThis.retired = 0;
    await publishImageToWorkers(
      { version: ${JSON.stringify(version)}, files: globalThis.imageFiles },
      "/host/image/",
      {},
      () => void globalThis.retired++,
    );
  })`);

/** Puts `page` on the image's own page under the Service Worker's scope, holding `files`. */
async function enter(page: Page, origins: Origins, version: string, files: Record<string, string>) {
  await page.goto(`${origins.sandbox}/host/terms.html`);
  await publish(page, version, files);
  await page.goto(`${origins.sandbox}/host/image-v/${version}/host/client.html`);
  await publish(page, version, files);
}

async function scene(files: Record<string, string>, version = VERSION): Promise<Scene> {
  const origins = await serve(version);
  open.push(origins);
  const page = await context.newPage();
  open.push(page);
  const cdp = await context.newCDPSession(page);
  const answered = new Map<string, Answered[]>();
  cdp.on("Network.responseReceived", ({ response }) => {
    const path = new URL(response.url).pathname + new URL(response.url).search;
    const list = answered.get(path) ?? [];
    list.push({
      source: response.serviceWorkerResponseSource,
      cacheName: response.cacheStorageCacheName,
    });
    answered.set(path, list);
  });
  await cdp.send("Network.enable");
  await enter(page, origins, version, files);
  return { page, cdp, origins, answers: (path) => answered.get(path) ?? [] };
}

/** Changes a file the page holds, so an answer with the old text was not read from the page. */
const changeFile = (page: Page, path: string, text: string) =>
  page.evaluate(
    ([path, text]) => {
      (globalThis as unknown as { imageFiles: Map<string, Uint8Array> }).imageFiles.set(
        path!,
        new TextEncoder().encode(text),
      );
    },
    [path, text],
  );

const get = (page: Page, url: string, init?: RequestInit) =>
  page.evaluate(
    async ([url, init]) => {
      const response = await fetch(url as string, init as RequestInit | undefined);
      return {
        status: response.status,
        text: await response.text(),
        type: response.headers.get("content-type"),
        csp: response.headers.get("content-security-policy"),
        coep: response.headers.get("cross-origin-embedder-policy"),
        corp: response.headers.get("cross-origin-resource-policy"),
      };
    },
    [url, init] as const,
  );

const cacheNames = (page: Page) => page.evaluate(() => caches.keys());

/** The URL paths held by each script cache. */
const scriptEntries = (page: Page) =>
  page.evaluate(async () => {
    const entries: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      if (!name.startsWith("karst-image-scripts-")) continue;
      const requests = await (await caches.open(name)).keys();
      entries[name] = requests.map(({ url }) => new URL(url).pathname + new URL(url).search).sort();
    }
    return entries;
  });

/** Stops the Service Worker: its next event starts a new life, with its memory gone. */
async function restartServiceWorker(cdp: CDPSession) {
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
}

it("answers a miss from the image with the write behind it, and a hit straight from Cache Storage", async () => {
  const { page, answers } = await scene({
    "lib/a.js": "export const value = 'one';\n",
    "lib/b.mjs": "export const value = 'module';\n",
  });
  const path = `/host/image-v/${VERSION}/lib/a.js`;

  const miss = await get(page, path);
  expect(miss).toMatchObject({
    status: 200,
    text: "export const value = 'one';\n",
    type: "text/javascript; charset=utf-8",
    coep: "require-corp",
    corp: "cross-origin",
  });
  expect(miss.csp).toContain("default-src 'none'");
  await expect.poll(() => answers(path).length).toBe(1);
  expect(answers(path)[0]!.source).not.toBe("cache-storage");

  await expect.poll(async () => Object.values(await scriptEntries(page)).flat()).toEqual([path]);
  const [name] = Object.keys(await scriptEntries(page));
  expect(name).toMatch(SCRIPT_CACHE(VERSION));

  // The same version's bytes never change: a hit does not ask the page, and carries the stored row.
  await changeFile(page, "lib/a.js", "export const value = 'two';\n");
  expect(await get(page, path)).toEqual(miss);
  await expect.poll(() => answers(path).length).toBe(2);
  expect(answers(path)[1]).toEqual({ source: "cache-storage", cacheName: name });

  // A module import takes the same route, and a query is a URL of its own.
  const module = `/host/image-v/${VERSION}/lib/b.mjs`;
  await get(page, module);
  await expect.poll(async () => (await scriptEntries(page))[name!]).toContain(module);
  expect(await page.evaluate(`import(${JSON.stringify(module)}).then(({ value }) => value)`)).toBe(
    "module",
  );
  await expect.poll(() => answers(module).length).toBe(2);
  expect(answers(module)[1]).toEqual({ source: "cache-storage", cacheName: name });
  await get(page, `${path}?query=1`);
  await expect.poll(async () => (await scriptEntries(page))[name!]).toContain(`${path}?query=1`);

  // A range request is answered whole, as the image route always did, hit or miss.
  expect(await get(page, path, { headers: { range: "bytes=0-1" } })).toEqual(miss);
  const unread = `/host/image-v/${VERSION}/lib/c.js`;
  await changeFile(page, "lib/c.js", "export const value = 'three';\n");
  expect(await get(page, unread, { headers: { range: "bytes=0-1" } })).toMatchObject({
    status: 200,
    text: "export const value = 'three';\n",
  });
}, 120_000);

it("loses only the saving when a write fails over quota", async () => {
  const { page, cdp, origins } = await scene({ "a.js": "export const value = 'one';\n" });
  const path = `/host/image-v/${VERSION}/a.js`;
  await cdp.send("Storage.overrideQuotaForOrigin", { origin: origins.sandbox, quotaSize: 1 });
  expect(
    await page.evaluate(() =>
      caches
        .open("probe")
        .then((cache) => cache.put("/probe.js", new Response("probe")))
        .catch((error: Error) => error.name),
    ),
  ).toBe("QuotaExceededError");
  expect(await get(page, path)).toMatchObject({
    status: 200,
    text: "export const value = 'one';\n",
  });
  // Nothing was kept, so the next request reads the page again.
  await changeFile(page, "a.js", "export const value = 'two';\n");
  await expect
    .poll(async () => {
      const answer = await get(page, path);
      expect(answer.status).toBe(200);
      return answer.text;
    })
    .toBe("export const value = 'two';\n");
  expect(Object.values(await scriptEntries(page)).flat()).toEqual([]);

  // The same request's write succeeds once the quota allows it.
  await cdp.send("Storage.overrideQuotaForOrigin", { origin: origins.sandbox });
  await get(page, path);
  await expect.poll(async () => Object.values(await scriptEntries(page)).flat()).toEqual([path]);
}, 120_000);

it("deletes every other script cache at the first open of a Service Worker's life, and no other cache", async () => {
  const { page, cdp } = await scene({ "a.js": "export const value = 'one';\n" });
  const seed = (name: string) =>
    page.evaluate(async (name) => {
      await (await caches.open(name)).put("/seeded.js", new Response("seeded"));
    }, name);
  await seed("karst-image-scripts-old");
  await seed("somebody-elses-cache");

  const path = `/host/image-v/${VERSION}/a.js`;
  await get(page, path);
  await expect.poll(() => cacheNames(page)).not.toContain("karst-image-scripts-old");
  expect(await cacheNames(page)).toContain("somebody-elses-cache");
  await expect.poll(async () => Object.values(await scriptEntries(page)).flat()).toEqual([path]);

  // A later open in this life, of another image a tab still runs, deletes nothing. The next life's
  // first open, here a hit, does.
  await seed("karst-image-scripts-older");
  const other = `/host/image-v/${NEXT_VERSION}/b.js`;
  await page.evaluate(
    (version) =>
      new Promise<void>((resolve) => {
        const { port1, port2 } = new MessageChannel();
        (globalThis as unknown as { otherImage: MessagePort }).otherImage = port1;
        port1.onmessage = ({ data }: MessageEvent<{ type?: string; id?: number }>) => {
          if (data.type === "ready") resolve();
          else port1.postMessage({ id: data.id, bytes: new TextEncoder().encode(";\n") });
        };
        navigator.serviceWorker.controller!.postMessage({ type: "image-ready", version }, [port2]);
      }),
    NEXT_VERSION,
  );
  expect((await get(page, other)).text).toBe(";\n");
  await expect
    .poll(async () => Object.values(await scriptEntries(page)).flat())
    .toEqual(expect.arrayContaining([path, other]));
  expect(await cacheNames(page)).toContain("karst-image-scripts-older");

  await restartServiceWorker(cdp);
  expect((await get(page, path)).text).toBe("export const value = 'one';\n");
  await expect.poll(() => cacheNames(page)).not.toContain("karst-image-scripts-older");
  expect(await cacheNames(page)).toContain("somebody-elses-cache");
  await expect.poll(async () => Object.values(await scriptEntries(page)).flat()).toEqual([path]);
}, 120_000);

it("misses after a new image version, and deletes the old image's copies", async () => {
  const first = await scene({ "a.js": "export const value = 'old';\n" });
  const port = Number(new URL(first.origins.sandbox).port);
  const { page } = first;
  await get(page, `/host/image-v/${VERSION}/a.js`);
  await expect
    .poll(async () => Object.values(await scriptEntries(page)).flat())
    .toEqual([`/host/image-v/${VERSION}/a.js`]);
  const [oldName] = Object.keys(await scriptEntries(page));

  // The same origin, now serving another image, whose Service Worker replaces the old one.
  await first.origins.close();
  const next = await serve(NEXT_VERSION, { port });
  open.push(next);
  await enter(page, next, NEXT_VERSION, { "a.js": "export const value = 'new';\n" });
  expect((await get(page, `/host/image-v/${NEXT_VERSION}/a.js`)).text).toBe(
    "export const value = 'new';\n",
  );
  await expect.poll(() => cacheNames(page)).not.toContain(oldName);
  await expect
    .poll(async () => Object.values(await scriptEntries(page)).flat())
    .toEqual([`/host/image-v/${NEXT_VERSION}/a.js`]);
  expect(Object.keys(await scriptEntries(page))[0]).toMatch(SCRIPT_CACHE(NEXT_VERSION));
}, 120_000);

// A redeploy serves only the new image, so a tab still running the old one gets 404 for each file
// it fetches late (Helm's agent pack, PGlite); its page then stops the runtime with a refusal to
// reload (`image-retired`, `lifecycle.js`). The redeploy also removed the Service Worker's own
// script, and Chrome stops an idle Service Worker and starts it again for the next request.
// The report waits out a rollout first (`IMAGE_RETIRED_CONFIRM_MS`).
it("tells the page when the site no longer serves the image a request reached", async () => {
  const copy = await mkdtemp(join(tmpdir(), "karst-retired-image-"));
  open.push({ close: () => rm(copy, { recursive: true, force: true }) });
  await cp(image, copy, { recursive: true });
  const origins = await serve(VERSION, { imageDir: copy });
  open.push(origins);
  const page = await context.newPage();
  open.push(page);
  await enter(page, origins, VERSION, {});
  const base = `/host/image-v/${VERSION}`;

  // The next deploy, before the tab fetched any of these: the site holds another image.
  for (const name of ["boot.json", "packs", "host"])
    await rm(join(copy, name), { recursive: true, force: true });
  const cdp = await context.newCDPSession(page);
  open.push({ close: () => cdp.detach() });
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  expect((await get(page, `${base}/${PACK}`)).status).toBe(500);
  expect((await get(page, `${base}/host/plain.js`)).status).toBe(404);
  await expect
    .poll(() => page.evaluate(() => (globalThis as unknown as { retired: number }).retired), {
      timeout: IMAGE_RETIRED_CONFIRM_MS + 15_000,
    })
    .toBe(1);
}, 120_000);

it("misses after the header row changes instead of serving stale headers", async () => {
  const first = await scene({ "a.js": "export const value = 'old';\n" });
  const port = Number(new URL(first.origins.sandbox).port);
  const { page, cdp } = first;
  const path = `/host/image-v/${VERSION}/a.js`;
  const before = await get(page, path);
  await expect.poll(async () => Object.values(await scriptEntries(page)).flat()).toEqual([path]);
  const [oldName] = Object.keys(await scriptEntries(page));

  // The same image on the same origin, with one more origin in its CSP. An https origin would not
  // change the row: connect-src admits every https host and lists only other schemes.
  await first.origins.close();
  const connect = { telemetry: "http://telemetry.example" };
  const next = await serve(VERSION, { port, connect });
  open.push(next);
  await restartServiceWorker(cdp);
  await enter(page, next, VERSION, { "a.js": "export const value = 'new';\n" });
  const after = await get(page, path);
  expect(after.text).toBe("export const value = 'new';\n");
  expect(before.csp).not.toContain("http://telemetry.example");
  expect(after.csp).toContain("http://telemetry.example");
  await expect.poll(() => cacheNames(page)).not.toContain(oldName);
  await expect.poll(async () => Object.values(await scriptEntries(page)).flat()).toEqual([path]);
  const [newName] = Object.keys(await scriptEntries(page));
  expect(newName).toMatch(SCRIPT_CACHE(VERSION));
  expect(newName).not.toBe(oldName);
}, 120_000);

it("keeps every other route out of the cache, and Reset keeps the cache but deletes the guest cache", async () => {
  const { page } = await scene({
    "kept.js": "export const value = 'kept';\n",
    "data.json": "{}",
    "tool.cjs": "module.exports = 1;\n",
    "lib.wasm": "wasm",
  });
  const base = `/host/image-v/${VERSION}`;
  expect((await get(page, `${base}/host/plain.js`)).text).toBe("export const value = 'host';\n");
  expect((await get(page, `${base}/data.json`)).status).toBe(200);
  expect((await get(page, `${base}/tool.cjs`)).status).toBe(200);
  expect((await get(page, `${base}/lib.wasm`)).status).toBe(200);
  expect((await get(page, `${base}/absent.js`)).status).toBe(404);
  expect((await get(page, `${base}/${PACK}`)).status).toBe(200);
  expect((await get(page, `${base}/kept.js`, { method: "POST" })).status).toBe(404);
  expect((await get(page, `/host/image-v/fs/no-such-page/workspace/a.js`)).status).toBe(404);

  await get(page, `${base}/kept.js`);
  expect((await get(page, `${base}/in-pack.js`)).text).toBe(";\n");
  await expect
    .poll(async () => Object.values(await scriptEntries(page)).flat())
    .toEqual([`${base}/in-pack.js`, `${base}/kept.js`]);

  // The preview Service Worker's guest cache goes with the project.
  await page.evaluate(async () => {
    await (await caches.open("karst-preview-guest-0123abcd")).put("/m/a.js", new Response(""));
  });
  await page.evaluate(`import("/host/stores.js").then(({ resetStores }) =>
    resetStores({
      storage: navigator.storage,
      indexedDB,
      locks: navigator.locks,
      caches,
      resetFolders: async () => ({}),
    }))`);
  expect(Object.values(await scriptEntries(page)).flat()).toEqual([
    `${base}/in-pack.js`,
    `${base}/kept.js`,
  ]);
  expect(await cacheNames(page)).not.toContain("karst-preview-guest-0123abcd");
}, 120_000);
