// The browser runtime's host network facts. Node networking (`net`, `tls`, the
// `http`/`https` clients) reaches hosts beyond loopback only over the page's guest network relays,
// which the browser runtime supervisor names in the service process's environment (`[HUMAN]` 2026-10-04, second ruling).
// `nodeEgress` is true with any relay: an HTTP relay without WISP carries subscription `fetch`, not sockets.
// Without one, guest processes reach the network only through the page's `fetch`, and the
// karstbox refuses subscription logins and models with KST_HELM_SETTINGS_FAILED/KST_MODEL_ROUTE_CREDENTIAL_REFUSED `guest-network-unavailable`.
import type { HostNetworkFacts } from "@karst/os";

import { pagePhotoService } from "./photos.js";

/** Set to `relay` in the service process's environment by the browser runtime supervisor when the page configured a relay (HTTP, WISP or both). */
export const GUEST_NETWORK_ENV = "KARST_BROWSER_GUEST_NETWORK";
/** Set to `on` in the service process's environment when the page found the site's photo route. */
export const PHOTO_SEARCH_ENV = "KARST_BROWSER_PHOTO_SEARCH";

type Fetch = NonNullable<HostNetworkFacts["relayFetch"]>;

/** `relayFetch` defaults to the one boot put on this realm's layer, read when called. */
export function hostNetworkFacts(
  env: Readonly<Record<string, string | undefined>>,
  relayFetch: Fetch = layerRelayFetch,
): HostNetworkFacts {
  return Object.freeze({
    nodeEgress: env[GUEST_NETWORK_ENV] === "relay",
    relayFetch,
    ...(env[PHOTO_SEARCH_ENV] === "on" ? { photos: pagePhotoService() } : {}),
  });
}

const layerRelayFetch: Fetch = async (url, init) => {
  const layer = (globalThis as { __browserRuntime?: { relayFetch?: Fetch } }).__browserRuntime;
  if (layer?.relayFetch === undefined)
    throw new Error("browser runtime relay fetch is unavailable");
  return layer.relayFetch(url, init);
};
