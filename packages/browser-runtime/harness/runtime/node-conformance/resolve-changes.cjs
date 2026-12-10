// Module resolution sees `node_modules` changes made after the resolver listed the tree, by this
// thread or another. node-worker's resolver answers those probes from the listings it prefetched
// while the page's count of such changes stands.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createRequire } = require("module");
const { Worker, isMainThread, workerData } = require("worker_threads");
const { check, report } = require("./common.cjs");

if (!isMainThread) {
  const { op, file, to } = workerData;
  if (op === "write") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "module.exports = 'written';\n");
  } else if (op === "rm") fs.rmSync(file);
  else if (op === "rename") fs.renameSync(file, to);
} else {
  void (async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-resolve-"));
    const modules = path.join(root, "node_modules");
    const files = {
      "a/package.json": '{"name":"a"}\n',
      "a/index.js": "module.exports = 'a';\n",
      "a/gone.js": "module.exports = 'gone';\n",
      "a/lib/deep/x.js": "module.exports = 'x';\n",
      "a/lib/deep/y.js": "module.exports = 'y';\n",
    };
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(modules, file)), { recursive: true });
      fs.writeFileSync(path.join(modules, file), text);
    }
    const load = (from, id) => createRequire(path.join(from, "main.js"))(id);
    const inThread = (data) =>
      new Promise((resolve, reject) => {
        const thread = new Worker(__filename, { workerData: data });
        thread.on("error", reject);
        thread.on("exit", resolve);
      });

    check("listed package", () => load(root, "a"));
    check("absent package", () => load(root, "b"));
    await inThread({ op: "write", file: path.join(modules, "b/index.js") });
    check("package another thread added", () => load(root, "b"));
    await inThread({ op: "rm", file: path.join(modules, "a/gone.js") });
    check("file another thread removed", () => load(root, "a/gone"));
    fs.writeFileSync(path.join(modules, "a/extra.js"), "module.exports = 'extra';\n");
    check("file this thread added", () => load(root, "a/extra"));
    // A move named by a path outside any `node_modules` still carries one along.
    check("deep file", () => load(root, "a/lib/deep/x"));
    await inThread({ op: "rename", file: root, to: `${root}-moved` });
    // Linked before the resolves below list the moved tree, so only the write through it counts.
    fs.symlinkSync(
      path.join(`${root}-moved`, "node_modules", "a"),
      path.join(`${root}-moved`, "vendor"),
    );
    check("file of a moved project", () => load(root, "a/lib/deep/y"));
    check("the moved project's file", () => load(`${root}-moved`, "a/lib/deep/y"));
    // A write through a link from outside `node_modules` lands inside one.
    fs.writeFileSync(
      path.join(`${root}-moved`, "vendor", "linked.js"),
      "module.exports = 'linked';\n",
    );
    check("file written through a link", () => load(`${root}-moved`, "a/linked"));
    // A link made outside `node_modules` brings one into reach where resolution found none.
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-linked-"));
    fs.mkdirSync(path.join(base, "real", "node_modules", "c"), { recursive: true });
    fs.writeFileSync(
      path.join(base, "real", "node_modules", "c", "index.js"),
      "module.exports = 'c';\n",
    );
    check("package of an absent project", () => load(path.join(base, "project"), "c"));
    fs.symlinkSync(path.join(base, "real"), path.join(base, "project"));
    check("package of a project linked in", () => load(path.join(base, "project"), "c"));
    for (const dir of [`${root}-moved`, base]) fs.rmSync(dir, { recursive: true, force: true });
    report();
  })();
}
