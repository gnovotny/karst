/**
 * The catalog Tabs on the server: the native SSR backend renders the list with its sliding pill,
 * and nothing the list schedules for the browser (a frame, a resize or mutation observer) runs or
 * throws after the HTML is out.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { describe, expect, it } from "vitest";

import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const TABS = fileURLToPath(new URL("../../catalog/src/solid/ui/tabs.tsx", import.meta.url));

const SOURCE = `import { Tabs, TabsContent, TabsList, TabsTrigger } from ${JSON.stringify(TABS)};
export function App() {
  return (
    <Tabs defaultValue="plan">
      <TabsList aria-label="Mode">
        <TabsTrigger value="plan">Plan</TabsTrigger>
        <TabsTrigger value="ask">Ask</TabsTrigger>
      </TabsList>
      <TabsContent value="plan">Plan mode</TabsContent>
      <TabsContent value="ask">Ask mode</TabsContent>
    </Tabs>
  );
}`;

/** Catalog `.tsx` and Kobalte's `.jsx` through the native server backend, as an app's are. */
const nativeSsr: Plugin = {
  name: "catalog-native-ssr",
  setup(api) {
    api.onLoad(
      { filter: /(\/packages\/catalog\/src\/.*\.tsx|\/node_modules\/.*\.jsx)$/ },
      async (args) => ({
        contents: await nativeUiBackendTransform(
          await readFile(args.path, "utf8"),
          args.path,
          "ssr",
        ),
        loader: "js",
        resolveDir: args.path.replace(/\/[^/]*$/u, ""),
      }),
    );
  },
};

describe("catalog Tabs on the server", () => {
  it("renders the list and its pill, and schedules no browser work after the HTML", async () => {
    const fork = solidForkEsbuild("server");
    const built = await build({
      stdin: {
        contents: `${await nativeUiBackendTransform(SOURCE, "fixture.tsx", "ssr")}
import { renderToString } from "@solidjs/web";
export function run() { return renderToString(() => App(), { renderId: "r" }); }`,
        resolveDir: HERE,
        sourcefile: "fixture.js",
        loader: "js",
      },
      bundle: true,
      write: false,
      logLevel: "silent",
      platform: "node",
      format: "esm",
      target: "node24",
      conditions: ["solid", "node", "import"],
      ...fork,
      plugins: [nativeSsr, ...fork.plugins],
      define: { ...fork.define, __DEV__: "true", __OBSERVE__: "true" },
    });
    const code = new TextDecoder().decode(built.outputFiles[0]!.contents);

    const thrown: unknown[] = [];
    const record = (error: unknown) => thrown.push(error);
    process.on("uncaughtException", record);
    try {
      const { run } = (await import(
        `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
      )) as {
        run(): string;
      };
      const html = run();
      expect(html).toMatch(/role="tablist"/u);
      expect(html).toMatch(/role="presentation"[^>]*data-initializing/u);
      expect(html).toContain("Plan mode");
      // Microtasks, then a macrotask: anything the list queued on the server has run by now.
      await new Promise((settled) => setTimeout(settled, 20));
    } finally {
      process.off("uncaughtException", record);
    }
    expect(thrown).toEqual([]);
  });
});
