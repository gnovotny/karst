/** Content URL of a module a project builds (application, link and extension modules). */
export function clientModuleUrl(hash: string): string {
  return "/m/" + hash.replace(/:/g, "-") + ".js";
}

/**
 * The prefix of release library modules: the base library and every module of the release's library
 * partition. The browser runtime's preview Service Worker leaves these to the network, so the browser
 * caches them across documents (`preview-service-worker.js`, `BROWSER_RELEASE_MODULE_ROOT`).
 */
export const RELEASE_MODULE_PREFIX = "/m/r/";

/** Content URL of a release library module. */
export function releaseModuleUrl(hash: string): string {
  return RELEASE_MODULE_PREFIX + hash.replace(/:/g, "-") + ".js";
}

/** Whether `url` is the content URL of module `hash`, as a project or a release module. */
export function isClientModuleUrlOf(url: string, hash: string): boolean {
  return url === clientModuleUrl(hash) || url === releaseModuleUrl(hash);
}
