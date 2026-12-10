/**
 * The build cache units' recorded inputs (`release-build-cache.mjs` records under
 * `.karst/source-build-cache/<unit>/record.json`), as checkout-relative source paths by unit name.
 * Read after every restart and swap: a swap rebuilds units and may record new inputs.
 */
import { readFile, readdir } from "node:fs/promises";
import { join, sep } from "node:path";

/**
 * Units the classifier needs; a missing one leaves its inputs unwatched. `export-karst-chat` is no
 * swap unit: Helm reads chat through it, so a chat source change restarts.
 */
export const EXPECTED_UNITS = Object.freeze([
  "client-executor-runtime",
  "declarations",
  "executables",
  "export-karst-catalog",
  "export-karst-chat",
  "export-karst-helm",
  "export-karst-helm-panel",
]);

/** Checkout source paths: no installed packages, esbuild placeholders or other namespaces. */
export function sourceInputs(paths) {
  return [...new Set(paths.map((path) => path.split(sep).join("/")))]
    .filter(
      (path) =>
        !path.startsWith("../") &&
        !path.split("/").includes("node_modules") &&
        !path.startsWith("<") &&
        !/^[a-z][\w-]*:/u.test(path),
    )
    .sort();
}

export async function readUnitInputs(checkout) {
  const root = join(checkout, ".karst/source-build-cache");
  const units = {};
  for (const name of await readdir(root).catch(() => [])) {
    if (name.startsWith(".")) continue;
    try {
      const record = JSON.parse(await readFile(join(root, name, "record.json"), "utf8"));
      if (Array.isArray(record.inputs)) units[name] = sourceInputs(record.inputs);
    } catch {
      // A unit without a readable record was not stored; the classifier reports it missing.
    }
  }
  return units;
}
