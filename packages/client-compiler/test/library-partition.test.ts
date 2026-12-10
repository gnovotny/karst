import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";

import { hashCanonicalId } from "@karst/crypto";
import {
  clientModuleUrl,
  releaseModuleUrl,
  ecosystemLibraryIdsFromBytes,
  libraryLinkLimitsFromBytes,
  libraryLinkRootUrls,
  libraryLinkPreloadsFromBytes,
  libraryLinkWildcardFromBytes,
} from "@karst/atlas";

import { memoryFileStore } from "@karst/dependencies/files";
import { diskFileStore } from "@karst/dependencies/files-node";
import { parseLockfile, type Lockfile } from "@karst/dependencies/lockfile";
import type { VendorLock } from "@karst/dependencies/vendor";

import {
  ClientCompileError,
  ClientHeldExportError,
  ClientInstalledPackageError,
} from "../src/compile/contracts.js";
import {
  InstalledPackages,
  lockInstancesOf,
  type InstalledPackagesSource,
} from "../src/compile/installed-packages.js";
import {
  compileLibraryExtension,
  decodeLibraryExtension,
  encodeLibraryExtension,
  libraryExtensionCandidates,
  libraryExtensionCandidatesFor,
} from "../src/compile/library-extension.js";
import { lazyModuleDeclarations } from "../src/compile/lazy-module-assets.js";
import { libraryLinkClosureUrls } from "../src/compile/library-link-closure.js";
import { clientHostBindingOf } from "../src/compile/application-interpreter.js";
import { rewriteSpecifiers } from "../src/compile/specifier-rewrite.js";
import {
  compiledContent,
  compileLibraryPartition,
  decodeLibraryPartition,
  encodeLibraryPartition,
  joinLibraryRecord,
  libraryLinkModules,
  libraryLinkAssets,
  libraryPartitionClosure,
  libraryPartitionLink,
  libraryPartitionSpecifierUrls,
  type ContentFacts,
  type LibraryPartition,
} from "../src/compile/library-partition.js";

/**
 * An installed package fixture: the package `name` with `sources`, exporting `entries` (subpath
 * key to file) as `<name>/<key>`.
 */
type Fixture = Readonly<{
  name: string;
  sources: Record<string, string>;
  entries: Record<string, string>;
}>;

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const libraryHash = hashCanonicalId("b3:", encode("export {};\n"));
// The base library names the fixtures import: `createSignal`, and what `jsxpkg`'s JSX compiles to.
const library = {
  hash: libraryHash,
  url: releaseModuleUrl(libraryHash),
  exports: ["createSignal", "getNextElement", "template"],
};
const compiler = "test-compiler";
const ROOT = "/project";

/** A record with its index line rewritten; offsets count from the first byte after that line. */
function withIndex<T>(record: Uint8Array, change: (index: T) => void): Uint8Array {
  const newline = record.indexOf(0x0a);
  const index = JSON.parse(decode(record.subarray(0, newline))) as T;
  change(index);
  return joinLibraryRecord(index, [record.subarray(newline + 1)]);
}

/** One installed package: its manifest fields and files. */
interface Package {
  readonly version?: string;
  readonly type?: "module" | "commonjs";
  readonly exports?: unknown;
  readonly main?: string;
  readonly sideEffects?: unknown;
  readonly browser?: unknown;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
  /** Installed but absent from the lockfile. */
  readonly unlocked?: boolean;
  /** Declared and locked by this `https:` tarball URL rather than by its version. */
  readonly tarball?: string;
}

/**
 * A project root with `packages` installed by npm location (`name`, or `outer/node_modules/name`
 * for a nested copy) and the npm lockfile that records them.
 */
function installed(
  packages: Readonly<Record<string, Package>>,
  files: Readonly<Record<string, string>> = {},
): { source: InstalledPackagesSource; lockfile: Lockfile } {
  const entries: Record<string, string> = { ...files };
  const rows: Record<string, Record<string, unknown>> = {
    "": { name: "app", version: "0.0.0", dependencies: {} },
  };
  for (const [location, pkg] of Object.entries(packages)) {
    const name = location.split("/node_modules/").at(-1)!;
    const version = pkg.version ?? "1.0.0";
    const directory = `${ROOT}/node_modules/${location}`;
    entries[`${directory}/package.json`] = JSON.stringify({
      name,
      version,
      type: pkg.type ?? "module",
      ...(pkg.exports === undefined ? {} : { exports: pkg.exports }),
      ...(pkg.main === undefined ? {} : { main: pkg.main }),
      ...(pkg.sideEffects === undefined ? {} : { sideEffects: pkg.sideEffects }),
      ...(pkg.browser === undefined ? {} : { browser: pkg.browser }),
      ...(pkg.dependencies === undefined ? {} : { dependencies: pkg.dependencies }),
    });
    for (const [file, source] of Object.entries(pkg.files))
      entries[`${directory}/${file}`] = source;
    if (pkg.unlocked === true) continue;
    rows[`node_modules/${location}`] = {
      version,
      ...(pkg.tarball === undefined ? {} : { resolved: pkg.tarball }),
      integrity: `sha512-${name}-${version}`,
      ...(pkg.dependencies === undefined ? {} : { dependencies: pkg.dependencies }),
    };
    if (!location.includes("/node_modules/"))
      (rows[""]!.dependencies as Record<string, string>)[name] = pkg.tarball ?? version;
  }
  const lockfile = parseLockfile({
    "package-lock.json": encode(
      JSON.stringify({
        name: "app",
        version: "0.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: rows,
      }),
    ),
  })!;
  return { source: { files: memoryFileStore(entries), root: ROOT }, lockfile };
}

const packageOf = (fixture: Fixture): Package => ({
  exports: Object.fromEntries(
    Object.entries(fixture.entries).map(([key, file]) => [`./${key}`, `./${file}`]),
  ),
  files: fixture.sources,
});
const specifierOf = (fixture: Fixture, key: string) => `${fixture.name}/${key}`;

/** The partition of the fixture's package, compiled from its installed files. */
function compileFixture(
  fixture: Fixture,
  base: { hash: string; url: string } = library,
  extra: Readonly<Record<string, Package>> = {},
  compilerId = compiler,
): Promise<LibraryPartition> {
  const { source } = installed({ [fixture.name]: packageOf(fixture), ...extra });
  return compileLibraryPartition({
    compiler: compilerId,
    source,
    packages: [fixture.name],
    library: base,
  });
}
const compiled = new Map<string, Promise<LibraryPartition>>();
/** `compileFixture`, once per distinct input in this file. */
function partitionOf(...args: Parameters<typeof compileFixture>): Promise<LibraryPartition> {
  const key = JSON.stringify(args);
  const known = compiled.get(key);
  if (known !== undefined) return known;
  const built = compileFixture(...args);
  compiled.set(key, built);
  return built;
}

const directory = mkdtempSync(join(tmpdir(), "karst-library-partition-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
/** Serves module URLs from memory in a fresh Node process, so each observation has its own graph. */
const RUNNER = `
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
const { modules, lazy, resolver, script } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const sources = new Map(modules);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("/")) return { url: "karst-test:" + specifier, shortCircuit: true };
    if (specifier.startsWith(".") && context.parentURL?.startsWith("karst-test:")) {
      return { url: new URL(specifier, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith("karst-test:")) return next(url, context);
    const source = sources.get(url.slice("karst-test:".length));
    if (source === undefined) throw new Error("no module " + url);
    return { format: "module", source, shortCircuit: true };
  },
});
globalThis.__order = [];
if (resolver !== null) (await import(resolver)).register(lazy);
const run = new (Object.getPrototypeOf(async () => {}).constructor)("load", script);
process.stdout.write(JSON.stringify(await run((url) => import(url))));
`;
writeFileSync(join(directory, "runner.mjs"), RUNNER);
let runs = 0;
function observe(
  modules: ReadonlyMap<string, string>,
  script: string,
  partition?: LibraryPartition,
): unknown {
  const input = join(directory, `run-${runs++}.json`);
  writeFileSync(
    input,
    JSON.stringify({
      modules: [...modules],
      lazy: partition?.lazy ?? [],
      resolver: partition === undefined ? null : partition.resolver.url,
      script,
    }),
  );
  return JSON.parse(
    execFileSync(process.execPath, [join(directory, "runner.mjs"), input], { encoding: "utf8" }),
  );
}

function nativeModules(fixture: Fixture): Map<string, string> {
  return new Map(
    Object.entries(fixture.sources).map(([file, source]) => [
      `/native/${fixture.name}/${file}`,
      source,
    ]),
  );
}
function partitionModules(partition: LibraryPartition): Map<string, string> {
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return new Map([
    [partition.resolver.url, decode(partition.resolver.bytes)],
    ...[...partition.modules.values()].map((module) => [module.url, decode(module.bytes)] as const),
  ]);
}
const rootUrl = (partition: LibraryPartition, specifier: string) =>
  partition.roots.find((root) => root.specifier === specifier)!.url;

/**
 * Runs `script` against the native fixture files and against the partition. `entry(key)` returns
 * the entry's namespace: the native module, or the partition root's.
 */
async function differential(
  fixture: Fixture,
  script: string,
): Promise<{ native: unknown; partition: unknown }> {
  const partition = await partitionOf(fixture);
  const native = JSON.stringify(
    Object.fromEntries(
      Object.entries(fixture.entries).map(([key, file]) => [
        key,
        `/native/${fixture.name}/${file}`,
      ]),
    ),
  );
  const roots = JSON.stringify(
    Object.fromEntries(
      Object.keys(fixture.entries).map((key) => [
        key,
        rootUrl(partition, specifierOf(fixture, key)),
      ]),
    ),
  );
  return {
    native: observe(
      nativeModules(fixture),
      `const urls = ${native}; const entry = async (name) => load(urls[name]);\n${script}`,
    ),
    partition: observe(
      partitionModules(partition),
      `const urls = ${roots}; const entry = async (name) => load(urls[name]);\n${script}`,
      partition,
    ),
  };
}

// `button.js` and `theme.js` are shared with other roots, so without the core group each would
// be its own chunk; `chart-impl.js` is reached only through `import()`.
const catalog: Fixture = {
  name: "karst",
  entries: { catalog: "index.js", button: "button.js", other: "other.js" },
  sources: {
    "index.js":
      'export { Button } from "./button.js"; export { Card } from "./card.js"; export { Chart } from "./chart.js";',
    "button.js":
      'import { theme } from "./theme.js"; globalThis.__order.push("button"); export const Button = "button-" + theme;',
    "card.js":
      'import { theme } from "./theme.js"; globalThis.__order.push("card"); export const Card = "card-" + theme;',
    "theme.js": 'globalThis.__order.push("theme"); export const theme = "t";',
    "chart.js":
      'export async function Chart() { return (await import("./chart-impl.js")).render(); }',
    "chart-impl.js":
      'import { theme } from "./theme.js"; globalThis.__order.push("chart"); export function render() { return "chart-" + theme; }',
    "other.js": 'import { theme } from "./theme.js"; export const other = theme;',
  },
};
const order: Fixture = {
  name: "ordered-dag",
  entries: { a: "a.js", b: "b.js" },
  sources: {
    "before.js": 'globalThis.__order.push("before");',
    "shared.js": 'globalThis.__order.push("shared"); export const shared = "shared";',
    "a.js":
      'import "./before.js"; import { shared } from "./shared.js"; globalThis.__order.push("a"); export const a = shared;',
    "b.js":
      'import { shared } from "./shared.js"; globalThis.__order.push("b"); export const b = shared;',
  },
};

describe("library partition", () => {
  test("keeps native initialization order when a second root joins the document", async () => {
    // Default chunking runs `shared` before `before`; strict execution order keeps ESM order.
    for (const script of [
      'await entry("a"); return globalThis.__order;',
      'await entry("b"); return globalThis.__order;',
      'await entry("b"); await entry("a"); return globalThis.__order;',
    ]) {
      const { native, partition } = await differential(order, script);
      expect(partition).toEqual(native);
    }
    expect(
      (await differential(order, 'await entry("b"); await entry("a"); return globalThis.__order;'))
        .native,
    ).toEqual(["shared", "b", "before", "a"]);
  });

  test("shares one module instance between roots and keeps circular imports live", async () => {
    const overlap: Fixture = {
      name: "overlapping-dag",
      entries: { left: "left.js", right: "right.js" },
      sources: {
        "state.js":
          "export let count = 0; export const context = {}; export function bump() { count++; }",
        "left.js": 'export { count, context, bump } from "./state.js";',
        "right.js": 'export { count as otherCount, context as otherContext } from "./state.js";',
      },
    };
    const shared = await differential(
      overlap,
      `const left = await entry("left"), right = await entry("right");
      const before = [left.count, right.otherCount]; left.bump();
      return { before, after: [left.count, right.otherCount], same: left.context === right.otherContext };`,
    );
    expect(shared.partition).toEqual(shared.native);
    expect(shared.native).toEqual({ before: [0, 0], after: [1, 1], same: true });
    const cycle: Fixture = {
      name: "circular",
      entries: { a: "a.js", b: "b.js" },
      sources: {
        "a.js":
          'import { b } from "./b.js"; globalThis.__order.push("a"); export let a = "a"; export function read() { return b; }',
        "b.js":
          'import { a } from "./a.js"; globalThis.__order.push("b"); export let b = "b"; export function read() { return a; }',
      },
    };
    for (const name of ["a", "b"]) {
      const { native, partition } = await differential(
        cycle,
        `const value = await entry(${JSON.stringify(name)}); return { order: globalThis.__order, read: value.read() };`,
      );
      expect(partition).toEqual(native);
    }
  });

  test("loads a dynamic import on call, including one that statically imports its importer", async () => {
    const dynamic: Fixture = {
      name: "dynamic-dag",
      entries: { main: "main.js" },
      sources: {
        "main.js":
          'globalThis.__order.push("eager"); export async function load() { return (await import("./lazy.js")).lazy; }',
        "lazy.js": 'globalThis.__order.push("lazy"); export const lazy = "loaded";',
      },
    };
    const back: Fixture = {
      name: "dynamic-back-edge",
      entries: { main: "a.js" },
      sources: {
        "a.js":
          'globalThis.__order.push("a"); export const a = "a"; export async function load() { return (await import("./l.js")).l; }',
        "l.js":
          'import { a } from "./a.js"; globalThis.__order.push("l"); export const l = a + "-l";',
      },
    };
    for (const fixture of [dynamic, back]) {
      const { native, partition } = await differential(
        fixture,
        `const main = await entry("main");
        const before = [...globalThis.__order]; const value = await main.load(); return { before, after: globalThis.__order, value };`,
      );
      expect(partition).toEqual(native);
    }
    const partition = await partitionOf(back);
    expect(partition.lazy).toHaveLength(1);
    const [[, lazyUrl]] = partition.lazy;
    // The lazy chunk is outside the eager closure and is addressed through the resolver.
    expect(
      libraryPartitionClosure(partition, [rootUrl(partition, "dynamic-back-edge/main")]).has(
        lazyUrl,
      ),
    ).toBe(false);
    expect(decode(partition.modules.get(lazyUrl)!.bytes)).not.toContain("__karst_lazy_url$");
  });

  test("a root's literal import() of another root is a lazy edge to one instance, in either load order", async () => {
    // The shape of `karst/helm` and `karst/helm/panel`: the generated root loads the panel after its
    // first render, and the shell loads the panel's root directly.
    const helm: Fixture = {
      name: "karst",
      entries: {
        catalog: "catalog.js",
        chat: "chat.js",
        helm: "helm/index.js",
        "helm/panel": "helm/panel.js",
      },
      sources: {
        "catalog.js": 'globalThis.__order.push("catalog"); export const catalogState = {};',
        "chat.js": 'globalThis.__order.push("chat"); export const chatState = {};',
        "helm/index.js":
          'globalThis.__order.push("helm"); export const loadPanel = () => import("karst/helm/panel");',
        "helm/panel.js":
          'import { catalogState } from "karst/catalog"; import { chatState } from "karst/chat";\n' +
          'globalThis.__order.push("panel"); export const panelState = {}; export { catalogState, chatState };',
      },
    };
    const partition = await partitionOf(helm);
    const helmRoot = rootUrl(partition, "karst/helm");
    const panelRoot = rootUrl(partition, "karst/helm/panel");
    const closure = libraryPartitionClosure(partition, [helmRoot]);
    expect(closure.has(panelRoot)).toBe(false);
    expect(partition.modules.get(helmRoot)!.lazyImports).toHaveLength(1);
    for (const url of closure) {
      const text = decode(partition.modules.get(url)!.bytes);
      expect(text).not.toMatch(/`(?:panel|catalog|chat)`/u);
    }
    const urls = JSON.stringify(
      Object.fromEntries(
        Object.keys(helm.entries).map((key) => [key, rootUrl(partition, specifierOf(helm, key))]),
      ),
    );
    const run = (script: string) =>
      observe(
        partitionModules(partition),
        `const urls = ${urls}; const entry = (name) => load(urls[name]);\n${script}`,
        partition,
      );
    expect(
      run(`const shell = await entry("helm/panel"); const app = await entry("helm");
      const lazy = await app.loadPanel();
      return { order: globalThis.__order, panel: shell.panelState === lazy.panelState,
        catalog: shell.catalogState === lazy.catalogState, chat: shell.chatState === lazy.chatState };`),
    ).toEqual({
      order: ["catalog", "chat", "panel", "helm"],
      panel: true,
      catalog: true,
      chat: true,
    });
    expect(
      run(`const app = await entry("helm"); const before = [...globalThis.__order];
      const lazy = await app.loadPanel(); const shell = await entry("helm/panel");
      const direct = await entry("catalog");
      return { before, order: globalThis.__order, panel: shell.panelState === lazy.panelState,
        catalog: direct.catalogState === lazy.catalogState };`),
    ).toEqual({
      before: ["helm"],
      order: ["helm", "catalog", "chat", "panel"],
      panel: true,
      catalog: true,
    });
  });

  test("a held facade moves no boundary of a dynamic entry that only fronts a shared module", async () => {
    // The panel's module sits in a shared chunk, so its dynamic-entry chunk holds no module of its
    // own, like the Rolldown helpers' chunk; the check of the pinned layout keeps them apart.
    const { source } = installed({
      karst: {
        dependencies: { held: "1.0.0" },
        exports: {
          "./catalog": "./catalog.js",
          "./helm": "./helm/index.js",
          "./helm/panel": "./helm/panel.js",
        },
        files: {
          "catalog.js": 'import { count } from "held"; export const catalogState = { count };',
          "helm/index.js": 'export const loadPanel = () => import("karst/helm/panel");',
          "helm/panel.js":
            'import { catalogState } from "karst/catalog"; export const panelState = { catalogState };',
        },
      },
      held: {
        files: { "index.js": "let calls = 0;\nexport function count() { return ++calls; }\n" },
      },
    });
    const partition = await compileLibraryPartition({
      compiler,
      source,
      packages: ["karst"],
      library,
    });
    expect(partition.held.map(({ file }) => file)).toEqual(["held@1.0.0:index.js"]);
    expect(partition.lazy).toHaveLength(1);
  });

  test("groups the catalog's shared static closure into one core module and keeps its lazy parts out", async () => {
    const partition = await partitionOf(catalog);
    expect(partition.roots.map(({ specifier }) => specifier)).toEqual([
      "karst/button",
      "karst/catalog",
      "karst/other",
    ]);
    const closure = libraryPartitionClosure(partition, [rootUrl(partition, "karst/catalog")]);
    const texts = [...closure].map((url) => decode(partition.modules.get(url)!.bytes));
    // The root facade, the Rolldown helpers and one core module holding both shared files.
    expect(closure.size).toBe(3);
    const holds = (text: string, value: string) =>
      new RegExp(`["'\`]${value}["'\`]`, "u").test(text);
    expect(texts.filter((text) => holds(text, "button") && holds(text, "theme"))).toHaveLength(1);
    expect(texts.some((text) => holds(text, "chart"))).toBe(false);
    expect(partition.lazy).toHaveLength(1);
    expect(partition.packages).toEqual(["karst@1.0.0"]);
    const { native, partition: chunked } = await differential(
      catalog,
      `const c = await entry("catalog");
      const values = [c.Button, c.Card, await c.Chart()]; return { values, order: globalThis.__order };`,
    );
    expect(chunked).toEqual(native);
    expect(native).toEqual({
      values: ["button-t", "card-t", "chart-t"],
      order: ["theme", "button", "card", "chart"],
    });
  });

  test("a karst subpath beside the catalog, such as karst/catalog/logic, is a root of its own outside the core group", async () => {
    const withLogic: Fixture = {
      ...catalog,
      entries: { ...catalog.entries, "catalog/logic": "logic.js" },
      sources: {
        ...catalog.sources,
        "logic.js": "export const filterBarWhere = (where) => where;",
      },
    };
    const partition = await partitionOf(withLogic);
    expect(partition.roots.map(({ specifier }) => specifier)).toContain("karst/catalog/logic");
    const logic = libraryPartitionLink(partition, ["karst/catalog/logic"]);
    expect([...logic.urls.keys()]).toEqual(["karst/catalog/logic"]);
    // Loading the helpers loads none of the catalog's core group.
    const closure = libraryPartitionClosure(partition, [rootUrl(partition, "karst/catalog/logic")]);
    expect(
      [...closure].some((url) => decode(partition.modules.get(url)!.bytes).includes("button")),
    ).toBe(false);
  });

  test("links a revision to the roots it imports and the lazy modules they reach, and nothing else", async () => {
    const partition = await partitionOf(catalog);
    const button = libraryPartitionLink(partition, ["solid-js", "karst/button"]);
    expect([...button.urls]).toEqual([["karst/button", rootUrl(partition, "karst/button")]]);
    expect(ecosystemLibraryIdsFromBytes(button.module.bytes)).toEqual({
      "karst/button": partition.libraryIds["karst/button"],
    });
    const lazyUrl = partition.lazy[0]![1];
    expect(button.closure.some((module) => module.url === lazyUrl)).toBe(false);
    const linked = libraryPartitionLink(partition, ["karst/catalog", "karst/button"]);
    expect(linked.closure.some((module) => module.url === lazyUrl)).toBe(true);
    expect(linked.closure.map((module) => module.url)).toEqual(
      [...linked.closure.map((module) => module.url)].sort(),
    );
    // Only the link module and its closure are served, and the link module registers the lazy table.
    const served = new Map([
      [linked.module.url, decode(linked.module.bytes)],
      ...linked.closure.map((module) => [module.url, decode(module.bytes)] as const),
    ]);
    expect(
      observe(
        served,
        `const c = await load(${JSON.stringify(linked.module.url)});
      return [c.Button, c.Card, await c.Chart()];`,
      ),
    ).toEqual(["button-t", "card-t", "chart-t"]);
    expect(libraryPartitionLink(partition, ["karst/button"]).module.hash).toBe(button.module.hash);
    // Authored imports bind roots read from the link, so a specifier keeps its URL across rosters.
    expect(libraryLinkRootUrls(button.module.bytes)).toEqual(button.urls);
    expect(libraryLinkRootUrls(linked.module.bytes)).toEqual(linked.urls);
    expect(libraryLinkRootUrls(linked.module.bytes)?.get("karst/button")).toBe(
      button.urls.get("karst/button"),
    );
    expect(libraryLinkRootUrls(partition.resolver.bytes)).toBeUndefined();
    expect(libraryLinkModules(partition, linked.module)).toEqual(linked.closure);
    // A reader without the partition finds the same closure from the published bytes alone.
    for (const link of [button, linked]) {
      const published = new Map(link.closure.map((module) => [module.url, module.bytes]));
      expect(
        [...libraryLinkClosureUrls(link.module.bytes, (url) => published.get(url))].sort(),
      ).toEqual(link.closure.map((module) => module.url));
      // Text input finds the same closure; a BOM or lone surrogate cannot hide an ASCII URL.
      const text = (url: string) => {
        const bytes = published.get(url);
        return bytes === undefined ? undefined : `﻿\ud800${decode(bytes)}`;
      };
      expect([...libraryLinkClosureUrls(decode(link.module.bytes), text)].sort()).toEqual(
        link.closure.map((module) => module.url),
      );
    }
    const forged = {
      ...button.module,
      bytes: encode(decode(button.module.bytes) + "export const x = 1;\n"),
    };
    expect(() => libraryLinkModules(partition, forged)).toThrow(/does not re-derive/u);
  });

  test("loads and wires the same fixed Router before roots even for an empty roster", async () => {
    const baseSource =
      'globalThis.__order.push("solid"); export let installed; ' +
      'export function _$installRouterRevalidate(value, onAdopt) { if (installed && installed !== value) throw Error("second Router"); installed = value; onAdopt(() => undefined); globalThis.__routerReady = true; }';
    const baseHash = hashCanonicalId("b3:", encode(baseSource));
    const base = { hash: baseHash, url: releaseModuleUrl(baseHash) };
    const fixture: Fixture = {
      name: "router-core",
      entries: { app: "app.js", catalog: "catalog.js" },
      sources: {
        "app.js":
          'if (!globalThis.__routerReady || !globalThis.__adoptHook) throw Error("Router not wired"); globalThis.__order.push("app"); export const app = true;',
        "catalog.js": 'globalThis.__order.push("catalog"); export const catalog = true;',
      },
    };
    const partition = await partitionOf(fixture, base, {
      "@solidjs/router": {
        exports: { ".": "./router.js" },
        files: {
          "router.js":
            'globalThis.__order.push("router"); export function revalidate() {} ' +
            "export function _$onHydrationAdopt(hook) { globalThis.__adoptHook = hook; }",
        },
      },
    });
    expect(partition.routerFiles).toEqual(["@solidjs/router@1.0.0:router.js"]);
    expect(Object.keys(partition.libraryIds)).toEqual([
      "@solidjs/router",
      "router-core/app",
      "router-core/catalog",
    ]);
    const empty = libraryPartitionLink(partition, []);
    const app = libraryPartitionLink(partition, ["router-core/app"]);
    const explicit = libraryPartitionLink(partition, ["@solidjs/router"]);
    const served = new Map([
      [base.url, baseSource],
      ...[empty, app, explicit].flatMap((link) =>
        [link.module, ...link.closure].map((module) => [module.url, decode(module.bytes)] as const),
      ),
    ]);
    expect(ecosystemLibraryIdsFromBytes(empty.module.bytes)).toEqual({});
    expect(libraryLinkRootUrls(empty.module.bytes)).toEqual(new Map());
    expect(libraryLinkModules(partition, empty.module)).toEqual(empty.closure);
    expect(libraryLinkPreloadsFromBytes(empty.module.bytes).map((ref) => ref.url)).toContain(
      partition.router!.url,
    );
    expect(
      empty.closure.some((module) => module.url === rootUrl(partition, "router-core/catalog")),
    ).toBe(false);
    expect(
      observe(
        served,
        `await load(${JSON.stringify(empty.module.url)});
      const before = [...globalThis.__order];
      const base = await load(${JSON.stringify(base.url)});
      const router = await load(${JSON.stringify(explicit.module.url)});
      await load(${JSON.stringify(app.module.url)});
      return { before, after: globalThis.__order, same: base.installed === router.revalidate };`,
      ),
    ).toEqual({ before: ["solid", "router"], after: ["solid", "router", "app"], same: true });
  });

  test("registers the lazy table before any root runs, so a top-level import() in a library loads", async () => {
    const fixture: Fixture = {
      name: "eager-dynamic",
      entries: { lib: "lib.js" },
      sources: {
        "lib.js": 'export const loaded = import("./heavy.js").then((module) => module.heavy);',
        "heavy.js": 'export const heavy = "heavy";',
      },
    };
    const partition = await partitionOf(fixture);
    const linked = libraryPartitionLink(partition, ["eager-dynamic/lib"]);
    const served = new Map([
      [linked.module.url, decode(linked.module.bytes)],
      ...linked.closure.map((module) => [module.url, decode(module.bytes)] as const),
    ]);
    expect(
      observe(served, `return await (await load(${JSON.stringify(linked.module.url)})).loaded;`),
    ).toBe("heavy");
  });

  test("retains source-owned lazy asset identities through the exact installed target and codec", async () => {
    const fixture: Fixture = {
      ...catalog,
      sources: {
        ...catalog.sources,
        "chart.js":
          'const module = { moduleUrl: "catalog/chart", load: () => import("./chart-impl.js") }; ' +
          "export async function Chart() { return (await module.load()).render(); }",
      },
    };
    const partition = await partitionOf(fixture);
    const linked = libraryPartitionLink(partition, ["karst/catalog"]);
    const preloads = libraryLinkPreloadsFromBytes(linked.module.bytes);
    expect(
      preloads.every((ref) =>
        linked.closure.some((module) => module.url === ref.url && module.hash === ref.hash),
      ),
    ).toBe(true);
    expect(preloads.map((ref) => ref.url)).not.toContain(partition.lazy[0]![1]);
    expect(preloads.map((ref) => ref.url)).toContain(rootUrl(partition, "karst/catalog"));
    const assets = libraryLinkAssets(partition, linked.module);
    expect(Object.keys(assets)).toEqual(["catalog/chart"]);
    const [entry, ...imports] = assets["catalog/chart"]!;
    expect(entry).toBe(partition.lazy[0]![1]);
    expect(new Set([entry, ...imports])).toEqual(libraryPartitionClosure(partition, [entry!]));
    expect(
      libraryLinkAssets(partition, libraryPartitionLink(partition, ["karst/button"]).module),
    ).toEqual({});
    const roundTrip = decodeLibraryPartition(encodeLibraryPartition(partition));
    expect(roundTrip.assets).toEqual(partition.assets);
    const served = new Map(linked.closure.map((module) => [module.url, decode(module.bytes)]));
    expect(
      observe(served, `return (await load(${JSON.stringify(entry)})).render();`, partition),
    ).toBe("chart-t");
    expect(() =>
      decodeLibraryPartition(
        withIndex<{ assets: Record<string, string[]> }>(
          encodeLibraryPartition(partition),
          (record) => {
            record.assets["catalog/chart"] = [rootUrl(partition, "karst/button"), entry!];
          },
        ),
      ),
    ).toThrow(/lazy asset closure/u);
    const duplicate = {
      ...fixture,
      sources: {
        ...fixture.sources,
        "card.js":
          'export const Card = { moduleUrl: "catalog/chart", load: () => import("./theme.js") };',
      },
    };
    await expect(partitionOf(duplicate)).rejects.toThrow(/names two targets/u);
  });

  test("writes many non-ASCII literals of a chunk in ASCII and reads lazy descriptors in JS, TS, JSX and TSX", async () => {
    // `index.js` re-exports 24 modules of non-ASCII strings, templates and regexes, so its chunk
    // takes many literal edits beside its import edits. Each descriptor file is a root, parsed for
    // the barrel table, except `loader.js`, which only its root imports.
    const text = (index: number) =>
      `export const s${index} = "\u00e9${index}\u{1F600}"; ` +
      `export const t${index} = \`\u00fc\${${index}}\u00df\`; ` +
      `export const r${index} = /[\u00e0-\u00e6]${index}/u.exec("x\u00e2${index}")[0];`;
    const many = Array.from({ length: 24 }, (_, index) => index);
    const fixture: Fixture = {
      name: "assets",
      entries: { main: "index.js", other: "other.ts", view: "view.jsx", panel: "panel.tsx" },
      sources: {
        ...Object.fromEntries(many.map((index) => [`m${index}.js`, text(index)])),
        "index.js":
          many.map((index) => `export * from "./m${index}.js";\n`).join("") +
          'export { open } from "./loader.js";\n',
        "loader.js":
          'const lazy = { moduleUrl: "assets/loader", load: () => import("./lazy-loader.js") };\n' +
          "export async function open() { return (await lazy.load()).value; }\n",
        "lazy-loader.js": 'export const value = "\u00e9\u{1F600}" + `\u00fc${1}`;\n',
        "other.ts":
          'import { s0 } from "./m0.js";\ntype Row = { moduleUrl: string };\n' +
          'export const row = { "moduleUrl": "assets/ts", load: async () => import("./lazy-ts.ts") } satisfies Row;\n' +
          'export const other: string = s0 + "\u00df";\n',
        "lazy-ts.ts": 'export const value: string = "\u00e0";\n',
        "view.jsx":
          'const card = { moduleUrl: "assets/jsx", load: () => import("./lazy-jsx.js") };\n' +
          'export const View = () => <div title="\u00e9">{card.moduleUrl}</div>;\n',
        "lazy-jsx.js": "export const value = 1;\n",
        "panel.tsx":
          "const card: { moduleUrl: string; load: () => Promise<unknown> } = " +
          '{ moduleUrl: "assets/tsx", load: () => import("./lazy-tsx.ts") };\n' +
          "export const Panel = (): unknown => <span>{card.moduleUrl}</span>;\n",
        "lazy-tsx.ts": "export const value: number = 2;\n",
      },
    };
    const partition = await partitionOf(fixture);
    for (const module of partition.modules.values())
      expect(
        module.bytes.every((byte) => byte < 0x80),
        module.url,
      ).toBe(true);
    // Babel's reading of the same sources is the reference for the descriptors.
    const declared = Object.entries(fixture.sources).flatMap(([file, source]) =>
      lazyModuleDeclarations(source, file).map((row) => row.moduleUrl),
    );
    expect(declared.sort()).toEqual(["assets/jsx", "assets/loader", "assets/ts", "assets/tsx"]);
    expect(Object.keys(partition.assets).sort()).toEqual(declared);
    const lazyUrls = new Set(partition.lazy.map(([, url]) => url));
    for (const urls of Object.values(partition.assets)) {
      expect(lazyUrls.has(urls[0]!)).toBe(true);
      expect(new Set(urls)).toEqual(libraryPartitionClosure(partition, [urls[0]!]));
    }
    const { native, partition: viaPartition } = await differential(
      fixture,
      'const main = await entry("main"); const values = Object.keys(main).sort().filter((name) => name !== "open").map((name) => main[name]); return [values, await main.open()];',
    );
    expect(viaPartition).toEqual(native);
    expect(JSON.stringify(native)).toMatch(/[\u0080-\uffff]/u);
  });

  test("excludes a specifier whose browser closure holds CommonJS, a require or a second Solid instance", async () => {
    const mixed: Fixture = {
      name: "mixed",
      entries: {
        esm: "esm.js",
        wrapped: "wrapped.js",
        web: "web.js",
        internal: "internal-user.js",
        cjs: "cjs-user.js",
        guarded: "guarded.js",
      },
      sources: {
        "dep.js": 'export const dep = "dep";',
        "esm.js": 'export { dep as esm } from "./dep.js";',
        "wrapped.js": 'import value from "./cjs.js"; export const wrapped = value.a;',
        "cjs.js": "module.exports = { a: 1 };",
        "web.js": 'export { refresh as web } from "solid-js/refresh";',
        // `solid-js/internal` re-exports names of the core instance, so the base library serves it,
        // as `@solid-primitives/rootless@2.0.0` imports `sharedConfig` from it.
        "internal-user.js": 'export { createSignal as internal } from "solid-js/internal";',
        // A refusal of the require edge, not of the file it requires, so ESM importers of that file stay.
        "cjs-user.js": 'export const cjs = require("./dep.js").dep;',
        "guarded.js":
          'let found; try { found = require("absent"); } catch {} export const guarded = found;',
      },
    };
    const { source } = installed({
      mixed: packageOf(mixed),
      "solid-js": {
        version: "2.0.0",
        exports: { "./internal": "./internal.js", "./refresh": "./refresh.js" },
        files: {
          "internal.js": 'export const createSignal = "copy";',
          "refresh.js": 'export const refresh = "copy";',
        },
      },
    });
    const partition = await compileLibraryPartition({
      compiler,
      source,
      packages: ["mixed", "solid-js"],
      library,
    });
    expect(partition.exclusions).toEqual([
      {
        specifier: "mixed/cjs",
        reason: "commonjs",
        file: "mixed@1.0.0:cjs-user.js requires ./dep.js",
      },
      {
        specifier: "mixed/guarded",
        reason: "commonjs",
        file: "mixed@1.0.0:guarded.js requires absent",
      },
      { specifier: "mixed/web", reason: "solid-instance", file: "solid-js@2.0.0:refresh.js" },
      { specifier: "mixed/wrapped", reason: "commonjs", file: "mixed@1.0.0:cjs.js" },
      {
        specifier: "solid-js/internal",
        reason: "solid-instance",
        file: "solid-js@2.0.0:internal.js",
      },
      {
        specifier: "solid-js/refresh",
        reason: "solid-instance",
        file: "solid-js@2.0.0:refresh.js",
      },
    ]);
    expect(partition.roots.map((root) => root.specifier)).toEqual(["mixed/esm", "mixed/internal"]);
    expect(Object.keys(partition.libraryIds)).toEqual(["mixed/esm", "mixed/internal"]);
    expect(decode(partition.modules.get(rootUrl(partition, "mixed/internal"))!.bytes)).toMatch(
      new RegExp(`createSignal as \\w+\\}from"${library.url}"`, "u"),
    );
    // Linking a specifier outside the partition refuses with its exclusion reason.
    expect(() => libraryPartitionLink(partition, ["mixed/wrapped"])).toThrow(
      /"mixed\/wrapped" cannot load in the browser \(commonjs: mixed@1\.0\.0:cjs\.js\)/u,
    );
    expect(() => libraryPartitionLink(partition, ["drizzle-orm"])).toThrow(
      /"drizzle-orm" is not an installed browser library/u,
    );
    try {
      libraryPartitionLink(partition, ["mixed/wrapped"]);
    } catch (error) {
      expect(error).toBeInstanceOf(ClientCompileError);
      expect((error as ClientCompileError).code).toBe("KST_CLIENT_COMPILE_FAILED");
    }
  });

  test("links default and named imports through the specifier's root", async () => {
    const fixture: Fixture = {
      name: "names",
      entries: { lib: "lib.js" },
      sources: {
        "lib.js": 'export { a } from "./a.js"; export { b } from "./b.js"; export default "d";',
        "a.js":
          'globalThis.__order.push("a"); export let a = "a"; export function setA(value) { a = value; }',
        "b.js": 'globalThis.__order.push("b"); export const b = "b";',
      },
    };
    const partition = await partitionOf(fixture);
    const urls = libraryPartitionSpecifierUrls(partition);
    expect([...urls]).toEqual([["names/lib", rootUrl(partition, "names/lib")]]);
    const authored = rewriteSpecifiers(
      'import d, { a as first } from "names/lib";\nexport const value = () => [d, first];\n',
      urls,
      "slot",
    );
    const result = observe(
      new Map([...partitionModules(partition), ["/authored.js", authored.code]]),
      'const { value } = await load("/authored.js"); return { value: value(), order: globalThis.__order };',
      partition,
    );
    // `lib.js` runs, so both of its imports run, as in native ESM.
    expect(result).toEqual({ value: ["d", "a"], order: ["a", "b"] });
  });

  test("the link exposes exact namespaces with defaults, colliding names and live bindings", async () => {
    const fixture: Fixture = {
      name: "exact-namespaces",
      entries: { left: "left.js", right: "right.js" },
      sources: {
        "left.js":
          'export default "left"; export let same = 1; export function bump() { same += 1; }',
        "right.js": 'export default "right"; export const same = 10;',
      },
    };
    const partition = await partitionOf(fixture);
    const linked = libraryPartitionLink(partition, [
      "exact-namespaces/left",
      "exact-namespaces/right",
    ]);
    const served = new Map([
      [linked.module.url, decode(linked.module.bytes)],
      ...linked.closure.map((module) => [module.url, decode(module.bytes)] as const),
    ]);
    expect(
      observe(
        served,
        `const link = await load(${JSON.stringify(linked.module.url)});
      const { "exact-namespaces/left": left, "exact-namespaces/right": right } = link.__karstEcosystemLibraryNamespacesV1;
      left.bump(); return [left.default, left.same, right.default, right.same];`,
      ),
    ).toEqual(["left", 2, "right", 10]);
  });

  test("is deterministic and binds the compiled files into its identity", async () => {
    const first = await partitionOf(order);
    const second = await compileFixture(structuredClone(order));
    expect([...second.modules.keys()]).toEqual([...first.modules.keys()]);
    expect(second.identity).toBe(first.identity);
    expect(second.libraryIds).toEqual(first.libraryIds);
    for (const module of first.modules.values())
      expect(hashCanonicalId("b3:", module.bytes)).toBe(module.hash);
    // A changed file the build read changes the identity and the binding identities.
    const changed = await partitionOf({
      ...order,
      sources: { ...order.sources, "before.js": `${order.sources["before.js"]}\n` },
    });
    expect(changed.identity).not.toBe(first.identity);
    expect(changed.libraryIds["ordered-dag/a"]).not.toBe(first.libraryIds["ordered-dag/a"]);
    // A root's binding identity covers its own closure: `b` does not reach `before.js`.
    expect(changed.libraryIds["ordered-dag/b"]).toBe(first.libraryIds["ordered-dag/b"]);
  });

  test("lists a package the build reads and drops among the packages it read, since it moves the identity", async () => {
    // `ui` imports `dropped` only for a name no root takes, and `dropped` is free of side effects:
    // the build reads it and renders none of it.
    const at = (version: string) =>
      compileLibraryPartition({
        compiler,
        source: installed({
          karst: {
            exports: { "./catalog": "./catalog.js" },
            dependencies: { ui: "^1.0.0" },
            files: { "catalog.js": 'export { used } from "ui";' },
          },
          ui: {
            exports: "./index.js",
            dependencies: { dropped: "^1.0.0" },
            files: {
              "index.js":
                'import { unused } from "dropped";\nexport const used = "used";\nexport const also = unused;\n',
            },
          },
          dropped: {
            version,
            exports: "./index.js",
            sideEffects: false,
            files: { "index.js": 'export const unused = "dropped-marker";\n' },
          },
        }).source,
        packages: ["karst"],
        library,
      });
    const partition = await at("1.0.0");
    expect(
      [...partition.modules.values()].some((module) =>
        decode(module.bytes).includes("dropped-marker"),
      ),
    ).toBe(false);
    expect(partition.packages).toEqual(["karst@1.0.0", "ui@1.0.0"]);
    expect(partition.read).toEqual(["dropped@1.0.0", "karst@1.0.0", "ui@1.0.0"]);
    expect(decodeLibraryPartition(encodeLibraryPartition(partition)).read).toEqual(partition.read);
    // Another version of the dropped package, the same bytes: the output is the same, the
    // identity and the root's binding identity are not, so a release must pin it.
    const moved = await at("1.0.1");
    expect(moved.packages).toEqual(partition.packages);
    expect([...moved.modules.keys()]).toEqual([...partition.modules.keys()]);
    expect(moved.identity).not.toBe(partition.identity);
    expect(moved.libraryIds["karst/catalog"]).not.toBe(partition.libraryIds["karst/catalog"]);
    expect(moved.read).toEqual(["dropped@1.0.1", "karst@1.0.0", "ui@1.0.0"]);
  });

  test("the packages it read hold every held package and each one a refusal or the Router bundle consulted", async () => {
    // Without a `name` the resolver names a package by its directory: `nameless` renders and
    // `unnamed` is read and dropped. `consulted` answers only a refused subpath, so `karst/broken`
    // is excluded; `router-dep` is reached only from the Router bundle.
    const unnamed = (version: string, source: string) => ({
      [`${ROOT}/node_modules/${source}/package.json`]: JSON.stringify({
        version,
        type: "module",
        exports: "./index.js",
        sideEffects: false,
      }),
    });
    const { source } = installed(
      {
        karst: {
          exports: { "./catalog": "./catalog.js", "./broken": "./broken.js" },
          files: {
            "catalog.js": 'export { used } from "ui";\nexport { kept } from "nameless";\n',
            "broken.js": 'export { missing } from "consulted/missing";\n',
          },
        },
        ui: {
          exports: "./index.js",
          files: {
            "index.js":
              'import { unused } from "unnamed";\nexport const used = "used";\nexport const also = unused;\n',
          },
        },
        consulted: { exports: { ".": "./index.js" }, files: { "index.js": "export {};\n" } },
        "@solidjs/router": {
          exports: { ".": "./router.js" },
          files: {
            "router.js":
              'import { mark } from "router-dep";\nexport function revalidate() { return mark; }\n' +
              "export function _$onHydrationAdopt() {}\n",
          },
        },
        "router-dep": {
          exports: "./index.js",
          files: { "index.js": 'export const mark = "m";\n' },
        },
      },
      {
        ...unnamed("1.0.0", "nameless"),
        [`${ROOT}/node_modules/nameless/index.js`]: 'export const kept = "kept";\n',
        ...unnamed("2.0.0", "unnamed"),
        [`${ROOT}/node_modules/unnamed/index.js`]: 'export const unused = "unnamed";\n',
      },
    );
    const partition = await compileLibraryPartition({
      compiler,
      source,
      packages: ["karst"],
      library,
    });
    expect(partition.exclusions.map((row) => row.specifier)).toEqual(["karst/broken"]);
    expect(partition.packages).toContain("nameless@1.0.0");
    expect(partition.packages).not.toContain("unnamed@2.0.0");
    expect(partition.read).toEqual([
      "@solidjs/router@1.0.0",
      "consulted@1.0.0",
      "karst@1.0.0",
      "nameless@1.0.0",
      "router-dep@1.0.0",
      "ui@1.0.0",
      "unnamed@2.0.0",
    ]);
    expect(partition.packages.filter((id) => !partition.read.includes(id))).toEqual([]);
  });

  /** Writes `entries` (relative path to text, or `{ link }` to a relative symlink target) under a new directory. */
  const onDisk = (name: string, entries: Readonly<Record<string, string | { link: string }>>) => {
    const root = join(directory, name);
    for (const [path, entry] of Object.entries(entries)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      if (typeof entry === "string") writeFileSync(join(root, path), entry);
      else symlinkSync(entry.link, join(root, path));
    }
    return root;
  };
  const manifest = (name: string, dependencies: Record<string, string> = {}) =>
    JSON.stringify({ name, version: "1.0.0", type: "module", exports: "./index.js", dependencies });
  const partitionAt = (root: string, packages: readonly string[]) =>
    compileLibraryPartition({
      compiler,
      source: { files: diskFileStore(), root },
      packages,
      library,
    });
  const modulesOf = (partition: LibraryPartition) =>
    [...partition.modules].map(([url, module]) => [url, decode(module.bytes)]).sort();

  test("one package set installed flat (npm) or as a linked store (pnpm) compiles one partition", async () => {
    // `@x/b` imports `@x-y/c` and `@x/d` (held entries) and loads `lazy.js` through `import()`.
    // npm keys sort `@x-y/c` before `@x/d`, pnpm's store `@x+d` before `@x-y+c`.
    const sources: Record<string, Record<string, string>> = {
      "@x/b": {
        "package.json": manifest("@x/b", { "@x-y/c": "1.0.0", "@x/d": "1.0.0" }),
        "index.js":
          'import { c } from "@x-y/c";\nimport { d } from "@x/d";\nexport const b = () => c() + d();\nexport const later = () => import("./lazy.js");\n',
        "lazy.js":
          'import { c } from "@x-y/c";\nimport { d } from "@x/d";\nexport const lazy = () => c() * 2 + d();\n',
      },
      "@x-y/c": {
        "package.json": manifest("@x-y/c"),
        "index.js": "let n = 40;\nexport const c = () => ++n;\n",
      },
      "@x/d": {
        "package.json": manifest("@x/d"),
        "index.js": "export function d() { return 1; }\n",
      },
    };
    const app = { "package.json": manifest("app", { "@x/b": "1.0.0" }) };
    const npm = onDisk("npm-layout", {
      ...app,
      ...Object.fromEntries(
        Object.entries(sources).flatMap(([name, files]) =>
          Object.entries(files).map(([file, text]) => [`node_modules/${name}/${file}`, text]),
        ),
      ),
    });
    const store = (name: string) =>
      `node_modules/.pnpm/${name.replace("/", "+")}@1.0.0/node_modules`;
    const pnpm = onDisk("pnpm-layout", {
      ...app,
      ...Object.fromEntries(
        Object.entries(sources).flatMap(([name, files]) =>
          Object.entries(files).map(([file, text]) => [`${store(name)}/${name}/${file}`, text]),
        ),
      ),
      "node_modules/@x/b": { link: `../${store("@x/b").slice("node_modules/".length)}/@x/b` },
      [`${store("@x/b")}/@x-y/c`]: {
        link: `../../../${store("@x-y/c").slice("node_modules/.pnpm/".length)}/@x-y/c`,
      },
      [`${store("@x/b")}/@x/d`]: {
        link: `../../../${store("@x/d").slice("node_modules/.pnpm/".length)}/@x/d`,
      },
    });
    const [flat, linked] = await Promise.all([
      partitionAt(npm, ["@x/b"]),
      partitionAt(pnpm, ["@x/b"]),
    ]);
    expect(flat.held.map((row) => row.file)).toEqual([
      "@x-y/c@1.0.0:index.js",
      "@x/d@1.0.0:index.js",
    ]);
    expect(flat.lazy).toHaveLength(1);
    expect(linked.identity).toBe(flat.identity);
    expect(linked.libraryIds).toEqual(flat.libraryIds);
    expect(linked.lazy).toEqual(flat.lazy);
    expect(linked.held).toEqual(flat.held);
    expect(linked.roots).toEqual(flat.roots);
    expect(modulesOf(linked)).toEqual(modulesOf(flat));
    const root = JSON.stringify(rootUrl(linked, "@x/b"));
    expect(
      observe(
        partitionModules(linked),
        `const b = await load(${root}); return [b.b(), (await b.later()).lazy()];`,
        linked,
      ),
    ).toEqual([42, 85]);
  });

  test("one package set compiled under two dependency roots encodes the same bytes, refusals included", async () => {
    // `@x/w`'s `lib/use.js` imports a package no `node_modules` holds, as the release's
    // `karst/dist/db/d1.js` imports `cloudflare:workers`: the refusal names where it looked.
    const entries = {
      "package.json": manifest("app", { "@x/w": "1.0.0" }),
      "node_modules/@x/w/package.json": manifest("@x/w"),
      "node_modules/@x/w/index.js": 'export { use } from "./lib/use.js";\n',
      "node_modules/@x/w/lib/use.js": 'import "absent";\nexport const use = 1;\n',
    };
    const [first, second] = await Promise.all([
      partitionAt(onDisk("root-one", entries), ["@x/w"]),
      partitionAt(onDisk("root-two-longer", entries), ["@x/w"]),
    ]);
    expect(first.exclusions.map(({ specifier, reason }) => [specifier, reason])).toEqual([
      ["@x/w", "unresolved"],
    ]);
    expect(first.exclusions[0]!.file).not.toContain(directory);
    expect(encodeLibraryPartition(second)).toEqual(encodeLibraryPartition(first));
  });

  test("two installed copies of one package version keep distinct lazy keys on every build", async () => {
    // `a` and `b` each nest their own `x@1.0.0` and load it through `import()`: two instances.
    const user = (name: string) => ({
      [`node_modules/${name}/package.json`]: manifest(name, { x: "1.0.0" }),
      [`node_modules/${name}/index.js`]: `export const ${name} = () => import("x");\n`,
      [`node_modules/${name}/node_modules/x/package.json`]: manifest("x"),
      [`node_modules/${name}/node_modules/x/index.js`]: "let c = 0;\nexport const n = () => ++c;\n",
    });
    const root = onDisk("nested-copies", {
      "package.json": manifest("app", { a: "1.0.0", b: "1.0.0" }),
      ...user("a"),
      ...user("b"),
    });
    const [first, second] = await Promise.all([
      partitionAt(root, ["a", "b"]),
      partitionAt(root, ["a", "b"]),
    ]);
    expect(first.lazy).toHaveLength(2);
    expect(new Set(first.lazy.map(([, url]) => url)).size).toBe(2);
    expect(second.lazy).toEqual(first.lazy);
    expect(modulesOf(second)).toEqual(modulesOf(first));
    expect(
      observe(
        partitionModules(first),
        `const a = await (await load(${JSON.stringify(rootUrl(first, "a"))})).a();
        const b = await (await load(${JSON.stringify(rootUrl(first, "b"))})).b();
        return [a.n(), a.n(), b.n()];`,
        first,
      ),
    ).toEqual([1, 2, 1]);
  });

  // `a` and `d` share `a-own.js`, `a` and `b` share `shared.js`; `c` reaches `c-lazy.js` through `import()`.
  const scoped: Fixture = {
    name: "scoped",
    entries: { a: "a.js", b: "b.js", c: "c.js", d: "d.js" },
    sources: {
      "shared.js": 'export const shared = "shared";',
      "a-own.js": 'export const own = "a-own";',
      "a.js":
        'import { shared } from "./shared.js"; import { own } from "./a-own.js"; export const a = shared + own;',
      "b.js": 'import { shared } from "./shared.js"; export const b = shared + "-b";',
      "c.js": 'export const c = "c"; export const load = () => import("./c-lazy.js");',
      "c-lazy.js": 'export const lazy = "lazy";',
      "d.js": 'import { own } from "./a-own.js"; export const d = own + "-d";',
    },
  };
  const urlsOf = (partition: LibraryPartition, specifiers: readonly string[]) =>
    [
      ...libraryPartitionClosure(
        partition,
        specifiers.map((specifier) => rootUrl(partition, specifier)),
      ),
    ].sort();

  test("a change to one file changes only the module URLs that reach it", async () => {
    const before = await partitionOf(scoped);
    const after = await partitionOf({
      ...scoped,
      sources: { ...scoped.sources, "a-own.js": 'export const own = "a-own-2";' },
    });
    expect(after.identity).not.toBe(before.identity);
    // `b`'s closure holds the chunk it shares with `a`, a `chunk-[hash]` that keeps its name.
    expect(urlsOf(after, ["scoped/b", "scoped/c"])).toEqual(
      urlsOf(before, ["scoped/b", "scoped/c"]),
    );
    expect(urlsOf(before, ["scoped/b"]).length).toBeGreaterThan(1);
    expect(after.lazy).toEqual(before.lazy);
    // What changed is `a`, `d` and the chunk holding `a-own.js`, which both import.
    const stale = [...before.modules.keys()].filter((url) => !after.modules.has(url));
    expect(stale.sort()).toEqual(
      urlsOf(before, ["scoped/a", "scoped/d"]).filter(
        (url) => !urlsOf(before, ["scoped/b", "scoped/c"]).includes(url),
      ),
    );
    expect(stale).toHaveLength(3);
  });

  test("adding a root leaves every other root's modules and lazy keys unchanged", async () => {
    const before = await partitionOf(scoped);
    // `scoped/0first` sorts before every other root.
    const after = await partitionOf({
      ...scoped,
      entries: { "0first": "first.js", ...scoped.entries },
      sources: { ...scoped.sources, "first.js": 'export const first = "first";' },
    });
    expect(after.roots.map((root) => root.specifier)[0]).toBe("scoped/0first");
    expect(after.roots.filter((root) => root.specifier !== "scoped/0first")).toEqual(before.roots);
    expect([...before.modules.keys()].filter((url) => !after.modules.has(url))).toEqual([]);
    expect(after.modules.size).toBe(before.modules.size + 1);
    expect(after.lazy).toEqual(before.lazy);
  });

  test("a root's closure content equals the whole-installation content restricted to its closure", async () => {
    // `a` and `b` share `shared.js` and `util.js`; each has a private file; `a` reaches another
    // package and `shared.js` holds a refused edge.
    const { source } = installed({
      kit: {
        exports: { "./a": "./a.js", "./b": "./b.js" },
        sideEffects: ["./a-private.js"],
        files: {
          "a.js": 'import "./a-private.js"; import { s } from "./shared.js"; import "dep";',
          "b.js": 'import "./b-private.js"; import { s } from "./shared.js";',
          "shared.js": 'import "./util.js"; import "./missing.js"; export const s = 1;',
          "util.js": "export const u = 1;",
          "a-private.js": "export const a = 1;",
          "b-private.js": "export const b = 1;",
        },
      },
      dep: { main: "index.js", files: { "index.js": "export const d = 1;" } },
    });
    const packages = await InstalledPackages.open(source);
    const starts = await Promise.all(
      ["kit/a", "kit/b"].map(async (specifier) => {
        const resolved = await packages.resolve(specifier, null, "import");
        if (resolved.kind !== "file") throw new Error(`${specifier} did not resolve`);
        return resolved.file;
      }),
    );
    const pending = [...starts];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const file = pending.pop()!;
      if (seen.has(file.key)) continue;
      seen.add(file.key);
      const text = await packages.text(file);
      for (const [, specifier] of text.matchAll(/(?:from|import) "([^"]+)"/gu)) {
        const resolved = await packages.resolve(specifier!, file, "import");
        if (resolved.kind === "file") pending.push(resolved.file);
      }
    }
    const [a, b] = starts.map((file) => packages.closureOf(file.key, () => true).files);
    const keyOf = (relative: string) => `node_modules/kit/${relative}`;
    expect(a!.has(keyOf("shared.js")) && b!.has(keyOf("shared.js"))).toBe(true);
    expect(a!.has(keyOf("b-private.js")) || b!.has(keyOf("a-private.js"))).toBe(false);
    const restricted = (keys: ReadonlySet<string>): ContentFacts["packages"] => ({
      file: (key) => packages.file(key),
      bytesOf: (key) => packages.bytesOf(key),
      edgesFrom: (importer) => packages.edgesFrom(importer),
      loaded: () => new Map([...packages.loaded()].filter(([key]) => keys.has(key))),
      allEdges: () =>
        packages.allEdges().filter(([importer]) => importer !== null && keys.has(importer)),
    });
    for (const keys of [a!, b!]) {
      expect(compiledContent({ packages, digests: new Map() }, keys)).toBe(
        compiledContent({ packages: restricted(keys), digests: new Map() }),
      );
    }
    expect(compiledContent({ packages, digests: new Map() }, a)).not.toBe(
      compiledContent({ packages, digests: new Map() }, b),
    );
  });

  test("names each module by its grouping name only, so the partition identity moves no URL", async () => {
    const partition = await partitionOf(scoped);
    const other = await partitionOf(scoped, library, {}, "another-compiler");
    expect(other.identity).not.toBe(partition.identity);
    expect([...other.modules.keys()]).toEqual([...partition.modules.keys()]);
    expect(other.lazy).toEqual(partition.lazy);
    const headers = [...partition.modules.values()].map(
      (module) => decode(module.bytes).split("\n", 1)[0]!,
    );
    for (const header of headers) expect(header).toMatch(/^\/\/ library-module [\w.-]+\.js$/u);
    expect(new Set(headers).size).toBe(headers.length);
    // Two roots of equal text are two modules: only the name in the header tells them apart.
    const twins = await partitionOf({
      name: "twins",
      entries: { left: "left.js", right: "right.js" },
      sources: { "left.js": "export const value = 1;", "right.js": "export const value = 1;" },
    });
    const [left, right] = ["twins/left", "twins/right"].map((specifier) =>
      decode(twins.modules.get(rootUrl(twins, specifier))!.bytes),
    );
    expect(left).not.toBe(right);
    expect(left!.slice(left!.indexOf("\n"))).toBe(right!.slice(right!.indexOf("\n")));
  });

  test("round-trips through its record and refuses an edge the record lacks and inexact bounds", async () => {
    const partition = await partitionOf(catalog);
    const encoded = encodeLibraryPartition(partition);
    expect(encodeLibraryPartition(partition)).toEqual(encoded);
    const decoded = decodeLibraryPartition(encoded);
    expect(decoded).toEqual(partition);
    expect(encodeLibraryPartition(decoded)).toEqual(encoded);
    expect(libraryPartitionLink(decoded, ["karst/catalog"])).toEqual(
      libraryPartitionLink(partition, ["karst/catalog"]),
    );
    type Row = { hash: string; imports: string[]; offset: number; length: number };
    expect(() =>
      decodeLibraryPartition(
        withIndex<{ modules: Row[] }>(encoded, (record) => {
          record.modules.find((module) => module.imports.length > 0)!.imports[0] =
            clientModuleUrl(libraryHash);
        }),
      ),
    ).toThrow(/names no module/u);
    expect(() => decodeLibraryPartition(encoded.subarray(0, encoded.length - 1))).toThrow(
      /bounds/u,
    );
    // The bytes after the last range, and a range that does not start where the previous ended.
    const padded = new Uint8Array(encoded.length + 1);
    padded.set(encoded);
    expect(() => decodeLibraryPartition(padded)).toThrow(/bounds/u);
    expect(() =>
      decodeLibraryPartition(
        withIndex<{ modules: Row[] }>(encoded, (record) => {
          record.modules[1]!.offset += 1;
        }),
      ),
    ).toThrow(/bounds/u);
    expect(() => decodeLibraryPartition(encode("not an index"))).toThrow(/no JSON index/u);
  });

  test("refuses a base library whose URL does not match its hash", async () => {
    await expect(partitionOf(order, { ...library, url: "/m/other.js" })).rejects.toBeInstanceOf(
      ClientCompileError,
    );
  });

  test("the installed @solidjs/meta is a release root whose Solid imports name the base library", async () => {
    const partition = await installedPartition();
    expect(partition.exclusions.map((row) => row.specifier)).not.toContain("@solidjs/meta");
    const root = partition.modules.get(rootUrl(partition, "@solidjs/meta"))!;
    expect(decode(root.bytes)).toMatch(new RegExp(`useHead as \\w+\\}from"${library.url}"`, "u"));
  });

  test("the installed Router bundle's namespace keeps the patched `_$actionRegistry` export", async () => {
    const router = (await installedPartition()).router!;
    const source = decode(router.bytes);
    // The bundle runs against a base library whose Solid names are inert stand-ins: evaluating the
    // Router's module scope needs only that they exist.
    const names = [
      ...source.matchAll(new RegExp(`import\\{([^}]*)\\}from"${library.url}"`, "gu")),
    ].flatMap((match) => match[1]!.split(",").map((binding) => binding.split(" as ")[0]!.trim()));
    expect(names.length).toBeGreaterThan(0);
    const inert =
      "const inert = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? undefined : inert), apply: () => inert, construct: () => inert });\n" +
      [...new Set(names)].map((name) => `export const ${name} = inert;\n`).join("");
    expect(
      observe(
        new Map([
          [library.url, inert],
          [router.url, source],
        ]),
        `const ns = await load(${JSON.stringify(router.url)});
        return { exported: Object.keys(ns).includes("_$actionRegistry"), map: ns._$actionRegistry instanceof Map };`,
      ),
    ).toEqual({ exported: true, map: true });
  });
});

let installed$: Promise<LibraryPartition> | undefined;
/** This package's own install: the release roster finds `@solidjs/meta` and the Router there. */
function installedPartition(): Promise<LibraryPartition> {
  installed$ ??= compileLibraryPartition({
    compiler,
    source: { files: diskFileStore(), root: fileURLToPath(new URL("..", import.meta.url)) },
    library,
  });
  return installed$;
}

describe("library extension", () => {
  // `lib` has no `exports`, so `lib/state.js` resolves to a file of the partition that is no root.
  const lib: Package = {
    main: "index.js",
    files: {
      "index.js":
        'import { state } from "./state.js";\nexport const bump = () => { state.n += 1; };\n' +
        "export const read = () => state.n;\n",
      "state.js": "export const state = { n: 0 };\n",
    },
  };
  const project = installed({
    lib,
    added: {
      dependencies: { lib: "1.0.0" },
      files: {
        "index.js":
          'import { read } from "lib";\nimport { suffix } from "./suffix.js";\n' +
          'export const added = () => `added:${read()}${suffix}`;\nexport default "default-export";\n',
        "suffix.js": 'export const suffix = "!";\n',
      },
    },
    copier: { files: { "index.js": 'export { state } from "lib/state.js";\n' } },
    styled: {
      files: { "index.js": 'import "./s.css";\nexport const styled = 1;\n', "s.css": "body {}\n" },
    },
    solidish: {
      files: {
        "index.js":
          'import { createSignal } from "solid-js";\nexport const signal = createSignal;\n' +
          'export { createSignal as internal } from "solid-js/internal";\n',
      },
    },
    jsxpkg: {
      exports: { ".": "./index.jsx" },
      files: { "index.jsx": "export const View = () => <div />;\n" },
    },
    // A lazy chunk that imports its importer: only static edges are byte-addressed.
    lazy: {
      files: {
        "index.js": 'export const base = 1;\nexport const load = () => import("./lazy.js");\n',
        "lazy.js": 'import { base } from "./index.js";\nexport const value = base + 1;\n',
      },
    },
    broken: { files: { "index.js": "export const = ;\n" } },
    untyped: {
      exports: { ".": { types: "./index.d.ts" } },
      files: { "index.d.ts": "export {};\n" },
    },
    // Conditions select the browser import target.
    conditional: {
      exports: {
        ".": {
          node: "./node.js",
          browser: { import: "./browser.js", require: "./browser.cjs" },
          default: "./default.js",
        },
      },
      files: {
        "node.js": 'export const where = "node";\n',
        "browser.js": 'export const where = "browser";\n',
        "browser.cjs": 'exports.where = "browser-cjs";\n',
        "default.js": 'export const where = "default";\n',
      },
    },
    // CommonJS: names as Node derives them, reexports followed.
    cjs: {
      type: "commonjs",
      files: { "index.js": 'exports.named = "named";\nexports.other = 2;\n' },
    },
    cjsre: {
      type: "commonjs",
      files: {
        "index.js": 'module.exports = require("./inner.js");\n',
        "inner.js": 'exports.deep = "deep";\n',
      },
    },
    computed: {
      type: "commonjs",
      files: { "index.js": "module.exports = (name) => require(name);\n" },
    },
    builtin: {
      files: {
        "index.js": 'import { readFileSync } from "node:fs";\nexport const read = readFileSync;\n',
      },
    },
    ghost: { unlocked: true, files: { "index.js": 'export const ghost = "boo";\n' } },
  });
  const names = [
    "added",
    "broken",
    "builtin",
    "cjs",
    "cjsre",
    "computed",
    "conditional",
    "copier",
    "ghost",
    "jsxpkg",
    "lazy",
    "solidish",
    "styled",
    "untyped",
  ];
  const shipped = new Map<string, Promise<LibraryPartition>>();
  const sources = new Map<InstalledPackagesSource, number>();
  /** The partition of `packages` under `source`, compiled once per distinct input in this file. */
  const shippedOf = (
    source: InstalledPackagesSource,
    packages: readonly string[],
    compilerId = compiler,
  ) => {
    const key = JSON.stringify([
      sources.get(source) ?? sources.set(source, sources.size).get(source),
      packages,
      compilerId,
    ]);
    return (
      shipped.get(key) ??
      shipped
        .set(key, compileLibraryPartition({ compiler: compilerId, source, packages, library }))
        .get(key)!
    );
  };
  const extensionOf = async (
    partition: LibraryPartition,
    { source, lockfile }: ReturnType<typeof installed>,
    specifiers: readonly string[],
  ) =>
    compileLibraryExtension({
      partition,
      source,
      lockfile,
      candidates: await libraryExtensionCandidates(source, specifiers),
      libraryExports: library.exports,
    });
  const served = (link: {
    module: { url: string; bytes: Uint8Array };
    closure: readonly { url: string; bytes: Uint8Array }[];
  }) =>
    new Map([
      [link.module.url, decode(link.module.bytes)],
      ...link.closure.map((module) => [module.url, decode(module.bytes)] as const),
    ]);

  test("a record round-trips with hashes from its rows, and one that is not exact does not decode", async () => {
    const partition = await shippedOf(project.source, ["lib"]);
    const extension = await extensionOf(partition, project, ["added"]);
    const record = encodeLibraryExtension(extension);
    const decoded = decodeLibraryExtension(record, partition)!;
    expect([...decoded.modules.keys()]).toEqual([...extension.modules.keys()]);
    expect(decoded).toEqual(extension);
    expect(encodeLibraryExtension(decoded)).toEqual(record);
    const first = [...extension.modules.values()][0]!;
    expect(decoded.modules.get(first.url)!.bytes).toEqual(first.bytes);
    expect(
      decodeLibraryExtension(record.subarray(0, record.length - 1), partition),
    ).toBeUndefined();
    expect(decodeLibraryExtension(encode("not an index"), partition)).toBeUndefined();
    expect(
      decodeLibraryExtension(
        withIndex<{ identity: string }>(record, (index) => {
          index.identity = `b3:${"0".repeat(32)}`;
        }),
        partition,
      ),
    ).toBeUndefined();
    expect(
      decodeLibraryExtension(
        withIndex<{ modules: { hash: string }[] }>(record, (index) => {
          index.modules[0]!.hash = "not a hash";
        }),
        partition,
      ),
    ).toBeUndefined();
  });

  test("builds a wildcard-reached root only for a revision importing it, and its links name it", async () => {
    const wild = installed({
      lib,
      wild: {
        exports: {
          ".": "./index.js",
          "./parts/*": "./parts/*.js",
          // An explicit subpath the wildcard also matches is explicit.
          "./parts/b": "./parts/b.js",
          "./fonts/*": "./fonts/*.json",
        },
        files: {
          "index.js": 'export const root = "root";\n',
          "parts/a.js":
            'import { root } from "wild";\nimport { shared } from "./shared.js";\nexport const a = root + shared;\n',
          "parts/b.js": 'export const b = "b";\n',
          "parts/shared.js": 'export const shared = "shared";\n',
          "parts/types.d.ts": "export {};\n",
          "fonts/x.json": "{}\n",
        },
      },
    });
    const partition = await shippedOf(wild.source, ["lib"]);
    const candidates = await libraryExtensionCandidates(wild.source, ["wild"]);
    expect(candidates).toEqual({
      specifiers: ["wild", "wild/parts/a", "wild/parts/b", "wild/parts/shared"],
      wildcard: ["wild/parts/a", "wild/parts/shared"],
      exclusions: [
        {
          specifier: "wild/fonts/*",
          reason: "admission",
          file: "non-executable-export: ./fonts/*.json",
        },
      ],
    });
    // Explicit subpaths always; a wildcard-reached one only when imported.
    const explicit = libraryExtensionCandidatesFor(candidates, ["wild", "lib"]);
    expect(explicit).toEqual({
      specifiers: ["wild", "wild/parts/b"],
      wildcard: [],
      exclusions: candidates.exclusions,
    });
    const roster = ["wild", "wild/parts/a"];
    expect(libraryExtensionCandidatesFor(candidates, roster)).toEqual({
      specifiers: ["wild", "wild/parts/a", "wild/parts/b"],
      wildcard: ["wild/parts/a"],
      exclusions: candidates.exclusions,
    });
    expect(libraryExtensionCandidatesFor(candidates, candidates.wildcard)).toBe(candidates);
    const build = (selected: typeof candidates) =>
      compileLibraryExtension({
        partition,
        source: wild.source,
        lockfile: wild.lockfile,
        candidates: selected,
        libraryExports: library.exports,
      });
    const without = await build(explicit);
    const extension = await build(libraryExtensionCandidatesFor(candidates, roster));
    expect(without.roots.map((root) => root.specifier)).toEqual(["wild", "wild/parts/b"]);
    expect(extension.roots.map((root) => root.specifier)).toEqual([
      "wild",
      "wild/parts/a",
      "wild/parts/b",
    ]);
    expect(extension.wildcard).toEqual(["wild/parts/a"]);
    expect(extension.identity).not.toBe(without.identity);
    // A pattern no executable file matches reports whatever the revision imports.
    for (const built of [without, extension])
      expect(built.exclusions.map((row) => row.specifier)).toEqual(["wild/fonts/*"]);
    expect(decodeLibraryExtension(encodeLibraryExtension(extension), partition)).toEqual(extension);
    const linked = libraryPartitionLink(partition, roster, extension);
    expect(
      observe(
        served(linked),
        `const ns = await load(${JSON.stringify(linked.module.url)}); return [ns.a, ns.root];`,
      ),
    ).toEqual(["rootshared", "root"]);
    // Every link binding the extension names its wildcard roots, a link of part of the roster
    // too, so the link alone re-derives the extension; another extension does not re-derive it.
    for (const specifiers of [roster, ["wild"]]) {
      const link = libraryPartitionLink(partition, specifiers, extension).module;
      expect(libraryLinkWildcardFromBytes(link.bytes)).toEqual(["wild/parts/a"]);
      expect(libraryLinkModules(partition, link, extension).length).toBeGreaterThan(0);
      expect(() => libraryLinkModules(partition, link, without)).toThrow(
        /another library extension/u,
      );
    }
    const plain = libraryPartitionLink(partition, ["wild"], without).module;
    expect(libraryLinkWildcardFromBytes(plain.bytes)).toEqual([]);
    expect(() => libraryPartitionLink(partition, ["wild/parts/shared"], extension)).toThrow(
      /wild\/parts\/shared/u,
    );
  });

  test("a wildcard export whose extension cannot execute is excluded without walking the package", async () => {
    // Karst's own `./catalog/themes/*.css`: no candidate, and a missing directory elsewhere in
    // the package is never read for it.
    const styled = installed({
      styled: {
        exports: { ".": "./index.js", "./themes/*.css": "./themes/*.css" },
        files: { "index.js": "export const a = 1;\n", "themes/x.css": ":root {}\n" },
      },
    });
    const listed: string[] = [];
    const store = styled.source.files;
    const files = new Proxy(store, {
      get(target, key) {
        if (key === "list")
          return (directory: string) => {
            listed.push(directory);
            return target.list(directory);
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    expect(await libraryExtensionCandidates({ ...styled.source, files }, ["styled"])).toEqual({
      specifiers: ["styled"],
      wildcard: [],
      exclusions: [
        {
          specifier: "styled/themes/*.css",
          reason: "admission",
          file: "non-executable-export: ./themes/*.css",
        },
      ],
    });
    expect(listed.filter((directory) => directory.includes("node_modules/styled"))).toEqual([]);
  });

  test("links project packages against the partition's root instance and refuses a second copy", async () => {
    const partition = await shippedOf(project.source, ["lib"]);
    const extension = await extensionOf(partition, project, names);
    expect(extension.roots.map((root) => root.specifier)).toEqual([
      "added",
      "cjs",
      "cjsre",
      "conditional",
      "jsxpkg",
      "lazy",
      "solidish",
    ]);
    // One package that does not build excludes only itself and its consumers.
    expect(extension.exclusions.map(({ specifier, reason }) => [specifier, reason])).toEqual([
      ["broken", "build"],
      ["builtin", "builtin"],
      ["computed", "computed-require"],
      ["copier", "partition-instance"],
      ["ghost", "not-locked"],
      ["styled", "css"],
      ["untyped", "admission"],
    ]);
    expect(() => libraryPartitionLink(partition, ["untyped"], extension)).toThrow(
      /"untyped" cannot load in the browser \(admission: non-executable-export: no browser import target\)/u,
    );
    // The JSX transform's Solid import is the base library, through the shared `solid-js` base
    // module the other core specifiers re-export.
    const externalsOf = (url: string, seen = new Set<string>()): string[] => {
      if (seen.has(url)) return [];
      seen.add(url);
      const module = extension.modules.get(url)!;
      return [...module.externals, ...module.imports.flatMap((next) => externalsOf(next, seen))];
    };
    expect([
      ...new Set(externalsOf(extension.roots.find((root) => root.specifier === "jsxpkg")!.url)),
    ]).toEqual([library.url]);
    expect(extension.lazy).toHaveLength(1);
    const lazyLink = libraryPartitionLink(partition, ["lazy"], extension);
    expect(
      decode(lazyLink.closure.find((module) => decode(module.bytes).includes("register(["))!.bytes),
    ).toContain(extension.lazy[0]![0]);
    expect(libraryLinkPreloadsFromBytes(lazyLink.module.bytes).map((ref) => ref.url)).not.toContain(
      extension.lazy[0]![1],
    );
    expect(
      observe(
        served(lazyLink),
        `const ns = await load(${JSON.stringify(lazyLink.module.url)});
      return (await ns.load()).value;`,
      ),
    ).toBe(2);
    // Solid core, `solid-js/internal` included, is the base library itself, never a copy.
    expect([
      ...new Set(externalsOf(extension.roots.find((root) => root.specifier === "solidish")!.url)),
    ]).toEqual([library.url]);
    const linked = libraryPartitionLink(partition, ["added", "lib"], extension);
    expect(Object.keys(ecosystemLibraryIdsFromBytes(linked.module.bytes))).toEqual([
      "added",
      "lib",
    ]);
    // The added module imports the partition's root, so the page holds one `state`; authored
    // imports load a specifier's root URL, which keeps its default export.
    const addedRoot = extension.roots.find((root) => root.specifier === "added")!.url;
    expect(
      observe(
        served(linked),
        `const ns = await load(${JSON.stringify(linked.module.url)});
      ns.bump(); ns.bump(); return [ns.added(), (await load(${JSON.stringify(addedRoot)})).default];`,
      ),
    ).toEqual(["added:2!", "default-export"]);
    // Linking the extension alone still serves the partition root it imports.
    const alone = libraryPartitionLink(partition, ["added"], extension);
    expect(alone.closure.some((module) => module.url === rootUrl(partition, "lib"))).toBe(true);
    expect(libraryLinkModules(partition, alone.module, extension)).toEqual(alone.closure);
    const published = new Map(alone.closure.map((module) => [module.url, module.bytes]));
    expect(
      [...libraryLinkClosureUrls(alone.module.bytes, (url) => published.get(url))].sort(),
    ).toEqual(alone.closure.map((module) => module.url));
    // The same installation compiles the same bytes.
    const again = await extensionOf(partition, project, names);
    expect([...again.modules.keys()]).toEqual([...extension.modules.keys()]);
    expect(again.libraryIds).toEqual(extension.libraryIds);
  });

  test("links a vendored URL import as a root whose imports share the partition and the base library", async () => {
    const url = "https://mods.test/a.js";
    const a =
      'import { b } from "./b.js";\nimport { createSignal } from "solid-js";\nimport { read } from "lib";\n' +
      "export const greet = () => `${b}:${typeof createSignal}:${read()}`;\n";
    const b = 'export const b = "vendored";\n';
    const vendored = installed(
      { lib },
      {
        [`${ROOT}/.karst/vendor/mods.test/a.js`]: a,
        [`${ROOT}/.karst/vendor/mods.test/b.js`]: b,
      },
    );
    const lockOf = (bFile: string): VendorLock => ({
      modules: new Map([
        [
          url,
          {
            path: "mods.test/a.js",
            integrity: `sha384-${"A".repeat(64)}`,
            file: `sha384-${"a".repeat(64)}`,
          },
        ],
        [
          "https://mods.test/b.js",
          { path: "mods.test/b.js", integrity: `sha384-${"B".repeat(64)}`, file: bFile },
        ],
      ]),
    });
    const partition = await shippedOf(vendored.source, ["lib"]);
    const compile = (lock: VendorLock) =>
      compileLibraryExtension({
        partition,
        source: { ...vendored.source, vendor: lock },
        lockfile: vendored.lockfile,
        candidates: { specifiers: [url], wildcard: [], exclusions: [] },
        libraryExports: library.exports,
      });
    const extension = await compile(lockOf(`sha384-${"b".repeat(64)}`));
    expect(extension.exclusions).toEqual([]);
    const root = extension.roots.find((row) => row.specifier === url)!.url;
    expect(extension.modules.get(root)!.externals).toEqual(
      [library.url, rootUrl(partition, "lib")].sort(),
    );
    const linked = libraryPartitionLink(partition, [url], extension);
    expect(Object.keys(ecosystemLibraryIdsFromBytes(linked.module.bytes))).toEqual([url]);
    const modules = new Map([
      ...served(linked),
      // An extension chunk imports every base library name its Solid edges resolve through.
      [
        library.url,
        `export const createSignal = () => 0;\nexport const ${library.exports.slice(1).join(" = 0, ")} = 0;\n`,
      ],
    ]);
    expect(
      observe(
        modules,
        `await load(${JSON.stringify(linked.module.url)});
      return (await load(${JSON.stringify(root)})).greet();`,
      ),
    ).toBe("vendored:function:0");
    // The binding names the vendored files by the hashes the lock records.
    const moved = await compile(lockOf(`sha384-${"c".repeat(64)}`));
    expect(moved.libraryIds[url]).not.toBe(extension.libraryIds[url]);
    // A URL the lock does not record cannot resolve.
    const missing = await compileLibraryExtension({
      partition,
      source: { ...vendored.source, vendor: lockOf(`sha384-${"b".repeat(64)}`) },
      lockfile: vendored.lockfile,
      candidates: { specifiers: ["https://mods.test/other.js"], wildcard: [], exclusions: [] },
      libraryExports: library.exports,
    });
    expect(missing.exclusions).toMatchObject([
      { specifier: "https://mods.test/other.js", reason: "unresolved" },
    ]);
  });

  test("extension lazy keys and modules do not depend on the partition identity", async () => {
    const partition = await shippedOf(project.source, ["lib"]);
    const other = await shippedOf(project.source, ["lib"], "another-compiler");
    expect(other.identity).not.toBe(partition.identity);
    const [extension, moved] = await Promise.all(
      [partition, other].map((row) => extensionOf(row, project, ["lazy"])),
    );
    expect(moved!.lazy).toHaveLength(1);
    expect(moved!.lazy).toEqual(extension!.lazy);
    expect([...moved!.modules.keys()]).toEqual([...extension!.modules.keys()]);
    // The extension still names the partition it links against.
    expect(moved!.identity).not.toBe(extension!.identity);
  });

  test("loads CommonJS and conditional packages as ES modules with Node's names", async () => {
    const partition = await shippedOf(project.source, ["lib"]);
    const extension = await extensionOf(partition, project, ["cjs", "cjsre", "conditional"]);
    const linked = libraryPartitionLink(partition, ["cjs", "cjsre", "conditional"], extension);
    const roots = Object.fromEntries(extension.roots.map((root) => [root.specifier, root.url]));
    expect(
      observe(
        served(linked),
        `await load(${JSON.stringify(linked.module.url)});
      const cjs = await load(${JSON.stringify(roots.cjs)});
      const cjsre = await load(${JSON.stringify(roots.cjsre)});
      const conditional = await load(${JSON.stringify(roots.conditional)});
      return { names: Object.keys(cjs).sort(), named: cjs.named, default: cjs.default,
        deep: cjsre.deep, reexportDefault: cjsre.default, where: conditional.where };`,
      ),
    ).toEqual({
      names: ["default", "named", "other"],
      named: "named",
      default: { named: "named", other: 2 },
      deep: "deep",
      reexportDefault: { deep: "deep" },
      where: "browser",
    });
  });

  test("refuses a builtin, a computed require and an unlocked package with coded repairs", async () => {
    const partition = await shippedOf(project.source, ["lib"]);
    const extension = await extensionOf(partition, project, [
      "builtin",
      "computed",
      "copier",
      "ghost",
    ]);
    const refusal = (specifier: string) => {
      try {
        libraryPartitionLink(partition, [specifier], extension);
      } catch (error) {
        return error;
      }
      throw new Error(`expected ${specifier} to be refused`);
    };
    expect(refusal("builtin")).toMatchObject({
      code: "KST_DEPENDENCY_NODE_BUILTIN",
      fault: "user",
      params: { specifier: "builtin", reason: "builtin" },
      repair: { id: "replace-dependency", params: { package: "builtin", version: "1.0.0" } },
    });
    expect(refusal("computed")).toMatchObject({
      code: "KST_DEPENDENCY_COMPUTED_REQUIRE",
      params: { reason: "computed-require" },
      repair: { id: "replace-dependency", params: { package: "computed", version: "1.0.0" } },
    });
    expect(refusal("copier")).toMatchObject({
      code: "KST_DEPENDENCY_SECOND_INSTANCE",
      params: { reason: "partition-instance", detail: "lib@1.0.0:state.js" },
      repair: { id: "replace-dependency", params: { package: "copier", version: "1.0.0" } },
    });
    expect(refusal("ghost")).toMatchObject({
      code: "KST_DEPENDENCY_NOT_LOCKED",
      params: { reason: "not-locked" },
      repair: { id: "reinstall-dependencies", params: { package: "ghost", version: "1.0.0" } },
    });
    expect(refusal("ghost")).toBeInstanceOf(ClientInstalledPackageError);
  });

  test("binds a package locked by an https tarball URL at its archive's version", async () => {
    // The URL names no version; the lock and the installed package.json both say 0.3.0-next.12.
    const tarball = installed({
      lib,
      pr: {
        version: "0.3.0-next.12",
        tarball: "https://pkg.pr.new/pr@abc1234",
        files: { "index.js": 'import { read } from "lib";\nexport const pr = () => read();\n' },
      },
    });
    const partition = await shippedOf(project.source, ["lib"]);
    const extension = await extensionOf(partition, tarball, ["pr"]);
    expect(extension.exclusions).toEqual([]);
    expect(extension.libraryIds.pr).toMatch(/^b3:/u);
  });

  test("binds each root to the lock instances its build reached", async () => {
    const partition = await shippedOf(project.source, ["lib"]);
    const base = await extensionOf(partition, project, ["added", "solidish"]);
    // Another package's lock instance moves no binding; the root's own instance does.
    const unrelated = installed({
      lib,
      added: {
        dependencies: { lib: "1.0.0" },
        files: {
          "index.js":
            'import { read } from "lib";\nimport { suffix } from "./suffix.js";\n' +
            'export const added = () => `added:${read()}${suffix}`;\nexport default "default-export";\n',
          "suffix.js": 'export const suffix = "!";\n',
        },
      },
      solidish: { version: "1.1.0", files: { "index.js": "export const signal = 1;\n" } },
    });
    const moved = await extensionOf(partition, unrelated, ["added", "solidish"]);
    expect(moved.libraryIds.added).toBe(base.libraryIds.added);
    expect(moved.libraryIds.solidish).not.toBe(base.libraryIds.solidish);
  });

  test("keeps a selected file's side effects and drops a side-effect-free module the root does not use", async () => {
    // The package's `sideEffects` names only `effect.js`; `chart.js` runs a top-level effect but is
    // marked free of them, and the `used` root reaches it only through an unused re-export.
    const { source } = installed({
      karst: {
        exports: { "./used": "./consumer.js" },
        sideEffects: ["./effect.js"],
        files: {
          "consumer.js": 'export { Button } from "./index.js";',
          "index.js": 'export { Button } from "./button.js"; export { Chart } from "./chart.js";',
          "button.js": 'import "./effect.js"; export const Button = () => 42;',
          "chart.js": "globalThis.__karstUnselectedChart = true; export const Chart = () => 0;",
          "effect.js": "globalThis.__karstSelectedEffect = true;",
        },
      },
    });
    const partition = await compileLibraryPartition({
      compiler,
      source,
      packages: ["karst"],
      library,
    });
    const text = [...partition.modules.values()].map((module) => decode(module.bytes)).join("\n");
    expect(text).toContain("__karstSelectedEffect");
    expect(text).not.toContain("__karstUnselectedChart");
  });

  test("builds each installed copy as its own module, with the same ids on every build", async () => {
    // `a` and `b` each nest their own `x@1.0.0`; Node loads two copies, each with its own counter.
    const copy = {
      files: { "index.js": "let c = 0;\nexport const v = 1;\nexport const n = () => ++c;\n" },
    };
    const copies = installed({
      lib,
      x: { version: "2.0.0", files: { "index.js": "export const v = 2;\n" } },
      a: {
        dependencies: { x: "1.0.0" },
        files: { "index.js": 'import { v, n } from "x";\nexport const a = () => [v, n()];\n' },
      },
      "a/node_modules/x": copy,
      b: {
        dependencies: { x: "1.0.0" },
        files: { "index.js": 'import { v, n } from "x";\nexport const b = () => [v, n()];\n' },
      },
      "b/node_modules/x": copy,
    });
    const partition = await shippedOf(copies.source, ["lib"]);
    const builds = await Promise.all(
      [0, 1, 2, 3].map(() => extensionOf(partition, copies, ["a", "b", "x"])),
    );
    for (const build of builds.slice(1)) {
      expect(build.libraryIds).toEqual(builds[0]!.libraryIds);
      expect([...build.modules.keys()]).toEqual([...builds[0]!.modules.keys()]);
    }
    const extension = builds[0]!;
    expect(extension.roots.map((root) => root.specifier)).toEqual(["a", "b", "x"]);
    expect(new Set(Object.values(extension.libraryIds)).size).toBe(3);
    const linked = libraryPartitionLink(partition, ["a", "b", "x"], extension);
    const roots = Object.fromEntries(extension.roots.map((root) => [root.specifier, root.url]));
    expect(
      observe(
        served(linked),
        `await load(${JSON.stringify(linked.module.url)});
      const a = await load(${JSON.stringify(roots.a)}), b = await load(${JSON.stringify(roots.b)});
      return [a.a(), a.a(), b.b(), (await load(${JSON.stringify(roots.x)})).v];`,
      ),
    ).toEqual([[1, 1], [1, 2], [1, 1], 2]);
  });

  test("bundles the requires esbuild resolves and codes the edges it cannot", async () => {
    const requiring = installed({
      lib,
      commented: {
        type: "commonjs",
        files: {
          "index.js":
            "// Native crypto import via require (NodeJS)\n" +
            'var note = "require(x)";\nmodule.exports = { note };\n',
        },
      },
      ignored: {
        type: "commonjs",
        browser: { fs: false },
        files: {
          "index.js":
            'var fs = require(/* webpackIgnore: true */ "fs");\nmodule.exports = { fs: typeof fs };\n',
        },
      },
      globbed: {
        type: "commonjs",
        files: {
          "index.js": 'module.exports = (n) => require("./b" + n);\n',
          "b1.js": 'module.exports = "one";\n',
        },
      },
      optional: {
        type: "commonjs",
        files: {
          "index.js":
            'var d;\ntry { d = require("not-installed"); } catch { d = null; }\nmodule.exports = { d };\n',
        },
      },
      esflag: {
        type: "commonjs",
        files: {
          "index.js":
            'Object.defineProperty(exports, "__esModule", { value: true });\n' +
            'exports.default = function fn() { return "fn"; };\nexports.named = 1;\n',
        },
      },
      computed: {
        type: "commonjs",
        files: { "index.js": "module.exports = (name) => require(name);\n" },
      },
      missing: { files: { "index.js": 'export { x } from "./nope.js";\n' } },
      missingRequire: {
        type: "commonjs",
        files: { "index.js": 'module.exports = require("./nope.js");\n' },
      },
    });
    const partition = await shippedOf(requiring.source, ["lib"]);
    const extension = await extensionOf(partition, requiring, [
      "commented",
      "computed",
      "esflag",
      "globbed",
      "ignored",
      "missing",
      "missingRequire",
      "optional",
    ]);
    expect(extension.roots.map((root) => root.specifier)).toEqual([
      "commented",
      "esflag",
      "ignored",
      "optional",
    ]);
    // esbuild expands a glob-shaped `require` over the real file system only: through the resolver it would match nothing.
    expect(extension.exclusions.map(({ specifier, reason }) => [specifier, reason])).toEqual([
      ["computed", "computed-require"],
      ["globbed", "computed-require"],
      ["missing", "unresolved-import"],
      ["missingRequire", "unresolved-import"],
    ]);
    expect(extension.exclusions[0]!.file).toBe(
      "computed@1.0.0:index.js:1: module.exports = (name) => require(name);",
    );
    let refusal: unknown;
    try {
      libraryPartitionLink(partition, ["missing"], extension);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: "KST_DEPENDENCY_IMPORT_UNRESOLVED",
      params: { reason: "unresolved-import" },
      repair: { id: "replace-dependency", params: { package: "missing", version: "1.0.0" } },
    });
    const linked = libraryPartitionLink(
      partition,
      ["commented", "esflag", "ignored", "optional"],
      extension,
    );
    const roots = Object.fromEntries(extension.roots.map((root) => [root.specifier, root.url]));
    // Node's `import` of CommonJS: default is `module.exports`, whatever `__esModule` says.
    expect(
      observe(
        served(linked),
        `await load(${JSON.stringify(linked.module.url)});
      const esflag = await load(${JSON.stringify(roots.esflag)});
      return { note: (await load(${JSON.stringify(roots.commented)})).note,
        esflag: [typeof esflag.default, typeof esflag.default.default, esflag.default.named, esflag.named],
        ignored: (await load(${JSON.stringify(roots.ignored)})).fs,
        optional: (await load(${JSON.stringify(roots.optional)})).d };`,
      ),
    ).toEqual({
      note: "require(x)",
      esflag: ["object", "function", 1, 1],
      ignored: "object",
      optional: null,
    });
  });

  test("a Solid core named import of a name the base library lacks is unresolved-import; a namespace read is undefined", async () => {
    const solid = installed({
      lib,
      signals: {
        files: {
          "index.js":
            'import { setContext } from "@solidjs/signals";\nexport const set = setContext;\n',
        },
      },
      named: {
        files: { "index.js": 'import { notAName } from "solid-js";\nexport const v = notAName;\n' },
      },
      // `@solidjs/signals` re-exports the `solid-js` base module; the refusal names the one used.
      fromSignals: {
        files: {
          "index.js": 'import { notAName } from "@solidjs/signals";\nexport const v = notAName;\n',
        },
      },
      // An unused named import is dropped, so nothing reads the missing name.
      unused: {
        files: { "index.js": 'import { notAName } from "solid-js";\nexport const v = 1;\n' },
      },
      // As on stock Solid, a namespace member the base library lacks reads `undefined`.
      member: {
        files: {
          "index.js":
            'import * as S from "solid-js";\nexport const v = () => S.notAName ?? "fallback";\n',
        },
      },
    });
    const partition = await shippedOf(solid.source, ["lib"]);
    const extension = await compileLibraryExtension({
      partition,
      source: solid.source,
      lockfile: solid.lockfile,
      candidates: await libraryExtensionCandidates(solid.source, [
        "fromSignals",
        "member",
        "named",
        "signals",
        "unused",
      ]),
      libraryExports: ["createSignal", "setContext"],
    });
    expect(extension.roots.map((root) => root.specifier)).toEqual(["member", "signals", "unused"]);
    expect(extension.exclusions.map(({ specifier, reason }) => [specifier, reason])).toEqual([
      ["fromSignals", "unresolved-import"],
      ["named", "unresolved-import"],
    ]);
    const linked = libraryPartitionLink(partition, ["member"], extension);
    const member = extension.roots.find((root) => root.specifier === "member")!.url;
    expect(
      observe(
        new Map([
          ...served(linked),
          [
            library.url,
            "export const createSignal = () => 0;\nexport const setContext = () => 0;\n",
          ],
        ]),
        `await load(${JSON.stringify(linked.module.url)});
      return (await load(${JSON.stringify(member)})).v();`,
      ),
    ).toBe("fallback");
    for (const [specifier, core] of [
      ["fromSignals", "@solidjs/signals"],
      ["named", "solid-js"],
    ] as const) {
      let refusal: unknown;
      try {
        libraryPartitionLink(partition, [specifier], extension);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toMatchObject({
        code: "KST_DEPENDENCY_IMPORT_UNRESOLVED",
        params: { reason: "unresolved-import", detail: expect.stringContaining("notAName") },
      });
      // The detail names the file, the Solid specifier and the name.
      const { detail } = (refusal as { params: { detail: string } }).params;
      expect(detail).toContain(specifier);
      expect(detail).toContain(`"base:${core}"`);
    }
  });

  test("maps a pnpm closure through its importers' lock edges, else a unique name and version", () => {
    // Two `b@1.0.0` instances differ by peer; only `a`'s lock edge says which one `a` reached.
    const lockfile = parseLockfile({
      "pnpm-lock.yaml": encode(`lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      a:
        specifier: 1.0.0
        version: 1.0.0
      p:
        specifier: 1.0.0
        version: 1.0.0

packages:

  a@1.0.0:
    resolution: {integrity: sha512-a}

  b@1.0.0:
    resolution: {integrity: sha512-b}

  p@1.0.0:
    resolution: {integrity: sha512-p1}

  p@2.0.0:
    resolution: {integrity: sha512-p2}

  q@1.0.0:
    resolution: {integrity: sha512-q}

snapshots:

  a@1.0.0:
    dependencies:
      b: 1.0.0(p@2.0.0)

  b@1.0.0(p@1.0.0):
    dependencies:
      p: 1.0.0

  b@1.0.0(p@2.0.0):
    dependencies:
      p: 2.0.0

  p@1.0.0: {}

  p@2.0.0: {}

  q@1.0.0: {}
`),
    })!;
    const store = `${ROOT}/node_modules/.pnpm`;
    const pkg = (name: string, version: string, dir: string) => ({
      name,
      version,
      root: `${store}/${dir}/node_modules/${name}`,
    });
    const a = pkg("a", "1.0.0", "a@1.0.0");
    const b = pkg("b", "1.0.0", "b@1.0.0_p@2.0.0");
    const p = pkg("p", "2.0.0", "p@2.0.0");
    const q = pkg("q", "1.0.0", "q@1.0.0");
    const closure = (
      packages: readonly (typeof a)[],
      edges: readonly [string, string, string][],
    ) => ({
      files: new Set<string>(),
      packages: new Map(packages.map((row) => [row.root, row])),
      edges,
    });
    // `q` is reached by no lock edge (a dynamic import of an undeclared package), so it maps as the one `q@1.0.0`.
    expect(
      lockInstancesOf(
        lockfile,
        ROOT,
        a,
        closure(
          [a, b, p, q],
          [
            [a.root, "b", b.root],
            [b.root, "p", p.root],
            [a.root, "q", q.root],
          ],
        ),
      ),
    ).toEqual({
      root: "a@1.0.0",
      instances: ["a@1.0.0", "b@1.0.0(p@2.0.0)", "p@2.0.0", "q@1.0.0"],
      edges: [
        ["a@1.0.0", "b", "b@1.0.0(p@2.0.0)"],
        ["a@1.0.0", "q", "q@1.0.0"],
        ["b@1.0.0(p@2.0.0)", "p", "p@2.0.0"],
      ],
    });
    // A `b@1.0.0` no lock edge reaches has two instances to choose from: not locked.
    const loose = pkg("b", "1.0.0", "b@1.0.0_p@1.0.0");
    expect(
      lockInstancesOf(lockfile, ROOT, a, closure([a, q, loose], [[a.root, "q", q.root]])),
    ).toEqual({ missing: loose });
  });

  // Both roots take `count` from `held`, a package they depend on, so it is in a shared chunk;
  // `unused` is dropped.
  const holding = installed({
    lib: {
      dependencies: { held: "1.0.0" },
      files: {
        "index.js": 'import { count } from "held";\nexport const viaLib = () => count();\n',
      },
    },
    lib2: {
      dependencies: { held: "1.0.0" },
      files: {
        "index.js": 'import { count } from "held";\nexport const viaLib2 = () => count();\n',
      },
    },
    held: {
      files: {
        "index.js":
          "let calls = 0;\nexport function count() { return ++calls; }\n" +
          'export function unused() { return "held-unused-marker"; }\n',
      },
    },
    user: {
      dependencies: { held: "1.0.0" },
      files: {
        "index.js": 'import { count } from "held";\nexport const viaUser = () => count();\n',
      },
    },
    greedy: {
      dependencies: { held: "1.0.0" },
      files: { "index.js": 'import { unused } from "held";\nexport const greedy = unused;\n' },
    },
    dynamic: {
      dependencies: { held: "1.0.0" },
      files: { "index.js": 'export const load = () => import("held");\n' },
    },
    spread: {
      dependencies: { held: "1.0.0" },
      files: { "index.js": 'import * as held from "held";\nexport const spread = held.unused;\n' },
    },
    other: {
      dependencies: { held: "2.0.0" },
      files: {
        "index.js": 'import { count } from "held";\nexport const viaOther = () => count();\n',
      },
    },
    "other/node_modules/held": {
      version: "2.0.0",
      files: { "index.js": "let calls = 100;\nexport function count() { return ++calls; }\n" },
    },
  });
  const holdingPartition = () => shippedOf(holding.source, ["lib", "lib2"]);
  const direct = ["dynamic", "greedy", "held", "other", "spread", "user"];

  test("holds a package the partition reaches as a root of the names it keeps, adding no dropped code", async () => {
    const partition = await holdingPartition();
    expect(partition.held.map(({ file, exports }) => [file, exports])).toEqual([
      ["held@1.0.0:index.js", ["count"]],
    ]);
    expect(
      [...partition.modules.values()].some((module) =>
        decode(module.bytes).includes("held-unused-marker"),
      ),
    ).toBe(false);
    // The held root is one more module; the root's own closure does not reach it.
    expect(
      libraryPartitionClosure(partition, [rootUrl(partition, "lib")]).has(partition.held[0]!.url),
    ).toBe(false);
    expect(partition.packages).toEqual(["held@1.0.0", "lib2@1.0.0", "lib@1.0.0"]);
    expect(decodeLibraryPartition(encodeLibraryPartition(partition))).toEqual(partition);
  });

  test("names a held facade by its file, so a change of the held set renames no other held facade", async () => {
    // `held` sits in the chunk `lib` and `lib2` share, `alpha` in the one `lib2` and `lib3` share.
    const holdingAlpha = (alpha: boolean) => {
      const takeAlpha = alpha ? 'import { first } from "alpha";\n' : "";
      const useAlpha = alpha ? ", first()" : "";
      return installed({
        lib: {
          dependencies: { held: "1.0.0" },
          files: {
            "index.js": 'import { count } from "held";\nexport const viaLib = () => count();\n',
          },
        },
        lib2: {
          dependencies: { held: "1.0.0", alpha: "1.0.0" },
          files: {
            "index.js": `import { count } from "held";\n${takeAlpha}export const viaLib2 = () => [count()${useAlpha}];\n`,
          },
        },
        lib3: {
          dependencies: { alpha: "1.0.0" },
          files: { "index.js": `${takeAlpha}export const viaLib3 = () => [3${useAlpha}];\n` },
        },
        held: {
          files: { "index.js": "let calls = 0;\nexport function count() { return ++calls; }\n" },
        },
        alpha: { files: { "index.js": 'export function first() { return "alpha"; }\n' } },
      }).source;
    };
    const [both, heldOnly] = await Promise.all(
      [true, false].map((alpha) => shippedOf(holdingAlpha(alpha), ["lib", "lib2", "lib3"])),
    );
    expect(both!.held.map(({ file }) => file)).toEqual([
      "alpha@1.0.0:index.js",
      "held@1.0.0:index.js",
    ]);
    expect(heldOnly!.held).toEqual([both!.held[1]]);
    expect(rootUrl(heldOnly!, "lib")).toBe(rootUrl(both!, "lib"));
  });

  // `held` and `held/x` re-export each other with `export *`; the roots take `a` from one and `b` from
  // the other, so both facades keep both names, whichever side the analysis reaches first.
  const cycle = (first: string, second: string) =>
    installed({
      lib: {
        dependencies: { held: "1.0.0" },
        files: {
          "index.js": `import { a } from "${first}";\nimport { b } from "${second}";\nexport const viaLib = () => [a(), b()];\n`,
        },
      },
      lib2: {
        dependencies: { held: "1.0.0" },
        files: {
          "index.js": `import { a } from "${first}";\nimport { b } from "${second}";\nexport const viaLib2 = () => [a(), b()];\n`,
        },
      },
      held: {
        exports: { ".": "./index.js", "./x": "./x.js" },
        files: {
          "index.js":
            'export * from "./x.js";\nexport function a() { return 1; }\nexport function dropped() { return 0; }\n',
          "x.js": 'export * from "./index.js";\nexport function b() { return 2; }\n',
        },
      },
    });

  test.each([
    ["held", "held/x"],
    ["held/x", "held"],
  ] as const)(
    "keeps the names of an export-star cycle taken as %s then %s",
    async (first, second) => {
      const partition = await shippedOf(cycle(first, second).source, ["lib", "lib2"]);
      expect(partition.held.map(({ file, exports }) => [file, [...exports].sort()])).toEqual([
        ["held@1.0.0:index.js", ["a", "b"]],
        ["held@1.0.0:x.js", ["a", "b"]],
      ]);
    },
  );

  test("binds a direct import of a held package to the held root and refuses names it does not keep", async () => {
    const partition = await holdingPartition();
    const extension = await extensionOf(partition, holding, direct);
    const held = partition.held[0]!;
    expect(extension.roots.find((root) => root.specifier === "held")).toEqual({
      specifier: "held",
      url: held.url,
      exports: ["count"],
    });
    expect(extension.roots.map((root) => root.specifier)).toEqual(["held", "other", "user"]);
    expect(extension.exclusions.map(({ specifier, reason }) => [specifier, reason])).toEqual([
      ["dynamic", "partition-export"],
      ["greedy", "partition-export"],
      ["spread", "partition-export"],
    ]);
    expect(
      extension.modules.get(extension.roots.find((root) => root.specifier === "user")!.url)!
        .externals,
    ).toEqual([held.url]);
    // The partition, the held root and the added package share one `calls`; another version is its own copy.
    const linked = libraryPartitionLink(partition, ["held", "lib", "other", "user"], extension);
    expect(linked.closure.some((module) => module.url === held.url)).toBe(true);
    expect(
      observe(
        served(linked),
        `const ns = await load(${JSON.stringify(linked.module.url)});
      return [ns.viaLib(), ns.viaUser(), ns.count(), ns.viaOther()];`,
      ),
    ).toEqual([1, 2, 3, 101]);
    // A link of the held specifier alone loads no extension module.
    const alone = libraryPartitionLink(partition, ["held"], extension);
    expect(alone.closure.every((module) => !extension.modules.has(module.url))).toBe(true);
    expect(libraryLinkModules(partition, alone.module, extension)).toEqual(alone.closure);
  });

  test("limits authored imports of a held root to the names it keeps", async () => {
    const partition = await holdingPartition();
    const extension = await extensionOf(partition, holding, direct);
    const held = partition.held[0]!;
    const linked = libraryPartitionLink(partition, ["held", "lib"], extension);
    expect(libraryLinkLimitsFromBytes(linked.module.bytes)).toEqual(
      new Map([[held.url, new Set(["count"])]]),
    );
    expect(libraryLinkPreloadsFromBytes(linked.module.bytes).map(({ url }) => url)).toContain(
      held.url,
    );
    // A link that does not name the held specifier limits nothing.
    expect(
      libraryLinkLimitsFromBytes(libraryPartitionLink(partition, ["lib"], extension).module.bytes)
        .size,
    ).toBe(0);

    const urls = new Map([["held", held.url]]);
    const limits = new Map([["held", ["count"]]]);
    const rewrite = (code: string) =>
      rewriteSpecifiers(code, urls, "s1" as never, undefined, null, undefined, limits).code;
    expect(
      rewrite('import { count } from "held";\nimport type { Unused } from "held";\ncount();\n'),
    ).toContain(JSON.stringify(held.url));
    const refusal = (code: string) => {
      try {
        rewrite(code);
      } catch (error) {
        return error;
      }
      throw new Error("expected a refusal");
    };
    for (const [code, name] of [
      ['import { unused } from "held";\n', "unused"],
      ['import * as ns from "held";\n', "*"],
    ] as const) {
      const error = refusal(code);
      expect(error).toBeInstanceOf(ClientHeldExportError);
      expect(error).toMatchObject({
        code: "KST_HELD_LIBRARY_EXPORT_UNAVAILABLE",
        fault: "user",
        repair: { id: "remove-import", params: { specifier: "held", name, exports: ["count"] } },
      });
    }

    const idOf = Object.assign(() => "b3:held", {
      exportsOf: (specifier: string) => (specifier === "held" ? ["count"] : undefined),
    });
    const row = (importedName: string) =>
      ({ specifier: "held", importedName, localSlot: "s1" }) as never;
    expect(clientHostBindingOf(row("count"), "relaxed", idOf).exportName).toBe("count");
    expect(() => clientHostBindingOf(row("unused"), "relaxed", idOf)).toThrow(
      ClientHeldExportError,
    );
  });
});

describe("barrel imports", () => {
  // Lucide's shape: the entry stars an icon index and an alias file, which bind each icon file's
  // default by `import x from` + `export { x as Name }`; one alias file re-exports another icon.
  const glyphs = installed({
    glyphs: {
      exports: { ".": "./index.js", "./icons/*": "./icons/*.js" },
      sideEffects: false,
      files: {
        "index.js":
          'export * from "./icons/index.js"; export * from "./aliases.js";\n' +
          'import * as icons from "./icons/index.js"; import { default as Icon } from "./Icon.js";\n' +
          "export { Icon, icons }; export const local = 1;",
        "Icon.js":
          'export const make = (name) => () => name; export default function Icon() { return "icon"; }',
        "aliases.js":
          'import { default as a } from "./icons/alert-triangle.js";\n' +
          'import { default as b } from "./icons/bell.js";\n' +
          'import { default as s } from "./icons/star.js";\n' +
          "export { a as AlertTriangle, b as BellIcon, s as Sparkle };",
        "icons/index.js":
          'import { default as d1 } from "./bell.js"; import d2 from "./triangle-alert.js";\n' +
          'import { default as d3 } from "./star.js";\n' +
          "export { d1 as Bell, d2 as TriangleAlert, d3 as Star };",
        "icons/bell.js":
          'import { make } from "../Icon.js"; const Bell = make("bell"); export default Bell;',
        "icons/triangle-alert.js":
          'import { make } from "../Icon.js"; export default make("triangle-alert");',
        "icons/alert-triangle.js":
          'import { default as d } from "./triangle-alert.js"; export { d as default };',
        // `Sparkle` here would collide with the barrel's `Sparkle` alias of this file's default.
        "icons/star.js":
          'import { make } from "../Icon.js"; export default make("star"); export const Sparkle = "own";',
      },
    },
  });
  let barrelPartition: Promise<LibraryPartition> | undefined;
  const glyphPartition = () =>
    (barrelPartition ??= compileLibraryPartition({
      compiler,
      source: glyphs.source,
      packages: ["glyphs"],
      library,
    }));
  const table = (partition: LibraryPartition, entry: string) =>
    Object.fromEntries(partition.barrels.get(entry) ?? []);

  test("maps each name whose definition is another root's entry file to that root", async () => {
    const partition = await glyphPartition();
    const bell = ["glyphs/icons/bell", "default"];
    const triangle = ["glyphs/icons/triangle-alert", "default"];
    // `Icon` is defined in no root's entry, `icons` is a namespace, `local` is the entry's own, and
    // `Sparkle` would shadow the star root's own `Sparkle`: all stay on the entry.
    expect(table(partition, "glyphs")).toEqual({
      AlertTriangle: triangle,
      Bell: bell,
      BellIcon: bell,
      Star: ["glyphs/icons/star", "default"],
      TriangleAlert: triangle,
    });
    // Every root that re-exports another root's entry has a row, an icon index or alias included.
    expect(table(partition, "glyphs/icons/index")).toEqual({
      Bell: bell,
      Star: ["glyphs/icons/star", "default"],
      TriangleAlert: triangle,
    });
    expect(table(partition, "glyphs/icons/alert-triangle")).toEqual({ default: triangle });
    expect([...partition.barrels.keys()].sort()).toEqual([
      "glyphs",
      "glyphs/icons/alert-triangle",
      "glyphs/icons/index",
    ]);
    const encoded = encodeLibraryPartition(partition);
    const decoded = decodeLibraryPartition(encoded);
    expect(decoded.barrels).toEqual(partition.barrels);
    type Record = { codec: string; barrels: [string[], [string, string, string[]][]][] };
    const tampered = withIndex<Record>(encoded, (record) => {
      expect(record.codec).toBe("library-partition-record-v8");
      // Rows group by target: `Bell` and `BellIcon` share one row.
      expect(record.barrels[0]).toEqual([
        ["glyphs"],
        [
          ["glyphs/icons/bell", "default", ["Bell", "BellIcon"]],
          ["glyphs/icons/star", "default", ["Star"]],
          ["glyphs/icons/triangle-alert", "default", ["AlertTriangle", "TriangleAlert"]],
        ],
      ]);
      record.barrels[0]![1][0]![0] = "glyphs/icons/missing";
    });
    expect(() => decodeLibraryPartition(tampered)).toThrow(/barrel/u);
  });

  test("links only the defining roots, whose namespaces answer the barrel names", async () => {
    const partition = await glyphPartition();
    const roots = ["glyphs/icons/bell", "glyphs/icons/triangle-alert"];
    const linked = libraryPartitionLink(partition, roots);
    const urls = new Set(linked.closure.map((module) => module.url));
    expect(urls.has(rootUrl(partition, "glyphs"))).toBe(false);
    expect(urls.has(rootUrl(partition, "glyphs/icons/star"))).toBe(false);
    expect(Object.keys(ecosystemLibraryIdsFromBytes(linked.module.bytes))).toEqual(roots);
    expect(libraryLinkModules(partition, linked.module)).toEqual(linked.closure);
    const served = new Map([
      [linked.module.url, decode(linked.module.bytes)],
      ...linked.closure.map((module) => [module.url, decode(module.bytes)] as const),
    ]);
    // An interpreted binding reads the target root's link namespace by its authored name.
    expect(
      observe(
        served,
        `const link = await load(${JSON.stringify(linked.module.url)});
      const ns = link.__karstEcosystemLibraryNamespacesV1;
      const bell = ns["glyphs/icons/bell"], triangle = ns["glyphs/icons/triangle-alert"];
      return [bell.default(), bell.Bell(), bell.BellIcon(), triangle.AlertTriangle(),
        triangle.TriangleAlert(), Object.hasOwn(bell, "Star"), Object.keys(bell)];`,
      ),
    ).toEqual(["bell", "bell", "bell", "triangle-alert", "triangle-alert", false, ["default"]]);
    // The interpreter binds each barrel name to its defining root's identity.
    const ids = Object.assign(
      (specifier: string) =>
        roots.includes(specifier) ? partition.libraryIds[specifier] : undefined,
      {
        barrelOf: (specifier: string, name: string) => partition.barrels.get(specifier)?.get(name),
      },
    );
    const row = (importedName: string) =>
      ({ specifier: "glyphs", importedName, localSlot: `app#${importedName}` }) as never;
    expect(clientHostBindingOf(row("AlertTriangle"), "relaxed", ids)).toMatchObject({
      specifier: "glyphs",
      exportName: "AlertTriangle",
      installedLibraryId: partition.libraryIds["glyphs/icons/triangle-alert"],
    });
    expect(() => clientHostBindingOf(row("Icon"), "relaxed", ids)).toThrow(
      /no installed module: glyphs$/u,
    );
  });
});
