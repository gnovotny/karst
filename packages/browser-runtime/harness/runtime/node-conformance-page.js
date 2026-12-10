// Every Worker is one of this page's module threads (`browserNode` in harness/runtime/browser-node-host.js).
import { browserNode, whenReady } from "/host/browser-node-host.js";

// Runs the node-conformance scripts in node-worker: one Worker per
// script, the scripts in a memory mount at /conformance, synchronous fs over shared memory.
// `scripts` maps file names to sources, all mounted; `names` are the ones run (default: all).
export async function runScripts({
  imageVersion,
  scripts,
  names = Object.keys(scripts),
  timeoutMs,
}) {
  const {
    NodeVfs,
    createProcessHost,
    createMemoryProvider,
    host: hostOn,
  } = await browserNode(imageVersion);
  const results = {};
  for (const name of names) {
    const deadlineMs = timeoutMs ?? (name === "worker-threads.cjs" ? 90_000 : 20_000);
    const vfs = new NodeVfs();
    let provider;
    vfs.mount(
      "/conformance",
      (mount) =>
        (provider = createMemoryProvider({
          name: "conformance",
          prefix: mount.prefix,
          events: mount.events,
        })),
    );
    for (const [file, source] of Object.entries(scripts))
      provider.put(`/${file}`, new TextEncoder().encode(source));
    const { start, release } = await hostOn(vfs);
    const host = createProcessHost({
      createNodeGuest: (cwd) =>
        start(cwd, { sharedSync: true, keepalive: true, vfs, isTTY: false }),
    });
    const root = await host.launchRoot({
      argv: ["node", `/conformance/${name}`],
      env: {},
      cwd: "/conformance",
    });
    const read = async (stream) => {
      let text = "";
      const decoder = new TextDecoder();
      for await (const bytes of stream) text += decoder.decode(bytes, { stream: true });
      return text;
    };
    const stdout = read(root.stdout);
    const stderr = read(root.stderr);
    let timer;
    const exitCode = await Promise.race([
      root.exited.then((state) =>
        state.error ? `run failed: ${state.error.message}` : state.code,
      ),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), deadlineMs);
      }),
    ]);
    clearTimeout(timer);
    await host.stopWorkers(0);
    const settle = (text) =>
      Promise.race([text, new Promise((resolve) => setTimeout(() => resolve(""), 200))]);
    results[name] = { exitCode, stdout: await settle(stdout), stderr: await settle(stderr) };
    release();
    await vfs.dispose();
  }
  return results;
}

// Thread ownership (patch 0010), which Node cannot be compared with: terminating a Worker ends the
// threads its program started and theirs, and a Worker that fails before it can answer settles.
const CASCADE = `const { Worker, isMainThread, parentPort, workerData } = require("worker_threads");
const fs = require("fs");
const depth = isMainThread ? 0 : workerData;
const beat = (n) => fs.writeFileSync("/conformance/heartbeat-" + depth, String(n));
if (depth < 2) {
  const child = new Worker(__filename, { workerData: depth + 1 });
  child.on("message", (m) => isMainThread ? process.stdout.write("tree-online\\n") : parentPort.postMessage(m));
}
if (depth > 0) {
  let n = 0;
  setInterval(() => beat(++n), 20);
  if (depth === 2) parentPort.postMessage("online");
}`;

export async function threadOwnership({ imageVersion, timeoutMs = 20_000 }) {
  const {
    NodeVfs,
    WorkerExitError,
    createProcessHost,
    createMemoryProvider,
    workerURL,
    host: hostOn,
  } = await browserNode(imageVersion);
  const vfs = new NodeVfs();
  let provider;
  vfs.mount(
    "/conformance",
    (mount) =>
      (provider = createMemoryProvider({
        name: "conformance",
        prefix: mount.prefix,
        events: mount.events,
      })),
  );
  provider.put("/cascade.cjs", new TextEncoder().encode(CASCADE));
  const { start, release } = await hostOn(vfs);
  const host = createProcessHost({
    createNodeGuest: (cwd) => start(cwd, { sharedSync: true, keepalive: true, vfs, isTTY: false }),
  });
  const worker = await host.launchRoot({
    argv: ["node", "/conformance/cascade.cjs"],
    env: {},
    cwd: "/conformance",
  });
  const online = (async () => {
    const decoder = new TextDecoder();
    let text = "";
    for await (const bytes of worker.stdout) {
      text += decoder.decode(bytes, { stream: true });
      if (text.includes("tree-online")) return true;
    }
    return false;
  })();
  void worker.stderr.pipeTo(new WritableStream());
  const run = worker.exited.then((state) =>
    state.signal === "SIGKILL"
      ? "failed: Worker terminated"
      : state.error
        ? `failed: ${state.error.message}`
        : `exit ${state.code}`,
  );
  let timer;
  const started = await Promise.race([
    online,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  const beats = () =>
    [1, 2].map((depth) =>
      new TextDecoder().decode(provider.get(`/heartbeat-${depth}`) ?? new Uint8Array()),
    );
  for (let wait = 0; started && wait < 50 && beats().includes(""); wait++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  const beating = !beats().includes("");
  // Mounts come before a guest attaches: one now is refused, coded.
  let lateMount = "mounted";
  try {
    vfs.mount("/late", createMemoryProvider({ name: "late" }));
  } catch (error) {
    lateMount = error?.code;
  }
  await host.stopWorkers(0);
  const exit = await run;
  await new Promise((resolve) => setTimeout(resolve, 100));
  const stopped = beats();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const later = beats();

  // A module that cannot load fires `error` on the Worker and never answers `ctl.init`.
  let failed;
  try {
    await Promise.race([
      whenReady(
        start(
          "/",
          { sharedSync: true, keepalive: true, isTTY: false },
          new URL("missing-worker.js", workerURL).href,
        ),
      ),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
    failed = "created";
  } catch (error) {
    failed =
      error instanceof WorkerExitError
        ? `exit ${error.code}`
        : `failed: ${error?.message ?? error}`;
  }
  clearTimeout(timer);
  release();
  return { started, exit, beating, stopped, later, failed, lateMount };
}

// A throw while `node.js` evaluates, before `bootstrap()` attaches the wire (a builtin whose load
// throws), ends the launch instead of leaving it pending. The throw is injected where the bundle's
// last statement, `bootstrap()`, assigns `self.onmessage`, so every earlier module, the worker's own
// `error` listener included, has run.
export async function evaluationThrow({ imageVersion, timeoutMs = 20_000 }) {
  const { NodeVfs, createProcessHost, host: hostOn } = await browserNode(imageVersion);
  // A blob Worker is outside the image Service Worker's scope, so it imports the server's copy.
  const workerURL = new URL(`/host/image/${imageVersion}/host/browser-node/node.js`, location.href)
    .href;
  const module = (source) => URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const throwing = module(
    `Object.defineProperty(self, "onmessage", { configurable: true, set() { throw new Error("injected load failure"); } });`,
  );
  const url = module(`import ${JSON.stringify(throwing)};\nimport ${JSON.stringify(workerURL)};`);
  const vfs = new NodeVfs();
  const { start, release } = await hostOn(vfs);
  const host = createProcessHost({
    createNodeGuest: (cwd) =>
      start(cwd, { sharedSync: true, keepalive: true, vfs, isTTY: false }, url),
  });
  let timer;
  let settled;
  try {
    await Promise.race([
      host.launchRoot({ argv: ["node", "/missing.cjs"], env: {}, cwd: "/" }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("launchRoot did not settle")), timeoutMs);
      }),
    ]);
    settled = "launched";
  } catch (error) {
    settled = `${error?.name}: ${error?.message ?? error}`;
  }
  clearTimeout(timer);
  await host.stopWorkers(0);
  release();
  await vfs.dispose();
  URL.revokeObjectURL(url);
  URL.revokeObjectURL(throwing);
  return { settled };
}

// A backend write that never answers bounds a run's end (patch 0014): the fd flush at exit gives up
// after its deadline and the run settles with ERR_BROWSER_NODE_FD_FLUSH, reported on stderr.
export async function stuckFlush({ imageVersion, timeoutMs = 20_000 }) {
  const { NodeVfs, createMemoryProvider, host } = await browserNode(imageVersion);
  const vfs = new NodeVfs();
  vfs.mount("/conformance", (mount) => {
    const memory = createMemoryProvider({
      name: "conformance",
      prefix: mount.prefix,
      events: mount.events,
    });
    memory.put(
      "/stuck.cjs",
      new TextEncoder().encode(
        `const fs = require("fs"); fs.writeSync(fs.openSync("/conformance/out", "w"), "bytes"); process.exit(3);`,
      ),
    );
    // Creating the file (an empty write) answers; the flush of the bytes never does.
    return {
      ...memory,
      writeFile: (ctx, path, data, mode) =>
        data.length === 0 ? memory.writeFile(ctx, path, data, mode) : new Promise(() => {}),
    };
  });
  const { start, release } = await host(vfs);
  const worker = await whenReady(
    start("/conformance", { sharedSync: true, keepalive: true, vfs, isTTY: false }),
  );
  void worker.console.stdout.pipeTo(new WritableStream());
  let stderr = "";
  const decoder = new TextDecoder();
  const read = worker.console.stderr.pipeTo(
    new WritableStream({
      write: (bytes) => {
        stderr += decoder.decode(bytes, { stream: true });
      },
    }),
  );
  const started = Date.now();
  let timer;
  const settled = await Promise.race([
    worker
      .require("/conformance/stuck.cjs", { argv: ["node", "/conformance/stuck.cjs"], env: {} })
      .then(
        (code) => `returned ${code}`,
        (error) => `${error?.code ?? error?.name}: ${error?.message}`,
      ),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve("pending"), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  const elapsedMs = Date.now() - started;
  worker.terminate();
  release();
  await Promise.race([read.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 500))]);
  return { settled, elapsedMs, stderr };
}

// The host's ES-module redirect (patch 0017): `require("browser-node/loader").setRedirect(fn)` maps
// a file's path to a browser URL, and the ES loader imports that URL natively instead of reading
// the file. The files under /conformance/lowered are stubs that throw if they are ever evaluated
// from the filesystem; their redirected copies are under ./node-conformance/redirect.
export async function esmRedirect({ imageVersion, timeoutMs = 20_000 }) {
  const { NodeVfs, WorkerExitError, createMemoryProvider, host } = await browserNode(imageVersion);
  const base = new URL("/host/node-conformance/redirect/", location.href).href;
  const stub = "throw new Error('read from the filesystem instead of the redirect');\n";
  const files = {
    "/lowered/counter.mjs": stub,
    "/lowered/with-default.mjs": stub,
    "/lowered/plain.cjs": "module.exports = { cjs: true };\n",
    "/importer.mjs": [
      'import { inc, read, n } from "./lowered/counter.mjs";',
      'import value, { named, readCounter } from "./lowered/with-default.mjs";',
      `import direct from "${base}with-default.mjs";`,
      "inc();",
      "export const result = { n, read: read(), readCounter: readCounter(), value, named, direct };",
    ].join("\n"),
    "/redirect.cjs": `
const { setRedirect } = require("browser-node/loader");
const BASE = ${JSON.stringify(base)};
const calls = [];
setRedirect((path) => { calls.push(path); return path.startsWith("/conformance/lowered/") ? BASE + path.slice("/conformance/lowered/".length) : undefined; });
const out = {};
try { setRedirect(() => undefined); out.secondSet = "set"; } catch (error) { out.secondSet = error.code; }
try { require("browser-node/loader").setRedirect(5); } catch (error) { out.notAFunction = error.code; }
// A floating import is the program's only work: the pending load holds the process open.
import("./lowered/counter.mjs").then(async (counter) => {
  out.counterKeys = Object.keys(counter).sort();
  const withDefault = await import("/conformance/lowered/with-default.mjs");
  out.defaultKeys = Object.keys(withDefault).sort();
  out.defaultValues = [withDefault.default, withDefault.named];
  const native = await import(BASE + "counter.mjs");
  out.sameInstance = counter.inc === native.inc && withDefault.readCounter === native.read;
  native.inc();
  out.sharedState = [counter.read(), native.read(), withDefault.readCounter()];
  out.snapshot = [counter.n, native.n];
  const cjs = await import("./lowered/plain.cjs");
  out.cjsOneInstance = cjs.default === require("./lowered/plain.cjs");
  out.importer = (await import("./importer.mjs")).result;
  out.redirectCalls = calls.map((path) => path.replace("/conformance/", ""));
  process.stdout.write("RESULT " + JSON.stringify(out) + "\\n");
});
`,
  };
  const vfs = new NodeVfs();
  vfs.mount("/conformance", (mount) => {
    const memory = createMemoryProvider({
      name: "conformance",
      prefix: mount.prefix,
      events: mount.events,
    });
    for (const [path, source] of Object.entries(files))
      memory.put(path, new TextEncoder().encode(source));
    return memory;
  });
  const { start, release } = await host(vfs);
  const worker = await whenReady(
    start("/conformance", { sharedSync: true, keepalive: true, vfs, isTTY: false }),
  );
  const read = async (stream) => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const bytes of stream) text += decoder.decode(bytes, { stream: true });
    return text;
  };
  const stdout = read(worker.console.stdout);
  const stderr = read(worker.console.stderr);
  let timer;
  const exitCode = await Promise.race([
    worker
      .require("/conformance/redirect.cjs", {
        argv: ["node", "/conformance/redirect.cjs"],
        env: {},
      })
      .catch((error) =>
        error instanceof WorkerExitError ? error.code : `run failed: ${error?.message ?? error}`,
      ),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  worker.terminate();
  release();
  const settle = (text) =>
    Promise.race([text, new Promise((resolve) => setTimeout(() => resolve(""), 200))]);
  const out = await settle(stdout);
  const line = out.split("\n").find((text) => text.startsWith("RESULT "));
  return {
    exitCode,
    result: line === undefined ? undefined : JSON.parse(line.slice("RESULT ".length)),
    stderr: await settle(stderr),
  };
}

// A package linked into a writable tree from a read-only one, as the server module executor links
// the image's packages (patch 0018): module identity is the real path, so the redirect is offered
// the package's real path and every importer, through either link, shares one browser instance.
export async function linkedRedirect({ imageVersion, timeoutMs = 20_000 }) {
  const { NodeVfs, WorkerExitError, createMemoryProvider, host } = await browserNode(imageVersion);
  const base = new URL("/host/node-conformance/redirect/", location.href).href;
  const image = {
    "/node_modules/solid/package.json": JSON.stringify({
      name: "solid",
      type: "module",
      exports: "./index.js",
    }),
    "/node_modules/solid/index.js":
      "throw new Error('read from the filesystem instead of the redirect');\n",
  };
  const program = `
const fs = require("fs");
const { setRedirect } = require("browser-node/loader");
const BASE = ${JSON.stringify(base)};
const calls = [];
setRedirect((path) => { calls.push(path); return path.startsWith("/image/") ? BASE + "counter.mjs" : undefined; });
const out = {};
for (const app of ["/work/a", "/work/b"]) {
  fs.mkdirSync(app + "/node_modules", { recursive: true });
  fs.symlinkSync("/image/node_modules/solid", app + "/node_modules/solid", "junction");
  fs.writeFileSync(app + "/bundle.mjs", 'import { inc, read } from "solid"; export { inc, read };\\n');
}
out.realpath = fs.realpathSync("/work/a/node_modules/solid");
(async () => {
  const a = await import("/work/a/bundle.mjs");
  const b = await import("/work/b/bundle.mjs");
  const native = await import(BASE + "counter.mjs");
  a.inc();
  out.oneInstance = a.inc === b.inc && a.inc === native.inc;
  out.state = [a.read(), b.read(), native.read()];
  out.redirectCalls = [...new Set(calls)].sort();
  process.stdout.write("RESULT " + JSON.stringify(out) + "\\n");
})();
`;
  const vfs = new NodeVfs();
  vfs.mount(
    "/image",
    (mount) => {
      const memory = createMemoryProvider({
        name: "image",
        prefix: mount.prefix,
        events: mount.events,
      });
      for (const [path, source] of Object.entries(image))
        memory.put(path, new TextEncoder().encode(source));
      return memory;
    },
    { readOnly: true },
  );
  vfs.mount("/work", (mount) => {
    const memory = createMemoryProvider({
      name: "work",
      prefix: mount.prefix,
      events: mount.events,
    });
    memory.put("/main.cjs", new TextEncoder().encode(program));
    return memory;
  });
  const { start, release } = await host(vfs);
  const worker = await whenReady(
    start("/work", { sharedSync: true, keepalive: true, vfs, isTTY: false }),
  );
  const read = async (stream) => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const bytes of stream) text += decoder.decode(bytes, { stream: true });
    return text;
  };
  const stdout = read(worker.console.stdout);
  const stderr = read(worker.console.stderr);
  let timer;
  const exitCode = await Promise.race([
    worker
      .require("/work/main.cjs", { argv: ["node", "/work/main.cjs"], env: {} })
      .catch((error) =>
        error instanceof WorkerExitError ? error.code : `run failed: ${error?.message ?? error}`,
      ),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  worker.terminate();
  release();
  const settle = (text) =>
    Promise.race([text, new Promise((resolve) => setTimeout(() => resolve(""), 200))]);
  const out = await settle(stdout);
  const line = out.split("\n").find((text) => text.startsWith("RESULT "));
  return {
    exitCode,
    result: line === undefined ? undefined : JSON.parse(line.slice("RESULT ".length)),
    stderr: await settle(stderr),
  };
}

// The resolver's load set (Karst patch). A process records what resolving
// and loading read under `node_modules` and writes it at exit; the next process with the same
// install record answers from it without reaching the package files. A new install record keys a
// new set. A held location (served from the image, whose files may arrive later) is never recorded.
export async function loadSet({ imageVersion, timeoutMs = 20_000 }) {
  const { NodeVfs, WorkerExitError, createMemoryProvider, host } = await browserNode(imageVersion);
  const encode = (text) => new TextEncoder().encode(text);
  const record = (lockfile) =>
    JSON.stringify({
      schema: "karst.node-modules-install.v1",
      image: "i",
      held: ["node_modules/h"],
      lockfile,
    });
  const files = {
    "/node_modules/.karst-install.json": record("L1"),
    "/node_modules/a/package.json": JSON.stringify({ name: "a", main: "lib/index.js" }),
    "/node_modules/a/lib/index.js":
      "module.exports = 'a:' + require('./b') + ':' + require('h');\n",
    "/node_modules/a/lib/b.js": "module.exports = 'b1';\n",
    "/node_modules/h/index.js": "module.exports = 'h';\n",
  };
  const load = `process.stdout.write("RESULT " + JSON.stringify(require("a")) + "\\n");\n`;
  const install = `
const fs = require("fs");
const record = (lockfile) => JSON.stringify({ schema: "karst.node-modules-install.v1", image: "i", held: ["node_modules/h"], lockfile });
fs.writeFileSync("/proj/node_modules/.karst-install.json", record(null));
fs.writeFileSync("/proj/node_modules/a/lib/b.js", "module.exports = 'b2';\\n");
fs.writeFileSync("/proj/node_modules/.karst-install.json", record("L2"));
process.stdout.write("RESULT \\"installed\\"\\n");
`;
  const calls = [];
  const heldCalls = [];
  const vfs = new NodeVfs();
  vfs.mount("/proj", (mount) => {
    const memory = createMemoryProvider({
      name: "proj",
      prefix: mount.prefix,
      events: mount.events,
    });
    for (const [path, source] of Object.entries(files)) memory.put(path, encode(source));
    memory.put("/load.cjs", encode(load));
    memory.put("/install.cjs", encode(install));
    return new Proxy(memory, {
      get(target, key) {
        const value = target[key];
        if (typeof value !== "function") return value;
        return (...args) => {
          if (typeof args[1] === "string" && args[1].startsWith("/node_modules/a"))
            calls.push(`${String(key)} ${args[1]}`);
          if (typeof args[1] === "string" && args[1].startsWith("/node_modules/h"))
            heldCalls.push(`${String(key)} ${args[1]}`);
          return value.apply(target, args);
        };
      },
    });
  });
  const loadSet = {
    root: "/proj/node_modules",
    record: "/proj/node_modules/.karst-install.json",
    image: "i",
  };
  const { start, release } = await host(vfs);
  const run = async (script) => {
    calls.length = 0;
    heldCalls.length = 0;
    const worker = await whenReady(
      start("/proj", { sharedSync: true, keepalive: true, vfs, isTTY: false, loadSet }),
    );
    let text = "";
    const decoder = new TextDecoder();
    const stdout = (async () => {
      for await (const bytes of worker.console.stdout)
        text += decoder.decode(bytes, { stream: true });
    })();
    let timer;
    const exitCode = await Promise.race([
      worker
        .require(`/proj/${script}`, { argv: ["node", `/proj/${script}`], env: {} })
        .catch((error) =>
          error instanceof WorkerExitError ? error.code : `run failed: ${error?.message ?? error}`,
        ),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    worker.terminate();
    await Promise.race([stdout, new Promise((resolve) => setTimeout(resolve, 200))]);
    const line = text.split("\n").find((entry) => entry.startsWith("RESULT "));
    return {
      exitCode,
      result: line === undefined ? undefined : JSON.parse(line.slice("RESULT ".length)),
      packageCalls: calls.length,
      heldCalls: heldCalls.length,
    };
  };
  const runs = {
    recorded: await run("load.cjs"),
    replayed: await run("load.cjs"),
    installed: await run("install.cjs"),
    afterInstall: await run("load.cjs"),
    replayedAfterInstall: await run("load.cjs"),
  };
  release();
  return runs;
}

// Module hooks and the redirect (patch 0019). The redirect applies only while no hook is
// registered: once one is, every new file load goes through node-worker's resolve and load, so the
// hooks see a module's own imports, as in node. A module the redirect loaded before registration is
// reused — `resolve` runs for it, `load` does not — and after the last `deregister()` new loads are
// redirected again. The files under /conformance/lowered and /conformance/late say "filesystem";
// their redirected copies say "browser". A file URL with a query is never redirected (0020).
export async function hooksRedirect({ imageVersion, timeoutMs = 20_000 }) {
  const { NodeVfs, WorkerExitError, createMemoryProvider, host } = await browserNode(imageVersion);
  const base = new URL("/host/node-conformance/redirect/", location.href).href;
  const files = {
    "/lowered/origin.mjs": "export const origin = 'filesystem';\n",
    "/lowered/counter.mjs":
      "export const origin = 'filesystem'; export function read() { return 'filesystem counter'; }\n",
    "/lowered/with-default.mjs":
      "import { read } from './counter.mjs'; export default 'filesystem default'; export const readCounter = read;\n",
    "/lowered/replaced.mjs": "export default 'from the file';\n",
    "/late/origin.mjs": "export const origin = 'filesystem';\n",
    "/main.cjs": `
const { setRedirect } = require("browser-node/loader");
const { registerHooks } = require("module");
const BASE = ${JSON.stringify(base)};
setRedirect((path) => {
  const rest = path.startsWith("/conformance/lowered/") ? path.slice("/conformance/lowered/".length)
    : path.startsWith("/conformance/late/") ? path.slice("/conformance/late/".length) : undefined;
  return rest === undefined ? undefined : BASE + rest;
});
const seen = [];
const short = (u) => u && u.replace("file:///conformance/", "");
(async () => {
  const out = {};
  const early = await import("./lowered/origin.mjs");
  out.beforeHooks = early.origin;
  // A query makes a module of its own, which is never redirected (patch 0020).
  out.queried = (await import("./lowered/origin.mjs?q")).origin;
  const hooks = registerHooks({
    resolve(specifier, context, next) { const r = next(specifier, context); seen.push("resolve " + specifier + " from " + short(context.parentURL) + " -> " + short(r.url)); return r; },
    load(u, context, next) {
      seen.push("load " + short(u));
      if (u.endsWith("/replaced.mjs")) return { format: "module", source: "export default 'from the hook';", shortCircuit: true };
      return next(u, context);
    },
  });
  const again = await import("./lowered/origin.mjs");
  out.reused = [again.origin, again === early];
  const withDefault = await import("./lowered/with-default.mjs");
  out.withHooks = [withDefault.default, withDefault.readCounter()];
  out.replaced = (await import("./lowered/replaced.mjs")).default;
  out.seen = seen.splice(0);
  hooks.deregister();
  out.afterDeregister = (await import("./late/origin.mjs")).origin;
  out.seenAfter = seen;
  process.stdout.write("RESULT " + JSON.stringify(out) + "\\n");
})();
`,
  };
  const vfs = new NodeVfs();
  vfs.mount("/conformance", (mount) => {
    const memory = createMemoryProvider({
      name: "conformance",
      prefix: mount.prefix,
      events: mount.events,
    });
    for (const [path, source] of Object.entries(files))
      memory.put(path, new TextEncoder().encode(source));
    return memory;
  });
  const { start, release } = await host(vfs);
  const worker = await whenReady(
    start("/conformance", { sharedSync: true, keepalive: true, vfs, isTTY: false }),
  );
  const read = async (stream) => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const bytes of stream) text += decoder.decode(bytes, { stream: true });
    return text;
  };
  const stdout = read(worker.console.stdout);
  const stderr = read(worker.console.stderr);
  let timer;
  const exitCode = await Promise.race([
    worker
      .require("/conformance/main.cjs", { argv: ["node", "/conformance/main.cjs"], env: {} })
      .catch((error) =>
        error instanceof WorkerExitError ? error.code : `run failed: ${error?.message ?? error}`,
      ),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  worker.terminate();
  release();
  const settle = (text) =>
    Promise.race([text, new Promise((resolve) => setTimeout(() => resolve(""), 200))]);
  const out = await settle(stdout);
  const line = out.split("\n").find((text) => text.startsWith("RESULT "));
  return {
    exitCode,
    result: line === undefined ? undefined : JSON.parse(line.slice("RESULT ".length)),
    stderr: await settle(stderr),
  };
}

// The host's dynamic-import offsets: `require("browser-node/loader").setDynamicImportOffsets(fn)`
// names, for a file whose bytes the host lexed at build, where its dynamic imports' `import` keywords
// start, and the CommonJS loader renames those without lexing. `image` maps a file under
// /conformance/image/ to its source and `offsets` to what the host answers for it (a file not in
// `offsets` gets undefined). A renamed `import("node:path")` loads through node-worker; one left as
// written runs the browser's own `import()`, which cannot load `node:path`. So a host that names only
// some of a file's imports shows the loader used its offsets instead of lexing. The host is asked only
// for a source the `import(` pre-filter matches, and not while module hooks are registered, since a
// `load` hook may return other bytes for the path.
export async function dynamicImportOffsets({ imageVersion, image, offsets, timeoutMs = 20_000 }) {
  const { NodeVfs, WorkerExitError, createMemoryProvider, host } = await browserNode(imageVersion);
  const files = {
    ...Object.fromEntries(
      Object.entries(image).map(([name, source]) => [`/image/${name}`, source]),
    ),
    "/image/plain.cjs": "module.exports = 1;\n",
    "/workspace/replaced.cjs": 'module.exports = () => import("node:path");\n',
    "/main.cjs": `
const loader = require("browser-node/loader");
const { registerHooks } = require("module");
const offsets = ${JSON.stringify(offsets)};
const asked = [];
loader.setDynamicImportOffsets((path) => {
  asked.push(path.replace("/conformance/", ""));
  return path.startsWith("/conformance/image/") ? offsets[path.slice("/conformance/image/".length)] : undefined;
});
const out = {};
try { loader.setDynamicImportOffsets(() => []); out.secondSet = "set"; } catch (error) { out.secondSet = error.code; }
try { loader.setDynamicImportOffsets(5); } catch (error) { out.notAFunction = error.code; }
// A native import is not live work for the event loop; this holds the process until the end.
const hold = setInterval(() => {}, 1 << 30);
const via = (load) => load().then((ns) => ns.default === require("path") ? "node-worker" : "other", (error) => "browser " + error.name);
const loads = async (name) => {
  let exported;
  try { exported = require("./image/" + name); } catch (error) { return error.code; }
  return Promise.all([].concat(exported).map(via));
};
(async () => {
  out.image = {};
  for (const name of ${JSON.stringify(Object.keys(image))}) if (name !== "hooked.cjs") out.image[name] = await loads(name);
  out.replaced = await via(require("./workspace/replaced.cjs"));
  require("./image/plain.cjs");
  const hooks = registerHooks({ load(url, context, next) { return next(url, context); } });
  out.hooked = await loads("hooked.cjs");
  hooks.deregister();
  out.asked = asked;
  clearInterval(hold);
  process.stdout.write("RESULT " + JSON.stringify(out) + "\\n");
})();
`,
  };
  const vfs = new NodeVfs();
  vfs.mount("/conformance", (mount) => {
    const memory = createMemoryProvider({
      name: "conformance",
      prefix: mount.prefix,
      events: mount.events,
    });
    for (const [path, source] of Object.entries(files))
      memory.put(path, new TextEncoder().encode(source));
    return memory;
  });
  const { start, release } = await host(vfs);
  const worker = await whenReady(
    start("/conformance", { sharedSync: true, keepalive: true, vfs, isTTY: false }),
  );
  const read = async (stream) => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const bytes of stream) text += decoder.decode(bytes, { stream: true });
    return text;
  };
  const stdout = read(worker.console.stdout);
  const stderr = read(worker.console.stderr);
  let timer;
  const exitCode = await Promise.race([
    worker
      .require("/conformance/main.cjs", { argv: ["node", "/conformance/main.cjs"], env: {} })
      .catch((error) =>
        error instanceof WorkerExitError ? error.code : `run failed: ${error?.message ?? error}`,
      ),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  worker.terminate();
  release();
  const settle = (text) =>
    Promise.race([text, new Promise((resolve) => setTimeout(() => resolve(""), 200))]);
  const out = await settle(stdout);
  const line = out.split("\n").find((text) => text.startsWith("RESULT "));
  return {
    exitCode,
    result: line === undefined ? undefined : JSON.parse(line.slice("RESULT ".length)),
    stderr: await settle(stderr),
  };
}
