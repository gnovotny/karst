// @vitest-environment node
/**
 * The catalog's ErrorState as an export runs it: stock `solid-js`, `@solidjs/signals` and the
 * release's Router, bundled with the catalog source and run in jsdom. Its Try again refetches a
 * Router query whose read failed, once.
 */
import { build, type Plugin } from "esbuild";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { transformAsync } = require("@babel/core") as {
  transformAsync(source: string, options: object): Promise<{ code?: string | null } | null>;
};
const { JSDOM } = require("jsdom") as {
  JSDOM: new (
    html: string,
    options: object,
  ) => { readonly window: Window & { eval(source: string): unknown } };
};

/** Each package's exports as esbuild aliases, by the browser and import conditions. */
function aliasesOf(directories: Record<string, string>): Record<string, string> {
  const alias: Record<string, string> = { ...directories };
  const target = (entry: unknown): string | undefined => {
    if (typeof entry === "string") return entry;
    if (entry !== null && typeof entry === "object")
      for (const condition of ["browser", "import", "default"]) {
        const found = target((entry as Record<string, unknown>)[condition]);
        if (found !== undefined) return found;
      }
    return undefined;
  };
  for (const [specifier, directory] of Object.entries(directories)) {
    const manifest = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8")) as {
      exports?: Record<string, unknown>;
    };
    for (const [subpath, entry] of Object.entries(manifest.exports ?? {})) {
      if (subpath.includes("*")) continue;
      const found = target(entry);
      if (found !== undefined)
        alias[specifier + (subpath === "." ? "" : subpath.slice(1))] = resolve(directory, found);
    }
  }
  return alias;
}

/** Solid's JSX for the catalog source and the fixture, as the export's build compiles it. */
const solidJsx: Plugin = {
  name: "solid-jsx",
  setup(builder) {
    builder.onLoad(
      { filter: /\/(catalog\/src|karst\/test\/fixtures)\/.*\.[jt]sx$/ },
      async (args) => {
        const out = await transformAsync(readFileSync(args.path, "utf8"), {
          filename: args.path,
          babelrc: false,
          configFile: false,
          plugins: [["@solidjs/babel-plugin", { moduleName: "@solidjs/web", generate: "dom" }]],
          presets: [["@babel/preset-typescript", { isTSX: true, allExtensions: true }]],
        });
        return { contents: out!.code!, loader: "js" };
      },
    );
  },
};

test("stock Solid: ErrorState's Try again refetches a Router query whose read failed", async () => {
  const requireFromSolid = createRequire(resolve(here, "../node_modules/solid-js/package.json"));
  const bundle = await build({
    entryPoints: [resolve(here, "fixtures/error-state-retry.jsx")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    conditions: ["browser"],
    alias: aliasesOf({
      "solid-js": realpathSync(resolve(here, "../node_modules/solid-js")),
      "@solidjs/signals": dirname(requireFromSolid.resolve("@solidjs/signals/package.json")),
      "@solidjs/router": realpathSync(resolve(here, "../node_modules/@solidjs/router")),
      "@solidjs/web": realpathSync(resolve(here, "../../catalog/node_modules/@solidjs/web")),
    }),
    plugins: [solidJsx],
    metafile: true,
    logLevel: "silent",
  });
  // Stock Solid, not the Karst kernel.
  const inputs = Object.keys(bundle.metafile.inputs);
  expect(inputs.some((path) => path.includes("/@solidjs+signals@"))).toBe(true);
  expect(inputs.some((path) => /(^|\/)solid-kernel\/(signals|solid|web)\//u.test(path))).toBe(
    false,
  );
  const dom = new JSDOM('<!doctype html><div id="app"></div>', { runScripts: "outside-only" });
  // Router reads a response through `Response`, which a browser has and jsdom lacks.
  Object.assign(dom.window, { Response, Request, Headers });
  dom.window.eval(bundle.outputFiles[0]!.text);
  const page = dom.window as unknown as {
    readonly errorStateRetry: { answers: boolean; fetches: number; flush(): void };
    readonly document: Document;
  };
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) {
      page.errorStateRetry.flush();
      await new Promise((done) => setTimeout(done, 0));
    }
  };
  await settle();
  const app = page.document.getElementById("app")!;
  expect(app.textContent).toBe("Something went wrong.Try again");
  page.errorStateRetry.answers = true;
  app.querySelector<HTMLButtonElement>("[data-slot=error-state] button")!.click();
  await settle();
  expect(app.textContent).toBe("row k");
  expect(page.errorStateRetry.fetches).toBe(2);
});
