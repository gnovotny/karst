// `module.registerHooks` for `require` and `require.resolve` (node-worker patch 0019): node runs
// the same synchronous hooks for CommonJS loading, with `require` conditions and text sources.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { registerHooks, createRequire } = require("module");
const { check, report } = require("./common.cjs");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hooks-")));
const rootUrl = pathToFileURL(root).href;
const at = (file) => path.join(root, file);
const url = (file) => pathToFileURL(at(file)).href;
const local = createRequire(at("main.cjs"));
const rel = (u) =>
  typeof u !== "string"
    ? u
    : u.startsWith(rootUrl)
      ? u.slice(rootUrl.length)
      : u.startsWith(root)
        ? u.slice(root.length)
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
write("dep.cjs", "module.exports = { dep: true };\n");
write(
  "main.cjs",
  "module.exports = { dep: require('./dep.cjs'), json: require('./data.json'), fs: typeof require('fs').readFileSync, pkg: require('pkg') };\n",
);
write("data.json", '{"x":1}\n');
write("node_modules/pkg/package.json", JSON.stringify({ name: "pkg", main: "index.js" }));
write("node_modules/pkg/index.js", "module.exports = 'pkg';\n");
write("typed/package.json", JSON.stringify({ type: "commonjs" }));
write("typed/t.js", "module.exports = 't';\n");
write("replaced.cjs", "module.exports = 'from the file';\n");

const seen = [];
let hooks = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    seen.push([
      "resolve",
      specifier,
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
check("require graph", () => local("./main.cjs"));
check("require graph hooks", () => seen.splice(0).map((entry) => JSON.stringify(entry)));
check("require a typed package file", () => local("./typed/t.js"));
check("typed hooks", () => seen.splice(0).map((entry) => JSON.stringify(entry)));
check("require again", () => [
  local("./main.cjs") === local("./main.cjs"),
  seen.splice(0).map((entry) => entry[0]),
]);
check("require.resolve", () => [
  rel(local.resolve("./dep.cjs")),
  local.resolve("fs"),
  local.resolve("node:fs"),
  rel(local.resolve("pkg", { paths: [root] })),
  seen.splice(0).map((entry) => entry.slice(0, 2).join(" ")),
]);
hooks.deregister();

hooks = registerHooks({
  resolve(s, c, next) {
    if (s === "virtual:cjs") return { url: "file:///virtual/v.cjs", shortCircuit: true };
    if (s === "virtual:json") return { url: "file:///virtual/v.json", shortCircuit: true };
    if (s === "to-dep") return next("./dep.cjs", c);
    return next(s, c);
  },
  load(u, c, next) {
    if (u === "file:///virtual/v.cjs")
      return {
        format: "commonjs",
        source: "module.exports = { filename: __filename, dep: require('" + at("dep.cjs") + "') };",
        shortCircuit: true,
      };
    if (u === "file:///virtual/v.json")
      return { format: "json", source: '{"virtual":true}', shortCircuit: true };
    if (u === url("replaced.cjs"))
      return {
        format: "commonjs",
        source: "module.exports = 'from the hook';",
        shortCircuit: true,
      };
    return next(u, c);
  },
});
check("virtual CommonJS", () => local("virtual:cjs"));
check("virtual JSON", () => local("virtual:json"));
check("virtual in the cache", () => [
  require.cache["/virtual/v.cjs"]?.exports === local("virtual:cjs"),
  require.cache["/virtual/v.json"] !== undefined,
]);
check("load replaces source", () => local("./replaced.cjs"));
check("next with another specifier", () => [
  local("to-dep") === local("./dep.cjs"),
  rel(local.resolve("to-dep")),
]);
check("require.resolve of a virtual module", () => local.resolve("virtual:cjs"));
hooks.deregister();

const authored = Object.assign(new Error("not in the roster"), {
  code: "KST_SERVER_MODULE_UNAVAILABLE",
});
hooks = registerHooks({
  resolve(s, c, next) {
    if (s === "no-short-circuit") return { url: url("dep.cjs") };
    if (s === "refused") throw authored;
    return next(s, c);
  },
  load(u, c, next) {
    if (u.endsWith("/fresh.cjs")) return { format: "commonjs", source: "module.exports = 1;" };
    return next(u, c);
  },
});
write("fresh.cjs", "module.exports = 0;\n");
check("resolve without shortCircuit", () => local("no-short-circuit"));
check("load without shortCircuit", () => local("./fresh.cjs"));
check("thrown error is the hook's", () => {
  try {
    local("refused");
  } catch (error) {
    return [error === authored, error.code];
  }
});
check("require.resolve throws the hook's", () => {
  try {
    local.resolve("refused");
  } catch (error) {
    return error === authored;
  }
});
hooks.deregister();
check("deregistered", () => local("refused"));
fs.rmSync(root, { recursive: true, force: true });
report();
