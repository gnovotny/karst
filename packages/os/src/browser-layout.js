// The browser host owns one URL root in both layouts; every runtime URL derives from it. Keep this
// module browser-safe and free of imports: the HTTP server, admission, the runtime image and the
// staged guest Service Worker use the same path decision. `web/index.html` cannot import, so it
// repeats the root, and `origin-routing.test.ts` holds it to this value.
export const BROWSER_HOST_ROOT = "/host";
/** The runtime image, by version: `<this><version>/...`. */
export const BROWSER_IMAGE_BASE = `${BROWSER_HOST_ROOT}/image/`;
/** Guest workers load deployed image files through the image Service Worker, whose scope this is. */
export const BROWSER_IMAGE_WORKER_SCOPE = `${BROWSER_HOST_ROOT}/image-v/`;
/** The served image's version. */
export const BROWSER_IMAGE_DISCOVERY_PATH = `${BROWSER_HOST_ROOT}/image.json`;
/** The preview host's documents and Service Worker. */
export const BROWSER_PREVIEW_ROOT = `${BROWSER_HOST_ROOT}/preview/`;
/** The starter bundles, by starter name, beneath `BROWSER_IMAGE_BASE<version>/`: `<this><name>/`. */
export const STARTER_BUNDLE_ROUTE = "starter-bundle/";
/**
 * A starter bundle's files, by name, and the `/workspace` path a start writes each to: the bundle's
 * configuration replaces the image starter's, and so do its dependency files, which only a starter
 * that declares packages has. With the image's project tree they are all a start writes, so a
 * project state file `karst create` writes and this omits needs a karstbox stand-in.
 */
export const STARTER_BUNDLE_FILES = Object.freeze({
  "karst.config.json": "/karst.config.json",
  "package.json": "/package.json",
  "package-lock.json": "/package-lock.json",
  "opening.json": "/.karst/opening.json",
  "history.sqlite.zst": "/.karst/opening-history.sqlite",
});
/**
 * The curated replay scenarios a karstbox site serves, `<this><label>/<name>-<hex>.json`. A host
 * path: the preview Service Worker sends every other path of the page's origin to the guest app.
 */
export const BROWSER_REPLAY_ROOT = `${BROWSER_HOST_ROOT}/replays/`;
/** The site's photo search route (`@karst/browser-runtime` `photo-route.ts`): `<this><operation>`. */
export const BROWSER_PHOTO_ROOT = `${BROWSER_HOST_ROOT}/photos/`;
/** A starter name: a bundle route segment and what the page's project record names. */
export const STARTER_NAME = /^[a-z0-9][a-z0-9-]*$/u;
/**
 * Release library modules (`@karst/atlas` `RELEASE_MODULE_PREFIX`): the host serves them from the
 * image and the preview Service Worker leaves them to the network, so the browser caches them.
 */
export const BROWSER_RELEASE_MODULE_ROOT = "/m/r/";
/** The image tree directory holding each release library module as `b3-<hex>.js`. */
export const BROWSER_RELEASE_LIBRARY_DIR = "release-library";
/**
 * What the launcher view binds to, written beside the release library modules by the release's
 * producer and removed by the image build once it compiled the view (never served).
 */
export const BROWSER_PAGE_VIEW_BINDINGS_FILE = "page-view-bindings.json";
/**
 * The release's shell assets, `<this><kind>/b3:<hex>` (`@karst/browser-shell` builds every path from
 * it). In the browser runtime the host serves them from the image and the preview Service Worker
 * leaves them to the network, as release library modules.
 */
export const BROWSER_SHELL_ASSET_ROOT = "/__karst/project/shell/";
/** A shell asset's path kind and file extension, by media type. */
export const BROWSER_SHELL_ASSET_KINDS = Object.freeze({
  "text/javascript": Object.freeze({ kind: "javascript", extension: "js" }),
  "text/css": Object.freeze({ kind: "stylesheet", extension: "css" }),
  "font/woff2": Object.freeze({ kind: "font", extension: "woff2" }),
});
/** The image tree directory holding each shell asset under its manifest file name. */
export const BROWSER_SHELL_ASSET_DIR = "shell-assets";
/**
 * Starts the name of the preview Service Worker's Cache Storage cache of content-addressed guest
 * responses (`preview-service-worker.js`); Reset deletes every cache whose name starts with it.
 */
export const BROWSER_GUEST_CACHE_PREFIX = "karst-preview-guest-";

/**
 * The meta name of the document a site answers a guest frame navigation with when no preview
 * Service Worker routed it (Firefox bypasses the worker for every load of a force-reloaded page).
 */
export const BROWSER_UNROUTED_FRAME_MARKER = "karst-unrouted-frame";

export function isBrowserHostPath(path) {
  return path === BROWSER_HOST_ROOT || path.startsWith(`${BROWSER_HOST_ROOT}/`);
}

export function browserRequestRefusal(reason, path) {
  const params = Object.freeze({ reason, path, launcher: "/" });
  // One literal object per code, so the diagnostics lint pairs each code with its repair id.
  if (reason === "route-unavailable")
    return Object.freeze({
      code: "KST_GUEST_ROUTE_UNAVAILABLE",
      fault: "system",
      message: `KST_GUEST_ROUTE_UNAVAILABLE: browser project request refused (${reason}): ${path}`,
      repair: Object.freeze({ id: "retry-browser-runtime", params }),
    });
  return Object.freeze({
    code: "KST_IFRAME_HOST_NAMESPACE_NAVIGATION",
    fault: "user",
    message: `KST_IFRAME_HOST_NAMESPACE_NAVIGATION: browser project request refused (${reason}): ${path}`,
    repair: Object.freeze({ id: "open-karstbox", params }),
  });
}

export function browserHostPathClaim(kind, path, file) {
  return Object.freeze({
    code: "KST_ROUTE_IN_HOST_NAMESPACE",
    fault: "user",
    file,
    message: `KST_ROUTE_IN_HOST_NAMESPACE: authored ${kind} claims a browser host URL: ${path}`,
    repair: Object.freeze({
      id: "change-authored-path",
      params: Object.freeze({ kind, path, file }),
    }),
  });
}
