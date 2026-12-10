// Symbolic links (node-worker patch 0018): made, read and followed as Node's, in every fs form,
// and module identity through a linked package is the real path, for require and for import.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { check, checkAsync, report } = require("./common.cjs");
void (async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "links-")));
  const at = (...parts) => path.join(root, ...parts);
  const rel = (p) => path.relative(root, p);
  fs.mkdirSync(at("dir/sub"), { recursive: true });
  fs.writeFileSync(at("dir/file.txt"), "contents");

  // Creating, reading and stat-ing links.
  check("symlink to a file", () => fs.symlinkSync("dir/file.txt", at("to-file")));
  check("symlink to a directory, junction", () =>
    fs.symlinkSync(at("dir"), at("to-dir"), "junction"),
  );
  check("symlink dangling", () => fs.symlinkSync("missing", at("dangling")));
  check("symlink over an entry", () => fs.symlinkSync("dir", at("to-file")));
  check("symlink bad type", () => fs.symlinkSync("dir", at("bad"), "hard"));
  check("symlink in a missing directory", () => fs.symlinkSync("dir", at("none/link")));
  check("readlink", () => [
    fs.readlinkSync(at("to-file")),
    fs.readlinkSync(at("to-dir")) === at("dir"),
    fs.readlinkSync(at("dangling")),
  ]);
  check("readlink buffer", () => fs.readlinkSync(at("to-file"), "buffer").toString("hex"));
  check("readlink of a file", () => fs.readlinkSync(at("dir/file.txt")));
  check("readlink of nothing", () => fs.readlinkSync(at("nothing")));
  check("lstat of a link", () => {
    const s = fs.lstatSync(at("to-file"));
    return [
      s.isSymbolicLink(),
      s.isFile(),
      s.isDirectory(),
      s.size,
      (s.mode & fs.constants.S_IFMT) === fs.constants.S_IFLNK,
    ];
  });
  check("stat through a link", () => {
    const s = fs.statSync(at("to-file"));
    return [s.isSymbolicLink(), s.isFile(), s.size, fs.statSync(at("to-dir")).isDirectory()];
  });
  check("lstat of a file", () => fs.lstatSync(at("dir/file.txt")).isSymbolicLink());
  check("stat dangling", () => fs.statSync(at("dangling")));
  check("lstat dangling", () => fs.lstatSync(at("dangling")).isSymbolicLink());
  check("exists dangling", () => fs.existsSync(at("dangling")));
  check("readdir withFileTypes", () =>
    fs
      .readdirSync(root, { withFileTypes: true })
      .map((d) => [d.name, d.isSymbolicLink(), d.isFile(), d.isDirectory()])
      .sort(),
  );
  check("readdir through a link", () => fs.readdirSync(at("to-dir")).sort());
  check("readdir parentPath through a link", () =>
    fs.readdirSync(at("to-dir"), { withFileTypes: true }).map((d) => rel(d.parentPath)),
  );
  check("read through links", () => [
    fs.readFileSync(at("to-file"), "utf8"),
    fs.readFileSync(at("to-dir/file.txt"), "utf8"),
  ]);

  // realpath: relative targets, chains, loops.
  fs.symlinkSync("../to-dir/sub", at("dir/up"));
  fs.symlinkSync("to-file", at("chain"));
  fs.symlinkSync("loop-b", at("loop-a"));
  fs.symlinkSync("loop-a", at("loop-b"));
  check("realpath", () =>
    [
      fs.realpathSync(at("to-file")),
      fs.realpathSync(at("to-dir/sub")),
      fs.realpathSync(at("dir/up")),
      fs.realpathSync(at("chain")),
    ].map(rel),
  );
  check("realpath native", () => rel(fs.realpathSync.native(at("chain"))));
  check("realpath buffer", () => fs.realpathSync(at("to-dir"), "buffer").toString() === at("dir"));
  check("realpath dangling", () => fs.realpathSync(at("dangling")));
  check("realpath loop", () => fs.realpathSync(at("loop-a")));
  check("stat loop", () => fs.statSync(at("loop-a")));
  check("lstat loop", () => fs.lstatSync(at("loop-a")).isSymbolicLink());
  await checkAsync("promises", async () => {
    await fs.promises.symlink("dir/file.txt", at("p-link"));
    return [
      await fs.promises.readlink(at("p-link")),
      (await fs.promises.lstat(at("p-link"))).isSymbolicLink(),
      rel(await fs.promises.realpath(at("p-link"))),
      (await fs.promises.stat(at("p-link"))).size,
    ];
  });
  await checkAsync("promises loop", () => fs.promises.realpath(at("loop-a")));
  await checkAsync(
    "callbacks",
    () =>
      new Promise((resolve, reject) => {
        fs.symlink("dir", at("c-link"), (error) => {
          if (error) return reject(error);
          fs.readlink(at("c-link"), (error, target) => {
            if (error) return reject(error);
            fs.realpath.native(at("c-link"), (error, real) => {
              if (error) return reject(error);
              fs.lstat(at("c-link"), (error, stats) =>
                error ? reject(error) : resolve([target, rel(real), stats.isSymbolicLink()]),
              );
            });
          });
        });
      }),
  );
  await checkAsync(
    "callback realpath missing",
    () => new Promise((resolve) => fs.realpath(at("dangling"), (error) => resolve(error?.code))),
  );

  // Writes go through a link; removal and rename act on the link itself.
  check("write through a link", () => {
    fs.writeFileSync(at("to-file"), "rewritten");
    return [
      fs.readFileSync(at("dir/file.txt"), "utf8"),
      fs.lstatSync(at("to-file")).isSymbolicLink(),
    ];
  });
  check("write through a dangling link", () => {
    fs.writeFileSync(at("dangling"), "made");
    return fs.readFileSync(at("missing"), "utf8");
  });
  check("exclusive create of a link", () => fs.openSync(at("to-file"), "wx"));
  check("fd through a link", () => {
    const fd = fs.openSync(at("chain"), "a");
    fs.writeSync(fd, "+");
    const seen = fs.readFileSync(at("dir/file.txt"), "utf8");
    fs.closeSync(fd);
    return seen;
  });
  check("copyFile through links", () => {
    fs.copyFileSync(at("to-file"), at("copy.txt"));
    return [fs.readFileSync(at("copy.txt"), "utf8"), fs.lstatSync(at("copy.txt")).isSymbolicLink()];
  });
  check("mkdir of a link", () => fs.mkdirSync(at("to-dir")));
  check(
    "mkdir -p of a link to a directory",
    () => fs.mkdirSync(at("to-dir"), { recursive: true }) ?? "undefined",
  );
  check("mkdir -p through a link", () => {
    fs.mkdirSync(at("to-dir/made/deep"), { recursive: true });
    return fs.statSync(at("dir/made/deep")).isDirectory();
  });
  check("mkdir -p of a link to a file", () => fs.mkdirSync(at("chain"), { recursive: true }));
  check("mkdir -p below a link to a file", () => fs.mkdirSync(at("chain/x"), { recursive: true }));
  fs.symlinkSync("gone", at("dangling-dir"));
  check("mkdir -p of a dangling link", () => fs.mkdirSync(at("dangling-dir"), { recursive: true }));
  check("mkdir -p below a dangling link", () => [
    fs.mkdirSync(at("dangling-dir/x/y"), { recursive: true }),
    fs.existsSync(at("gone")),
  ]);
  check("rmdir of a link", () => fs.rmdirSync(at("to-dir")));
  check("rename a link", () => {
    fs.renameSync(at("to-file"), at("dir/sub/moved"));
    return [
      fs.readlinkSync(at("dir/sub/moved")),
      fs.existsSync(at("dir/sub/moved")),
      fs.existsSync(at("dir/file.txt")),
    ];
  });
  check("rename over a link", () => {
    fs.writeFileSync(at("plain"), "plain");
    fs.renameSync(at("plain"), at("chain"));
    return [
      fs.lstatSync(at("chain")).isSymbolicLink(),
      fs.readFileSync(at("chain"), "utf8"),
      fs.readFileSync(at("dir/file.txt"), "utf8"),
    ];
  });
  check("unlink a link to a directory", () => {
    fs.unlinkSync(at("c-link"));
    return [fs.existsSync(at("c-link")), fs.existsSync(at("dir"))];
  });
  check("rm a link, recursive", () => {
    fs.rmSync(at("p-link"), { recursive: true });
    return [fs.existsSync(at("p-link")), fs.existsSync(at("dir/file.txt"))];
  });
  check("rm a directory holding links", () => {
    fs.mkdirSync(at("holder"));
    fs.symlinkSync(at("dir"), at("holder/link"));
    fs.rmSync(at("holder"), { recursive: true });
    return [fs.existsSync(at("holder")), fs.readdirSync(at("dir")).sort()];
  });
  check("link into the scripts' directory", () => {
    fs.symlinkSync(__dirname, at("scripts"));
    return (
      fs.readFileSync(at("scripts/common.cjs"), "utf8") ===
      fs.readFileSync(path.join(__dirname, "common.cjs"), "utf8")
    );
  });

  // Modules: a package linked into two applications is one module at its real path, and its own
  // requires resolve from where it really is.
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  write("store/node_modules/peer/index.js", "module.exports = 'peer';\n");
  write("store/node_modules/pkg/package.json", JSON.stringify({ name: "pkg", main: "main.js" }));
  write(
    "store/node_modules/pkg/main.js",
    "exports.file = __filename; exports.peer = require('peer'); exports.count = 0;\n",
  );
  write(
    "store/node_modules/exp/package.json",
    JSON.stringify({ name: "exp", exports: { ".": "./index.cjs" } }),
  );
  write("store/node_modules/exp/index.cjs", "exports.file = __filename;\n");
  write(
    "store/node_modules/esm/package.json",
    JSON.stringify({ name: "esm", type: "module", exports: "./index.js" }),
  );
  write(
    "store/node_modules/esm/index.js",
    "export const url = import.meta.url; export let n = 0; export function inc() { n++; }\n",
  );
  for (const app of ["app", "app2"]) {
    fs.mkdirSync(at(app, "node_modules"), { recursive: true });
    for (const name of ["pkg", "exp", "esm"])
      fs.symlinkSync(
        path.join("..", "..", "store", "node_modules", name),
        at(app, "node_modules", name),
        "junction",
      );
    write(
      `${app}/main.cjs`,
      "module.exports = { pkg: require('pkg'), exp: require('exp'), resolved: require.resolve('pkg') };\n",
    );
    write(`${app}/main.mjs`, "export * as esm from 'esm'; export { default as exp } from 'exp';\n");
  }
  check("require through a link", () => {
    const a = require(at("app/main.cjs"));
    const b = require(at("app2/main.cjs"));
    return [
      rel(a.pkg.file),
      a.pkg.peer,
      rel(a.resolved),
      rel(a.exp.file),
      a.pkg === b.pkg,
      a.exp === b.exp,
      require.cache[at("app/node_modules/pkg/main.js")] === undefined,
      require.cache[at("store/node_modules/pkg/main.js")]?.exports === a.pkg,
    ];
  });
  check("require.resolve through a link", () =>
    rel(require.resolve("pkg", { paths: [at("app")] })),
  );
  await checkAsync("import through a link", async () => {
    const a = await import(pathToFileURL(at("app/main.mjs")).href);
    const b = await import(pathToFileURL(at("app2/main.mjs")).href);
    a.esm.inc();
    return [
      a.esm.url.slice(pathToFileURL(root).href.length),
      a.esm.inc === b.esm.inc,
      b.esm.n,
      rel(a.exp.file),
      a.exp === b.exp,
      a.exp === require(at("app/main.cjs")).exp,
    ];
  });
  fs.rmSync(root, { recursive: true, force: true });
  report();
})();
