// One module's lowering with the image build's rules (`src/node/guest/module/lower.ts`).
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "es-module-lexer/js";
import { afterEach, describe, expect, it } from "vitest";

import {
  blankHashbang,
  builtinShim,
  commonJsFacade,
  errorModule,
  imageCommonJsLoad,
  imageRules,
  importedNames,
  isStarReexport,
  lowerModule,
  lowerRuntimeModule,
  runtimeCommonJsLoad,
  unavailableStub,
  withSourceUrl,
  type RuntimeTarget,
} from "../src/node/guest/module/lower";

const GUEST = "/runtime/karst/dist/entry.js";
const FILE_URL = `file://${GUEST}`;
const LAYER = "globalThis.__browserRuntime";

/** Lowers `source` with the image rules; `resolve` maps specifiers, recording what it was asked. */
function lower(source: string, targets: Record<string, string | undefined> = {}) {
  const asked: { specifier: string; statement: string }[] = [];
  const rules = imageRules("karst/dist/entry.js", GUEST, (specifier, statement) => {
    asked.push({ specifier, statement });
    return targets[specifier];
  });
  return { text: lowerModule(source, parse(source)[0], rules), rules, asked };
}

const evaluate = (text: string): Promise<Record<string, unknown>> =>
  import(`data:text/javascript,${encodeURIComponent(text)}`);

const layer = globalThis as { __browserRuntime?: unknown };
afterEach(() => {
  delete layer.__browserRuntime;
});

describe("image lowering of one module", () => {
  it("rewrites a literal static specifier inside its quotes and leaves the rest of the source", () => {
    const source = [
      'import { a } from "pkg";',
      "export { b as c } from './b.js';",
      'import data from "./d.json" with { type: "json" };',
      'import "side-effect";',
      'export * from "external";',
    ].join("\n");
    const { text, asked } = lower(source, {
      pkg: "../node_modules/pkg/index.js",
      "./b.js": "./b.js",
      "./d.json": "../../../karst/dist/d.json",
      "side-effect": "./side.js",
    });
    expect(text).toBe(
      [
        'import { a } from "../node_modules/pkg/index.js";',
        "export { b as c } from './b.js';",
        'import data from "../../../karst/dist/d.json" with { type: "json" };',
        'import "./side.js";',
        // `resolve` returned undefined: the specifier stays.
        'export * from "external";',
      ].join("\n"),
    );
    expect(asked.map((entry) => entry.statement)).toEqual([
      'import { a } from "pkg"',
      "export { b as c } from './b.js'",
      'import data from "./d.json" with { type: "json" }',
      'import "side-effect"',
      'export * from "external"',
    ]);
  });

  it("keeps a literal dynamic import native and holds the process open until it settles", () => {
    const source =
      'const a = () => import("./lazy.js");\nconst b = () => import("./d.json", { with: { type: "json" } });\n' +
      'const c = () => import("https://example.test/x.js");\n';
    const { text, rules } = lower(source, { "./lazy.js": "./lazy.js", "./d.json": "../d.json" });
    expect(text).toBe(
      `const a = () => ${LAYER}.pending(import("./lazy.js"));\n` +
        `const b = () => ${LAYER}.pending(import("../d.json", { with: { type: "json" } }));\n` +
        'const c = () => import("https://example.test/x.js");\n',
    );
    expect(rules.computedImports).toBe(0);
  });

  it("sends a computed import() to the layer with the module's file URL", () => {
    const { text, rules, asked } = lower('export const load = (p) => import(p + ".js");\n');
    expect(text).toBe(
      `export const load = (p) => ${LAYER}.import(p + ".js", ${JSON.stringify(FILE_URL)});\n`,
    );
    expect(rules.computedImports).toBe(1);
    expect(asked).toEqual([]);
    expect(() => lower('import(p, { with: { type: "json" } });\n')).toThrow(
      "karst/dist/entry.js: computed import() with options is not lowered",
    );
  });

  it("turns import.meta's path properties into constants and resolve into a layer call", () => {
    const source =
      "const u = import.meta.url, f = import.meta . filename, d = import.meta.dirname;\n" +
      'const r = import.meta.resolve("pkg");\nconst e = import.meta.env;\nconst m = import.meta;\n';
    const { text, rules } = lower(source);
    expect(text).toBe(
      `const u = ${JSON.stringify(FILE_URL)}, f = "${GUEST}", d = "/runtime/karst/dist";\n` +
        `const r = ((specifier) => ${LAYER}.resolve(specifier, ${JSON.stringify(FILE_URL)}))("pkg");\n` +
        "const e = import.meta.env;\nconst m = import.meta;\n",
    );
    expect(rules.metaResolve).toBe(1);
  });

  it("lowers import.meta inside a computed import()'s specifier within that import's edit", () => {
    // Pi 1.7.0's lazy loaders: `import(withExtension(new URL(specifier, import.meta.url).href))`.
    const { text, rules } = lower(
      "const m = () => import(f(new URL(s, import.meta.url).href));\nconst u = import.meta.url;\n",
    );
    expect(text).toBe(
      `const m = () => ${LAYER}.import(f(new URL(s, ${JSON.stringify(FILE_URL)}).href), ${JSON.stringify(FILE_URL)});\n` +
        `const u = ${JSON.stringify(FILE_URL)};\n`,
    );
    expect(rules.computedImports).toBe(1);
  });

  it("refuses edits that overlap", () => {
    const source = "import(import.meta.url + p);\n";
    // A rule whose edit spans the specifier without lowering it through `lower`.
    const spanning = {
      staticImport: () => undefined,
      dynamicImport: (_: string, entry: { ss: number; se: number }) => ({
        start: entry.ss,
        end: entry.se,
        text: "x",
      }),
      meta: (_: string, entry: { s: number; e: number }) => ({
        start: entry.s,
        end: entry.e,
        text: "y",
      }),
    };
    expect(() => lowerModule(source, parse(source)[0], spanning)).toThrow(RangeError);
  });

  it("loads a CommonJS module once through the facade's expression with its named exports", async () => {
    const exports = { foo: 1, bar: 2, other: 3 };
    const loads: string[] = [];
    layer.__browserRuntime = { require: (path: string) => (loads.push(path), exports) };
    const load = imageCommonJsLoad("/runtime/node_modules/cjs/index.js");
    expect(load).toBe(`${LAYER}.require("/runtime/node_modules/cjs/index.js")`);
    const text = commonJsFacade(load, new Set(["foo", "default", "bar", "not-an-identifier"]));
    expect(text).toBe(
      [
        `const m = ${load};`,
        "export default m;",
        'const e0 = m["bar"];',
        'export { e0 as "bar" };',
        'const e1 = m["foo"];',
        'export { e1 as "foo" };',
        'const e2 = m["not-an-identifier"];',
        'export { e2 as "not-an-identifier" };',
        "",
      ].join("\n"),
    );
    const namespace = await evaluate(text);
    expect(loads).toEqual(["/runtime/node_modules/cjs/index.js"]);
    expect(namespace.default).toBe(exports);
    expect({ ...namespace }).toEqual({
      default: exports,
      foo: 1,
      bar: 2,
      "not-an-identifier": undefined,
    });
  });

  it("shims a builtin with its identifier-named exports, taken from the native loader", async () => {
    const missing = () => {
      throw Object.assign(
        new Error(
          "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser Node layer cannot provide member-unavailable sqlite.backup",
        ),
        { code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE" },
      );
    };
    const asked: string[] = [];
    const module = { DatabaseSync: class {} };
    const loader = globalThis as { __browserNodeLoader?: unknown };
    loader.__browserNodeLoader = {
      builtin: (id: string) => (
        asked.push(id),
        { default: module, named: { DatabaseSync: module.DatabaseSync, backup: missing } }
      ),
    };
    const text = builtinShim("node:sqlite", [
      "backup",
      "default",
      "DatabaseSync",
      "1bad",
      "constants",
    ]);
    expect(text).toBe(
      `const m = globalThis.__browserNodeLoader.builtin("node:sqlite");\nexport default m.default;\n` +
        "export const { DatabaseSync, backup, constants } = m.named;\n",
    );
    const namespace = await evaluate(text).finally(() => {
      delete loader.__browserNodeLoader;
    });
    expect(asked).toEqual(["node:sqlite"]);
    expect(namespace.default).toBe(module);
    expect(namespace.DatabaseSync).toBe(module.DatabaseSync);
    // A member browser-node lacks is the loader's refusing function: calling it throws the coded error.
    expect(() => (namespace.backup as () => void)()).toThrow(
      expect.objectContaining({ code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE" }),
    );
    expect(builtinShim("wasi", [])).toBe(
      `const m = globalThis.__browserNodeLoader.builtin("wasi");\nexport default m.default;\n`,
    );
  });

  it("stubs an unresolvable specifier with every imported name and refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE when evaluated", async () => {
    const text = unavailableStub("missing-pkg/cli", new Set(["generate", "run"]));
    expect(text).toContain(
      'let e0;\nexport { e0 as "generate" };\nlet e1;\nexport { e1 as "run" };\n',
    );
    await expect(evaluate(text)).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      fault: "system",
      params: {
        component: "browser-node-layer",
        reason: "unresolved-import",
        subject: "missing-pkg/cli",
      },
      repair: { id: "report-system-fault" },
    });
  });

  it("names what an import or re-export statement binds, without the default or a namespace", () => {
    expect(
      importedNames(
        'import def, { a, b as c, type T, "quoted name" as q, \'single\' as s, default as d } from "x"',
      ),
    ).toEqual(["a", "b", "T", "quoted name", "single"]);
    expect(importedNames('export { x as y } from "x"')).toEqual(["x"]);
    expect(importedNames('import * as ns from "x"')).toEqual([]);
    expect(importedNames('import("x")')).toEqual([]);
    // Comments in the list name nothing.
    expect(importedNames('import {a, /* b, */ c} from "./m.js"')).toEqual(["a", "c"]);
    expect(importedNames('import {\n a, // first, second\n c\n} from "./m.js"')).toEqual([
      "a",
      "c",
    ]);
    // An attribute clause after the specifier names nothing.
    expect(importedNames('import x from "./a.json" with { type: "json" }')).toEqual([]);
    expect(importedNames('export { y } from "./b.json" with { type: "json" }')).toEqual(["y"]);
    expect(importedNames('import "./c.json" with { type: "json" }')).toEqual([]);
    // Quoted names are strings: comment markers and braces in them are their text.
    expect(importedNames('import { "a//b" as x, "c/*d" as y, "}" as z, e } from "./m.js"')).toEqual(
      ["a//b", "c/*d", "}", "e"],
    );
    expect(importedNames("import { 'it\\'s' as q, \"\\u0041\\x42\" as r } from './m.js'")).toEqual([
      "it's",
      "AB",
    ]);
    expect(importedNames('import { type as t, type U } from "./m.js"')).toEqual(["type", "U"]);
  });

  it("tells a bare star re-export, whose names no statement lists, from the other forms", () => {
    expect(isStarReexport('export * from "./m.js"')).toBe(true);
    expect(isStarReexport('export /* all */ *\nfrom "./m.js"')).toBe(true);
    expect(isStarReexport('export * as ns from "./m.js"')).toBe(false);
    expect(isStarReexport('export { a } from "./m.js"')).toBe(false);
    expect(isStarReexport('import * as ns from "./m.js"')).toBe(false);
    expect(isStarReexport('export { "/*" as a } from "./m.js"')).toBe(false);
  });
});

describe("browser-node's runtime lowering of one module (native loader)", () => {
  const MODULE_URL = "file:///workspace/src/main.js?v=1";
  const LOADER = "__browserNodeLoader";
  const loader = globalThis as { __browserNodeLoader?: unknown };
  afterEach(() => {
    delete loader.__browserNodeLoader;
  });

  /** Lowers `source` with the runtime rules; `target` answers each static import, recording what it was asked. */
  function lowerRuntime(source: string, target: (specifier: string) => RuntimeTarget) {
    const asked: { specifier: string; statement: string; attributes: unknown }[] = [];
    const text = lowerRuntimeModule(
      source,
      parse(source)[0],
      MODULE_URL,
      (specifier, statement, attributes) => {
        asked.push({ specifier, statement, attributes });
        return target(specifier);
      },
    );
    return { text, asked };
  }
  const lines = (text: string) => text.split("\n").length;
  const noStatic = () => {
    throw new Error("no static import here");
  };
  const META = `${LOADER}.metas[${JSON.stringify(MODULE_URL)}]`;
  /** The loader's `metas`: one object per module URL, made on its first read, as native.ts's. */
  const metasOf = (fields: Record<string, unknown> = {}) => {
    const made = new Map<string, Record<string, unknown>>();
    return new Proxy(
      {},
      {
        get: (_target, url) => {
          if (typeof url !== "string") return undefined;
          if (!made.has(url)) made.set(url, { url, ...fields });
          return made.get(url);
        },
      },
    );
  };

  it("puts each static specifier's URL in its quotes and keeps every line where it was", () => {
    const source = [
      "import { a } from 'pkg';",
      "import data from",
      '  "./d.json" with {',
      '    type: "json" };',
      'export * from "./re.js";',
      "const x = a;",
    ].join("\n");
    const urls: Record<string, string> = {
      pkg: "http://h/fs/p/~t/esm/workspace/node_modules/pkg/i'x.js",
      "./d.json": "http://h/fs/p/~t/json/workspace/src/d.json",
      "./re.js": "http://h/fs/p/~t/esm/workspace/src/re.js",
    };
    const { text, asked } = lowerRuntime(source, (specifier) => ({ url: urls[specifier]! }));
    expect(text).toBe(
      [
        `import { a } from ${JSON.stringify(urls.pkg)};`,
        "import data from",
        `  ${JSON.stringify(urls["./d.json"])} with {`,
        '    type: "json" };',
        `export * from ${JSON.stringify(urls["./re.js"])};`,
        "const x = a;",
      ].join("\n"),
    );
    expect(lines(text)).toBe(lines(source));
    expect(asked).toEqual([
      { specifier: "pkg", statement: "import { a } from 'pkg'", attributes: null },
      {
        specifier: "./d.json",
        statement: 'import data from\n  "./d.json" with {\n    type: "json" }',
        attributes: [["type", "json"]],
      },
      { specifier: "./re.js", statement: 'export * from "./re.js"', attributes: null },
    ]);
  });

  it("blanks a static import's attributes for an error module, keeping its line breaks", () => {
    const source = 'import data from "./d.json" with {\n  type: "json" };\nexport { data };\n';
    const { text } = lowerRuntime(source, () => ({
      url: "http://h/fs/p/~t/error/3",
      dropAttributes: true,
    }));
    expect(text).toBe(
      `import data from "http://h/fs/p/~t/error/3"${" ".repeat(7)}\n${" ".repeat(16)};\nexport { data };\n`,
    );
    expect(lines(text)).toBe(lines(source));
  });

  it("replaces a dynamic import's keyword with the loader's importer for this module, resolving at call time", () => {
    const source =
      'const a = () => import("./lazy.js");\nconst b = (p) => import /* c */ (p, { with: { type: "json" } });\n' +
      'const c = import.defer("./d.js");\n';
    const { text, asked } = lowerRuntime(source, () => {
      throw new Error("no static import here");
    });
    const importer = `${LOADER}.importer(${JSON.stringify(MODULE_URL)})`;
    expect(text).toBe(
      `const a = () => ${importer}("./lazy.js");\nconst b = (p) => ${importer} /* c */ (p, { with: { type: "json" } });\n` +
        'const c = import.defer("./d.js");\n',
    );
    expect(asked).toEqual([]);
  });

  it("replaces import.meta with the loader's object for this module, inside a dynamic import too", async () => {
    const source =
      "export const u = import.meta.url;\nexport const r = import.meta.resolve('./x.js');\n" +
      "export const p = import(import.meta.url + '?again');\n";
    const { text } = lowerRuntime(source, noStatic);
    expect(text).toBe(
      `export const u = ${META}.url;\nexport const r = ${META}.resolve('./x.js');\n` +
        `export const p = ${LOADER}.importer(${JSON.stringify(MODULE_URL)})(${META}.url + '?again');\n`,
    );
    expect(lines(text)).toBe(lines(source));
    const imported: unknown[] = [];
    loader.__browserNodeLoader = {
      metas: metasOf({ resolve: (specifier: string) => new URL(specifier, MODULE_URL).href }),
      importer: (url: string) => (specifier: string) => (
        imported.push([url, specifier]),
        Promise.resolve("ns")
      ),
    };
    const namespace = await evaluate(text);
    expect(namespace).toMatchObject({ u: MODULE_URL, r: "file:///workspace/src/x.js" });
    expect(await namespace.p).toBe("ns");
    expect(imported).toEqual([[MODULE_URL, `${MODULE_URL}?again`]]);
  });

  it("keeps `new import.meta.X()` a construction of X, with comments between them too", async () => {
    const { text } = lowerRuntime(
      "export const made = new import.meta.Made();\nexport const block = new /* c */\n import.meta.Made;\n" +
        "export const line = new // c\n import.meta.Made();\n",
      noStatic,
    );
    expect(text).toBe(
      `export const made = new ${META}.Made();\nexport const block = new /* c */\n ${META}.Made;\n` +
        `export const line = new // c\n ${META}.Made();\n`,
    );
    class Made {}
    loader.__browserNodeLoader = { metas: metasOf({ Made }) };
    const namespace = await evaluate(text);
    expect(namespace.made).toBeInstanceOf(Made);
    expect(namespace.block).toBeInstanceOf(Made);
    expect(namespace.line).toBeInstanceOf(Made);
  });

  it("reads one import.meta object per module, however often the source reads it", async () => {
    const { text } = lowerRuntime(
      "export const same = import.meta === import.meta;\nexport const m = import.meta;\n",
      noStatic,
    );
    loader.__browserNodeLoader = { metas: metasOf() };
    const namespace = await evaluate(text);
    expect(namespace.same).toBe(true);
    expect(namespace.m).toEqual({ url: MODULE_URL });
  });

  it("reads import.meta in a function a cycle calls before the module's body runs", async () => {
    // a.mjs imports b.mjs, which calls a's `where` while a is still unevaluated: the loader's
    // global exists before any module body runs, as node's import.meta does.
    const dir = await mkdtemp(join(tmpdir(), "lower-cycle-"));
    const aUrl = pathToFileURL(join(dir, "a.mjs")).href;
    const a = 'import "./b.mjs";\nexport function where() { return import.meta.url; }\n';
    await writeFile(
      join(dir, "a.mjs"),
      lowerRuntimeModule(a, parse(a)[0], aUrl, (specifier) => ({ url: specifier })),
    );
    await writeFile(
      join(dir, "b.mjs"),
      'import { where } from "./a.mjs";\nexport let got;\n' +
        "try { got = where(); } catch (error) { got = error.constructor.name; }\n",
    );
    loader.__browserNodeLoader = { metas: metasOf() };
    await import(aUrl);
    const b = (await import(pathToFileURL(join(dir, "b.mjs")).href)) as { got: unknown };
    expect(b.got).toBe(aUrl);
  });

  it("keeps import.meta at a line start a statement of its own, as automatic semicolon insertion reads it", async () => {
    // Parenthesized, the second line would call `f()`'s result; `[1]` would be indexed. A line
    // comment ending in "new" between them changes nothing.
    const source =
      'const f = () => () => "called";\nexport const g = f()\nimport.meta.url\n' +
      "const a = [1]\nimport.meta.x = 1\nexport const x = import.meta.x;\n" +
      "export const h = f()\n// make something new\nimport.meta.url\n";
    const { text } = lowerRuntime(source, noStatic);
    expect(lines(text)).toBe(lines(source));
    loader.__browserNodeLoader = { metas: metasOf() };
    const namespace = await evaluate(text);
    expect(namespace.g).toBeTypeOf("function");
    expect(namespace.h).toBeTypeOf("function");
    expect(namespace.x).toBe(1);
  });

  it("blanks a leading `#!` line, which es-module-lexer reads as code, keeping every offset", async () => {
    for (const [source, line] of [
      ["#!/x\nimport.meta.x = 1;\n", "#!/x"],
      [
        "#!/usr/bin/env node # don't\r\nexport const u = import.meta.url;\n",
        "#!/usr/bin/env node # don't",
      ],
      ["\uFEFF#!/x\nexport const u = import.meta.url;\n", "\uFEFF#!/x"],
    ] as const) {
      expect(() => parse(source)).toThrow();
      const blanked = blankHashbang(source);
      const start = line.startsWith("\uFEFF") ? 1 : 0;
      expect(blanked).toBe(
        line.slice(0, start) + " ".repeat(line.length - start) + source.slice(line.length),
      );
      const { text } = lowerRuntime(blanked, noStatic);
      expect(lines(text)).toBe(lines(source));
    }
    // Only a leading one: elsewhere `#!` is the source's own (a syntax error V8 reports).
    expect(blankHashbang(" #!/x\n")).toBe(" #!/x\n");
    expect(blankHashbang("#!/only")).toBe("       ");
    loader.__browserNodeLoader = { metas: metasOf() };
    const namespace = await evaluate(
      lowerRuntime(
        blankHashbang("#!/usr/bin/env node # don't\nexport const u = import.meta.url;\n"),
        noStatic,
      ).text,
    );
    expect(namespace.u).toBe(MODULE_URL);
  });

  it("names the module in stack traces with a sourceURL line after the source", () => {
    expect(withSourceUrl("export {};\n// no newline at end", "file:///a b.js?x")).toBe(
      "export {};\n// no newline at end\n//# sourceURL=file:///a b.js?x\n",
    );
  });

  it("serves an error module that exports every imported name and throws the loader's error when evaluated", async () => {
    const error = Object.assign(new Error("Cannot find module 'missing'"), {
      code: "ERR_MODULE_NOT_FOUND",
    });
    const asked: number[] = [];
    loader.__browserNodeLoader = { error: (id: number) => (asked.push(id), error) };
    const text = errorModule(7, ["b", "a", "default", "a", "not an identifier"]);
    expect(text).toBe(
      [
        `throw ${LOADER}.error(7);`,
        "export default undefined;",
        "let e0;",
        'export { e0 as "a" };',
        "let e1;",
        'export { e1 as "b" };',
        "let e2;",
        'export { e2 as "not an identifier" };',
        "",
      ].join("\n"),
    );
    // An importer of those names links, and sees the original error object.
    const importer = `import x, { a, b, "not an identifier" as n } from ${JSON.stringify(`data:text/javascript,${encodeURIComponent(text)}`)};\n`;
    await expect(evaluate(importer)).rejects.toBe(error);
    expect(asked).toEqual([7]);
  });

  it("builds a CommonJS facade over the loader's require.cache record for the resolved URL", async () => {
    const exports = { foo: 1, bar: 2 };
    const asked: string[] = [];
    loader.__browserNodeLoader = { cjs: (url: string) => (asked.push(url), exports) };
    const load = runtimeCommonJsLoad("file:///workspace/node_modules/c/index.js");
    expect(load).toBe(`${LOADER}.cjs("file:///workspace/node_modules/c/index.js")`);
    const namespace = await evaluate(commonJsFacade(load, ["foo", "bar", "default"]));
    expect(asked).toEqual(["file:///workspace/node_modules/c/index.js"]);
    expect({ ...namespace }).toEqual({ default: exports, foo: 1, bar: 2 });
  });
});
