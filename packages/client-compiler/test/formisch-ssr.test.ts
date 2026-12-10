/**
 * F04 kernel regression: the catalog and ecosystem JSX use the native server/client compiler.
 * Native Formisch, the catalog primitives without the Select, and the complete form (Select
 * included) must hydrate without warnings and preserve their server nodes. The product SSR journey
 * in project-service/formisch-ssr-browser.test.ts exercises installed exports and the host worker.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";
import { lazyModuleDeclarations } from "../src/compile/lazy-module-assets";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const PROBE = fileURLToPath(
  new URL("../../catalog/test/fixtures/formisch-form.tsx", import.meta.url),
);
const OUT = process.env.FORMISCH_SSR_OUT;
const records: Record<string, unknown> = {};

const formSource = (
  component: string,
  extra = "",
) => `import { ${component} } from ${JSON.stringify(PROBE)};
export function App() {
  return <main><h1 id="title">Probe</h1><${component} ${extra} onSubmit={(output) => {
    const log = (globalThis.__submitted ??= []); log.push(JSON.parse(JSON.stringify(output)));
  }} /></main>;
}`;

/** Catalog `.tsx` (including vendored Formisch) and ecosystem `.jsx` through the same native JSX backend as the app. */
function nativeJsx(
  target: "dom" | "ssr",
  retainTextField = false,
  lazyTargets?: Map<string, string>,
): Plugin {
  return {
    name: "catalog-native-jsx",
    setup(api) {
      api.onLoad(
        {
          filter: /(\/packages\/catalog\/(?:src|test\/fixtures)\/.*\.tsx|\/node_modules\/.*\.jsx)$/,
        },
        async (args) => {
          let source = await readFile(args.path, "utf8");
          if (lazyTargets !== undefined)
            for (const descriptor of lazyModuleDeclarations(source, args.path)) {
              const target = await api.resolve(descriptor.specifier, {
                resolveDir: dirname(args.path),
                kind: "dynamic-import",
              });
              if (target.errors.length > 0)
                throw new Error(`cannot resolve lazy module ${descriptor.moduleUrl}`);
              lazyTargets.set(descriptor.moduleUrl, target.path);
            }
          if (retainTextField && args.path === PROBE) {
            source = source.replace(
              "import { TextField,",
              "import { TextField as NativeTextField,",
            );
            source += `\nimport { wrapAt } from ${JSON.stringify(`${HERE}../client-runtime/src/image/chain.ts`)};
import { attachChildOwners } from ${JSON.stringify(`${HERE}../client-runtime/src/image/child-owner.ts`)};
attachChildOwners({});
const TextField = wrapAt(NativeTextField, {id:"text-field-root", decl:"fixture.tsx#TextInput"}, "site");`;
          }
          return {
            contents: await nativeUiBackendTransform(source, args.path, target),
            loader: "js",
            resolveDir: args.path.replace(/\/[^/]*$/u, ""),
          };
        },
      );
    },
  };
}

async function bundle(
  code: string,
  client: boolean,
  retainTextField = false,
): Promise<{ code: string; bytes: number }> {
  const fork = solidForkEsbuild(client ? "client" : "server");
  const built = await build({
    stdin: { contents: code, resolveDir: HERE, sourcefile: "fixture.js", loader: "js" },
    bundle: true,
    write: false,
    logLevel: "silent",
    platform: client ? "browser" : "node",
    format: client ? "iife" : "esm",
    // "solid" selects Solid ecosystem JSX sources (Kobalte, Ark), compiled here per side.
    ...(client
      ? { conditions: ["solid", "browser", "import"] }
      : { target: "node24", conditions: ["solid", "node", "import"] }),
    ...fork,
    plugins: [nativeJsx(client ? "dom" : "ssr", client && retainTextField), ...fork.plugins],
    // Dev and observe builds report hydration mismatches.
    define: { ...fork.define, __DEV__: "true", __OBSERVE__: "true" },
  });
  const contents = built.outputFiles[0]!.contents;
  return { code: new TextDecoder().decode(contents), bytes: contents.byteLength };
}

let browser: Browser;
let temporary: string;
let origin: string;
const assets = new Map<string, string>();
const server = createServer((request, response) => {
  const content = assets.get(request.url!);
  if (content === undefined) {
    response.writeHead(404);
    response.end();
    return;
  }
  response.writeHead(200, {
    "content-type": "text/javascript",
    "access-control-allow-origin": "*",
  });
  response.end(content);
});
beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), "karst-formisch-ssr-"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
});
afterAll(async () => {
  await browser?.close();
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
  await rm(temporary, { recursive: true, force: true });
  if (OUT !== undefined) await writeFile(OUT, JSON.stringify(records, null, 2));
});

/** Split native ES modules share one Solid instance; SSR imports each rendered lazy namespace. */
async function clientBundle(name: string, code: string, retainTextField: boolean) {
  const fork = solidForkEsbuild("client");
  const targets = new Map<string, string>();
  const outdir = join(temporary, name);
  const built = await build({
    stdin: { contents: code, resolveDir: HERE, sourcefile: "entry.js", loader: "js" },
    outdir,
    bundle: true,
    splitting: true,
    metafile: true,
    write: false,
    logLevel: "silent",
    platform: "browser",
    format: "esm",
    conditions: ["solid", "browser", "import"],
    ...fork,
    plugins: [
      {
        name: "native-client-web",
        setup(api) {
          api.onResolve({ filter: /^@solidjs\/web$/ }, () => ({
            path: fileURLToPath(new URL("../../solid-kernel/web/web.js", import.meta.url)),
          }));
        },
      },
      nativeJsx("dom", retainTextField, targets),
      ...fork.plugins,
    ],
    define: { ...fork.define, __DEV__: "true", __OBSERVE__: "true" },
  });
  const urlOf = (file: string) => `${origin}/${name}/${basename(file)}`;
  for (const file of built.outputFiles) assets.set(`/${name}/${basename(file.path)}`, file.text);
  const manifest: Record<string, { js: string[]; css: string[] }> = {};
  for (const [id, target] of targets) {
    const entry = Object.entries(built.metafile.outputs).find(
      ([, output]) => output.entryPoint !== undefined && resolve(output.entryPoint) === target,
    );
    if (entry === undefined) throw new Error(`lazy module ${id} has no browser namespace entry`);
    manifest[id] = { js: [urlOf(entry[0])], css: [] };
  }
  return {
    manifest,
    url: urlOf(join(outdir, "stdin.js")),
    bytes: built.outputFiles.reduce((sum, file) => sum + file.contents.length, 0),
  };
}

/** Server-renders `source`, hydrates it in a fresh page, returns the page and what hydration reported. */
async function hydrated(
  name: string,
  source: string,
  retainTextField = false,
): Promise<{ page: Page; errors: string[]; same: boolean[] }> {
  const record: Record<string, unknown> = {};
  records[name] = record;
  const client = await clientBundle(
    name,
    `${await nativeUiBackendTransform(source, "fixture.tsx", "dom")}
    import { hydrate } from "@solidjs/web";
    import { sharedConfig } from "solid-js/internal";
    import { openHydrationSession } from ${JSON.stringify(`${HERE}../client-runtime/src/image/hydration.ts`)};
    const session = openHydrationSession({ renderId: "f", clientOnlySlots: [], derivedRegions: [] });
    session.hydrate(options => hydrate(() => App(), document.getElementById("root"), options));
    const root = await session.rootOutcome;
    if (!root.ok) throw new Error(JSON.stringify(root.diagnostic));
    const full = await session.outcome;
    if (!full.ok) throw new Error(JSON.stringify(full.diagnostic));
    globalThis.__unclaimed = [...sharedConfig.registry.keys()];
    globalThis.__hydrated = true;`,
    retainTextField,
  );
  const serverBundle = await bundle(
    `${await nativeUiBackendTransform(source, "fixture.tsx", "ssr")}
    import { renderToStream, generateHydrationScript } from "@solidjs/web";
    const manifest = ${JSON.stringify(client.manifest)};
    export async function run() { return { html: await renderToStream(() => App(), { renderId: "f", manifest: id => {
      if (!Object.hasOwn(manifest, id)) throw new Error("unmapped lazy module " + id);
      return manifest[id];
    } }), script: generateHydrationScript() }; }`,
    false,
  );
  const serverPath = join(temporary, `${name}.mjs`);
  await writeFile(serverPath, serverBundle.code);
  const rendered = await (
    (await import(serverPath)) as {
      run(): Promise<{ html: string; script: string }>;
    }
  ).run();
  record.serverBytes = serverBundle.bytes;
  record.clientBytes = client.bytes;
  const page = await (await browser.newContext()).newPage();
  const errors: string[] = [];
  record.errors = errors;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) errors.push(message.text());
  });
  await page.setContent(`${rendered.script}<div id="root">${rendered.html}</div>`);
  const probe = () => [
    document.querySelector("form"),
    document.querySelector("input"),
    document.getElementById("title"),
  ];
  await page.evaluate(`window.__nodes = (${probe.toString()})()`);
  await page.evaluate(`window.__keyedNodes = [...document.querySelectorAll("[_hk]")]`);
  // Keep the call stack of each dev warning, to attribute it to a library frame.
  await page.evaluate(() => {
    const w = window as unknown as { __warnStacks: string[] };
    w.__warnStacks = [];
    for (const level of ["warn", "error"] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        w.__warnStacks.push(`${String(args[0]).slice(0, 120)}\n${new Error().stack}`);
        original(...args);
      };
    }
  });
  await page.addScriptTag({ url: client.url, type: "module" });
  await page
    .waitForFunction(
      () => (window as unknown as { __hydrated?: boolean }).__hydrated === true,
      undefined,
      { timeout: 5000 },
    )
    .catch((error) => {
      throw new Error(`hydration did not finish: ${errors.join("; ")}`, { cause: error });
    });
  await page.waitForTimeout(100);
  const same = (await page.evaluate(
    `(${probe.toString()})().map((node, index) => node !== null && node === window.__nodes[index])`,
  )) as boolean[];
  record.same = same;
  record.keyedStillConnected = await page.evaluate(
    `window.__keyedNodes.map(node => node.isConnected)`,
  );
  expect((record.keyedStillConnected as boolean[]).every(Boolean)).toBe(true);
  record.unclaimed = await page.evaluate(
    () => (window as unknown as { __unclaimed: string[] }).__unclaimed,
  );
  expect(record.unclaimed).toEqual([]);
  record.warnStacks = await page.evaluate(
    () => (window as unknown as { __warnStacks: string[] }).__warnStacks,
  );
  return { page, errors, same };
}

/** A Formisch field element by its `name`, the JSON-encoded path. */
const named = (page: Page, path: readonly (string | number)[]) =>
  page.locator(`[name='${JSON.stringify(path)}']`);
const submitted = (page: Page) =>
  page.evaluate(() => (window as unknown as { __submitted?: unknown[] }).__submitted ?? []);

describe("Formisch SSR and hydration", () => {
  let lifecycleDriver: Promise<{ url: string; script: string }> | undefined;
  const driver = () =>
    (lifecycleDriver ??= (async () => {
      const client = await clientBundle(
        "deferred-lifecycle",
        `
      import { hydrate } from "@solidjs/web";
      import { openHydrationSession } from ${JSON.stringify(`${HERE}../client-runtime/src/image/hydration.ts`)};
      globalThis.__start = (asset, failClaim) => {
        if (asset !== null) globalThis._$HY.r.f_assets = { probe: asset };
        const session = openHydrationSession({ renderId: "f", clientOnlySlots: [], derivedRegions: [] });
        globalThis.__renders = 0;
        globalThis.__dispose = session.hydrate(options => hydrate(() => {
          globalThis.__renders++;
          if (failClaim) throw new Error("claim failed");
          return document.querySelector("#retained");
        }, document.getElementById("root"), options));
        session.rootOutcome.then(value => globalThis.__root = value);
        session.outcome.then(value => globalThis.__full = value);
      };`,
        false,
      );
      const server = await bundle('export { generateHydrationScript } from "@solidjs/web";', false);
      const path = join(temporary, "lifecycle.mjs");
      await writeFile(path, server.code);
      const namespace = (await import(path)) as { generateHydrationScript(): string };
      return { url: client.url, script: namespace.generateHydrationScript() };
    })());

  test("a document without lazy assets claims synchronously", async () => {
    const { url, script } = await driver();
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.setContent(`${script}<div id="root"><p id="retained">server</p></div>`);
    await page.addScriptTag({ url, type: "module" });
    await page.waitForFunction(() => typeof Reflect.get(window, "__start") === "function");
    expect(
      await page.evaluate(() => {
        Reflect.get(window, "__start")(null, false);
        return [Reflect.get(window, "__renders"), Reflect.get(window, "__dispose").hydration];
      }),
    ).toEqual([1, undefined]);
    await page.waitForFunction(() => Reflect.get(window, "__full") !== undefined);
    expect(await page.evaluate(() => Reflect.get(window, "__full"))).toMatchObject({ ok: true });
    await context.close();
  });

  test.each(["cancel", "preload-error", "claim-error"])(
    "deferred hydration %s settles without a late claim or unhandled rejection",
    async (mode) => {
      const { url, script } = await driver();
      const context = await browser.newContext();
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const asset = `${origin}/lifecycle-${mode}.js`;
      let release!: () => Promise<void>;
      let requested!: () => void;
      const request = new Promise<void>((done) => {
        requested = done;
      });
      await page.route(asset, async (route) => {
        release = () =>
          mode === "preload-error"
            ? route.abort()
            : route.fulfill({
                status: 200,
                contentType: "text/javascript",
                body: "export const probe = true;",
              });
        requested();
      });
      await page.setContent(`${script}<div id="root"><p _hk="f0" id="retained">server</p></div>`);
      await page.addScriptTag({ url, type: "module" });
      await page.waitForFunction(() => typeof Reflect.get(window, "__start") === "function");
      await page.evaluate(
        ([asset, fail]) => {
          Reflect.set(window, "__serverNode", document.querySelector("#retained"));
          Reflect.get(window, "__start")(asset, fail);
        },
        [asset, mode === "claim-error"] as const,
      );
      await request;
      expect(
        await page.evaluate(() => [
          Reflect.get(window, "__renders"),
          Reflect.get(window, "__root"),
        ]),
      ).toEqual([0, undefined]);
      if (mode === "cancel") await page.evaluate(() => Reflect.get(window, "__dispose")());
      await release();
      await page.waitForFunction(() => Reflect.get(window, "__full") !== undefined);
      const result = await page.evaluate(async () => {
        const hy = Reflect.get(window, "_$HY");
        await Promise.allSettled(Object.values(hy.loading));
        await new Promise((done) => setTimeout(done, 0));
        return {
          root: Reflect.get(window, "__root"),
          full: Reflect.get(window, "__full"),
          renders: Reflect.get(window, "__renders"),
          same: Reflect.get(window, "__serverNode") === document.querySelector("#retained"),
        };
      });
      expect(result.root).toMatchObject({
        ok: false,
        diagnostic: {
          code: "KST_HYDRATION_FAILED",
          params: {
            reason:
              mode === "cancel" ? "hydration-cancelled" : "lazy-module-preload-or-claim-failed",
          },
        },
      });
      expect(result.full).toEqual(result.root);
      expect(result.same).toBe(true);
      expect(result.renders).toBe(mode === "claim-error" ? 1 : 0);
      expect(errors).toEqual([]);
      await context.close();
    },
  );

  // A lazy module filed under its Loading boundary's `<id>_assets`: settled before boot, or streamed with
  // its fragment after the root claim. A failed preload refuses before any client render replaces the
  // server nodes; the streamed success row proves the preload precedes the claim (no detach/reattach).
  test.each([
    ["settled", true],
    ["streamed", true],
    ["streamed", false],
  ] as const)(
    "a %s Loading boundary with a lazy module (preload fails: %s) keeps its server nodes",
    async (mode, fails) => {
      const DATE_PICKER = fileURLToPath(
        new URL("../../catalog/src/solid/ui/date-picker.tsx", import.meta.url),
      );
      const source = `import { createMemo, Loading } from "solid-js";
import { DatePicker } from ${JSON.stringify(DATE_PICKER)};
export function App() {
  const query = createMemo(async () => { await (globalThis.__gate ?? new Promise(done => setTimeout(done, 10))); return true; });
  return <main><h1 id="title">Probe</h1><Loading fallback={<p id="fallback">loading</p>}>
    {query() && <DatePicker label="Due" />}
  </Loading></main>;
}`;
      const name = `boundary-lazy-${mode}-${fails ? "fails" : "loads"}`;
      const client = await clientBundle(
        name,
        `${await nativeUiBackendTransform(source, "fixture.tsx", "dom")}
      import { hydrate } from "@solidjs/web";
      import { openHydrationSession } from ${JSON.stringify(`${HERE}../client-runtime/src/image/hydration.ts`)};
      const session = openHydrationSession({ renderId: "f", clientOnlySlots: [], derivedRegions: [] });
      session.hydrate(options => hydrate(() => App(), document.getElementById("root"), options));
      session.rootOutcome.then(value => globalThis.__root = value);
      session.outcome.then(value => globalThis.__full = value);`,
        false,
      );
      // Streamed: the shell carries the fallback; `release` opens the server query and returns the rest.
      const serverBundle = await bundle(
        `${await nativeUiBackendTransform(source, "fixture.tsx", "ssr")}
      import { renderToStream, generateHydrationScript } from "@solidjs/web";
      const manifest = ${JSON.stringify(client.manifest)};
      const options = { renderId: "f", manifest: id => manifest[id] };
      export async function run(streamed) {
        const script = generateHydrationScript();
        if (!streamed) return { script, shell: await renderToStream(() => App(), options) };
        let open;
        globalThis.__gate = new Promise(done => { open = done; });
        const chunks = [];
        let shell, ended;
        const first = new Promise(done => { shell = done; });
        const rest = new Promise(done => { ended = done; });
        renderToStream(() => App(), options).pipe({
          write(chunk) { if (chunks.push(chunk) === 1) shell(); },
          end() { ended(chunks.slice(1).join("")); },
        });
        await first;
        return { script, shell: chunks[0], release: () => { open(); return rest; } };
      }`,
        false,
      );
      const serverPath = join(temporary, `${name}.mjs`);
      await writeFile(serverPath, serverBundle.code);
      const rendered = await (
        (await import(serverPath)) as {
          run(
            streamed: boolean,
          ): Promise<{ script: string; shell: string; release?: () => Promise<string> }>;
        }
      ).run(mode === "streamed");
      const context = await browser.newContext();
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (["error", "warning"].includes(message.type())) errors.push(message.text());
      });
      if (fails)
        await page.route(client.manifest["karst/catalog/date-picker"]!.js[0]!, (route) =>
          route.abort(),
        );
      await page.setContent(`${rendered.script}<div id="root">${rendered.shell}</div>`);
      // Records every removal of the server's first date segment, even one a later claim reattaches in the same flush.
      const captureInput = () => {
        const input = document.querySelector('[role="spinbutton"]');
        Reflect.set(window, "__input", input);
        Reflect.set(window, "__detached", 0);
        new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.removedNodes) {
              if (input !== null && node.contains(input))
                Reflect.set(window, "__detached", Reflect.get(window, "__detached") + 1);
            }
        }).observe(document.getElementById("root")!, { childList: true, subtree: true });
      };
      if (rendered.release === undefined) await page.evaluate(captureInput);
      await page.addScriptTag({ url: client.url, type: "module" });
      if (rendered.release !== undefined) {
        await page.waitForFunction(() => Reflect.get(window, "__root") !== undefined, undefined, {
          timeout: 5000,
        });
        const rest = await rendered.release();
        // As a streamed chunk: a contextual fragment runs its inline scripts in order, so the
        // fragment swaps in synchronously and its server input is captured before any claim.
        await page.evaluate(
          `document.getElementById("root").append(document.createRange().createContextualFragment(${JSON.stringify(
            rest,
          )})); (${captureInput.toString()})()`,
        );
      }
      await page.waitForFunction(() => Reflect.get(window, "__full") !== undefined, undefined, {
        timeout: 5000,
      });
      await page.waitForTimeout(100);
      const result = await page.evaluate(() => {
        const input = Reflect.get(window, "__input") as Element | null;
        return {
          root: Reflect.get(window, "__root"),
          full: Reflect.get(window, "__full"),
          serverInput:
            input !== null &&
            input === document.querySelector('[role="spinbutton"]') &&
            input.isConnected,
          detached: Reflect.get(window, "__detached"),
          fallback: document.getElementById("fallback") !== null,
        };
      });
      expect(result).toMatchObject({
        root: { ok: true },
        serverInput: true,
        detached: 0,
        fallback: false,
        full: fails
          ? {
              ok: false,
              diagnostic: {
                code: "KST_HYDRATION_FAILED",
                params: { reason: "lazy-module-preload-or-claim-failed", renderId: "f" },
              },
            }
          : { ok: true, failedBoundaries: [] },
      });
      expect(
        errors.filter((error) => !(fails && error === "Failed to load resource: net::ERR_FAILED")),
      ).toEqual([]);
      await context.close();
    },
    180_000,
  );

  test("a retained TextField replays label registration after its hydration claim", async () => {
    const { page, errors, same } = await hydrated(
      "retained-text-field-label",
      formSource("CatalogFormFixture", 'only={["title"]}'),
      true,
    );
    expect({ errors, same }).toEqual({ errors: [], same: [true, true, true] });
    expect(await page.getByLabel("Title", { exact: true }).count()).toBe(1);
    await page.getByLabel("Title", { exact: true }).fill("Apollo");
    expect(await named(page, ["title"]).inputValue()).toBe("Apollo");
  }, 180_000);

  test("server spread keeps child precedence, reads attributes before children, skips getters and serializes text", async () => {
    const server = await bundle(
      `import { renderToString, ssrElement } from "@solidjs/web";
export function run() {
  const calls = [];
  const discarded = () => { throw new Error("Discarded child was read"); };
  const render = (tag, props, children, skip) => renderToString(() => ssrElement(tag, props, children, false, skip));
  return {
    explicit: render("div", { get children() { return discarded(); } }, "explicit"),
    later: render("div", [{ get children() { return discarded(); } }, {
      get children() { calls.push("winner"); return ["later", () => { calls.push("nested"); return "!"; }]; },
      get title() { calls.push("title"); return "attr"; }
    }]),
    skipped: render("div", { get children() { return discarded(); }, title: "attr" }, undefined,
      key => { calls.push("skip:" + key); return key === "children"; }),
    void: render("input", { get children() { return discarded(); }, value: "x" }, discarded),
    textarea: render("textarea", { get children() { return discarded(); }, value: "<value>" }, discarded),
    raw: render("script", { children: "<raw>" }),
    escaped: render("div", { textContent: "<text>" }),
    calls
  };
}`,
      false,
    );
    const result = (
      (await import(
        `data:text/javascript;base64,${Buffer.from(server.code).toString("base64")}`
      )) as {
        run(): unknown;
      }
    ).run();
    expect(result).toEqual({
      explicit: "<div>explicit</div>",
      later: '<div title="attr">later!</div>',
      skipped: '<div title="attr"></div>',
      void: '<input value="x" />',
      textarea: "<textarea>&lt;value></textarea>",
      raw: "<script><raw></script>",
      escaped: "<div>&lt;text></div>",
      calls: ["title", "winner", "nested", "skip:children", "skip:title"], // rc.15 365f37d9: attributes first
    });
  });

  test("native spread claims children before lazy attribute memo scopes and keeps attributes reactive", async () => {
    const source = `import { createSignal } from "solid-js";
import { memo } from "@solidjs/web";
export function App() {
  const [active, setActive] = createSignal(true);
  const props = {
    type: "button",
    get "data-a"() { return memo(() => active())() ? "yes" : "no"; },
    get "data-b"() { return memo(() => active())() ? "yes" : "no"; },
    get "data-c"() { return memo(() => active())() ? "yes" : "no"; },
    get children() { return <span id="spread-child">Value</span>; },
    onClick: () => setActive(false)
  };
  return <main><h1 id="title">Probe</h1><form><input /><button {...props} /></form></main>;
}`;
    const { page, errors, same } = await hydrated("native-spread-attribute-memos", source);
    expect({ errors, same }).toEqual({ errors: [], same: [true, true, true] });
    await page.evaluate(() => {
      Reflect.set(window, "spreadChild", document.getElementById("spread-child"));
    });
    expect(await page.locator("button").getAttribute("data-a")).toBe("yes");
    await page.locator("button").click();
    await expect.poll(() => page.locator("button").getAttribute("data-a")).toBe("no");
    expect(
      await page.evaluate(
        () => Reflect.get(window, "spreadChild") === document.getElementById("spread-child"),
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  }, 180_000);

  test("(A) Formisch on native elements hydrates in place, then validates and submits", async () => {
    const { page, errors, same } = await hydrated(
      "A-native-elements",
      formSource("NativeFormFixture"),
    );
    expect(errors).toEqual([]);
    expect(same).toEqual([true, true, true]);
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => document.body.textContent!.includes("Title is required"));
    expect(await page.locator("main").innerText()).toContain("Pick a priority");
    await named(page, ["title"]).fill("Apollo");
    await page.waitForFunction(() => !document.body.textContent!.includes("Title is required"));
    await named(page, ["budget"]).fill("12");
    await named(page, ["priority"]).selectOption("medium");
    await named(page, ["public"]).check();
    await named(page, ["due"]).fill("2026-10-07");
    await named(page, ["owner", "name"]).fill("Ada");
    await named(page, ["owner", "email"]).fill("ada@example.com");
    await page.click("text=Add tag");
    await named(page, ["tags", 1]).fill("space");
    await page.click('button[type="submit"]');
    await page.waitForFunction(
      () => ((window as unknown as { __submitted?: unknown[] }).__submitted?.length ?? 0) > 0,
      undefined,
      { timeout: 5000 },
    );
    expect(await submitted(page)).toEqual([
      {
        title: "Apollo",
        budget: 12,
        priority: "medium",
        public: true,
        due: "2026-10-07T00:00:00.000Z",
        owner: { name: "Ada", email: "ada@example.com" },
        tags: ["seed", "space"],
      },
    ]);
    expect(errors).toEqual([]);
  }, 180_000);

  test("(C) Formisch bound to catalog primitives except Select hydrates in place, then validates", async () => {
    const only = JSON.stringify(["title", "budget", "public", "due", "owner", "tags"]);
    const { page, errors, same } = await hydrated(
      "C-catalog-bound-without-select",
      formSource("CatalogFormFixture", `only={${only}}`),
    );
    expect({ errors, same }).toEqual({ errors: [], same: [true, true, true] });
    expect(await page.getByLabel("Title", { exact: true }).count()).toBe(1);
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => document.body.textContent!.includes("Title is required"));
    await named(page, ["title"]).fill("Apollo");
    await page.waitForFunction(() => !document.body.textContent!.includes("Title is required"));
    await named(page, ["owner", "name"]).fill("Ada");
    await named(page, ["owner", "email"]).fill("ada@example.com");
    await page.click('button[type="submit"]');
    // Priority (not rendered) is the only remaining error, so nothing submits.
    await page.waitForTimeout(200);
    expect(await submitted(page)).toEqual([]);
    expect(await page.locator("main").innerText()).not.toContain("Owner name is required");
    expect(errors).toEqual([]);
  }, 180_000);

  test("(D) the full catalog-bound form hydrates in place", async () => {
    const { errors } = await hydrated("D-catalog-bound", formSource("CatalogFormFixture"));
    expect(errors).toEqual([]);
  }, 180_000);
});
