/**
 * Record links across SSR and hydration. The same source compiled
 * by the native server and client backends; each bundle carries its own Solid and its own
 * `karst/catalog`, and both read their realm's record-route registry. The server realm and the
 * document realm (JSDOM) each hold the record routes of the same native rows, as the render worker
 * (per render, from the image's tree) and the island revision (published before hydrating) do.
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import type { NativeRouterOutput } from "@karst/atlas";

import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { publishRecordRoutesV1 } from "../../client-runtime/src/image-shared/record-routes";
import { solidForkEsbuild } from "./solid-fork-esbuild";

const SOURCE = `import { recordHref } from "karst/catalog";
export function App() {
  return <main><a id="ada" href={recordHref("people", "a b")}>Ada</a><a id="task" href={recordHref("tasks", "t1")}>T</a></main>;
}`;
const CATALOG = fileURLToPath(new URL("../../catalog/src/solid/record-routes.ts", import.meta.url));
const PUBLISHER = fileURLToPath(
  new URL("../../client-runtime/src/image-shared/record-routes.ts", import.meta.url),
);

/** Root "/" with two `:id` pages; `records` names which row carries `record` and for which collection. */
function tree(records: Readonly<Record<string, string>>): NativeRouterOutput {
  const row = (routeId: string, pathContract: string, children: readonly string[] = []) => ({
    routeId,
    pathContract,
    children,
    preloadQueryUseSiteIds: [],
    ...(records[routeId] === undefined ? {} : { record: records[routeId] }),
  });
  return {
    rootRouteId: "root",
    routes: [
      row("root", "/", ["people", "staff"]),
      row("people", "/people/:id"),
      row("staff", "/staff/:id"),
    ],
  };
}

async function bundle(code: string, client: boolean): Promise<string> {
  const fork = solidForkEsbuild(client ? "client" : "server");
  const built = await build({
    stdin: {
      contents: code,
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      loader: "js",
    },
    bundle: true,
    write: false,
    logLevel: "silent",
    platform: client ? "browser" : "node",
    format: client ? "iife" : "esm",
    conditions: client ? ["browser", "import"] : ["node", "import"],
    ...fork,
    alias: { ...fork.alias, "karst/catalog": CATALOG },
    // Dev builds report hydration mismatches.
    define: { ...fork.define, __DEV__: "true", __OBSERVE__: "true" },
  });
  return new TextDecoder().decode(built.outputFiles[0]!.contents);
}

describe("record links across SSR and hydration", () => {
  it("server HTML and client hydration agree on the same native rows; a successor then updates the claimed node", async () => {
    publishRecordRoutesV1(tree({ people: "people" }));
    const server = await bundle(
      `${await nativeUiBackendTransform(SOURCE, "fixture.tsx", "ssr")}
      import { renderToString, generateHydrationScript } from "@solidjs/web";
      export function run() { return { html: renderToString(() => App(), { renderId: "r" }), script: generateHydrationScript() }; }`,
      false,
    );
    const rendered = (
      (await import(`data:text/javascript;base64,${Buffer.from(server).toString("base64")}`)) as {
        run(): { html: string; script: string };
      }
    ).run();
    expect(rendered.html).toMatch(/<a[^>]*id="ada"[^>]*href="\/people\/a%20b"/u);
    expect(rendered.html).toMatch(/<a(?![^>]*href)[^>]*id="task"/u);

    // jsdom ships no type declarations here; its one constructor is all this case uses.
    const { JSDOM } = (await import("jsdom" as string)) as {
      JSDOM: new (html: string, options: { runScripts: "dangerously" }) => { window: unknown };
    };
    const dom = new JSDOM(
      `<!doctype html><html><body>${rendered.script}<div id="root">${rendered.html}</div></body></html>`,
      { runScripts: "dangerously" },
    );
    const window = dom.window as Window & typeof globalThis & Record<string, unknown>;
    const anchors = () => [...window.document.querySelectorAll("a")];
    const before = anchors();
    const client = await bundle(
      `${await nativeUiBackendTransform(SOURCE, "fixture.tsx", "dom")}
      import { hydrate } from "@solidjs/web";
      import { sharedConfig } from "solid-js/internal";
      import { publishRecordRoutesV1 } from ${JSON.stringify(PUBLISHER)};
      globalThis.__warnings = [];
      for (const level of ["warn", "error"]) console[level] = (...args) => globalThis.__warnings.push(String(args[0]));
      globalThis.__publish = publishRecordRoutesV1;
      globalThis.__publish(${JSON.stringify(tree({ people: "people" }))});
      hydrate(() => App(), document.getElementById("root"), { renderId: "r" });
      globalThis.__unclaimed = [...sharedConfig.registry.keys()];`,
      true,
    );
    window.eval(client);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(window.__warnings).toEqual([]);
    expect(window.__unclaimed).toEqual([]);
    // Hydration claimed the server nodes: same elements, same hrefs.
    expect(anchors()).toEqual(before);
    expect(before.map((anchor) => anchor.getAttribute("href"))).toEqual(["/people/a%20b", null]);
    // A successor moving the record route updates the claimed node in place.
    (window.__publish as (router: NativeRouterOutput) => void)(tree({ staff: "people" }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(anchors()).toEqual(before);
    expect(before[0]!.getAttribute("href")).toBe("/staff/a%20b");
    expect(window.__warnings).toEqual([]);
    window.close();
  }, 60_000);
});
