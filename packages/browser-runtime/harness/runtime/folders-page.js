// One runtime process on the browser runtime's storage-backed folders, as the
// browser runtime supervisor mounts them (`folders.js`): real OPFS, the folder Worker, and synchronous
// `fs` over shared memory. Each call opens the folders, runs `name` from the memory mount
// `/conformance` (which holds `scripts`), and closes the folders, as a runtime start and stop do.
// `workerUrl` replaces the folder Worker (the quota case). The guest Worker is one of this
// page's module threads (`browser-node-host.js`).
import { browserNode, whenReady } from "/host/browser-node-host.js";

export async function runFolderScript({
  imageVersion,
  scripts,
  name,
  workerUrl,
  timeoutMs = 60_000,
}) {
  const { NodeVfs, WorkerExitError, createMemoryProvider, fsError, host } =
    await browserNode(imageVersion);
  const { mountFolders, startFolders } = await import("/host/folders.js");
  const diagnostics = [];
  const folders = await startFolders({
    fsError,
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    ...(workerUrl === undefined ? {} : { workerUrl: new URL(workerUrl, location.href).href }),
  });
  let worker;
  let release;
  try {
    const vfs = new NodeVfs();
    const memory = (root) => {
      let provider;
      vfs.mount(
        root,
        (mount) =>
          (provider = createMemoryProvider({
            name: root,
            prefix: mount.prefix,
            events: mount.events,
          })),
      );
      return provider;
    };
    const code = memory("/conformance");
    for (const [file, source] of Object.entries(scripts))
      code.put(`/${file}`, new TextEncoder().encode(source));
    mountFolders(vfs, folders, [
      ["/workspace", memory("/workspace")],
      ["/home/karstbox", memory("/home/karstbox")],
    ]);
    const route = await host(vfs);
    release = route.release;
    worker = await whenReady(
      route.start("/conformance", { sharedSync: true, keepalive: true, vfs, isTTY: false }),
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
        .require(`/conformance/${name}`, { argv: ["node", `/conformance/${name}`], env: {} })
        .catch((error) =>
          error instanceof WorkerExitError ? error.code : `run failed: ${error?.message ?? error}`,
        ),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    worker.terminate();
    const settle = (text) =>
      Promise.race([text, new Promise((resolve) => setTimeout(() => resolve(""), 200))]);
    return { exitCode, stdout: await settle(stdout), stderr: await settle(stderr), diagnostics };
  } finally {
    worker?.terminate();
    release?.();
    await folders.close();
  }
}

/** The `karst/` Web Locks held now; none may survive a closed run. */
export async function heldLocks() {
  const { held = [] } = await navigator.locks.query();
  return held.map((lock) => lock.name).filter((name) => name.startsWith("karst/"));
}
