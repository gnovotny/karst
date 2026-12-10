import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import { describe, expect, test } from "vitest";
import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";
import { normalizeProjectModules, printProject } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function render(source: string): Promise<string> {
  const fixture = await compileFixture<{ run(): Promise<string> }>(
    source,
    `import { renderToStream } from "@solidjs/web";\nexport async function run() { return await renderToStream(() => App(), { renderId: "s2" }); }`,
  );
  return fixture.run();
}

async function compileFixture<T>(source: string, entry: string): Promise<T> {
  const code = await nativeUiBackendTransform(source, "ui-fixture.tsx", "ssr");
  const built = await build({
    stdin: {
      contents: `${code}\n${entry}`,
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      sourcefile: "ui-fixture.js",
      loader: "js",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: ["node", "import"],
    ...solidForkEsbuild("server"),
    logLevel: "silent",
    write: false,
  });
  const bytes = built.outputFiles[0]!.contents;
  return import(`data:text/javascript;base64,${Buffer.from(bytes).toString("base64")}`);
}

async function withHydration(
  source: string,
  inspect: (fixture: {
    page: Page;
    html: string;
    errors: string[];
    hydrate(): Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const server = await compileFixture<{ run(): Promise<{ html: string; script: string }> }>(
    source,
    `import { renderToStream, generateHydrationScript } from "@solidjs/web";
     export async function run() { return { html: await renderToStream(() => App(), { renderId: "s2" }),
       script: generateHydrationScript() }; }`,
  );
  const rendered = await server.run();
  const code = await nativeUiBackendTransform(source, "ui-fixture.tsx", "dom");
  const client = await build({
    stdin: {
      contents: `${code}\nimport { hydrate } from "@solidjs/web";
    hydrate(() => App(), document.getElementById("root"), { renderId: "s2" });`,
      loader: "js",
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    conditions: ["browser", "import"],
    ...solidForkEsbuild("client"),
    logLevel: "silent",
  });
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-sandbox"],
  });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(`${rendered.script}<div id="root">${rendered.html}</div>`);
    await inspect({
      page,
      html: rendered.html,
      errors,
      hydrate: async () => {
        await page.addScriptTag({
          content: new TextDecoder().decode(client.outputFiles[0]!.contents),
        });
      },
    });
  } finally {
    await browser.close();
  }
}

describe("native server JSX backend", () => {
  test("canonical ordered spreads survive SSR and hydrate onto the same interactive node", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `
      import { createSignal, type ParentProps } from "solid-js";
      function Forward(props: ParentProps) { return <button title="default" {...props} data-last="last" />; }
      export function App() {
        const [title, setTitle] = createSignal("first");
        return <Forward {...{ title: title(), children: title(), onClick: () => setTitle("second") }} />;
      }`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const source = printProject(project)[0]!.text;
    expect(source).toContain('title="default" {...props} data-last="last"');
    await withHydration(source, async ({ page, errors, hydrate }) => {
      const button = await page.locator("button").elementHandle();
      expect(await page.locator("button").getAttribute("title")).toBe("first");
      await hydrate();
      expect(await button!.evaluate((node) => node === document.querySelector("button"))).toBe(
        true,
      );
      await page.locator("button").click();
      await page.waitForFunction(() => document.querySelector("button")?.textContent === "second");
      expect(await page.locator("button").getAttribute("title")).toBe("second");
      expect(await page.locator("button").getAttribute("data-last")).toBe("last");
      expect(errors).toEqual([]);
    });
  });

  test("uses native clientOnly fallback without invoking the browser import", async () => {
    const html = await render(`import { clientOnly } from "@solidjs/web";
      const Browser = clientOnly(() => { throw new Error("browser import ran during SSR"); });
      export function App() { return <Browser fallback={<p>Pending editor</p>} />; }`);
    expect(html).toContain("Pending editor");
  });

  test("explicit native slots preserve rich data, promises and server JSX channels", async () => {
    const source = `import { createMemo } from "solid-js";
      function Panel(slots) { return <main><slots.row $key="rich"
        meta={{ when: new Date("2026-01-02T00:00:00Z"), labels: new Map([["a", "Rich"]]) }}
        pending={Promise.resolve("Async ready")}><strong>Server child</strong></slots.row></main>; }
      function Fill(props) { const value = createMemo(() => props.pending);
        return <section>{props.meta.labels.get("a")}:{props.meta.when.getUTCFullYear()}:{value()}{props.children}</section>; }`;
    const fixture = await compileFixture<{
      run(): Promise<{ html: string; rich: string; year: number; pending: string; child: boolean }>;
    }>(
      source,
      `import { renderToStream } from "@solidjs/web";
       import { frameTransformDirectResult, renderServerComponent } from "@solidjs/web/frames";
       import { createJSONDataTable } from "@solidjs/web/serialization";
       export async function run() {
         const Document = frameTransformDirectResult(Panel, { id: "rich-panel", args: [] });
         const html = await renderToStream(() => Document({ row: Fill }));
         const chunks = await renderServerComponent(Panel, { frame: { id: "rich-panel", version: 1 } });
         const table = createJSONDataTable();
         for (const chunk of chunks) if (chunk.type === "data") table.apply(chunk);
         const slot = chunks.flatMap(chunk => Object.entries(chunk.r ?? {})).find(([key]) => key.startsWith("slot:"));
         const args = slot[1].args;
         const meta = table.resolve(args.meta);
         return { html, rich: meta.labels.get("a"), year: meta.when.getUTCFullYear(),
           pending: await table.resolve(args.pending), child: JSON.stringify(chunks).includes("Server child") };
       }`,
    );
    const result = await fixture.run();
    expect(result).toMatchObject({ rich: "Rich", year: 2026, pending: "Async ready", child: true });
    expect(result.html).toContain("Rich");
    expect(result.html).toContain("Async ready");
    expect(result.html).toContain("Server child");
  });
});
