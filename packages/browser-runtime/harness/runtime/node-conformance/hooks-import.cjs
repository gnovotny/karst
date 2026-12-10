// `module.registerHooks` for `import` (node-worker patch 0019): node's synchronous resolve and load
// hooks, their contexts, defaults and checks, run for static imports and `import()`.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { registerHooks } = require("module");
const { check, checkAsync, report } = require("./common.cjs");
void (async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hooks-")));
  const rootUrl = pathToFileURL(root).href;
  const at = (file) => path.join(root, file);
  const url = (file) => pathToFileURL(at(file)).href;
  const self = pathToFileURL(__filename).href;
  // URLs under the scratch directory, relative to it; this script as "<self>".
  const rel = (u) =>
    typeof u !== "string"
      ? u
      : u === self
        ? "<self>"
        : u.startsWith(rootUrl)
          ? u.slice(rootUrl.length)
          : u;
  const kind = (source) =>
    source == null
      ? source
      : typeof source === "string"
        ? "string"
        : ArrayBuffer.isView(source)
          ? "bytes"
          : typeof source;
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  write("a.mjs", "export const a = 'a';\n");
  write(
    "static.mjs",
    "import { a } from './a.mjs'; import fs from 'node:fs'; import pkg from 'pkg'; import c from './c.cjs';\nexport { a, pkg, c }; export const fsType = typeof fs.readFileSync;\n",
  );
  write("c.cjs", "module.exports = { c: 'c' };\n");
  write("data.json", '{"x":1}\n');
  write(
    "node_modules/pkg/package.json",
    JSON.stringify({ name: "pkg", type: "module", exports: "./index.js" }),
  );
  write("node_modules/pkg/index.js", "export default 'pkg';\n");
  write("plain.mjs", "export const value = 'from the file';\n");
  write("chained.mjs", "export const value = 'chained';\n");

  check("registerHooks returns its hooks", () => {
    const resolve = (s, c, next) => next(s, c);
    const hooks = registerHooks({ resolve });
    const shape = [
      Object.keys(hooks),
      hooks.resolve === resolve,
      hooks.load,
      typeof hooks.deregister,
    ];
    hooks.deregister();
    return shape;
  });
  check("registerHooks bad hook", () => registerHooks({ resolve: 1 }));
  check("registerHooks null", () => registerHooks(null));

  // Contexts and node's default answers, for a static graph: a relative file, a builtin, a package,
  // a CommonJS file. Sorted: the order between sibling imports is the loader's own.
  const seen = [];
  let hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      seen.push([
        "resolve",
        rel(specifier),
        rel(context.parentURL),
        context.conditions,
        context.importAttributes,
        Object.keys(context).sort(),
        rel(result.url),
        result.format,
      ]);
      return result;
    },
    load(u, context, next) {
      const result = next(u, context);
      seen.push([
        "load",
        rel(u),
        context.conditions,
        context.format,
        Object.keys(context).sort(),
        result.format,
        kind(result.source),
      ]);
      return result;
    },
  });
  await checkAsync("static graph", async () => {
    const m = await import(url("static.mjs"));
    return [m.a, m.pkg, m.c, m.fsType];
  });
  check("static graph hooks", () =>
    seen
      .splice(0)
      .map((entry) => JSON.stringify(entry))
      .sort(),
  );
  await checkAsync(
    "json with attributes",
    async () => (await import(url("data.json"), { with: { type: "json" } })).default,
  );
  check("json hooks", () =>
    seen
      .splice(0)
      .map((entry) => JSON.stringify(entry))
      .sort(),
  );
  await checkAsync("json without attributes", () => import(url("data.json")));
  seen.splice(0);
  hooks.deregister();

  // The chain: the newest hook runs first, and each one's `next` is the one registered before it.
  const order = [];
  const first = registerHooks({
    resolve(s, c, next) {
      order.push("first");
      return next(s === "chained" ? url("chained.mjs") : s, c);
    },
  });
  const second = registerHooks({
    resolve(s, c, next) {
      order.push("second");
      return next(s, c);
    },
  });
  await checkAsync("chain", async () => [(await import("chained")).value, order.splice(0)]);
  second.deregister();
  await checkAsync("chain after deregister", async () => [
    (await import("chained")).value,
    order.splice(0),
  ]);
  first.deregister();
  await checkAsync("deregistered", () => import("chained"));

  // A module that is nowhere on disk: resolved and loaded by the hooks alone.
  hooks = registerHooks({
    resolve(s, c, next) {
      if (s === "virtual:entry") return { url: "file:///virtual/entry.mjs", shortCircuit: true };
      return next(s, c);
    },
    load(u, c, next) {
      if (u === "file:///virtual/entry.mjs")
        return {
          format: "module",
          source:
            "import { a } from '" +
            url("a.mjs") +
            "'; export default a + '!'; export const meta = import.meta.url;",
          shortCircuit: true,
        };
      if (u === url("plain.mjs"))
        return {
          format: "module",
          source: "export const value = 'from the hook';",
          shortCircuit: true,
        };
      return next(u, c);
    },
  });
  await checkAsync("virtual module", async () => {
    const m = await import("virtual:entry");
    return [m.default, m.meta];
  });
  await checkAsync("load replaces source", async () => (await import(url("plain.mjs"))).value);
  hooks.deregister();

  // Return values node refuses, and errors that pass through untouched.
  const authored = Object.assign(new Error("not in the roster"), {
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
  });
  hooks = registerHooks({
    resolve(s, c, next) {
      if (s === "no-short-circuit") return { url: url("a.mjs") };
      if (s === "no-url") return { shortCircuit: true };
      if (s === "number-url") return { url: 5, shortCircuit: true };
      if (s === "refused") throw authored;
      if (s === "weird-format") return { url: url("a.mjs") + "?weird", shortCircuit: true };
      return next(s, c);
    },
    load(u, c, next) {
      if (u.endsWith("/fresh.mjs")) return { format: "module", source: "export default 1;" };
      return next(u, c);
    },
  });
  await checkAsync("resolve without shortCircuit", () => import("no-short-circuit"));
  await checkAsync("resolve without url", () => import("no-url"));
  await checkAsync("resolve with a number url", () => import("number-url"));
  write("fresh.mjs", "export default 0;\n");
  await checkAsync("load without shortCircuit", () => import(url("fresh.mjs")));
  await checkAsync("thrown error is the hook's", async () => {
    try {
      await import("refused");
    } catch (error) {
      return [error === authored, error.code, error.fault];
    }
  });
  hooks.deregister();
  // The module executor's shape: a load hook refusing CommonJS after asking for the default.
  hooks = registerHooks({
    load(u, c, next) {
      const loaded = next(u, c);
      if (c.format === "commonjs" || loaded.format === "commonjs")
        throw Object.assign(new Error("CommonJS refused: " + rel(u)), {
          code: "KST_SERVER_MODULE_UNAVAILABLE",
        });
      return loaded;
    },
  });
  write("refused.cjs", "module.exports = 1;\n");
  write("imports-cjs.mjs", "import x from './refused.cjs'; export default x;\n");
  await checkAsync("load hook refuses CommonJS", async () => {
    try {
      await import(url("imports-cjs.mjs"));
    } catch (error) {
      return [error.code, error.message];
    }
  });
  hooks.deregister();
  hooks = registerHooks({
    load(u, c, next) {
      return u.endsWith("/weird.mjs")
        ? { format: "weird", source: "", shortCircuit: true }
        : next(u, c);
    },
  });
  write("weird.mjs", "export {};\n");
  await checkAsync("unknown format", () => import(url("weird.mjs")));
  hooks.deregister();

  // Hooks belong to the thread that registered them.
  hooks = registerHooks({
    resolve(s, c, next) {
      return s === "only-here" ? { url: url("a.mjs"), shortCircuit: true } : next(s, c);
    },
  });
  write(
    "worker.cjs",
    "import('only-here').then(() => require('worker_threads').parentPort.postMessage('resolved'), (e) => require('worker_threads').parentPort.postMessage(e.code));\n",
  );
  await checkAsync(
    "worker does not see the hooks",
    () =>
      new Promise((resolve, reject) => {
        const { Worker } = require("worker_threads");
        const worker = new Worker(at("worker.cjs"));
        worker.once("message", (message) => {
          resolve(message);
          void worker.terminate();
        });
        worker.once("error", reject);
      }),
  );
  hooks.deregister();
  fs.rmSync(root, { recursive: true, force: true });
  report();
})();
