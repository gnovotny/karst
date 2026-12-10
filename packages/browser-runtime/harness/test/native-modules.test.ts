// browser-node's native loader on the real image, in
// Chrome. One program, launched as the browser runtime launches every process (a module thread of
// the image Service Worker, boot.js as its initializer), imports through every path the loader
// owns: package `exports` conditions, CommonJS facades with re-exports, JSON with and without its
// attribute, builtin shims, error modules for unresolvable static imports, call-time resolution of
// dynamic imports, cycles, top-level await, `?query` instances, module hooks, `import.meta`, a
// symlinked package, the image's own lowered files (and the refusal of an in-place one's bytes),
// and a CommonJS entry. A second program runs the release's spell checker, whose dictionary
// loads in a `worker_threads` Worker started by URL beside the checker's chunk.
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { headerTable } from "../../src/headers.js";
import { openHarness, type Harness } from "../src/harness.js";

const NM = "/workspace/nm";
/** The starter's installed copy of the release's in-place `pg-core` (`copies`), at /workspace. */
const STARTER_PG_CORE = "/workspace/node_modules/karst/dist/drizzle/pg-core.js";

/** The program's files: `/workspace` paths and texts. */
const FILES: Record<string, string> = {
  "/workspace/node_modules/esm-pkg/package.json": JSON.stringify({
    name: "esm-pkg",
    type: "module",
    exports: { ".": { require: "./require.cjs", import: "./import.js" } },
  }),
  "/workspace/node_modules/esm-pkg/import.js": 'export const which = "import";\n',
  "/workspace/node_modules/esm-pkg/require.cjs": 'exports.which = "require";\n',
  "/workspace/node_modules/cjs-pkg/package.json": JSON.stringify({ name: "cjs-pkg" }),
  // A getter as TypeScript emits it, which cjs-module-lexer reads as an export.
  "/workspace/node_modules/cjs-pkg/index.js":
    "var inner = { viaDefine: 2 };\nexports.own = 1;\n" +
    'Object.defineProperty(exports, "viaDefine", { enumerable: true, get: function () { return inner.viaDefine; } });\n',
  "/workspace/node_modules/cjs-pkg/reexport.js": 'module.exports = require("./more.js");\n',
  "/workspace/node_modules/cjs-pkg/more.js": 'exports.more = "m";\n',
  "/workspace/real-pkg/package.json": JSON.stringify({
    name: "linked",
    type: "module",
    exports: "./index.js",
  }),
  "/workspace/real-pkg/index.js": "export const obj = {};\n",
  "/workspace/node_modules/karst/package.json": JSON.stringify({ name: "karst", type: "module" }),
  [STARTER_PG_CORE]: 'export const own = "bytes";\n',
  [`${NM}/package.json`]: JSON.stringify({ type: "module" }),
  [`${NM}/data.json`]: '{"a":1}',
  [`${NM}/cycle-a.mjs`]:
    'import { b } from "./cycle-b.mjs";\nexport const a = "A";\nexport function cycle() { return a + b(); }\n',
  [`${NM}/cycle-b.mjs`]:
    'import { a } from "./cycle-a.mjs";\nexport function b() { return "B" + a; }\n',
  [`${NM}/tla.mjs`]:
    'await new Promise((resolve) => setTimeout(resolve, 10));\nexport const t = "tla";\n',
  [`${NM}/meta.mjs`]:
    "export const url = import.meta.url;\nexport const filename = import.meta.filename;\n" +
    "export const dirname = import.meta.dirname;\nexport const main = import.meta.main;\n" +
    'export const resolved = import.meta.resolve("./data.json");\nexport const same = import.meta === import.meta;\n',
  [`${NM}/stack.mjs`]: '\n\nexport function where() { return new Error("here").stack; }\n',
  [`${NM}/counter.mjs`]:
    'import { shared } from "./shared.mjs";\nexport { shared };\nexport const id = Math.random();\n',
  [`${NM}/shared.mjs`]: "export const shared = {};\n",
  [`${NM}/json-no-attr.mjs`]: 'import data from "./data.json";\nexport { data };\n',
  [`${NM}/missing-static.mjs`]: 'import { x } from "no-such-package-static";\nexport { x };\n',
  [`${NM}/lazy-missing.mjs`]: 'export const load = () => import("no-such-package-dynamic");\n',
  [`${NM}/sqlite-static.mjs`]:
    'import { DatabaseSync } from "node:sqlite";\nexport const kind = typeof DatabaseSync;\n',
  [`${NM}/remapped.mjs`]: 'export const value = "remapped";\n',
  [`${NM}/uses-remap.mjs`]: 'export { value } from "virtual:remap";\n',
  [`${NM}/hook-source.mjs`]: 'export const fromHook = "file";\n',
  [`${NM}/frag.mjs`]: "export const id = Math.random();\n",
  [`${NM}/star-missing.mjs`]: 'export * from "no-such-package-star";\n',
  [`${NM}/uses-star.mjs`]: 'import { x } from "./star-missing.mjs";\nexport { x };\n',
  [`${NM}/commented-missing.mjs`]:
    'import { a, /* b, */ c } from "no-such-package-commented";\nexport { a, c };\n',
  [`${NM}/bad-syntax.mjs`]: 'export const s = "unterminated;\n',
  [`${NM}/imports-bad.mjs`]: 'import { s } from "./bad-syntax.mjs";\nexport { s };\n',
  [`${NM}/load-throws.mjs`]: "export const v = 1;\n",
  [`${NM}/imports-load-throws.mjs`]: 'import { v } from "./load-throws.mjs";\nexport { v };\n',
  [`${NM}/hooked.json`]: '{"h":1}',
  [`${NM}/hooked-static.json`]: '{"h":2}',
  [`${NM}/imports-hooked-json.mjs`]:
    'import d from "virtual:json-static" with { type: "json" };\nexport { d };\n',
  [`${NM}/ident.cjs`]: "exports.tag = {};\n",
  [`${NM}/spawned.cjs`]:
    'process.stdout.write(JSON.stringify({ require: typeof require, filename: __filename, more: require("cjs-pkg/more.js").more }));\n',
  [`${NM}/main.mjs`]: String.raw`
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "path";
import { spawn } from "node:child_process";
import { createRequire, registerHooks } from "node:module";
import { queryObjects } from "node:v8";
import { which } from "esm-pkg";
import cjsDefault, { own, viaDefine } from "cjs-pkg";
import { more } from "cjs-pkg/reexport.js";
import data from "./data.json" with { type: "json" };
import { cycle } from "./cycle-a.mjs";
import { t } from "./tla.mjs";
import * as meta from "./meta.mjs";
import { where } from "./stack.mjs";

const caught = (error) => ({ code: error?.code ?? null, message: String(error?.message ?? error) });
const failure = (promise) => promise.then((value) => ({ resolved: Object.keys(value) }), caught);
const results = {};
results.statics = { which, own, viaDefine, more, cjsDefaultOwn: cjsDefault.own, data, cycle: cycle(), t,
  readFileSync: typeof readFileSync, join: join("a", "b") };
try {
  queryObjects(Object);
  results.missingMember = { type: typeof queryObjects, called: "returned" };
} catch (error) {
  results.missingMember = { type: typeof queryObjects, ...caught(error), params: error?.params };
}
results.sqlite = await import("node:sqlite").then((m) => typeof m.DatabaseSync, caught);
results.sqliteStatic = await import("./sqlite-static.mjs").then((m) => m.kind, caught);
results.jsonMissingAttribute = await failure(import("./json-no-attr.mjs"));
results.jsonDynamicNoAttribute = await failure(import("./data.json"));
results.missingStatic = await failure(import("./missing-static.mjs"));
const lazy = await import("./lazy-missing.mjs");
results.missingDynamic = await failure(lazy.load());
const first = await import("./counter.mjs");
const second = await import("./counter.mjs?q=1");
const again = await import("./counter.mjs?q=1");
results.query = { distinct: first.id !== second.id, sameQuery: second === again, sharedImport: first.shared === second.shared };
results.meta = { url: meta.url, filename: meta.filename, dirname: meta.dirname, main: meta.main, resolved: meta.resolved, same: meta.same,
  entryMain: import.meta.main, entryUrl: import.meta.url };
results.stack = where();
symlinkSync("/workspace/real-pkg", "/workspace/node_modules/linked");
const viaLink = await import("linked");
const viaReal = await import("/workspace/real-pkg/index.js");
results.symlink = { same: viaLink.obj === viaReal.obj };
const PG_CORE = "file:///runtime/karst/dist/drizzle/pg-core.js";
const nativeImage = await import(PG_CORE);
const layerImage = await globalThis.__browserRuntime.import(PG_CORE, import.meta.url);
results.image = { same: nativeImage.pgTable === layerImage.pgTable && typeof nativeImage.pgTable === "function" };
// karst/dist is lowered in place: a file holding its lowered text never loads from its bytes, by a
// query, as the starter's copy while the image holds it, or as the late-starter copy.
results.inPlaceQuery = await failure(import(PG_CORE + "?q=1"));
results.inPlaceStarterCopy = await failure(import(${JSON.stringify(STARTER_PG_CORE)}));
results.inPlaceLateStarter = await failure(import("/.browser-runtime/late-starter/node_modules/karst/dist/drizzle/pg-core.js"));
// A file the image lowered from its starter, written at runtime, is refused rather than run as a
// second instance. Its format comes from its syntax.
const manifest = JSON.parse(readFileSync("/runtime/browser/lowered.json", "utf8"));
const PI_CHUNK = manifest.modules
  .find((path) => path.startsWith("starter/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/"));
const piPath = "/workspace/" + PI_CHUNK.slice("starter/".length);
mkdirSync(piPath.slice(0, piPath.lastIndexOf("/")), { recursive: true });
writeFileSync(piPath, "export const x = 1;\n");
results.secondInstance = await failure(import(piPath));
// In-place modules no start of this Worker may have loaded (pg-core's static and dynamic graph).
const reach = new Set();
for (const pending = ["karst/dist/drizzle/pg-core.js"]; pending.length > 0;) {
  const next = pending.pop();
  if (reach.has(next)) continue;
  reach.add(next);
  pending.push(...(manifest.staticImports[next] ?? []), ...(manifest.dynamicImportTargets[next] ?? []));
}
const unreached = manifest.esModules.filter((path) => path.startsWith("karst/dist/") && !reach.has(path));
const starterCopy = (path) => {
  const file = "/workspace/node_modules/" + path;
  mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
  writeFileSync(file, 'export const own = "bytes";\n');
  return file;
};
const resolutions = [];
const resolveOnly = registerHooks({ resolve: (specifier, context, next) => {
  resolutions.push([specifier, context.parentURL]);
  return next(specifier, context);
} });
const importsOf = (parent, from = 0) => resolutions.slice(from).filter(([, p]) => p === parent).map(([s]) => s);
try {
  // With a resolve hook, a twin's file loads from its bytes, and the hook resolves its imports,
  // bare as the original names them.
  const WEB = "file:///runtime/karst/node_modules/seroval-plugins/dist/web.js";
  results.hookedImage = await import(WEB).then((m) => ({ loaded: Object.keys(m).length > 0, hookSaw: importsOf(WEB) }), caught);
  // A file of the lowered pg-core's static graph, evaluated above with it, is that instance, reused
  // as node reuses a module loaded before a hook; the hook does not resolve its imports.
  const pgCoreImport = manifest.staticImports["karst/dist/drizzle/pg-core.js"][0];
  const before = resolutions.length;
  const reused = await import("file:///runtime/" + pgCoreImport);
  const { moduleBase } = JSON.parse(readFileSync("/.browser-runtime/boot.json", "utf8"));
  const lowered = await import(new URL(moduleBase + pgCoreImport, location.href).href);
  results.hookedEvaluatedCopy = { file: pgCoreImport, same: reused === lowered,
    hookSaw: importsOf("file:///runtime/" + pgCoreImport, before) };
  // Not reused: an in-place module that did not run, its starter copy, and a query of one that ran.
  results.hookedInPlace = { file: unreached[0], refusal: await failure(import("file:///runtime/" + unreached[0])) };
  results.hookedStarterCopy = await failure(import(starterCopy(unreached[0])));
  results.hookedInPlaceQuery = await failure(import(PG_CORE + "?h=1"));
} finally {
  resolveOnly.deregister();
}
// A fragment is its own instance; a query spelling the same route URL is refused, coded.
const plain = await import("./frag.mjs");
const fragment = await import("./frag.mjs#a");
results.fragment = { distinct: plain.id !== fragment.id, sameAgain: fragment === await import("./frag.mjs#a"),
  clash: await failure(import("./frag.mjs?%23a")) };
results.starMissing = await failure(import("./uses-star.mjs"));
results.commentedMissing = await failure(import("./commented-missing.mjs"));
results.badSyntax = await failure(import("./bad-syntax.mjs"));
results.badSyntaxStatic = await failure(import("./imports-bad.mjs"));
const ident = await import("./ident.cjs");
results.cjsIdentity = { same: ident.default === createRequire(import.meta.url)("./ident.cjs"), named: ident.tag === ident.default.tag };
// A launched CommonJS entry runs as node's ESM loader runs one: required.
results.spawnedCjs = await new Promise((resolve, reject) => {
  const child = spawn("node", ["/workspace/nm/spawned.cjs"]);
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.once("error", reject);
  child.once("close", (code) => resolve({ code, out: JSON.parse(out) }));
});
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "virtual:remap") return next(new URL("./remapped.mjs", context.parentURL).href, context);
    if (specifier === "virtual:throw") throw Object.assign(new Error("hook refused"), { code: "ERR_TEST_HOOK" });
    // JSON whose resolve names no format: the import's attribute decides how it is fetched.
    if (specifier === "virtual:json") return { url: new URL("./hooked.json", context.parentURL).href, shortCircuit: true };
    if (specifier === "virtual:json-static") return { url: new URL("./hooked-static.json", context.parentURL).href, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith("/hook-source.mjs")) return { format: "module", source: 'export const fromHook = "hook";', shortCircuit: true };
    if (url.endsWith("/load-throws.mjs")) throw Object.assign(new Error("load refused"), { code: "ERR_TEST_LOAD" });
    return next(url, context);
  },
});
try {
  results.hookRemap = await import("virtual:remap").then((m) => m.value, caught);
  results.hookStatic = await import("./uses-remap.mjs").then((m) => m.value, caught);
  results.hookThrow = await failure(import("virtual:throw"));
  results.hookSource = await import("./hook-source.mjs").then((m) => m.fromHook, caught);
  results.hookJson = await import("virtual:json", { with: { type: "json" } }).then((m) => m.default, caught);
  results.hookJsonStatic = await import("./imports-hooked-json.mjs").then((m) => m.d, caught);
  results.loadThrowStatic = await failure(import("./imports-load-throws.mjs"));
  results.loadThrowDynamic = await failure(import("./load-throws.mjs"));
  results.metaResolveHook = import.meta.resolve("virtual:remap");
} finally {
  hooks.deregister();
}
// A karst installed into the folder with its own bytes is not the image's: its files load from them.
writeFileSync("/workspace/node_modules/.karst-install.json", JSON.stringify({ schema: "karst.node-modules-install.v1",
  image: "another-image", held: [], lockfile: null }));
results.installedKarst = await import(starterCopy(unreached[1])).then((m) => m.own, caught);
process.stdout.write("NATIVE_MODULES:" + JSON.stringify(results) + "\n");
`,
};

/**
 * Imports the release chunk that exports `createSpellChecker` (hashed name, found by its export),
 * checks one message, closes the checker, then shows the process still runs.
 */
const SPELLING_FILES: Record<string, string> = {
  [`${NM}/package.json`]: JSON.stringify({ type: "module" }),
  [`${NM}/spelling.mjs`]: String.raw`
import { readdirSync, readFileSync } from "node:fs";

const DIST = "/runtime/karst/dist/";
const chunk = readdirSync(DIST).find((name) => name.endsWith(".js") &&
  /export\{[^}]*\bcreateSpellChecker\b/u.test(readFileSync(DIST + name, "utf8")));
const { createSpellChecker } = await import("file://" + DIST + chunk);
const checker = createSpellChecker();
const result = await checker.check({ message: "a colection of tasks" });
await checker.close();
await new Promise((resolve) => setTimeout(resolve, 10));
process.stdout.write("SPELLING:" + JSON.stringify({ chunk, result, alive: true }) + "\n");
`,
};

interface Run {
  readonly exit: {
    readonly code: number | null;
    readonly signal: string | null;
    readonly error: string | null;
  };
  readonly stdout: string;
  readonly stderr: string;
  readonly stats: readonly {
    readonly thread: string;
    readonly modules: number;
    readonly bytes: number;
    readonly lowerMs: number;
  }[];
}

describe("browser-node's native module loader on the image", () => {
  let harness: Harness;

  beforeAll(async () => {
    let version = "";
    harness = await openHarness({
      image: true,
      originMode: "separate",
      embedding: false,
      expected: (origins) => headerTable(origins, {}, "separate"),
      webRoots: [fileURLToPath(new URL("../runtime", import.meta.url))],
      karstbox: () => ({ imageVersion: version }),
    });
    version = harness.boot!.version;
    await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
  }, 1_200_000);

  afterAll(async () => {
    await harness?.close();
  });

  it("loads a program's modules natively, as node would", async () => {
    const failed: string[] = [];
    harness.page.context().on("response", (response) => {
      if (response.status() >= 400) failed.push(`${response.status()} ${response.url()}`);
    });
    const run = (await harness.page.evaluate(
      `import('/host/native-modules-page.js').then((page) => page.run(${JSON.stringify({
        imageVersion: harness.boot!.version,
        files: FILES,
        entry: `${NM}/main.mjs`,
      })}))`,
    )) as Run;
    const line = /^NATIVE_MODULES:(\{.*\})$/mu.exec(run.stdout);
    expect(
      line,
      `${JSON.stringify(run)}\n${failed.join("\n")}\n${harness.log.join("\n")}`,
    ).not.toBeNull();
    expect(run.exit).toEqual({ code: 0, signal: null, error: null });
    const results = JSON.parse(line![1]!);

    // Static imports: `import` condition, CommonJS names (one re-exported), JSON, a cycle, TLA, builtins.
    expect(results.statics).toEqual({
      which: "import",
      own: 1,
      viaDefine: 2,
      more: "m",
      cjsDefaultOwn: 1,
      data: { a: 1 },
      cycle: "ABA",
      t: "tla",
      readFileSync: "function",
      join: "a/b",
    });
    // A builtin that exists only with the scheme reaches its shim by that id, dynamically and statically;
    // browser-node has no `node:sqlite`, so the shim refuses with the coded error naming it.
    const noSqlite = {
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      message:
        "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser Node layer cannot provide module-unavailable node:sqlite",
    };
    expect(results.sqlite).toEqual(noSqlite);
    expect(results.sqliteStatic).toEqual(noSqlite);
    // A member browser-node's `node:v8` lacks is a function through the shim, refusing when called.
    expect(results.missingMember).toEqual({
      type: "function",
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      message:
        "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser Node layer cannot provide member-unavailable v8.queryObjects",
      params: {
        component: "browser-node-layer",
        reason: "member-unavailable",
        subject: "v8.queryObjects",
      },
    });
    // JSON without its attribute: a static import's module fails to evaluate, a dynamic one rejects.
    expect(results.jsonMissingAttribute).toMatchObject({ code: "ERR_IMPORT_ATTRIBUTE_MISSING" });
    expect(results.jsonDynamicNoAttribute).toMatchObject({ code: "ERR_IMPORT_ATTRIBUTE_MISSING" });
    // An unresolvable static import fails its importer with node's code; a dynamic one, only when called.
    expect(results.missingStatic).toMatchObject({
      code: "ERR_MODULE_NOT_FOUND",
      message: expect.stringContaining("no-such-package-static"),
    });
    expect(results.missingDynamic).toMatchObject({
      code: "ERR_MODULE_NOT_FOUND",
      message: expect.stringContaining("no-such-package-dynamic"),
    });
    // `?q` is a second instance, whose own imports are the first's.
    expect(results.query).toEqual({ distinct: true, sameQuery: true, sharedImport: true });
    expect(results.meta).toEqual({
      url: `file://${NM}/meta.mjs`,
      filename: `${NM}/meta.mjs`,
      dirname: NM,
      main: false,
      resolved: `file://${NM}/data.json`,
      same: true,
      entryMain: true,
      entryUrl: `file://${NM}/main.mjs`,
    });
    // Stack frames name the file and its line.
    expect(results.stack).toContain(`file://${NM}/stack.mjs:3:`);
    expect(results.symlink).toEqual({ same: true });
    // An image file imported by its file URL is the image's own instance.
    expect(results.image).toEqual({ same: true });
    // A file holding an in-place module's lowered text is refused rather than loaded from its bytes.
    const inPlace = (path: string) => ({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      message: `KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser runtime cannot provide lowered-in-place ${path}`,
    });
    const PG_CORE = "/runtime/karst/dist/drizzle/pg-core.js";
    expect(results.inPlaceQuery).toEqual(inPlace(PG_CORE));
    expect(results.inPlaceStarterCopy).toEqual(inPlace(STARTER_PG_CORE));
    expect(results.inPlaceLateStarter).toEqual(
      inPlace("/.browser-runtime/late-starter/node_modules/karst/dist/drizzle/pg-core.js"),
    );
    expect(results.hookedInPlace.refusal).toEqual(
      inPlace(`/runtime/${results.hookedInPlace.file}`),
    );
    expect(results.hookedStarterCopy).toEqual(
      inPlace(`/workspace/node_modules/${results.hookedInPlace.file}`),
    );
    expect(results.hookedInPlaceQuery).toEqual(inPlace(PG_CORE));
    // The starter's copy loads from its bytes once the image no longer holds the package.
    expect(results.installedKarst).toBe("bytes");
    // Hooks: a remap, for a dynamic and a static import; a coded throw; a load hook's source.
    expect(results.hookRemap).toBe("remapped");
    expect(results.hookStatic).toBe("remapped");
    expect(results.hookThrow).toMatchObject({ code: "ERR_TEST_HOOK", message: "hook refused" });
    expect(results.hookSource).toBe("hook");
    // JSON a resolve hook names without a format, fetched as JSON by its attribute, dynamically and statically.
    expect(results.hookJson).toEqual({ h: 1 });
    expect(results.hookJsonStatic).toEqual({ h: 2 });
    // A load hook's throw fails the static importer and the dynamic import with its coded error.
    expect(results.loadThrowStatic).toMatchObject({
      code: "ERR_TEST_LOAD",
      message: "load refused",
    });
    expect(results.loadThrowDynamic).toMatchObject({
      code: "ERR_TEST_LOAD",
      message: "load refused",
    });
    expect(results.metaResolveHook).toBe(`file://${NM}/remapped.mjs`);
    // The image's identity rule refuses a second instance of a file it lowered from its starter.
    expect(results.secondInstance).toMatchObject({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      message: expect.stringContaining(
        "second-module-instance /workspace/node_modules/@earendil-works/pi-coding-agent/",
      ),
    });
    // With a hook registered, a twin's file loads from its bytes, its bare imports through the
    // hook, unless the Worker evaluated its lowered copy: that instance is reused.
    expect(results.hookedImage).toEqual({
      loaded: true,
      // seroval-plugins 1.8 imports seroval's subpaths (`seroval/shared`, `seroval/validator`).
      hookSaw: expect.arrayContaining([expect.stringMatching(/^seroval(?:\/|$)/u)]),
    });
    expect(results.hookedEvaluatedCopy).toEqual({
      file: expect.stringMatching(/^karst\/dist\/drizzle\//u),
      same: true,
      hookSaw: [],
    });
    // `#a` is its own instance. Node would load `?%23a` as a third; its route URL is `#a`'s, so it is refused.
    expect(results.fragment).toEqual({
      distinct: true,
      sameAgain: true,
      clash: expect.objectContaining({ code: "ERR_BROWSER_NODE_MODULE_URL" }),
    });
    // Failures reach the importer coded, never as a link SyntaxError: a bare star re-export of a
    // missing package, an import list with a comment, and a source es-module-lexer rejects.
    expect(results.starMissing).toMatchObject({
      code: "ERR_MODULE_NOT_FOUND",
      message: expect.stringContaining("no-such-package-star"),
    });
    expect(results.commentedMissing).toMatchObject({ code: "ERR_MODULE_NOT_FOUND" });
    expect(results.badSyntax).toMatchObject({ code: "ERR_BROWSER_NODE_ESM_LEX" });
    expect(results.badSyntaxStatic).toMatchObject({ code: "ERR_BROWSER_NODE_ESM_LEX" });
    // One CommonJS record behind the facade and `require`.
    expect(results.cjsIdentity).toEqual({ same: true, named: true });
    expect(results.spawnedCjs).toEqual({
      code: 0,
      out: { require: "function", filename: `${NM}/spawned.cjs`, more: "m" },
    });

    // Both processes loaded modules over their own routes.
    expect(run.stats.length).toBeGreaterThanOrEqual(2);
    expect(run.stats.reduce((sum, row) => sum + row.modules, 0)).toBeGreaterThan(20);
  }, 600_000);

  it("runs the release's spell checker, its dictionary in a Worker thread", async () => {
    const run = (await harness.page.evaluate(
      `import('/host/native-modules-page.js').then((page) => page.run(${JSON.stringify({
        imageVersion: harness.boot!.version,
        files: SPELLING_FILES,
        entry: `${NM}/spelling.mjs`,
        // The checker's chunk loads the browser platform, which runs only under the image's boot profile.
        env: {
          KARST_RUNTIME_PROFILE: "browser-runtime",
          KARST_RUNTIME_BOOT_CONFIG: "/runtime/boot.json",
          KARST_RUNTIME_IMAGE_VERSION: harness.boot!.version,
        },
      })}))`,
    )) as Run;
    const line = /^SPELLING:(\{.*\})$/mu.exec(run.stdout);
    expect(line, `${JSON.stringify(run)}\n${harness.log.join("\n")}`).not.toBeNull();
    // The process ran on after the checker closed its Worker, and exited cleanly.
    expect(run.exit).toEqual({ code: 0, signal: null, error: null });
    expect(JSON.parse(line![1]!)).toEqual({
      chunk: expect.stringMatching(/\.js$/u),
      result: {
        text: "a collection of tasks",
        changes: [{ word: "colection", replacement: "collection", reason: "common misspelling" }],
        questions: [],
        decideFailed: false,
      },
      alive: true,
    });
  }, 300_000);
});
