import { readdirSync, realpathSync } from "node:fs";
import { createRequire, flushCompileCache, getCompileCacheDir } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const COMPILE_WARM_STOP = `data:text/javascript,${encodeURIComponent('throw new Error("compile-cache-warm");')}`;

/**
 * The CommonJS modules that every start loads, each as a resolution chain: the first name resolves
 * from the release, each later one from the package before it, as the start resolves it. Linking
 * the release compiles its ES modules and the CommonJS files they import, but a `require` compiles
 * only when it runs, so these modules compile at the start unless the warm evaluates them.
 * Evaluating each entry compiles its `require` closure.
 */
const START_DEPENDENCIES: readonly (readonly string[])[] = [
  // The release's own TypeScript (`dist/typescript/`), which authoring requires on first use and
  // the Strada server child loads.
  ["#karst-typescript"],
  // The host child, which imports it.
  ["pg"],
  // The style scanner and optimizer, required by the release.
  ["@tailwindcss/oxide"],
  ["lightningcss"],
];

/**
 * Node's compile cache is keyed by module path, so a new project's first start compiles every
 * release module from source. When this process has the compile cache enabled, compile the
 * project's release modules into it without running them: each is imported behind a module that
 * throws, so linking compiles the graph and evaluation stops before any of it runs. Then evaluate
 * the start's CommonJS dependencies, which linking does not compile; one that does not resolve or
 * load is skipped.
 */
export async function warmInstalledReleaseCompileCache(releaseRoot: string): Promise<void> {
  if (getCompileCacheDir() === undefined) return;
  const dist = join(releaseRoot, "dist");
  const files = [dist, join(dist, "chunks")].flatMap((directory) => {
    try {
      return readdirSync(directory)
        .filter((name) => name.endsWith(".js"))
        .map((name) => join(directory, name));
    } catch {
      return [];
    }
  });
  for (const file of files) {
    const entry = `import ${JSON.stringify(COMPILE_WARM_STOP)};\nimport ${JSON.stringify(pathToFileURL(file).href)};\n`;
    // Every outcome is a rejection: the stop module's error, or a module that does not link.
    await import(`data:text/javascript,${encodeURIComponent(entry)}`).catch(() => undefined);
  }
  for (const chain of START_DEPENDENCIES) {
    let file = join(releaseRoot, "package.json");
    try {
      for (const name of chain) file = createRequire(file).resolve(name);
      await import(pathToFileURL(file).href);
    } catch {
      // Not installed, or it does not load: the start compiles it, as without the warm.
    }
  }
  flushCompileCache();
}

/** Creation and upgrade door: warm the compile cache with the release the project installed. */
export async function warmProjectReleaseCompileCache(projectRoot: string): Promise<void> {
  await warmInstalledReleaseCompileCache(
    realpathSync(join(resolve(projectRoot), "node_modules/karst")),
  );
}
