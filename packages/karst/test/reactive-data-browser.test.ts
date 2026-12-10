import { build } from "esbuild";
import { dirname, resolve } from "node:path";
import { realpathSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("stock Solid in Chrome settles disjoint native predictions independently", async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const requireFromClient = createRequire(resolve(here, "../../client-compiler/package.json"));
  const requireFromSolid = createRequire(resolve(here, "../node_modules/solid-js/package.json"));
  const directories: Record<string, string> = {
    "solid-js": realpathSync(resolve(here, "../node_modules/solid-js")),
    "@solidjs/signals": dirname(requireFromSolid.resolve("@solidjs/signals/package.json")),
    "@solidjs/router": realpathSync(
      resolve(here, "../../client-compiler/node_modules/@solidjs/router"),
    ),
    "@solidjs/web": realpathSync(resolve(here, "../../client-compiler/node_modules/@solidjs/web")),
  };
  const alias: Record<string, string> = { ...directories };
  const exportTarget = (entry: unknown): string | undefined => {
    if (typeof entry === "string") return entry;
    if (entry !== null && typeof entry === "object") {
      const choices = entry as Record<string, unknown>;
      for (const condition of ["browser", "development", "import", "default"]) {
        const target = exportTarget(choices[condition]);
        if (target !== undefined) return target;
      }
    }
    return undefined;
  };
  for (const [specifier, directory] of Object.entries(directories)) {
    const manifest = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8")) as {
      exports?: Record<string, unknown>;
    };
    for (const [subpath, entry] of Object.entries(manifest.exports ?? {})) {
      if (subpath.includes("*")) continue;
      const target = exportTarget(entry);
      if (target !== undefined)
        alias[specifier + (subpath === "." ? "" : subpath.slice(1))] = resolve(directory, target);
    }
  }
  const bundle = await build({
    entryPoints: [resolve(here, "fixtures/reactive-data-browser.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    conditions: ["browser", "development"],
    alias,
    metafile: true,
  });
  expect(
    Object.keys(bundle.metafile.inputs).some((path) =>
      /packages\/(client-executor|client-runtime|app-host|authoring)\//u.test(path),
    ),
  ).toBe(false);
  const { chromium } = requireFromClient("playwright") as { chromium: any };
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-sandbox"],
  });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(String(error)));
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
    await page.waitForFunction(
      () => (window as any).reactiveDataProbe?.snapshot().rows.length === 2,
      null,
      { timeout: 3000 },
    );
    await page.evaluate(() => (window as any).reactiveDataProbe.submit(1, "A"));
    await page.waitForFunction(
      () => (window as any).reactiveDataProbe.snapshot().pending.length === 1,
    );
    await page.evaluate(() => (window as any).reactiveDataProbe.submit(2, "B"));
    await page.waitForFunction(
      () => (window as any).reactiveDataProbe.snapshot().requests === 2,
      null,
      { timeout: 3000 },
    );
    expect(
      await page.evaluate(() =>
        (window as any).reactiveDataProbe.snapshot().rows.map((row: any) => row.title),
      ),
    ).toEqual(["A", "B"]);
    await page.evaluate(() => (window as any).reactiveDataProbe.reject(1));
    await page.waitForFunction(
      () => {
        const state = (window as any).reactiveDataProbe.snapshot();
        return state.pending.length === 1 && state.rows[1].title === "Two";
      },
      null,
      { timeout: 3000 },
    );
    const state = await page.evaluate(() => (window as any).reactiveDataProbe.snapshot());
    expect(state.rows).toEqual(state.second);
    expect(state.rows.map((row: { title: string }) => row.title)).toEqual(["A", "Two"]);
    await page.evaluate(() => (window as any).reactiveDataProbe.reject(0));
    await page.waitForFunction(
      () => (window as any).reactiveDataProbe.snapshot().pending.length === 0,
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20_000);
