import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";

import type { FetchHandler, HttpEndpoints, HttpServeOptions, HttpServing } from "../index.js";

/** Stable refusal bodies the adapter answers itself, before or instead of the handler. */
const UPGRADE_REFUSED = JSON.stringify({
  ok: false,
  code: "http-upgrade-unsupported",
  fault: "user",
});
const TARGET_REFUSED = JSON.stringify({
  ok: false,
  code: "http-request-target-invalid",
  fault: "user",
});
const METHOD_REFUSED = JSON.stringify({
  ok: false,
  code: "http-method-unsupported",
  fault: "user",
});
const REQUEST_REFUSED = JSON.stringify({ ok: false, code: "http-request-invalid", fault: "user" });
/** Methods a fetch `Request` cannot carry (Fetch "forbidden methods"). */
const FORBIDDEN_METHODS = new Set(["CONNECT", "TRACE", "TRACK"]);
const HANDLER_FAILED = JSON.stringify({ ok: false, code: "http-handler-failed", fault: "system" });

/**
 * The request URL's origin: `http://<Host>`, or `http://localhost` when the header does not name
 * exactly one authority. The handler still sees the `Host` header itself and judges it.
 */
function originOf(host: string | undefined): string {
  if (host !== undefined) {
    try {
      const url = new URL(`http://${host}`);
      // A Host that is not exactly one authority (a path, query, fragment or userinfo in it) must
      // not move the request target; it keeps a fixed origin and the handler judges the header.
      if (
        url.pathname === "/" &&
        url.search === "" &&
        url.hash === "" &&
        url.username === "" &&
        url.password === ""
      )
        return url.origin;
    } catch {
      // Unparseable Host: fixed origin below.
    }
  }
  return "http://localhost";
}

/**
 * The unread request body as a web stream, attached to the message only on the first pull: a
 * handler that answers without reading leaves the message untouched, so Node discards the body
 * once the response ends and the connection stays reusable. Cancelling discards the rest.
 */
function incomingBody(incoming: IncomingMessage): ReadableStream<Uint8Array> {
  let detach: (() => void) | undefined;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        return new Promise<void>((resolve) => {
          const settle = (finish: () => void): void => {
            detach?.();
            detach = undefined;
            finish();
            resolve();
          };
          const onReadable = (): void => {
            const chunk = incoming.read() as Buffer | null;
            if (chunk !== null) {
              settle(() =>
                controller.enqueue(
                  new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
                ),
              );
            }
          };
          const onEnd = (): void => settle(() => controller.close());
          const onError = (error: Error): void => settle(() => controller.error(error));
          const onClose = (): void => {
            if (!incoming.complete)
              settle(() => controller.error(new Error("request body aborted")));
          };
          detach = () => {
            incoming.off("readable", onReadable);
            incoming.off("end", onEnd);
            incoming.off("error", onError);
            incoming.off("close", onClose);
          };
          incoming.on("readable", onReadable);
          incoming.once("end", onEnd);
          incoming.once("error", onError);
          incoming.once("close", onClose);
          if (incoming.readableEnded) onEnd();
          else if (incoming.destroyed) onClose();
          else onReadable();
        });
      },
      cancel() {
        detach?.();
        detach = undefined;
        // Discard the rest, as Node does for a body nobody read, so the connection stays usable.
        incoming.resume();
      },
    },
    { highWaterMark: 0 },
  );
}

type RequestRefusal = "target" | "method" | "request";

function requestOf(incoming: IncomingMessage, signal: AbortSignal): Request | RequestRefusal {
  const target = incoming.url ?? "";
  // Only origin-form targets name a resource on this server; absolute-form and `*` are refused.
  if (!target.startsWith("/")) return "target";
  if (FORBIDDEN_METHODS.has((incoming.method ?? "").toUpperCase())) return "method";
  const headers = new Headers();
  const raw = incoming.rawHeaders;
  for (let index = 0; index < raw.length; index += 2) headers.append(raw[index]!, raw[index + 1]!);
  const method = incoming.method ?? "GET";
  // HTTP/1.1 framing: a request has a body only when it declares one.
  const declared =
    incoming.headers["transfer-encoding"] !== undefined ||
    (incoming.headers["content-length"] !== undefined &&
      incoming.headers["content-length"] !== "0");
  const hasBody = declared && method !== "GET" && method !== "HEAD";
  // A GET or HEAD body has no meaning here; Node discards it once the response ends.
  let request: Request;
  try {
    request = new Request(`${originOf(incoming.headers.host)}${target}`, {
      method,
      headers,
      signal,
      ...(hasBody ? { body: incomingBody(incoming), duplex: "half" as const } : {}),
    });
  } catch {
    return "request";
  }
  return request;
}

function nodeHeaders(headers: Headers): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of headers) {
    if (name !== "set-cookie") out[name] = value;
  }
  const cookies = headers.getSetCookie();
  if (cookies.length > 0) out["set-cookie"] = cookies;
  return out;
}

function answer(outgoing: ServerResponse, status: number, body: string): void {
  outgoing.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-store",
  });
  outgoing.end(body);
}

/** Loses a race against any promise that has already settled. */
const UNSETTLED: unique symbol = Symbol("unsettled");
const unsettled = Promise.resolve<typeof UNSETTLED>(UNSETTLED);

/** Resolves once the response may take more bytes or is gone. */
function writable(outgoing: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      outgoing.off("drain", done);
      outgoing.off("close", done);
      resolve();
    };
    outgoing.once("drain", done);
    outgoing.once("close", done);
  });
}

async function writeResponse(response: Response, outgoing: ServerResponse): Promise<void> {
  // A network-error response is the handler's way to cut the exchange without a status line.
  if (response.type === "error") {
    outgoing.destroy();
    return;
  }
  outgoing.writeHead(
    response.status,
    response.statusText === "" ? undefined : response.statusText,
    nodeHeaders(response.headers),
  );
  if (response.body === null) {
    outgoing.end();
    return;
  }
  const reader = response.body.getReader();
  const onClose = (): void => {
    if (!outgoing.writableFinished) void reader.cancel().catch(() => undefined);
  };
  outgoing.once("close", onClose);
  // A body that errors while this writer waits for `drain` (a reader that stopped reading) still
  // cuts the response at once.
  reader.closed.catch(() => {
    outgoing.destroy();
  });
  // The status line belongs to the client as soon as the handler returned it: when the first body
  // bytes are not ready within this turn (a long-lived stream), the headers go out alone.
  const flush = setImmediate(() => {
    if (!outgoing.destroyed) outgoing.flushHeaders();
  });
  try {
    let part = await reader.read();
    clearImmediate(flush);
    while (!part.done) {
      if (outgoing.destroyed) return;
      const pending = reader.read();
      // A body whose end is already known (a complete answer) leaves in one write with its end.
      const peeked = await Promise.race([pending, unsettled]);
      if (peeked !== UNSETTLED && peeked.done) {
        outgoing.end(part.value);
        return;
      }
      if (!outgoing.write(part.value)) {
        await writable(outgoing);
        if (outgoing.destroyed) return;
      }
      part = peeked === UNSETTLED ? await pending : peeked;
    }
    outgoing.end();
  } catch {
    clearImmediate(flush);
    // The status line is already sent; a cut body is the only failure signal left.
    outgoing.destroy();
  } finally {
    outgoing.off("close", onClose);
  }
}

async function serveExchange(
  handler: FetchHandler,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  const disconnected = new AbortController();
  outgoing.once("close", () => {
    if (!outgoing.writableFinished) disconnected.abort();
  });
  const request = requestOf(incoming, disconnected.signal);
  if (request === "target") {
    answer(outgoing, 400, TARGET_REFUSED);
    return;
  }
  if (request === "method") {
    answer(outgoing, 501, METHOD_REFUSED);
    return;
  }
  if (request === "request") {
    answer(outgoing, 400, REQUEST_REFUSED);
    return;
  }
  let response: Response;
  try {
    const remoteAddress = incoming.socket.remoteAddress;
    response = await handler(request, remoteAddress === undefined ? {} : { remoteAddress });
  } catch {
    if (outgoing.headersSent || outgoing.destroyed) outgoing.destroy();
    else answer(outgoing, 500, HANDLER_FAILED);
    return;
  }
  if (outgoing.destroyed) {
    void response.body?.cancel().catch(() => undefined);
    return;
  }
  await writeResponse(response, outgoing);
}

function refuseUpgrade(socket: Duplex): void {
  socket.on("error", () => undefined);
  socket.end(
    "HTTP/1.1 501 Not Implemented\r\n" +
      "content-type: application/json; charset=utf-8\r\n" +
      `content-length: ${String(Buffer.byteLength(UPGRADE_REFUSED))}\r\n` +
      "cache-control: no-store\r\n" +
      "connection: close\r\n\r\n" +
      UPGRADE_REFUSED,
  );
}

function listen(
  server: Server,
  endpoint: { readonly host?: string; readonly port: number },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({
      ...(endpoint.host === undefined ? {} : { host: endpoint.host }),
      port: endpoint.port,
      exclusive: true,
    });
  });
}

function close(server: Server, drainMs: number | undefined): Promise<void> {
  if (!server.listening) return Promise.resolve();
  const closed = new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
  if (drainMs === undefined) {
    server.closeAllConnections();
    return closed;
  }
  // Idle keep-alives end now; an in-flight exchange (a live stream never ends on its own) gets
  // the drain window, then is cut.
  server.closeIdleConnections();
  const force = setTimeout(() => server.closeAllConnections(), drainMs);
  force.unref();
  return closed.finally(() => clearTimeout(force));
}

/**
 * HTTP endpoints on `node:http`. Request bodies stream to the handler unbuffered; response bodies
 * stream to the socket with backpressure; a client that disconnects aborts `request.signal` and
 * cancels the response body. An upgrade
 * request is refused with 501 `http-upgrade-unsupported`.
 */
export const nodeHttpEndpoints: HttpEndpoints = Object.freeze({
  async serve(
    endpoint: { readonly host?: string; readonly port: number },
    handler: FetchHandler,
    options: HttpServeOptions = {},
  ): Promise<HttpServing> {
    const server = createServer((incoming, outgoing) => {
      void serveExchange(handler, incoming, outgoing);
    });
    server.on("upgrade", (_incoming: IncomingMessage, socket: Duplex) => refuseUpgrade(socket));
    if (options.keepsProcessAlive === false) server.unref();
    await listen(server, endpoint);
    const address = server.address();
    if (address === null || typeof address === "string") {
      await close(server, undefined);
      throw new Error("HTTP endpoint did not bind a TCP address");
    }
    return Object.freeze({
      host: address.address,
      port: address.port,
      close: (closeOptions?: { readonly drainMs?: number }) => close(server, closeOptions?.drainMs),
    });
  },
  fetch: (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    fetch(input, init),
});
