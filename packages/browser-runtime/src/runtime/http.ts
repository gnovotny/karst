// The browser runtime's HttpEndpoints. Servings live in the page's HTTP
// registry: `serve` registers host:port through the broker, and each request arrives as an `http`
// event carrying its own counted port pair, answered with `serveOverPort`. `fetch` reaches only servings
// of this runtime through `http.connect`; there is no ambient network and no fallback to the
// Worker's global fetch.
import type { FetchHandler, HttpEndpoints, HttpServeOptions, HttpServing } from "@karst/os";
import type { SharedByteChannelHold } from "@karst/os/shared-channel";

import { Request } from "../../web/fetch-classes.js";
import {
  ACCEPTOR_SIDE,
  postCounted,
  requestOverPort,
  serveOverPort,
  type BrokerEvent,
  type HttpServerMessage,
  type Link,
} from "../../web/protocol.js";
import { broker as processBroker, watchPeer, type Broker } from "./broker.js";
import { hold as loopHold } from "./hold.js";

type HttpEvent = Extract<BrokerEvent, { t: "http" }>;

function errnoError(message: string, code: string): Error & { readonly code: string } {
  return Object.assign(new Error(message), { code });
}

/** A network failure as native `fetch` reports one: `TypeError("fetch failed")` with the coded cause. */
function fetchFailed(cause: unknown): TypeError {
  return new TypeError("fetch failed", { cause });
}

function refuse(event: HttpEvent, message: string): void {
  postCounted(event.port, event.counts, ACCEPTOR_SIDE, {
    t: "error",
    code: "ECONNREFUSED",
    message,
  } satisfies HttpServerMessage);
  event.port.close();
}

/** One end of an exchange: its port and counters, gone when the page reports `peer` ended. */
function linkOf(
  broker: Broker,
  end: { readonly port: MessagePort; readonly counts: SharedArrayBuffer; readonly peer: number },
): Link {
  return {
    port: end.port,
    counts: end.counts,
    watch: (onGone) => watchPeer(broker, end.peer, onGone),
  };
}

export interface HttpEndpointsOptions {
  /** The process's broker; read lazily, because boot freezes it after module evaluation. */
  readonly broker?: () => Broker;
  readonly hold?: SharedByteChannelHold;
}

/**
 * `serve` registers host:port with the page (`EADDRINUSE` when live; an absent host is
 * `127.0.0.1`, the runtime's one interface). Each request records its peer: `in-runtime` for a
 * process of this runtime, `preview` for the page's Service Worker forwarder. A serving holds the
 * event loop unless `keepsProcessAlive` is false; each in-flight exchange holds it too. `close()`
 * withdraws the registration, then cuts in-flight exchanges (after `drainMs`, when given).
 *
 * `fetch` accepts only `http://host:port` URLs served in this runtime; anything else rejects as
 * native fetch does for a refused connection (`TypeError` with an `ECONNREFUSED` cause). Redirects
 * are returned, not followed.
 */
export function createHttpEndpoints(options: HttpEndpointsOptions = {}): HttpEndpoints {
  const brokerOf = options.broker ?? processBroker;
  const hold = options.hold ?? loopHold;
  const routing = new Map<Broker, Map<number, (event: HttpEvent) => void>>();

  /** One `http` subscription per broker. A request for no open serving is refused. */
  const routes = (broker: Broker): Map<number, (event: HttpEvent) => void> => {
    let byServer = routing.get(broker);
    if (byServer === undefined) {
      const created = new Map<number, (event: HttpEvent) => void>();
      routing.set(broker, (byServer = created));
      broker.on("http", (event) => {
        const route = created.get(event.serverId);
        if (route === undefined) refuse(event, `server ${String(event.serverId)} is not serving`);
        else route(event);
      });
    }
    return byServer;
  };

  async function serve(
    endpoint: { readonly host?: string; readonly port: number },
    handler: FetchHandler,
    serveOptions: HttpServeOptions = {},
  ): Promise<HttpServing> {
    const broker = brokerOf();
    const byServer = routes(broker);
    const host = endpoint.host ?? "127.0.0.1";
    // The page posts the reply before any `http` event naming this server, on this one port.
    const { serverId, port } = await broker.request("http.serve", { host, port: endpoint.port });
    const cut = new AbortController();
    const exchanges = new Set<Promise<void>>();
    byServer.set(serverId, (event) => {
      const release = hold();
      const exchange = serveOverPort(linkOf(broker, event), handler, {
        signal: cut.signal,
        hold,
      }).finally(() => {
        release();
        exchanges.delete(exchange);
      });
      exchanges.add(exchange);
    });
    const releaseServing = serveOptions.keepsProcessAlive === false ? () => {} : hold();
    let closing: Promise<void> | undefined;
    return Object.freeze({
      host,
      port,
      close(closeOptions?: { readonly drainMs?: number }): Promise<void> {
        closing ??= (async () => {
          try {
            // Requests the page delivered before it processed `unserve` arrive before its reply.
            await broker.request("http.unserve", { serverId });
          } finally {
            byServer.delete(serverId);
            releaseServing();
          }
          const drainMs = closeOptions?.drainMs;
          if (drainMs !== undefined && exchanges.size > 0) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
              Promise.all(exchanges),
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, drainMs);
              }),
            ]);
            clearTimeout(timer);
          }
          cut.abort();
          await Promise.all(exchanges);
        })();
        return closing;
      },
    });
  }

  async function runtimeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // Node semantics: Cookie, Host, Origin and Referer survive, as they do for native fetch.
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.protocol !== "http:") {
      throw fetchFailed(
        errnoError(
          `runtime HTTP reaches only http:// endpoints of this runtime, not ${url.protocol}`,
          "ECONNREFUSED",
        ),
      );
    }
    const { signal } = request;
    if (signal.aborted) throw signal.reason;
    const broker = brokerOf();
    let link: Link;
    const release = hold();
    try {
      link = linkOf(
        broker,
        await broker.request("http.connect", {
          host: url.hostname,
          port: url.port === "" ? 80 : Number(url.port),
        }),
      );
    } catch (error) {
      throw fetchFailed(error);
    } finally {
      release();
    }
    try {
      // Opened in the reply's own task: a `peer-gone` for the server comes in a later one.
      return await requestOverPort(link, request, { signal, hold });
    } catch (error) {
      if (signal.aborted && error === signal.reason) throw error;
      throw fetchFailed(error);
    }
  }

  return Object.freeze({ serve, fetch: runtimeFetch as typeof fetch });
}

/** This process's HTTP endpoints, over the broker boot froze at `__browserRuntime.broker`. */
export const httpEndpoints: HttpEndpoints = createHttpEndpoints();
