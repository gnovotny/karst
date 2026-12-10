/**
 * Gateway ↔ host carriers of an HTTP-entry forward. The project gateway
 * forwards method-table requests to the host's internal endpoint, so the host sees the internal
 * Host. The public origin the client requested crosses as a Karst-private header bound by an
 * HMAC keyed on the host token, because the host perimeter refuses `Forwarded`/`X-Forwarded-*`.
 */
import { bytesToHex, hmacSha256 } from "@karst/crypto";

export { MAX_JSON_BODY_BYTES as HTTP_ENTRY_MAX_BODY_BYTES } from "./json-body.js";

export const HTTP_ENTRY_PUBLIC_ORIGIN_HEADER = "x-karst-public-origin";
export const HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER = "x-karst-public-origin-credential";
/**
 * Set by the host on its coded 404 (KST_HTTP_ROUTE_NOT_FOUND `page`) when a `GET` handler returned `undefined` in
 * a route file that is also a file page: the request falls through to that
 * page, and the gateway answers it with the application document, as upstream renders the page
 * after its middleware. A handler cannot set it (`isKarstPrivateHeader`).
 */
export const HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER = "x-karst-http-page-fall-through";

/** The host token stays at the gateway; only this origin-bound proof crosses to the host. */
export function httpEntryPublicOriginCredentialV1(secret: string, origin: string): string {
  return bytesToHex(hmacSha256(secret, `http-entry-public-origin-v1\0${origin}`));
}

/**
 * Header names the platform owns. A handler never receives them on its request and never sets
 * them on its response: gateway and host trust these names only from each other.
 */
export function isKarstPrivateHeader(name: string): boolean {
  return name.toLowerCase().startsWith("x-karst-");
}
