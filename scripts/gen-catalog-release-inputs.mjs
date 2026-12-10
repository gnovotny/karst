#!/usr/bin/env node
/**
 * Derive only the catalog-owned release census facts from the release build and declarations, and
 * check every other project export's hand-maintained runtime roster against its entry build.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { writeFileIfChanged } from "./write-if-changed.mjs";
import {
  assertRuntimeExportRoster,
  catalogDeclarationFiles,
  declarationCompilerOptions,
  emitDeclarationTexts,
  projectExportBuildOptions,
  projectExportEntry,
  REPO_ROOT,
} from "../packages/karst/scripts/assemble-release.mjs";

const CENSUS_PATH = join(REPO_ROOT, "packages/karst/release-input-census.json");
const requireFromPackage = createRequire(join(REPO_ROOT, "packages/karst/package.json"));
const ts = requireFromPackage("@typescript/typescript6");
const { build } = requireFromPackage("esbuild");
const RULE = "emitted-public-js-or-type-reference";
/** The one other rule that may own a catalog dependency: an installed package kept external. */
const INSTALLED_RULE = "installed-file-tree-access";
const compare = (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right));
const sortedUnique = (values) => [...new Set(values)].sort(compare);
const packageName = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

function catalogRow(census) {
  const row = census.projectExports.find(({ specifier }) => specifier === "karst/catalog");
  if (row === undefined) throw new TypeError("release census is missing karst/catalog");
  return row;
}

/** Workspace Solid is an implementation alias; the installed release selects the Solid catalog pin. */
export function catalogInstalledVersion(name, lock, solidCatalog) {
  const dependency = lock.importers?.["packages/catalog"]?.dependencies?.[name];
  if (dependency === undefined)
    throw new TypeError(`catalog lockfile importer is missing ${name}; run pnpm install`);
  const version =
    name === "solid-js" && dependency.version.startsWith("link:")
      ? solidCatalog[name]
      : dependency.version.split("(")[0];
  if (
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(version)
  ) {
    throw new TypeError(
      `catalog lockfile importer has no exact installed version for ${name}: ${version}`,
    );
  }
  return version;
}

/**
 * Preserve other release owners and replace/remove catalog rows in their current positions. A
 * runtime-only catalog dependency the release must keep external, rather than bundle, is an
 * `installed-file-tree-access` row: the catalog reaches it through that row, so the row stays when
 * the derived version matches. A row of any other rule conflicts.
 */
export function mergeCatalogDependencies(census, catalogNames, dependencies) {
  const otherReferences = new Set(
    census.projectExports
      .filter(({ specifier }) => specifier !== "karst/catalog")
      .flatMap(({ emittedPackageReferences }) => emittedPackageReferences),
  );
  const candidates = new Set([...catalogNames, ...catalogRow(census).emittedPackageReferences]);
  const pending = new Map(dependencies.map((row) => [row.name, row]));
  const rows = [];
  for (const row of census.exactInstalledDependencies) {
    const derived = pending.get(row.name);
    if (derived !== undefined) {
      if (row.rule !== RULE && (row.rule !== INSTALLED_RULE || row.version !== derived.version))
        throw new TypeError(
          `catalog dependency ${row.name}@${derived.version} conflicts with release rule ${row.rule} at ${row.version}`,
        );
      rows.push(row.rule === RULE ? derived : row);
      pending.delete(row.name);
    } else if (!candidates.has(row.name) || otherReferences.has(row.name) || row.rule !== RULE) {
      rows.push(row);
    }
  }
  return [...rows, ...pending.values()];
}

export async function collectCatalogReleaseInputs(census) {
  const row = catalogRow(census);
  const entry = join(REPO_ROOT, "packages/karst/src/exports/catalog.ts");
  const options = declarationCompilerOptions();
  // The release's own emitter, so these facts describe the declaration bytes a release carries.
  const { declarations } = await emitDeclarationTexts([entry]);
  const declaration = declarations.get(entry);
  if (declaration === undefined) throw new TypeError("catalog declaration entry was not emitted");
  const source = ts.createSourceFile("catalog.d.ts", declaration, ts.ScriptTarget.Latest, true);
  const exported = (typeOnly) =>
    source.statements.flatMap((node) =>
      ts.isExportDeclaration(node) &&
      node.exportClause !== undefined &&
      ts.isNamedExports(node.exportClause)
        ? node.exportClause.elements
            .filter((element) => (node.isTypeOnly || element.isTypeOnly) === typeOnly)
            .map((element) => element.name.text)
        : [],
    );
  const declarationExports = exported(false);
  const typeExports = sortedUnique(exported(true));
  const graph = catalogDeclarationFiles({
    entry,
    row: { ...row, runtimeExports: declarationExports, typeExports },
    declarations,
    options,
  });
  const [manifest, lock, workspace] = await Promise.all([
    readFile(join(REPO_ROOT, "packages/catalog/package.json"), "utf8").then(JSON.parse),
    readFile(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8").then(parse),
    readFile(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf8").then(parse),
  ]);
  const catalogNames = Object.keys(manifest.dependencies);
  const catalogCandidates = new Set([...catalogNames, ...row.emittedPackageReferences]);
  const otherReferences = new Set(
    census.projectExports
      .filter(({ specifier }) => specifier !== "karst/catalog")
      .flatMap(({ emittedPackageReferences }) => emittedPackageReferences),
  );
  // Recover externals from emitted declarations, independently of the rows being checked.
  // Otherwise deleting cmdk-solid would bundle it and falsely pass the missing-row check.
  // Runtime-only dependencies keep the release's existing bundled policy.
  const exactInstalledDependencies = [
    ...census.exactInstalledDependencies.filter(
      ({ name, rule }) =>
        !catalogCandidates.has(name) || otherReferences.has(name) || rule !== RULE,
    ),
    ...graph.references.map((name) => ({ name })),
  ];
  const result = await build({
    ...projectExportBuildOptions(
      { ...census, exactInstalledDependencies },
      row,
      entry,
      join(REPO_ROOT, ".catalog-census.js"),
    ),
    write: false,
  });
  const outputs = Object.values(result.metafile.outputs);
  const runtimeExports = sortedUnique(outputs.flatMap((output) => output.exports));
  const reached = sortedUnique([
    ...graph.references,
    ...outputs.flatMap((output) =>
      output.imports.filter(({ external }) => external).map(({ path }) => packageName(path)),
    ),
  ]);
  const dependencies = reached.map((name) => ({
    name,
    version: catalogInstalledVersion(name, lock, workspace.catalogs.solid),
    rule: RULE,
  }));
  return {
    runtimeExports,
    typeExports,
    emittedPackageReferences: [...graph.references],
    exactInstalledDependencies: mergeCatalogDependencies(census, catalogNames, dependencies),
  };
}

export function checkCatalogReleaseInputs(census, generated) {
  const row = catalogRow(census);
  const failures = [];
  for (const field of ["runtimeExports", "typeExports", "emittedPackageReferences"]) {
    if (JSON.stringify(row[field]) !== JSON.stringify(generated[field])) {
      const missing = generated[field].filter((name) => !row[field].includes(name));
      const extra = row[field].filter((name) => !generated[field].includes(name));
      failures.push(
        `${field}: missing ${missing.join(", ") || "none"}; extra ${extra.join(", ") || "none"}; expected sorted order`,
      );
    }
  }
  const current = new Map(census.exactInstalledDependencies.map((row) => [row.name, row]));
  const wanted = new Map(generated.exactInstalledDependencies.map((row) => [row.name, row]));
  if (current.size !== census.exactInstalledDependencies.length)
    failures.push("exactInstalledDependencies: duplicate package rows");
  for (const [name, dependency] of wanted) {
    if (JSON.stringify(current.get(name)) !== JSON.stringify(dependency)) {
      failures.push(
        `exactInstalledDependencies: ${name} expected ${dependency.version} (${dependency.rule}), found ${current.get(name)?.version ?? "missing"}`,
      );
    }
  }
  for (const name of current.keys()) {
    if (!wanted.has(name)) failures.push(`exactInstalledDependencies: extra ${name}`);
  }
  if (failures.length > 0)
    throw new TypeError(
      `catalog release census drift: ${failures.join("; ")}; run pnpm catalog:regen`,
    );
}

/**
 * Release assembly refuses an export whose built runtime roster differs from its census row. The
 * catalog row is generated above; the other rows are maintained by hand, so check them here
 * instead of first failing inside a slow release-assembly fixture.
 */
export async function checkProjectExportRosters(census) {
  const failures = [];
  for (const row of census.projectExports) {
    if (row.specifier === "karst/catalog") continue;
    const result = await build({
      ...projectExportBuildOptions(
        census,
        row,
        await projectExportEntry(row.specifier),
        join(REPO_ROOT, ".project-export-roster.js"),
      ),
      write: false,
    });
    try {
      assertRuntimeExportRoster(
        row.specifier,
        row.runtimeExports,
        Object.values(result.metafile.outputs).flatMap((output) => output.exports),
      );
    } catch (error) {
      failures.push(error.message);
    }
  }
  if (failures.length > 0) {
    throw new TypeError(
      `release census drift: ${failures.join("; ")}; edit packages/karst/release-input-census.json`,
    );
  }
}

export async function generateCatalogReleaseInputs({ check = false } = {}) {
  const census = JSON.parse(await readFile(CENSUS_PATH, "utf8"));
  await checkProjectExportRosters(census);
  const generated = await collectCatalogReleaseInputs(census);
  if (check) checkCatalogReleaseInputs(census, generated);
  else {
    Object.assign(catalogRow(census), {
      runtimeExports: generated.runtimeExports,
      typeExports: generated.typeExports,
      emittedPackageReferences: generated.emittedPackageReferences,
    });
    census.exactInstalledDependencies = generated.exactInstalledDependencies;
    writeFileIfChanged(CENSUS_PATH, `${JSON.stringify(census, null, 2)}\n`);
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    process.stderr.write("usage: node scripts/gen-catalog-release-inputs.mjs [--check]\n");
    process.exitCode = 2;
  } else {
    generateCatalogReleaseInputs({ check: args[0] === "--check" }).then(
      () =>
        process.stdout.write(
          `catalog release inputs ${args[0] === "--check" ? "checked" : "generated"}\n`,
        ),
      (error) => {
        process.stderr.write(
          `catalog-release-inputs: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        process.exitCode = 1;
      },
    );
  }
}
