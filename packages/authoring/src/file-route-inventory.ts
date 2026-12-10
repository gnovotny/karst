/**
 * The retained file-route inventory of one prepared snapshot. Cold
 * callers derive every module's route facts; warm callers re-derive only the changed and affected
 * modules and rebuild the inventory only when some module's facts changed. A body edit that keeps
 * a module's role tuple and root shape therefore reuses the predecessor inventory unchanged, and
 * with it the page structure an image binds.
 */
import type { NativeFileRoutePagesV1 } from "@karst/atlas";
import { workCount } from "@karst/crypto/work";
import {
  FILE_ROUTE_HTTP_METHODS,
  fileRouteHttpPageConflictsV1,
  fileRouteHttpProfileUnsupportedV1,
  fileRouteHttpPublicAssetConflictsV1,
  fileRouteHttpServingV1,
  fileRouteInventoryV1,
  fileRouteMixedClientProjectionV1,
  fileRouteModuleFactsV1,
  nativeFileRoutePagesStructureV1,
  sameFileRouteModuleFactsV1,
  serverBodyImportLocalsV1,
  type FileRouteDeclaredPageV1,
  type FileRouteDiagnosticV1,
  type FileRouteHttpEntryStructureV1,
  type FileRouteHttpExecutorV1,
  type FileRouteHttpMethodV1,
  type FileRouteHttpProfileReasonV1,
  type FileRouteInventoryV1,
  type FileRouteModuleFactsV1,
} from "@karst/nf-transform";
import {
  forEachRuntimeChild,
  declarationLocalNames,
  moduleStatements,
  resolveSpecifier,
  routeImportBindingV1,
  type NormNode,
  type ResolutionProjectV1,
  type RoutingConfigurationV1,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import {
  Arrow,
  Call,
  ChainCall,
  ClassDecl,
  ClassField,
  ComponentDecl,
  DynamicImport,
  FuncDecl,
  FunctionExpr,
  Ident,
  ImportDecl,
  Member,
  ComputedMethodProp,
  ComputedProp,
  MethodProp,
  NamespaceImportDecl,
  New,
  ObjectLit,
  Prop,
  SideEffectImport,
  VarDecl,
} from "@karst/nf-core/nodes";
import { isHostAssetPathV1 } from "@karst/app-host/asset-path";
import {
  publicFileReservedHostPathV1,
  reservedHostPathV1,
} from "@karst/app-host/reserved-host-paths";
import { canonicalBytewiseCompare } from "@karst/crypto";

/** Work spent deriving one snapshot's inventory from its predecessor, or from nothing. */
interface FileRouteInventoryWorkV1 {
  /** Modules whose route facts were derived from NF. */
  readonly moduleFacts: number;
  /** Project inventory derivations (tree, conflicts, structure version). */
  readonly inventoryBuilds: number;
}

export interface RetainedFileRouteInventoryV1 {
  readonly routing: RoutingConfigurationV1;
  /** Route facts of every module that has any, by path. */
  readonly modules: ReadonlyMap<string, FileRouteModuleFactsV1>;
  readonly inventory: FileRouteInventoryV1;
  /**
   * Leaf page paths of each module's `createRouter` table rows (the shared route projection),
   * under `pages: "explicit"` only.
   */
  readonly declaredPages: ReadonlyMap<string, readonly FileRouteDeclaredPageV1[]>;
  /** The inventory's refusals plus HTTP/page conflicts and handler profile refusals. */
  readonly diagnostics: readonly FileRouteDiagnosticV1[];
  readonly work: FileRouteInventoryWorkV1;
}

const sameRouting = (left: RoutingConfigurationV1, right: RoutingConfigurationV1): boolean =>
  left.directory === right.directory && left.pages === right.pages;

const reservedHostPath = (path: string, scope: "page" | "http"): string | undefined =>
  reservedHostPathV1(path, scope)?.id;

/**
 * Public files the host cannot serve. A served URL the host owns is refused
 * KST_ROUTE_RESERVED_HOST_PATH: a `public/` file publishes at the origin root (`public/health` at
 * `/health`), where host dispatch answers first, and a file under `/__karst/style/` would join the
 * publication's compiled style assets. An exact collision with a publication file is refused when
 * the publication is built. Any other path under `public/` must pass the host image's asset path
 * grammar (`isHostAssetPathV1`), refused KST_PUBLIC_ASSET_PATH_INVALID with the lower-case name
 * when lower-casing fixes it and that name is neither host-owned nor already a project file. `assetPaths` are project paths. Browser-profile admission refuses
 * the karstbox host roots as KST_ROUTE_IN_HOST_NAMESPACE, so `browserProfile` leaves those rows to it.
 */
export function publicAssetHostPathDiagnosticsV1(
  assetPaths: Iterable<string>,
  browserProfile: boolean,
): readonly FileRouteDiagnosticV1[] {
  const diagnostics: FileRouteDiagnosticV1[] = [];
  const files = new Set(assetPaths);
  for (const file of files) {
    if (!file.startsWith("public/")) continue;
    const served = file.slice("public/".length);
    const path = `/${served}`;
    const reserved = publicFileReservedHostPathV1(path);
    if (reserved !== undefined) {
      if (browserProfile && reserved.id.startsWith("browser-host")) continue;
      diagnostics.push(
        Object.freeze({
          code: "KST_ROUTE_RESERVED_HOST_PATH",
          fault: "user",
          file,
          message: `KST_ROUTE_RESERVED_HOST_PATH: ${file} serves ${path}, which the host reserves (${reserved.id})`,
          repair: Object.freeze({
            id: "route-host-path-conflict",
            params: Object.freeze({ file, path, reserved: reserved.id, kind: "asset" }),
          }),
        }),
      );
      continue;
    }
    if (isHostAssetPathV1(served)) continue;
    // The lower-case name is suggested only when it is servable, free and not host-owned.
    const lowerCase = served.toLowerCase();
    const suggested =
      isHostAssetPathV1(lowerCase) &&
      !files.has(`public/${lowerCase}`) &&
      publicFileReservedHostPathV1(`/${lowerCase}`) === undefined;
    diagnostics.push(
      Object.freeze({
        code: "KST_PUBLIC_ASSET_PATH_INVALID",
        fault: "user",
        file,
        message: `KST_PUBLIC_ASSET_PATH_INVALID: ${file} is not a servable asset name: use lower-case letters, digits, '.', '_' and '-', each name starting with a letter or digit`,
        repair: Object.freeze({
          id: "rename-public-asset",
          params: Object.freeze({
            file,
            ...(suggested ? { suggestedFile: `public/${lowerCase}` } : {}),
          }),
        }),
      }),
    );
  }
  return Object.freeze(diagnostics);
}

/**
 * The inventory of a snapshot with `routing`. With a predecessor of the same routing and
 * `changedPaths`, only those modules are re-derived; otherwise every module in `allPaths()` is.
 * `moduleAt` returns the snapshot's current NF of a module path, or undefined for a removed module.
 */
export function updateFileRouteInventoryV1(input: {
  readonly routing: RoutingConfigurationV1;
  readonly before: RetainedFileRouteInventoryV1 | undefined;
  readonly changedPaths: readonly string[] | undefined;
  readonly allPaths: () => readonly string[];
  readonly moduleAt: (path: string) => NormNode | undefined;
  /** Leaf page paths of the module's `createRouter` table rows; read only under `pages: "explicit"`. */
  readonly declaredPagesAt: (path: string) => readonly string[];
  /** The module's selected executor; undefined when its execution directive refuses on its own. */
  readonly httpExecutorAt: (path: string) => FileRouteHttpExecutorV1 | undefined;
  /** The snapshot's saved project asset paths (`public/…` among them). */
  readonly assetPaths: () => readonly string[];
}): RetainedFileRouteInventoryV1 {
  const before =
    input.before !== undefined &&
    input.changedPaths !== undefined &&
    sameRouting(input.before.routing, input.routing)
      ? input.before
      : undefined;
  const paths = before === undefined ? input.allPaths() : input.changedPaths!;
  const project: ResolutionProjectV1 = { moduleAt: (path) => input.moduleAt(path) as never };
  const modules = new Map(before?.modules ?? []);
  let moduleFacts = 0;
  const declaredPages = new Map(before?.declaredPages ?? []);
  const explicit = input.routing.pages === "explicit";
  let changed = before === undefined;
  for (const path of new Set(paths)) {
    const module = input.moduleAt(path);
    moduleFacts += module === undefined ? 0 : 1;
    // A route table path edit changes no route facts but can create or clear a conflict.
    if (explicit) {
      const pages = module === undefined ? [] : input.declaredPagesAt(path);
      if (pages.length === 0) declaredPages.delete(path);
      else
        declaredPages.set(
          path,
          Object.freeze(
            [...new Set(pages)].map((page) => Object.freeze({ file: path, path: page })),
          ),
        );
    }
    const next =
      module === undefined
        ? undefined
        : fileRouteModuleFactsV1(project, input.routing, path, module);
    if (sameFileRouteModuleFactsV1(modules.get(path), next)) continue;
    changed = true;
    if (next === undefined) modules.delete(path);
    else modules.set(path, next);
  }
  workCount("file-routes.module-facts", moduleFacts);
  // An unchanged inventory is the predecessor's object, so its page structure is reused with it.
  const reused = !changed && before !== undefined;
  if (!reused) workCount("file-routes.inventory-builds");
  const inventory = reused
    ? before.inventory
    : fileRouteInventoryV1({ routing: input.routing, modules: modules.values(), reservedHostPath });
  return Object.freeze({
    routing: input.routing,
    modules,
    inventory,
    declaredPages,
    diagnostics: pathsCycleDiagnosticsV1(
      inventory,
      input.moduleAt,
      httpDiagnostics(inventory, declaredPages, input.httpExecutorAt, input.assetPaths),
    ),
    work: Object.freeze({ moduleFacts, inventoryBuilds: reused ? 0 : 1 }),
  });
}

/** What one module runs while it loads, by local name. */
interface ModuleLoadFactsV1 {
  /** Names read outside every function body: by top-level initializers and statements. */
  readonly reads: ReadonlySet<string>;
  /**
   * The names among `reads` called or constructed there, or whose member is read there
   * (`f.call(…)`, a static getter `C.home`), and every name a function run there reads: an
   * immediately called one, or one passed to a method call (`xs.map((x) => …)`).
   */
  readonly calls: ReadonlySet<string>;
  /**
   * Each top-level function, component or class, and every name its body reads at any depth; a
   * top-level `const` initialized to another name (`const run = helper`) has that name as its body,
   * and one initialized to an object literal the names its function-valued members read.
   */
  readonly functions: ReadonlyMap<string, ReadonlySet<string>>;
  /** Each name a top-level `const`/`let` binds, and the names its initializer reads at load. */
  readonly derivations: ReadonlyMap<string, ReadonlySet<string>>;
  /** Top-level bindings initialized by `createRouter(…)`. */
  readonly routers: ReadonlySet<string>;
  /** Each non-exported project value import: its local, target and imported name. */
  readonly imports: ReadonlyMap<string, readonly [target: string, name: string]>;
}

/** Per module NF node, so an unchanged module is never walked again. */
const MODULE_LOAD_FACTS = new WeakMap<NormNode, ModuleLoadFactsV1>();

/** Nodes whose body runs when called, not when the enclosing code evaluates. */
const FUNCTION_KINDS: ReadonlySet<string> = new Set([
  "Arrow",
  "FunctionExpr",
  "FuncDecl",
  "ComponentDecl",
  "ClassMethod",
  "ClassComputedMethod",
  "ClassConstructor",
  "InlineServerFunction",
  "InlineServerCallableDecl",
]);

/**
 * `module`'s load facts. Names are not resolved against inner scopes: a function-local binding
 * that shadows an import counts as the import, which can only refuse more. A function passed to
 * a call whose callee is a name (`query(fn)`, `lazy(fn)`) is deferred; one passed to a method call
 * (`xs.map(fn)`, `Array.from(xs, fn)`) runs now. A member read of a name (`f.call(…)`,
 * `f.apply(…)`, a class's static getter or method) counts the name as called. Tagged templates
 * need no rule: NF admits them only inside a `"use server"` body, which never runs at load.
 */
function moduleLoadFactsV1(module: NormNode): ModuleLoadFactsV1 {
  const cached = MODULE_LOAD_FACTS.get(module);
  if (cached !== undefined) return cached;
  const reads = new Set<string>();
  const calls = new Set<string>();
  const functions = new Map<string, ReadonlySet<string>>();
  const derivations = new Map<string, ReadonlySet<string>>();
  const routers = new Set<string>();
  const imports = new Map<string, readonly [string, string]>();
  const createRouter = new Set<string>();
  const every = (node: NormNode, into: Set<string>): void => {
    if (Ident.is(node)) into.add(Ident.name(node));
    else forEachRuntimeChild(node, (child) => every(child as NormNode, into));
  };
  const atLoad = (node: NormNode, read: Set<string>): void => {
    if (Ident.is(node)) {
      read.add(Ident.name(node));
      return;
    }
    if (FUNCTION_KINDS.has(node.kind)) return;
    // An instance field initializes per construction; a static one runs now.
    if (ClassField.is(node) && !ClassField.static(node)) return;
    const runs = (fn: NormNode): void => {
      const body = new Set<string>();
      every(fn, body);
      for (const name of body) {
        read.add(name);
        calls.add(name);
      }
    };
    if (Call.is(node) || New.is(node) || ChainCall.is(node)) {
      const callee = Call.is(node)
        ? (Call.callee(node) as NormNode)
        : New.is(node)
          ? (New.callee(node) as NormNode)
          : undefined;
      if (callee !== undefined && Ident.is(callee)) calls.add(Ident.name(callee));
      else if (callee !== undefined && (Arrow.is(callee) || FunctionExpr.is(callee))) runs(callee);
      else if (!New.is(node)) {
        // A method call may call the functions passed to it now.
        for (const arg of (Call.is(node) ? Call.args(node) : ChainCall.args(node)) as NormNode[]) {
          if (Arrow.is(arg) || FunctionExpr.is(arg)) runs(arg);
          else if (Ident.is(arg)) calls.add(Ident.name(arg));
        }
      }
    }
    if (Member.is(node)) {
      const object = Member.object(node) as NormNode;
      if (Ident.is(object)) calls.add(Ident.name(object));
    }
    forEachRuntimeChild(node, (child) => atLoad(child as NormNode, read));
  };
  for (const statement of moduleStatements(module)) {
    if (ImportDecl.is(statement)) {
      if (statement.exported === true || ImportDecl.typeOnly(statement)) continue;
      const project = ImportDecl.targetKind(statement) === "project";
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (ImportDecl.bindingMode(statement, index) !== "value") continue;
        const local = ImportDecl.bindingLocal(statement, index);
        const imported = ImportDecl.bindingImported(statement, index);
        if (project) imports.set(local, [ImportDecl.target(statement), imported]);
        else if (ImportDecl.target(statement) === "@solidjs/router" && imported === "createRouter")
          createRouter.add(local);
      }
      continue;
    }
    if (NamespaceImportDecl.is(statement) || SideEffectImport.is(statement)) continue;
    if (FuncDecl.is(statement) || ComponentDecl.is(statement)) {
      const body = new Set<string>();
      every(statement, body);
      functions.set(
        FuncDecl.is(statement) ? FuncDecl.name(statement) : ComponentDecl.name(statement),
        body,
      );
      continue;
    }
    if (ClassDecl.is(statement)) {
      // Constructing it runs its constructor and field initializers; its static fields and
      // heritage run now.
      const body = new Set<string>();
      every(statement, body);
      functions.set(ClassDecl.name(statement), body);
    } else if (VarDecl.is(statement)) {
      const target = VarDecl.target(statement) as NormNode;
      const init = VarDecl.init(statement) as NormNode | undefined;
      if (init !== undefined && Ident.is(target) && (Arrow.is(init) || FunctionExpr.is(init))) {
        const body = new Set<string>();
        every(init, body);
        functions.set(Ident.name(target), body);
        continue;
      }
      // Calling the alias calls the name it holds.
      if (init !== undefined && Ident.is(target) && Ident.is(init))
        functions.set(Ident.name(target), new Set([Ident.name(init)]));
      // A member call (`links.user(1)`) may run any function-valued member.
      else if (init !== undefined && Ident.is(target) && ObjectLit.is(init)) {
        const body = new Set<string>();
        for (const property of ObjectLit.properties(init) as NormNode[]) {
          const fn = MethodProp.is(property)
            ? MethodProp.method(property)
            : ComputedMethodProp.is(property)
              ? ComputedMethodProp.method(property)
              : Prop.is(property)
                ? Prop.value(property)
                : ComputedProp.is(property)
                  ? ComputedProp.value(property)
                  : undefined;
          if (fn !== undefined && (Arrow.is(fn as NormNode) || FunctionExpr.is(fn as NormNode)))
            every(fn as NormNode, body);
        }
        if (body.size > 0) functions.set(Ident.name(target), body);
      }
      const read = new Set<string>();
      atLoad(statement, read);
      for (const name of read) reads.add(name);
      for (const name of declarationLocalNames(statement)) derivations.set(name, read);
      const callee =
        init !== undefined && Call.is(init) ? (Call.callee(init) as NormNode) : undefined;
      if (
        Ident.is(target) &&
        callee !== undefined &&
        Ident.is(callee) &&
        createRouter.has(Ident.name(callee))
      )
        routers.add(Ident.name(target));
      continue;
    }
    atLoad(statement, reads);
  }
  const facts = Object.freeze({ reads, calls, functions, derivations, routers, imports });
  MODULE_LOAD_FACTS.set(module, facts);
  return facts;
}

/** A Router-module binding some code reads, and the imported functions it calls to reach it. */
interface RouterReadV1 {
  readonly binding: string;
  /** `module#function` of each imported function on the way, outermost first. */
  readonly calls: readonly string[];
}

/**
 * `diagnostics` plus KST_ROUTE_EXPORTS_INVALID `paths-cycle`: under file pages, a route file exporting `route`
 * whose load reads the file-pages Router or a binding its module derives from it at load (`const
 * { paths } = Router`, `const p = Router.paths`), itself or in a module it loads through value or
 * side-effect imports, barrels routed through. A read counts in a top-level initializer or
 * statement, in a function run there (immediately called or passed to a method call), or in the
 * body of a function or class called, constructed or member-read there (`f.call(…)`, a static
 * getter), directly or through a `const` alias, or of a function-valued member of a `const` object
 * literal whose member is read there (`links.user(1)`): of the same module or imported (a body
 * counts every function it names as called). Building the Router reads every page's
 * `route`, so such a read meets that page's unfinished `route`. A read inside a function or
 * component body nothing runs at load admits; type-only imports and `import()` are not followed.
 * Load facts are derived once per module NF; per snapshot each module's load and each function
 * body is judged once, and a module whose imports were all walked without a read is not walked
 * again for another page.
 */
function pathsCycleDiagnosticsV1(
  inventory: FileRouteInventoryV1,
  moduleAt: (path: string) => NormNode | undefined,
  diagnostics: readonly FileRouteDiagnosticV1[],
): readonly FileRouteDiagnosticV1[] {
  if (inventory.routing.pages !== "files" || inventory.roots.length === 0) return diagnostics;
  const pages = inventory.entries.filter((entry) => entry.roles.config);
  if (pages.length === 0) return diagnostics;
  const roots = new Set(inventory.roots);
  const routed = (target: string, name: string): string =>
    routeImportBindingV1(target, name, moduleAt) ?? target;
  const factsAt = (path: string) => {
    const module = moduleAt(path);
    return module === undefined ? undefined : moduleLoadFactsV1(module);
  };
  const edges = (path: string): readonly string[] => {
    const module = moduleAt(path);
    if (module === undefined) return [];
    const rows = moduleImportRowsV1(module);
    return [
      ...rows.whole,
      ...rows.bindings.map(([target, name]) => routed(target, name)),
      ...rows.reExports.map(([target, name]) => routed(target, name)),
    ];
  };
  /** A Router module's `createRouter` bindings and the bindings derived from them at load. */
  const derived = new Map<string, ReadonlySet<string>>();
  const derivedAt = (path: string): ReadonlySet<string> => {
    let names = derived.get(path);
    if (names === undefined) {
      const facts = factsAt(path);
      const found = new Set(facts?.routers ?? []);
      for (let grew = true; grew && facts !== undefined;) {
        grew = false;
        for (const [name, read] of facts.derivations) {
          if (found.has(name) || ![...read].some((inner) => found.has(inner))) continue;
          found.add(name);
          grew = true;
        }
      }
      names = found;
      derived.set(path, names);
    }
    return names;
  };
  /**
   * What code of `path` reads of a Router module, given the names it reads and calls; local
   * functions it calls and imported functions it calls are followed.
   */
  const readsRouter = (
    path: string,
    read: Iterable<string>,
    called: Iterable<string>,
  ): RouterReadV1 | undefined => {
    const facts = factsAt(path);
    if (facts === undefined) return undefined;
    const names = new Set(read);
    const calledNames = new Set(called);
    const pending = [...calledNames];
    const entered = new Set<string>();
    while (pending.length > 0) {
      const name = pending.pop()!;
      const body = facts.functions.get(name);
      if (body === undefined || entered.has(name)) continue;
      entered.add(name);
      for (const inner of body) {
        names.add(inner);
        // A body may call any function it names.
        if (!calledNames.has(inner)) {
          calledNames.add(inner);
          pending.push(inner);
        }
      }
    }
    const own = roots.has(path) ? derivedAt(path) : undefined;
    for (const name of names) {
      if (own?.has(name) === true && !facts.imports.has(name)) return { binding: name, calls: [] };
      const imported = facts.imports.get(name);
      if (imported === undefined) continue;
      const declaring = routed(imported[0], imported[1]);
      if (roots.has(declaring) && derivedAt(declaring).has(imported[1]))
        return { binding: imported[1], calls: [] };
      if (calledNames.has(name)) {
        const found = bodyReadsRouter(declaring, imported[1]);
        if (found !== undefined)
          return {
            binding: found.binding,
            calls: [`${declaring}#${imported[1]}`, ...found.calls],
          };
      }
    }
    return undefined;
  };
  // A body still being judged reads as nothing to the bodies it reaches; their negative verdicts
  // are kept only once no body is still being judged, so the visiting order cannot fix one.
  const bodies = new Map<string, RouterReadV1 | null>();
  const judging = new Set<string>();
  let reachedJudging = false;
  const bodyReadsRouter = (path: string, name: string): RouterReadV1 | undefined => {
    const key = `${path}\0${name}`;
    const known = bodies.get(key);
    if (known !== undefined) return known ?? undefined;
    if (judging.has(key)) {
      reachedJudging = true;
      return undefined;
    }
    judging.add(key);
    const outer = reachedJudging;
    reachedJudging = false;
    const found = readsRouter(path, [name], [name]);
    judging.delete(key);
    if (found !== undefined || !reachedJudging || judging.size === 0)
      bodies.set(key, found ?? null);
    reachedJudging = judging.size > 0 && (outer || reachedJudging);
    return found;
  };
  const loads = new Map<string, RouterReadV1 | null>();
  const loadReadsRouter = (path: string): RouterReadV1 | undefined => {
    let found = loads.get(path);
    if (found === undefined) {
      const facts = factsAt(path);
      found = (facts && readsRouter(path, facts.reads, facts.calls)) ?? null;
      loads.set(path, found);
    }
    return found ?? undefined;
  };
  // Modules whose imports a finished walk visited without a read: no other page's walk enters them.
  const clean = new Set<string>();
  const refusals: FileRouteDiagnosticV1[] = [];
  for (const { file } of pages) {
    const parent = new Map<string, string>([[file, file]]);
    const queue = [file];
    let reader: string | undefined;
    let read: RouterReadV1 | undefined;
    for (let index = 0; index < queue.length && reader === undefined; index += 1) {
      const path = queue[index]!;
      read = loadReadsRouter(path);
      if (read !== undefined) {
        reader = path;
        break;
      }
      for (const target of edges(path)) {
        // The Router's own module loads first and reads no page.
        if (parent.has(target) || roots.has(target) || clean.has(target)) continue;
        parent.set(target, path);
        queue.push(target);
      }
    }
    if (reader === undefined || read === undefined) {
      for (const path of queue) clean.add(path);
      continue;
    }
    const imports: string[] = [];
    for (let path = reader; path !== file; path = parent.get(path)!) imports.unshift(path);
    const reads =
      read.calls.length === 0
        ? `reads \`${read.binding}\` of the file-pages Router's module while loading`
        : `calls ${read.calls.join(", which calls ")} while loading, which reads \`${read.binding}\` of the file-pages Router's module`;
    refusals.push(
      Object.freeze({
        code: "KST_ROUTE_EXPORTS_INVALID",
        fault: "user",
        message:
          `KST_ROUTE_EXPORTS_INVALID: ${file} exports \`route\` and ${
            imports.length === 0 ? "" : `imports ${imports.join(", which imports ")}, which `
          }${reads}; that builds the Router, which reads this page's \`route\` before it exists. ` +
          "Read it inside a function or component body nothing calls while the page loads, " +
          'or write the link as a literal path ("/users/2")',
        file,
        repair: Object.freeze({
          id: "route-export-invalid",
          params: Object.freeze({
            file,
            reason: "paths-cycle",
            exports: Object.freeze(["route"]),
            imports: Object.freeze(imports),
            ...(read.calls.length === 0 ? {} : { calls: Object.freeze([...read.calls]) }),
          }),
        }),
      }),
    );
  }
  return refusals.length === 0 ? diagnostics : Object.freeze([...diagnostics, ...refusals]);
}

/**
 * HTTP refusals the inventory cannot see: a GET or HEAD handler at a declared page path or at a
 * `public/` asset path, and a handler its modules' selected executors cannot serve
 * (`fileRouteHttpServingV1`). They read state outside the route facts, so they are recomputed for
 * every snapshot; their work is bounded by the HTTP entries and the saved assets.
 */
function httpDiagnostics(
  inventory: FileRouteInventoryV1,
  declaredPages: ReadonlyMap<string, readonly FileRouteDeclaredPageV1[]>,
  httpExecutorAt: (path: string) => FileRouteHttpExecutorV1 | undefined,
  assetPaths: () => readonly string[],
): readonly FileRouteDiagnosticV1[] {
  const extra: FileRouteDiagnosticV1[] = [];
  if (inventory.routing.pages === "explicit" && declaredPages.size > 0) {
    extra.push(...fileRouteHttpPageConflictsV1(inventory, [...declaredPages.values()].flat()));
  }
  if (inventory.entries.length > 0)
    extra.push(...fileRouteHttpPublicAssetConflictsV1(inventory, assetPaths()));
  // One refusal per refused module and reason names that module, which its repair changes.
  const refused = new Map<
    string,
    {
      readonly path: string;
      readonly reason: FileRouteHttpProfileReasonV1;
      readonly routeFiles: Set<string>;
      readonly methods: Set<FileRouteHttpMethodV1>;
    }
  >();
  for (const entry of inventory.entries) {
    for (const handler of entry.handlers) {
      if (handler.declaration === null) continue;
      const selected = fileRouteHttpServingV1(
        entry.file,
        handler.method,
        handler.declaration,
        httpExecutorAt,
      );
      // A relaxed mixed route file would need the handlers cut out of its interpreted client unit.
      const serving =
        selected?.kind === "interpreter" && entry.roles.page && inventory.routing.pages === "files"
          ? {
              kind: "refused" as const,
              modulePath: entry.file,
              reason: "interpreted-page" as const,
            }
          : selected;
      if (serving?.kind !== "refused") continue;
      const key = `${serving.modulePath}\0${serving.reason}`;
      const row = refused.get(key) ?? {
        path: serving.modulePath,
        reason: serving.reason,
        routeFiles: new Set(),
        methods: new Set(),
      };
      row.routeFiles.add(entry.file);
      row.methods.add(handler.method);
      refused.set(key, row);
    }
  }
  for (const [, row] of [...refused].sort(([left], [right]) =>
    canonicalBytewiseCompare(left, right),
  )) {
    extra.push(
      fileRouteHttpProfileUnsupportedV1(
        row.path,
        [...row.routeFiles],
        FILE_ROUTE_HTTP_METHODS.filter((method) => row.methods.has(method)),
        row.reason,
      ),
    );
  }
  if (extra.length === 0) return inventory.diagnostics;
  return Object.freeze([...inventory.diagnostics, ...extra]);
}

/**
 * The client side of a project's HTTP handlers and `server-only` modules (no server-only code in
 * the client projection). `serverOnly` names the modules the client compile omits: every module
 * that runs a handler (a route file, or a module declaring a handler a route file re-exports),
 * every module marked `import "server-only"`, and every module those reach that no client module
 * reaches. A mixed route file (a file page that also exports methods) is a client module whose
 * browser projection omits its handlers and what only they reach
 * (`fileRouteMixedClientProjectionV1`, which the client compile applies), so only the modules
 * those omitted parts import can become server-only. No client module links an import that only
 * its `"use server"` bodies read (`serverBodyImportLocalsV1`); the client compile drops it when
 * its target is server-only (`fileRouteClientProjectV1`). `diagnostics` refuses a client module
 * that imports a handler module, a mixed file's method export or a marked module, and a handler
 * or marked module selected as the client entry.
 */
export interface FileRouteClientProjectionV1 {
  /** Sorted. */
  readonly serverOnly: readonly string[];
  readonly diagnostics: readonly FileRouteDiagnosticV1[];
}

const NO_CLIENT_PROJECTION: FileRouteClientProjectionV1 = Object.freeze({
  serverOnly: Object.freeze([]),
  diagnostics: Object.freeze([]),
});

/** The import statements of one module NF, by role; `import()` needs a whole-module walk. */
interface ModuleImportRowsV1 {
  /** Side-effect and value namespace imports. */
  readonly whole: readonly string[];
  /** Value bindings of non-exported imports, before routing through re-exports. */
  readonly bindings: readonly (readonly [target: string, name: string])[];
  /** Value bindings of `export { … } from` statements. */
  readonly reExports: readonly (readonly [target: string, name: string])[];
  /** Literal `import()` specifiers. */
  readonly dynamic: readonly string[];
}

/** Per module NF node, so an unchanged module is never walked again. */
const MODULE_IMPORT_ROWS = new WeakMap<NormNode, ModuleImportRowsV1>();
const MIXED_CLIENT_ROWS = new WeakMap<NormNode, ModuleImportRowsV1>();
const CLIENT_ROWS = new WeakMap<NormNode, ModuleImportRowsV1>();

/**
 * The import rows of `module` without the value import bindings named in `omitted` and the
 * re-exports named in `methods`; `dynamic` are the kept `import()` specifiers.
 */
function keptImportRowsV1(
  module: NormNode,
  omitted: ReadonlySet<string>,
  methods: ReadonlySet<string>,
  dynamic: readonly string[],
): ModuleImportRowsV1 {
  const whole: string[] = [];
  const bindings: (readonly [string, string])[] = [];
  const reExports: (readonly [string, string])[] = [];
  for (const node of moduleStatements(module)) {
    if (ImportDecl.is(node)) {
      if (ImportDecl.targetKind(node) !== "project" || ImportDecl.typeOnly(node)) continue;
      const target = ImportDecl.target(node);
      for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
        if (ImportDecl.bindingMode(node, index) !== "value") continue;
        const local = ImportDecl.bindingLocal(node, index);
        if (node.exported === true) {
          if (!methods.has(local))
            reExports.push([target, ImportDecl.bindingImported(node, index)]);
        } else if (!omitted.has(local)) {
          bindings.push([target, ImportDecl.bindingImported(node, index)]);
        }
      }
    } else if (NamespaceImportDecl.is(node)) {
      if (
        NamespaceImportDecl.targetKind(node) === "project" &&
        NamespaceImportDecl.mode(node) === "value" &&
        !omitted.has(NamespaceImportDecl.local(node))
      ) {
        whole.push(NamespaceImportDecl.target(node));
      }
    } else if (SideEffectImport.is(node) && SideEffectImport.targetKind(node) === "project") {
      whole.push(SideEffectImport.target(node));
    }
  }
  return Object.freeze({ whole, bindings, reExports, dynamic });
}

/**
 * The import rows the browser projection of a mixed route file keeps: bindings its kept code may
 * read outside `"use server"` bodies, side-effect imports, re-exports other than its methods and
 * kept `import()`s. Derived once per module NF, so only an edited mixed file is projected again.
 */
function mixedClientImportRowsV1(module: NormNode): ModuleImportRowsV1 | undefined {
  const cached = MIXED_CLIENT_ROWS.get(module);
  if (cached !== undefined) return cached;
  const projection = fileRouteMixedClientProjectionV1(module);
  if (projection === undefined) return undefined;
  workCount("file-routes.mixed-projections");
  const rows = keptImportRowsV1(
    module,
    new Set([...projection.omittedImportLocals, ...serverBodyImportLocalsV1(module)]),
    new Set(projection.methods),
    projection.keptDynamicImports,
  );
  MIXED_CLIENT_ROWS.set(module, rows);
  return rows;
}

/**
 * The import rows the browser links of a module that is not a mixed route file: every row but the
 * bindings only `"use server"` bodies read (`serverBodyImportLocalsV1`). Derived once per module NF.
 */
function clientImportRowsV1(module: NormNode): ModuleImportRowsV1 {
  const cached = CLIENT_ROWS.get(module);
  if (cached !== undefined) return cached;
  const all = moduleImportRowsV1(module);
  const omitted = serverBodyImportLocalsV1(module);
  const rows = omitted.size === 0 ? all : keptImportRowsV1(module, omitted, new Set(), all.dynamic);
  CLIENT_ROWS.set(module, rows);
  return rows;
}

function moduleImportRowsV1(module: NormNode): ModuleImportRowsV1 {
  const cached = MODULE_IMPORT_ROWS.get(module);
  if (cached !== undefined) return cached;
  const whole: string[] = [];
  const bindings: (readonly [string, string])[] = [];
  const reExports: (readonly [string, string])[] = [];
  const dynamic: string[] = [];
  for (const node of moduleStatements(module)) {
    if (ImportDecl.is(node)) {
      if (ImportDecl.targetKind(node) !== "project" || ImportDecl.typeOnly(node)) continue;
      const target = ImportDecl.target(node);
      for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
        if (ImportDecl.bindingMode(node, index) !== "value") continue;
        (node.exported === true ? reExports : bindings).push([
          target,
          ImportDecl.bindingImported(node, index),
        ]);
      }
    } else if (NamespaceImportDecl.is(node)) {
      if (
        NamespaceImportDecl.targetKind(node) === "project" &&
        NamespaceImportDecl.mode(node) === "value"
      ) {
        whole.push(NamespaceImportDecl.target(node));
      }
    } else if (SideEffectImport.is(node) && SideEffectImport.targetKind(node) === "project") {
      whole.push(SideEffectImport.target(node));
    }
  }
  const walk = (node: NormNode): void => {
    if (DynamicImport.is(node)) {
      const specifier = constantImportSpecifierV1(module, node);
      if (specifier !== undefined) dynamic.push(specifier);
    }
    forEachRuntimeChild(node, walk);
  };
  walk(module);
  const rows = Object.freeze({ whole, bindings, reExports, dynamic });
  MODULE_IMPORT_ROWS.set(module, rows);
  return rows;
}

/**
 * Derive the client projection from the HTTP table and the import graph. Work is bounded by the
 * handler modules, the modules they reach, those modules' importers and the barrels between them;
 * a module outside them is a client module as before. A type-only import names no runtime module.
 *
 * Handler reach follows every runtime import statement, re-exports included, because the server
 * code keeps re-exports for module initialization. Client reach follows what the client
 * compile links: each value binding's routed declaring module (a barrel's other re-exports add
 * nothing), side-effect imports, and `import()` of a module with all its exports. `clientEntry`
 * is read only when one of those modules can hold the client entry (`entryCandidateAt`), because
 * an entry is a client root nobody imports.
 */
export function fileRouteClientProjectionV1(input: {
  readonly entries: readonly FileRouteHttpEntryStructureV1[];
  readonly moduleAt: (path: string) => NormNode | undefined;
  /** Modules with any resolved module edge to `path`. */
  readonly importersOf: (path: string) => readonly string[];
  readonly entryCandidateAt: (path: string) => boolean;
  /** The client entry module path, resolved by its owner. */
  readonly clientEntryPath: () => string | undefined;
  /** Whether the module is selected for the interpreter on `host`. */
  readonly interpretedAt: (path: string, host: "client" | "server") => boolean;
  /** The modules marked `import "server-only"`. */
  readonly serverOnlyModules: readonly string[];
  /** The file pages (layouts included) the generated route manifest loads in the browser. */
  readonly filePages: readonly string[];
}): FileRouteClientProjectionV1 {
  const hosted = new Map<string, Set<string>>();
  const host = (path: string, name: string) => {
    const names = hosted.get(path) ?? new Set<string>();
    names.add(name);
    hosted.set(path, names);
  };
  // Mixed route files keep their page in the browser; one whose page the interpreted client runs is
  // refused (KST_HTTP_HANDLER_PROFILE_UNSUPPORTED `interpreted-page`) and stays wholly server-side here. Interpreted on both
  // hosts, the HTTP refusals refuse it (`httpDiagnostics`); a compiled server's handlers are
  // refused here, since the interpreted client unit would still hold them.
  const mixed = new Map<string, ReadonlySet<string>>();
  const interpretedPages = new Map<string, Set<FileRouteHttpMethodV1>>();
  for (const entry of input.entries) {
    const interpretedPage = entry.page === true && input.interpretedAt(entry.file, "client");
    if (interpretedPage && !input.interpretedAt(entry.file, "server")) {
      interpretedPages.set(
        entry.file,
        (interpretedPages.get(entry.file) ?? new Set()).add(entry.method),
      );
    }
    const module = entry.page === true && !interpretedPage ? input.moduleAt(entry.file) : undefined;
    const rows = module === undefined ? undefined : mixedClientImportRowsV1(module);
    if (rows !== undefined) {
      mixed.set(entry.file, new Set([...(mixed.get(entry.file) ?? []), entry.export]));
    } else {
      host(entry.file, entry.export);
    }
    if (entry.declaration.modulePath !== entry.file)
      host(entry.declaration.modulePath, entry.declaration.localName);
  }
  const marked = new Set(input.serverOnlyModules);
  if (hosted.size === 0 && mixed.size === 0 && marked.size === 0) return NO_CLIENT_PROJECTION;
  workCount("file-routes.client-projections");
  const pageReferences: FileRouteDiagnosticV1[] = [];
  for (const path of [...mixed.keys()].sort(canonicalBytewiseCompare)) {
    const read = fileRouteMixedClientProjectionV1(input.moduleAt(path)!)!.referencedMethods;
    if (read.length === 0) continue;
    pageReferences.push(
      Object.freeze({
        code: "KST_ROUTE_EXPORTS_INVALID",
        fault: "user",
        message:
          `KST_ROUTE_EXPORTS_INVALID: ${path} keeps its page in the browser, but code the page keeps reads its HTTP handler${
            read.length === 1 ? "" : "s"
          } (${read.join(", ")}), which would put handler code in the browser; ` +
          "move what both use into a function the handler and the page call",
        file: path,
        repair: Object.freeze({
          id: "route-export-invalid",
          params: Object.freeze({
            file: path,
            reason: "page-reference",
            exports: Object.freeze([...read]),
          }),
        }),
      }),
    );
  }
  const known = { has: (path: string) => input.moduleAt(path) !== undefined };
  const rowsAt = (path: string): ModuleImportRowsV1 | undefined => {
    const module = input.moduleAt(path);
    return module === undefined ? undefined : moduleImportRowsV1(module);
  };
  /** What the browser links of `path`: a mixed route file's projection, else its client rows. */
  const clientRowsAt = (path: string): ModuleImportRowsV1 | undefined => {
    const module = input.moduleAt(path);
    if (module === undefined) return undefined;
    return mixed.has(path) ? mixedClientImportRowsV1(module) : clientImportRowsV1(module);
  };
  const dynamicTargets = (path: string, rows: ModuleImportRowsV1): readonly string[] =>
    rows.dynamic.flatMap((specifier) => resolveSpecifier(path, specifier, known) ?? []);
  const routed = (target: string, name: string): string =>
    routeImportBindingV1(target, name, input.moduleAt) ?? target;
  const memo = (edges: (path: string) => Iterable<string>) => {
    const cache = new Map<string, ReadonlySet<string>>();
    return (path: string): ReadonlySet<string> => {
      let targets = cache.get(path);
      if (targets === undefined) {
        targets = new Set([...edges(path)].filter((target) => known.has(target)));
        cache.set(path, targets);
      }
      return targets;
    };
  };
  const serverEdges = memo((path) => {
    const rows = rowsAt(path);
    return rows === undefined
      ? []
      : [
          ...rows.whole,
          ...rows.bindings.map(([target]) => target),
          ...rows.reExports.map(([target]) => target),
          ...dynamicTargets(path, rows),
        ];
  });
  const clientEdges = memo((path) => {
    const rows = clientRowsAt(path);
    if (rows === undefined) return [];
    // `import()` of a module reads every export, so each re-exported binding's declaring module too.
    const whole = (target: string) => [
      target,
      ...(rowsAt(target)?.reExports ?? []).map(([to, name]) => routed(to, name)),
    ];
    return [
      ...rows.whole,
      ...rows.bindings.map(([target, name]) => routed(target, name)),
      ...dynamicTargets(path, rows).flatMap(whole),
    ];
  });
  // Modules the handlers and marked modules reach. A mixed file's handlers may reach anything it
  // imports, directly or through a barrel; what its kept browser code links is reached back as
  // client below.
  const reached = new Set([...hosted.keys(), ...marked]);
  const dependencies = new Set<string>();
  const queue = [...reached];
  for (const path of mixed.keys()) {
    const rows = rowsAt(path)!;
    const targets = [
      ...serverEdges(path),
      ...rows.bindings.map(([target, name]) => routed(target, name)),
    ];
    for (const target of targets) {
      if (reached.has(target) || mixed.has(target) || !known.has(target)) continue;
      reached.add(target);
      dependencies.add(target);
      queue.push(target);
    }
  }
  while (queue.length > 0) {
    for (const target of serverEdges(queue.pop()!)) {
      if (reached.has(target)) continue;
      reached.add(target);
      dependencies.add(target);
      queue.push(target);
    }
  }
  // Client modules that can link a reached module: its importers, and through a barrel outside
  // the reached set, that barrel's importers. Mixed route files are client roots the generated
  // manifest imports.
  const frontier = new Set<string>(mixed.keys());
  const barrels = [...reached];
  const visitedBarrels = new Set<string>();
  while (barrels.length > 0) {
    const path = barrels.pop()!;
    for (const importer of input.importersOf(path)) {
      if (reached.has(importer)) continue;
      frontier.add(importer);
      if (!visitedBarrels.has(importer) && (rowsAt(importer)?.reExports.length ?? 0) > 0) {
        visitedBarrels.add(importer);
        barrels.push(importer);
      }
    }
  }
  // Those a client module reaches stay client modules.
  const entryPath = [...reached].some(input.entryCandidateAt) ? input.clientEntryPath() : undefined;
  const client = new Set<string>();
  const pending: string[] = [];
  const reach = (path: string) => {
    if (!dependencies.has(path) || client.has(path)) return;
    client.add(path);
    pending.push(path);
  };
  if (entryPath !== undefined) reach(entryPath);
  for (const path of frontier) for (const target of clientEdges(path)) reach(target);
  while (pending.length > 0) for (const target of clientEdges(pending.pop()!)) reach(target);
  const diagnostics: FileRouteDiagnosticV1[] = [...interpretedPages]
    .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
    .map(([file, methods]) =>
      fileRouteHttpProfileUnsupportedV1(
        file,
        [file],
        FILE_ROUTE_HTTP_METHODS.filter((method) => methods.has(method)),
        "interpreted-page",
      ),
    );
  const clientImporters = new Map<string, Set<string>>();
  for (const path of [...frontier, ...client]) {
    for (const target of clientEdges(path)) {
      if (!hosted.has(target) && !marked.has(target)) continue;
      const importers = clientImporters.get(target) ?? new Set<string>();
      importers.add(path);
      clientImporters.set(target, importers);
    }
  }
  for (const [path, names] of [...hosted].sort(([left], [right]) =>
    canonicalBytewiseCompare(left, right),
  )) {
    const importers = [...(clientImporters.get(path) ?? [])].sort(canonicalBytewiseCompare);
    if (importers.length === 0 && entryPath !== path) continue;
    const exports = [...names].sort(canonicalBytewiseCompare);
    diagnostics.push(
      Object.freeze({
        code: "KST_ROUTE_EXPORTS_INVALID",
        fault: "user",
        message: `KST_ROUTE_EXPORTS_INVALID: ${path} runs HTTP handlers (${exports.join(", ")}), but ${
          importers.length === 0
            ? "it is the client entry"
            : `client module${importers.length === 1 ? "" : "s"} ${importers.join(", ")} import${importers.length === 1 ? "s" : ""} it`
        }, which would put handler code in the browser; move what the client uses into a module that runs no handler`,
        file: path,
        repair: Object.freeze({
          id: "route-export-invalid",
          params: Object.freeze({
            file: path,
            reason: "client-import",
            exports: Object.freeze(exports),
            importers: Object.freeze(importers),
          }),
        }),
      }),
    );
  }
  // A handler module's refusal (KST_ROUTE_EXPORTS_INVALID or KST_HTTP_HANDLER_PROFILE_UNSUPPORTED) also covers its marker.
  const filePages = marked.size === 0 ? new Set<string>() : new Set(input.filePages);
  for (const path of [...marked].sort(canonicalBytewiseCompare)) {
    if (hosted.has(path)) continue;
    const importers = [...(clientImporters.get(path) ?? [])].sort(canonicalBytewiseCompare);
    const page = filePages.has(path);
    if (importers.length === 0 && entryPath !== path && !page) continue;
    diagnostics.push(serverOnlyClientImportV1(path, importers, page));
  }
  const serverDependencies = [...dependencies]
    .filter((path) => !client.has(path))
    .sort(canonicalBytewiseCompare);
  diagnostics.push(
    ...pageReferences,
    ...mixedMethodImportRefusals(
      mixed,
      new Set([...hosted.keys(), ...marked, ...serverDependencies]),
      input.importersOf,
      clientRowsAt,
      routed,
      (path, rows) => dynamicTargets(path, rows),
    ),
  );
  // The server interpreter instance serves an interpreted module to handlers only where an
  // interpreted HTTP root reaches it through the declaration graph (its handler's server roots).
  // Code that a handler reaches through server ESM code (a compiled route file, or an ESM helper
  // between) is no server root there, so no interpreted entry runs it: refuse it. Both read the
  // server executor, which runs the handlers.
  const serverInterpreted = (path: string) => input.interpretedAt(path, "server");
  const interpreted = serverDependencies.filter(serverInterpreted);
  if (interpreted.length > 0) {
    const throughEsm = new Map<string, Set<string>>();
    for (const file of new Set(input.entries.map((entry) => entry.file))) {
      const seen = new Set<string>();
      const stack: (readonly [path: string, viaEsm: boolean])[] = [[file, false]];
      while (stack.length > 0) {
        const [path, viaEsm] = stack.pop()!;
        const next = viaEsm || !serverInterpreted(path);
        for (const target of serverEdges(path)) {
          if (client.has(target) || !reached.has(target) || seen.has(`${target}\0${next}`))
            continue;
          seen.add(`${target}\0${next}`);
          if (next) {
            const files = throughEsm.get(target) ?? new Set<string>();
            files.add(file);
            throughEsm.set(target, files);
          }
          stack.push([target, next]);
        }
      }
    }
    for (const path of interpreted) {
      const files = throughEsm.get(path);
      if (files === undefined) continue;
      const serving = input.entries.filter((entry) => files.has(entry.file));
      const routeFiles = [...files].sort(canonicalBytewiseCompare);
      diagnostics.push(
        Object.freeze({
          code: "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
          fault: "user",
          message:
            `KST_HTTP_HANDLER_PROFILE_UNSUPPORTED: ${path} is selected for the interpreter and HTTP handlers of ${routeFiles.join(", ")} reach it ` +
            `only through ESM code; no interpreted HTTP entry reaches it, so the server interpreter instance does not serve it to a ` +
            `compiled handler; select the esm executor for ${path}`,
          file: path,
          repair: Object.freeze({
            id: "http-profile-unsupported",
            params: Object.freeze({
              file: path,
              reason: "handler-dependency",
              methods: Object.freeze([...new Set(serving.map((entry) => entry.method))]),
              routeFiles: Object.freeze(routeFiles),
            }),
          }),
        }),
      );
    }
  }
  return Object.freeze({
    serverOnly: Object.freeze(
      [...new Set([...hosted.keys(), ...marked, ...serverDependencies])].sort(
        canonicalBytewiseCompare,
      ),
    ),
    diagnostics: Object.freeze(diagnostics),
  });
}

/**
 * KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE: a module marked `import "server-only"` that client modules link (`importers`: a
 * static import read outside `"use server"` bodies, or any `import()`, since the client compile
 * resolves an `import()` inside a `"use server"` body too), that
 * is a file page or layout the route manifest loads (`page`), or that is the client entry. A
 * marked module and the modules only it reaches never reach the browser, so the client code
 * would have nothing to run.
 */
function serverOnlyClientImportV1(
  path: string,
  importers: readonly string[],
  page: boolean,
): FileRouteDiagnosticV1 {
  const reason =
    importers.length > 0
      ? `client module${importers.length === 1 ? "" : "s"} ${importers.join(", ")} link${importers.length === 1 ? "s" : ""} it (an import read outside "use server" functions, or an import() anywhere)`
      : page
        ? "it is a file page the route manifest loads in the browser"
        : "it is the client entry";
  const repair =
    importers.length === 0
      ? `remove the marker from ${path} and move its server-only code into a marked module that only "use server" functions read`
      : `read it only through a static import inside "use server" functions, or move what the client uses into a module without the marker`;
  return Object.freeze({
    code: "KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE",
    fault: "user",
    message: `KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE: ${path} is marked import "server-only", but ${reason}, which would put server-only code in the browser; ${repair}`,
    file: path,
    repair: Object.freeze({
      id: "server-only-client-import",
      params: Object.freeze({ file: path, importers: Object.freeze([...importers]) }),
    }),
  });
}

/**
 * KST_ROUTE_EXPORTS_INVALID `client-import` for a client module that links a mixed route file's method export: by
 * name (directly or through a barrel) or with all of its exports (a namespace or `import()`).
 * The browser projection omits the handlers, so the import would put handler code in the browser.
 */
function mixedMethodImportRefusals(
  mixed: ReadonlyMap<string, ReadonlySet<string>>,
  serverOnly: ReadonlySet<string>,
  importersOf: (path: string) => readonly string[],
  rowsAt: (path: string) => ModuleImportRowsV1 | undefined,
  routed: (target: string, name: string) => string,
  dynamicTargets: (path: string, rows: ModuleImportRowsV1) => readonly string[],
): readonly FileRouteDiagnosticV1[] {
  const diagnostics: FileRouteDiagnosticV1[] = [];
  for (const [path, methods] of [...mixed].sort(([left], [right]) =>
    canonicalBytewiseCompare(left, right),
  )) {
    const names = new Set<string>();
    const importers = new Set<string>();
    const seen = new Set<string>([path]);
    const pending = [path];
    while (pending.length > 0) {
      const target = pending.pop()!;
      for (const importer of importersOf(target)) {
        if (serverOnly.has(importer) || seen.has(importer)) continue;
        seen.add(importer);
        const rows = rowsAt(importer);
        if (rows === undefined) continue;
        // A barrel's importers can bind the method through it.
        if (rows.reExports.some(([to]) => to === target)) pending.push(importer);
        const linked = [
          ...rows.bindings
            .filter(([to, name]) => methods.has(name) && routed(to, name) === path)
            .map(([, name]) => name),
          ...(rows.whole.includes(path) || dynamicTargets(importer, rows).includes(path)
            ? methods
            : []),
        ];
        if (linked.length === 0) continue;
        for (const name of linked) names.add(name);
        importers.add(importer);
      }
    }
    if (importers.size === 0) continue;
    const exports = [...names].sort(canonicalBytewiseCompare);
    const sorted = [...importers].sort(canonicalBytewiseCompare);
    diagnostics.push(
      Object.freeze({
        code: "KST_ROUTE_EXPORTS_INVALID",
        fault: "user",
        message:
          `KST_ROUTE_EXPORTS_INVALID: ${path} runs HTTP handlers (${exports.join(", ")}), but client module${sorted.length === 1 ? "" : "s"} ${sorted.join(
            ", ",
          )} import${sorted.length === 1 ? "s" : ""} them, which would put handler code in the browser; ` +
          "move what the client uses into a module that runs no handler",
        file: path,
        repair: Object.freeze({
          id: "route-export-invalid",
          params: Object.freeze({
            file: path,
            reason: "client-import",
            exports: Object.freeze(exports),
            importers: Object.freeze(sorted),
          }),
        }),
      }),
    );
  }
  return diagnostics;
}

/** Each inventory's page structure under the one project scope that bound it. */
const PAGE_STRUCTURES = new WeakMap<
  FileRouteInventoryV1,
  Readonly<{ projectScope: string; pages: NativeFileRoutePagesV1 }>
>();

/**
 * The page structure of a file-pages inventory under `projectScope`. It is held by the exact
 * inventory object, never by its structure digest, so a snapshot that reuses its predecessor's
 * inventory (a body edit) reuses its structure, and any rebuilt inventory derives its own. The
 * Router initializer generates the `virtual:file-routes` manifest from it.
 */
export function retainedFileRoutePagesV1(
  inventory: FileRouteInventoryV1,
  projectScope: string,
): NativeFileRoutePagesV1 {
  const held = PAGE_STRUCTURES.get(inventory);
  if (held !== undefined && held.projectScope === projectScope) return held.pages;
  workCount("file-routes.page-structure-builds");
  const pages = nativeFileRoutePagesStructureV1(inventory, projectScope);
  PAGE_STRUCTURES.set(inventory, Object.freeze({ projectScope, pages }));
  return pages;
}
