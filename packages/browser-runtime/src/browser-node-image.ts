/**
 * browser-node in the image: built from the checkout beside the payload, never inside the release,
 * so a `src/node` edit leaves the payload snapshot unchanged.
 */
import { sha256Hex } from "@karst/crypto";
import { cp, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BROWSER_NODE_OUTPUTS,
  browserNodeInputs,
  buildBrowserNode,
} from "../scripts/build-browser-node.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
export { BROWSER_NODE_OUTPUTS };
export const BROWSER_NODE_IMAGE_ROOT = "host/browser-node";
/** Built outputs keyed by `browserNodeBuildKey`; the directory keeps one entry. */
const BUILD_CACHE = "browser-node-build";
/** `KARST_BROWSER_NODE_TRACE=1` builds browser-node with its member trace (`src/node/guest/trace.ts`). */
const BROWSER_NODE_TRACE = process.env.KARST_BROWSER_NODE_TRACE === "1";

/** browser-node's build inputs, checkout-relative, in build order. */
export async function browserNodeSourcePaths(): Promise<string[]> {
  return (await browserNodeInputs(PACKAGE_ROOT)).map((path) => relative(REPOSITORY_ROOT, path));
}

/** Everything that can change the built bytes: the inputs, the lockfile (npm inputs), Node and the trace flag. */
async function browserNodeBuildKey(): Promise<string> {
  const parts: Uint8Array[] = [];
  for (const path of [...(await browserNodeSourcePaths()), "pnpm-lock.yaml"]) {
    parts.push(
      Buffer.from(`${path}\0`),
      await readFile(join(REPOSITORY_ROOT, path)),
      Buffer.from("\0"),
    );
  }
  parts.push(Buffer.from(JSON.stringify({ node: process.version, trace: BROWSER_NODE_TRACE })));
  return sha256Hex(Buffer.concat(parts));
}

/** Places browser-node's outputs under `BROWSER_NODE_IMAGE_ROOT`, built or reused from `cache`. */
export async function stageBrowserNode(staging: string, cache: string): Promise<void> {
  const key = await browserNodeBuildKey();
  const cacheRoot = join(cache, BUILD_CACHE);
  const entry = join(cacheRoot, key);
  const complete = await Promise.all(
    BROWSER_NODE_OUTPUTS.map((name) =>
      stat(join(entry, name)).then(
        (info) => info.isFile() && info.size > 0,
        () => false,
      ),
    ),
  );
  if (!complete.every(Boolean)) {
    await mkdir(cacheRoot, { recursive: true });
    const partial = join(cacheRoot, `.partial-${globalThis.crypto.randomUUID()}`);
    try {
      await buildBrowserNode({
        packageRoot: PACKAGE_ROOT,
        output: partial,
        sourceCache: join(cache, "browser-node-source"),
      });
      // The inputs must still be the ones the key named, or the output belongs to no key.
      if ((await browserNodeBuildKey()) !== key)
        throw new Error("browser-node sources changed while building");
      for (const name of await readdir(cacheRoot)) {
        if (join(cacheRoot, name) !== partial)
          await rm(join(cacheRoot, name), { recursive: true, force: true });
      }
      await rename(partial, entry);
    } finally {
      await rm(partial, { recursive: true, force: true });
    }
  }
  const target = join(staging, BROWSER_NODE_IMAGE_ROOT);
  await mkdir(target, { recursive: true });
  await cp(entry, target, { recursive: true });
}
