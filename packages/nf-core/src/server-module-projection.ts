import { assignmentWrites } from "./binding-names";
import { declarationReferences } from "./declaration-dependencies";
import {
  declarationLocalNames,
  moduleStatements,
  type DeclImport,
  type DeclNode,
} from "./decl-index";
import {
  ArrayLit,
  AsExpr,
  Assign,
  Call,
  ExprStmt,
  Ident,
  Index,
  Member,
  New,
  NonNull,
  StrLit,
  MethodProp,
  ObjectLit,
  Prop,
  TemplateLit,
  Update,
  VarDecl,
} from "./generated/nodes.gen";
import { isImportStatement } from "./import-target";
import { lazyRouteComponentV1, type LazyRouteComponentV1 } from "./lazy-route-component";
import { bindingPathV1, scopeChainAtV1 } from "./lexical-scope";
import { unwrapAsExpr } from "./node";
import { forEachRuntimeChild, nodeAtPath, someChild } from "./schema/walk";
import {
  isClientTierFunction,
  isServerModule,
  isServerModuleExport,
  isServerTierFunction,
} from "./tier";

export type ServerModuleProjectionOmission = Readonly<{
  declaration: DeclNode;
  reason:
    | "client-component"
    | "client-element"
    | "client-lowered"
    | "client-route-descriptor"
    | "client-statement";
}>;

const ROUTER_PACKAGE = "@solidjs/router";
const SOLID_PACKAGE = "solid-js";
const ROUTER_ROUTE_FACTORIES = new Set(["defineRoute", "defineRoutes"]);
/** A file page's `route` export: `defineFileRoute(path, config?)`. */
const ROUTER_FS_PACKAGE = "@solidjs/router/fs";
const FILE_ROUTE_FACTORY = "defineFileRoute";

const INERT_ROUTE_LEAF_KINDS: ReadonlySet<string> = new Set([
  "Ident",
  "NumLit",
  "StrLit",
  "BoolLit",
  "NullLit",
  "Arrow",
  "FunctionExpr",
]);

/** Whether a callee is `solid-js`'s `lazy`, imported once and not shadowed (`solidLazyCallee`). */
type SolidLazyCallee = (callee: DeclNode) => boolean;

/**
 * Whether evaluating a route value runs no project code: literals, names, functions, array and
 * object literals of them, and a lazy row's `lazy(() => import("./page"))`, which Karst loads with
 * the app (`lazyRouteComponentV1`).
 */
function isInertRouteDescriptor(node: DeclNode, isSolidLazy: SolidLazyCallee): boolean {
  if (INERT_ROUTE_LEAF_KINDS.has(node.kind)) return true;
  if (TemplateLit.is(node)) return TemplateLit.substitutionCount(node) === 0;
  if (ArrayLit.is(node))
    return ArrayLit.elements(node).every((element) => isInertRouteDescriptor(element, isSolidLazy));
  if (ObjectLit.is(node)) {
    // An object method's FunctionExpr is inert like a function-valued property.
    return ObjectLit.properties(node).every((property) =>
      Prop.is(property)
        ? isInertRouteDescriptor(Prop.value(property), isSolidLazy)
        : MethodProp.is(property)
          ? isInertRouteDescriptor(MethodProp.method(property), isSolidLazy)
          : false,
    );
  }
  return lazyRouteComponentV1(node, isSolidLazy)?.kind === "read";
}

/** `solid-js`'s `lazy` as the module binds it: one unshadowed import. */
function solidLazyCallee(
  statements: readonly DeclNode[],
  imports: readonly DeclImport[],
): SolidLazyCallee {
  const locals = new Set(
    [...exactImports(statements, imports)].flatMap(([local, row]) =>
      row.specifier === SOLID_PACKAGE && row.imported === "lazy" ? [local] : [],
    ),
  );
  return (callee) => locals.size > 0 && Ident.is(callee) && locals.has(Ident.name(callee));
}

/**
 * A declaration's initializer as an ordinary `Call`. A `CollectionDecl` is its own kind with no
 * callee, so it is never an entity or route factory call.
 */
function variableInitializerCall(declaration: DeclNode) {
  const initializer = VarDecl.is(declaration) ? VarDecl.init(declaration) : undefined;
  return initializer !== undefined && Call.is(initializer) ? initializer : undefined;
}

/** The identifier a call's callee names, if it is a bare identifier. */
function identName(node: DeclNode | undefined): string | undefined {
  return node !== undefined && Ident.is(node) ? Ident.name(node) : undefined;
}

/** Whether a VarDecl binds one identifier. */
function bindsIdent(declaration: DeclNode): boolean {
  return VarDecl.is(declaration) && Ident.is(VarDecl.target(declaration));
}

/** The imports bound exactly once and shadowed by no module declaration, by local name. */
function exactImports(
  statements: readonly DeclNode[],
  imports: readonly DeclImport[],
): ReadonlyMap<string, DeclImport> {
  const declarations = new Set(statements.flatMap(declarationLocalNames));
  const bindings = new Map<string, DeclImport[]>();
  for (const binding of imports) {
    const rows = bindings.get(binding.local) ?? [];
    rows.push(binding);
    bindings.set(binding.local, rows);
  }
  return new Map(
    [...bindings].flatMap(([local, rows]) =>
      rows.length === 1 && !declarations.has(local) ? [[local, rows[0]!] as const] : [],
    ),
  );
}

/** Route-factory locals with the factory each imports. */
function routeFactoryLocals(
  statements: readonly DeclNode[],
  imports: readonly DeclImport[],
): ReadonlyMap<string, string> {
  return new Map(
    [...exactImports(statements, imports)].flatMap(([local, row]) =>
      (row.specifier === ROUTER_PACKAGE && ROUTER_ROUTE_FACTORIES.has(row.imported)) ||
      (row.specifier === ROUTER_FS_PACKAGE && row.imported === FILE_ROUTE_FACTORY)
        ? [[local, row.imported] as const]
        : [],
    ),
  );
}

/** `@solidjs/router` locals with the export each imports. */
function routerExportLocals(
  statements: readonly DeclNode[],
  imports: readonly DeclImport[],
): ReadonlyMap<string, string> {
  return new Map(
    [...exactImports(statements, imports)].flatMap(([local, row]) =>
      row.specifier === ROUTER_PACKAGE ? [[local, row.imported] as const] : [],
    ),
  );
}

/**
 * The `routes` value of a module-level `const X = createRouter({ routes, ...options })` whose
 * evaluation runs only Router code: `routes` runs nothing at load (`isInertRouteDescriptor`), and
 * each other option runs nothing at load or is a call of an `@solidjs/router` export over such
 * arguments (`preloadLinks: intentPreload()`). `routes: fileRoutes(pageRoutes)` is a call, so a
 * file-pages root is none.
 */
function createRouterRoutes(
  declaration: DeclNode,
  router: ReadonlyMap<string, string>,
  isSolidLazy: SolidLazyCallee,
): DeclNode | undefined {
  const call = bindsIdent(declaration) ? variableInitializerCall(declaration) : undefined;
  const callee = call === undefined ? undefined : identName(Call.callee(call));
  if (call === undefined || callee === undefined || router.get(callee) !== "createRouter")
    return undefined;
  const options = Call.argCount(call) === 1 ? unwrapped(Call.arg(call, 0)) : undefined;
  if (options === undefined || !ObjectLit.is(options)) return undefined;
  const inert = (node: DeclNode): boolean => isInertRouteDescriptor(node, isSolidLazy);
  const runsRouterOnly = (node: DeclNode): boolean =>
    inert(node) ||
    (Call.is(node) &&
      router.has(identName(Call.callee(node)) ?? "") &&
      Array.from({ length: Call.argCount(node) }, (_, i) => Call.arg(node, i)).every(inert));
  let routes: DeclNode | undefined;
  for (const property of ObjectLit.properties(options)) {
    if (Prop.is(property) && Prop.key(property) === "routes") {
      routes = Prop.value(property);
      continue;
    }
    // An object method is a function, which runs nothing at load.
    if (!MethodProp.is(property) && !(Prop.is(property) && runsRouterOnly(Prop.value(property))))
      return undefined;
  }
  return routes !== undefined && inert(routes) ? routes : undefined;
}

/** Whether `declaration` is the `export const route = ...` of a module with a default (page) export. */
function isFileRouteConfigDeclaration(
  declaration: DeclNode,
  statements: readonly DeclNode[],
): boolean {
  return (
    declaration.exported === true &&
    bindsIdent(declaration) &&
    identName(VarDecl.target(declaration as never)) === "route" &&
    statements.some((statement) => statement.defaultExport === true)
  );
}

const CLIENT_ONLY_DECLARATION_KINDS = new Set([
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
]);

function unconditionalOmissionReason(
  declaration: DeclNode,
): ServerModuleProjectionOmission["reason"] | undefined {
  if (declaration.kind === "ComponentDecl") return "client-component";
  if (CLIENT_ONLY_DECLARATION_KINDS.has(declaration.kind)) return "client-lowered";
  const initializer = VarDecl.is(declaration) ? VarDecl.init(declaration) : undefined;
  if (initializer !== undefined && evaluatesJsxAtLoad(initializer)) return "client-element";
  return undefined;
}

/**
 * Whether evaluating `node` creates an element: module-scope JSX outside every function body
 * (`<h1/>`, `{ header: <h1/> }`, `flag ? <b/> : <i/>`). Only the browser renders it.
 */
function evaluatesJsxAtLoad(node: DeclNode): boolean {
  if (node.kind === "Element" || node.kind === "Fragment") return true;
  if (node.kind === "Arrow" || node.kind === "FunctionExpr") return false;
  return someChild(node, evaluatesJsxAtLoad);
}

/**
 * The variable declarations derived from an `omitted` `client-element` declaration: those that
 * name one anywhere in their initializer, directly, through another derived one or through a
 * module declaration the server keeps (`const ids = items.map((i) => i.id)` where `items` holds
 * JSX; `const first = ids[0]`). The server module omits them too, so server code reading one
 * refuses KST_SERVER_READS_CLIENT_ONLY_CODE as for the element declaration itself. Server code (a `"use server"` function or module export, or a statement
 * holding an inline server function) is never derived; a call of a `"use server"` function is a
 * transport call and is not followed.
 */
function clientElementDerivations(
  statements: readonly DeclNode[],
  omitted: ReadonlyMap<DeclNode, ServerModuleProjectionOmission["reason"]>,
): readonly DeclNode[] {
  const readers = new Map<string, DeclNode[]>();
  for (const statement of statements) {
    if (omitted.has(statement) || isServerFunction(statement)) continue;
    if (declarationLocalNames(statement).length === 0) continue;
    for (const { name } of declarationReferences(statement, { mode: "construction" })) {
      const rows = readers.get(name) ?? [];
      if (rows.at(-1) !== statement) rows.push(statement);
      readers.set(name, rows);
    }
  }
  const pending = statements.filter((statement) => omitted.get(statement) === "client-element");
  const reached = new Set(pending);
  const derived: DeclNode[] = [];
  while (pending.length > 0) {
    for (const name of declarationLocalNames(pending.pop()!)) {
      for (const reader of readers.get(name) ?? []) {
        if (reached.has(reader)) continue;
        reached.add(reader);
        pending.push(reader);
        if (
          VarDecl.is(reader) &&
          !isServerModuleExport(reader) &&
          !holdsInlineServerFunction(reader)
        )
          derived.push(reader);
      }
    }
  }
  return derived;
}

/**
 * The route descriptor of a route-factory declaration: `defineRoutes(descriptor)`,
 * `defineRoute(descriptor)`, and a file page's `route = defineFileRoute(path, descriptor?)` or
 * `route = { ... }`; undefined when `declaration` is no inert route declaration.
 */
function inertRouteDescriptor(
  declaration: DeclNode,
  factories: ReadonlyMap<string, string>,
  statements: readonly DeclNode[],
  isSolidLazy: SolidLazyCallee,
): DeclNode | undefined {
  if (!bindsIdent(declaration)) return undefined;
  const fileConfig = isFileRouteConfigDeclaration(declaration, statements);
  const initializer = VarDecl.is(declaration) ? VarDecl.init(declaration) : undefined;
  if (fileConfig && initializer !== undefined && ObjectLit.is(initializer)) {
    return isInertRouteDescriptor(initializer, isSolidLazy) ? initializer : undefined;
  }
  const call = variableInitializerCall(declaration);
  const callee = call === undefined ? undefined : identName(Call.callee(call));
  if (call === undefined || callee === undefined || !factories.has(callee)) return undefined;
  // `defineFileRoute`'s path is a type witness; its configuration is the second argument.
  const fileFactory = factories.get(callee) === FILE_ROUTE_FACTORY;
  if (fileFactory && !fileConfig) return undefined;
  const descriptor = fileFactory
    ? Call.argCount(call) === 1
      ? Call.arg(call, 0)
      : Call.argCount(call) === 2
        ? Call.arg(call, 1)
        : undefined
    : Call.argCount(call) === 1
      ? Call.arg(call, 0)
      : undefined;
  return descriptor !== undefined && isInertRouteDescriptor(descriptor, isSolidLazy)
    ? descriptor
    : undefined;
}

/**
 * The module's route declarations that run no project code at load, only Router code
 * (`inertRouteDescriptor`, `createRouterRoutes`): `defineRoutes([{ component: Page }])` and
 * `const Router = createRouter({ routes: [{ component: Page }] })` only name their components.
 * Unlike the `client-route-descriptor` omission, this ignores whether other code of the module
 * names the declaration.
 */
export function inertRouteDeclarations(
  module: DeclNode,
  imports: readonly DeclImport[],
): ReadonlySet<DeclNode> {
  const statements = moduleStatements(module);
  const factories = routeFactoryLocals(statements, imports);
  const router = routerExportLocals(statements, imports);
  if (
    factories.size === 0 &&
    ![...router.values()].includes("createRouter") &&
    !statements.some((statement) => statement.defaultExport === true)
  )
    return new Set();
  const isSolidLazy = solidLazyCallee(statements, imports);
  return new Set(
    statements.filter(
      (declaration) =>
        inertRouteDescriptor(declaration, factories, statements, isSolidLazy) !== undefined ||
        createRouterRoutes(declaration, router, isSolidLazy) !== undefined,
    ),
  );
}

function declarationsByName(
  statements: readonly DeclNode[],
): ReadonlyMap<string, readonly DeclNode[]> {
  const declarations = new Map<string, DeclNode[]>();
  for (const declaration of statements) {
    for (const name of declarationLocalNames(declaration)) {
      const rows = declarations.get(name) ?? [];
      rows.push(declaration);
      declarations.set(name, rows);
    }
  }
  return declarations;
}

function routeProjectionClosure(
  statements: readonly DeclNode[],
  /** Each route declaration with its descriptor. */
  routeRoots: ReadonlyMap<DeclNode, DeclNode>,
  isSolidLazy: SolidLazyCallee,
): Readonly<{
  protectedNames: ReadonlySet<string>;
  routeComponents: ReadonlySet<DeclNode>;
  routeDescriptors: ReadonlySet<DeclNode>;
}> {
  const declarations = declarationsByName(statements);
  const protectedNames = new Set<string>();
  const routeComponents = new Set<DeclNode>();
  const routeDescriptors = new Set<DeclNode>();
  const visitedDescriptors = new Set<DeclNode>();

  const exactDeclaration = (name: string): DeclNode | undefined => {
    const rows = declarations.get(name);
    return rows?.length === 1 ? rows[0] : undefined;
  };
  // A component function, or a `const Page = lazy(() => import("./page"))` the row names: only the
  // browser loads the page.
  const visitComponent = (node: DeclNode): void => {
    if (!Ident.is(node)) return;
    const declaration = exactDeclaration(Ident.name(node));
    if (declaration === undefined) return;
    const initializer = VarDecl.is(declaration) ? VarDecl.init(declaration) : undefined;
    if (
      isClientTierFunction(declaration) ||
      (initializer !== undefined &&
        identName(VarDecl.target(declaration as never)) === Ident.name(node) &&
        lazyRouteComponentV1(initializer, isSolidLazy)?.kind === "read")
    ) {
      routeComponents.add(declaration);
    }
  };
  const visitDescriptor = (node: DeclNode): void => {
    if (Ident.is(node)) {
      const name = Ident.name(node);
      const declaration = exactDeclaration(name);
      const initializer =
        declaration !== undefined && VarDecl.is(declaration)
          ? VarDecl.init(declaration)
          : undefined;
      if (
        declaration === undefined ||
        !VarDecl.is(declaration) ||
        identName(VarDecl.target(declaration)) !== name ||
        initializer === undefined ||
        (initializer.kind !== "ObjectLit" && initializer.kind !== "ArrayLit") ||
        !isInertRouteDescriptor(initializer, isSolidLazy)
      )
        return;
      if (visitedDescriptors.has(declaration)) return;
      visitedDescriptors.add(declaration);
      routeDescriptors.add(declaration);
      visitDescriptor(initializer);
      return;
    }
    if (ArrayLit.is(node)) {
      for (const child of ArrayLit.elements(node)) visitDescriptor(child);
      return;
    }
    if (!ObjectLit.is(node)) return;
    for (const property of ObjectLit.properties(node)) {
      // An object method is a keyed entry whose value is its FunctionExpr.
      const entry = Prop.is(property)
        ? { key: Prop.key(property), value: Prop.value(property) }
        : MethodProp.is(property)
          ? { key: MethodProp.key(property), value: MethodProp.method(property) }
          : undefined;
      if (entry === undefined) continue;
      if (entry.key === "component") visitComponent(entry.value);
      else if (entry.key === "children") visitDescriptor(entry.value);
      else {
        for (const reference of declarationReferences(entry.value, { mode: "construction" })) {
          protectedNames.add(reference.name);
        }
      }
    }
  };

  for (const descriptor of routeRoots.values()) visitDescriptor(descriptor);
  return Object.freeze({ protectedNames, routeComponents, routeDescriptors });
}

/** Whether `node` holds an inline `"use server"` function, whose body the server serves. */
function holdsInlineServerFunction(node: DeclNode): boolean {
  return node.kind === "InlineServerFunction" || someChild(node, holdsInlineServerFunction);
}

/**
 * The top-level statements that declare nothing a mixed module's server copy leaves out: the
 * browser runs them, and no server code depends on them. A mixed module is one with client code
 * the server copy omits (`unconditional`), other than a `"use server"` module, whose statements
 * only the server runs. The server depends on a statement that names a binding server code reads,
 * directly or through the module declarations it names (`alias.x = 1` where `const alias = cfg`,
 * `bump()` where `bump` writes one), on one that names an import, whose state other modules may
 * read, and on one that writes a property of `globalThis` (`writesGlobalThis`), which server code
 * may read. Server code is every kept
 * declaration that is exported, a `"use server"` function or holds an inline one, with its own
 * names and what it names, transitively, and every statement the server keeps. A call of a
 * `"use server"` function is not followed: from the browser it is a transport call. Directives,
 * imports and the assembly record are never candidates.
 */
function clientStatements(
  statements: readonly DeclNode[],
  imports: readonly DeclImport[],
  omitted: ReadonlySet<DeclNode>,
): ReadonlySet<DeclNode> {
  const declarations = declarationsByName(statements);
  const imported = new Set(imports.map((row) => row.local));
  const candidates = statementsDeclaringNothing(statements);
  if (candidates.length === 0) return new Set();
  const serverRead = new Set<string>();
  const readFrom = (node: DeclNode): void => {
    for (const { name } of declarationReferences(node, { mode: "construction" })) {
      if (serverRead.has(name)) continue;
      serverRead.add(name);
      for (const declaration of declarations.get(name) ?? []) readFrom(declaration);
    }
  };
  for (const statement of statements) {
    if (omitted.has(statement) || declarationLocalNames(statement).length === 0) continue;
    if (
      statement.exported === true ||
      statement.defaultExport === true ||
      isServerFunction(statement) ||
      holdsInlineServerFunction(statement)
    ) {
      for (const name of declarationLocalNames(statement)) serverRead.add(name);
      readFrom(statement);
    }
  }
  const needed = (statement: DeclNode): boolean =>
    reachesName(
      statement,
      declarations,
      (name) => (declarations.has(name) ? serverRead.has(name) : imported.has(name)),
      (declaration) => !omitted.has(declaration),
    );
  const dropped = new Set(candidates);
  for (let changed = true; changed;) {
    changed = false;
    for (const statement of dropped) {
      if (!needed(statement)) continue;
      dropped.delete(statement);
      readFrom(statement);
      changed = true;
    }
  }
  return dropped;
}

/**
 * Top-level statements that declare nothing, other than imports, directives, the assembly record
 * and standalone collection declarations, which are schema the server materializes.
 */
function statementsDeclaringNothing(statements: readonly DeclNode[]): readonly DeclNode[] {
  return statements.filter(
    (statement) =>
      declarationLocalNames(statement).length === 0 &&
      !isImportStatement(statement) &&
      statement.kind !== "Assembly" &&
      !(
        ExprStmt.is(statement) &&
        (StrLit.is(ExprStmt.expression(statement)) ||
          ExprStmt.expression(statement).kind === "CollectionDecl")
      ),
  );
}

const isServerFunction = (declaration: DeclNode): boolean =>
  isServerTierFunction(declaration) || declaration.kind === "InlineServerCallableDecl";

/** `node` without its `as` and `!` wrappers. */
function unwrapped(node: DeclNode): DeclNode {
  return unwrapAsExpr(node);
}

const OBJECT_PROPERTY_WRITERS = new Set(["assign", "defineProperty", "defineProperties"]);

/**
 * Whether `node` writes a property of `globalThis` anywhere in it: an assignment, compound
 * assignment or update of `globalThis.x` or `globalThis[k]`, or `Object.assign(globalThis, ...)`,
 * `Object.defineProperty(globalThis, ...)` or `Object.defineProperties(globalThis, ...)`. A read or
 * a method call (`globalThis.addEventListener(...)`) is none. A module declaration named
 * `globalThis` shadows it (`declarations`).
 */
function writesGlobalThis(
  node: DeclNode,
  declarations: ReadonlyMap<string, readonly DeclNode[]>,
): boolean {
  if (declarations.has("globalThis")) return false;
  const isGlobal = (candidate: DeclNode | undefined): boolean => {
    const inner = candidate === undefined ? undefined : unwrapped(candidate);
    return inner !== undefined && Ident.is(inner) && Ident.name(inner) === "globalThis";
  };
  const visit = (current: DeclNode): boolean => {
    const written = Assign.is(current)
      ? Assign.target(current)
      : Update.is(current)
        ? Update.target(current)
        : undefined;
    // Each reference the target, or a destructuring pattern's leaves, writes.
    for (const write of written === undefined ? [] : assignmentWrites(written)) {
      const target = unwrapped(write);
      const object = Member.is(target)
        ? Member.object(target)
        : Index.is(target)
          ? Index.object(target)
          : undefined;
      if (isGlobal(object)) return true;
    }
    if (Call.is(current)) {
      const callee = unwrapped(Call.callee(current));
      if (
        Member.is(callee) &&
        OBJECT_PROPERTY_WRITERS.has(Member.name(callee)) &&
        identName(unwrapped(Member.object(callee))) === "Object" &&
        Call.argCount(current) > 0 &&
        isGlobal(Call.arg(current, 0))
      )
        return true;
    }
    return someChild(current, visit);
  };
  return visit(node);
}

/**
 * Whether `statement` names a name `hit` holds or writes a property of `globalThis`, directly or
 * through the module declarations it names that `follows` admits. A `"use server"` function is
 * not followed, and its name is no hit: from the browser a call of it is a transport call, which
 * shares no state.
 */
function reachesName(
  statement: DeclNode,
  declarations: ReadonlyMap<string, readonly DeclNode[]>,
  hit: (name: string) => boolean,
  follows: (declaration: DeclNode) => boolean,
): boolean {
  const seen = new Set<DeclNode>([statement]);
  const pending = [statement];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (writesGlobalThis(node, declarations)) return true;
    for (const { name } of declarationReferences(node, { mode: "construction" })) {
      const local = declarations.get(name);
      if (local?.some(isServerFunction) === true) continue;
      if (hit(name)) return true;
      for (const declaration of local ?? []) {
        if (seen.has(declaration) || !follows(declaration)) continue;
        seen.add(declaration);
        pending.push(declaration);
      }
    }
  }
  return false;
}

/**
 * What one top-level statement that declares nothing reaches, directly or through the module
 * declarations it names (`"use server"` functions are not followed): whether it writes a property
 * of `globalThis`, and the names it reads that no module declaration holds (imports and globals).
 */
interface UnloadedStatementReach {
  readonly statement: DeclNode;
  readonly writesGlobal: boolean;
  readonly freeNames: ReadonlySet<string>;
}

/** By module: a function of its NF alone, so an unchanged module is walked once. */
const UNLOADED_STATEMENT_REACH = new WeakMap<DeclNode, readonly UnloadedStatementReach[]>();

function unloadedStatementReach(module: DeclNode): readonly UnloadedStatementReach[] {
  const retained = UNLOADED_STATEMENT_REACH.get(module);
  if (retained !== undefined) return retained;
  const statements = moduleStatements(module);
  const candidates = statementsDeclaringNothing(statements);
  const declarations = candidates.length === 0 ? undefined : declarationsByName(statements);
  const rows = candidates.map((statement) => {
    let writesGlobal = false;
    const freeNames = new Set<string>();
    const seen = new Set<DeclNode>([statement]);
    const pending = [statement];
    while (pending.length > 0) {
      const node = pending.pop()!;
      writesGlobal ||= writesGlobalThis(node, declarations!);
      for (const { name } of declarationReferences(node, { mode: "construction" })) {
        const local = declarations!.get(name);
        if (local === undefined) {
          freeNames.add(name);
          continue;
        }
        if (local.some(isServerFunction)) continue;
        for (const declaration of local) {
          if (seen.has(declaration)) continue;
          seen.add(declaration);
          pending.push(declaration);
        }
      }
    }
    return Object.freeze({ statement, writesGlobal, freeNames });
  });
  UNLOADED_STATEMENT_REACH.set(module, rows);
  return rows;
}

/**
 * The top-level statements that declare nothing of a module the server image does not load, that
 * the server would depend on: those that, directly or through the module's declarations, write a
 * property of `globalThis` (`writesGlobalThis`) or name an import `serverImport` holds (a binding
 * of a module the server runs, whose state server code may read). Only the browser runs them.
 */
export function unloadedServerStatements(
  module: DeclNode,
  imports: readonly DeclImport[],
  serverImport: (binding: DeclImport) => boolean,
): readonly DeclNode[] {
  const rows = unloadedStatementReach(module);
  if (rows.length === 0) return [];
  // Only an import a statement names can make it a hit: resolve those alone.
  const named = new Set(rows.flatMap((row) => [...row.freeNames]));
  const served = new Set(
    imports.filter((row) => named.has(row.local) && serverImport(row)).map((row) => row.local),
  );
  return rows.flatMap((row) =>
    row.writesGlobal || [...row.freeNames].some((name) => served.has(name)) ? [row.statement] : [],
  );
}

/**
 * A server function's dependency on a `client-element` omission, which the server module does not
 * carry: it reads the declaration (`read`), directly or through the module declarations it names,
 * or reads state a call in the declaration's initializer may write (`write`: `const k = reg(<b/>)`
 * where `reg` writes a binding the server function reads).
 */
export type ServerClientElementDependency = Readonly<{
  /** The server function (or the statement holding an inline one). */
  reader: string;
  /** The omitted declaration's name. */
  name: string;
  via: "read" | "write";
}>;

/**
 * Every server dependency on a declaration the server module omits because it creates an element
 * at load or is derived from one (`client-element`), given the module's
 * `serverModuleProjectionOmissions`. A server function is a `"use server"` function, a statement
 * holding an inline one, or an evaluated export of a `"use server"` module. Each dependency would
 * publish and fail at call time, so publication refuses them. A `write` row over-approximates: any load-time call in the omitted initializer
 * whose callee reaches a binding the server function reads, or writes `globalThis`, counts. A
 * write through another module's helper (`reg` imported) is not followed.
 */
export function serverClientElementDependencies(
  module: DeclNode,
  omissions: readonly ServerModuleProjectionOmission[],
): readonly ServerClientElementDependency[] {
  const elements = new Map(
    omissions.flatMap((row) =>
      row.reason === "client-element"
        ? declarationLocalNames(row.declaration).map((name) => [name, row.declaration] as const)
        : [],
    ),
  );
  if (elements.size === 0) return [];
  const omitted = new Set(omissions.map((row) => row.declaration));
  const statements = moduleStatements(module);
  const declarations = declarationsByName(statements);
  const rows: ServerClientElementDependency[] = [];
  for (const root of statements) {
    if (
      omitted.has(root) ||
      !(isServerFunction(root) || isServerModuleExport(root) || holdsInlineServerFunction(root))
    )
      continue;
    const reader = declarationLocalNames(root)[0] ?? "<module>";
    const reads = new Set<string>();
    const seen = new Set<DeclNode>([root]);
    const pending = [root];
    while (pending.length > 0) {
      for (const { name } of declarationReferences(pending.pop()!, { mode: "construction" })) {
        if (reads.has(name)) continue;
        reads.add(name);
        if (elements.has(name)) {
          rows.push(Object.freeze({ reader, name, via: "read" as const }));
          continue;
        }
        for (const declaration of declarations.get(name) ?? []) {
          if (seen.has(declaration) || omitted.has(declaration)) continue;
          seen.add(declaration);
          pending.push(declaration);
        }
      }
    }
    for (const [name, declaration] of elements) {
      if (reads.has(name)) continue;
      const writes = loadTimeCallees(declaration).some((callee) =>
        reachesName(
          callee,
          declarations,
          (candidate) => reads.has(candidate) && !elements.has(candidate),
          (candidate) => !omitted.has(candidate),
        ),
      );
      if (writes) rows.push(Object.freeze({ reader, name, via: "write" as const }));
    }
  }
  return Object.freeze(rows);
}

/** The callees of the calls and `new`s evaluating `node` runs, outside every function body. */
function loadTimeCallees(node: DeclNode): readonly DeclNode[] {
  if (node.kind === "Arrow" || node.kind === "FunctionExpr") return [];
  const own = Call.is(node) ? [Call.callee(node)] : New.is(node) ? [New.callee(node)] : [];
  const nested: DeclNode[] = [];
  someChild(node, (child: DeclNode) => {
    nested.push(...loadTimeCallees(child));
    return false;
  });
  return [...own, ...nested];
}

/**
 * Canonical declarations whose authored code is omitted or replaced in the
 * native server module.
 *
 * The route case follows inert descriptor entries and direct component
 * references from an exact Router import, rooted at a route-factory declaration or a
 * `createRouter` table (`createRouterRoutes`). A lazy row's `lazy(() => import("./page"))`,
 * inline or as a `const` the row names, is inert and client-only. Other initializers and references
 * remain visible to server analysis. A mixed module also omits the top-level
 * statements no server code depends on (`clientStatements`).
 */
export function serverModuleProjectionOmissions(
  module: DeclNode,
  imports: readonly DeclImport[],
): readonly ServerModuleProjectionOmission[] {
  const statements = moduleStatements(module);
  const factories = routeFactoryLocals(statements, imports);
  const router = routerExportLocals(statements, imports);
  const isSolidLazy = solidLazyCallee(statements, imports);
  const unconditional = new Map<DeclNode, ServerModuleProjectionOmission["reason"]>();
  const routeRoots = new Map<DeclNode, DeclNode>();
  for (const declaration of statements) {
    const reason = unconditionalOmissionReason(declaration);
    if (reason !== undefined) unconditional.set(declaration, reason);
  }
  for (const declaration of clientElementDerivations(statements, unconditional)) {
    unconditional.set(declaration, "client-element");
  }
  for (const declaration of statements) {
    if (unconditional.has(declaration)) continue;
    const descriptor =
      inertRouteDescriptor(declaration, factories, statements, isSolidLazy) ??
      createRouterRoutes(declaration, router, isSolidLazy);
    if (descriptor !== undefined) routeRoots.set(declaration, descriptor);
  }
  const { protectedNames, routeComponents, routeDescriptors } = routeProjectionClosure(
    statements,
    routeRoots,
    isSolidLazy,
  );
  const routes = new Set([...routeRoots.keys(), ...routeDescriptors]);
  const projectionCandidates = new Set<DeclNode>([
    ...unconditional.keys(),
    ...routes,
    ...routeComponents,
  ]);
  const candidateByName = new Map(
    [...routes, ...routeComponents].flatMap((declaration) => {
      const name = declarationLocalNames(declaration)[0];
      return name === undefined ? [] : [[name, declaration] as const];
    }),
  );
  const promoted = new Set<DeclNode>();
  for (const name of protectedNames) {
    const target = candidateByName.get(name);
    if (target !== undefined) promoted.add(target);
  }
  const promoteReferences = (declaration: DeclNode): boolean => {
    let changed = false;
    for (const reference of declarationReferences(declaration, { mode: "construction" })) {
      const target = candidateByName.get(reference.name);
      if (target !== undefined && !promoted.has(target)) {
        promoted.add(target);
        changed = true;
      }
    }
    return changed;
  };
  for (const declaration of statements) {
    if (!projectionCandidates.has(declaration)) promoteReferences(declaration);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const declaration of [...promoted]) {
      if (promoteReferences(declaration)) changed = true;
    }
  }
  const declarations = statements.flatMap((declaration): ServerModuleProjectionOmission[] => {
    const reason = unconditional.get(declaration);
    if (reason !== undefined) return [Object.freeze({ declaration, reason })];
    if (routes.has(declaration) && !promoted.has(declaration)) {
      return [Object.freeze({ declaration, reason: "client-route-descriptor" as const })];
    }
    if (routeComponents.has(declaration) && !promoted.has(declaration)) {
      return [Object.freeze({ declaration, reason: "client-component" as const })];
    }
    return [];
  });
  if (unconditional.size === 0 || isServerModule(module)) return Object.freeze(declarations);
  const clientOnly = clientStatements(
    statements,
    imports,
    new Set(declarations.map((row) => row.declaration)),
  );
  const omitted = new Map(declarations.map((row) => [row.declaration, row] as const));
  return Object.freeze(
    statements.flatMap((statement): ServerModuleProjectionOmission[] => {
      const row = omitted.get(statement);
      if (row !== undefined) return [row];
      return clientOnly.has(statement)
        ? [Object.freeze({ declaration: statement, reason: "client-statement" as const })]
        : [];
    }),
  );
}

/** Per module NF: the statements its server copy omits as route tables or route components. */
const ROUTE_OMISSIONS = new WeakMap<
  DeclNode,
  ReadonlyMap<DeclNode, "client-route-descriptor" | "client-component">
>();

/** The statements the server copy of `module` omits as route tables or route components. */
function routeOmissions(
  module: DeclNode,
  imports: () => readonly DeclImport[],
): ReadonlyMap<DeclNode, "client-route-descriptor" | "client-component"> {
  let omitted = ROUTE_OMISSIONS.get(module);
  if (omitted === undefined) {
    omitted = new Map(
      serverModuleProjectionOmissions(module, imports()).flatMap((row) =>
        row.reason === "client-route-descriptor" || row.reason === "client-component"
          ? [[row.declaration, row.reason] as const]
          : [],
      ),
    );
    ROUTE_OMISSIONS.set(module, omitted);
  }
  return omitted;
}
/** Per module NF: its `solid-js` `lazy` locals (`solidLazyCallee`). */
const SOLID_LAZY = new WeakMap<DeclNode, SolidLazyCallee>();

/**
 * A lazy row (`lazyRouteRowV1`): what `lazyRouteComponentV1` reads, or `unread`. `kept` marks a
 * row it reads whose statement the server copy keeps (a `defineRoute(...)` row, a `paths` export
 * or another server reference), so its `import()` would reach server code.
 */
export type LazyRouteRowV1 = LazyRouteComponentV1 | Readonly<{ kind: "unread"; kept: true }>;

/**
 * The lazy row a route's `component` value at `component` (an occurrence of `module`) is, through
 * `as`/`!`: a call of `solid-js`'s `lazy` (`solidLazyCallee`, or through a `solid-js` namespace,
 * always `unread`) there, or an `Ident` naming a module-level `const` initialized to one
 * (`const About = lazy(...)`). `read`, with what `lazyRouteComponentV1` reads, only when the
 * server copy of `module` omits the statement holding the call as a route table or route
 * component, so its `import()` never reaches server code: an inline call sits in a table or a
 * route const a table names (`client-route-descriptor`), a named one is a `const` a row names
 * (`client-component`); else `unread` and `kept`. Any other lazy row is
 * `unread`; undefined for a value that is no lazy row. `imports` gives the module's import
 * manifest; the lazy locals and the omissions are read once per module NF.
 */
export function lazyRouteRowV1(
  module: DeclNode,
  imports: () => readonly DeclImport[],
  component: readonly number[],
): LazyRouteRowV1 | undefined {
  let at = peelOccurrence(module, component);
  let node = nodeAtPath(module, at);
  const named = node !== undefined && Ident.is(node);
  if (node !== undefined && Ident.is(node)) {
    const binding = scopeChainAtV1(module, at).lookup(Ident.name(node));
    if (binding === undefined || binding.kind !== "const" || binding.scope.length !== 0)
      return undefined;
    const declarationAt = bindingPathV1(binding).slice(0, -1);
    const declaration = nodeAtPath(module, declarationAt);
    if (
      declaration === undefined ||
      !VarDecl.is(declaration) ||
      identName(VarDecl.target(declaration)) !== Ident.name(node) ||
      VarDecl.init(declaration) === undefined
    )
      return undefined;
    at = peelOccurrence(module, [...declarationAt, VarDecl.slots.init]);
    node = nodeAtPath(module, at);
  }
  if (node === undefined || !Call.is(node)) return undefined;
  const callee = unwrapAsExpr(Call.callee(node));
  // `lazy` through a `solid-js` namespace (`S.lazy(...)`) is a lazy row Karst does not read.
  if (Member.is(callee)) {
    const namespace = identName(Member.object(callee));
    return Member.name(callee) === "lazy" &&
      namespace !== undefined &&
      imports().some(
        (row) => row.specifier === SOLID_PACKAGE && row.imported === "*" && row.local === namespace,
      )
      ? UNREAD_LAZY_ROW
      : undefined;
  }
  if (!Ident.is(callee)) return undefined;
  let isSolidLazy = SOLID_LAZY.get(module);
  if (isSolidLazy === undefined) {
    isSolidLazy = solidLazyCallee(moduleStatements(module), imports());
    SOLID_LAZY.set(module, isSolidLazy);
  }
  const lazy = lazyRouteComponentV1(node, isSolidLazy);
  if (lazy === undefined || lazy.kind === "unread") return lazy;
  // An inline call sits in a route table or route const; a named one is a `const` a row names.
  // Any other omission (a component body) is no route position.
  const statement = moduleStatements(module)[at[0]!];
  const reason =
    statement === undefined ? undefined : routeOmissions(module, imports).get(statement);
  return reason === (named ? "client-component" : "client-route-descriptor") ? lazy : KEPT_LAZY_ROW;
}

/**
 * One `lazy(...)` call of a module's read lazy rows (`lazyRouteRowsOfModuleV1`): where it sits
 * (the row's value, or the initializer of the `const` the row names), the call node and what it
 * loads.
 */
export type LazyRouteCallV1 = Readonly<{
  at: readonly number[];
  call: DeclNode;
  specifier: string;
  exportName: string;
}>;

const LAZY_ROUTE_CALLS = new WeakMap<DeclNode, readonly LazyRouteCallV1[]>();
const NO_LAZY_ROUTE_CALLS: readonly LazyRouteCallV1[] = Object.freeze([]);

/**
 * The `lazy(...)` calls of `module`'s read lazy rows, as the route facts read them: each route
 * row's `component` value (in a route table or route const the server copy omits, under `routes`
 * and `children`) that `lazyRouteRowV1` reads `read`, inline, or through the module `const` it
 * names (listed once). A `component` anywhere else, such as in a component body, is no row. Karst loads these pages with the app, so no executor runs these calls or their
 * `import()`; a `lazy` const no row names is not listed. Per module NF; a module that imports no
 * `solid-js` `lazy` is not walked.
 */
export function lazyRouteRowsOfModuleV1(
  module: DeclNode,
  imports: () => readonly DeclImport[],
): readonly LazyRouteCallV1[] {
  const known = LAZY_ROUTE_CALLS.get(module);
  if (known !== undefined) return known;
  let result = NO_LAZY_ROUTE_CALLS;
  if (imports().some((row) => row.specifier === SOLID_PACKAGE && row.imported === "lazy")) {
    const calls = new Map<string, LazyRouteCallV1>();
    const path: number[] = [];
    // Route positions only: from a route table or route const through calls, arrays and the
    // `routes` and `children` of objects, to a row's `component`; never into a function.
    const visit = (node: DeclNode): void => {
      if (Prop.is(node)) {
        const key = Prop.key(node);
        if (key === "routes" || key === "children") {
          path.push(Prop.slots.value);
          visit(Prop.value(node) as DeclNode);
          path.pop();
          return;
        }
        if (key !== "component") return;
        const value = [...path, Prop.slots.value];
        const lazy = lazyRouteRowV1(module, imports, value);
        if (lazy?.kind === "read") {
          let at = peelOccurrence(module, value);
          const named = nodeAtPath(module, at);
          // `lazyRouteRowV1` reads a name only through a module `const` initialized to the call.
          if (named !== undefined && Ident.is(named)) {
            const binding = scopeChainAtV1(module, at).lookup(Ident.name(named))!;
            at = peelOccurrence(module, [
              ...bindingPathV1(binding).slice(0, -1),
              VarDecl.slots.init,
            ]);
          }
          const call = nodeAtPath(module, at) as DeclNode;
          calls.set(
            at.join("."),
            Object.freeze({
              at: Object.freeze(at),
              call,
              specifier: lazy.specifier,
              exportName: lazy.exportName,
            }),
          );
        }
        return;
      }
      if (!ROUTE_STRUCTURE_KINDS.has(node.kind)) return;
      forEachRuntimeChild(node, (child, index) => {
        path.push(index);
        visit(child as DeclNode);
        path.pop();
      });
    };
    const omitted = routeOmissions(module, imports);
    moduleStatements(module).forEach((statement, index) => {
      if (omitted.get(statement) !== "client-route-descriptor") return;
      path.push(index);
      visit(statement);
      path.pop();
    });
    if (calls.size > 0) result = Object.freeze([...calls.values()]);
  }
  LAZY_ROUTE_CALLS.set(module, result);
  return result;
}

/** Kinds a route table's rows sit under (`lazyRouteRowsOfModuleV1`). */
const ROUTE_STRUCTURE_KINDS: ReadonlySet<string> = new Set([
  "VarDecl",
  "Call",
  "ArrayLit",
  "ObjectLit",
  "AsExpr",
  "NonNull",
]);

const UNREAD_LAZY_ROW: LazyRouteRowV1 = Object.freeze({ kind: "unread" });
const KEPT_LAZY_ROW: LazyRouteRowV1 = Object.freeze({ kind: "unread", kept: true });

/** `occurrence` of `module` looked through `as` and `!`. */
function peelOccurrence(module: DeclNode, occurrence: readonly number[]): readonly number[] {
  const out = [...occurrence];
  for (let node = nodeAtPath(module, out); node !== undefined; node = nodeAtPath(module, out)) {
    if (AsExpr.is(node)) out.push(AsExpr.slots.operand);
    else if (NonNull.is(node)) out.push(NonNull.slots.operand);
    else break;
  }
  return out;
}
