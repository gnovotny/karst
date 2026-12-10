/**
 * The Cloudflare build natively: on the project's own install (its Babel, Solid JSX plugin and
 * Vite's lightningcss) and Karst's esbuild, over the package view of the exported tree. Packages
 * come from the tree's `file:` archives, then the project's `node_modules`, then the registry: an
 * export names a few packages its project does not install (`filesystem-routing` in a
 * history-sourced project), each checked against the export lockfile's integrity.
 */
import { createRequire } from "node:module";
import { join } from "node:path";

import { DependencyRefusal } from "@karst/dependencies/diagnostics";
import { diskFileStore } from "@karst/dependencies/files-node";
import { memoryFileStore, type FileStore } from "@karst/dependencies/files";
import { checkIntegrity, gunzip, untar } from "@karst/dependencies/installer-archive";
import type { LockedInstance, Lockfile } from "@karst/dependencies/lockfile";

import { CloudflareDeployError } from "../deploy-error.js";
import { requireInstalledPackageDirectory } from "../../installed-input.js";
import type { CloudflareWorkerBuildV1 } from "../worker-build.js";
import { buildCloudflareWorker, type TabBuildTools } from "./build.js";
import { exportLock } from "./export-lock.js";
import type { DeployBuildFactsV1 } from "./facts.js";
import {
  BUILD_ROOT,
  packageView,
  treeArchives,
  versionAt,
  type PackageSource,
} from "./packages.js";
import { packageUnavailable } from "./refusal.js";

const REGISTRY = "https://registry.npmjs.org/";
const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** `require` from the installed package `name`, as `from` reaches it. */
function requireFrom(name: string, from: string): NodeJS.Require {
  return createRequire(join(requireInstalledPackageDirectory(name, from), "package.json"));
}

/** The project's compilers: the ones its exported app's Vite build would run. */
export async function nativeBuildTools(projectRoot: string): Promise<TabBuildTools> {
  const { build } = await import("esbuild");
  const project = createRequire(join(projectRoot, "package.json"));
  const lightningcss = requireFrom("vite", projectRoot)("lightningcss") as {
    transform(options: object): { code: Uint8Array };
  };
  return {
    build,
    babel: requireFrom(
      "@solidjs/vite-plugin",
      projectRoot,
    )("@babel/core") as TabBuildTools["babel"],
    solidJsx: project("@solidjs/babel-plugin"),
    viteCss: (text, options) =>
      decoder.decode(
        lightningcss.transform({ ...options, filename: "app.css", code: encoder.encode(text) })
          .code,
      ),
  };
}

/**
 * The project's installed packages: npm's at the lock location, pnpm's in its virtual store, whose
 * folders begin `<name>@<version>` (a scope's `/` as `+`).
 */
export function projectPackages(
  files: FileStore,
  projectRoot: string,
  manager: Lockfile["manager"],
): PackageSource {
  const store = join(projectRoot, "node_modules/.pnpm");
  let folders: Promise<readonly string[]> | undefined;
  const directories = async (instance: LockedInstance): Promise<readonly string[]> => {
    if (manager === "npm") return [join(projectRoot, instance.key)];
    folders ??= files.list(store).then(
      (entries) => entries.map((entry) => entry.name),
      () => [],
    );
    const prefix = `${instance.name.replace("/", "+")}@${instance.version}`;
    return (await folders)
      .filter((name) => name === prefix || name.startsWith(`${prefix}_`))
      .map((name) => join(store, name, "node_modules", instance.name));
  };
  return async (instance) => {
    for (const dir of await directories(instance))
      if ((await versionAt(files, dir)) === instance.version) return { files, dir };
    return undefined;
  };
}

/** How long the registry may take to answer one archive, its body included. */
const REGISTRY_TIMEOUT_MS = 30_000;

/**
 * Registry archives by the lockfile's integrity, asked last: an entry without one is not held, and
 * a registry that does not answer, refuses, or sends other bytes refuses the build saying which.
 */
export function registryPackages(fetchArchive: typeof fetch): PackageSource {
  return async (instance) => {
    const { name, version, integrity } = instance;
    if (integrity === null || instance.resolved?.startsWith("file:")) return undefined;
    const base = name.slice(name.lastIndexOf("/") + 1);
    const url = instance.resolved ?? `${REGISTRY}${name}/-/${base}-${version}.tgz`;
    const from = `which the project does not install and ${new URL(url).host}`;
    let archive: Uint8Array;
    try {
      const response = await fetchArchive(url, {
        signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
      });
      if (!response.ok)
        throw packageUnavailable(
          name,
          version,
          `${from} refused with HTTP ${String(response.status)}`,
        );
      archive = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      if (error instanceof CloudflareDeployError) throw error;
      throw packageUnavailable(name, version, `${from} did not send; deploy again`);
    }
    if (!(await checkIntegrity(archive, integrity)).ok)
      throw packageUnavailable(
        name,
        version,
        `${from} sent with bytes that fail the lockfile's integrity`,
      );
    const tar = await gunzip(archive);
    if (tar === null) return undefined;
    let unpacked: ReturnType<typeof untar>;
    try {
      unpacked = untar(tar, name, version);
    } catch (error) {
      // The bundler would turn any other error into an uncoded failure.
      if (!(error instanceof DependencyRefusal)) throw error;
      throw packageUnavailable(
        name,
        version,
        `${from} sent as an archive Karst cannot unpack (${error.diagnostic.code})`,
      );
    }
    const store = memoryFileStore(
      Object.fromEntries(unpacked.map((file) => [`/package/${file.path}`, file.bytes])),
    );
    return { files: store, dir: "/package" };
  };
}

/** Builds `tree` in this thread on the project's install. */
export async function buildNatively(
  projectRoot: string,
  tree: ReadonlyMap<string, Uint8Array>,
  facts: DeployBuildFactsV1,
  fetchArchive: typeof fetch = fetch,
): Promise<CloudflareWorkerBuildV1> {
  const lock = exportLock(tree);
  const files = packageView(tree, lock, [
    treeArchives(tree),
    projectPackages(diskFileStore(), projectRoot, lock.manager),
    registryPackages(fetchArchive),
  ]);
  return buildCloudflareWorker({
    tree,
    files,
    root: BUILD_ROOT,
    tools: await nativeBuildTools(projectRoot),
    facts,
  });
}
