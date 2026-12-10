/**
 * The workspace's installed Solid packages: the release builder's registry `solid-js` (patched
 * declarations) with its `@solidjs/signals`, and the kernel-peered `@solidjs/web` with its `csstype`.
 */
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { SOLID_ECOSYSTEM as SOLID } from "@karst/catalog/solid-ecosystem";

export const SOLID_ROOT = realpathSync(
  join(import.meta.dirname, "../../karst/node_modules/solid-js"),
);
const { version } = JSON.parse(readFileSync(join(SOLID_ROOT, "package.json"), "utf8")) as {
  version: string;
};
if (version !== SOLID["solid-js"])
  throw new Error(`installed solid-js@${version} is not the catalog version`);
export const SIGNALS_ROOT = realpathSync(join(dirname(SOLID_ROOT), "@solidjs/signals"));
export const WEB_ROOT = realpathSync(
  join(import.meta.dirname, "../../catalog/node_modules/@solidjs/web"),
);
export const CSSTYPE_ROOT = realpathSync(join(WEB_ROOT, "../../csstype"));
