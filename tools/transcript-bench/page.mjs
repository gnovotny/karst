// The transcript bench page (`index.html`, `main.tsx`) built for production and served: shared by
// `run.mjs` and the browser lane's `packages/chat/test/transcript-window-browser.test.ts`.
// Solid's dev and observe tokens are off, as in an application build.
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");

// Vite and the Solid plugin come from the Storybook workbench; Playwright from the browser runtime.
const fromStorybook = createRequire(join(REPO, "tools/storybook/package.json"));
export const { chromium } = createRequire(join(REPO, "packages/browser-runtime/package.json"))(
  "playwright",
);

/** Builds the page into `out`; `minify: false` keeps names, for a profile or a stack. */
export async function buildPage({ out, minify = true }) {
  const { build } = fromStorybook("vite");
  const solidPlugin = fromStorybook("@solidjs/vite-plugin");
  const solid = solidPlugin.default ?? solidPlugin;
  // `solid-js` and `@solidjs/signals` are the fork's source (vitest.shared.ts `solidForkTestAliases`).
  const kernel = join(REPO, "packages/solid-kernel");
  const kernelExports = JSON.parse(readFileSync(join(kernel, "package.json"), "utf8")).exports;
  const alias = [
    { find: /^@solidjs\/signals$/u, replacement: join(kernel, kernelExports["./signals"]) },
    {
      find: /^@solidjs\/signals\/attribution$/u,
      replacement: join(kernel, "signals/src/attribution.ts"),
    },
    ...Object.entries(kernelExports).map(([subpath, target]) => ({
      find: new RegExp(`^solid-js${subpath.slice(1).replaceAll("/", "\\/")}$`, "u"),
      replacement: join(kernel, target),
    })),
  ];
  const chatSource = join(REPO, "packages/chat/src/transcript.tsx");
  // Vite and the Solid plugin read `NODE_ENV`; vitest sets `test`, which builds Solid's dev
  // transforms against the production runtime.
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await build({
      root: HERE,
      configFile: false,
      logLevel: "error",
      plugins: [
        {
          // The fork's production build replaces these tokens; the bench measures that build.
          name: "solid-production-tokens",
          enforce: "pre",
          transform(code, id) {
            if (!/solid-kernel[\\/]solid[\\/]src[\\/]/u.test(id)) return null;
            return code
              .replaceAll('"_SOLID_DEV_"', "false")
              .replaceAll('"_SOLID_OBSERVE_"', "false");
          },
        },
        {
          // The bench page has no manifest of its own: it resolves packages as the chat source does.
          name: "resolve-from-chat",
          enforce: "pre",
          resolveId(source, importer) {
            if (importer === undefined || !importer.startsWith(HERE)) return null;
            if (source.startsWith(".") || source.startsWith("/")) return null;
            return this.resolve(source, chatSource, { skipSelf: true });
          },
        },
        solid({ refresh: false, performanceTracks: false }),
      ],
      define: {
        __DEV__: "false",
        __OBSERVE__: "false",
        __TEST__: "false",
        "process.env.NODE_ENV": '"production"',
      },
      resolve: { alias, dedupe: ["solid-js", "@solidjs/web"] },
      build: { outDir: out, emptyOutDir: true, minify, target: "es2022" },
    });
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
}

const TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" };

/** Serves `out` on a free local port. */
export async function servePage(out) {
  const server = createServer((request, response) => void serve(request, response)).listen(
    0,
    "127.0.0.1",
  );
  async function serve(request, response) {
    try {
      const path = join(out, request.url === "/" ? "index.html" : request.url.split("?")[0]);
      const body = await readFile(path);
      response.writeHead(200, {
        "content-type": TYPES[extname(path)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  }
  await new Promise((done) => server.once("listening", done));
  return {
    url: `http://127.0.0.1:${String(server.address().port)}/`,
    close: () => new Promise((done) => server.close(done)),
  };
}
