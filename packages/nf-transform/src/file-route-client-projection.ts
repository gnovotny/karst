/**
 * The browser projection of a mixed route file: a file page that also
 * exports HTTP methods. Upstream imports such a file once per export subset (`?pick=default` in
 * the browser, `?pick=GET` on the server) and tree-shakes each; Karst keeps one module instance
 * per environment and omits from the browser exactly what upstream's client pick removes: the
 * method exports, and every top-level declaration and import binding that only they reach.
 *
 * Kept, as upstream keeps them: every other export, statements that declare nothing (module
 * initialization), declarations nothing references, side-effect imports and import bindings no
 * code references. A declaration only the handlers reference is omitted even when its
 * initializer has effects, because upstream's sweep removes it too.
 */
import {
  collectDeclFreeReferences,
  collectFreeReferenceSites,
  declarationLocalNames,
  forEachRuntimeChild,
  moduleStatements,
  resolveSpecifier,
  type FreeRefNode,
  type NormNode,
  type RoutingConfigurationV1,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import {
  DynamicImport,
  Element,
  FuncDecl,
  ImportDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  NamespaceImportDecl,
  SideEffectImport,
  VarDecl,
} from "@karst/nf-core/nodes";
import { FILE_ROUTE_HTTP_METHODS, isFileRouteModulePathV1 } from "./native-facts-file-routes";
import type { NormFile, NormProject } from "./project";

export interface FileRouteMixedClientProjectionV1 {
  /** The module's HTTP method exports, in upstream order. */
  readonly methods: readonly string[];
  /** Top-level declaration names the browser omits: the handlers and what only they reach. */
  readonly omittedDeclarations: ReadonlySet<string>;
  /** Local names of non-exported value import bindings only omitted declarations read. */
  readonly omittedImportLocals: ReadonlySet<string>;
  /** Literal `import()` specifiers of kept statements; an omitted statement's never load in the browser. */
  readonly keptDynamicImports: readonly string[];
  /**
   * Method exports the kept code reads (the page, other exports or module initialization).
   * Upstream would keep them in the browser; Karst refuses the module (KST_ROUTE_EXPORTS_INVALID `page-reference`).
   */
  readonly referencedMethods: readonly string[];
}

const METHODS: ReadonlySet<string> = new Set(FILE_ROUTE_HTTP_METHODS);

/** Per module NF node: an unchanged module is never projected again. */
const PROJECTIONS = new WeakMap<NormNode, FileRouteMixedClientProjectionV1 | null>();

function isImportStatement(node: NormNode): boolean {
  return ImportDecl.is(node) || NamespaceImportDecl.is(node) || SideEffectImport.is(node);
}

/** Adds the root binding of each JSX component tag below `node` to `names`. */
function addComponentTags(node: NormNode, names: Set<string>): void {
  const walk = (child: NormNode): void => {
    if (Element.is(child)) {
      const tag = Element.tag(child);
      const root = tag.split(".")[0]!;
      if (tag.includes(".") || /^[A-Z]/u.test(root)) names.add(root);
    }
    forEachRuntimeChild(child, walk);
  };
  walk(node);
}

/** Free names a statement reads, JSX component tags included (their root binding). */
function statementReferences(node: NormNode): ReadonlySet<string> {
  const names = new Set(collectDeclFreeReferences(node));
  addComponentTags(node, names);
  return names;
}

function dynamicImports(module: NormNode, node: NormNode, into: string[]): void {
  const walk = (child: NormNode): void => {
    if (DynamicImport.is(child)) {
      const specifier = constantImportSpecifierV1(module, child);
      if (specifier !== undefined) into.push(specifier);
    }
    forEachRuntimeChild(child, walk);
  };
  walk(node);
}

/**
 * The browser projection of `module` when it is a mixed route file: it has a default export and
 * at least one HTTP method export. Undefined otherwise. The caller decides that the module is a
 * file page under `pages: "files"`.
 */
export function fileRouteMixedClientProjectionV1(
  module: NormNode,
): FileRouteMixedClientProjectionV1 | undefined {
  const cached = PROJECTIONS.get(module);
  if (cached !== undefined) return cached ?? undefined;
  const projection = project(module);
  PROJECTIONS.set(module, projection ?? null);
  return projection;
}

function project(module: NormNode): FileRouteMixedClientProjectionV1 | undefined {
  const statements = moduleStatements(module);
  let page = false;
  const methods = new Set<string>();
  for (const statement of statements) {
    if (statement.defaultExport === true) page = true;
    if (statement.exported !== true) continue;
    if (ImportDecl.is(statement)) {
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        const local = ImportDecl.bindingLocal(statement, index);
        if (local === "default") page = true;
        if (ImportDecl.bindingMode(statement, index) === "value" && METHODS.has(local))
          methods.add(local);
      }
    } else {
      for (const name of declarationLocalNames(statement)) if (METHODS.has(name)) methods.add(name);
    }
  }
  if (!page || methods.size === 0) return undefined;

  const declaring = new Map<string, number>();
  const references: (ReadonlySet<string> | undefined)[] = [];
  const referenced = new Set<string>();
  statements.forEach((statement, index) => {
    if (isImportStatement(statement)) return;
    const own = declarationLocalNames(statement);
    for (const name of own) declaring.set(name, index);
    const reads = new Set(
      [...statementReferences(statement)].filter((name) => !own.includes(name)),
    );
    references[index] = reads;
    for (const name of reads) referenced.add(name);
  });
  // Live roots: everything but the handlers that upstream's client pick does not sweep.
  const live = new Set<number>();
  const pending: number[] = [];
  statements.forEach((statement, index) => {
    if (references[index] === undefined) return;
    const own = declarationLocalNames(statement);
    if (statement.exported === true && own.some((name) => METHODS.has(name))) return;
    // A statement declaring a name nothing references stays, as upstream's sweep keeps that name.
    if (
      statement.exported === true ||
      statement.defaultExport === true ||
      own.length === 0 ||
      own.some((name) => !referenced.has(name))
    ) {
      live.add(index);
      pending.push(index);
    }
  });
  const liveReads = new Set<string>();
  while (pending.length > 0) {
    for (const name of references[pending.pop()!]!) {
      liveReads.add(name);
      const target = declaring.get(name);
      if (target === undefined || live.has(target)) continue;
      live.add(target);
      pending.push(target);
    }
  }
  const omittedDeclarations = new Set<string>();
  const keptDynamicImports: string[] = [];
  const referencedMethods = new Set<string>();
  statements.forEach((statement, index) => {
    if (references[index] === undefined) return;
    const own = declarationLocalNames(statement);
    // A handler is never kept, even when kept code reads it; the module refuses instead.
    if (statement.exported === true && own.some((name) => METHODS.has(name))) {
      for (const name of own) {
        omittedDeclarations.add(name);
        if (live.has(index) && METHODS.has(name)) referencedMethods.add(name);
      }
    } else if (live.has(index)) {
      dynamicImports(module, statement, keptDynamicImports);
    } else {
      for (const name of own) omittedDeclarations.add(name);
    }
  });
  const omittedImportLocals = new Set<string>();
  for (const statement of statements) {
    const locals =
      ImportDecl.is(statement) && statement.exported !== true
        ? Array.from({ length: ImportDecl.bindingCount(statement) }, (_, index) =>
            ImportDecl.bindingMode(statement, index) === "value"
              ? ImportDecl.bindingLocal(statement, index)
              : undefined,
          )
        : NamespaceImportDecl.is(statement) && NamespaceImportDecl.mode(statement) === "value"
          ? [NamespaceImportDecl.local(statement)]
          : [];
    for (const local of locals) {
      if (local !== undefined && referenced.has(local) && !liveReads.has(local))
        omittedImportLocals.add(local);
    }
  }
  return Object.freeze({
    methods: Object.freeze(FILE_ROUTE_HTTP_METHODS.filter((method) => methods.has(method))),
    omittedDeclarations,
    omittedImportLocals,
    keptDynamicImports: Object.freeze(keptDynamicImports),
    referencedMethods: Object.freeze(
      FILE_ROUTE_HTTP_METHODS.filter((method) => referencedMethods.has(method)),
    ),
  });
}

/** Per module NF node, as `PROJECTIONS`. */
const SERVER_BODY_IMPORT_LOCALS = new WeakMap<NormNode, ReadonlySet<string>>();
const NO_LOCALS: ReadonlySet<string> = new Set();

/**
 * Labels `"use server"` functions (a `"use server"` function declaration or callable, an inline
 * one, and a `"use server"` module's exported function value): their bodies run only on the
 * server, and the browser calls them remotely.
 */
function serverBodyOwnerOf(
  statements: readonly NormNode[],
): (node: FreeRefNode) => string | undefined {
  const values = new Set<FreeRefNode>();
  for (const statement of statements) {
    if (!VarDecl.is(statement) || !VarDecl.serverExport(statement)) continue;
    const init = VarDecl.init(statement);
    if (init !== undefined) values.add(init);
  }
  return (node) => {
    const nf = node as NormNode;
    if (values.has(node) || InlineServerFunction.is(nf) || InlineServerCallableDecl.is(nf))
      return "server";
    return FuncDecl.is(nf) && FuncDecl.serverTier(nf) ? "server" : undefined;
  };
}

/**
 * The local names of `module`'s non-exported value imports (named or namespace) that only
 * `"use server"` function bodies read: the browser runs none of those bodies, so it links none of
 * those imports. A binding no code reads, or one any other code reads (JSX tags included), is not
 * one of them. Derived once per module NF.
 */
export function serverBodyImportLocalsV1(module: NormNode): ReadonlySet<string> {
  const cached = SERVER_BODY_IMPORT_LOCALS.get(module);
  if (cached !== undefined) return cached;
  const statements = moduleStatements(module);
  const locals = new Set<string>();
  for (const statement of statements) {
    if (ImportDecl.is(statement) && statement.exported !== true) {
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (ImportDecl.bindingMode(statement, index) === "value")
          locals.add(ImportDecl.bindingLocal(statement, index));
      }
    } else if (
      NamespaceImportDecl.is(statement) &&
      NamespaceImportDecl.mode(statement) === "value"
    ) {
      locals.add(NamespaceImportDecl.local(statement));
    }
  }
  let result = NO_LOCALS;
  if (locals.size > 0) {
    // Without its imports, the module leaves every read of an import binding free.
    const body = statements.filter((statement) => !isImportStatement(statement));
    const sites = collectFreeReferenceSites(
      { kind: "Module", atoms: [], children: body as readonly FreeRefNode[] },
      { ownerOf: serverBodyOwnerOf(body) },
    );
    const server = new Set<string>();
    const client = new Set<string>();
    for (const site of sites) {
      if (locals.has(site.name)) (site.owner === undefined ? client : server).add(site.name);
    }
    if (server.size > 0) {
      // A component tag reads its binding wherever it is written.
      for (const statement of body) addComponentTags(statement, client);
      const only = [...server].filter((name) => !client.has(name));
      if (only.length > 0) result = new Set(only);
    }
  }
  SERVER_BODY_IMPORT_LOCALS.set(module, result);
  return result;
}

const CLIENT_FILES = new WeakMap<NormFile, NormFile>();

/**
 * `file` as the browser links it: a mixed route file under file pages loses the import-manifest
 * rows only its omitted handlers read, so no module or package only a handler uses is linked.
 * Every other file is returned unchanged; the result is stable per `file`.
 */
export function fileRouteClientFileV1(
  file: NormFile,
  routing: RoutingConfigurationV1 | undefined,
): NormFile {
  if (routing?.pages !== "files" || !isFileRouteModulePathV1(routing, file.path)) return file;
  const cached = CLIENT_FILES.get(file);
  if (cached !== undefined) return cached;
  const omitted = fileRouteMixedClientProjectionV1(file.nf)?.omittedImportLocals;
  const projected =
    omitted === undefined || !file.imports.some((binding) => omitted.has(binding.local))
      ? file
      : Object.freeze({
          ...file,
          imports: Object.freeze(file.imports.filter((binding) => !omitted.has(binding.local))),
        });
  CLIENT_FILES.set(file, projected);
  return projected;
}

/** Per file and dropped locals, so a projected file keeps its identity across compiles. */
const SERVER_BODY_CLIENT_FILES = new WeakMap<NormFile, Map<string, NormFile>>();

/**
 * `file` without the manifest rows of imports only its `"use server"` bodies read
 * (`serverBodyImportLocalsV1`) whose target module is server-only: the browser links nothing of
 * such a module.
 */
function withoutServerBodyImports(
  file: NormFile,
  serverOnly: ReadonlySet<string>,
  known: { has(path: string): boolean },
): NormFile {
  const locals = serverBodyImportLocalsV1(file.nf);
  if (locals.size === 0) return file;
  const dropped = file.imports.filter((binding) => {
    if (!locals.has(binding.local)) return false;
    const target = resolveSpecifier(file.path, binding.specifier, known);
    return target !== null && serverOnly.has(target);
  });
  if (dropped.length === 0) return file;
  const key = dropped.map((binding) => binding.local).join("\0");
  const byKey = SERVER_BODY_CLIENT_FILES.get(file) ?? new Map<string, NormFile>();
  SERVER_BODY_CLIENT_FILES.set(file, byKey);
  let projected = byKey.get(key);
  if (projected === undefined) {
    const omitted = new Set(dropped);
    projected = Object.freeze({
      ...file,
      imports: Object.freeze(file.imports.filter((binding) => !omitted.has(binding))),
    });
    byKey.set(key, projected);
  }
  return projected;
}

/**
 * The browser's view of `project`: without the `serverOnly` modules, with each mixed route file's
 * manifest projected by `fileRouteClientFileV1`, and without the manifest rows that link a
 * server-only module only from `"use server"` bodies.
 */
export function fileRouteClientProjectV1(
  project: NormProject,
  routing: RoutingConfigurationV1 | undefined,
  serverOnly: ReadonlySet<string> = new Set(),
): NormProject {
  if (routing?.pages !== "files" && serverOnly.size === 0) return project;
  // Built only when a file has an import only its server bodies read.
  let paths: ReadonlySet<string> | undefined;
  const known = {
    has: (path: string) => (paths ??= new Set(project.files.map((file) => file.path))).has(path),
  };
  let changed = false;
  const files: NormFile[] = [];
  for (const file of project.files) {
    if (serverOnly.has(file.path)) {
      changed = true;
      continue;
    }
    let projected = fileRouteClientFileV1(file, routing);
    if (serverOnly.size > 0) projected = withoutServerBodyImports(projected, serverOnly, known);
    if (projected !== file) changed = true;
    files.push(projected);
  }
  return changed ? Object.freeze({ ...project, files: Object.freeze(files) }) : project;
}
