import { SOLID_ECOSYSTEM as SOLID } from "@karst/catalog/solid-ecosystem";

/**
 * The release packages a project declares directly at the release's exact versions, besides
 * `karst`. `karst create` writes them; the release check holds the lockfile to them.
 */
export const RELEASE_DIRECT_PACKAGES: Readonly<Record<string, string>> = Object.freeze({
  "@lucide/solid": SOLID["@lucide/solid"],
  "@solidjs/meta": SOLID["@solidjs/meta"],
  "@solidjs/router": SOLID["@solidjs/router"],
  "@solidjs/signals": SOLID["@solidjs/signals"],
  "@solidjs/web": SOLID["@solidjs/web"],
  "solid-js": SOLID["solid-js"],
  "drizzle-orm": "1.0.0-rc.5",
});
