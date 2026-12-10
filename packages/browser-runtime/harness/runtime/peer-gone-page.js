// Peer-gone detection in real Chrome. Chrome fires no MessagePort `close`
// event, so the browser runtime detects a vanished peer with counted port pairs instead; this page runs
// the real page broker (`runtime.js`), real browser boot and guest Workers from the thin
// image, with the browser runtime seams (`src/runtime/*`) bundled into `/t/seams.cjs`. The root process runs `/t/root.cjs`, which
// starts the peers, ends them, and prints one `RESULT` line. Its Workers are this page's module
// threads (`browser-node-host.js`).
import { browserNode } from "/host/browser-node-host.js";

/**
 * The platform fact the design depends on, without browser-node: a Worker posts a numbered stream on
 * a port, counting each post after `postMessage` returned, and is terminated mid-stream. Every
 * counted message must still arrive, in order. Also records whether the port fired `close`.
 */
export async function terminatedPosts({ runs = 6, settleMs = 3_000, startupDelayMs = 0 } = {}) {
  const source = `
  // Allow the regression to delay startup beyond the old 30 ms kill timer.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${startupDelayMs});
  onmessage = ({ data }) => {
    if (data.port) { self.port = data.port; self.counts = new Int32Array(data.counts); return; }
    for (let index = 0; ; index += 1) {
      self.port.postMessage({ index, payload: "x".repeat(64) });
      Atomics.store(self.counts, 0, index + 1);
      const until = performance.now() + 0.01;
      while (performance.now() < until) {}
    }
  };`;
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const results = [];
  try {
    for (let run = 0; run < runs; run += 1) {
      const worker = new Worker(url);
      const { port1, port2 } = new MessageChannel();
      const counts = new SharedArrayBuffer(4);
      let received = 0;
      let ordered = true;
      let closed = false;
      let started;
      const firstPost = new Promise((resolve) => {
        started = resolve;
      });
      port1.onmessage = ({ data }) => {
        if (data.index !== received) ordered = false;
        received += 1;
        if (received === 1) started();
      };
      port1.addEventListener("close", () => {
        closed = true;
      });
      worker.postMessage({ port: port2, counts }, [port2]);
      worker.postMessage({ go: true });
      let timer;
      try {
        // The observation is about termination mid-stream. Startup can exceed 30 ms under load.
        await Promise.race([
          firstPost,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("worker did not post within 10 s")), 10_000);
          }),
        ]);
        clearTimeout(timer);
        await new Promise((resolve) => setTimeout(resolve, 30));
        worker.terminate();
        // Chrome lets a busy Worker run for up to 2 s after `terminate()` before it is stopped.
        await new Promise((resolve) => setTimeout(resolve, settleMs));
        results.push({
          counted: Atomics.load(new Int32Array(counts), 0),
          received,
          ordered,
          closed,
        });
      } finally {
        clearTimeout(timer);
        worker.terminate();
        port1.close();
      }
    }
  } finally {
    URL.revokeObjectURL(url);
  }
  return results;
}

/** Runs the root process on a fresh browser runtime and returns its `RESULT` line, with the page's event log. */
export async function runPeers({ imageVersion, scripts, timeoutMs = 120_000 }) {
  const [{ NodeVfs, createMemoryProvider, createProcessHost, host }, { createRuntime }, boot] =
    await Promise.all([
      browserNode(imageVersion),
      import("/host/runtime.js"),
      fetch("/host/boot.js").then(async (response) => new Uint8Array(await response.arrayBuffer())),
    ]);
  const encoder = new TextEncoder();
  const vfs = new NodeVfs();
  const memory = (root, options = {}) => {
    let provider;
    vfs.mount(
      root,
      (mount) =>
        (provider = createMemoryProvider({
          name: root,
          prefix: mount.prefix,
          events: mount.events,
        })),
      options,
    );
    return provider;
  };
  // Boot imports `argv[1]` from `<moduleBase>browser/<path under /runtime>`: the test serves the one
  // entry at `/host/browser/peer-gone-entry.js`, which requires the script named by `argv[2]`.
  const runtimeRoot = memory("/runtime", { readOnly: true });
  runtimeRoot.put(
    "/browser/lowered.json",
    encoder.encode(
      JSON.stringify({
        modules: ["peer-gone-entry.js"],
        dynamicImports: {},
        esModules: ["peer-gone-entry.js"],
        staticImports: {},
        dynamicImportTargets: {},
        inPlace: [],
      }),
    ),
  );
  runtimeRoot.put(
    "/peer-gone-entry.js",
    encoder.encode("// served from /host/browser/peer-gone-entry.js\n"),
  );
  const layer = memory("/.browser-runtime", { readOnly: true });
  layer.put("/boot.cjs", boot);
  layer.put(
    "/boot.json",
    encoder.encode(
      JSON.stringify({
        moduleBase: new URL("/host/", location.href).href,
        fetchClasses: new URL("/host/fetch-classes.js", location.href).href,
        runtimeFetch: new URL("/host/fetch.js", location.href).href,
        runtimeProtocol: new URL("/host/protocol.js", location.href).href,
      }),
    ),
  );
  const scriptRoot = memory("/t", { readOnly: true });
  for (const [name, text] of Object.entries(scripts))
    scriptRoot.put(`/${name}`, encoder.encode(text));

  const events = [];
  const { start, release } = await host(vfs);
  const runtime = createRuntime({
    createProcessHost,
    createNodeGuest: (cwd) => start(cwd, { sharedSync: true, keepalive: true, vfs, isTTY: false }),
    bootPath: "/.browser-runtime/boot.cjs",
    vfs,
    onEvent: (event) => events.push(event),
    locks: { query: async () => ({ held: [] }) },
  });
  const root = await runtime.launchRoot({
    argv: ["node", "/runtime/peer-gone-entry.js", "/t/root.cjs"],
    cwd: "/",
  });
  let stdout = "";
  let stderr = "";
  void (async () => {
    const decoder = new TextDecoder();
    for await (const bytes of root.stderr) stderr += decoder.decode(bytes, { stream: true });
  })().catch(() => {});
  const resultLine = (async () => {
    const decoder = new TextDecoder();
    const reader = root.stdout.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return { failed: "The root process ended without a RESULT line" };
      stdout += decoder.decode(value, { stream: true });
      const line = stdout
        .split("\n")
        .slice(0, -1)
        .find((entry) => entry.startsWith("RESULT "));
      if (line !== undefined) return JSON.parse(line.slice("RESULT ".length));
    }
  })();
  let timer;
  const result = await Promise.race([
    resultLine,
    root.exited.then((exit) => ({
      failed: `The root process exited first: ${JSON.stringify(exit)}`,
    })),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ failed: `no RESULT within ${timeoutMs} ms` }), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  await runtime.stop(0);
  release();
  const output = events
    .filter((event) => event.type === "output")
    .map((event) => `[${event.pid}:${event.workerId ?? "-"}] ${event.text}`);
  return {
    result,
    stdout: stdout.slice(-4_096),
    stderr: stderr.slice(-8_192),
    output: output.join("").slice(-8_192),
  };
}
