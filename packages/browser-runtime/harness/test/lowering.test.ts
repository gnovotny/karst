import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { builtinShim } from "../../src/node/guest/module/lower.js";
import { NODE_BUILTIN_EXPORTS } from "../../src/node/guest/builtins/builtin-exports.js";
import { NODE_BUILTIN_MODULES } from "../../src/node/guest/builtins/builtin-modules.js";
import { lowerReleaseForBrowser, relativeUrl, BROWSER_MANIFEST } from "../../src/lowering.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tree(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "browser-lowering-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

const RELEASE = {
  "karst/package.json": JSON.stringify({ name: "karst", type: "module" }),
  "karst/dist/entry.js": [
    'import { readFileSync } from "node:fs";',
    'import { join } from "path";',
    'import { helper } from "./chunk.js";',
    'import cjs, { foo, bar } from "cjs-pkg";',
    'import data from "./data.json" with { type: "json" };',
    'import { generate } from "missing-pkg/cli";',
    "export const here = import.meta.url;",
    "export const dir = import.meta.dirname;",
    'export const where = import.meta.resolve("cjs-pkg");',
    'export const lazy = () => import("./lazy.js");',
    'export const lazyJson = () => import("./data.json", { with: { type: "json" } });',
    "export const computed = (p) => import(p);",
    "export { readFileSync, join, helper, cjs, foo, bar, data, generate };",
  ].join("\n"),
  "karst/dist/chunk.js": 'export { helper } from "esm-pkg";\n',
  "karst/dist/lazy.js": "export default 1;\n",
  "karst/dist/data.json": '{"a":1}\n',
  "karst/node_modules/esm-pkg/package.json": JSON.stringify({
    name: "esm-pkg",
    type: "module",
    exports: "./index.js",
  }),
  "karst/node_modules/esm-pkg/index.js": 'import "node:path";\nexport const helper = 2;\n',
  "karst/node_modules/cjs-pkg/package.json": JSON.stringify({
    name: "cjs-pkg",
    main: "index.js",
  }),
  "karst/node_modules/cjs-pkg/index.js":
    'const foo = 1;\nmodule.exports = { foo, ...require("./more.js") };\n',
  "karst/node_modules/cjs-pkg/more.js": "exports.bar = 2;\n",
};

describe("browser runtime release lowering", () => {
  it("lowers karst/dist in place and other modules to twins, relative to each location, and keeps the original files untouched", async () => {
    const root = await tree(RELEASE);
    const report = await lowerReleaseForBrowser(root, ["karst/dist/entry.js"]);
    // In-place texts are returned, never written to staging.
    expect([...report.substitutes.keys()].sort()).toEqual([
      "karst/dist/chunk.js",
      "karst/dist/entry.js",
      "karst/dist/lazy.js",
    ]);
    await expect(stat(join(root, "browser/karst/dist"))).rejects.toMatchObject({ code: "ENOENT" });
    const entry = report.substitutes.get("karst/dist/entry.js")!.toString("utf8");

    expect(entry).toContain('from "../../browser/layer/builtin/fs.js"');
    expect(entry).toContain('from "../../browser/layer/builtin/path.js"');
    expect(entry).toContain('from "./chunk.js"');
    // A CommonJS target's facade stays under `browser/`.
    expect(entry).toContain('from "../../browser/karst/node_modules/cjs-pkg/index.js"');
    // JSON stays an original image file, outside the lowered namespace.
    expect(entry).toContain('from "./data.json" with { type: "json" }');
    expect(entry).toContain(
      'export const lazy = () => globalThis.__browserRuntime.pending(import("./lazy.js"));',
    );
    expect(entry).toContain(
      "export const lazyJson = () => globalThis.__browserRuntime.pending(" +
        'import("./data.json", { with: { type: "json" } }));',
    );
    expect(entry).toContain('export const here = "file:///runtime/karst/dist/entry.js";');
    expect(entry).toContain('export const dir = "/runtime/karst/dist";');
    expect(entry).toContain(
      'globalThis.__browserRuntime.resolve(specifier, "file:///runtime/karst/dist/entry.js"))("cjs-pkg")',
    );
    expect(entry).toContain(
      'globalThis.__browserRuntime.import(p, "file:///runtime/karst/dist/entry.js")',
    );
    expect(report.substitutes.get("karst/dist/chunk.js")!.toString("utf8")).toBe(
      'export { helper } from "../../browser/karst/node_modules/esm-pkg/index.js";\n',
    );
    // A twin's URLs are relative to its location under `browser/`.
    expect(await readFile(join(root, "browser/karst/node_modules/esm-pkg/index.js"), "utf8")).toBe(
      'import "../../../layer/builtin/path.js";\nexport const helper = 2;\n',
    );
    expect(await readFile(join(root, "karst/dist/entry.js"), "utf8")).toBe(
      RELEASE["karst/dist/entry.js"],
    );

    expect(report).toMatchObject({
      modules: 4,
      builtins: ["fs", "path"],
      commonJsFacades: ["karst/node_modules/cjs-pkg/index.js"],
      unresolved: [{ module: "karst/dist/entry.js", specifier: "missing-pkg/cli" }],
      computedImports: 1,
      metaResolve: 1,
    });
    expect(JSON.parse(await readFile(join(root, BROWSER_MANIFEST), "utf8"))).toEqual({
      schema: "karst.browser-lowered.v1",
      modules: [
        "karst/dist/chunk.js",
        "karst/dist/entry.js",
        "karst/dist/lazy.js",
        "karst/node_modules/cjs-pkg/index.js",
        "karst/node_modules/esm-pkg/index.js",
      ],
      copies: {},
      inPlace: ["karst/dist/"],
      dynamicImports: {},
      // ES module to ES module only, static and literal dynamic apart; the CommonJS facade is not one.
      esModules: [
        "karst/dist/chunk.js",
        "karst/dist/entry.js",
        "karst/dist/lazy.js",
        "karst/node_modules/esm-pkg/index.js",
      ],
      staticImports: {
        "karst/dist/chunk.js": ["karst/node_modules/esm-pkg/index.js"],
        "karst/dist/entry.js": ["karst/dist/chunk.js"],
      },
      dynamicImportTargets: { "karst/dist/entry.js": ["karst/dist/lazy.js"] },
    });
  });

  it("lexes and lowers a module with its leading #! line blanked", async () => {
    const hashbang = "#!/usr/bin/env node # don't";
    const root = await tree({
      "karst/package.json": JSON.stringify({ name: "karst", type: "module" }),
      "karst/dist/cli.js": `${hashbang}\nimport { helper } from "./chunk.js";\nexport { helper };\n`,
      "karst/dist/chunk.js": "export const helper = 1;\n",
    });
    const { substitutes } = await lowerReleaseForBrowser(root, ["karst/dist/cli.js"]);
    expect(substitutes.get("karst/dist/cli.js")!.toString("utf8")).toBe(
      `${" ".repeat(hashbang.length)}\nimport { helper } from "./chunk.js";\nexport { helper };\n`,
    );
  });

  it("records the dynamic-import offsets of every image CommonJS file browser-node would lex", async () => {
    const quoted = 'module.exports = "import(x)"; // import("y")\n';
    const real = 'module.exports = () => import /* c */ ("node:fs");\n';
    // Offsets are UTF-16 indices: the astral character before the imports is two of them.
    const several =
      'const s = "😀 import(x)";\nexports.a = () => import("a");\nexports.b = () => import("b");\n';
    const root = await tree({
      ...RELEASE,
      // Matched by browser-node's pre-filter, with no dynamic import: `[]`, in any image tree.
      "karst/node_modules/cjs-pkg/quoted.js": quoted,
      "starter/node_modules/tool/package.json": JSON.stringify({ name: "tool" }),
      "starter/node_modules/tool/lib/quoted.cjs": quoted,
      "providers/quoted.cjs": `﻿${quoted}`,
      // Real dynamic imports: the offset of each `import` keyword in the source browser-node slices.
      "providers/real.cjs": real,
      "providers/several.cjs": several,
      // browser-node keeps a leading BOM in the source, so the offsets count it.
      "providers/bom.cjs": `﻿${real}`,
      // browser-node drops a `#!` line up to its line break before renaming.
      "providers/bin.cjs": `#!/usr/bin/env node\r\n${real}`,
      // Not CommonJS, or not matched: not recorded.
      "karst/node_modules/esm-pkg/quoted.js": quoted,
      "karst/node_modules/cjs-pkg/quoted.mjs": quoted,
      "karst/node_modules/cjs-pkg/plain.js": "module.exports = 1;\n",
      "starter/node_modules/broken/package.json": "{",
      "starter/node_modules/broken/quoted.js": quoted,
    });
    await lowerReleaseForBrowser(root, ["karst/dist/entry.js"]);
    const { dynamicImports } = JSON.parse(await readFile(join(root, BROWSER_MANIFEST), "utf8")) as {
      dynamicImports: Record<string, number[]>;
    };
    expect(dynamicImports).toEqual({
      "providers/bin.cjs": [25],
      "providers/bom.cjs": [24],
      "providers/quoted.cjs": [],
      "providers/real.cjs": [23],
      "providers/several.cjs": [44, 75],
      "starter/node_modules/tool/lib/quoted.cjs": [],
      "karst/node_modules/cjs-pkg/quoted.js": [],
    });
    // Each offset is where the keyword starts in the source as browser-node holds it.
    const runtime = {
      "providers/bin.cjs": `\r\n${real}`,
      "providers/bom.cjs": `﻿${real}`,
      "providers/real.cjs": real,
      "providers/several.cjs": several,
    };
    for (const [path, source] of Object.entries(runtime)) {
      for (const offset of dynamicImports[path]!)
        expect(source.slice(offset, offset + 8)).toMatch(/^import[ (]/u);
    }
    expect(Object.keys(dynamicImports)).toEqual(Object.keys(dynamicImports).sort());
  });

  it("fails the build for an image CommonJS file es-module-lexer rejects", async () => {
    const root = await tree({
      ...RELEASE,
      "providers/unbalanced.cjs": 'import("node:path");\n}\n',
    });
    await expect(lowerReleaseForBrowser(root, ["karst/dist/entry.js"])).rejects.toThrow(
      "browser lowering: es-module-lexer rejects CommonJS file providers/unbalanced.cjs",
    );
  });

  it("records a verified copy of the release's lowered modules and gives it the same in-place texts", async () => {
    const installed = Object.fromEntries(
      Object.entries(RELEASE)
        .filter(([path]) => path.startsWith("karst/dist/"))
        .map(([path, text]) => [`starter/node_modules/${path}`, text]),
    );
    const copies = { "starter/node_modules/karst/dist/": "karst/dist/" };
    const root = await tree({ ...RELEASE, ...installed });
    const { substitutes } = await lowerReleaseForBrowser(root, ["karst/dist/entry.js"], copies);
    const manifest = JSON.parse(await readFile(join(root, BROWSER_MANIFEST), "utf8")) as {
      modules: string[];
      copies: unknown;
    };
    expect(manifest.copies).toEqual(copies);
    expect(manifest.modules.filter((path) => path.startsWith("starter/"))).toEqual([]);
    // Each copy path names the release module's lowered bytes; the files on disk stay originals.
    for (const name of ["chunk.js", "entry.js", "lazy.js"]) {
      expect(substitutes.get(`starter/node_modules/karst/dist/${name}`)).toBe(
        substitutes.get(`karst/dist/${name}`),
      );
    }
    expect(substitutes.size).toBe(6);
    expect(await readFile(join(root, "starter/node_modules/karst/dist/entry.js"), "utf8")).toBe(
      RELEASE["karst/dist/entry.js"],
    );

    // A copy that differs from, or lacks, a lowered module is not the release: the build fails.
    const changed = await tree({
      ...RELEASE,
      ...installed,
      "starter/node_modules/karst/dist/chunk.js": "export {};\n",
    });
    await expect(lowerReleaseForBrowser(changed, ["karst/dist/entry.js"], copies)).rejects.toThrow(
      "starter/node_modules/karst/dist/chunk.js is not a copy of karst/dist/chunk.js",
    );
    const { "starter/node_modules/karst/dist/lazy.js": _lazy, ...partial } = installed;
    const missing = await tree({ ...RELEASE, ...partial });
    await expect(lowerReleaseForBrowser(missing, ["karst/dist/entry.js"], copies)).rejects.toThrow(
      "starter/node_modules/karst/dist/lazy.js is not a copy of karst/dist/lazy.js",
    );
  });

  it("loads a CommonJS package once through the layer with Node's named exports, re-exports included", async () => {
    const root = await tree(RELEASE);
    await lowerReleaseForBrowser(root, ["karst/dist/entry.js"]);
    const facade = await readFile(
      join(root, "browser/karst/node_modules/cjs-pkg/index.js"),
      "utf8",
    );
    expect(facade).toBe(
      [
        'const m = globalThis.__browserRuntime.require("/runtime/karst/node_modules/cjs-pkg/index.js");',
        "export default m;",
        'const e0 = m["bar"];',
        'export { e0 as "bar" };',
        'const e1 = m["foo"];',
        'export { e1 as "foo" };',
        "",
      ].join("\n"),
    );
  });

  it("turns an unresolvable import into a stub that refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE when evaluated", async () => {
    const root = await tree(RELEASE);
    const { substitutes } = await lowerReleaseForBrowser(root, ["karst/dist/entry.js"]);
    const entry = substitutes.get("karst/dist/entry.js")!.toString("utf8");
    const stubPath =
      /from "\.\.\/\.\.\/(browser\/layer\/unavailable\/missing-pkg_cli-[0-9a-f]{8}\.js)"/u.exec(
        entry,
      )?.[1];
    expect(stubPath).toBeDefined();
    const stub = await readFile(join(root, stubPath!), "utf8");
    expect(stub).toContain('export { e0 as "generate" };');
    const url = `data:text/javascript,${encodeURIComponent(stub)}`;
    await expect(import(url)).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      fault: "system",
      params: {
        component: "browser-node-layer",
        reason: "unresolved-import",
        subject: "missing-pkg/cli",
      },
    });
  });

  it("shims every builtin in node-worker's list, used or not, with the fixed list's names", async () => {
    const root = await tree(RELEASE);
    const report = await lowerReleaseForBrowser(root, ["karst/dist/entry.js"]);
    const shim = await readFile(join(root, "browser/layer/builtin/fs.js"), "utf8");
    expect(
      shim.startsWith(
        'const m = globalThis.__browserNodeLoader.builtin("fs");\nexport default m.default;\n',
      ),
    ).toBe(true);
    expect(shim).toMatch(/export const \{ [^}]*\breadFileSync\b[^}]*\} = m\.named;/u);
    // The names are NODE_BUILTIN_EXPORTS', not this Node's: a member a loader added to `process`
    // here is not among them, so every build writes the same shim.
    expect(await readFile(join(root, "browser/layer/builtin/process.js"), "utf8")).toBe(
      builtinShim("process", NODE_BUILTIN_EXPORTS.process!),
    );
    expect(Object.keys(NODE_BUILTIN_EXPORTS)).toEqual(NODE_BUILTIN_MODULES);

    // One shim per entry of node-worker's builtin list; the report still names the used ones.
    const shims = (
      await readdir(join(root, "browser/layer/builtin"), { recursive: true, withFileTypes: true })
    )
      .filter((entry) => entry.isFile())
      .map((entry) =>
        relative(join(root, "browser/layer/builtin"), join(entry.parentPath, entry.name)),
      )
      .sort();
    expect(shims).toEqual(
      NODE_BUILTIN_MODULES.map((id) => `${id.replace(/^node:/u, "")}.js`).sort(),
    );
    expect(shims).toHaveLength(67);
    expect(report.builtins).toEqual(["fs", "path"]);
    // A builtin that exists only with the scheme is asked for with it, never as a package name.
    expect(await readFile(join(root, "browser/layer/builtin/sqlite.js"), "utf8")).toMatch(
      /^const m = globalThis\.__browserNodeLoader\.builtin\("node:sqlite"\);\nexport default m\.default;\nexport const \{ [^}]*\bDatabaseSync\b/u,
    );
    expect(await readFile(join(root, "browser/layer/builtin/test/reporters.js"), "utf8")).toMatch(
      /^const m = globalThis\.__browserNodeLoader\.builtin\("node:test\/reporters"\);/u,
    );

    // A `node:` import of no builtin would name a shim that does not exist: the build fails.
    const unknown = await tree({
      ...RELEASE,
      "karst/dist/lazy.js": 'import "node:nope";\nexport default 1;\n',
    });
    await expect(lowerReleaseForBrowser(unknown, ["karst/dist/entry.js"])).rejects.toThrow(
      "karst/dist/lazy.js: unknown builtin node:nope",
    );
  });

  it("fails the build for a module that is ESM only by syntax, which browser-node would not redirect", async () => {
    const root = await tree({
      "karst/package.json": JSON.stringify({ name: "karst", type: "module" }),
      "karst/dist/entry.js": 'export { value } from "untyped-pkg";\n',
      "karst/node_modules/untyped-pkg/package.json": JSON.stringify({
        name: "untyped-pkg",
        main: "index.js",
      }),
      "karst/node_modules/untyped-pkg/index.js": "export const value = 1;\n",
    });
    await expect(lowerReleaseForBrowser(root, ["karst/dist/entry.js"])).rejects.toThrow(
      'ES modules without "type": "module" or .mjs: karst/node_modules/untyped-pkg/index.js',
    );
  });

  it("fails the build for a CommonJS module under an in-place prefix", async () => {
    const root = await tree({
      ...RELEASE,
      "karst/dist/lazy.js": 'export { default } from "./legacy.cjs";\n',
      "karst/dist/legacy.cjs": "module.exports = 1;\n",
    });
    await expect(lowerReleaseForBrowser(root, ["karst/dist/entry.js"])).rejects.toThrow(
      "browser lowering: CommonJS modules under an in-place prefix: karst/dist/legacy.cjs",
    );
  });

  it("computes relative URLs between image paths", () => {
    expect(relativeUrl("karst/dist/a.js", "karst/dist/b.js")).toBe("./b.js");
    expect(relativeUrl("karst/dist/a.js", "browser/layer/builtin/fs.js")).toBe(
      "../../browser/layer/builtin/fs.js",
    );
    expect(relativeUrl("browser/karst/node_modules/p/x/a.js", "karst/dist/d.json")).toBe(
      "../../../../../karst/dist/d.json",
    );
  });
});
