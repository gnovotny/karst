import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildClientLibrary,
  type ClientLibraryAssemblyInputs,
  type ClientLibraryModule,
} from "../src/compile/library-bundle";
import { clientModuleUrl, ecosystemLibraryIdsHeader, releaseModuleUrl } from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import { FILE_ROUTE_FLAGS_MODULE_SOURCE } from "@karst/nf-transform";

import { ClientCompileError, type EmittedModule } from "../src/compile/contracts";
import { ecosystemSpecifiers, SOLID_CORE } from "../src/compile/ecosystem-specifiers";
import type { BuildEcosystemOptions } from "../src/compile/emit-revision";
import { installedJsxTransform } from "../src/compile/installed-packages";
import { rewriteSpecifiers } from "../src/compile/specifier-rewrite";

const ASSEMBLY_MODULE = pathToFileURL(
  join(import.meta.dirname, "../../karst/scripts/assemble-release.mjs"),
).href;
const fixtureRequire = createRequire(import.meta.url);

let clientLibrary: Promise<ClientLibraryModule> | undefined;

const SOLID_CORE_SPECIFIER =
  /^(?:solid-js|@solidjs\/signals|@solidjs\/web(?:\/server-functions(?:\/client)?)?)$/;
const SERVER_ONLY_SPECIFIER = /^@solidjs\/web\/server-functions\/server$/;

/**
 * Browser ecosystem builds: Solid core stays external (the library serves it), printed as
 * `libraryUrl` when given; the server-only Solid entry is empty, and Router `/fs` reads Karst's
 * generated file-route flags module.
 */
export function solidCoreExternalPlugin(libraryUrl?: string): import("esbuild").Plugin {
  return {
    name: "solid-core-external",
    setup(build) {
      build.onResolve({ filter: SOLID_CORE_SPECIFIER }, (args) => ({
        path: libraryUrl ?? args.path,
        external: true,
      }));
      build.onResolve({ filter: SERVER_ONLY_SPECIFIER }, (args) => ({
        path: args.path,
        namespace: "server-only",
      }));
      build.onLoad({ filter: /.*/, namespace: "server-only" }, () => ({
        contents: "export {};\n",
        loader: "js",
      }));
      build.onResolve({ filter: /^filesystem-routing\/flags$/ }, (args) => ({
        path: args.path,
        namespace: "file-route-flags",
      }));
      build.onLoad({ filter: /.*/, namespace: "file-route-flags" }, () => ({
        contents: FILE_ROUTE_FLAGS_MODULE_SOURCE,
        loader: "js",
      }));
    },
  };
}

const solidJsxPlugin = Object.freeze({
  name: "solid-jsx",
  setup(build: import("esbuild").PluginBuild) {
    build.onLoad({ filter: /\.[jt]sx$/ }, async (args) => ({
      contents: await installedJsxTransform(await readFile(args.path, "utf8"), args.path),
      loader: "js",
    }));
  },
});

/**
 * The bundle's static import sources are already the library URL; a bundle that still holds a
 * dynamic import is rewritten by the same pass that refuses unmapped specifiers.
 */
function ecosystemModuleCode(
  text: string,
  metafile: import("esbuild").Metafile,
  libraryUrl: string,
): string {
  if (text.includes("import(")) {
    const urls = new Map<string, string>([
      ...[...SOLID_CORE].map((specifier): [string, string] => [specifier, libraryUrl]),
      [libraryUrl, libraryUrl],
    ]);
    return rewriteSpecifiers(text, urls, "<ecosystem>").code;
  }
  for (const output of Object.values(metafile.outputs)) {
    for (const row of output.imports) {
      if (row.kind === "import-statement" && row.path !== libraryUrl) {
        throw new ClientCompileError(
          "<ecosystem>",
          "specifier",
          `unmapped bare specifier ${JSON.stringify(row.path)}`,
        );
      }
    }
  }
  return text.replace(/export default client =>/g, "export default (client) =>");
}

async function buildTestEcosystem(
  projectRoot: string,
  specifiers: readonly string[],
  installedGraphIdentity: `b3:${string}`,
  dev: boolean,
  libraryUrl: string,
  resolvers: readonly import("esbuild").Plugin[],
  exactNamespaces: boolean,
): Promise<EmittedModule> {
  const { build } = fixtureRequire("esbuild") as typeof import("esbuild");
  let result: import("esbuild").BuildResult<{ write: false; metafile: true }>;
  try {
    result = await build({
      stdin: {
        contents:
          specifiers.map((specifier) => `export * from ${JSON.stringify(specifier)};\n`).join("") +
          (exactNamespaces ? exactNamespacesExport(specifiers) : ""),
        sourcefile: "client-ecosystem-entry.js",
        resolveDir: projectRoot,
        loader: "js",
      },
      absWorkingDir: projectRoot,
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      minify: !dev,
      treeShaking: true,
      conditions: ["import", "browser"],
      define: { __DEV__: String(dev), __OBSERVE__: String(dev), __TEST__: "false" },
      plugins: [...resolvers, solidCoreExternalPlugin(libraryUrl), solidJsxPlugin],
      metafile: true,
      logLevel: "silent",
    });
  } catch (error) {
    throw new ClientCompileError(
      "<ecosystem>",
      "transpile",
      error instanceof Error ? error.message : String(error),
      error,
    );
  }
  const ids = Object.fromEntries(
    specifiers.map((specifier) => [
      specifier,
      hashCanonicalId(
        "b3:",
        new TextEncoder().encode(
          JSON.stringify({
            domain: "karst-ecosystem-library-v1",
            specifier,
            installedGraphIdentity,
            libraryUrl,
            dev,
          }),
        ),
      ),
    ]),
  );
  const bytes = new TextEncoder().encode(
    ecosystemLibraryIdsHeader(ids) +
      ecosystemModuleCode(result.outputFiles[0]!.text, result.metafile, libraryUrl),
  );
  const hash = hashCanonicalId("b3:", bytes);
  return { bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() };
}

/**
 * The library link's exact root namespace table (`ECOSYSTEM_LIBRARY_NAMESPACES_EXPORT`), which an
 * interpreted client's host bindings read; the aggregate `export *` drops default exports.
 */
const exactNamespacesExport = (specifiers: readonly string[]): string =>
  specifiers
    .map((specifier, index) => `import * as __root${index} from ${JSON.stringify(specifier)};\n`)
    .join("") +
  `export const __karstEcosystemLibraryNamespacesV1 = Object.freeze({${specifiers
    .map((specifier, index) => `${JSON.stringify(specifier)}: __root${index}`)
    .join(", ")}});\n`;

/**
 * Test-only ecosystem builder: one esbuild build of the requested specifiers over the project's
 * real installed files, so every shared module exists once. Each builder memoizes its modules by
 * (specifiers, dev, library).
 */
export function testEcosystemBundleBuilder(
  projectRoot: string,
  installedGraphIdentity: `b3:${string}`,
  /** Resolve fixture specifiers the test project does not install (before the JSX transform). */
  resolvers: readonly import("esbuild").Plugin[] = [],
  /** Also export the exact root namespace table an interpreted client links against. */
  exactNamespaces = false,
): (options: BuildEcosystemOptions) => Promise<EmittedModule> {
  const cache = new Map<string, Promise<EmittedModule>>();
  return async (options) => {
    const specifiers = ecosystemSpecifiers(options.specifiers);
    if (specifiers.length === 0) {
      throw new ClientCompileError(
        "<ecosystem>",
        "transpile",
        "no non-Solid foreign specifiers to bundle",
      );
    }
    if (
      options.libraryUrl === undefined ||
      options.libraryHash === undefined ||
      releaseModuleUrl(options.libraryHash) !== options.libraryUrl
    ) {
      throw new ClientCompileError(
        "<ecosystem>",
        "transpile",
        "base library hash and URL are required",
      );
    }
    const key = JSON.stringify([options.dev, options.libraryHash, specifiers]);
    let built = cache.get(key);
    if (built === undefined) {
      built = buildTestEcosystem(
        projectRoot,
        specifiers,
        installedGraphIdentity,
        options.dev,
        options.libraryUrl,
        resolvers,
        exactNamespaces,
      );
      built.catch(() => cache.delete(key));
      cache.set(key, built);
    }
    const module = await built;
    return Object.freeze({
      ...module,
      bytes: Uint8Array.from(module.bytes),
      map: Uint8Array.from(module.map),
    });
  };
}

/** Immutable client-library fixture built from the same release-owned runtime inputs. */
export function frozenClientLibraryFixture(): Promise<ClientLibraryModule> {
  clientLibrary ??= clientLibraryAssemblyFixture().then((inputs) =>
    buildClientLibrary({ dev: false, inputs }),
  );
  return clientLibrary;
}

let ecosystemModule: Promise<EmittedModule> | undefined;

/** Immutable real-router fixture built through the test ecosystem builder. */
export async function frozenEcosystemModuleFixture(): Promise<EmittedModule> {
  ecosystemModule ??= (async () => {
    const library = await frozenClientLibraryFixture();
    const lockBytes = await readFile(join(import.meta.dirname, "../../../pnpm-lock.yaml"));
    const installedGraphIdentity = hashCanonicalId("b3:", lockBytes);
    return testEcosystemBundleBuilder(
      join(import.meta.dirname, ".."),
      installedGraphIdentity,
    )({
      specifiers: ["@solidjs/router"],
      dev: false,
      libraryUrl: library.url,
      libraryHash: library.hash,
    });
  })();
  return ecosystemModule;
}

let assembly: Promise<ClientLibraryAssemblyInputs> | undefined;

function runAssemblyEval(source: string, staging: string): Promise<void> {
  return new Promise<void>((resolve, reject) =>
    execFile(
      process.execPath,
      ["--input-type=module", "--eval", source, staging],
      { maxBuffer: 64 * 1024 * 1024 },
      (error) => (error === null ? resolve() : reject(error)),
    ),
  );
}

/** Explicit generated runtime tree used only by builder/audit tests. */
export function clientLibraryAssemblyFixture(): Promise<ClientLibraryAssemblyInputs> {
  assembly ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-client-library-fixture-"));
    await runAssemblyEval(
      [
        `import { bundleClientExecutorRuntime, transpileSolidKernel } from ${JSON.stringify(ASSEMBLY_MODULE)};`,
        "await Promise.all([transpileSolidKernel(process.argv[1]), bundleClientExecutorRuntime(process.argv[1])]);",
      ].join("\n"),
      root,
    );
    const runtimeRoot = join(root, "dist/runtime");
    return Object.freeze({
      runtimeRoot,
      clientExecutorModule: join(runtimeRoot, "client-executor.js"),
    });
  })();
  return assembly;
}
