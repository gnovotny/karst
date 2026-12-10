// browser-node's native loader on the real image.
// The page sets up the browser runtime as the supervisor does, without the service process: the image under
// `/runtime`, boot under `/.browser-runtime` beside the image's starter modules at
// `late-starter/node_modules`, an in-memory `/workspace` holding the test's files,
// and every process a module thread of the image Service Worker. `run` launches one program,
// returns its exit and output, and each Worker's module counts (`moduleStats`), then stops the runtime.
import { IMAGE_WORKER_SCOPE } from "/host/image-files.js";
import { createModuleThread, publishImageToWorkers } from "/host/image-workers.js";
import { fetchRuntimeImage, runtimeImageBase } from "/host/runtime-image.js";
import { createRuntime } from "/host/runtime.js";

const LAYER_ROOT = "/.browser-runtime";
const BROWSER_NODE_ROOT = "host/browser-node/";
const STARTER_MODULES = "starter/node_modules/";
const encoder = new TextEncoder();

async function fetchBytes(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${String(url)} HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Runs `entry` with `files` (`/workspace` paths and texts, or `{ base64 }` for bytes) written
 * first and `env` added to its environment; resolves once it exited.
 */
export async function run({ imageVersion, files, entry, env = {}, timeoutMs = 120_000 }) {
  const imageBase = "/host/image/";
  const moduleBase = `${IMAGE_WORKER_SCOPE}${imageVersion}/`;
  const [browserNode, image, boot] = await Promise.all([
    import(new URL(`${BROWSER_NODE_ROOT}index.js`, runtimeImageBase(imageVersion, imageBase)).href),
    fetchRuntimeImage(imageVersion, imageBase),
    fetchBytes("/host/boot.js"),
  ]);
  const { NodeGuest, NodeVfs, createMemoryProvider, createProcessHost, moduleStats } = browserNode;
  const vfs = new NodeVfs();
  const { fsBase } = await publishImageToWorkers(image, imageBase, vfs);
  const memory = (root, opts) => {
    let provider;
    vfs.mount(
      root,
      (mount) =>
        (provider = createMemoryProvider({
          name: root,
          prefix: mount.prefix,
          events: mount.events,
        })),
      opts,
    );
    return provider;
  };
  const runtimeTree = memory("/runtime", { readOnly: true });
  const workspace = memory("/workspace");
  const layer = memory(LAYER_ROOT, { readOnly: true });
  const lateStarter = memory(`${LAYER_ROOT}/late-starter/node_modules`, { readOnly: true });
  runtimeTree.put("/boot.json", image.bootBytes);
  for (const [path, bytes] of image.files) {
    if (!path.startsWith("host/")) runtimeTree.put(`/${path}`, bytes);
    if (path.startsWith(STARTER_MODULES))
      lateStarter.put(`/${path.slice(STARTER_MODULES.length)}`, bytes);
  }
  for (const [path, value] of Object.entries(files))
    workspace.put(
      path.slice("/workspace".length),
      typeof value === "string"
        ? encoder.encode(value)
        : Uint8Array.from(atob(value.base64), (char) => char.charCodeAt(0)),
    );
  layer.put("/boot.cjs", boot);
  layer.put(
    "/boot.json",
    encoder.encode(
      JSON.stringify({
        moduleBase,
        imageVersion: image.version,
        fetchClasses: new URL("/host/fetch-classes.js", location.href).href,
        runtimeFetch: new URL("/host/fetch.js", location.href).href,
        runtimeProtocol: new URL("/host/protocol.js", location.href).href,
      }),
    ),
  );

  const workerUrl = new URL(`${moduleBase}${BROWSER_NODE_ROOT}node.js`, location.href).href;
  const events = [];
  const runtime = createRuntime({
    createProcessHost,
    createNodeGuest: (cwd) =>
      createModuleThread(
        fsBase,
        (moduleRoute) =>
          new NodeGuest(workerUrl, cwd, {
            sharedSync: true,
            keepalive: true,
            vfs,
            isTTY: false,
            moduleRoute,
          }),
      ),
    bootPath: `${LAYER_ROOT}/boot.cjs`,
    vfs,
    closeStores: async () => {},
    onEvent: (event) => {
      if (event.type === "process-launch" || event.type === "process-exit") events.push(event.type);
    },
  });
  const statsBefore = moduleStats().length;
  let timer;
  try {
    const child = await runtime.launchRoot({
      argv: ["node", entry],
      env: { HOME: "/workspace", TMPDIR: "/tmp", ...env },
      cwd: "/workspace",
    });
    await child.stdin.close();
    const text = (stream) => new Response(stream).text();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${entry} did not exit within ${timeoutMs} ms`)),
        timeoutMs,
      );
    });
    const [stdout, stderr, exit] = await Promise.race([
      Promise.all([text(child.stdout), text(child.stderr), child.exited]),
      timeout,
    ]);
    return {
      exit: {
        code: exit.code ?? null,
        signal: exit.signal ?? null,
        error: exit.error === undefined ? null : `${exit.error.code}: ${exit.error.message}`,
      },
      stdout,
      stderr,
      stats: moduleStats()
        .slice(statsBefore)
        .map((row) => ({ ...row })),
      events,
    };
  } finally {
    clearTimeout(timer);
    await runtime.stop();
  }
}
