// Serve one host route (`(req, res) => Promise<void>`) on the native HTTP endpoints, as the host
// serves its own routes.
import type { HttpServing } from "@karst/os";
import { nodeHttpEndpoints } from "@karst/os/node";

import { serveHostExchange, type HostRequest, type HostResponse } from "../../src/http-exchange.js";

export function serveHostRoute(
  route: (req: HostRequest, res: HostResponse) => Promise<void>,
  fail: (res: HostResponse, error: unknown) => void,
): Promise<HttpServing> {
  return nodeHttpEndpoints.serve({ host: "127.0.0.1", port: 0 }, (request) => serveHostExchange(request, route, fail));
}

/** The harnesses' crash answer: a handler throw becomes a visible 500, never an empty 200. */
export function crashAnswer(res: HostResponse, error: unknown): void {
  if (res.committed) {
    res.close();
    return;
  }
  res.respond(500, { "content-type": "application/json" }, JSON.stringify({ crash: String(error) }));
}

/** A handler throw becomes an empty 500. */
export function emptyFailure(res: HostResponse): void {
  if (res.committed) res.close();
  else res.respond(500);
}
