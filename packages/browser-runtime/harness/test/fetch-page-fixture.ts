// A fake page for the browser runtime's `fetch` (`web/fetch.js`) on a Node MessageChannel: it
// answers `http.connect` (port 3000 only) and the `fetch` op with `serve`, and records each op.
import { createRuntimeFetch } from "../../web/fetch.js";
import { createBrokerClient, createLinkCounts, serveOverPort } from "../../web/protocol.js";

import { channelClient } from "../../test/fixtures/channel-client.js";

export type PageServe = (request: Request, op: Record<string, unknown>) => Promise<Response>;
export type RelayFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Ports a test opened; close them after each case. */
export const pagePorts: MessagePort[] = [];

export function fakePage(
  serve: PageServe,
  relayFetch?: RelayFetch,
  options: { readonly relayEveryHost?: boolean } = {},
) {
  const broker = new MessageChannel();
  pagePorts.push(broker.port1, broker.port2);
  const requests: Record<string, unknown>[] = [];
  broker.port1.onmessage = ({ data }) => {
    requests.push(data);
    if (data.op === "http.connect" && data.port !== 3000) {
      broker.port1.postMessage({
        id: data.id,
        ok: false,
        error: { code: "ECONNREFUSED", message: "nothing serves" },
      });
      return;
    }
    const pair = new MessageChannel();
    pagePorts.push(pair.port1, pair.port2);
    const counts = createLinkCounts();
    void serveOverPort(
      { port: pair.port2, counts, watch: () => () => {} },
      (request) => serve(request, data),
      { codedFailures: data.op === "fetch", forwardLocation: data.op === "fetch" },
    );
    broker.port1.postMessage(
      {
        id: data.id,
        ok: true,
        value: {
          peerPid: data.op === "fetch" ? 0 : 1,
          peer: data.op === "fetch" ? 0 : 7,
          port: pair.port1,
          counts,
        },
      },
      [pair.port1],
    );
  };
  broker.port2.start();
  const fetch = createRuntimeFetch({
    broker: createBrokerClient(channelClient(broker.port2)),
    hold: () => () => {},
    ...(relayFetch === undefined ? {} : { relayFetch }),
    ...options,
  }) as (input: string | Request, init?: RequestInit) => Promise<Response>;
  return { fetch, requests };
}
