import { contentType, fsRequestPath } from "./image-files.js";

/**
 * A Service Worker's half of the browser-node
 * filesystem route (`FS_ROUTE` in image-files.js), for any Service Worker whose scope holds it. The
 * page half is `publishImageToWorkers` or `publishFsRoute` (image-workers.js).
 *
 * `fsRouteResponse` answers a request for a route URL and returns undefined for any other URL, which
 * the Service Worker answers itself. `headers()` resolves to the header row every answer carries.
 */
export function fsRouteResponse(request, url, headers) {
  const file = fsRequestPath(url.pathname);
  return file === undefined ? undefined : respondFile(request, file, url.search, headers);
}

/**
 * A page that holds no image files (`publishFsRoute`) asks for the client id that names its route
 * with `fs-client` and a reply port. Returns whether `event` was that message.
 */
export function answerFsClient(event) {
  if (event.data?.type !== "fs-client" || !event.ports[0]) return false;
  event.ports[0].postMessage({ type: "ready", clientId: event.source.id });
  event.ports[0].close();
  return true;
}

/**
 * Raw form: the current bytes of `path` in the filesystem of page `clientId`, which that page reads for each
 * request. Nothing is cached here, so the next request after a write sees it, and nothing is held here
 * between requests, so the route keeps working after the browser stops the idle Service Worker.
 *
 * Module form: a module-form URL (`fsRequestPath`) is asked of the page as `module-read`, which the
 * page relays to the thread's Worker; its answer carries the status and content type. A request of
 * the `esm`, `cjs` or `error` kind that gets no module (an unknown or ended thread, the Worker's
 * coded error, no answer within 30 s while the Worker runs synchronously) is answered with a module
 * that throws that coded error (`failureModule`), so the import fails coded. It exports nothing: a
 * static import binding names from it fails to link first. A `json` request cannot take a module:
 * an unknown thread is 404 and an error 500, with the code in the body.
 */
async function respondFile(request, { clientId, path, thread, kind }, query, headers) {
  const row = new Headers(await headers());
  const page = request.method === "GET" ? await self.clients.get(clientId) : undefined;
  if (page?.type !== "window") return new Response(null, { status: 404, headers: row });
  const { port1, port2 } = new MessageChannel();
  const answer = await new Promise((resolve) => {
    const timer = setTimeout(
      () => resolve({ error: "the page did not answer within 30 s", timedOut: true }),
      30_000,
    );
    port1.onmessage = ({ data }) => {
      clearTimeout(timer);
      resolve(data);
    };
    page.postMessage(
      thread === undefined
        ? { type: "fs-read", path }
        : { type: "module-read", thread, kind, path, query },
      [port2],
    );
  });
  port1.close();
  if (answer.bytes instanceof Uint8Array) {
    row.set("content-type", answer.contentType ?? contentType(path));
    return new Response(answer.bytes, { status: answer.status ?? 200, headers: row });
  }
  if (thread !== undefined && kind !== "json") {
    row.set("content-type", "text/javascript; charset=utf-8");
    return new Response(failureModule(path, thread, answer), { status: 200, headers: row });
  }
  if (answer.missing === true) return new Response(null, { status: 404, headers: row });
  return new Response(`${path}: ${answer.error}`, { status: 500, headers: row });
}

/** A module that throws the coded error of a module request that got no module. */
function failureModule(path, thread, answer) {
  const [code, message] =
    answer.missing === true
      ? [
          "ERR_BROWSER_NODE_MODULE_THREAD",
          `${path}: this page has no module thread ${thread}; its Worker ended`,
        ]
      : answer.timedOut === true
        ? [
            "ERR_BROWSER_NODE_MODULE_TIMEOUT",
            `${path}: its Worker did not answer within 30 s; a Worker running synchronously that long cannot serve its modules`,
          ]
        : [
            typeof answer.code === "string" ? answer.code : "ERR_BROWSER_NODE_MODULE_ROUTE",
            `${path}: ${answer.error}`,
          ];
  return `const error = new Error(${JSON.stringify(message)});\nerror.code = ${JSON.stringify(code)};\nthrow error;\n`;
}
