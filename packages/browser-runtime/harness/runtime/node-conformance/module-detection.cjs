// node's syntax detection for a `.js` file whose extension and nearest package.json name no
// format: it compiles as CommonJS, and only a compile error of module syntax, or one CommonJS alone
// throws when the file compiles as a module, makes it an ES module. A process entry goes through the
// same detection and package type. `require` of an ES module returns its namespace in Node;
// browser-node, which evaluates no ES module synchronously, refuses it with ERR_REQUIRE_ESM.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { check, checkAsync, report } = require("./common.cjs");

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "conformance-detect-")));
const write = (name, text) => {
  const file = path.join(root, name);
  fs.writeFileSync(file, text);
  return file;
};
const cjs = write("cjs.js", "exports.kind = typeof module;\nexports.named = 1;\n");
const sloppy = write("sloppy.js", "var await = 2;\nwith ({ x: 1 }) exports.x = x + await;\n");
const quoted = write(
  "quoted.js",
  "exports.text = 'import x from \"y\"; export const z = 1; import.meta';\n",
);
const exported = write("exported.js", "export const kind = typeof module;\nexport default 'd';\n");
const imported = write(
  "imported.js",
  "import path from 'node:path';\nexport const sep = path.sep;\n",
);
const meta = write("meta.js", "globalThis.detectMeta = typeof import.meta.url;\n");
const awaited = write("awaited.js", "globalThis.detectAwait = await Promise.resolve(7);\n");
const nested = write("nested.js", "globalThis.detectNested = String(await Promise.resolve(8));\n");
const redeclared = write(
  "redeclared.js",
  "const require = 1;\nglobalThis.detectRedeclared = typeof require;\n",
);
const broken = write("broken.js", "module.exports = ;\n");
const hashbang = write("hashbang.js", "#!/usr/bin/env node\nexport const ok = true;\n");
const requiredExport = write("required-export.js", "export const kind = typeof module;\n");
const requiredMjs = write("required.mjs", "export default 'mjs';\n");
const requiredAwait = write("required-await.js", "export const v = await Promise.resolve(1);\n");
const entryExport = write(
  "entry-export.js",
  "export {};\nconsole.log(typeof require, import.meta.main, import.meta.filename.endsWith('entry-export.js'));\n",
);
const entryAwait = write("entry-await.js", "console.log(await Promise.resolve('awaited'));\n");
const entryCjs = write("entry-cjs.js", "console.log(typeof require, typeof module);\n");
fs.mkdirSync(path.join(root, "typed"));
write("typed/package.json", '{ "type": "module" }\n');
const entryTyped = write("typed/entry.js", "console.log(typeof require, typeof module);\n");

/** `node <file>`: its exit code and stdout. */
const runEntry = (file) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => resolve([code, out]));
  });

/** `require(file)` read by `read`, or the refusal's code and whether its message names the file. */
const required = (file, read) => {
  try {
    return read(require(file));
  } catch (error) {
    return [error.code, error.message.includes(file)];
  }
};

void (async () => {
  check("require CommonJS", () => require(cjs));
  check("require sloppy CommonJS", () => require(sloppy).x);
  check("require module syntax in strings", () => require(quoted).text.length);
  check("require a syntax error", () => require(broken));
  check("require a detected ES module", () => required(requiredExport, (ns) => [ns.kind]));
  check("require an .mjs", () => required(requiredMjs, (ns) => [ns.default]));
  check("require an ES module with top-level await", () => required(requiredAwait, (ns) => ns.v));
  await checkAsync("entry with export syntax", () => runEntry(entryExport));
  await checkAsync("entry with top-level await alone", () => runEntry(entryAwait));
  await checkAsync("entry CommonJS", () => runEntry(entryCjs));
  await checkAsync("entry in a type module package", () => runEntry(entryTyped));
  await checkAsync("import CommonJS", async () => {
    const ns = await import(cjs);
    return [ns.named, ns.default.kind];
  });
  await checkAsync("import export syntax", async () => {
    const ns = await import(exported);
    return [ns.kind, ns.default];
  });
  await checkAsync("import import syntax", async () => (await import(imported)).sep);
  await checkAsync("import import.meta alone", async () => {
    await import(meta);
    return globalThis.detectMeta;
  });
  await checkAsync("import top-level await alone", async () => {
    await import(awaited);
    return globalThis.detectAwait;
  });
  await checkAsync("import top-level await in an argument", async () => {
    await import(nested);
    return globalThis.detectNested;
  });
  await checkAsync("import a redeclared CommonJS variable", async () => {
    const ns = await import(redeclared);
    return [Object.keys(ns), globalThis.detectRedeclared];
  });
  await checkAsync("import a syntax error", () => import(broken));
  await checkAsync("import with a hashbang", async () => (await import(hashbang)).ok);
  report();
})();
