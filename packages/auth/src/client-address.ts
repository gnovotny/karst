// The limiter keys on one header this module sets from the socket, replacing anything a client sent.
import { isIP } from "node:net";

/** Named in `advanced.ipAddress.ipAddressHeaders`; no other address header reaches the library. */
export const CLIENT_ADDRESS_HEADER = "x-karst-client-address";

const CLIENT_SUPPLIED_HEADERS = new Set([
  "forwarded",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
]);
const CLIENT_SUPPLIED_PREFIXES = ["x-forwarded-", "x-karst-"];

/**
 * All requests with no socket address share this one bucket, deliberately and visibly. It must be
 * a valid IP: the library discards anything else, then falls back to loopback's bucket under
 * `NODE_ENV` test or development and to its own shared bucket otherwise, so a literal `unknown`
 * would merge these requests with real clients'. Natively a socket always has an address, and the
 * karstbox never runs this package.
 */
const UNKNOWN_CLIENT_ADDRESS = "0.0.0.0";

export interface AuthClient {
  /** The socket's remote address, from `@karst/os`'s `HttpClientInfo`. */
  readonly remoteAddress?: string;
}

/** The request the library sees. Consumes `request`. */
export function withClientAddress(request: Request, client: AuthClient | undefined): Request {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    if (
      CLIENT_SUPPLIED_HEADERS.has(name) ||
      CLIENT_SUPPLIED_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      headers.delete(name);
    }
  }
  const address = client?.remoteAddress;
  headers.set(
    CLIENT_ADDRESS_HEADER,
    address !== undefined && isIP(address) !== 0 ? address : UNKNOWN_CLIENT_ADDRESS,
  );
  return new Request(request, { headers });
}
