// The Node-semantics fetch classes (`web/fetch-classes.js`) in the browser.
// `runConformance` runs `fetch-conformance/fetch-classes.cjs` in browser-node after installing
// the classes as browser boot does; `transportRoundTrip` sends a request through the runtime HTTP framing
// in this browser realm, where the native classes would drop the guarded headers. The Worker is one
// of this page's module threads (`browser-node-host.js`).
import { browserNode, whenReady } from "/host/browser-node-host.js";
import { Request, Response } from "/host/fetch-classes.js";
import { createLinkCounts, requestOverPort, serveOverPort } from "/host/protocol.js";

/** browser boot's install: a native import of `classesUrl`, holding the loop until it settles. */
const RUN = (classesUrl) => `const hold = setInterval(() => {}, 1 << 30);
import(${JSON.stringify(classesUrl)}).then((module) => {
  module.installFetchClasses();
  require("./fetch-classes.cjs");
}).finally(() => clearInterval(hold));`;

export async function runConformance({ imageVersion, source, install = true, timeoutMs = 20_000 }) {
  const { NodeVfs, WorkerExitError, createMemoryProvider, host } = await browserNode(imageVersion);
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
  const encoder = new TextEncoder();
  provider.put("/fetch-classes.cjs", encoder.encode(source));
  provider.put(
    "/run.cjs",
    encoder.encode(
      install
        ? RUN(new URL("/host/fetch-classes.js", location.href).href)
        : `require("./fetch-classes.cjs");`,
    ),
  );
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
      .require("/conformance/run.cjs", { argv: ["node", "/conformance/run.cjs"], env: {} })
      .then(
        () => 0,
        (error) =>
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
  return { exitCode, stdout: await settle(stdout), stderr: await settle(stderr) };
}

const GUARDED = [
  ["cookie", "session=keep; theme=dark"],
  ["host", "127.0.0.1:4003"],
  ["origin", "http://127.0.0.1:4003"],
  ["referer", "http://127.0.0.1:4003/page"],
];

/**
 * One exchange over a MessageChannel. The handler rebuilds the request as
 * `projectBrowserHttpHandler` does and answers with two Set-Cookie headers, one appended after
 * construction as the gateway's reload marker is.
 */
export async function transportRoundTrip() {
  const { port1, port2 } = new MessageChannel();
  const counts = createLinkCounts();
  // Both ends live in this page for the whole exchange: neither peer goes away.
  const caller = { port: port1, counts, watch: () => () => {} };
  const server = { port: port2, counts, watch: () => () => {} };
  const seen = {};
  const pick = (headers) => Object.fromEntries(GUARDED.map(([name]) => [name, headers.get(name)]));
  const served = serveOverPort(server, async (incoming) => {
    seen.incoming = pick(incoming.headers);
    const body = new Uint8Array(await incoming.arrayBuffer());
    const rebuilt = new Request(`http://app.test:3000${new URL(incoming.url).pathname}`, {
      method: incoming.method,
      headers: incoming.headers,
      signal: incoming.signal,
      body,
    });
    seen.rebuilt = pick(rebuilt.headers);
    seen.cloned = pick(rebuilt.clone().headers);
    const response = new Response(await rebuilt.text(), {
      headers: [
        ["set-cookie", "a=1; HttpOnly"],
        ["x-kind", "test"],
      ],
    });
    response.headers.append("set-cookie", "host-reload-3000=r1; Path=/");
    return response;
  });
  const response = await requestOverPort(
    caller,
    new Request("http://127.0.0.1:4100/api", {
      method: "POST",
      headers: GUARDED,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("streamed body"));
          controller.close();
        },
      }),
      duplex: "half",
    }),
  );
  const result = {
    ...seen,
    setCookie: response.headers.getSetCookie(),
    list: [...response.headers],
    body: await response.text(),
  };
  await served;
  // The browser's own classes, for contrast: the same headers are dropped.
  const native = {
    request: new globalThis.Request("http://127.0.0.1:4100/", { headers: GUARDED }).headers.get(
      "cookie",
    ),
    response: new globalThis.Response("x", {
      headers: [["set-cookie", "a=1"]],
    }).headers.getSetCookie(),
  };
  return { ...result, native };
}
