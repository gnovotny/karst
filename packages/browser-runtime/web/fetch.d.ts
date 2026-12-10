import type { BrokerClient } from "./protocol.js";

export declare function createRuntimeFetch(options: {
  readonly broker: BrokerClient;
  readonly hold: () => () => void;
  /** browser-node's own `fetch` over the guest network relay; absent without a relay. */
  readonly relayFetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Every non-loopback `http:`/`https:` request takes the relay route (refused without a relay). */
  readonly relayEveryHost?: boolean;
}): typeof fetch;

export declare function installRuntimeFetch(options: {
  readonly broker: BrokerClient;
  readonly hold: () => () => void;
  /** The runtime has a guest network relay: the replaced `fetch` answers relay-routed hosts. */
  readonly relay?: boolean;
  readonly target?: object;
}): typeof fetch;

export declare function isLoopbackHost(hostname: string): boolean;

export declare function pageFetch(
  request: Request,
  redirect: RequestRedirect,
  options?: { readonly nativeFetch?: typeof fetch; readonly pageOrigin?: string },
): Promise<Response>;
