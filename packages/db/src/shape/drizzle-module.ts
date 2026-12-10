import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

declare const __KARST_PACKAGED_DRIZZLE__: boolean | undefined;

/**
 * The installed release builds drizzle-orm once into `dist/drizzle/` and maps it through the
 * karst package's `#drizzle-orm` subpath imports. A workspace checkout resolves the
 * package itself.
 */
const PACKAGED_DRIZZLE =
  typeof __KARST_PACKAGED_DRIZZLE__ !== "undefined" && __KARST_PACKAGED_DRIZZLE__ === true;
const DRIZZLE_ORM_SPECIFIER = PACKAGED_DRIZZLE ? "#drizzle-orm" : "drizzle-orm";

/** drizzle-orm entries whose module URL Karst hands to code it does not bundle. */
export type SharedDrizzleOrmEntry =
  | "index"
  | "pg-core"
  | "pg-proxy"
  | "sqlite-core"
  | "sqlite-proxy"
  | "node-sqlite/codecs";

/**
 * URL of the drizzle-orm module that Karst's own code loads. Code evaluated from another
 * location (a Worker runtime, an authored module, a Kit schema module) must import this URL so
 * that its isolate holds the same single drizzle instance.
 */
export function drizzleOrmModuleUrl(entry: SharedDrizzleOrmEntry): string {
  const specifier = entry === "index" ? DRIZZLE_ORM_SPECIFIER : `${DRIZZLE_ORM_SPECIFIER}/${entry}`;
  if (typeof import.meta.resolve === "function") return import.meta.resolve(specifier);
  // Edge's packaged ESM loader has no import.meta.resolve. The release's #drizzle-orm imports
  // name exact bundled files; resolving that same map from this module retains one instance.
  if (PACKAGED_DRIZZLE)
    return pathToFileURL(createRequire(import.meta.url).resolve(specifier)).href;
  throw new TypeError("ESM Drizzle module resolution is unavailable");
}
