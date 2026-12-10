/**
 * The tab build in the browser runtime: in the build Worker (`launch.ts`), on the selected image's
 * compilers (esbuild-wasm, lightningcss-wasm, and the image's Babel and Solid JSX plugin), over
 * the package view of the exported tree. Packages come from the tree's `file:`
 * archives, the image's `export` late group, the project's install and the image's own packages,
 * in that order.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import {
  browserBundlerProviderFor,
  browserCssTransformProviderFor,
} from "@karst/browser-runtime/providers";
import { memoryFileStore, type FileStore } from "@karst/dependencies/files";
import { diskFileStore } from "@karst/dependencies/files-node";
import type { Lockfile } from "@karst/dependencies/lockfile";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";

import { readBrowserLateImageFiles } from "../../browser-late-image.js";
import type { CloudflareWorkerBuildV1 } from "../worker-build.js";
import { buildCloudflareWorker, type TabBuildTools } from "./build.js";
import { exportLock } from "./export-lock.js";
import type { DeployBuildFactsV1 } from "./facts.js";
import {
  BUILD_ROOT,
  installedPackages,
  layeredFiles,
  packageView,
  treeArchives,
} from "./packages.js";
import { packageUnavailable } from "./refusal.js";

/** `EXPORT_PACKAGES_IMAGE_DIRECTORY` of `@karst/browser-runtime`'s image assembly. */
export const EXPORT_PACKAGES = "karst/runtime/node_modules";
const decoder = new TextDecoder();
const encoder = new TextEncoder();

type ImageProfile = BrowserRuntimeProfile;

/** The image's compilers, as the build takes them. */
export async function guestTabBuildTools(profile: ImageProfile): Promise<TabBuildTools> {
  const imageRoot = dirname(profile.bootConfigPath);
  const [bundler, css] = await Promise.all([
    browserBundlerProviderFor(profile),
    browserCssTransformProviderFor(profile),
  ]);
  // Babel and Solid's JSX plugin are the starter's (Vite's Solid plugin runs them).
  const starter = createRequire(join(imageRoot, "starter/package.json"));
  return {
    build: bundler.build,
    babel: starter("@babel/core") as TabBuildTools["babel"],
    solidJsx: starter("@solidjs/babel-plugin"),
    viteCss: (text, options) =>
      decoder.decode(
        css.transform({
          ...(options as Omit<Parameters<typeof css.transform>[0], "filename" | "code">),
          filename: "app.css",
          code: encoder.encode(text),
        }).code,
      ),
  };
}

/**
 * The image's compilers that stand in for the export's, by package name and the image file that
 * names their version: Babel and Solid's JSX plugin (the starter's) and lightningcss (the image's
 * WASM build, for Vite's minify).
 */
const COMPILERS: Readonly<Record<string, string>> = {
  "@babel/core": "starter/node_modules/@babel/core/package.json",
  "@solidjs/babel-plugin": "starter/node_modules/@solidjs/babel-plugin/package.json",
  lightningcss: "node_modules/lightningcss-wasm/package.json",
};

/**
 * Refuses when the export's lockfile installs a compiler at another version than the image runs
 * (any of its instances),
 * so the build never compiles with a compiler the export would not use. A compiler the lockfile
 * does not name is not the export's.
 */
export function checkCompilerVersions(lock: Lockfile, imageRoot: string): void {
  for (const [name, manifest] of Object.entries(COMPILERS)) {
    const locked = [...lock.instances.values()].filter((instance) => instance.name === name);
    if (locked.length === 0) continue;
    const version = (
      JSON.parse(readFileSync(join(imageRoot, manifest), "utf8")) as { version: string }
    ).version;
    if (locked.some((instance) => instance.version !== version))
      throw packageUnavailable(name, locked[0]!.version);
  }
}

/** The exported tree and its packages, as the build reads them at `BUILD_ROOT`. */
export async function guestPackageView(
  profile: ImageProfile,
  projectRoot: string,
  tree: ReadonlyMap<string, Uint8Array>,
  lock: Lockfile,
): Promise<FileStore> {
  const imageRoot = dirname(profile.bootConfigPath);
  const disk = diskFileStore();
  // A late file whose bytes a boot file shares is packed once, in the boot pack: the late pack's
  // files lie over the image's files on disk.
  const late = await readBrowserLateImageFiles(profile, "export", EXPORT_PACKAGES);
  const exportGroup = layeredFiles(
    memoryFileStore(
      Object.fromEntries([...late].map(([path, bytes]) => [`${imageRoot}/${path}`, bytes])),
    ),
    disk,
  );
  return packageView(tree, lock, [
    treeArchives(tree),
    installedPackages(exportGroup, `${imageRoot}/${EXPORT_PACKAGES}`),
    installedPackages(disk, `${projectRoot}/node_modules`),
    installedPackages(disk, `${imageRoot}/karst/node_modules`),
  ]);
}

/** Builds `tree` in this thread on the image's compilers. */
export async function buildInGuest(
  profile: ImageProfile,
  projectRoot: string,
  tree: ReadonlyMap<string, Uint8Array>,
  facts: DeployBuildFactsV1,
): Promise<CloudflareWorkerBuildV1> {
  const lock = exportLock(tree);
  checkCompilerVersions(lock, dirname(profile.bootConfigPath));
  const [tools, files] = await Promise.all([
    guestTabBuildTools(profile),
    guestPackageView(profile, projectRoot, tree, lock),
  ]);
  return buildCloudflareWorker({ tree, files, root: BUILD_ROOT, tools, facts });
}
