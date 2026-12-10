// A guest process on the browser runtime with a guest network relay. This page runs the
// real page broker (`runtime.js`), real browser boot and guest Workers from the browser image,
// each Worker given the relay (browser-node's `net`) and the image's own epoxy (`epoxyBase`), as the
// browser runtime supervisor does, and started as one of this page's module threads
// (`browser-node-host.js`). The root process runs one script and prints one `RESULT` line.
import { browserNode } from "/host/browser-node-host.js";

/**
 * Runs `script` as the root process on a fresh browser runtime with browser-node's `net`
 * (`NodeNetInit`: `wispUrl`, `httpUrl`, `wispHosts`); `net` undefined runs without a relay.
 */
export async function runWithRelay({ imageVersion, epoxyBase, net, script, timeoutMs = 120_000 }) {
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
  // entry at `/host/browser/relay-entry.js`, which requires the script named by `argv[2]`.
  const runtimeRoot = memory("/runtime", { readOnly: true });
  runtimeRoot.put(
    "/browser/lowered.json",
    encoder.encode(
      JSON.stringify({
        modules: ["relay-entry.js"],
        dynamicImports: {},
        esModules: ["relay-entry.js"],
        staticImports: {},
        dynamicImportTargets: {},
        inPlace: [],
      }),
    ),
  );
  runtimeRoot.put(
    "/relay-entry.js",
    encoder.encode("// served from /host/browser/relay-entry.js\n"),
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
  memory("/t", { readOnly: true }).put("/root.cjs", encoder.encode(script));

  const events = [];
  const { start, release } = await host(vfs);
  const runtime = createRuntime({
    createProcessHost,
    createNodeGuest: (cwd) =>
      start(cwd, {
        sharedSync: true,
        keepalive: true,
        vfs,
        isTTY: false,
        epoxyBase: new URL(epoxyBase, location.href).href,
        ...(net === undefined ? {} : { net }),
      }),
    bootPath: "/.browser-runtime/boot.cjs",
    vfs,
    relay: net !== undefined,
    onEvent: (event) => events.push(event),
    locks: { query: async () => ({ held: [] }) },
  });
  const root = await runtime.launchRoot({
    argv: ["node", "/runtime/relay-entry.js", "/t/root.cjs"],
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
  return { result, stderr: stderr.slice(-8_192), output: output.join("").slice(-8_192) };
}
