/** Bounded native integration fixture, not a product renderer or an admission supplier. */
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import type { UiPlanV1 } from "@karst/atlas";
import type { NativeUiServerEmissionV1 } from "../src/compile/ui-server-revision";
import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";

interface NativeRenderResult {
  native: string;
  buffered: string;
  streamed: string;
  frames: unknown[];
  hydrationScript: string;
  regions: number[];
}

export async function probeNativeUiPlan(input: {
  readonly authoredSource: string;
  readonly server: NativeUiServerEmissionV1;
  readonly plan: UiPlanV1;
  readonly rootSlot: string;
}): Promise<
  NativeRenderResult & {
    semantics: readonly { summary: string | null; draft: string | null; sections: string[] }[];
  }
> {
  const native = await nativeUiBackendTransform(input.authoredSource, "native-app.tsx", "ssr");
  const sources = new Map<string, string>([
    ["native-app", native],
    ["emitted-ui", new TextDecoder().decode(input.server.module.bytes)],
    ["./runtime.js", new TextDecoder().decode(input.server.runtimeModule.bytes)],
    [
      `./${input.server.projectModule.hash.slice(3)}.js`,
      new TextDecoder().decode(input.server.projectModule.bytes),
    ],
    ...[...input.server.ownerModules.values()].map(
      (module) => [`./${module.hash.slice(3)}.js`, new TextDecoder().decode(module.bytes)] as const,
    ),
  ]);
  const fork = solidForkEsbuild("server");
  const built = await build({
    stdin: {
      contents: `import NativeApp from "native-app";
      import initialize from "emitted-ui";
      import { nativeRouterNotFoundV1 } from "@karst/client-runtime/image-shared";
      import { createContext, useContext, Loading } from "solid-js";
      import { renderToStream, clientOnly, generateHydrationScript } from "@solidjs/web";
      import { frameTransformDirectResult, renderServerComponent } from "@solidjs/web/frames";
      export async function run(plan, rootSlot) {
        const definitions = new Map();
        const declaration = createContext();
        const slotContext = createContext();
        const regions = [];
        const slotName = index => "client" + index;
        const browserOnly = clientOnly(() => { throw new Error("browser import invoked during SSR"); });
        const ref = id => props => declaration({ value: id, get children() {
          const site = plan.sites.find(row => (row.server ?? row.client).declarationSlot === id);
          if (site?.initial === "client-only") return browserOnly(props);
          const body = definitions.get(id);
          if (typeof body !== "function") throw new Error("missing definition: " + id);
          return body(props);
        } });
        const at = (component, token) => props => {
          const owner = useContext(declaration);
          const index = plan.slots.findIndex(row => row.occurrence.declarationSlot === owner && row.occurrence.siteId === token.id);
          const render = () => {
            if (index < 0) return component(props);
            const slots = useContext(slotContext);
            if (!slots) throw new Error("slot outside native Frames owner");
            return slots[slotName(index)]({ ...props, $key: token.id });
          };
          const region = plan.regions.findIndex(row => row.kind === "derived" && row.occurrence.declarationSlot === owner && row.occurrence.siteId === token.id);
          if (region < 0) return render();
          regions.push(region);
          return Loading({ get children() { return render(); } });
        };
        initialize({ _$define: (id, body) => definitions.set(id, body), _$ref: ref, _$at: at,
          _$sites: () => {}, _$origin: (_slot, _id, pair) => pair,
          _$namespace: () => {}, _$import: () => { throw new Error("unexpected import"); },
          // Production's wrapper (\`ui-render.ts\`): the server renders no default page, a browser does.
          _$notFound: nativeRouterNotFoundV1,
          // Server observation records nothing here: a pass-through tracking table.
          _$track: () => ({ d: (x) => x, i: () => undefined, r: () => undefined, w: (u) => u, h: (f) => f, e: (f) => f() }), });
        const Panel = slots => slotContext({ value: slots, get children() { return ref(rootSlot)({}); } });
        const fills = Object.fromEntries(plan.slots.map((row, index) => {
          const site = plan.sites.find(site => JSON.stringify(site.site) === JSON.stringify(row.component));
          return [slotName(index), ref(site.client.declarationSlot)];
        }));
        const Document = frameTransformDirectResult(Panel, { id: "s2-panel", args: [] });
        const native = await renderToStream(() => NativeApp(), { renderId: "native" });
        const buffered = await renderToStream(() => Document(fills), { renderId: "buffered" });
        const streamed = await new Promise(resolve => {
          const chunks = [];
          renderToStream(() => Document(fills), { renderId: "streamed" }).pipe({
            write: chunk => chunks.push(chunk), end: () => resolve(chunks.join("")) });
        });
        const frames = await renderServerComponent(Panel, { frame: { id: "s2-panel", version: 1 } });
        return { native, buffered, streamed, frames, regions, hydrationScript: generateHydrationScript() };
      }`,
      loader: "js",
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    },
    plugins: [
      ...fork.plugins,
      {
        name: "exact-ui-probe",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) =>
            sources.has(args.path) ? { path: args.path, namespace: "ui-probe" } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: "ui-probe" }, (args) => ({
            contents: sources.get(args.path)!,
            loader: "js",
            resolveDir: fileURLToPath(new URL("../", import.meta.url)),
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    conditions: ["node", "import"],
    alias: fork.alias,
    define: fork.define,
    logLevel: "silent",
  });
  const probe: { run(plan: UiPlanV1, root: string): Promise<NativeRenderResult> } = await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0]!.contents).toString("base64")}`
  );
  const result = await probe.run(input.plan, input.rootSlot);
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-sandbox"],
  });
  const semantics = [];
  try {
    for (const html of [result.native, result.buffered, result.streamed]) {
      const page = await browser.newPage();
      const errors: Error[] = [];
      page.on("pageerror", (error) => errors.push(error));
      await page.setContent(`${result.hydrationScript}${html}`);
      semantics.push(
        await page.evaluate(() => ({
          summary: document.querySelector("p")?.textContent ?? null,
          draft: document.querySelector("button")?.textContent ?? null,
          sections: [...document.querySelectorAll("section")].map((node) => node.textContent ?? ""),
        })),
      );
      if (errors.length > 0) throw errors[0];
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return { ...result, semantics };
}
