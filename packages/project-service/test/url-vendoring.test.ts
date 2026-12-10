/**
 * Vendoring of URL imports from a loopback HTTP fixture: the
 * module graph, its rewritten imports, the vendor lock and the dependency state that reads it.
 * The fixture server starts once per file and answers in milliseconds (default lane).
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";

import { DependencyRefusal } from "@karst/dependencies/diagnostics";
import { diskFileStore } from "@karst/dependencies/files-node";
import { EMPTY_VENDOR_LOCK, parseVendorLock } from "@karst/dependencies/vendor";
import { readProjectDependencies } from "../src/project-dependencies.js";
import { vendorUrlImports } from "../src/url-vendoring.js";
import {
  startUrlModuleServer,
  URL_IMPORT_ROUTES,
  type UrlModuleServer,
} from "./url-import-fixture.js";

const RELEASE = new Set(["solid-js", "@solidjs/web", "@solidjs/router", "karst"]);
const sha384 = (text: string) => `sha384-${createHash("sha384").update(text).digest("base64")}`;

let server: UrlModuleServer;
let root: string;
beforeAll(async () => {
  server = await startUrlModuleServer(URL_IMPORT_ROUTES);
});
afterAll(async () => {
  await server.close();
});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-url-vendoring-"));
  server.requests.clear();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const vendored = (path: string) =>
  readFile(join(root, ".karst", "vendor", ...path.split("/")), "utf8");
const lockOnDisk = async () =>
  parseVendorLock(new Uint8Array(await readFile(join(root, ".karst/vendor/lock.json"))));

describe("vendoring a URL import", () => {
  test("stores the module and every module it imports, rewritten to vendored paths and release names", async () => {
    const url = `${server.origin}/lib/a.js`;
    const host = `127.0.0.1_${new URL(server.origin).port}`;
    const result = await vendorUrlImports({
      root,
      urls: [url],
      lock: EMPTY_VENDOR_LOCK,
      releasePackageNames: RELEASE,
    });
    expect([...result.lock.modules.keys()]).toEqual(
      [url, `${server.origin}/lib/b.js`, `${server.origin}/lib/c.js`].sort(),
    );
    const a = await vendored(`${host}/lib/a.js`);
    // The relative and root-relative imports name vendored files; Solid on the CDN is the release's copy.
    expect(a).toContain('import { b } from "./b.js";');
    expect(a).toContain('import { createSignal } from "solid-js";');
    expect(a).toContain('import("./c.js")');
    expect(server.requests.has("/es2022/solid-js.mjs")).toBe(false);
    const row = result.lock.modules.get(url)!;
    expect(row).toEqual({
      path: `${host}/lib/a.js`,
      integrity: sha384(URL_IMPORT_ROUTES["/lib/a.js"]!.body),
      file: sha384(a),
    });
    expect(await lockOnDisk()).toEqual(result.lock);
    // No `X-TypeScript-Types`, so the authored URL is typed `any` with a warning.
    expect(result.warnings).toEqual([
      {
        code: "KST_URL_IMPORT_UNTYPED",
        fault: "user",
        params: { url },
        repair: { id: "accept-untyped-url-import", params: { url } },
      },
    ]);
  });

  test("fetches the declarations X-TypeScript-Types names and their imports", async () => {
    const url = `${server.origin}/typed/mod.js`;
    const host = `127.0.0.1_${new URL(server.origin).port}`;
    const result = await vendorUrlImports({
      root,
      urls: [url],
      lock: EMPTY_VENDOR_LOCK,
      releasePackageNames: RELEASE,
    });
    expect(result.warnings).toEqual([]);
    expect(result.lock.modules.get(url)?.types).toBe(`${host}/typed/mod.d.ts`);
    expect(result.lock.modules.get(`${server.origin}/typed/shape`)?.path).toBe(
      `${host}/typed/shape.d.ts`,
    );
    // A declaration file imports another by its `.js` name, and the release's own Solid types.
    const declarations = await vendored(`${host}/typed/mod.d.ts`);
    expect(declarations).toContain('export type { Shape } from "./shape.js";');
    expect(declarations).toContain('import type { JSX } from "solid-js/types/jsx.d.ts";');
    expect(server.requests.has("/solid-js@1.9/types/jsx.d.ts")).toBe(false);
  });

  test("fetches only the URLs the lock lacks", async () => {
    const first = await vendorUrlImports({
      root,
      urls: [`${server.origin}/lib/a.js`],
      lock: EMPTY_VENDOR_LOCK,
      releasePackageNames: RELEASE,
    });
    server.requests.clear();
    const again = await vendorUrlImports({
      root,
      urls: [`${server.origin}/lib/a.js`],
      lock: first.lock,
      releasePackageNames: RELEASE,
    });
    expect(server.requests.size).toBe(0);
    expect(again.lock).toBe(first.lock);
    // A new root that imports a vendored module reuses its file.
    await vendorUrlImports({
      root,
      urls: [`${server.origin}/lib/b.js`, `${server.origin}/typed/mod.js`],
      lock: first.lock,
      releasePackageNames: RELEASE,
    });
    expect([...server.requests.keys()].sort()).toEqual([
      "/typed/mod.d.ts",
      "/typed/mod.js",
      "/typed/shape",
    ]);
  });

  test("a module that cannot be fetched refuses with KST_URL_VENDORING_FAILED and writes nothing", async () => {
    const url = `${server.origin}/broken/root.js`;
    let refusal: unknown;
    try {
      await vendorUrlImports({
        root,
        urls: [url],
        lock: EMPTY_VENDOR_LOCK,
        releasePackageNames: RELEASE,
      });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(DependencyRefusal);
    expect((refusal as DependencyRefusal).diagnostic).toEqual({
      code: "KST_URL_VENDORING_FAILED",
      fault: "user",
      params: {
        url: `${server.origin}/broken/gone.js`,
        importedBy: url,
        reason: "status",
        status: 404,
      },
      repair: {
        id: "fix-url-import",
        params: { url: `${server.origin}/broken/gone.js`, reason: "status" },
      },
    });
    expect(existsSync(join(root, ".karst", "vendor"))).toBe(false);
  });
});

describe("the bounds of a vendored graph", () => {
  const fail = async (run: Promise<unknown>) => {
    let refusal: unknown;
    try {
      await run;
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(DependencyRefusal);
    expect(existsSync(join(root, ".karst", "vendor"))).toBe(false);
    return (refusal as DependencyRefusal).diagnostic.params;
  };

  test("a content-length over the per-file bound refuses before the body is read", async () => {
    let read = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          read = true;
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const fetch = async () =>
      new Response(body, { headers: { "content-length": String(64 * 1024 * 1024) } });
    expect(
      await fail(
        vendorUrlImports({
          root,
          urls: ["https://mods.test/big.js"],
          lock: EMPTY_VENDOR_LOCK,
          releasePackageNames: RELEASE,
          fetch,
        }),
      ),
    ).toMatchObject({ url: "https://mods.test/big.js", reason: "too-large" });
    expect(read).toBe(false);
  });

  test("a graph past the dependency file count refuses before fetching", async () => {
    const hash = `sha384-${"a".repeat(64)}`;
    const lock = {
      modules: new Map(
        Array.from(
          { length: 1023 },
          (_, index) =>
            [
              `https://mods.test/${String(index)}.js`,
              { path: `mods.test/${String(index)}.js`, integrity: hash, file: hash },
            ] as const,
        ),
      ),
    };
    server.requests.clear();
    expect(
      await fail(
        vendorUrlImports({
          root,
          urls: [`${server.origin}/lib/b.js`],
          lock,
          releasePackageNames: RELEASE,
        }),
      ),
    ).toMatchObject({ reason: "too-many-files" });
    expect(server.requests.size).toBe(0);
  });
});

describe("the dependency state of vendored files", () => {
  test("reads the vendor lock and refuses a vendored file that is missing or differs from it", async () => {
    const url = `${server.origin}/lib/a.js`;
    const { lock } = await vendorUrlImports({
      root,
      urls: [url],
      lock: EMPTY_VENDOR_LOCK,
      releasePackageNames: RELEASE,
    });
    const read = () => readProjectDependencies({ files: diskFileStore(), root, release: null });
    const dependencies = await read();
    expect(dependencies.vendor).toEqual(lock);
    const path = `.karst/vendor/${lock.modules.get(url)!.path}`;
    await writeFile(join(root, ...path.split("/")), "export const greet = 1;\n");
    await expect(read()).rejects.toMatchObject({
      diagnostic: {
        code: "KST_VENDORED_FILE_MISMATCH",
        params: { url, path, reason: "changed" },
        repair: { id: "restore-vendored-file", params: { url, path } },
      },
    });
    await rm(join(root, ...path.split("/")));
    await expect(read()).rejects.toMatchObject({
      diagnostic: { code: "KST_VENDORED_FILE_MISMATCH", params: { reason: "missing" } },
    });
  });
});
