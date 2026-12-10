export type BrowserOriginMode = "single" | "separate";
export const BROWSER_HOST_ROOT: string;
export const BROWSER_IMAGE_BASE: string;
export const BROWSER_IMAGE_WORKER_SCOPE: string;
export const BROWSER_IMAGE_DISCOVERY_PATH: string;
export const BROWSER_PREVIEW_ROOT: string;
export const STARTER_BUNDLE_ROUTE: "starter-bundle/";
export const STARTER_BUNDLE_FILES: Readonly<Record<string, string>>;
export const BROWSER_REPLAY_ROOT: string;
export const BROWSER_PHOTO_ROOT: string;
export const STARTER_NAME: RegExp;
export const BROWSER_RELEASE_MODULE_ROOT: "/m/r/";
export const BROWSER_RELEASE_LIBRARY_DIR: "release-library";
export const BROWSER_PAGE_VIEW_BINDINGS_FILE: "page-view-bindings.json";
export const BROWSER_SHELL_ASSET_ROOT: "/__karst/project/shell/";
export const BROWSER_SHELL_ASSET_KINDS: Readonly<{
  "text/javascript": Readonly<{ kind: "javascript"; extension: "js" }>;
  "text/css": Readonly<{ kind: "stylesheet"; extension: "css" }>;
  "font/woff2": Readonly<{ kind: "font"; extension: "woff2" }>;
}>;
export const BROWSER_SHELL_ASSET_DIR: "shell-assets";
export const BROWSER_GUEST_CACHE_PREFIX: "karst-preview-guest-";
export const BROWSER_UNROUTED_FRAME_MARKER: "karst-unrouted-frame";
export function isBrowserHostPath(path: string): boolean;
export type BrowserRequestRefusalReason = "host-navigation" | "route-unavailable";
/**
 * KST_IFRAME_HOST_NAMESPACE_NAVIGATION `open-karstbox` for `host-navigation`; KST_GUEST_ROUTE_UNAVAILABLE `retry-browser-runtime` for
 * `route-unavailable`. The guest route refusal is a `system` fault the runtime clears once it
 * serves the project again; the navigation refusal is a `user` fault.
 */
export interface BrowserRequestDiagnostic {
  readonly code: "KST_IFRAME_HOST_NAMESPACE_NAVIGATION" | "KST_GUEST_ROUTE_UNAVAILABLE";
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: Readonly<{
    id: "retry-browser-runtime" | "open-karstbox";
    params: Readonly<{ reason: BrowserRequestRefusalReason; path: string; launcher: "/" }>;
  }>;
}
export function browserRequestRefusal(
  reason: BrowserRequestRefusalReason,
  path: string,
): BrowserRequestDiagnostic;
export interface BrowserHostPathDiagnostic {
  readonly code: "KST_ROUTE_IN_HOST_NAMESPACE";
  readonly fault: "user";
  readonly file: string;
  readonly message: string;
  readonly repair: Readonly<{
    id: "change-authored-path";
    params: Readonly<{ kind: "route" | "public-asset"; path: string; file: string }>;
  }>;
}
export function browserHostPathClaim(
  kind: "route" | "public-asset",
  path: string,
  file: string,
): BrowserHostPathDiagnostic;
