/**
 * Import routing: re-export chains and the derived import manifest. It reads module
 * statements through `moduleStatements`, so it lives apart from `import-target.ts`, which the
 * schema rules load before the generated shapes finish evaluating.
 */
import { declarationLocalNames, type DeclNode, moduleStatements } from "./decl-index";
import { jsxDirectiveNameV1 } from "./declaration-dependencies";
import { collectDeclFreeReferences, type FreeRefNode } from "./free-refs";
import {
  Attr,
  CollectionDecl,
  FuncDecl,
  ImportDecl,
  NamespaceImportDecl,
  RouterActionDeclaration,
  RouterQueryDeclaration,
  SideEffectImport,
} from "./generated/nodes.gen";
import { exactImportSpecifier, importTargetOf, plainRelativeSpecifier } from "./import-target";
import type { NodeLike } from "./schema/node-family";
import { forEachRuntimeChild } from "./schema/walk";
import { SERVER_FUNCTIONS_PACKAGE } from "./tier";

/** A node of a module tree, pre-hash or hashed. */
interface ImportTreeNode extends NodeLike {
  readonly exported?: boolean;
  readonly children: readonly ImportTreeNode[];
}

/** One value binding of the derived import manifest: the local, the export it names, and the routed specifier. */
export interface ImportManifestBindingV1 {
  readonly local: string;
  readonly imported: string;
  readonly specifier: string;
}

/**
 * Each module's re-exports, read once per module object: an exported name to the project module its
 * first exported `ImportDecl` naming it re-exports from, or null for another target kind. Module
 * trees are immutable, so the index is valid for the object's lifetime.
 */
const RE_EXPORTS = new WeakMap<ImportTreeNode, ReadonlyMap<string, string | null>>();

/** The project module an exported re-export of `name` in `module` names, null for another target, undefined without one. */
function reExportHop(module: ImportTreeNode, name: string): string | null | undefined {
  let reExports = RE_EXPORTS.get(module);
  if (reExports === undefined) {
    const index = new Map<string, string | null>();
    for (const statement of moduleStatements(module)) {
      if (!ImportDecl.is(statement) || statement.exported !== true) continue;
      const target =
        ImportDecl.targetKind(statement) === "project" ? ImportDecl.target(statement) : null;
      for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
        const imported = ImportDecl.bindingImported(statement, at);
        if (!index.has(imported)) index.set(imported, target);
      }
    }
    reExports = index;
    RE_EXPORTS.set(module, reExports);
  }
  return reExports.get(name);
}

/**
 * The module declaring `name` reached from project module `path` through exported `ImportDecl`
 * re-exports: the first module on the chain that does not re-export `name`. A hop outside
 * `moduleAt` ends the chain at that hop (its path is the best-known declaring module). Null on a
 * cycle or a hop to a non-project target. Routing is resolution, never identity.
 */
export function routeImportBindingV1(
  path: string,
  name: string,
  moduleAt: (path: string) => ImportTreeNode | undefined,
): string | null {
  return routeImportBindingHopsV1(path, name, moduleAt).declaring;
}

/**
 * {@link routeImportBindingV1} with the modules it read before the declaring one: `hops` lists,
 * in chain order, each module that re-exports `name` (starting with `path` when it does).
 */
export function routeImportBindingHopsV1(
  path: string,
  name: string,
  moduleAt: (path: string) => ImportTreeNode | undefined,
): { readonly declaring: string | null; readonly hops: readonly string[] } {
  const hops: string[] = [];
  for (let current = path; ;) {
    if (hops.includes(current)) return { declaring: null, hops };
    const module = moduleAt(current);
    if (module === undefined) return { declaring: current, hops };
    const next = reExportHop(module, name);
    if (next === undefined) return { declaring: current, hops };
    hops.push(current);
    if (next === null) return { declaring: null, hops };
    current = next;
  }
}

/**
 * The routed value-import manifest of one module, derived from its import nodes: one row per value
 * binding of a non-exported `ImportDecl` (`imported` its export name) and per value
 * `NamespaceImportDecl` (`imported: "*"`), in statement order, bindings in node order. A row's
 * specifier is `exactImportSpecifier` of its target, a project binding's target being the routed
 * declaring module. No row depends on which `.ts`/`.tsx` twins exist.
 */
export function deriveImportManifestV1(
  modulePath: string,
  module: ImportTreeNode,
  moduleAt: (path: string) => ImportTreeNode | undefined,
): readonly ImportManifestBindingV1[] {
  const rows: ImportManifestBindingV1[] = [];
  for (const statement of moduleStatements(module)) {
    if (statement.exported === true) continue;
    if (NamespaceImportDecl.is(statement)) {
      if (NamespaceImportDecl.mode(statement) === "value") {
        rows.push({
          local: NamespaceImportDecl.local(statement),
          imported: "*",
          specifier: exactImportSpecifier(importTargetOf(statement)!, modulePath),
        });
      }
      continue;
    }
    if (!ImportDecl.is(statement)) continue;
    const kind = ImportDecl.targetKind(statement);
    const target = ImportDecl.target(statement);
    for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
      if (ImportDecl.bindingMode(statement, at) !== "value") continue;
      const imported = ImportDecl.bindingImported(statement, at);
      const specifier =
        kind === "package"
          ? target
          : plainRelativeSpecifier(
              modulePath,
              kind === "project"
                ? (routeImportBindingV1(target, imported, moduleAt) ?? target)
                : target,
            );
      rows.push({ local: ImportDecl.bindingLocal(statement, at), imported, specifier });
    }
  }
  return rows;
}

/**
 * The names `module` reads as values outside its import statements: each statement's free
 * identifier reads and component tags (`collectDeclFreeReferences` with `jsxTags`, so a parameter
 * or local of the name shadows it, and an intrinsic tag such as `<title>` reads nothing), the
 * wrapper handle of a router declaration (`routerWrapperHandleV1`), and, with a
 * `CollectionDecl`, the `collection` binding of `karst/db` its print calls, and, with a
 * `get`-marked `FuncDecl`, the `GET` binding of `@solidjs/web/server-functions` its print calls. A type position reads
 * nothing, neither a type reference nor a `typeof` query. A named or default import
 * binding whose local this set lacks has the mode `type` (`settledImportModeV1`): tsc under
 * `isolatedModules` erases it, and no emit may bind it (`Accessor` from `solid-js` has no value).
 */
export function moduleValueReadsV1(module: FreeRefNode): ReadonlySet<string> {
  const reads = new Set<string>();
  const pending: FreeRefNode[] = [];
  const imports: FreeRefNode[] = [];
  let get = false;
  for (const statement of moduleStatements(module)) {
    if (ImportDecl.is(statement)) imports.push(statement);
    if (ImportDecl.is(statement) || NamespaceImportDecl.is(statement)) continue;
    if (FuncDecl.is(statement) && FuncDecl.get(statement) !== undefined) get = true;
    if (SideEffectImport.is(statement)) continue;
    // A component tag is a use of its name where no parameter or local binds it.
    for (const name of collectDeclFreeReferences(statement, { jsxTags: true })) reads.add(name);
    pending.push(statement);
  }
  let collection = false;
  // Iterative: a statement is as deep as MAX_NF_DEPTH.
  const push = (child: FreeRefNode): void => void pending.push(child);
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (Attr.is(node)) {
      // `use:tip` reads `tip` as a value (Solid compiles it to a call of `tip`).
      const directive = jsxDirectiveNameV1(Attr.name(node));
      if (directive !== undefined) reads.add(directive);
    } else if (RouterActionDeclaration.is(node) || RouterQueryDeclaration.is(node)) {
      const handle = routerWrapperHandleV1(node);
      if (handle !== undefined) reads.add(handle);
    } else if (CollectionDecl.is(node)) collection = true;
    forEachRuntimeChild(node, push);
  }
  if (collection) for (const local of karstDbCollectionLocalsV1(imports)) reads.add(local);
  if (get) for (const local of serverFunctionsGetLocalsV1(imports)) reads.add(local);
  return reads;
}

/**
 * The local a router declaration's print calls around its native call: a query's live-refresh
 * handle or an action's optimism handle (`const q = handle(query(...), options)`).
 */
export function routerWrapperHandleV1(node: FreeRefNode): string | undefined {
  if (RouterQueryDeclaration.is(node)) return RouterQueryDeclaration.liveRefreshHandle(node);
  if (RouterActionDeclaration.is(node)) return RouterActionDeclaration.optimismHandle(node);
  return undefined;
}

/**
 * The locals binding `collection` of `karst/db` in `statements`' `ImportDecl` nodes: a module with a
 * `CollectionDecl` reads them, as its print calls them (`moduleValueReadsV1`).
 */
export function karstDbCollectionLocalsV1(statements: readonly FreeRefNode[]): string[] {
  const locals: string[] = [];
  for (const statement of statements) {
    if (!ImportDecl.is(statement) || ImportDecl.targetKind(statement) !== "package") continue;
    if (ImportDecl.target(statement) !== "karst/db") continue;
    for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
      if (ImportDecl.bindingImported(statement, at) === "collection")
        locals.push(ImportDecl.bindingLocal(statement, at));
    }
  }
  return locals;
}

/**
 * The locals binding `GET` of `@solidjs/web/server-functions` in `statements`' `ImportDecl` nodes:
 * a module with a `get`-marked `FuncDecl` reads them, as its print calls them (`moduleValueReadsV1`).
 */
export function serverFunctionsGetLocalsV1(statements: readonly FreeRefNode[]): string[] {
  const locals: string[] = [];
  for (const statement of statements) {
    if (!ImportDecl.is(statement) || ImportDecl.targetKind(statement) !== "package") continue;
    if (ImportDecl.target(statement) !== SERVER_FUNCTIONS_PACKAGE) continue;
    for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
      if (ImportDecl.bindingImported(statement, at) === "GET")
        locals.push(ImportDecl.bindingLocal(statement, at));
    }
  }
  return locals;
}

/**
 * The canonical mode of a named or default import binding of `local`, spelled `mode`, in a statement
 * that is no `import type`, given its module's value reads (`moduleValueReadsV1`) and value
 * declarations (`moduleValueDeclarationsV1`): `type` when no value position reads it, `value` when
 * one does and no module value declaration binds the name. A read name a declaration also binds
 * keeps its spelling: a `type` binding stays one (the read reads the declaration), and a `value`
 * binding stays one, so the conflict refuses KST_DUPLICATE_DECLARATION. An `import type` statement keeps its bindings
 * as types.
 */
export function settledImportModeV1(
  mode: string,
  local: string,
  reads: ReadonlySet<string>,
  declared: ReadonlySet<string>,
): "type" | "value" {
  if (!reads.has(local)) return "type";
  if (!declared.has(local)) return "value";
  return mode === "value" ? "value" : "type";
}

/** The names `module`'s top-level value declarations bind. */
export function moduleValueDeclarationsV1(module: FreeRefNode): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of moduleStatements(module)) {
    for (const name of declarationLocalNames(statement as DeclNode)) names.add(name);
  }
  return names;
}
