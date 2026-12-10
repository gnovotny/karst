import {
  assemblyRecordNodeV1,
  collectScopeBindings,
  lazyRouteRowsOfModuleV1,
  makeNode,
  moduleCodeStatementsV1,
  plainRelativeSpecifier,
  replaceLiteralV1,
  resolveSpecifier,
  routeImportBindingV1,
  type DeclNode,
  type NfProjectEnvelope,
  type NormNode,
} from "@karst/nf-core";
import { Ident, ImportDecl, Module } from "@karst/nf-core/nodes";
import { ClientCompileError } from "./contracts";

type File = NfProjectEnvelope["files"][number];

const VIEWS = new WeakMap<
  File["module"],
  Map<string, { readonly key: string; readonly file: File }>
>();

/**
 * The interpreted view of a module's lazy rows, before ownership and import binding: each
 * `lazy(() => import("./page"))` a route row names (`lazyRouteRowsOfModuleV1`: inline, or as the
 * `const` the row names) is replaced by a generated import binding of the export it loads, so the
 * row mounts that page's component as `component: Page` with a static import does, and the
 * interpreter runs no `lazy` or `import()`. A target that does not resolve stays: the gate refuses
 * that row (KST_ROUTER_ROOT_CONFLICT `unread-rows`). Authored statements keep their positions; canonical source
 * stays untouched. A body edit elsewhere reuses this view.
 */
export function lazyRouteRowsView(
  file: File,
  moduleAt: (path: string) => File["module"] | undefined,
): File {
  const calls = lazyRouteRowsOfModuleV1(file.module as DeclNode, () => file.imports);
  if (calls.length === 0) return file;
  const paths = { has: (path: string) => moduleAt(path) !== undefined };
  const targets = calls.map((call) => {
    const target = resolveSpecifier(file.path, call.specifier, paths);
    return target === null
      ? null
      : ([
          routeImportBindingV1(target, call.exportName, moduleAt) ?? target,
          call.exportName,
        ] as const);
  });
  const key = JSON.stringify([targets, file.imports]);
  let byPath = VIEWS.get(file.module);
  if (byPath === undefined) VIEWS.set(file.module, (byPath = new Map()));
  const cached = byPath.get(file.path);
  if (cached?.key === key) return cached.file;
  const module = file.module;
  if (!Module.is(module))
    throw new ClientCompileError(file.path, "transform", "lazy route source is not a module");
  const occupied = new Set([
    ...collectScopeBindings(module),
    ...file.imports.map((row) => row.local),
  ]);
  const imports = [...file.imports];
  const declarations: NormNode[] = [];
  const locals = new Map<string, string>();
  const statements: NormNode[] = [...moduleCodeStatementsV1(module)];
  calls.forEach((call, index) => {
    const target = targets[index];
    if (target === null || target === undefined) return;
    const [path, exported] = target;
    const binding = `${path}\0${exported}`;
    let local = locals.get(binding);
    if (local === undefined) {
      const stem = `_$lazyRoute_${path.replace(/[^A-Za-z0-9]/gu, (char) => `_${char.codePointAt(0)!.toString(16)}_`)}_${exported}`;
      local = stem;
      for (let suffix = 1; occupied.has(local); suffix++) local = `${stem}${suffix}`;
      occupied.add(local);
      locals.set(binding, local);
      imports.push({
        specifier: plainRelativeSpecifier(file.path, path),
        imported: exported,
        local,
      });
      declarations.push(ImportDecl.build(["project", path, "value", exported, local], []));
    }
    const [statement, ...rest] = call.at as [number, ...number[]];
    statements[statement] = replaceLiteralV1(
      statements[statement]!,
      rest,
      Ident.build([local], []),
    );
  });
  const atoms = Module.serverDirective(module) ? ["server-module"] : [];
  for (let index = 0; index < Module.referenceCount(module); index++)
    atoms.push(Module.referenceKind(module, index), Module.referenceTarget(module, index));
  const record = assemblyRecordNodeV1(module);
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
