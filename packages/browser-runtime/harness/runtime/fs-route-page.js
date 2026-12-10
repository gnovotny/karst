// Raw filesystem route: a page with a browser-node filesystem (`NodeVfs`, bundled
// by the test to `/host/fs-route-vfs.js`) published to the image Service Worker, and one module Worker
// under its scope that imports or fetches the filesystem's files by URL. `open` sets
// `globalThis.fsRoute` for the test's later steps.
//
// Module form: `openThreads` instead runs browser-node from the image's host tree on its own `NodeVfs`,
// and starts NodeGuests as the page's module threads (`createModuleThread`), whose module requests
// the image Service Worker relays to them and their native loader answers. It sets
// `globalThis.fsThreads`.

/** A module Worker under the image Service Worker's scope that imports or fetches the URL each message names. */
function routeWorker(imageVersion) {
  const worker = new Worker(`/host/image-v/${imageVersion}/host/fs-route-worker.js`, {
    type: "module",
  });
  let queue = Promise.resolve();
  /** One request at a time: the Worker answers each message with one message. */
  return (message) => {
    const answer = queue.then(
      () =>
        new Promise((resolve) => {
          worker.onmessage = ({ data }) => resolve(data);
          worker.onerror = (event) =>
            resolve({ ok: false, error: `worker error: ${event.message}` });
          worker.postMessage(message);
        }),
    );
    queue = answer;
    return answer;
  };
}

const encodePath = (path) => path.slice(1).split("/").map(encodeURIComponent).join("/");

async function writeFiles(vfs, files) {
  for (const [path, text] of Object.entries(files)) {
    await vfs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    await vfs.writeFile(path, text);
  }
}

export async function open({ imageVersion }) {
  const [{ NodeVfs, createMemoryProvider }, { publishImageToWorkers }] = await Promise.all([
    import("/host/fs-route-vfs.js"),
    import("/host/image-workers.js"),
  ]);
  const vfs = new NodeVfs();
  vfs.mount("/workspace", (mount) =>
    createMemoryProvider({ name: "/workspace", prefix: mount.prefix, events: mount.events }),
  );
  // The image's files are not used: the Worker loads its script from the image's host tree.
  const { fsBase } = await publishImageToWorkers(
    { version: imageVersion, files: new Map() },
    "/host/image/",
    vfs,
  );
  const ask = routeWorker(imageVersion);
  const url = (path, search = "") =>
    new URL(`${fsBase}${encodePath(path)}${search}`, location.href).href;
  globalThis.fsRoute = {
    fsBase,
    url,
    write: (files) => writeFiles(vfs, files),
    import: (path, search) => ask({ import: url(path, search) }),
    fetch: (path, search) => ask({ fetch: url(path, search) }),
  };
  return fsBase;
}

/** `imageFiles`: the image's ready files this page serves, text by image path (the builtin shims). */
export async function openThreads({ imageVersion, imageFiles }) {
  const base = new URL(`/host/image/${imageVersion}/host/browser-node/`, location.href);
  const [
    { NodeGuest, NodeVfs, createMemoryProvider },
    { createModuleThread, publishImageToWorkers },
  ] = await Promise.all([import(new URL("index.js", base).href), import("/host/image-workers.js")]);
  const vfs = new NodeVfs();
  vfs.mount("/workspace", (mount) =>
    createMemoryProvider({ name: "/workspace", prefix: mount.prefix, events: mount.events }),
  );
  const encoder = new TextEncoder();
  const files = new Map(
    Object.entries(imageFiles).map(([path, text]) => [path, encoder.encode(text)]),
  );
  const { fsBase } = await publishImageToWorkers(
    { version: imageVersion, files },
    "/host/image/",
    vfs,
  );
  const workerUrl = new URL(
    `/host/image-v/${imageVersion}/host/browser-node/node.js`,
    location.href,
  ).href;
  const ask = routeWorker(imageVersion);
  /** Running module threads by the test's name: the NodeGuest and the route it was given. */
  const threads = new Map();
  const url = (thread, kind, path, search = "") =>
    new URL(
      `${fsBase}${encodeURIComponent(thread)}/${kind}/${encodePath(path)}${search}`,
      location.href,
    ).href;
  const moduleUrl = (name, kind, path, search) =>
    url(threads.get(name).route.thread, kind, path, search);
  globalThis.fsThreads = {
    fsBase,
    write: (files) => writeFiles(vfs, files),
    /**
     * Starts a module thread and, when given, runs ES module `program` in it, written at
     * `/workspace/<name>-main.mjs`, and waits for it to return; with `detach`, does not wait.
     */
    async start(name, program, detach = false) {
      let route;
      const worker = createModuleThread(fsBase, (moduleRoute) => {
        route = moduleRoute;
        return new NodeGuest(workerUrl, "/workspace", {
          sharedSync: true,
          keepalive: true,
          vfs,
          isTTY: false,
          moduleRoute,
        });
      });
      threads.set(name, { worker, route });
      await worker.ready;
      if (program !== undefined) {
        const path = `/workspace/${name}-main.mjs`;
        await writeFiles(vfs, { [path]: program });
        const run = worker.import(path, { argv: ["node", path], env: {} });
        if (detach) {
          run.catch(() => {});
          return route;
        }
        const code = await run;
        if (code !== 0) throw new Error(`thread ${name} program exited ${code}`);
      }
      return route;
    },
    import: (name, kind, path, search) => ask({ import: moduleUrl(name, kind, path, search) }),
    fetch: (name, kind, path, search) => ask({ fetch: moduleUrl(name, kind, path, search) }),
    fetchThread: (thread, kind, path, search) => ask({ fetch: url(thread, kind, path, search) }),
    fetchRaw: (path) => ask({ fetch: new URL(`${fsBase}${encodePath(path)}`, location.href).href }),
    /**
     * Requests a module of a thread whose detached program is busy (so the request stays
     * pending), ends the thread's Worker `afterMs` later, and reports the request's answer and its
     * duration.
     */
    async endWhilePending(name, kind, path, afterMs) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      const started = performance.now();
      const answer = ask({ fetch: moduleUrl(name, kind, path) });
      await new Promise((resolve) => setTimeout(resolve, afterMs));
      threads.get(name).worker.terminate();
      const result = await answer;
      return { ...result, ms: Math.round(performance.now() - started) };
    },
  };
  return fsBase;
}
