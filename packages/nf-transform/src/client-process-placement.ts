/**
 * Client placement of `process` (KST_CLIENT_READS_PROCESS). Client code has no
 * `process`: in the browser it is undefined, and a client component that server-side rendering
 * runs in the Node worker would read the host's whole environment, secrets included (#1193).
 *
 * Placement is a fact of the whole project: whether a module's top level runs in the browser
 * depends on its importers, and whether a helper is server-only depends on its callers. The gate
 * therefore runs this over the complete current project, cold and warm. A bounded normalization
 * sees only the edited modules and could neither refuse nor admit soundly.
 *
 * A `process` reference is server-placed, and admitted, when it runs only on the server:
 * - inside the body of a `"use server"` function;
 * - inside a top-level function or class only server function bodies and HTTP handlers reach (the
 *   KST_SERVER_FUNCTION_INVALID placement owner, `serverOnlyHelperOfV1`), HTTP handlers included; a class's heritage
 *   and static field initializers run at module evaluation, outside it;
 * - in a `"use server"` module, which the browser reaches only through server references;
 * - in a module only server code loads: one reached from `"use server"` modules and route files
 *   that hold HTTP handlers and no page, and from no client module;
 * - in a declaration a mixed route file's browser projection omits (its handlers and what only
 *   they read).
 * Every other reference is client code. A module declaring a component or a default export is
 * always a client module (it can be the client entry or a page), and so is a module no server
 * module loads.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import { DynamicImport, ImportDecl, SideEffectImport } from "@karst/nf-core/nodes";
import {
  forEachRuntimeChild,
  HTTP_METHOD_EXPORT_NAMES,
  declarationLocalNames,
  isServerModule,
  moduleStatements,
  projectPathSet,
  resolveSpecifier,
  type DeclIndex,
  type NormNode,
  type RoutingConfigurationV1,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import { fileRouteMixedClientProjectionV1 } from "./file-route-client-projection";
import {
  processReferencesV1,
  serverOnlyHelperOfV1,
  type ProcessReferenceV1,
  type ServerOperationAdmissionFile,
} from "./server-operation-admission";

/** The first client-placed `process` reference of one module. */
export interface ClientProcessReferenceV1 {
  readonly modulePath: string;
  readonly form: string;
  /** The top-level declaration holding it; absent at module scope. */
  readonly declaration?: string;
}

const METHODS: ReadonlySet<string> = new Set(HTTP_METHOD_EXPORT_NAMES);

interface ModuleShapeV1 {
  /** Holds a component or a default export: a possible client entry or page. */
  readonly entryCandidate: boolean;
  /** Exports an HTTP method name (by declaration or re-export). */
  readonly methods: boolean;
  readonly sideEffectTargets: readonly string[];
  readonly reExportTargets: readonly string[];
  readonly dynamicSpecifiers: readonly string[];
}

const SHAPES = new WeakMap<NormNode, ModuleShapeV1>();

function shapeOf(module: NormNode): ModuleShapeV1 {
  const cached = SHAPES.get(module);
  if (cached !== undefined) return cached;
  let entryCandidate = false;
  let methods = false;
  const sideEffectTargets: string[] = [];
  const reExportTargets: string[] = [];
  const dynamicSpecifiers: string[] = [];
  for (const statement of moduleStatements(module)) {
    if (statement.kind === "ComponentDecl" || statement.defaultExport === true)
      entryCandidate = true;
    if (SideEffectImport.is(statement) && SideEffectImport.targetKind(statement) === "project") {
      sideEffectTargets.push(SideEffectImport.target(statement));
    }
    if (statement.exported !== true) continue;
    if (ImportDecl.is(statement)) {
      if (ImportDecl.targetKind(statement) === "project")
        reExportTargets.push(ImportDecl.target(statement));
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (METHODS.has(ImportDecl.bindingLocal(statement, index))) methods = true;
      }
    } else if (declarationLocalNames(statement).some((name) => METHODS.has(name))) {
      methods = true;
    }
  }
  const walk = (node: NormNode): void => {
    if (DynamicImport.is(node)) {
      const specifier = constantImportSpecifierV1(module, node);
      if (specifier !== undefined) dynamicSpecifiers.push(specifier);
    }
    forEachRuntimeChild(node, walk);
  };
  walk(module);
  const shape = Object.freeze({
    entryCandidate,
    methods,
    sideEffectTargets,
    reExportTargets,
    dynamicSpecifiers,
  });
  SHAPES.set(module, shape);
  return shape;
}

/**
 * The first client-placed `process` reference of each module that has one, in path order.
 * `index` is read only when a reference sits in a top-level function or class of a client module,
 * to ask whether only server code reaches it.
 */
export function clientProcessReferencesV1(
  files: readonly ServerOperationAdmissionFile[],
  index: () => DeclIndex,
  routing: RoutingConfigurationV1 | undefined,
): readonly ClientProcessReferenceV1[] {
  const candidates = new Map<string, readonly ProcessReferenceV1[]>();
  for (const file of files) {
    const references = processReferencesV1(file.module).filter((row) => !row.serverBody);
    if (references.length > 0) candidates.set(file.path, references);
  }
  if (candidates.size === 0) return [];

  const byPath = new Map(files.map((file) => [file.path, file]));
  const known = projectPathSet(files);
  const resolve = (from: string, specifier: string) => resolveSpecifier(from, specifier, known);
  const useServer = (path: string) => isServerModule(byPath.get(path)!.module);
  const routeFile = (path: string) =>
    routing !== undefined && path.startsWith(`${routing.directory}/`);
  // A mixed route file under file pages: the browser omits its handlers and what only they read.
  const mixed = (path: string) =>
    routeFile(path) && routing!.pages === "files"
      ? fileRouteMixedClientProjectionV1(byPath.get(path)!.module as NormNode)
      : undefined;
  const edges = (path: string, client: boolean): string[] => {
    const file = byPath.get(path)!;
    const shape = shapeOf(file.module as NormNode);
    const omitted = client ? mixed(path)?.omittedImportLocals : undefined;
    const targets: string[] = [];
    for (const row of file.imports ?? []) {
      const target = omitted?.has(row.local) === true ? null : resolve(path, row.specifier);
      if (target !== null) targets.push(target);
    }
    targets.push(...shape.sideEffectTargets);
    for (const specifier of shape.dynamicSpecifiers) {
      const target = resolve(path, specifier);
      if (target === null) continue;
      targets.push(target);
      // `import()` reads every export, so the modules a re-export names load too.
      const reExported = byPath.get(target);
      if (reExported !== undefined)
        targets.push(...shapeOf(reExported.module as NormNode).reExportTargets);
    }
    // The server code keeps re-exports for module initialization; the client links each
    // binding's declaring module instead.
    if (!client) targets.push(...shape.reExportTargets);
    return targets.filter((target) => byPath.has(target));
  };
  const close = (roots: Iterable<string>, client: boolean): ReadonlySet<string> => {
    const reached = new Set<string>();
    const pending: string[] = [];
    const visit = (path: string) => {
      if (reached.has(path) || (client && useServer(path))) return;
      reached.add(path);
      pending.push(path);
    };
    for (const root of roots) visit(root);
    while (pending.length > 0) for (const target of edges(pending.pop()!, client)) visit(target);
    return reached;
  };
  const server = close(
    files.flatMap((file) => {
      const shape = shapeOf(file.module as NormNode);
      return useServer(file.path) ||
        (routeFile(file.path) && shape.methods && !shape.entryCandidate)
        ? [file.path]
        : [];
    }),
    false,
  );
  const client = close(
    files.flatMap((file) =>
      !server.has(file.path) || shapeOf(file.module as NormNode).entryCandidate ? [file.path] : [],
    ),
    true,
  );

  let serverOnlyHelper: ((path: string, name: string) => boolean) | undefined;
  const refused: ClientProcessReferenceV1[] = [];
  for (const path of [...candidates.keys()].sort(canonicalBytewiseCompare)) {
    if (!client.has(path)) continue;
    const omitted = mixed(path)?.omittedDeclarations;
    const reference = candidates.get(path)!.find((row) => {
      if (row.declaration !== undefined && omitted?.has(row.declaration) === true) return false;
      if (!row.helperBody || row.declaration === undefined) return true;
      serverOnlyHelper ??= serverOnlyHelperOfV1(files, index(), routing);
      return !serverOnlyHelper(path, row.declaration);
    });
    if (reference === undefined) continue;
    refused.push(
      Object.freeze({
        modulePath: path,
        form: reference.form,
        ...(reference.declaration === undefined ? {} : { declaration: reference.declaration }),
      }),
    );
  }
  return Object.freeze(refused);
}
