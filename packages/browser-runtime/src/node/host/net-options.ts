/** Network configuration held by the page for a worker. */
export interface NodeNetInit {
  /** Relay URL, dialed exactly as provided. A v1 path token stays in the path. */
  wispUrl?: string;
  /** Password for the Wisp 0x02 extension; omit for an unauthenticated relay. */
  relayToken?: string;
  /** The HTTP relay's absolute URL (`POST` envelopes, `http-relay.ts`): every `net.fetch` but `wispHosts`' goes over it. */
  httpUrl?: string;
  /** With `httpUrl` and `wispUrl`: hosts, each with its subdomains, whose `net.fetch` goes over WISP. */
  wispHosts?: readonly string[];
}
