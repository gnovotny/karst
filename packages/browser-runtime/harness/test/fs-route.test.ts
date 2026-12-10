// Raw form: the image Service Worker serves a page's browser-node
// filesystem (`NodeVfs`) by URL, `/host/image-v/fs/<page>/<absolute path>`. In Chrome, a module Worker
// under its scope natively imports files written into the filesystem, with relative static imports
// between them and a cycle; a file rewritten after its first import is served fresh at a new URL;
// a missing path or a directory is 404; each page reads its own filesystem; and the route still
// answers after the browser stopped the idle Service Worker. The image is a disposable one holding
// only the Service Worker, the test Worker and browser-node (copied from the prepared image); the
// page uses the real `publishImageToWorkers`.
//
// Module form: `/host/image-v/fs/<page>/<thread>/<kind>/<absolute path>` reaches the
// native loader of that thread's NodeGuest (`createModuleThread`, `ctl.lower`), and the raw form
// keeps working beside it.
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { builtinShim } from "../../src/node/guest/module/lower.js";
import { NODE_BUILTIN_EXPORTS } from "../../src/node/guest/builtins/builtin-exports.js";
import { NODE_BUILTIN_MODULES } from "../../src/node/guest/builtins/builtin-modules.js";
import { BROWSER_NODE_OUTPUTS, BROWSER_NODE_IMAGE_ROOT } from "../../src/browser-node-image.js";
import { headerTable } from "../../src/headers.js";
import { ensureImage, type ImageBootConfig } from "../../src/image.js";
import { BUILTIN_SHIMS, THREAD_KEY } from "../../web/image-files.js";
import { openHarness, type Harness } from "../src/harness.js";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const VERSION = "e".repeat(64);

/** Imports or fetches the URL each message names and answers with what it got. */
const WORKER = `self.onmessage = async ({ data }) => {
  try {
    if (data.import !== undefined) {
      const module = await import(data.import);
      self.postMessage({ ok: true, value: module.value });
    } else {
      const response = await fetch(data.fetch);
      self.postMessage({ ok: true, status: response.status, type: response.headers.get("content-type"), text: await response.text() });
    }
  } catch (error) {
    self.postMessage({ ok: false, error: String(error) });
  }
};
`;

interface Answer {
  readonly ok: boolean;
  readonly value?: string;
  readonly status?: number;
  readonly type?: string | null;
  readonly text?: string;
  readonly error?: string;
}

/** A generation directory: an entry with a relative static import two levels deep and an import cycle. */
function generation(dir: string, label: string, base: string): Record<string, string> {
  return {
    [`${dir}/main.js`]:
      `import { shared } from "./lib/b.js";\nimport { cycle } from "./cycle-a.js";\n` +
      `export const value = \`${label} \${shared} \${cycle()}\`;\n`,
    [`${dir}/lib/b.js`]: `import { base } from "../shared.js";\nexport const shared = "b+" + base;\n`,
    [`${dir}/shared.js`]: `export const base = "${base}";\nexport const value = base;\n`,
    [`${dir}/cycle-a.js`]: `import { b } from "./cycle-b.js";\nexport const a = "A";\nexport function cycle() { return a + b(); }\n`,
    [`${dir}/cycle-b.js`]: `import { a } from "./cycle-a.js";\nexport function b() { return "B" + a; }\n`,
  };
}

/**
 * The image's builtin shims (one per builtin), as the prepared image has them, by image path: the page holds them
 * as a boot page holds its image's ready files, and the image Service Worker serves them from it.
 */
const SHIMS: Record<string, string> = Object.fromEntries(
  NODE_BUILTIN_MODULES.map((id) => [
    `${BUILTIN_SHIMS}${id.replace(/^node:/u, "")}.js`,
    builtinShim(id, NODE_BUILTIN_EXPORTS[id]!),
  ]),
);

async function miniImage(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "browser-fs-route-image-"));
  await mkdir(join(dir, "host"));
  await mkdir(join(dir, "node_modules/fzstd/esm"), { recursive: true });
  await writeFile(join(dir, "boot.json"), JSON.stringify({ version: VERSION }));
  for (const name of [
    "image-service-worker.js",
    "image-files.js",
    "module-route.js",
    "runtime-image.js",
  ]) {
    await copyFile(join(PACKAGE_ROOT, "web", name), join(dir, "host", name));
  }
  await copyFile(
    join(PACKAGE_ROOT, "../os/src/browser-layout.js"),
    join(dir, "host/browser-layout.js"),
  );
  await writeFile(
    join(dir, "node_modules/fzstd/esm/index.mjs"),
    "export function decompress() { throw new Error('this test image has no packs'); }\n",
  );
  await writeFile(join(dir, "host/fs-route-worker.js"), WORKER);
  // browser-node as the prepared image ships it, built from this checkout.
  const prepared = await ensureImage();
  await mkdir(join(dir, BROWSER_NODE_IMAGE_ROOT));
  for (const name of BROWSER_NODE_OUTPUTS) {
    await copyFile(
      join(prepared.dir, BROWSER_NODE_IMAGE_ROOT, name),
      join(dir, BROWSER_NODE_IMAGE_ROOT, name),
    );
  }
  return dir;
}

/** `NodeVfs` from browser-node's source, for the page. */
async function vfsBundle(dir: string): Promise<void> {
  await build({
    stdin: {
      contents: 'export { NodeVfs, createMemoryProvider } from "./src/node/host/vfs/index.ts";',
      resolveDir: PACKAGE_ROOT,
      loader: "ts",
    },
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    outfile: join(dir, "fs-route-vfs.js"),
    logLevel: "silent",
  });
}

async function openPage(page: Page, sandbox: string): Promise<string> {
  await page.goto(`${sandbox}/host/terms.html`);
  return (await page.evaluate(
    `import('/host/fs-route-page.js').then((page) => page.open(${JSON.stringify({ imageVersion: VERSION })}))`,
  )) as string;
}

const write = (page: Page, files: Record<string, string>) =>
  page.evaluate((files) => (globalThis as unknown as FsRouteWindow).fsRoute.write(files), files);
const importPath = (page: Page, path: string, search = "") =>
  page.evaluate(
    ([path, search]) => (globalThis as unknown as FsRouteWindow).fsRoute.import(path!, search),
    [path, search],
  );
const fetchPath = (page: Page, path: string, search = "") =>
  page.evaluate(
    ([path, search]) => (globalThis as unknown as FsRouteWindow).fsRoute.fetch(path!, search),
    [path, search],
  );

interface FsRouteWindow {
  fsRoute: {
    write(files: Record<string, string>): Promise<void>;
    import(path: string, search?: string): Promise<Answer>;
    fetch(path: string, search?: string): Promise<Answer>;
  };
}

interface FsThreadsWindow {
  fsThreads: {
    fsBase: string;
    write(files: Record<string, string>): Promise<void>;
    start(
      name: string,
      program?: string,
    ): Promise<{ thread: string; moduleBase: string; builtinBase: string }>;
    import(name: string, kind: string, path: string, search?: string): Promise<Answer>;
    fetch(name: string, kind: string, path: string, search?: string): Promise<Answer>;
    fetchThread(thread: string, kind: string, path: string, search?: string): Promise<Answer>;
    fetchRaw(path: string): Promise<Answer>;
    endWhilePending(
      name: string,
      kind: string,
      path: string,
      afterMs: number,
    ): Promise<Answer & { ms: number }>;
  };
}

/**
 * A thread's program: imports through its native loader, which hands out its own route URLs, and a
 * builtin through the image's shim, which takes it from the same loader.
 */
const PROGRAM =
  'import { value } from "./app/lib.mjs";\nimport data from "./app/data.json" with { type: "json" };\n' +
  'import { posix } from "node:path";\n' +
  "if (value !== 'lib' || data.a !== 1 || posix.join('a', 'b') !== 'a/b') throw new Error('wrong modules');\n";
const APP = {
  "/workspace/app/lib.mjs": "export const value = 'lib';\n",
  "/workspace/app/data.json": '{"a":1}',
};

describe("browser-node filesystem route of the image Service Worker", () => {
  let image: string;
  let served: string;
  let bundle: string;
  let harness: Harness;

  beforeAll(async () => {
    image = await miniImage();
    served = await mkdtemp(join(tmpdir(), "browser-fs-route-web-"));
    bundle = await mkdtemp(join(tmpdir(), "browser-fs-route-bundle-"));
    await vfsBundle(served);
    harness = await openHarness({
      originMode: "separate",
      embedding: false,
      starterBundles: new Map([["empty", bundle]]),
      imageOverride: { dir: image, boot: { version: VERSION } as unknown as ImageBootConfig },
      expected: (origins) => headerTable(origins, {}, "separate"),
      webRoots: [fileURLToPath(new URL("../runtime", import.meta.url)), served],
      karstbox: () => ({ imageVersion: VERSION }),
    });
  }, 600_000);

  afterAll(async () => {
    await harness?.close();
    for (const dir of [image, served, bundle])
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  });

  it("relays a module-form request to the thread's NodeGuest, beside the raw form", async () => {
    const page = await harness.page.context().newPage();
    try {
      await page.goto(`${harness.origins.sandbox}/host/terms.html`);
      const fsBase = (await page.evaluate(
        `import('/host/fs-route-page.js').then((page) => page.openThreads(${JSON.stringify({ imageVersion: VERSION, imageFiles: SHIMS })}))`,
      )) as string;
      const call = <R = Answer>(method: keyof FsThreadsWindow["fsThreads"], ...args: unknown[]) =>
        page.evaluate(
          ([method, args]) =>
            (
              globalThis as unknown as Record<
                string,
                Record<string, (...args: unknown[]) => unknown>
              >
            ).fsThreads![method as string]!(...(args as unknown[])),
          [method, args] as const,
        ) as Promise<R>;
      type Route = Awaited<ReturnType<FsThreadsWindow["fsThreads"]["start"]>>;

      // Each thread's native loader imports its program through its own route: running it is the relay working.
      await call("write", APP);
      const a = await call<Route>("start", "a", PROGRAM);
      const b = await call<Route>("start", "b", PROGRAM);
      for (const route of [a, b]) {
        expect(route.thread).toMatch(THREAD_KEY);
        expect(route.moduleBase).toBe(new URL(fsBase, harness.origins.sandbox).href);
        expect(route.builtinBase).toBe(
          `${harness.origins.sandbox}/host/image-v/${VERSION}/browser/layer/builtin/`,
        );
      }
      expect(a.thread).not.toBe(b.thread);

      // Another Worker fetching a URL thread `a` handed out gets `a`'s lowered module and JSON.
      expect(
        await call("fetch", "a", "esm", "/workspace/app/lib.mjs"),
        harness.log.join("\n"),
      ).toMatchObject({
        ok: true,
        status: 200,
        type: "text/javascript; charset=utf-8",
        text: "export const value = 'lib';\n\n//# sourceURL=file:///workspace/app/lib.mjs\n",
      });
      expect(await call("fetch", "a", "json", "/workspace/app/data.json")).toMatchObject({
        ok: true,
        status: 200,
        type: "application/json",
        text: '{"a":1}',
      });

      // The raw form still reads the filesystem.
      await call("write", { "/workspace/raw.js": "export const value = 'raw';\n" });
      expect(await call("fetchRaw", "/workspace/raw.js")).toMatchObject({
        ok: true,
        status: 200,
        text: "export const value = 'raw';\n",
      });

      // A module request that gets no module gets a module throwing the coded error: an unknown
      // thread, or a URL its thread never handed out. A JSON request cannot take one: 404 or 500.
      const thrower = (code: string) =>
        expect.objectContaining({
          ok: true,
          status: 200,
          type: "text/javascript; charset=utf-8",
          text: expect.stringMatching(
            new RegExp(
              `^const error = new Error\\(.*\\);\\nerror\\.code = "${code}";\\nthrow error;\\n$`,
              "su",
            ),
          ),
        });
      expect(
        await call("fetchThread", `~${"0".repeat(32)}`, "esm", "/workspace/app/lib.mjs"),
      ).toEqual(thrower("ERR_BROWSER_NODE_MODULE_THREAD"));
      expect(
        await call("fetchThread", `~${"0".repeat(32)}`, "json", "/workspace/app/data.json"),
      ).toMatchObject({ ok: true, status: 404 });
      expect(await call("fetch", "b", "esm", "/workspace/app/lib.mjs", "?q=1")).toEqual(
        thrower("ERR_BROWSER_NODE_LOWER_UNKNOWN"),
      );
      const unknownJson = await call("fetch", "b", "json", "/workspace/app/data.json", "?q=1");
      expect(unknownJson).toMatchObject({ ok: true, status: 500 });
      expect(unknownJson.text).toContain("ERR_BROWSER_NODE_LOWER_UNKNOWN");

      // A request pending when its Worker ends fails then, not at the 30 s bound; the thread is then unknown.
      // The program never returns, so its Worker never answers.
      await call("start", "busy", "for (;;);\n", true);
      const ended = await call<Answer & { ms: number }>(
        "endWhilePending",
        "busy",
        "esm",
        "/workspace/app/lib.mjs",
        500,
      );
      expect(ended).toMatchObject({ ok: true, status: 200 });
      expect(ended.text).toContain("Worker terminated");
      expect(ended.ms).toBeLessThan(10_000);
      expect(await call("fetch", "busy", "esm", "/workspace/app/lib.mjs")).toEqual(
        thrower("ERR_BROWSER_NODE_MODULE_THREAD"),
      );
      expect(await call("fetch", "b", "esm", "/workspace/app/lib.mjs")).toMatchObject({
        ok: true,
        status: 200,
      });
    } finally {
      await page.close();
    }
  }, 600_000);

  it("serves filesystem files to a module Worker's native imports, fresh at each new URL", async () => {
    const { page } = harness;
    {
      const fsBase = await openPage(page, harness.origins.sandbox);
      expect(fsBase).toMatch(/^\/host\/image-v\/fs\/[^/]+\/$/u);
      await write(page, {
        ...generation("/workspace/gen-1", "gen1", "one"),
        "/workspace/data.json": '{"a":1}',
        "/workspace/tool.cjs": "module.exports = 1;\n",
      });

      // Relative static imports, one through `..`, and a cycle, all resolved by the browser.
      expect(await importPath(page, "/workspace/gen-1/main.js"), harness.log.join("\n")).toEqual({
        ok: true,
        value: "gen1 b+one ABA",
      });

      // Content types; a missing path and a directory are 404.
      expect(await fetchPath(page, "/workspace/gen-1/shared.js")).toMatchObject({
        ok: true,
        status: 200,
        type: "text/javascript; charset=utf-8",
        text: 'export const base = "one";\nexport const value = base;\n',
      });
      expect(await fetchPath(page, "/workspace/tool.cjs")).toMatchObject({
        status: 200,
        type: "text/javascript; charset=utf-8",
      });
      expect(await fetchPath(page, "/workspace/data.json")).toMatchObject({
        status: 200,
        type: "application/json",
        text: '{"a":1}',
      });
      expect(await fetchPath(page, "/workspace/absent.js")).toMatchObject({
        ok: true,
        status: 404,
      });
      expect(await fetchPath(page, "/workspace/gen-1")).toMatchObject({ ok: true, status: 404 });
      expect(await importPath(page, "/workspace/absent.js")).toMatchObject({ ok: false });

      // A rewrite is served at once: nothing between the filesystem and the Worker caches it.
      await write(page, {
        "/workspace/gen-1/shared.js": 'export const base = "two";\nexport const value = base;\n',
      });
      expect(await fetchPath(page, "/workspace/gen-1/shared.js")).toMatchObject({
        status: 200,
        text: expect.stringContaining('"two"'),
      });
      expect(await importPath(page, "/workspace/gen-1/shared.js", "?v=2")).toEqual({
        ok: true,
        value: "two",
      });
      // The Worker's module map keeps every URL it loaded: the same URL, and a new entry URL whose
      // relative imports reach the old ones, still run the first bytes. New code needs new paths.
      expect(await importPath(page, "/workspace/gen-1/main.js")).toEqual({
        ok: true,
        value: "gen1 b+one ABA",
      });
      expect(await importPath(page, "/workspace/gen-1/main.js", "?v=2")).toEqual({
        ok: true,
        value: "gen1 b+one ABA",
      });
      await write(page, generation("/workspace/gen-2", "gen2", "two"));
      expect(await importPath(page, "/workspace/gen-2/main.js")).toEqual({
        ok: true,
        value: "gen2 b+two ABA",
      });

      // The Service Worker holds nothing of the page between requests, so the route survives the
      // browser stopping it while idle.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("ServiceWorker.enable");
      await cdp.send("ServiceWorker.stopAllWorkers");
      await write(page, generation("/workspace/gen-3", "gen3", "three"));
      expect(await importPath(page, "/workspace/gen-3/main.js")).toEqual({
        ok: true,
        value: "gen3 b+three ABA",
      });

      // A second tab's Workers read the second tab's filesystem, and the first tab's still read its own.
      const second = await page.context().newPage();
      try {
        const secondBase = await openPage(second, harness.origins.sandbox);
        expect(secondBase).not.toBe(fsBase);
        await write(second, generation("/workspace/gen-1", "tab2", "tab2"));
        expect(await importPath(second, "/workspace/gen-1/main.js")).toEqual({
          ok: true,
          value: "tab2 b+tab2 ABA",
        });
        expect(await importPath(page, "/workspace/gen-1/shared.js", "?v=3")).toEqual({
          ok: true,
          value: "two",
        });
      } finally {
        await second.close();
      }
    }
  }, 600_000);
});
