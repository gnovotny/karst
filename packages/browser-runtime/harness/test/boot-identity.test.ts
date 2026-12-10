// Which `/workspace/` files keep the image's identity. boot.js runs
// here over a fake `fs`: a file of a package the image holds loads as the image's lowered copy; a
// package the Karst installer wrote or replaced loads from its own bytes, as a runtime module.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(new URL("../../web/boot.js", import.meta.url), "utf8");
const VERSION = "a".repeat(64);
const MODULE_BASE = `/image-worker/${VERSION}/`;
const PI = "node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js";
const NESTED = "node_modules/a/node_modules/b/index.js";
const RECORD = "/workspace/node_modules/.karst-install.json";
const TYPESCRIPT = "node_modules/typescript/lib/typescript.js";
const PROJECT_SCRIPT = "scripts/build.cjs";
const PGLITE = "node_modules/@electric-sql/pglite/dist/index.cjs";
/** A release package's lowered ES module and CommonJS facade: twins under `browser/`. */
const SOLID = "karst/node_modules/solid-js/dist/server.js";
const FACADE = "karst/node_modules/cjs-pkg/index.js";

const reads: string[] = [];

interface Boot {
  loweredUrl(path: string): string | undefined;
  entryUrl(path: string): string | undefined;
  dynamicImportOffsets(path: string): number[] | undefined;
  sharedImageUrl(path: string): string | undefined;
  loweredInstance(path: string, reusable: boolean): string | undefined;
}

/** browser-node's loader state the boot reads: imports that settled, and files loaded from their bytes. */
interface LoaderState {
  readonly evaluated: Set<string>;
  readonly fromBytes: Set<string>;
}

function boot(
  files: Record<string, string | Error>,
  loader: LoaderState = { evaluated: new Set(), fromBytes: new Set() },
): Boot {
  const all: Record<string, string | Error> = {
    "/layer/boot.json": JSON.stringify({ moduleBase: MODULE_BASE, imageVersion: VERSION }),
    "/runtime/browser/lowered.json": JSON.stringify({
      modules: [
        `starter/${PI}`,
        `starter/${NESTED}`,
        "karst/dist/bin.js",
        "karst/dist/chunk.js",
        "karst/dist/lazy.js",
        "karst/dist/strada-lsp-server.js",
        FACADE,
        SOLID,
      ],
      esModules: [
        `starter/${PI}`,
        `starter/${NESTED}`,
        "karst/dist/bin.js",
        "karst/dist/chunk.js",
        "karst/dist/lazy.js",
        "karst/dist/strada-lsp-server.js",
        SOLID,
      ],
      copies: { "starter/node_modules/karst/dist/": "karst/dist/" },
      inPlace: ["karst/dist/"],
      staticImports: { "karst/dist/bin.js": ["karst/dist/chunk.js"] },
      dynamicImportTargets: { "karst/dist/chunk.js": ["karst/dist/lazy.js"] },
      dynamicImports: {
        [`starter/${TYPESCRIPT}`]: [],
        [`starter/${PROJECT_SCRIPT}`]: [7],
        [`starter/${PGLITE}`]: [12, 40],
        "karst/node_modules/typescript/lib/typescript.js": [],
      },
    }),
    ...files,
  };
  const missing = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
  const fs = {
    existsSync: (path: string) => path in all,
    readFileSync: (path: string) => {
      if (!(path in all)) throw missing(path);
      reads.push(path);
      const content = all[path]!;
      if (content instanceof Error) throw content;
      return content;
    },
    statSync: (path: string) => {
      if (!(path in all)) throw missing(path);
      const content = all[path]!;
      return { mtimeMs: 1, size: content instanceof Error ? 0 : content.length };
    },
  };
  const modules: Record<string, unknown> = {
    fs,
    path: {
      dirname: (p: string) => p.slice(0, p.lastIndexOf("/")) || "/",
      join: (...parts: string[]) => parts.join("/").replace(/\/+/gu, "/"),
    },
    "browser-node/loader": {
      evaluated: (url: string) => loader.evaluated.has(url),
      loadedFromBytes: (path: string) => loader.fromBytes.has(path),
    },
  };
  const exports: Record<string, unknown> = {};
  new Function("require", "exports", "__dirname", "navigator", "location", SOURCE)(
    (name: string) => modules[name],
    exports,
    "/layer",
    { storage: {} },
    { href: "https://sandbox.test/" },
  );
  return exports as unknown as Boot;
}

const record = (held: string[], image = VERSION) =>
  JSON.stringify({ schema: "karst.node-modules-install.v1", image, held, lockfile: null });

describe("browser runtime module identity", () => {
  it("gives a held package's files the image's lowered copy and a written one its own bytes", () => {
    const lowered = (path: string) => `${MODULE_BASE}browser/starter/${path}`;
    // A fresh folder holds the image's tree.
    expect(boot({}).loweredUrl(`/workspace/${PI}`)).toBe(lowered(PI));
    const held = boot({
      [RECORD]: record([
        "node_modules/@earendil-works/pi-coding-agent",
        "node_modules/a/node_modules/b",
      ]),
    });
    expect(held.loweredUrl(`/workspace/${PI}`)).toBe(lowered(PI));
    expect(held.loweredUrl(`/workspace/${NESTED}`)).toBe(lowered(NESTED));
    // Installed or replaced at runtime, or recorded for another image: not the image's file.
    const replaced = boot({ [RECORD]: record(["node_modules/a"]) });
    expect(replaced.loweredUrl(`/workspace/${PI}`)).toBeUndefined();
    expect(replaced.loweredUrl(`/workspace/${NESTED}`)).toBeUndefined();
    expect(
      boot({
        [RECORD]: record(["node_modules/@earendil-works/pi-coding-agent"], "b".repeat(64)),
      }).loweredUrl(`/workspace/${PI}`),
    ).toBeUndefined();
    // The release's own modules and unlowered project files do not depend on the record.
    expect(replaced.loweredUrl("/runtime/karst/dist/bin.js")).toBe(
      `${MODULE_BASE}karst/dist/bin.js`,
    );
    expect(replaced.loweredUrl("/workspace/src/App.tsx")).toBeUndefined();
  });

  it("names an in-place module at its own path and a twin or facade under browser/", () => {
    const image = boot({});
    expect(image.loweredUrl("/runtime/karst/dist/chunk.js")).toBe(
      `${MODULE_BASE}karst/dist/chunk.js`,
    );
    expect(image.loweredUrl(`/runtime/${SOLID}`)).toBe(`${MODULE_BASE}browser/${SOLID}`);
    expect(image.loweredUrl(`/runtime/${FACADE}`)).toBe(`${MODULE_BASE}browser/${FACADE}`);
    expect(image.entryUrl("/runtime/karst/dist/bin.js")).toBe(`${MODULE_BASE}karst/dist/bin.js`);
    expect(image.entryUrl(`/runtime/${SOLID}`)).toBe(`${MODULE_BASE}browser/${SOLID}`);
  });

  it("starts an entry of the installed release on the release's lowered module while the image holds it", () => {
    const strada = "/workspace/node_modules/karst/dist/strada-lsp-server.js";
    const release = `${MODULE_BASE}karst/dist/strada-lsp-server.js`;
    expect(boot({}).entryUrl(strada)).toBe(release);
    expect(boot({ [RECORD]: record(["node_modules/karst"]) }).entryUrl(strada)).toBe(release);
    // A replaced `karst` is not the image's release.
    const replaced = boot({ [RECORD]: record(["node_modules/a"]) });
    expect(replaced.entryUrl(strada)).toBeUndefined();
    // Only lowered release modules; a held package's own lowered copy still comes first.
    expect(boot({}).entryUrl("/workspace/node_modules/karst/dist/unlowered.js")).toBeUndefined();
    expect(boot({}).entryUrl(`/workspace/${PI}`)).toBe(`${MODULE_BASE}browser/starter/${PI}`);
    expect(replaced.entryUrl("/runtime/karst/dist/bin.js")).toBe(`${MODULE_BASE}karst/dist/bin.js`);
    // Runtime-written modules that import the installed copy load its bytes, as before.
    expect(boot({}).loweredUrl(strada)).toBeUndefined();
  });

  it("hands browser-node a listed file's dynamic-import offsets only while it holds the image's bytes", () => {
    // The image tree is read-only: its listed files, the starter's copy included.
    const replaced = boot({ [RECORD]: record(["node_modules/a"]) });
    expect(
      replaced.dynamicImportOffsets("/runtime/karst/node_modules/typescript/lib/typescript.js"),
    ).toEqual([]);
    expect(replaced.dynamicImportOffsets(`/runtime/starter/${TYPESCRIPT}`)).toEqual([]);
    expect(replaced.dynamicImportOffsets(`/runtime/starter/${PGLITE}`)).toEqual([12, 40]);
    // A held package's file; a package installed or replaced at runtime is lexed as written.
    expect(boot({}).dynamicImportOffsets(`/workspace/${TYPESCRIPT}`)).toEqual([]);
    expect(boot({}).dynamicImportOffsets(`/workspace/${PGLITE}`)).toEqual([12, 40]);
    expect(
      boot({ [RECORD]: record(["node_modules/typescript"]) }).dynamicImportOffsets(
        `/workspace/${TYPESCRIPT}`,
      ),
    ).toEqual([]);
    expect(replaced.dynamicImportOffsets(`/workspace/${TYPESCRIPT}`)).toBeUndefined();
    expect(replaced.dynamicImportOffsets(`/workspace/${PGLITE}`)).toBeUndefined();
    // Project files can be edited, listed or not, and unlisted files are never vouched for.
    expect(boot({}).dynamicImportOffsets(`/workspace/${PROJECT_SCRIPT}`)).toBeUndefined();
    expect(boot({}).dynamicImportOffsets("/runtime/karst/dist/bin.js")).toBeUndefined();
    expect(
      boot({}).dynamicImportOffsets("/tmp/node_modules/typescript/lib/typescript.js"),
    ).toBeUndefined();
  });

  it("reuses an evaluated lowered copy under a hook, refuses one that may have loaded, and refuses the reverse", () => {
    const href = (relative: string) => `https://sandbox.test${MODULE_BASE}${relative}`;
    const refusal = (path: string) =>
      expect.objectContaining({
        code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
        message: `KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser runtime cannot provide second-module-instance ${path}`,
      });
    const state: LoaderState = { evaluated: new Set(), fromBytes: new Set() };
    const started = boot({}, state);
    expect(started.sharedImageUrl("/runtime/karst/dist/bin.js")).toBe(href("karst/dist/bin.js"));
    // Its import has not settled: its static graph may be half loaded.
    expect(() => started.loweredInstance("/runtime/karst/dist/chunk.js", true)).toThrow(
      refusal("/runtime/karst/dist/chunk.js"),
    );
    state.evaluated.add(href("karst/dist/bin.js"));
    // Settled: its static graph ran and is reused.
    expect(started.loweredInstance("/runtime/karst/dist/bin.js", true)).toBe(
      href("karst/dist/bin.js"),
    );
    expect(started.loweredInstance("/runtime/karst/dist/chunk.js", true)).toBe(
      href("karst/dist/chunk.js"),
    );
    // Reached only through a dynamic import, which may not have run: refused.
    expect(() => started.loweredInstance("/runtime/karst/dist/lazy.js", true)).toThrow(
      refusal("/runtime/karst/dist/lazy.js"),
    );
    // A twin not reached, a CommonJS facade, or no lowered copy: loaded from its bytes.
    expect(started.loweredInstance(`/runtime/${SOLID}`, true)).toBeUndefined();
    expect(started.loweredInstance(`/runtime/${FACADE}`, true)).toBeUndefined();
    expect(started.loweredInstance("/workspace/src/App.js", true)).toBeUndefined();
    // A file browser-node loaded from its bytes: a lowered module that may load it is refused.
    const fromBytes = boot(
      {},
      { evaluated: new Set(), fromBytes: new Set(["/runtime/karst/dist/lazy.js"]) },
    );
    expect(() => fromBytes.sharedImageUrl("/runtime/karst/dist/bin.js")).toThrow(
      refusal("/runtime/karst/dist/lazy.js"),
    );
    expect(fromBytes.sharedImageUrl("/runtime/karst/dist/strada-lsp-server.js")).toBe(
      href("karst/dist/strada-lsp-server.js"),
    );
    // A file the image lowered from its starter is refused without a hook, as before.
    expect(() => boot({}).sharedImageUrl(`/workspace/${PI}`)).toThrow(refusal(`/workspace/${PI}`));
  });

  it("refuses a load from bytes of a file holding an in-place module's lowered text", () => {
    const refusal = (path: string) =>
      expect.objectContaining({
        code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
        message: `KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser runtime cannot provide lowered-in-place ${path}`,
        params: { component: "browser-node-layer", reason: "lowered-in-place", subject: path },
      });
    const state: LoaderState = { evaluated: new Set(), fromBytes: new Set() };
    const image = boot({}, state);
    const inPlace = [
      "/runtime/karst/dist/strada-lsp-server.js",
      "/runtime/starter/node_modules/karst/dist/strada-lsp-server.js",
      "/workspace/node_modules/karst/dist/strada-lsp-server.js",
      "/layer/late-starter/node_modules/karst/dist/strada-lsp-server.js",
    ];
    // Hooked or not, with or without a query: the release's file, its starter copy (under
    // `/runtime/` and at `/workspace/` while the image holds it) and its late-starter copy.
    for (const path of inPlace)
      for (const reusable of [true, false])
        expect(() => image.loweredInstance(path, reusable)).toThrow(refusal(path));
    // An evaluated instance is reused only by a hooked load of the file as itself.
    image.sharedImageUrl("/runtime/karst/dist/bin.js");
    const bin = `https://sandbox.test${MODULE_BASE}karst/dist/bin.js`;
    state.evaluated.add(bin);
    expect(image.loweredInstance("/runtime/karst/dist/bin.js", true)).toBe(bin);
    expect(() => image.loweredInstance("/runtime/karst/dist/bin.js", false)).toThrow(
      refusal("/runtime/karst/dist/bin.js"),
    );
    // Twins, facades and files the build did not lower keep loading from their bytes.
    for (const path of [
      `/runtime/${SOLID}`,
      `/runtime/${FACADE}`,
      "/runtime/karst/dist/unlowered.js",
      "/workspace/node_modules/karst/dist/unlowered.js",
    ])
      expect(image.loweredInstance(path, false)).toBeUndefined();
    // A `karst` installed into the folder holds its own bytes; the late-starter copy is the image's.
    const replaced = boot({ [RECORD]: record(["node_modules/a"]) });
    expect(
      replaced.loweredInstance("/workspace/node_modules/karst/dist/strada-lsp-server.js", false),
    ).toBeUndefined();
    expect(() =>
      replaced.loweredInstance(
        "/layer/late-starter/node_modules/karst/dist/strada-lsp-server.js",
        false,
      ),
    ).toThrow(refusal("/layer/late-starter/node_modules/karst/dist/strada-lsp-server.js"));
  });

  it("refuses a manifest without the module graph the image build writes", () => {
    const manifest = {
      modules: [],
      copies: {},
      dynamicImports: {},
      esModules: [],
      staticImports: {},
    };
    expect(() => boot({ "/runtime/browser/lowered.json": JSON.stringify(manifest) })).toThrow(
      expect.objectContaining({
        code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
        message:
          "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser runtime cannot provide image-manifest-field dynamicImportTargets",
      }),
    );
  });

  it("reads the record once per change; an unreadable record holds nothing", () => {
    const held = boot({
      [RECORD]: record([
        "node_modules/@earendil-works/pi-coding-agent",
        "node_modules/a/node_modules/b",
      ]),
    });
    reads.length = 0;
    held.loweredUrl(`/workspace/${PI}`);
    held.loweredUrl(`/workspace/${NESTED}`);
    expect(reads.filter((path) => path === RECORD)).toHaveLength(1);
    expect(boot({ [RECORD]: "{" }).loweredUrl(`/workspace/${PI}`)).toBeUndefined();
    const eio = Object.assign(new Error("EIO"), { code: "EIO" });
    expect(() => boot({ [RECORD]: eio }).loweredUrl(`/workspace/${PI}`)).toThrow(eio);
  });
});
