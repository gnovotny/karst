import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import ts from "@typescript/typescript6";
import type { ExactFixturePackage } from "./project-dependencies-fixture.js";

const repo = join(import.meta.dirname, "../../..");

// These packages already come from the installed-authority fixture's exact browser graph.
const shared = new Set([
  "solid-js",
  "@solidjs/web",
  "@solidjs/signals",
  "@solidjs/router",
  "csstype",
  "seroval",
  "seroval-plugins",
]);

let donor:
  | Promise<{ files: ReadonlyMap<string, string>; packages: readonly ExactFixturePackage[] }>
  | undefined;

/** Release-emitted catalog declarations and their external type dependencies, never `any` stubs. */
export async function installTypedCatalogDeclarations(root: string) {
  const built = await (donor ??= (async () => {
    const { emitDeclarationTexts, catalogDeclarationGraph, declarationCompilerOptions } =
      await import("../../karst/scripts/assemble-release.mjs");
    const census = JSON.parse(
      readFileSync(join(repo, "packages/karst/release-input-census.json"), "utf8"),
    );
    const row = census.projectExports.find(
      (row: { specifier: string }) => row.specifier === "karst/catalog",
    );
    const entry = join(repo, "packages/karst/src/exports/catalog.ts");
    const { declarations } = await emitDeclarationTexts([entry]);
    const graph = catalogDeclarationGraph({
      entry,
      row,
      declarations,
      options: declarationCompilerOptions(),
    });
    const packages = new Map<string, ExactFixturePackage>();
    const seen = new Set<string>();
    const options = { ...declarationCompilerOptions(), paths: undefined };
    const visit = (specifier: string, from: string) => {
      const name = specifier.startsWith("@")
        ? specifier.split("/").slice(0, 2).join("/")
        : specifier.split("/")[0]!;
      if (shared.has(name)) return;
      const resolved = ts.resolveModuleName(specifier, from, options, ts.sys).resolvedModule;
      if (resolved === undefined)
        throw new Error(`Missing catalog type dependency ${specifier} from ${from}`);
      const file = realpathSync(resolved.resolvedFileName);
      if (seen.has(file)) return;
      seen.add(file);
      let packageRoot = dirname(file);
      while (!existsSync(join(packageRoot, "package.json"))) {
        const parent = dirname(packageRoot);
        if (parent === packageRoot) throw new Error(`No package for ${file}`);
        packageRoot = parent;
      }
      const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
      if (shared.has(manifest.name)) return;
      const prior = packages.get(manifest.name);
      if (prior !== undefined && prior.version !== manifest.version)
        throw new Error(
          `Conflicting catalog type dependency ${manifest.name}: ${prior.version}, ${manifest.version}`,
        );
      packages.set(manifest.name, {
        name: manifest.name,
        version: manifest.version,
        root: packageRoot,
        dependencies: manifest.dependencies,
        peerDependencies: manifest.peerDependencies,
      });
      const source = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
      for (const ref of source.importedFiles) visit(ref.fileName, file);
    };
    // Only declaration edges need installing: the runtime catalog is bundled by its own fixture.
    // Walk from each relocated module, resolving external imports at the original package.
    const from = join(repo, "packages/catalog/src/index.ts");
    for (const text of graph.files.values()) {
      for (const ref of ts.preProcessFile(text, true, true).importedFiles) {
        if (!ref.fileName.startsWith(".")) visit(ref.fileName, from);
      }
    }
    return { files: graph.files, packages: [...packages.values()] };
  })());
  const packageRoot = join(root, "node_modules/karst");
  for (const [path, text] of built.files) {
    const output = join(packageRoot, path);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(
      output,
      text +
        (path === "dist/catalog/index.d.ts"
          ? '\nexport { catalogVersion } from "./version.js";\n'
          : ""),
    );
  }
  const manifestPath = join(packageRoot, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const dependencies = {
    ...manifest.dependencies,
    ...Object.fromEntries(built.packages.map((row) => [row.name, row.version])),
  };
  await writeFile(manifestPath, JSON.stringify({ ...manifest, dependencies }));
  return {
    packages: built.packages,
    edges: { dependencies, peerDependencies: manifest.peerDependencies },
  };
}
