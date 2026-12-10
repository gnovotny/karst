import {
  COLLECTION_OPERATION_NAMES,
  resolveCollectionOperationImports,
  resolveDatabaseImports,
  type CollectionOperationImport,
} from "@karst/db";
import {
  letHoldsOnlyPrimitives,
  type CapabilityImport,
  type DrizzleOperatorImport,
  type ProjectFunctionImport,
  type TableImport,
} from "@karst/nf-effects";
import type { ImportBinding } from "@karst/nf-transform";
import {
  AS_SYSTEM_CAPABILITY_PATH,
  RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER,
  RESERVED_CAPABILITY_PATH_BY_SPECIFIER,
  isReservedCapabilityBinding,
} from "@karst/nf-transform/project";
import { resolveSpecifier, moduleStatements } from "@karst/nf-core";
import { declarationLocalNames, type EntityStatement } from "@karst/nf-core";
import { FuncDecl, VarDecl } from "@karst/nf-core/nodes";

import { projectCollectionStatementsV1 } from "./entity-statement";
import type { DerivedProject } from "./project-derive";

/** One owner for converting reserved parse imports into runtime bindings. */
export function capabilityImportsOf(imports: ReadonlyArray<ImportBinding>): CapabilityImport[] {
  const out: CapabilityImport[] = [];
  for (const binding of imports) {
    if (
      binding.specifier === "karst/db" &&
      (binding.imported === "drizzle" ||
        binding.imported === "transaction" ||
        (COLLECTION_OPERATION_NAMES as readonly string[]).includes(binding.imported))
    ) {
      out.push(Object.freeze({ local: binding.local, path: Object.freeze(["db"]) }));
      continue;
    }
    if (binding.specifier === "karst/auth" && binding.imported === "asSystem") {
      out.push(Object.freeze({ local: binding.local, path: AS_SYSTEM_CAPABILITY_PATH }));
      continue;
    }
    const canonicalExport = RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER.get(binding.specifier);
    const path = RESERVED_CAPABILITY_PATH_BY_SPECIFIER.get(binding.specifier);
    if (canonicalExport === undefined || path === undefined) continue;
    if (!isReservedCapabilityBinding(binding.specifier, binding.imported)) continue;
    out.push(
      Object.freeze({
        local: binding.local,
        path,
        ...(binding.imported === "*" ? { namespaceExport: canonicalExport } : {}),
      }),
    );
  }
  return out;
}

const PROJECT_COLLECTIONS = new WeakMap<
  DerivedProject["files"],
  {
    readonly statements: readonly EntityStatement[];
    readonly generatedTables: readonly {
      readonly specifier: string;
      readonly exported: string;
      readonly entity: string;
    }[];
  }
>();

/**
 * The project's collection roster, derived once per module list rather than once per module or
 * per wrapper of that list.
 */
function projectCollectionsOf(project: Pick<DerivedProject, "files">) {
  let collections = PROJECT_COLLECTIONS.get(project.files);
  if (collections === undefined) {
    const roster = projectCollectionStatementsV1(project);
    collections = Object.freeze({
      statements: Object.freeze([...roster.values()]),
      generatedTables: Object.freeze(
        [...roster.keys()].map((name) =>
          Object.freeze({
            specifier: "karst/db/schema",
            exported: name,
            entity: name,
          }),
        ),
      ),
    });
    PROJECT_COLLECTIONS.set(project.files, collections);
  }
  return collections;
}

/** The project's complete collection roster, one array per module list. */
export function projectCollectionRosterV1(
  project: Pick<DerivedProject, "files">,
): readonly EntityStatement[] {
  return projectCollectionsOf(project).statements;
}

/**
 * What one module's table imports read of the collection roster: its `karst/db/schema` imports
 * resolved against the roster's names (a namespace import reads every name). Empty for a module
 * without such an import, whose table imports no roster change can alter.
 */
export function tableImportsKeyV1(
  project: Pick<DerivedProject, "files">,
  imports: ReadonlyArray<ImportBinding>,
): string {
  if (!imports.some((binding) => binding.specifier === "karst/db/schema")) return "";
  return JSON.stringify(databaseImportsOf(project, "", imports).tables);
}

function databaseImportsOf(
  project: Pick<DerivedProject, "files">,
  sourcePath: string,
  imports: ReadonlyArray<ImportBinding>,
): {
  readonly tables: readonly TableImport[];
  readonly operators: readonly DrizzleOperatorImport[];
} {
  void sourcePath;
  const resolved = resolveDatabaseImports(imports, projectCollectionsOf(project).generatedTables);
  return { tables: resolved.tables, operators: resolved.operators };
}

/** The table and Drizzle operator imports of one module: what off mode's reach filters. */
export function databaseImportAuthoritiesOf(
  project: Pick<DerivedProject, "files">,
  imports: ReadonlyArray<ImportBinding>,
): {
  readonly tableImports: readonly TableImport[];
  readonly drizzleOperatorImports: readonly DrizzleOperatorImport[];
} {
  const databaseImports = databaseImportsOf(project, "", imports);
  return {
    tableImports: databaseImports.tables,
    drizzleOperatorImports: databaseImports.operators,
  };
}

type ProjectFiles = Pick<DerivedProject, "files">;

type ProjectFile = DerivedProject["files"][number];

const MODULE_BINDINGS = new WeakMap<ProjectFile, ReadonlySet<string>>();

/** Top-level declaration names and import locals of one project module. */
function moduleBindingsOf(file: ProjectFile): ReadonlySet<string> {
  let names = MODULE_BINDINGS.get(file);
  if (names === undefined) {
    names = new Set([
      ...file.imports.map((binding) => binding.local),
      ...moduleStatements(file.module.nf).flatMap((node) => declarationLocalNames(node)),
    ]);
    MODULE_BINDINGS.set(file, names);
  }
  return names;
}

const PROJECT_FILES_BY_PATH = new WeakMap<
  ProjectFiles,
  {
    readonly byPath: ReadonlyMap<string, ProjectFile>;
    readonly knownPaths: ReadonlySet<string>;
  }
>();

/**
 * Imports that name an exported top-level function of another project module,
 * resolved to the module its specifier names. Effects analysis decides which of them it can instantiate.
 */
function projectFilesOf(project: ProjectFiles) {
  let files = PROJECT_FILES_BY_PATH.get(project);
  if (files === undefined) {
    const byPath = new Map(project.files.map((file) => [file.path, file] as const));
    files = { byPath, knownPaths: new Set(byPath.keys()) };
    PROJECT_FILES_BY_PATH.set(project, files);
  }
  return files;
}

function projectFunctionImportsOf(
  project: ProjectFiles,
  sourcePath: string,
  imports: ReadonlyArray<ImportBinding>,
): readonly ProjectFunctionImport[] {
  if (imports.length === 0) return [];
  const { byPath, knownPaths } = projectFilesOf(project);
  const out: ProjectFunctionImport[] = [];
  for (const binding of imports) {
    const target = resolveSpecifier(sourcePath, binding.specifier, knownPaths);
    if (target === null) continue;
    const file = byPath.get(target);
    // A `function` declaration or a `const` binding of an arrow or function expression.
    const declaration =
      file === undefined
        ? undefined
        : moduleStatements(file.module.nf).find(
            (node) =>
              node.exported === true &&
              (FuncDecl.is(node)
                ? FuncDecl.name(node) === binding.imported
                : VarDecl.is(node) &&
                  declarationLocalNames(node)[0] === binding.imported &&
                  (VarDecl.init(node)?.kind === "Arrow" ||
                    VarDecl.init(node)?.kind === "FunctionExpr")),
          );
    if (file === undefined || declaration === undefined) continue;
    out.push(
      Object.freeze({
        local: binding.local,
        modulePath: target,
        exportName: binding.imported,
        declaration,
        moduleBindings: moduleBindingsOf(file),
      }),
    );
  }
  return out;
}

/**
 * Import locals bound to an exported `let` of another project module that may hold a non-primitive
 * value. The import manifest routes re-exports to the declaring module.
 */
function importedModuleCellsOf(
  project: ProjectFiles,
  sourcePath: string,
  imports: ReadonlyArray<ImportBinding>,
): readonly string[] {
  if (imports.length === 0) return [];
  const { byPath, knownPaths } = projectFilesOf(project);
  return imports.flatMap((binding) => {
    const target = resolveSpecifier(sourcePath, binding.specifier, knownPaths);
    const file = target === null ? undefined : byPath.get(target);
    const cell =
      file !== undefined &&
      moduleStatements(file.module.nf).some(
        (node) =>
          node.exported === true &&
          VarDecl.is(node) &&
          VarDecl.declKind(node) === "let" &&
          declarationLocalNames(node).includes(binding.imported),
      ) &&
      !letHoldsOnlyPrimitives(file.module.nf, binding.imported);
    return cell ? [binding.local] : [];
  });
}

/**
 * One decoder seam for import-derived effect authority. Session admission and
 * artifact construction consume this same projection.
 */
export function analysisImportAuthoritiesOf(
  project: Pick<DerivedProject, "files">,
  sourcePath: string,
  imports: ReadonlyArray<ImportBinding>,
): {
  readonly capabilityImports: readonly CapabilityImport[];
  readonly tableImports: readonly TableImport[];
  readonly drizzleOperatorImports: readonly DrizzleOperatorImport[];
  readonly collectionOperationImports: readonly CollectionOperationImport[];
  readonly collections: readonly EntityStatement[];
  readonly projectFunctionImports: readonly ProjectFunctionImport[];
  readonly importedModuleCells: readonly string[];
} {
  const databaseImports = databaseImportsOf(project, sourcePath, imports);
  const collections = [...projectCollectionsOf(project).statements];
  return {
    capabilityImports: capabilityImportsOf(imports),
    tableImports: databaseImports.tables,
    drizzleOperatorImports: databaseImports.operators,
    collectionOperationImports: resolveCollectionOperationImports(imports),
    collections,
    projectFunctionImports: projectFunctionImportsOf(project, sourcePath, imports),
    importedModuleCells: importedModuleCellsOf(project, sourcePath, imports),
  };
}
