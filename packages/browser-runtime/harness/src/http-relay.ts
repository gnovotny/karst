// The HTTP relay's handler (`src/http-relay-handler.js`, karstbox's `/relay`) as a route of the local origins
// (`startOrigins` `routes.sandbox`), so the dogfood launcher and the guest relay journey run the real
// handler on the page's own origin, as the Worker serves it.
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { handleRelay } from "../../src/http-relay-handler.js";
import type { RouteHandler } from "../../src/origins.js";

/** The relay's path on the page's origin, the page configuration's `network.http`. */
export const HTTP_RELAY_PATH = "/relay";

/**
 * Serves `POST /relay` with `handleRelay`, whose `upstream` reaches the hosts (Node's `fetch` unless a
 * test injects one). A client that goes away aborts the request and cancels the streamed answer.
 */
export function httpRelayRoute(
  upstream: (request: Request) => Promise<Response> = fetch,
): RouteHandler {
  return async (request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    if (url.pathname !== HTTP_RELAY_PATH) return false;
    const controller = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) controller.abort();
    });
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (name === "origin" || name.startsWith("x-karst-relay-")) headers.set(name, String(value));
    }
    const method = request.method ?? "GET";
    const answer = await handleRelay(
      new Request(url, {
        method,
        headers,
        signal: controller.signal,
        ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
      }),
      {},
      upstream,
    );
    const outer = new Headers(answer.headers);
    // Node's `fetch` hands the body over decoded, where a Worker passes the coded bytes through.
    outer.delete("content-encoding");
    response.writeHead(answer.status, Object.fromEntries(outer));
    if (answer.body === null) {
      response.end();
      return true;
    }
    await pipeline(Readable.fromWeb(answer.body as never), response).catch(() => {});
    return true;
  };
}
