import { existsSync } from "node:fs";
import { link, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import {
  adoptBrowserPiBundle,
  prepareBrowserStarterModules,
  reachableEsmCycles,
  rebundleBrowserPi,
} from "../../scripts/cycle-prebundle.mjs";

import { SOLID_ECOSYSTEM } from "../../../catalog/src/solid-ecosystem.gen";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function packageRoot(modules: string, name: string, version: string): Promise<string> {
  const root = join(modules, name);
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name,
      version,
      type: "module",
      exports: { ".": "./index.js" },
    }),
  );
  await writeFile(join(root, "index.js"), 'export { answer } from "./other.js";\n');
  await writeFile(
    join(root, "other.js"),
    'import { answer as value } from "./index.js";\nexport const answer = 42;\nexport const keep = () => value;\n',
  );
  return root;
}

it("prebundles the pinned signals cycle and refuses another reachable ESM cycle", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-image-cycle-"));
  roots.push(root);
  const modules = join(root, "node_modules");
  const signals = await packageRoot(
    modules,
    "@solidjs/signals",
    SOLID_ECOSYSTEM["@solidjs/signals"],
  );
  const storeCopy = join(root, "shared-store-index.js");
  await link(join(signals, "index.js"), storeCopy);
  const original = await readFile(storeCopy);
  const first = await prepareBrowserStarterModules(modules);
  expect(first).toMatchObject({
    collapsed: [{ package: "@solidjs/signals" }],
    cyclesBefore: 1,
    cyclesAfter: 0,
  });
  expect(await readFile(storeCopy)).toEqual(original);
  expect((await import(join(signals, "index.js"))).answer).toBe(42);

  const secondRoot = await mkdtemp(join(tmpdir(), "karst-image-cycle-planted-"));
  roots.push(secondRoot);
  const secondModules = join(secondRoot, "node_modules");
  await packageRoot(secondModules, "@solidjs/signals", SOLID_ECOSYSTEM["@solidjs/signals"]);
  await packageRoot(join(secondModules, "host", "node_modules"), "planted", "1.0.0");
  await expect(prepareBrowserStarterModules(secondModules)).rejects.toThrow("unbundled ESM cycles");
});

it("prebundles a measured package's ESM path without rewriting its CommonJS path", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-image-esm-cycle-"));
  roots.push(root);
  const modules = join(root, "node_modules");
  const pkg = join(modules, "typebox");
  await mkdir(pkg, { recursive: true });
  await writeFile(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "typebox",
      version: "1.3.27",
      exports: { import: "./index.mjs", require: "./index.js" },
    }),
  );
  await writeFile(join(pkg, "index.mjs"), 'export { answer } from "./other.mjs";\n');
  await writeFile(
    join(pkg, "other.mjs"),
    'import { answer as value } from "./index.mjs";\nexport const answer = 42;\nexport const keep = () => value;\n',
  );
  const commonJs = Buffer.from("module.exports = { answer: 9 };\n");
  await writeFile(join(pkg, "index.js"), commonJs);
  const result = await prepareBrowserStarterModules(modules, { requireSignals: false });
  expect(result).toMatchObject({ collapsed: [{ package: "typebox" }], cyclesAfter: 0 });
  expect((await import(join(pkg, "index.mjs"))).answer).toBe(42);
  expect(await readFile(join(pkg, "index.js"))).toEqual(commonJs);
});

async function installed(
  modules: string,
  name: string,
  manifest: Record<string, unknown> = {},
): Promise<string> {
  const root = join(modules, name);
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name, version: "1.0.0", ...manifest }),
  );
  return root;
}

/** This fake Pi has no unbundled `dist/` to rebuild from; the rebuild has its own test. */
const PI_SHIPPED = { requireSignals: false, rebundlePi: false };

it("ships only Pi's library bundle, its read assets and the packages the bundle loads", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-image-pi-bundle-"));
  roots.push(root);
  const modules = join(root, "node_modules");
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "project",
      dependencies: { "@earendil-works/pi-coding-agent": "1.7.0", shared: "1.0.0" },
    }),
  );
  const pi = await installed(modules, "@earendil-works/pi-coding-agent", {
    version: "1.7.0",
    type: "module",
    bin: { pi: "dist/bundle/cli.js" },
    exports: {
      ".": { import: "./dist/index.js" },
      "./rpc-entry": { import: "./dist/bundle/rpc-entry.js" },
    },
    dependencies: {
      "pi-only": "1.0.0",
      "bundle-dep": "1.0.0",
      "required-dep": "1.0.0",
      "quickjs-wasi": "3.6.2",
      shared: "1.0.0",
    },
  });
  await installed(modules, "pi-only", { dependencies: { "pi-only-child": "1.0.0" } });
  await installed(modules, "pi-only-child");
  await installed(modules, "bundle-dep", { dependencies: { "bundle-dep-child": "1.0.0" } });
  await installed(modules, "bundle-dep-child");
  await installed(modules, "required-dep");
  const quickjs = await installed(modules, "quickjs-wasi", { version: "3.6.2" });
  await writeFile(join(quickjs, "quickjs.wasm"), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  await installed(modules, "shared");
  const bundle = join(pi, "dist/bundle");
  await mkdir(join(bundle, "chunks"), { recursive: true });
  await writeFile(
    join(bundle, "cli.js"),
    'import { createRequire } from "node:module";\ncreateRequire(import.meta.url)("./cli-runtime.js");\n',
  );
  await writeFile(
    join(bundle, "cli-runtime.js"),
    '#!/usr/bin/env node\nimport "./chunks/chunk.js";\n__require("pi-only");\n',
  );
  await writeFile(join(bundle, "index.js"), 'export { ready } from "./chunks/chunk.js";\n');
  await writeFile(join(bundle, "rpc-entry.js"), 'import "./chunks/chunk.js";\n');
  await writeFile(join(bundle, "chunks/codemode-worker.js"), "export const worker = true;\n");
  await writeFile(
    join(bundle, "chunks/chunk.js"),
    'import "bundle-dep";\nimport "node:fs";\nexport const ready = () => __require("required-dep");\nconst wasm = () => createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm");\n',
  );
  // Pi's unbundled output has an ESM cycle; it leaves instead of being prebundled.
  await writeFile(join(pi, "dist/index.js"), 'export { answer } from "./core/other.js";\n');
  await mkdir(join(pi, "dist/core/export-html/vendor"), { recursive: true });
  await writeFile(
    join(pi, "dist/core/other.js"),
    'import "../index.js";\nexport const answer = 42;\n',
  );
  await writeFile(join(pi, "dist/core/other.d.ts"), "export declare const answer: number;\n");
  await writeFile(join(pi, "dist/core/export-html/template.js"), "render();\n");
  await writeFile(join(pi, "dist/core/export-html/index.js"), "export {};\n");
  await writeFile(join(pi, "dist/core/export-html/vendor/marked.min.js"), "marked();\n");
  await mkdir(join(pi, "dist/modes/interactive/theme"), { recursive: true });
  await writeFile(join(pi, "dist/modes/interactive/theme/dark.json"), "{}\n");

  const result = await prepareBrowserStarterModules(modules, PI_SHIPPED);
  expect(result).toMatchObject({
    collapsed: [],
    cyclesBefore: 0,
    cyclesAfter: 0,
    pi: {
      imports: ["bundle-dep", "quickjs-wasi", "required-dep"],
      removedFiles: 4,
      removedPackages: ["pi-only", "pi-only-child"],
    },
  });
  expect(await readFile(join(pi, "dist/index.js"), "utf8")).toBe(
    'export * from "./bundle/index.js";\n',
  );
  expect(existsSync(join(pi, "dist/core/other.js"))).toBe(false);
  expect(existsSync(join(pi, "dist/core/other.d.ts"))).toBe(false);
  expect(existsSync(join(pi, "dist/core/export-html/index.js"))).toBe(false);
  for (const kept of [
    "dist/core/export-html/template.js",
    "dist/core/export-html/vendor/marked.min.js",
    "dist/modes/interactive/theme/dark.json",
    "dist/bundle/index.js",
    "dist/bundle/chunks/codemode-worker.js",
  ])
    expect(existsSync(join(pi, kept))).toBe(true);
  // Pi's executables leave; nothing in the browser runtime runs Pi as a process.
  for (const executable of ["cli.js", "cli-runtime.js", "rpc-entry.js"])
    expect(existsSync(join(bundle, executable))).toBe(false);
  expect(existsSync(join(quickjs, "quickjs.wasm"))).toBe(true);
  for (const name of ["bundle-dep", "bundle-dep-child", "required-dep", "shared"]) {
    expect(existsSync(join(modules, name, "package.json"))).toBe(true);
  }

  await rm(join(bundle, "chunks/codemode-worker.js"));
  await expect(prepareBrowserStarterModules(modules, PI_SHIPPED)).rejects.toThrow(
    "browser Pi Codemode worker is missing",
  );
  await writeFile(join(bundle, "chunks/codemode-worker.js"), "export const worker = true;\n");

  await writeFile(
    join(bundle, "chunks/chunk.js"),
    'import "../index.js";\nexport const ready = true;\nconst wasm = () => createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm");\n',
  );
  expect(
    (await reachableEsmCycles(modules)).some(
      (cycle) =>
        cycle.package === "@earendil-works/pi-coding-agent" &&
        cycle.files.includes("dist/bundle/index.js"),
    ),
  ).toBe(true);
  await expect(prepareBrowserStarterModules(modules, PI_SHIPPED)).rejects.toThrow(
    "unbundled ESM cycles",
  );
});

/** A KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `module-unavailable` refusal naming what karstbox lacks. */
function unavailable(feature: string) {
  return expect.objectContaining({
    code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
    params: expect.objectContaining({
      reason: "module-unavailable",
      subject: expect.stringContaining(`${feature} is unavailable in the browser runtime`),
    }),
  });
}

/** A module the browser rebuild cuts. */
const cut = 'export const stream = () => "CUT_MARKER";\n';

/** An installed Pi 1.7.0 under `root` with every module and lazy entry the browser rebuild replaces. */
async function piFixture(root: string): Promise<{ pi: string; files: Record<string, string> }> {
  const modules = join(root, "node_modules");
  const pi = await installed(modules, "@earendil-works/pi-coding-agent", {
    version: "1.7.0",
    type: "module",
  });
  const ai = await installed(modules, "@earendil-works/pi-ai", { type: "module" });
  const hljs = await installed(modules, "highlight.js", { main: "index.js" });
  const undici = await installed(modules, "undici", { main: "index.js" });
  await writeFile(join(hljs, "index.js"), 'module.exports = { marker: "HLJS_MARKER" };\n');
  await writeFile(join(undici, "index.js"), 'exports.install = () => "UNDICI_MARKER";\n');
  const files: Record<string, string> = {
    [join(ai, "dist/api/bedrock-converse-stream.lazy.js")]: "export const bedrock = 1;\n",
    [join(ai, "dist/auth/oauth/load.js")]: "export const oauth = 1;\n",
    [join(ai, "dist/api/mistral-conversations.js")]: cut,
    [join(ai, "dist/api/google-vertex.js")]: cut,
    [join(ai, "dist/api/azure-openai-responses.js")]: cut,
    [join(ai, "dist/api/llama-cpp-classify.js")]: cut,
    [join(ai, "dist/api/lazy.js")]: [
      'export const mistral = () => import("./mistral-conversations.js");',
      'export const vertex = () => import("./google-vertex.js");',
      'export const azure = () => import("./azure-openai-responses.js");',
      'export const llama = () => import("./llama-cpp-classify.js");',
      "",
    ].join("\n"),
    [join(pi, "dist/config.js")]: "export const config = 1;\n",
    [join(pi, "dist/utils/html.js")]:
      'export function decodeHtmlEntityAt(html, index) {\n  return html.startsWith("&lt;", index) ? { text: "<", length: 4 } : undefined;\n}\n',
    [join(pi, "dist/utils/image-resize.js")]: "export const resize = 1;\n",
    [join(pi, "dist/utils/syntax-highlight.js")]:
      'import hljs from "highlight.js";\nexport const highlight = () => hljs.marker;\n',
    [join(pi, "dist/core/http-dispatcher.js")]:
      'import * as undici from "undici";\nexport const configureHttpDispatcher = () => undici.install();\n',
    [join(pi, "dist/core/extensions/jiti-loader.js")]: cut,
    [join(pi, "dist/modes/interactive/components/easter-egg-3d.js")]: cut,
    [join(pi, "dist/shared.js")]: [
      'export { config } from "./config.js";',
      'export { resize } from "./utils/image-resize.js";',
      'export { bedrock } from "@earendil-works/pi-ai/dist/api/bedrock-converse-stream.lazy.js";',
      'export { oauth } from "@earendil-works/pi-ai/dist/auth/oauth/load.js";',
      'export * as lazyApis from "@earendil-works/pi-ai/dist/api/lazy.js";',
      'export { highlight, renderHighlightedHtml } from "./utils/syntax-highlight.js";',
      'export { configureHttpDispatcher } from "./core/http-dispatcher.js";',
      'export const jiti = () => import("./core/extensions/jiti-loader.js");',
      'export const egg = () => import("./modes/interactive/components/easter-egg-3d.js");',
      'export const proxy = () => import("https-proxy-agent");',
      "",
    ].join("\n"),
    [join(pi, "dist/index.js")]: 'export * from "./shared.js";\n',
    // Pi's shipped bundle: entries, `bin.pi`'s shim, a split chunk they import, and lazy entries
    // loaded by path.
    [join(pi, "dist/bundle/cli.js")]: 'import "./cli-runtime.js";\n',
    [join(pi, "dist/bundle/cli-runtime.js")]: 'import "./chunks/old-AAAAAAAA.js";\n',
    [join(pi, "dist/bundle/index.js")]: 'import "./chunks/old-AAAAAAAA.js";\n',
    [join(pi, "dist/bundle/rpc-entry.js")]: 'import "./chunks/old-AAAAAAAA.js";\n',
    [join(pi, "dist/bundle/chunks/old-AAAAAAAA.js")]: "export const old = 1;\n",
    [join(pi, "dist/bundle/chunks/codemode-worker.js")]: "export const worker = 1;\n",
    [join(pi, "dist/bundle/chunks/anthropic.js")]: "export const anthropicOAuth = 1;\n",
    [join(pi, "dist/bundle/chunks/bedrock-converse-stream.js")]: cut,
    [join(pi, "dist/bundle/chunks/radius.js")]: cut,
    [join(pi, "dist/bundle/chunks/kimi-coding.js")]: "export const kimiCodingOAuth = 1;\n",
    [join(pi, "dist/bundle/chunks/meta.js")]: "export const metaOAuth = 1;\n",
    [join(pi, "dist/bundle/chunks/xai.js")]: "export const xaiOAuth = 1;\n",
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, content);
  }
  return { pi, files };
}

it("rebuilds Pi's bundle without highlight.js, undici or karstbox-unreachable modules, once", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-image-pi-rebundle-"));
  roots.push(root);
  const { pi, files } = await piFixture(root);

  const bundle = join(pi, "dist/bundle");
  const bytes = await rebundleBrowserPi(pi);
  expect(bytes.before).toBe(
    Object.entries(files)
      .filter(([path]) => path.startsWith(`${bundle}/`))
      .reduce((sum, [, content]) => sum + content.length, 0),
  );
  expect(bytes.after).toBeGreaterThan(0);
  expect(existsSync(join(bundle, "chunks/old-AAAAAAAA.js"))).toBe(false);
  expect(await readFile(join(bundle, "chunks/codemode-worker.js"), "utf8")).toBe(
    files[join(bundle, "chunks/codemode-worker.js")],
  );
  // The OAuth flows karstbox admits stay as shipped.
  for (const chunk of ["anthropic.js", "kimi-coding.js", "meta.js", "xai.js"]) {
    expect(await readFile(join(bundle, "chunks", chunk), "utf8"), chunk).toBe(
      files[join(bundle, "chunks", chunk)],
    );
  }
  // The rebuild has Pi's library entry only; Pi's executables leave.
  for (const executable of ["cli.js", "cli-runtime.js", "rpc-entry.js"])
    expect(existsSync(join(bundle, executable))).toBe(false);
  const runtime = await import(join(bundle, "index.js"));
  expect(runtime.highlight("a\n\nb", { theme: { default: (line: string) => `[${line}]` } })).toBe(
    "[a]\n\n[b]",
  );
  expect(runtime.renderHighlightedHtml('<span class="hljs-x">&lt;a</span>')).toBe("<a");
  expect(runtime.configureHttpDispatcher()).toBeUndefined();
  expect(() => runtime.configureHttpDispatcher(-1)).toThrow("Invalid HTTP idle timeout");
  // A cut module loads, and refuses on use, naming what karstbox lacks.
  const mistral = await runtime.lazyApis.mistral();
  expect(() => mistral.stream()).toThrow(unavailable("the Mistral API"));
  const vertex = await runtime.lazyApis.vertex();
  expect(() => vertex.streamSimple()).toThrow(unavailable("the Google Vertex API"));
  await expect(runtime.lazyApis.llama().then((api: any) => api.classify())).rejects.toEqual(
    unavailable("the llama.cpp classifier"),
  );
  await expect(runtime.egg().then((egg: any) => egg.playEasterEgg3d())).rejects.toEqual(
    unavailable("the TUI's 3D easter egg"),
  );
  await expect(
    runtime.proxy().then((agent: any) => new agent.HttpsProxyAgent("http://proxy")),
  ).rejects.toEqual(unavailable("an HTTP proxy"));
  const radius = await import(join(bundle, "chunks/radius.js"));
  expect(() => radius.createRadiusOAuth()).toThrow(unavailable("Radius sign-in"));
  const bedrock = await import(join(bundle, "chunks/bedrock-converse-stream.js"));
  expect(() => bedrock.streamSimple()).toThrow(unavailable("the Amazon Bedrock API"));
  for (const file of await readdir(bundle, { recursive: true })) {
    if (!file.endsWith(".js")) continue;
    expect(await readFile(join(bundle, file), "utf8")).not.toMatch(
      /HLJS_MARKER|UNDICI_MARKER|CUT_MARKER/u,
    );
  }

  // A second installation takes this rebuild byte for byte, once this Pi's unbundled output left.
  const other = await installed(join(root, "other"), "@earendil-works/pi-coding-agent", {
    version: "1.7.0",
  });
  await mkdir(join(other, "dist/bundle/chunks"), { recursive: true });
  await writeFile(join(other, "dist/bundle/chunks/stale-BBBBBBBB.js"), "stale();\n");
  await expect(adoptBrowserPiBundle(other, pi)).rejects.toThrow("is not a prepared Pi");
  await rm(join(pi, "dist/config.js"));
  await adoptBrowserPiBundle(other, pi);
  expect(existsSync(join(other, "dist/bundle/chunks/stale-BBBBBBBB.js"))).toBe(false);
  for (const file of await readdir(bundle, { recursive: true })) {
    if (!file.endsWith(".js")) continue;
    expect(await readFile(join(other, "dist/bundle", file))).toEqual(
      await readFile(join(bundle, file)),
    );
  }
  await writeFile(join(pi, "dist/config.js"), files[join(pi, "dist/config.js")]);

  // A Pi without a module or lazy entry the image replaces fails the build instead of shipping it.
  await rm(join(bundle, "chunks/radius.js"));
  await expect(rebundleBrowserPi(pi)).rejects.toThrow(
    "browser Pi lazy entry radius.js is missing; Pi changed",
  );
  await writeFile(join(bundle, "chunks/radius.js"), cut);
  await rm(join(pi, "dist/utils/syntax-highlight.js"));
  await expect(rebundleBrowserPi(pi)).rejects.toThrow(
    "browser Pi module @earendil-works/pi-coding-agent/dist/utils/syntax-highlight.js is missing",
  );
  await writeFile(join(pi, "dist/utils/syntax-highlight.js"), "export const highlight = 1;\n");
  await writeFile(join(pi, "dist/index.js"), 'export { config } from "./config.js";\n');
  await expect(rebundleBrowserPi(pi)).rejects.toThrow("browser Pi rebundle did not reach");
});

it("names the rebuilt Pi's chunks the same in any directory", async () => {
  const bundles: Map<string, Buffer>[] = [];
  for (const prefix of ["karst-image-pi-a-", "karst-image-pi-bb-"]) {
    const root = await mkdtemp(join(tmpdir(), prefix));
    roots.push(root);
    const { pi } = await piFixture(root);
    await rebundleBrowserPi(pi);
    const bundle = join(pi, "dist/bundle");
    const files = new Map<string, Buffer>();
    for (const file of (await readdir(bundle, { recursive: true })).sort())
      if (file.endsWith(".js")) files.set(file, await readFile(join(bundle, file)));
    bundles.push(files);
  }
  // The replaced modules sit in a split chunk, whose name carries esbuild's content hash.
  expect([...bundles[0].keys()].some((file) => /^chunks\/.+-[A-Z0-9]{8}\.js$/u.test(file))).toBe(
    true,
  );
  expect(bundles[1]).toEqual(bundles[0]);
});
