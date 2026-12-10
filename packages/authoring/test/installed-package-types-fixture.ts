import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { InstalledPackageTypesV1 } from "../src/installed-package-types.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../../..");

let cached: InstalledPackageTypesV1 | undefined;

/**
 * A project root whose `node_modules` links the repository's installed typed Solid packages, as a
 * project installs them directly. No workspace package installs all three from the registry
 * (docs/ENVIRONMENT.md): the release builder has `solid-js` and the router, and the router brings
 * `@solidjs/web` beside it in the pnpm store.
 */
export function repositoryInstalledPackageTypes(): InstalledPackageTypesV1 {
  if (cached !== undefined) return cached;
  const solid = realpathSync(join(REPO, "packages/karst/node_modules/solid-js"));
  const router = realpathSync(join(REPO, "packages/karst/node_modules/@solidjs/router"));
  const root = mkdtempSync(join(tmpdir(), "karst-semantic-packages-"));
  mkdirSync(join(root, "node_modules/@solidjs"), { recursive: true });
  symlinkSync(solid, join(root, "node_modules/solid-js"), "dir");
  symlinkSync(router, join(root, "node_modules/@solidjs/router"), "dir");
  symlinkSync(
    realpathSync(join(dirname(router), "web")),
    join(root, "node_modules/@solidjs/web"),
    "dir",
  );
  cached = Object.freeze({ root, identity: "repository" });
  return cached;
}
