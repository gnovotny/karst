// Loading each node builtin from a directory whose node_modules has a package of every builtin's
// name. node loads the builtin; node-worker loads it or, for one it does not implement, fails with
// ERR_BROWSER_NODE_UNSUPPORTED_BUILTIN on `require` and KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE on an ES import (the image's
// shim). Never the package (node-worker patch 0016).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { builtinModules, createRequire } = require("module");
const { check, checkAsync, report } = require("./common.cjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-builtins-"));
for (const name of builtinModules) {
  const bare = name.replace(/^node:/, "");
  const pkg = path.join(dir, "node_modules", bare);
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "index.js"), "module.exports = { isPackage: true };\n");
}
const required = createRequire(path.join(dir, "x.js"));
const outcome = (module) => (module && module.isPackage === true ? "package" : "builtin");
void (async () => {
  for (const name of builtinModules) {
    check(`require ${name}`, () => outcome(required(name)));
    if (!name.startsWith("node:"))
      check(`require node:${name}`, () => outcome(required(`node:${name}`)));
  }
  for (const name of ["inspector", "node:sqlite"]) {
    await checkAsync(`import ${name}`, async () => outcome((await import(name)).default));
  }
  // A static import from an ES module, which resolves through the same table.
  const mjs = path.join(dir, "static.mjs");
  fs.writeFileSync(
    mjs,
    'import inspector from "inspector";\nexport const loaded = inspector && inspector.isPackage === true ? "package" : "builtin";\n',
  );
  await checkAsync("static import inspector", async () => (await import(mjs)).loaded);
  report();
})();
