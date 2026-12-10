// The closed list of library routes a browser reaches. A route not named here answers 404 without
// reaching the library.

export const AUTH_BASE_PATH = "/__karst/auth";

export interface AuthRoute {
  /** An OIDC sign-in, which is refused off loopback unless the origin is `https` (KST_OIDC_ORIGIN_INSECURE). */
  readonly startsOidc?: true;
  /** A browser navigation from the provider, so every failure redirects instead of answering JSON. */
  readonly oidcCallback?: true;
  /**
   * A success is someone signing in, so it claims a held invite. Other routes can make a session
   * too: `change-password` with `revokeOtherSessions` does, and its password is already changed by
   * then, so a dead invite cookie must not answer that request as refused.
   */
  readonly signsIn?: true;
}

const PLAIN: AuthRoute = Object.freeze({});
const STARTS_OIDC: AuthRoute = Object.freeze({ startsOidc: true });
const SIGNS_IN: AuthRoute = Object.freeze({ signsIn: true });
const OIDC_CALLBACK: AuthRoute = Object.freeze({ oidcCallback: true, signsIn: true });

/**
 * `list-sessions` and `revoke-session` stay out: the second needs the raw session token, which
 * clients no longer see, and the first exists only to supply it.
 */
const ALWAYS: readonly (readonly [method: string, path: string, route: AuthRoute])[] = [
  ["POST", "/sign-in/email", SIGNS_IN],
  ["POST", "/sign-in/social", STARTS_OIDC],
  ["POST", "/sign-out", PLAIN],
  ["GET", "/get-session", PLAIN],
  ["POST", "/change-password", PLAIN],
  ["POST", "/revoke-sessions", PLAIN],
  ["POST", "/revoke-other-sessions", PLAIN],
];

/** With no mail nothing can prove an address, so an account starts from a password. */
const WITHOUT_MAIL: readonly (readonly [method: string, path: string, route: AuthRoute])[] = [
  ["POST", "/sign-up/email", SIGNS_IN],
];

/**
 * With mail on, an account starts from a code, in the request that proves the address, and a
 * password is added afterwards. `sign-up/email` and `email-otp/verify-email` stay out: together they
 * make an unverified account that holds a credential, which is what an attacker needs to pre-register
 * someone's address and keep their password after the real owner verifies it.
 */
const WITH_MAIL: readonly (readonly [method: string, path: string, route: AuthRoute])[] = [
  ["POST", "/email-otp/send-verification-otp", PLAIN],
  ["POST", "/sign-in/email-otp", SIGNS_IN],
  ["POST", "/set-password", PLAIN],
  ["GET", "/list-accounts", PLAIN],
];

export interface AuthRouteConfiguration {
  readonly mail?: unknown;
  readonly oidc?: readonly { readonly id: string }[];
}

export type AuthRouteTable = ReadonlyMap<string, AuthRoute>;

const routeKey = (method: string, pathname: string) => `${method} ${pathname}`;

/** The instance's table. Which routes exist follows mail, and a callback exists per provider. */
export function authRouteTable(configuration: AuthRouteConfiguration): AuthRouteTable {
  const table = new Map<string, AuthRoute>();
  const add = (method: string, path: string, route: AuthRoute) =>
    table.set(routeKey(method, `${AUTH_BASE_PATH}${path}`), route);
  for (const [method, path, route] of ALWAYS) add(method, path, route);
  for (const [method, path, route] of configuration.mail === undefined ? WITHOUT_MAIL : WITH_MAIL) {
    add(method, path, route);
  }
  // GET alone: no `responseMode` is configured, so a provider has no reason to post a form here.
  for (const { id } of configuration.oidc ?? []) add("GET", `/callback/${id}`, OIDC_CALLBACK);
  return table;
}

/** Exact method and exact path: a trailing slash or an encoded variant is not the same route. */
export function matchAuthRoute(
  table: AuthRouteTable,
  method: string,
  pathname: string,
): AuthRoute | undefined {
  return table.get(routeKey(method, pathname));
}

export function authRouteNotFoundResponse(): Response {
  return new Response("auth-route-not-found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
