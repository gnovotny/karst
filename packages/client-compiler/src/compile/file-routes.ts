import {
  assignContentIds,
  assemblyRecordNodeV1,
  collectScopeBindings,
  declarationLocalNames,
  makeNode,
  moduleCodeStatementsV1,
  moduleStatements,
  NO_CATALOG_RECORDS_V1,
  plainRelativeSpecifier,
  routeImportBindingV1,
  type NfProjectEnvelope,
} from "@karst/nf-core";
import { ImportDecl, Module } from "@karst/nf-core/nodes";
import {
  nativeFileRoutePagesV1,
  parseModuleToProto,
  type FileRouteInventoryV1,
} from "@karst/nf-transform";
import { ClientCompileError } from "./contracts";

type File = NfProjectEnvelope["files"][number];
const VIEWS = new WeakMap<
  File["module"],
  Map<string, { readonly key: string; readonly file: File }>
>();

/**
 * The slot that names file page `path`'s component in the generated manifest: its default-export
 * declaration; undefined when `module` declares none.
 */
export function fileRoutePageComponentSlotV1(
  path: string,
  module: File["module"] | undefined,
): string | undefined {
  const declaration =
    module === undefined
      ? undefined
      : moduleCodeStatementsV1(module).find((node) => node.defaultExport === true);
  const name = declaration === undefined ? undefined : declarationLocalNames(declaration)[0];
  return name === undefined ? undefined : `${path}#${name}`;
}

/**
 * The generated manifest belongs to the interpreted module, before ownership and import binding.
 * Page descriptors name the native slot bridge; configurations use the ordinary linker.
 * Compiled and interpreted pages retain their selected executors. Authored statements keep their
 * positions; canonical source stays untouched.
 * A body edit reuses the inventory and this view; changing the page structure rebuilds both.
 */
export function fileRoutesView(
  file: File,
  inventory: FileRouteInventoryV1 | undefined,
  moduleAt: (path: string) => File["module"] | undefined,
): File {
  if (
    inventory?.routing.pages !== "files" ||
    !file.imports.some((row) => row.specifier === "virtual:file-routes")
  )
    return file;
  const pages = nativeFileRoutePagesV1(inventory);
  const configurations = new Map(
    pages
      .filter((page) => page.config)
      .map(
        (page) =>
          [page.file, routeImportBindingV1(page.file, "route", moduleAt) ?? page.file] as const,
      ),
  );
  const components = new Map(
    pages.map((page) => {
      const slot = fileRoutePageComponentSlotV1(page.file, moduleAt(page.file));
      if (slot === undefined)
        throw new ClientCompileError(
          page.file,
          "transform",
          "file route has no default component declaration",
        );
      return [page.file, slot] as const;
    }),
  );
  const key = JSON.stringify([
    inventory.structureVersion,
    [...configurations],
    [...components],
    file.imports,
  ]);
  let byPath = VIEWS.get(file.module);
  if (byPath === undefined) VIEWS.set(file.module, (byPath = new Map()));
  const cached = byPath.get(file.path);
  if (cached?.key === key) return cached.file;
  const occupied = new Set([
    ...collectScopeBindings(file.module),
    ...file.imports.map((row) => row.local),
  ]);
  const pick = (stem: string): string => {
    let name = stem;
    for (let index = 1; occupied.has(name); index++) name = `${stem}${index}`;
    occupied.add(name);
    return name;
  };
  const imports = file.imports.filter((row) => row.specifier !== "virtual:file-routes");
  const declarations: File["module"][] = [];
  const reference = (path: string, exported: string): string => {
    const local = pick(
      `_$fileRoute_${path.replace(/[^A-Za-z0-9]/gu, (char) => `_${char.codePointAt(0)!.toString(16)}_`)}_${exported}`,
    );
    imports.push({ specifier: plainRelativeSpecifier(file.path, path), imported: exported, local });
    declarations.push(ImportDecl.build(["project", path, "value", exported, local], []));
    return local;
  };
  const children = new Map<string | null, (typeof pages)[number][]>();
  for (const page of pages)
    (children.get(page.parent) ?? children.set(page.parent, []).get(page.parent)!).push(page);
  const entry = (page: (typeof pages)[number]): string => {
    // A local mount identity within the installed project store. Sibling additions do not change
    // it; a rename or a change of page/layout role does. This is generated provenance, not a site.
    const mount = JSON.stringify({
      slot: components.get(page.file),
      key: [inventory.routing.directory, page.relFile, page.role],
    });
    const configPath = configurations.get(page.file);
    const config = configPath === undefined ? undefined : reference(configPath, "route");
    const nested = children.get(page.file) ?? [];
    // fileRoutes derives config; the host supplies the component through the descriptor's slot.
    // Importing the component here would add a second, external binding for compiled pages.
    return (
      `{ path: ${JSON.stringify(page.routePath)}, $component: { _$karstFileRoute: ${mount}, require: () => ({ default: undefined }) }` +
      (config === undefined ? "" : `, $$route: { require: () => ({ route: ${config} }) }`) +
      (nested.length === 0 ? "" : `, children: [${nested.map(entry).join(", ")}]`) +
      " }"
    );
  };
  const manifest = `[${(children.get(null) ?? []).map(entry).join(", ")}]`;
  const statements = moduleCodeStatementsV1(file.module).map((node) => {
    if (!ImportDecl.is(node) || ImportDecl.target(node) !== "virtual:file-routes") return node;
    const locals = Array.from({ length: ImportDecl.bindingCount(node) }, (_, index) =>
      ImportDecl.bindingLocal(node, index),
    );
    if (locals.length !== 1 || ImportDecl.bindingImported(node, 0) !== "pageRoutes") {
      throw new ClientCompileError(
        file.path,
        "transform",
        "generated file-route manifest requires one named pageRoutes binding",
      );
    }
    const generated = assignContentIds(
      // A generated manifest, which names no catalog record.
      parseModuleToProto(`const ${locals[0]} = ${manifest};`, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      }).proto,
    );
    return moduleStatements(generated)[0]!;
  });
  const record = assemblyRecordNodeV1(file.module);
  const module = file.module;
  if (!Module.is(module))
    throw new ClientCompileError(file.path, "transform", "file route source is not a module");
  const atoms = Module.serverDirective(module) ? ["server-module"] : [];
  for (let index = 0; index < Module.referenceCount(module); index++) {
    atoms.push(Module.referenceKind(module, index), Module.referenceTarget(module, index));
  }
  const result = Object.freeze({
    ...file,
    imports: Object.freeze(imports),
    module: makeNode("Module", atoms, [
      ...statements,
      ...declarations,
      ...(record === undefined ? [] : [record]),
    ]),
  });
  byPath.set(file.path, { key, file: result });
  return result;
}
