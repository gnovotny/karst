// A file: URL's query and fragment (node-worker patch 0020): each distinct `?query` or `#hash` is an
// ES module of its own, evaluated afresh, with the query in `import.meta.url`; a CommonJS file stays
// one record whatever the query, JSON is one module per URL, and `require` takes no URLs.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { registerHooks, createRequire } = require("module");
const { check, checkAsync, report } = require("./common.cjs");
void (async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "module-urls-")));
  const at = (file) => path.join(root, file);
  const url = (file) => pathToFileURL(at(file)).href;
  const tail = (u) => u.slice(pathToFileURL(root).href.length);
  const write = (file, text) => fs.writeFileSync(at(file), text);
  write(
    "a.mjs",
    "globalThis.__aRuns = (globalThis.__aRuns || 0) + 1;\nexport const run = globalThis.__aRuns;\nexport const url = import.meta.url;\nexport { run as depRun } from './dep.mjs';\n",
  );
  write(
    "dep.mjs",
    "globalThis.__depRuns = (globalThis.__depRuns || 0) + 1;\nexport const run = globalThis.__depRuns;\n",
  );
  write(
    "c.cjs",
    "globalThis.__cRuns = (globalThis.__cRuns || 0) + 1;\nmodule.exports = { run: globalThis.__cRuns, filename: __filename };\n",
  );
  write("d.json", '{"x":1}\n');
  write(
    "static.mjs",
    "import * as one from './a.mjs?static'; import * as two from './a.mjs?static'; import * as other from './a.mjs#frag';\nexport default [one === two, one.run, other.run, tail(one.url), tail(other.url)];\nfunction tail(u) { return u.slice(u.lastIndexOf('/')); }\n",
  );
  const shape = (m) => [m.run, tail(m.url), m.depRun];
  const local = createRequire(at("main.cjs"));

  await checkAsync("plain", async () => shape(await import(url("a.mjs"))));
  await checkAsync("query", async () => shape(await import(url("a.mjs") + "?x")));
  await checkAsync(
    "same query again",
    async () => (await import(url("a.mjs") + "?x")) === (await import(url("a.mjs") + "?x")),
  );
  await checkAsync("fragment", async () => shape(await import(url("a.mjs") + "#h")));
  await checkAsync("query and fragment", async () => shape(await import(url("a.mjs") + "?x#h")));
  await checkAsync("relative with query", async () =>
    shape(
      await import(
        path.relative(__dirname, at("a.mjs")).startsWith(".")
          ? path.relative(__dirname, at("a.mjs")) + "?rel"
          : "./" + path.relative(__dirname, at("a.mjs")) + "?rel"
      ),
    ),
  );
  await checkAsync("absolute path with query", async () =>
    shape(await import(at("a.mjs") + "?abs")),
  );
  await checkAsync("static imports", async () => (await import(url("static.mjs"))).default);
  await checkAsync("missing with query", () => import(url("none.mjs") + "?x"));
  await checkAsync("CommonJS with queries", async () => {
    const a = await import(url("c.cjs") + "?one");
    const b = await import(url("c.cjs") + "?two");
    return [
      a.default === b.default,
      a.default.run,
      a.default.filename === at("c.cjs"),
      local("./c.cjs") === a.default,
    ];
  });
  await checkAsync("JSON with a query", async () => {
    const a = await import(url("d.json") + "?q", { with: { type: "json" } });
    const b = await import(url("d.json"), { with: { type: "json" } });
    return [a.default === b.default, a.default];
  });
  // The module executor's retry: an install whose evaluation failed is imported again under a new
  // query, and gets a fresh evaluation rather than the failed record.
  write(
    "entry.mjs",
    "globalThis.__entryRuns = (globalThis.__entryRuns || 0) + 1;\nif (globalThis.__entryRuns === 1) throw new Error('first install fails');\nexport const run = globalThis.__entryRuns;\n",
  );
  await checkAsync("retry under a new query", async () => {
    const first = await import(url("entry.mjs") + "?install=1").then(
      () => "loaded",
      (error) => error.message,
    );
    const again = await import(url("entry.mjs") + "?install=1").then(
      () => "loaded",
      (error) => error.message,
    );
    const retry = (await import(url("entry.mjs") + "?install=2")).run;
    return [first, again, retry];
  });
  // `import()` takes its specifier's string value: a URL object is its href (as the module
  // executor's bootstrap imports routes), a Symbol rejects with TypeError — from an ES module and
  // from CommonJS, with and without a resolve hook, which sees a string.
  write(
    "url-object.mjs",
    [
      "import { registerHooks } from 'node:module';",
      "const out = {};",
      "out.plain = (await import(new URL('./dep.mjs', import.meta.url))).run;",
      "out.symbol = await import(Symbol('s')).then(() => 'loaded', (error) => error.constructor.name);",
      "const seen = [];",
      "const hooks = registerHooks({ resolve(specifier, context, next) { seen.push(typeof specifier); return next(specifier, context); } });",
      "out.hooked = (await import(new URL('./a.mjs?url-object', import.meta.url))).run;",
      "hooks.deregister();",
      "out.seen = seen;",
      "export default out;",
    ].join("\n"),
  );
  await checkAsync(
    "import() of a URL object, from an ES module",
    async () => (await import(url("url-object.mjs"))).default,
  );
  await checkAsync(
    "import() of a URL object, from CommonJS",
    async () => (await import(new URL(url("dep.mjs")))).run,
  );
  await checkAsync("import() of a Symbol, from CommonJS", () =>
    import(Symbol("s")).then(
      () => "loaded",
      (error) => error.constructor.name,
    ),
  );
  check("require with a query", () => local("./c.cjs?x"));
  check("require of a file URL", () => local(url("c.cjs")));

  // A hook may return a URL with a query: a module of its own for import, the file for require.
  const hooks = registerHooks({
    resolve(s, c, next) {
      if (s === "queried-esm") return { url: url("a.mjs") + "?hook", shortCircuit: true };
      if (s === "queried-cjs") return { url: url("c.cjs") + "?hook", shortCircuit: true };
      return next(s, c);
    },
  });
  await checkAsync("hook URL with a query, import", async () => shape(await import("queried-esm")));
  check("hook URL with a query, require", () => local("queried-cjs") === local("./c.cjs"));
  check(
    "hook URL with a query, require.resolve",
    () => local.resolve("queried-cjs") === at("c.cjs"),
  );
  await checkAsync("import with a query while hooks run", async () =>
    shape(await import(url("a.mjs") + "?hooked")),
  );
  hooks.deregister();
  fs.rmSync(root, { recursive: true, force: true });
  report();
})();
