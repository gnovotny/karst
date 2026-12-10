// The routing of a Cloudflare Worker serving `staticSite`'s files as static assets. Its assets run
// with `not_found_handling: "none"`, so this script gets `/relay`, every host path (for the iframe
// guard) and every other path the assets miss. Imports nothing Node-only: the Worker bundles it.
import {
  BROWSER_HOST_ROOT,
  BROWSER_PHOTO_ROOT,
  BROWSER_UNROUTED_FRAME_MARKER,
  browserRequestRefusal,
  isBrowserHostPath,
} from "@karst/os/browser-layout";

/** Where the page's guest network relay answers (`relay`). */
export const SITE_RELAY_PATH = "/relay";
const UNROUTED_FRAME = `<!doctype html><meta name="${BROWSER_UNROUTED_FRAME_MARKER}"><p>The project did not load. Reload the page.</p>`;
/** The launcher document, `web/index.html`. */
const LAUNCHER = `${BROWSER_HOST_ROOT}/index.html`;

export interface SiteRoutes {
  /** The Worker's static assets binding. Its responses carry `_headers`. */
  readonly assets: { fetch(request: Request): Promise<Response> };
  /** The HTTP relay's handler; without one, `/relay` answers 404 (a WISP-only page). */
  readonly relay?: (request: Request) => Response | Promise<Response>;
  /** The photo search route (`photo-route.ts`); undefined, its paths answer 404. */
  readonly photos?: ((request: Request) => Promise<Response>) | undefined;
  /** `staticSite`'s row, for the responses this script writes itself. */
  readonly row: Readonly<Record<string, string>>;
}

/**
 * As `startOrigins` in single mode: a top-level guest navigation gets the launcher, a host path
 * requested as an iframe document is refused (KST_IFRAME_HOST_NAMESPACE_NAVIGATION, 403), a host
 * path is the asset or the assets' 404 (`no-store`), a guest frame navigation is the unrouted
 * frame document (404), and any other path is 404. The origin server refuses that
 * last case `route-unavailable` instead; here the preview Service Worker answers guest requests.
 */
/**
 * The assets' answer, with an error's caching replaced by `no-store`. `_headers` rules match the
 * request path, so a miss under the image's own prefix would carry its `immutable` and a browser
 * would keep the 404 for a year. A 304 keeps its caching.
 */
async function asset(routes: SiteRoutes, request: Request): Promise<Response> {
  const response = await routes.assets.fetch(request);
  if (response.status < 400) return response;
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  headers.delete("etag");
  return new Response(response.body, { status: response.status, headers });
}

/**
 * A page request from a client that sends no `sec-fetch-dest`, as crawlers and link-preview bots
 * do: a GET or HEAD whose last path segment names no file. Browsers always send the header.
 */
function crawlerPage(request: Request, path: string, destination: string | null): boolean {
  if (destination !== null || (request.method !== "GET" && request.method !== "HEAD")) return false;
  return !path.slice(path.lastIndexOf("/") + 1).includes(".");
}

export async function routeSiteRequest(request: Request, routes: SiteRoutes): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === SITE_RELAY_PATH)
    return routes.relay?.(request) ?? new Response(null, { status: 404, headers: routes.row });
  if (path.startsWith(BROWSER_PHOTO_ROOT))
    return routes.photos?.(request) ?? new Response(null, { status: 404, headers: routes.row });
  const destination = request.headers.get("sec-fetch-dest");
  if (isBrowserHostPath(path)) {
    if (destination !== "iframe") return asset(routes, request);
    return new Response(JSON.stringify(browserRequestRefusal("host-navigation", path)), {
      status: 403,
      headers: { ...routes.row, "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  if (destination === "document" || crawlerPage(request, path, destination))
    return asset(routes, new Request(new URL(LAUNCHER, request.url), { headers: request.headers }));
  // The preview Service Worker answers every guest frame navigation; one that reached this script
  // bypassed it, and the page reloads once on this marker (`unroutedFrameReload`).
  if (destination === "iframe")
    return new Response(UNROUTED_FRAME, {
      status: 404,
      headers: {
        ...routes.row,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  return new Response(null, { status: 404, headers: routes.row });
}
