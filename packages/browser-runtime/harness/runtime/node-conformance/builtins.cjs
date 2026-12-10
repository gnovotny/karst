// node's builtin module names, as `module.builtinModules`, `module.isBuiltin` and
// `require.resolve` report them (node-worker patch 0016).
const { builtinModules, isBuiltin } = require("module");
const { check, report } = require("./common.cjs");
check("builtinModules", () => builtinModules);
const names = [
  ...builtinModules,
  ...builtinModules.filter((name) => !name.startsWith("node:")).map((name) => `node:${name}`),
  "sea",
  "sqlite",
  "test",
  "test/reporters",
  "node:nope",
  "nope",
  "fs/nope",
];
check("isBuiltin", () => Object.fromEntries(names.map((name) => [name, isBuiltin(name)])));
check("require.resolve of builtins", () =>
  Object.fromEntries(
    builtinModules.map((name) => {
      try {
        return [name, require.resolve(name)];
      } catch (error) {
        return [name, error.code];
      }
    }),
  ),
);
check("require of an unknown node: builtin", () => require("node:no-such-builtin"));
check("node: is stripped once", () => [isBuiltin("node:node:sea"), isBuiltin("node:node:fs")]);
check("require node:node:fs", () => require("node:node:fs"));
check("require node:node:sea", () => require("node:node:sea"));
check("require.resolve node:node:fs", () => require.resolve("node:node:fs"));
// `test`, `sqlite`, `sea` and `test/reporters` are builtins only with the scheme: bare, they are packages.
check("scheme-only names load packages", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-scheme-only-"));
  for (const name of ["test", "sqlite", "sea"]) {
    fs.mkdirSync(path.join(dir, "node_modules", name), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "node_modules", name, "index.js"),
      `module.exports = { isPackage: "${name}" };\n`,
    );
  }
  const required = require("module").createRequire(path.join(dir, "x.js"));
  return ["test", "sqlite", "sea"].map((name) => required(name).isPackage);
});
// The deprecated ones: `sys` is `util`, `punycode` is node's own.
check(
  "sys is util",
  () => require("sys") === require("util") && require("node:sys") === require("util"),
);
check("punycode", () => {
  const punycode = require("punycode");
  return [
    Object.keys(punycode),
    punycode.version,
    punycode.toASCII("mañana.com"),
    punycode.toUnicode("xn--maana-pta.com"),
    punycode.encode("ü"),
    punycode.decode("tda"),
    punycode.ucs2.decode("\u{1F600}"),
    require("node:punycode") === punycode,
  ];
});
report();
