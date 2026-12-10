// The CommonJS module system: `module.Module` records, `require.cache`, `require.resolve`, and
// `import()` from a CommonJS module (node-worker patch 0015).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Module, createRequire } = require("module");
const { check, checkAsync, report } = require("./common.cjs");
void (async () => {
  check("new Module own keys", () => Reflect.ownKeys(new Module("/a/b/m.js")));
  check("new Module fields", () => {
    const m = new Module("/a/b/m.js");
    return [m.id, m.path, m.filename, m.loaded, m.children, Object.keys(m.exports), m.paths];
  });
  check("new Module defaults", () => {
    const m = new Module();
    return [m.id, m.path];
  });
  check("new Module parent", () => {
    const parent = new Module("/a/p.js");
    const child = new Module("/a/b/c.js", parent);
    return [child.parent === parent, parent.children.length, parent.children[0] === child];
  });
  check("new Module exports accept defineProperty", () => {
    const m = new Module("/a/x.js");
    Object.defineProperty(m.exports, "x", { value: 1, enumerable: true });
    return Object.entries(m.exports);
  });
  check("module is a Module", () => [
    module instanceof Module,
    module.constructor === Module,
    Object.keys(module),
  ]);
  check("module paths", () => module.paths[0] === path.join(__dirname, "node_modules"));
  check("Module.prototype.require", () => typeof Module.prototype.require);
  check("_nodeModulePaths", () => Module._nodeModulePaths("/a/node_modules/b/c"));
  check("_nodeModulePaths of root", () => Module._nodeModulePaths("/"));
  check("require.cache holds module records", () => [
    require.cache[__filename] === module,
    require.cache[require.resolve("./common.cjs")].exports === require("./common.cjs"),
  ]);
  check("a planted cache record is what require returns", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "conformance-planted-")), "p.cjs");
    fs.writeFileSync(file, "module.exports = { evaluated: true };\n");
    require.cache[file] = { exports: { planted: true }, loaded: true };
    try {
      return require(file);
    } finally {
      delete require.cache[file];
    }
  });
  check("Module._cache is require.cache", () => Module._cache === require.cache);
  // Who loaded whom.
  check("the entry module's parent", () => module.parent);
  check("parent and children of required modules", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-tree-"));
    fs.writeFileSync(path.join(dir, "a.cjs"), "module.exports = require('./b.cjs');\n");
    fs.writeFileSync(path.join(dir, "b.cjs"), "module.exports = 'b';\n");
    require(path.join(dir, "a.cjs"));
    const a = require.cache[path.join(dir, "a.cjs")];
    const b = require.cache[path.join(dir, "b.cjs")];
    const before = module.children.includes(b);
    require(path.join(dir, "b.cjs"));
    return [
      a.parent === module,
      b.parent === a,
      a.children.length,
      a.children[0] === b,
      before,
      module.children.includes(b),
      b.parent === a,
    ];
  });
  check("createRequire's module is the parent", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-created-"));
    fs.writeFileSync(path.join(dir, "c.cjs"), "module.exports = 1;\n");
    createRequire(path.join(dir, "x.js"))("./c.cjs");
    const parent = require.cache[path.join(dir, "c.cjs")].parent;
    return [
      parent.id === path.join(dir, "x.js"),
      parent.filename === path.join(dir, "x.js"),
      parent.children.length,
    ];
  });
  // require.resolve, on a module's require and on createRequire's.
  const required = createRequire(__filename);
  check(
    "require.resolve relative",
    () => require.resolve("./common.cjs") === path.join(__dirname, "common.cjs"),
  );
  check(
    "createRequire resolve relative",
    () => required.resolve("./common.cjs") === path.join(__dirname, "common.cjs"),
  );
  check("require.resolve builtins", () => [require.resolve("fs"), require.resolve("node:fs")]);
  check("require.resolve missing", () => require.resolve("no-such-package-x"));
  check(
    "require.resolve with paths",
    () =>
      required.resolve("./common.cjs", { paths: [__dirname] }) ===
      path.join(__dirname, "common.cjs"),
  );
  check("require.resolve with paths missing", () =>
    required.resolve("./common.cjs", { paths: [os.tmpdir()] }),
  );
  check("require.resolve non-string", () => require.resolve(1));
  check("require.resolve unknown builtin", () => require.resolve("node:no-such-builtin"));
  check(
    "require.resolve paths relative to the working directory",
    () =>
      createRequire(path.join(os.tmpdir(), "x.js")).resolve("./common.cjs", { paths: ["."] }) ===
      path.join(process.cwd(), "common.cjs"),
  );
  check("require.resolve.paths builtin", () => require.resolve.paths("fs"));
  check("require.resolve.paths relative", () => required.resolve.paths("./x")[0] === __dirname);
  check("require.resolve.paths bare", () =>
    required.resolve
      .paths("x")
      .slice(0, 2)
      .map(
        (p) =>
          p === path.join(__dirname, "node_modules") ||
          p === path.join(path.dirname(__dirname), "node_modules"),
      ),
  );
  // import() from CommonJS.
  await checkAsync("import builtin", async () => {
    const ns = await import("node:fs");
    return [typeof ns.readFileSync, ns.default === fs, Object.prototype.toString.call(ns)];
  });
  await checkAsync("import bare builtin", async () => (await import("path")).default === path);
  await checkAsync("import relative CommonJS", async () => {
    const ns = await import("./common.cjs");
    return [ns.default === require("./common.cjs"), typeof ns.check];
  });
  await checkAsync("import ES module by path", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "conformance-import-")), "m.mjs");
    fs.writeFileSync(file, "export const answer = 42; export default 'd';\n");
    const ns = await import(file);
    return [ns.answer, ns.default];
  });
  await checkAsync("import missing", () => import("./no-such-module.cjs"));
  // Import attributes: JSON needs `type: "json"`, and only JSON takes it.
  const data = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "conformance-json-")), "d.json");
  fs.writeFileSync(data, '{"a":1}');
  await checkAsync("import JSON without type", () => import(data));
  await checkAsync("import JSON with type json", async () => {
    const ns = await import(data, { with: { type: "json" } });
    return [Object.keys(ns), ns.default];
  });
  await checkAsync(
    "import JSON with another attribute",
    async () => (await import(data, { with: { type: "json", other: "x" } })).default,
  );
  await checkAsync("import JSON with type css", () => import(data, { with: { type: "css" } }));
  await checkAsync(
    "import CommonJS with type json",
    () => import("./common.cjs", { with: { type: "json" } }),
  );
  await checkAsync(
    "import builtin with type json",
    () => import("node:fs", { with: { type: "json" } }),
  );
  await checkAsync("import with a non-object options", () => import("./common.cjs", 5));
  await checkAsync("import with a non-object with", () => import("./common.cjs", { with: 5 }));
  check("import rejects rather than throws", () => {
    const p = import("./no-such-module.cjs");
    p.catch(() => {});
    return p instanceof Promise;
  });
  // A CommonJS source runs as written: only a real `import(` loads through the module system, with
  // comments before its `(`; text in strings and comments, and `await`, are left alone.
  const sources = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-cjs-source-"));
  fs.writeFileSync(
    path.join(sources, "imports.cjs"),
    [
      'exports.spaced = () => import /* c */ ("node:path");',
      "exports.lined = () => import // c",
      '  ("node:path");',
      'exports.quoted = function quoted() { return "import(\'node:fs\')" + `import(${1})`; /* import("node:fs") */ };',
      "exports.awaiting = async function awaiting(x) { try { return await x; } finally { x = 0; } };",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(sources, "bom.cjs"), '﻿module.exports = () => import("node:path");\n');
  fs.writeFileSync(path.join(sources, "unbalanced.cjs"), 'import("node:path");\n}\n');
  const sourced = require(path.join(sources, "imports.cjs"));
  await checkAsync("import with a comment before its parenthesis", async () => [
    (await sourced.spaced()).default === path,
    (await sourced.lined()).default === path,
  ]);
  check("import text in strings and comments", () => [sourced.quoted(), String(sourced.quoted)]);
  await checkAsync("await in CommonJS runs as written", async () => [
    String(sourced.awaiting),
    await sourced.awaiting(5),
  ]);
  await checkAsync(
    "import in a file with a BOM",
    async () => (await require(path.join(sources, "bom.cjs"))()).default === path,
  );
  check("import in a source that does not parse", () =>
    require(path.join(sources, "unbalanced.cjs")),
  );
  // A static dependency that cannot load rejects the import once, and the process goes on (0019).
  const broken = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-broken-"));
  fs.writeFileSync(path.join(broken, "bad.mjs"), "export const = ;\n");
  fs.writeFileSync(path.join(broken, "main.mjs"), "import './bad.mjs';\n");
  await checkAsync(
    "import with a broken static dependency",
    () => import(path.join(broken, "main.mjs")),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  report();
})();
