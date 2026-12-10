/**
 * File-route discovery: per-module route roles and route-root facts
 * from one module's NF, and the project inventory and its coded conflicts from those facts. No
 * file is read; the preparer supplies the candidate's retained modules.
 *
 * `routePathFromFileV1`, `stripRouteGroups` and `buildRouteTree` are ports from filesystem-routing
 * 0.4.0 (`src/convention.ts` and `src/tree.ts`, MIT, Copyright (c) 2026 Ryan Carniato). The package
 * itself is not a product dependency: its root carries a directory scanner, parser and Vite plugin.
 */
import { canonicalBytewiseCompare, hashCanonicalId, utf8Bytes } from "@karst/crypto";
import {
  forEachRuntimeChild,
  HTTP_METHOD_EXPORT_NAMES,
  importTargetOf,
  isServerTierFunction,
  moduleStatements,
  nodeAtPath,
  resolutionCacheV1,
  resolveExportV1,
  resolveValueV1,
  serverModuleExportCallable,
  walkBindingsV1,
  type NormNode,
  type ResolutionProjectV1,
  type ResolvedValueV1,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import {
  Block,
  Call,
  ComponentDecl,
  ComponentParams,
  ExprStmt,
  FuncDecl,
  FunctionLike,
  Ident,
  ImportDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  NamespaceImportDecl,
  ObjectLit,
  ParamList,
  Prop,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";
import { isCommitDirectiveV1, type CommitDirectiveV1 } from "./decl-shape";
import { peelOccurrenceV1 } from "./native-facts";
import { exportedValueNamesV1 } from "./top-level-declarations";

export const FILE_ROUTE_MANIFEST_SPECIFIER = "virtual:file-routes";
const ROUTER_PACKAGE = "@solidjs/router";
const ROUTER_FS_PACKAGE = "@solidjs/router/fs";
/** Changes when the filename/role convention or the inventory rules change. */
export const FILE_ROUTE_CONVENTION_REVISION = "filesystem-routing@0.5.0/karst-1";

/** The HTTP method exports of a route module, in upstream order. */
export const FILE_ROUTE_HTTP_METHODS = HTTP_METHOD_EXPORT_NAMES;
export type FileRouteHttpMethodV1 = (typeof FILE_ROUTE_HTTP_METHODS)[number];

/**
 * The function an HTTP method export names: a top-level `function`
 * declaration, in the route module or the module a re-export names. `null` when the export names
 * anything else; `server` when the function is a `"use server"` function, which would also mint an
 * RPC reference. Only a `declaration` without `server` can be a server entry root.
 */
export interface FileRouteHandlerV1 {
  readonly method: FileRouteHttpMethodV1;
  readonly declaration: { readonly modulePath: string; readonly localName: string } | null;
  readonly server?: true;
}

/** Route roles from a module's value exports; re-exports count, type exports do not. */
export interface FileRouteRolesV1 {
  readonly page: boolean;
  readonly config: boolean;
  readonly methods: readonly FileRouteHttpMethodV1[];
}

/**
 * The route-relevant facts of one module. Occurrence-free, so a body edit that leaves the roles
 * and root shape alone yields equal facts.
 */
export interface FileRouteModuleFactsV1 {
  readonly path: string;
  /** Present only for a module under the route directory. */
  readonly roles?: FileRouteRolesV1;
  /** One per `roles.methods` entry, in that order. */
  readonly handlers?: readonly FileRouteHandlerV1[];
  /** The literal path of `route = defineFileRoute("<path>", …)`, when the module declares one. */
  readonly configWitness?: string;
  /** Module-level `const X = createRouter({ routes: fileRoutes(pageRoutes) })` declarations. */
  readonly roots: number;
  /** Uses of a `virtual:file-routes` import other than a root's `pageRoutes` argument. */
  readonly strayManifestUses: number;
  /** Module-level `const X = defineRoutes(...)` declarations, which compete with file pages. */
  readonly routeDeclarations: number;
  /** Module-level `const X = createRouter({ routes })` declarations whose `routes` is no `fileRoutes(…)` call. */
  readonly routerTables: number;
  /**
   * Under file pages, the default export certainly renders no `props.children`: a component or
   * function with no props parameter, or with destructured props that bind no `children`.
   */
  readonly childless?: true;
}

export type FileRouteDiagnosticCodeV1 =
  | "KST_ROUTER_ROOT_CONFLICT"
  | "KST_ROUTER_ROOT_MISSING"
  | "KST_ROUTE_PATH_CONFLICT"
  | "KST_ROUTE_EXPORTS_INVALID"
  | "KST_ROUTE_RESERVED_HOST_PATH"
  | "KST_PUBLIC_ASSET_PATH_INVALID"
  | "KST_HTTP_ROUTE_PATTERN_UNSUPPORTED"
  | "KST_ROUTE_CONFIGURATION_INVALID"
  | "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED"
  | "KST_COMMIT_DIRECTIVE_INVALID"
  | "KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE"
  | "KST_ROUTE_LAYOUT_HIDES_PAGES";

export interface FileRouteDiagnosticV1 {
  readonly code: FileRouteDiagnosticCodeV1;
  readonly fault: "user";
  readonly message: string;
  readonly file?: string;
  readonly repair: {
    readonly id: string;
    readonly params: Readonly<Record<string, string | readonly string[]>>;
  };
}

export interface FileRouteEntryV1 {
  /** Canonical project path of the route module. */
  readonly file: string;
  /** Path relative to the route directory without its extension, e.g. `users/[id]`. */
  readonly relPath: string;
  /** Upstream manifest path: `:param`, `:param?`, `*rest`, groups retained, e.g. `/users/:id`. */
  readonly routePath: string;
  readonly roles: FileRouteRolesV1;
  /** One per `roles.methods` entry, in that order. */
  readonly handlers: readonly FileRouteHandlerV1[];
}

/** One page of the file-page tree (`pages: "files"`), in manifest order. */
export interface FileRoutePageV1 {
  readonly file: string;
  readonly relPath: string;
  /** The manifest path relative to the parent page, group segments included, e.g. `/:id`. */
  readonly treePath: string;
  /** The parent page's file; null at the top level. */
  readonly parent: string | null;
  /** The page has child pages: it renders them as a layout. */
  readonly layout: boolean;
}

export interface FileRouteInventoryV1 {
  readonly routing: RoutingConfigurationV1;
  /** Route entries, by file. */
  readonly entries: readonly FileRouteEntryV1[];
  /** Modules declaring a router root, by path; one with consistent file pages. */
  readonly roots: readonly string[];
  /** The file-page tree in manifest (pre-)order; empty under `pages: "explicit"`. */
  readonly pages: readonly FileRoutePageV1[];
  /** Digest of the routing configuration, entries, role tuples, page nesting and convention. */
  readonly structureVersion: string;
  readonly diagnostics: readonly FileRouteDiagnosticV1[];
  /** The HTTP method-table structure, built with the inventory. */
  readonly http: FileRouteHttpTableStructureV1;
}

/** The reserved-host-path row a served path claims, or undefined (`@karst/server-host`). */
export type FileRouteReservedHostPathV1 = (
  path: string,
  scope: "page" | "http",
) => string | undefined;

/**
 * The filename convention: `index` maps to its directory, `[param]` to `:param`, `[[param]]` to
 * `:param?`, `[...rest]` to `*rest`; `(group)` segments are retained, and so are group prefixes of
 * an `index` segment (`(0)index` keeps `(0)`). `routeFile` is the path
 * relative to the route directory with a leading slash and no extension (`/users/[id]`).
 */
export function routePathFromFileV1(routeFile: string): string {
  const routePath = routeFile
    .slice(1)
    .replace(/(^|\/)((?:\([^/()]*\))*)index$/u, "$1$2")
    .replace(/\[([^/]+)\]/gu, (_, m: string) => {
      if (m.length > 3 && m.startsWith("...")) return `*${m.slice(3)}`;
      if (m.length > 2 && m.startsWith("[") && m.endsWith("]")) return `:${m.slice(1, -1)}?`;
      return `:${m}`;
    });
  return routePath.length > 0 ? `/${routePath}` : "/";
}

/**
 * The inverse of `routePathFromFileV1` for a Router path without groups: the route file, relative
 * to the route directory with a leading slash and no extension, that serves `routePath`
 * (`/users/:id` → `/users/[id]`, `/` → `/index`). An unnamed splat (`*`) becomes `[...rest]`.
 */
export function routeFileOfPathV1(routePath: string): string {
  const segments = routePath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) =>
      segment.startsWith("*")
        ? `[...${segment.length > 1 ? segment.slice(1) : "rest"}]`
        : segment.startsWith(":")
          ? segment.endsWith("?")
            ? `[[${segment.slice(1, -1)}]]`
            : `[${segment.slice(1)}]`
          : segment,
    );
  return `/${segments.length === 0 ? "index" : segments.join("/")}`;
}

/** Removes `(group)` segments from a route path: `/(app)/home` → `/home`. */
export function stripRouteGroups(path: string): string {
  return path.replace(/\([^)/]+\)/gu, "").replace(/\/+/gu, "/");
}

interface RouteTreeEntry {
  readonly path: string;
  /** The manifest path relative to the parent entry, group segments included. */
  readonly id: string;
  children?: RouteTreeEntry[];
}

/**
 * Nest entries by path prefix, shortest first. Children keep their path relative to the parent.
 * Length ties break by UTF-16 code unit, as upstream does, so the order does not depend on the
 * host's locale.
 */
export function buildRouteTree(entries: readonly { readonly path: string }[]): RouteTreeEntry[] {
  const routes: RouteTreeEntry[] = [];
  const place = (level: RouteTreeEntry[], path: string, id: string): void => {
    const parent = level.find((entry) => id.startsWith(`${entry.id}/`));
    if (parent === undefined) {
      level.push({ path, id });
      return;
    }
    place((parent.children ??= []), path, id.slice(parent.id.length));
  };
  for (const entry of [...entries].sort(
    (left, right) =>
      left.path.length - right.path.length ||
      (left.path < right.path ? -1 : left.path > right.path ? 1 : 0),
  )) {
    place(routes, entry.path, entry.path);
  }
  return routes;
}

function stem(path: string): string {
  return path.endsWith(".tsx") ? path.slice(0, -4) : path.slice(0, -3);
}

/**
 * The KST_ROUTE_EXPORTS_INVALID `handler-server-function` message: `file` exports the HTTP handlers
 * `methods` as `"use server"` functions.
 */
export function handlerServerFunctionTextV1(file: string, methods: readonly string[]): string {
  return `${file} exports ${methods.join(", ")} as a "use server" function; an HTTP handler is not a server function, so remove the directive`;
}

/** Whether `path` is a module under the route directory. */
export function isFileRouteModulePathV1(routing: RoutingConfigurationV1, path: string): boolean {
  return path.startsWith(`${routing.directory}/`);
}

function rolesOf(module: NormNode): FileRouteRolesV1 {
  const names = new Set(exportedValueNamesV1(module));
  let page = false;
  for (const statement of moduleStatements(module)) {
    if (statement.defaultExport === true) page = true;
    if (statement.exported !== true || !ImportDecl.is(statement)) continue;
    for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
      if (ImportDecl.bindingMode(statement, index) === "value")
        names.add(ImportDecl.bindingLocal(statement, index));
    }
  }
  if (names.has("default")) page = true;
  return Object.freeze({
    page,
    config: names.has("route"),
    methods: Object.freeze(FILE_ROUTE_HTTP_METHODS.filter((method) => names.has(method))),
  });
}

/**
 * Whether the module's default export certainly renders no `props.children`: a component with no
 * props parameter or destructured props without `children`, or a function with no parameter.
 * A props parameter Karst does not follow is not.
 */
function defaultExportChildless(module: NormNode): boolean {
  for (const statement of moduleStatements(module)) {
    if (statement.defaultExport !== true) continue;
    if (ComponentDecl.is(statement)) {
      const params = ComponentDecl.params(statement);
      if (params === undefined) return true;
      if (!ComponentParams.is(params)) return false;
      for (let index = 0; index < ComponentParams.bindingCount(params); index += 1)
        if (ComponentParams.bindingProp(params, index) === "children") return false;
      return true;
    }
    return FuncDecl.is(statement) && ParamList.params(FuncDecl.params(statement)).length === 0;
  }
  return false;
}

type Resolve = (occurrence: readonly number[]) => ResolvedValueV1;

/** The top-level function export `method` of `path` names, through re-export hops. */
function handlerOf(
  project: ResolutionProjectV1,
  path: string,
  method: FileRouteHttpMethodV1,
  cache: ReturnType<typeof resolutionCacheV1>,
): FileRouteHandlerV1 {
  const value = resolveExportV1(project, path, method, { cache, ownInitializer: true }).value;
  if (value.kind !== "node" || value.occurrence.length !== 1 || !FuncDecl.is(value.node)) {
    return Object.freeze({ method, declaration: null });
  }
  return Object.freeze({
    method,
    declaration: Object.freeze({ modulePath: value.path, localName: FuncDecl.name(value.node) }),
    ...(isServerTierFunction(value.node) ? { server: true as const } : {}),
  });
}

function sameHandlers(
  left: readonly FileRouteHandlerV1[] | undefined,
  right: readonly FileRouteHandlerV1[] | undefined,
): boolean {
  const before = left ?? [];
  const after = right ?? [];
  return (
    before.length === after.length &&
    before.every((row, index) => {
      const other = after[index]!;
      return (
        row.method === other.method &&
        row.server === other.server &&
        row.declaration?.modulePath === other.declaration?.modulePath &&
        row.declaration?.localName === other.declaration?.localName
      );
    })
  );
}

function isPackageExport(value: ResolvedValueV1, pkg: string, name: string): boolean {
  return value.kind === "package-export" && value.package === pkg && value.export === name;
}

/** The peeled call initializing module-level statement `index`, when it is a `VarDecl`. */
function initializerCall(module: NormNode, index: number): readonly number[] | undefined {
  const statement = moduleStatements(module)[index];
  if (statement === undefined || !VarDecl.is(statement) || VarDecl.init(statement) === undefined)
    return undefined;
  const call = peelOccurrenceV1(module, [index, VarDecl.slots.init]);
  const node = nodeAtPath(module, call);
  return node !== undefined && Call.is(node) ? call : undefined;
}

/** Whether the `createRouter` call at `call` has a `routes` property whose value is a `fileRoutes(…)` call. */
function fileRoutesRouter(module: NormNode, call: readonly number[], resolve: Resolve): boolean {
  const node = nodeAtPath(module, call);
  if (node === undefined || !Call.is(node) || Call.argCount(node) === 0) return false;
  const options = peelOccurrenceV1(module, [...call, Call.argSlot(node, 0)]);
  const object = nodeAtPath(module, options);
  if (object === undefined || !ObjectLit.is(object)) return false;
  const property = ObjectLit.properties(object).findIndex(
    (member) => Prop.is(member) && Prop.key(member) === "routes",
  );
  if (property === -1) return false;
  const routes = peelOccurrenceV1(module, [...options, property, Prop.slots.value]);
  const routesCall = nodeAtPath(module, routes);
  return (
    routesCall !== undefined &&
    Call.is(routesCall) &&
    isPackageExport(resolve([...routes, Call.slots.callee]), ROUTER_FS_PACKAGE, "fileRoutes")
  );
}

/**
 * The `fileRoutes(pageRoutes)` call and its argument occurrences of the root declaration at
 * statement `index`, else undefined. A root binds one identifier, the Router slot; a destructured
 * declaration is no root, so its manifest use is misplaced (KST_ROUTER_ROOT_CONFLICT).
 */
function rootManifestCall(
  module: NormNode,
  index: number,
  resolve: Resolve,
):
  | {
      readonly name: string;
      readonly routes: readonly number[];
      readonly argument: readonly number[];
    }
  | undefined {
  const call = initializerCall(module, index);
  const statement = moduleStatements(module)[index];
  if (call === undefined || statement === undefined || !VarDecl.is(statement)) return undefined;
  const target = VarDecl.target(statement);
  if (!Ident.is(target)) return undefined;
  const node = nodeAtPath(module, call);
  if (node === undefined || !Call.is(node) || Call.argCount(node) !== 1) return undefined;
  if (!isPackageExport(resolve([...call, Call.slots.callee]), ROUTER_PACKAGE, "createRouter"))
    return undefined;
  const options = peelOccurrenceV1(module, [...call, Call.argSlot(node, 0)]);
  const object = nodeAtPath(module, options);
  if (object === undefined || !ObjectLit.is(object)) return undefined;
  const property = ObjectLit.properties(object).findIndex(
    (member) => Prop.is(member) && Prop.key(member) === "routes",
  );
  if (property === -1) return undefined;
  const routes = peelOccurrenceV1(module, [...options, property, Prop.slots.value]);
  const routesCall = nodeAtPath(module, routes);
  if (routesCall === undefined || !Call.is(routesCall) || Call.argCount(routesCall) !== 1)
    return undefined;
  if (!isPackageExport(resolve([...routes, Call.slots.callee]), ROUTER_FS_PACKAGE, "fileRoutes"))
    return undefined;
  const argument = peelOccurrenceV1(module, [...routes, Call.argSlot(routesCall, 0)]);
  const ident = nodeAtPath(module, argument);
  if (ident === undefined || !Ident.is(ident)) return undefined;
  return isPackageExport(resolve(argument), FILE_ROUTE_MANIFEST_SPECIFIER, "pageRoutes")
    ? { name: Ident.name(target), routes, argument }
    : undefined;
}

/** A module-level router root declaration: `const <name> = createRouter({ routes: fileRoutes(pageRoutes) })`. */
export interface FileRouteRootDeclarationV1 {
  /** The declared name: the Router slot's local. */
  readonly name: string;
  /** The `fileRoutes(pageRoutes)` call. */
  readonly anchor: readonly number[];
}

/** The router root declarations of module `path`, in statement order. */
export function fileRouteRootDeclarationsV1(
  project: ResolutionProjectV1,
  path: string,
  module: NormNode,
): readonly FileRouteRootDeclarationV1[] {
  const cache = resolutionCacheV1();
  const resolve: Resolve = (occurrence) =>
    resolveValueV1(project, path, occurrence, { cache }).value;
  const statements = moduleStatements(module);
  const roots: FileRouteRootDeclarationV1[] = [];
  for (let index = 0; index < statements.length; index += 1) {
    const root = rootManifestCall(module, index, resolve);
    if (root !== undefined)
      roots.push(Object.freeze({ name: root.name, anchor: Object.freeze([...root.routes]) }));
  }
  return Object.freeze(roots);
}

/**
 * The route-relevant facts of module `path`, or undefined when it has none: it is outside the
 * route directory, imports no `virtual:file-routes` and declares no route owner that competes
 * with file pages. Resolution reads `project` only to follow local aliases of package imports.
 */
export function fileRouteModuleFactsV1(
  project: ResolutionProjectV1,
  routing: RoutingConfigurationV1,
  path: string,
  module: NormNode,
): FileRouteModuleFactsV1 | undefined {
  const cache = resolutionCacheV1();
  const resolve: Resolve = (occurrence) =>
    resolveValueV1(project, path, occurrence, { cache }).value;
  const statements = moduleStatements(module);
  let roles: FileRouteRolesV1 | undefined;
  let handlers: readonly FileRouteHandlerV1[] | undefined;
  let configWitness: string | undefined;
  let childless = false;
  if (isFileRouteModulePathV1(routing, path)) {
    roles = rolesOf(module);
    childless = roles.page && routing.pages === "files" && defaultExportChildless(module);
    handlers = Object.freeze(
      roles.methods.map((method) => handlerOf(project, path, method, cache)),
    );
    if (roles.config && routing.pages === "files") {
      const index = statements.findIndex((statement) => {
        if (statement.exported !== true || !VarDecl.is(statement)) return false;
        const target = VarDecl.target(statement);
        return Ident.is(target) && Ident.name(target) === "route";
      });
      const call = index === -1 ? undefined : initializerCall(module, index);
      const node = call === undefined ? undefined : nodeAtPath(module, call);
      if (
        call !== undefined &&
        node !== undefined &&
        Call.is(node) &&
        Call.argCount(node) >= 1 &&
        isPackageExport(resolve([...call, Call.slots.callee]), ROUTER_FS_PACKAGE, "defineFileRoute")
      ) {
        const witness = Call.arg(node, 0);
        if (StrLit.is(witness)) configWitness = StrLit.value(witness);
      }
    }
  }

  // Only a module importing the manifest can hold a root or a stray manifest use.
  const manifestLocals = new Set<string>();
  let strayManifestUses = 0;
  for (const statement of statements) {
    const target = importTargetOf(statement);
    if (target?.kind !== "package" || target.target !== FILE_ROUTE_MANIFEST_SPECIFIER) continue;
    if (ImportDecl.is(statement) && statement.exported !== true) {
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (ImportDecl.bindingMode(statement, index) !== "value") continue;
        if (ImportDecl.bindingImported(statement, index) === "pageRoutes") {
          manifestLocals.add(ImportDecl.bindingLocal(statement, index));
        } else {
          strayManifestUses += 1;
        }
      }
    } else if (NamespaceImportDecl.is(statement)) {
      manifestLocals.add(NamespaceImportDecl.local(statement));
      strayManifestUses += 1;
    } else {
      strayManifestUses += 1;
    }
  }
  let roots = 0;
  if (manifestLocals.size > 0) {
    const allowed = new Set<string>();
    for (let index = 0; index < statements.length; index += 1) {
      const root = rootManifestCall(module, index, resolve);
      if (root === undefined) continue;
      roots += 1;
      allowed.add(root.argument.join("."));
    }
    walkBindingsV1(module as never, (node, occurrence, chain) => {
      if (
        !Ident.is(node) ||
        !manifestLocals.has(Ident.name(node)) ||
        allowed.has(occurrence.join("."))
      )
        return;
      const value = resolveValueV1(project, path, occurrence, { cache, chain }).value;
      if (
        (value.kind === "package-export" || value.kind === "package-namespace") &&
        value.package === FILE_ROUTE_MANIFEST_SPECIFIER
      )
        strayManifestUses += 1;
    });
  }

  let routeDeclarations = 0;
  let routerTables = 0;
  if (routing.pages === "files") {
    for (let index = 0; index < statements.length; index += 1) {
      const call = initializerCall(module, index);
      if (call === undefined) continue;
      const callee = resolve([...call, Call.slots.callee]);
      if (isPackageExport(callee, ROUTER_PACKAGE, "defineRoutes")) routeDeclarations += 1;
      else if (
        isPackageExport(callee, ROUTER_PACKAGE, "createRouter") &&
        !fileRoutesRouter(module, call, resolve)
      )
        routerTables += 1;
    }
  }

  if (
    roles === undefined &&
    roots === 0 &&
    strayManifestUses === 0 &&
    routeDeclarations === 0 &&
    routerTables === 0
  )
    return undefined;
  return Object.freeze({
    path,
    ...(roles === undefined ? {} : { roles, handlers: handlers! }),
    ...(configWitness === undefined ? {} : { configWitness }),
    ...(childless ? { childless: true as const } : {}),
    roots,
    strayManifestUses,
    routeDeclarations,
    routerTables,
  });
}

/** Whether two module facts are equal; equal facts never change the inventory. */
export function sameFileRouteModuleFactsV1(
  left: FileRouteModuleFactsV1 | undefined,
  right: FileRouteModuleFactsV1 | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.path === right.path &&
    left.roots === right.roots &&
    left.strayManifestUses === right.strayManifestUses &&
    left.routeDeclarations === right.routeDeclarations &&
    left.routerTables === right.routerTables &&
    left.configWitness === right.configWitness &&
    left.childless === right.childless &&
    (left.roles === undefined
      ? right.roles === undefined
      : right.roles !== undefined &&
        left.roles.page === right.roles.page &&
        left.roles.config === right.roles.config &&
        left.roles.methods.join(",") === right.roles.methods.join(",")) &&
    sameHandlers(left.handlers, right.handlers)
  );
}

/**
 * The comparison key of a served path: groups stripped, empty and trailing segments removed,
 * parameter names erased (`:`, `:?`, `*`). Equal keys match the same requests.
 */
/** Static segments compare case-insensitively, as Solid Router matches them. */
function patternKey(routePath: string): string {
  const segments = stripRouteGroups(routePath)
    .split("/")
    .filter((segment) => segment.length > 0);
  return `/${segments
    .map((segment) =>
      segment.startsWith("*")
        ? "*"
        : segment.startsWith(":")
          ? segment.endsWith("?")
            ? ":?"
            : ":"
          : segment.toLowerCase(),
    )
    .join("/")}`;
}

/** The served path of an entry: groups stripped, no trailing slash except at the root. */
function servedPath(routePath: string): string {
  const stripped = stripRouteGroups(routePath);
  return stripped.length > 1 && stripped.endsWith("/") ? stripped.slice(0, -1) : stripped;
}

function diagnostic(
  code: FileRouteDiagnosticCodeV1,
  repairId: string,
  message: string,
  params: Readonly<Record<string, string | readonly string[]>>,
  file?: string,
): FileRouteDiagnosticV1 {
  return Object.freeze({
    code,
    fault: "user",
    message: `${code}: ${message}`,
    ...(file === undefined ? {} : { file }),
    repair: Object.freeze({ id: repairId, params: Object.freeze({ ...params }) }),
  });
}

function sortedFiles(files: Iterable<string>): readonly string[] {
  return Object.freeze([...new Set(files)].sort(canonicalBytewiseCompare));
}

/**
 * Visit each page of a route tree with its manifest path and its parent's. Tree ids are relative
 * to their parent, so the manifest path is the concatenation of ids from the root.
 */
function walkRouteTree(
  entries: readonly RouteTreeEntry[],
  visit: (routePath: string, parent: string | null, leaf: boolean) => void,
  parent: string | null = null,
): void {
  for (const entry of entries) {
    const routePath = `${parent ?? ""}${entry.id}`;
    const children = entry.children ?? [];
    visit(routePath, parent, children.length === 0);
    walkRouteTree(children, visit, routePath);
  }
}

/**
 * The route inventory of `modules` (every module with facts; order irrelevant) and its coded
 * refusals. Pure: equal inputs give equal results.
 */
export function fileRouteInventoryV1(input: {
  readonly routing: RoutingConfigurationV1;
  readonly modules: Iterable<FileRouteModuleFactsV1>;
  readonly reservedHostPath: FileRouteReservedHostPathV1;
}): FileRouteInventoryV1 {
  const { routing } = input;
  const modules = [...input.modules].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  );
  const diagnostics: FileRouteDiagnosticV1[] = [];
  const entries: FileRouteEntryV1[] = [];
  for (const module of modules) {
    const roles = module.roles;
    if (roles === undefined) continue;
    const isRoute = roles.page || roles.methods.length > 0 || roles.config;
    if (!isRoute) continue;
    const relPath = stem(module.path).slice(routing.directory.length + 1);
    entries.push(
      Object.freeze({
        file: module.path,
        relPath,
        routePath: routePathFromFileV1(`/${relPath}`),
        roles,
        handlers: module.handlers ?? Object.freeze([]),
      }),
    );
  }

  // Root ownership: exactly one root with file pages, none required without a page; none
  // under explicit pages.
  const roots = modules.filter((module) => module.roots > 0);
  const rootCount = roots.reduce((sum, module) => sum + module.roots, 0);
  for (const module of modules) {
    // Under explicit pages any manifest import is misplaced, including a well-formed root.
    if (module.strayManifestUses > 0 || (routing.pages === "explicit" && module.roots > 0)) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTER_ROOT_CONFLICT",
          "route-root-conflict",
          routing.pages === "files"
            ? `${module.path} uses "${FILE_ROUTE_MANIFEST_SPECIFIER}" outside the one module-level \`createRouter({ routes: fileRoutes(pageRoutes) })\` declaration`
            : `${module.path} imports "${FILE_ROUTE_MANIFEST_SPECIFIER}" but routing.pages is "explicit"`,
          {
            reason:
              routing.pages === "files" ? "misplaced-manifest" : "manifest-without-file-pages",
            files: [module.path],
          },
          module.path,
        ),
      );
    }
  }
  if (routing.pages === "files") {
    if (rootCount > 1) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTER_ROOT_CONFLICT",
          "route-root-conflict",
          `file pages have ${rootCount} router roots; keep one module-level \`createRouter({ routes: fileRoutes(pageRoutes) })\``,
          { reason: "duplicate-root", files: sortedFiles(roots.map((module) => module.path)) },
        ),
      );
    }
    const tables = modules.filter((module) => module.routerTables > 0);
    if (tables.length > 0) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTER_ROOT_CONFLICT",
          "route-root-conflict",
          `createRouter({ routes: [...] }) in ${tables.map((module) => module.path).join(", ")} competes with file pages in ${routing.directory}; under file pages the one Router is createRouter({ routes: fileRoutes(pageRoutes) })`,
          {
            reason: "router-table",
            files: sortedFiles([...tables, ...roots].map((module) => module.path)),
            directory: routing.directory,
          },
        ),
      );
    }
    const declared = modules.filter((module) => module.routeDeclarations > 0);
    if (declared.length > 0) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTER_ROOT_CONFLICT",
          "route-root-conflict",
          `defineRoutes in ${declared.map((module) => module.path).join(", ")} competes with file pages in ${routing.directory}; under file pages the one Router is createRouter({ routes: fileRoutes(pageRoutes) })`,
          {
            reason: "declared-routes",
            files: sortedFiles([...declared, ...roots].map((module) => module.path)),
            directory: routing.directory,
          },
        ),
      );
    }
    if (
      rootCount === 0 &&
      entries.some((entry) => entry.roles.page) &&
      !modules.some((module) => module.strayManifestUses > 0)
    ) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTER_ROOT_MISSING",
          "route-root-missing",
          `routing.pages is "files" but no module declares \`const Router = createRouter({ routes: fileRoutes(pageRoutes) })\``,
          { directory: routing.directory },
        ),
      );
    }
  }

  // Role exports.
  for (const entry of entries) {
    const { roles } = entry;
    if (routing.pages === "explicit" && (roles.page || roles.config)) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_EXPORTS_INVALID",
          "route-export-invalid",
          `${entry.file} exports a page${roles.config ? " or route configuration" : ""} under routing.pages "explicit"; add the page to the createRouter({ routes: [...] }) table or select pages "files"`,
          {
            file: entry.file,
            reason: "page-export-under-explicit",
            exports: [...(roles.page ? ["default"] : []), ...(roles.config ? ["route"] : [])],
          },
          entry.file,
        ),
      );
    } else if (routing.pages === "files" && roles.config && !roles.page) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_EXPORTS_INVALID",
          "route-export-invalid",
          `${entry.file} exports route configuration without a default page export`,
          { file: entry.file, reason: "config-without-page", exports: ["route"] },
          entry.file,
        ),
      );
    }
    if (roles.methods.length === 1 && roles.methods[0] === "OPTIONS") {
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_EXPORTS_INVALID",
          "route-export-invalid",
          `${entry.file} exports only OPTIONS; export OPTIONS beside another HTTP method`,
          { file: entry.file, reason: "options-only", exports: ["OPTIONS"] },
          entry.file,
        ),
      );
    }
    // A handler is a server entry root: its effects are analyzed as a plain function, and a
    // `"use server"` function would also mint an RPC reference.
    const notFunction = entry.handlers
      .filter((handler) => handler.declaration === null)
      .map((row) => row.method);
    if (notFunction.length > 0) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_EXPORTS_INVALID",
          "route-export-invalid",
          `${entry.file} exports ${notFunction.join(", ")} as something other than a top-level function; declare \`export async function ${notFunction[0]}(event) { … }\``,
          { file: entry.file, reason: "handler-not-function", exports: notFunction },
          entry.file,
        ),
      );
    }
    const server = entry.handlers
      .filter((handler) => handler.server === true)
      .map((row) => row.method);
    if (server.length > 0) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_EXPORTS_INVALID",
          "route-export-invalid",
          handlerServerFunctionTextV1(entry.file, server),
          { file: entry.file, reason: "handler-server-function", exports: server },
          entry.file,
        ),
      );
    }
  }

  // Page patterns: two leaf pages that match the same requests.
  const pages = routing.pages === "files" ? entries.filter((entry) => entry.roles.page) : [];
  const tree = buildRouteTree(pages.map((entry) => ({ path: entry.routePath })));
  const byRoutePath = new Map(pages.map((entry) => [entry.routePath, entry]));
  const leafKeys = new Map<string, string[]>();
  const parents = new Map<string, string | null>();
  const pageTree: FileRoutePageV1[] = [];
  walkRouteTree(tree, (routePath, parent, leaf) => {
    parents.set(routePath, parent);
    const entry = byRoutePath.get(routePath);
    if (entry !== undefined) {
      pageTree.push(
        Object.freeze({
          file: entry.file,
          relPath: entry.relPath,
          treePath: parent === null ? routePath : routePath.slice(parent.length),
          parent: parent === null ? null : (byRoutePath.get(parent)?.file ?? null),
          layout: !leaf,
        }),
      );
    }
    if (!leaf || entry === undefined) return;
    const key = patternKey(entry.routePath);
    const files = leafKeys.get(key) ?? [];
    files.push(entry.file);
    leafKeys.set(key, files);
  });
  // A layout that renders no `props.children` shows none of its folder's pages.
  const childless = new Set(
    modules.filter((module) => module.childless === true).map((module) => module.path),
  );
  const routePathOf = new Map(pages.map((entry) => [entry.file, entry.routePath]));
  for (const layout of pageTree) {
    if (!layout.layout || !childless.has(layout.file)) continue;
    const children = sortedFiles(
      pageTree.filter((entry) => entry.parent === layout.file).map((entry) => entry.file),
    );
    const folder = stem(layout.file);
    // Moved to `<folder>/index`, the page keeps its path, unless the folder is a `(group)`, which
    // is meant as a layout and adds no segment, or a page already serves that path (the folder's
    // own index page among them).
    const suggestedFile =
      /\/\([^/]*\)$/u.test(folder) || leafKeys.has(patternKey(routePathOf.get(layout.file)!))
        ? undefined
        : `${folder}/index${layout.file.slice(folder.length)}`;
    diagnostics.push(
      diagnostic(
        "KST_ROUTE_LAYOUT_HIDES_PAGES",
        "route-layout-children",
        `${layout.file} is the layout of ${children.join(", ")} but renders no props.children, so those pages never show; ${suggestedFile === undefined ? "" : `move it to ${suggestedFile} to keep it a page, or `}render {props.children} in it`,
        {
          file: layout.file,
          pages: children,
          ...(suggestedFile === undefined ? {} : { suggestedFile }),
        },
        layout.file,
      ),
    );
  }
  for (const [pattern, files] of [...leafKeys].sort(([left], [right]) =>
    canonicalBytewiseCompare(left, right),
  )) {
    if (files.length < 2) continue;
    diagnostics.push(
      diagnostic(
        "KST_ROUTE_PATH_CONFLICT",
        "route-pattern-conflict",
        `pages ${files.join(", ")} match the same path ${pattern}`,
        { kind: "page", pattern, files: sortedFiles(files) },
      ),
    );
  }

  // HTTP paths: one file per normalized path whatever its methods; no optional parameters.
  const handlers = entries.filter((entry) => entry.roles.methods.length > 0);
  const handlerKeys = new Map<string, string[]>();
  for (const entry of handlers) {
    if (/:[^/]*\?/u.test(entry.routePath)) {
      diagnostics.push(
        diagnostic(
          "KST_HTTP_ROUTE_PATTERN_UNSUPPORTED",
          "http-pattern-unsupported",
          `${entry.file} has an optional parameter; HTTP routes do not support optional parameters`,
          { file: entry.file, pattern: servedPath(entry.routePath), reason: "optional-parameter" },
          entry.file,
        ),
      );
      continue;
    }
    const key = patternKey(entry.routePath);
    const files = handlerKeys.get(key) ?? [];
    files.push(entry.file);
    handlerKeys.set(key, files);
  }
  for (const [pattern, files] of [...handlerKeys].sort(([left], [right]) =>
    canonicalBytewiseCompare(left, right),
  )) {
    if (files.length < 2) continue;
    diagnostics.push(
      diagnostic(
        "KST_ROUTE_PATH_CONFLICT",
        "route-pattern-conflict",
        `HTTP routes ${files.join(", ")} claim the same path ${pattern}`,
        { kind: "http", pattern, files: sortedFiles(files) },
      ),
    );
  }

  // Host-owned paths.
  for (const entry of entries) {
    const path = servedPath(entry.routePath);
    for (const [scope, applies] of [
      ["page", routing.pages === "files" && entry.roles.page],
      ["http", entry.roles.methods.length > 0],
    ] as const) {
      if (!applies) continue;
      const reserved = input.reservedHostPath(path, scope);
      if (reserved === undefined) continue;
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_RESERVED_HOST_PATH",
          "route-host-path-conflict",
          `${entry.file} serves ${path}, which the host reserves (${reserved})`,
          { file: entry.file, path, reserved, kind: scope },
          entry.file,
        ),
      );
      break;
    }
  }

  // `defineFileRoute` path witness: a type witness only, so a different path is inconsistent.
  for (const entry of pages) {
    const witness = modules.find((module) => module.path === entry.file)?.configWitness;
    if (witness === undefined) continue;
    const derived = servedPath(entry.routePath);
    const normalized = witness.length > 1 && witness.endsWith("/") ? witness.slice(0, -1) : witness;
    if (normalized === derived) continue;
    diagnostics.push(
      diagnostic(
        "KST_ROUTE_CONFIGURATION_INVALID",
        "route-config-invalid",
        `${entry.file} passes "${witness}" to defineFileRoute but its file path serves ${derived}`,
        { file: entry.file, reason: "path-witness", expected: derived, actual: witness },
        entry.file,
      ),
    );
  }

  // GET and explicit HEAD handlers at another file's page path. A GET beside
  // a page in its own file is legal and falls through to that page when it returns `undefined`.
  if (routing.pages === "files" && handlers.length > 0) {
    diagnostics.push(
      ...fileRouteHttpPageConflictsV1(
        { entries },
        pages.map((entry) => Object.freeze({ file: entry.file, path: entry.routePath })),
      ),
    );
  }

  const structure = JSON.stringify([
    FILE_ROUTE_CONVENTION_REVISION,
    routing.directory,
    routing.pages,
    entries.map((entry) => [
      entry.relPath,
      entry.roles.page,
      entry.roles.config,
      entry.roles.methods,
      parents.get(entry.routePath) ?? null,
    ]),
  ]);
  return Object.freeze({
    routing,
    entries: Object.freeze(entries),
    roots: sortedFiles(roots.map((module) => module.path)),
    pages: Object.freeze(pageTree),
    structureVersion: hashCanonicalId("frs1_b3:", utf8Bytes(structure)),
    diagnostics: Object.freeze(diagnostics),
    http: httpTableStructure(routing, entries),
  });
}

/**
 * One HTTP entry of the image-bound method table: its structure only.
 * The publisher adds the project-scoped entry id ({@link fileRouteHttpEntryIdV1}) and the
 * executable binding.
 */
export interface FileRouteHttpEntryStructureV1 {
  /** Route-directory-relative path without extension (`api/users/[id]`). */
  readonly relPath: string;
  readonly method: FileRouteHttpMethodV1;
  /** Served pattern: groups and a trailing slash removed, `:param` and `*rest` kept. */
  readonly path: string;
  /** Canonical project path of the route module; the binding is its `export`. */
  readonly file: string;
  /** The method export name. */
  readonly export: FileRouteHttpMethodV1;
  /** The plain top-level function the export names: the root of its effect analysis. */
  readonly declaration: { readonly modulePath: string; readonly localName: string };
  /**
   * The route file is also a file page (`pages: "files"`): a GET returning `undefined` falls
   * through to it, as upstream `createAPIMatcher` reports `isPage`.
   */
  readonly page?: true;
}

export interface FileRouteHttpTableStructureV1 {
  /** Digest of the directory and every row's file, method, path and export; bodies never change it. */
  readonly structureVersion: string;
  /** By file, then upstream method order. */
  readonly entries: readonly FileRouteHttpEntryStructureV1[];
}

/** `hash(["http", projectScope, directory, relPath, method])`. */
export function fileRouteHttpEntryIdV1(
  projectScope: string,
  directory: string,
  relPath: string,
  method: FileRouteHttpMethodV1,
): string {
  return hashCanonicalId(
    "hte1_b3:",
    utf8Bytes(JSON.stringify(["http", projectScope, directory, relPath, method])),
  );
}

/** Only handlers that name a plain function are rows; the inventory refuses any other (KST_ROUTE_EXPORTS_INVALID). */
function httpTableStructure(
  routing: RoutingConfigurationV1,
  inventoryEntries: readonly FileRouteEntryV1[],
): FileRouteHttpTableStructureV1 {
  const entries: FileRouteHttpEntryStructureV1[] = [];
  for (const entry of inventoryEntries) {
    for (const handler of entry.handlers) {
      if (handler.declaration === null || handler.server === true) continue;
      entries.push(
        Object.freeze({
          relPath: entry.relPath,
          method: handler.method,
          path: servedPath(entry.routePath),
          file: entry.file,
          export: handler.method,
          declaration: handler.declaration,
          ...(routing.pages === "files" && entry.roles.page ? { page: true as const } : {}),
        }),
      );
    }
  }
  return Object.freeze({
    structureVersion: fileRouteHttpStructureVersionV1(routing.directory, entries),
    entries: Object.freeze(entries),
  });
}

/**
 * The structure version of a method table: its directory and each row's file, method, path,
 * export and page fall-through.
 */
export function fileRouteHttpStructureVersionV1(
  directory: string,
  entries: readonly Pick<
    FileRouteHttpEntryStructureV1,
    "file" | "method" | "path" | "export" | "page"
  >[],
): string {
  return hashCanonicalId(
    "hts1_b3:",
    utf8Bytes(
      JSON.stringify([
        directory,
        // `page` joins a row only when true, so a table without page entries keeps its earlier bytes.
        entries.map((row) => [
          row.file,
          row.method,
          row.path,
          row.export,
          ...(row.page === true ? [true] : []),
        ]),
      ]),
    ),
  );
}

/** A page path a `createRouter` table or a file page serves, and the module declaring it. */
export interface FileRouteDeclaredPageV1 {
  readonly file: string;
  /** Router path syntax: `/users/:id`; an optional `:id?` segment matches with and without it. */
  readonly path: string;
}

/** The comparison keys of a page path: one per combination of its optional segments. */
function pagePatternKeys(path: string): readonly string[] {
  let keys = [""];
  for (const segment of stripRouteGroups(path)
    .split("/")
    .filter((part) => part.length > 0)) {
    const required =
      segment.startsWith(":") && segment.endsWith("?") ? segment.slice(0, -1) : segment;
    keys = keys.flatMap((key) =>
      required === segment ? [`${key}/${segment}`] : [key, `${key}/${required}`],
    );
  }
  return [...new Set(keys.map((key) => patternKey(key.length === 0 ? "/" : key)))];
}

/**
 * GET and explicit HEAD handlers at the exact normalized path of a page owned by another file:
 * a `createRouter` table's page under `pages: "explicit"`, another route file's
 * page under `pages: "files"`. The handler would answer every direct visit to the page. Other
 * methods are legal, a catch-all page claims no exact path, and a GET in a file that owns a page at
 * its path is legal: it falls through to the page tree there when it returns `undefined`.
 */
export function fileRouteHttpPageConflictsV1(
  inventory: Pick<FileRouteInventoryV1, "entries">,
  pages: Iterable<FileRouteDeclaredPageV1>,
): readonly FileRouteDiagnosticV1[] {
  const pageFiles = new Map<string, Set<string>>();
  for (const page of pages) {
    if (page.path.split("/").some((segment) => segment.startsWith("*"))) continue;
    for (const key of pagePatternKeys(page.path)) {
      const files = pageFiles.get(key) ?? new Set<string>();
      files.add(page.file);
      pageFiles.set(key, files);
    }
  }
  const diagnostics: FileRouteDiagnosticV1[] = [];
  for (const entry of inventory.entries) {
    const methods = entry.roles.methods.filter((method) => method === "GET" || method === "HEAD");
    if (methods.length === 0) continue;
    const pattern = patternKey(entry.routePath);
    // A handler whose own file owns a page at this path falls through to the page tree there,
    // layout and index alike (`blog.tsx` beside a mixed `blog/index.tsx`, or the reverse).
    const owners = pageFiles.get(pattern);
    if (owners === undefined || owners.has(entry.file)) continue;
    const files = [...owners];
    diagnostics.push(
      diagnostic(
        "KST_ROUTE_PATH_CONFLICT",
        "route-pattern-conflict",
        `${entry.file} exports ${methods.join(" and ")} at ${pattern}, the path of a page in ${sortedFiles(files).join(", ")}; ` +
          "the handler would answer every direct visit to the page",
        { kind: "http-page", pattern, files: sortedFiles([entry.file, ...files]), methods },
        entry.file,
      ),
    );
  }
  return Object.freeze(diagnostics);
}

/**
 * GET and explicit HEAD handlers at the exact path of a `public/` asset:
 * the asset answers those methods first, as upstream serves static files before routes, so the
 * handler would never run for them. `publicPaths` are project paths (`public/robots.txt`). Other
 * methods are legal, and a parameter or catch-all pattern claims no exact path.
 */
export function fileRouteHttpPublicAssetConflictsV1(
  inventory: FileRouteInventoryV1,
  publicPaths: Iterable<string>,
): readonly FileRouteDiagnosticV1[] {
  const assets = new Map<string, Set<string>>();
  for (const path of publicPaths) {
    if (!path.startsWith("public/")) continue;
    const key = `/${path.slice("public/".length)}`.toLowerCase();
    const files = assets.get(key) ?? new Set<string>();
    files.add(path);
    assets.set(key, files);
  }
  const diagnostics: FileRouteDiagnosticV1[] = [];
  if (assets.size === 0) return diagnostics;
  for (const entry of inventory.entries) {
    const methods = entry.roles.methods.filter((method) => method === "GET" || method === "HEAD");
    if (methods.length === 0) continue;
    const pattern = patternKey(entry.routePath);
    if (pattern.split("/").some((segment) => segment.startsWith(":") || segment === "*")) continue;
    const files = assets.get(pattern);
    if (files === undefined) continue;
    diagnostics.push(
      diagnostic(
        "KST_ROUTE_PATH_CONFLICT",
        "route-pattern-conflict",
        `${entry.file} exports ${methods.join(" and ")} at ${pattern}, the path of ${[...files].join(", ")}; ` +
          "the asset answers that request first, so the handler would never run for it",
        { kind: "http-asset", pattern, files: sortedFiles([entry.file, ...files]), methods },
        entry.file,
      ),
    );
  }
  return Object.freeze(diagnostics);
}

/** Why an HTTP handler module's selected executor cannot serve it. */
export type FileRouteHttpProfileReasonV1 =
  | "strict-interpreted"
  | "interpreted-indirect-export"
  | "interpreted-page";

/** A module's selected executor and interpreter profile, as HTTP serving reads it. */
export type FileRouteHttpExecutorV1 = "esm" | "relaxed" | "strict";

/** How the selected image runs one HTTP handler, or which module refuses it and why. */
export type FileRouteHttpServingV1 =
  | { readonly kind: "esm" }
  | { readonly kind: "interpreter" }
  | {
      readonly kind: "refused";
      readonly modulePath: string;
      readonly reason: FileRouteHttpProfileReasonV1;
    };

/**
 * The executor serving the `method` handler of route file `file`, whose plain top-level
 * declaration is `declaration`. Both modules on the esm executor run the
 * route file's emitted module. A relaxed-interpreted route file that declares the handler as its
 * own same-named export runs it in interpreted server code. Strict interpretation has no
 * HTTP adapter. Any other mix (a re-exported or renamed handler with an interpreted side)
 * refuses: an NF record's entry is an exported declaration of its own module.
 * `executorAt` is undefined for a module whose execution directive refuses on its own.
 */
export function fileRouteHttpServingV1(
  file: string,
  method: FileRouteHttpMethodV1,
  declaration: { readonly modulePath: string; readonly localName: string },
  executorAt: (path: string) => FileRouteHttpExecutorV1 | undefined,
): FileRouteHttpServingV1 | undefined {
  const route = executorAt(file);
  const declaring = declaration.modulePath === file ? route : executorAt(declaration.modulePath);
  if (route === undefined || declaring === undefined) return undefined;
  if (route === "strict")
    return { kind: "refused", modulePath: file, reason: "strict-interpreted" };
  if (declaring === "strict")
    return { kind: "refused", modulePath: declaration.modulePath, reason: "strict-interpreted" };
  if (route === "esm" && declaring === "esm") return { kind: "esm" };
  if (route === "relaxed" && declaration.modulePath === file && declaration.localName === method)
    return { kind: "interpreter" };
  return {
    kind: "refused",
    modulePath: route === "relaxed" ? file : declaration.modulePath,
    reason: "interpreted-indirect-export",
  };
}

/**
 * A module that cannot run HTTP handlers as selected: a strict-interpreted
 * route file or declaring module, or an interpreted side of a re-exported or renamed handler.
 * Nothing runs natively in its place. `file` is the refused module, which the repair changes;
 * `routeFiles` serve its handlers.
 */
export function fileRouteHttpProfileUnsupportedV1(
  file: string,
  routeFiles: readonly string[],
  methods: readonly FileRouteHttpMethodV1[],
  reason: FileRouteHttpProfileReasonV1,
): FileRouteDiagnosticV1 {
  const serves =
    routeFiles.length === 1 && routeFiles[0] === file
      ? "exports HTTP handlers"
      : `runs HTTP handlers for ${sortedFiles(routeFiles).join(", ")}`;
  return diagnostic(
    "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
    "http-profile-unsupported",
    reason === "strict-interpreted"
      ? `${file} ${serves} but runs strict-interpreted; strict interpretation has no HTTP adapter, so select the esm executor for ${file}`
      : reason === "interpreted-page"
        ? `${file} ${serves} beside its page, and the client interpreter runs that page; it cannot omit ` +
          `the handlers from the page's module, so select the esm executor for ${file}`
        : `${file} ${serves} through a re-exported or renamed handler but runs relaxed-interpreted; ` +
          `declare each handler as \`export function <METHOD>\` in its route file, or select the esm executor for ${file}`,
    { file, reason, methods, routeFiles: sortedFiles(routeFiles) },
    file,
  );
}

/*
 * `"use autocommit"` and `"use transaction"`: a function's commit mode, read from the leading
 * strings of its body in NF, so the NF schema does not change. Rows are per module NF node, so an
 * unchanged module is walked once.
 */

/** Why a commit directive refuses (KST_COMMIT_DIRECTIVE_INVALID). */
export type CommitDirectiveRefusalV1 =
  /** Anywhere but the directive prologue of a function body. */
  | "misplaced"
  /** On a function that is neither an HTTP handler nor a server function. */
  | "not-handler"
  /** More than one in one body. */
  | "conflicting"
  /** `"use autocommit"` on a query source, which writes nothing. */
  | "query"
  /** `"use autocommit"` on a program's server function, which runs in one transaction. */
  | "program";

export interface CommitDirectiveRowV1 {
  readonly directive: CommitDirectiveV1;
  /**
   * `function`: a top-level plain function, a handler if the inventory says so.
   * `server-function`: a `"use server"` function. `other`: any other function body.
   * `misplaced`: anywhere but a function body's prologue.
   */
  readonly owner: "function" | "server-function" | "other" | "misplaced";
  /** The top-level function's name; null otherwise. */
  readonly name: string | null;
  /** An earlier commit directive stands in the same prologue. */
  readonly repeated: boolean;
}

const ROWS = new WeakMap<NormNode, readonly CommitDirectiveRowV1[]>();

function directiveOf(statement: NormNode): string | undefined {
  if (!ExprStmt.is(statement)) return undefined;
  const expression = ExprStmt.expression(statement);
  return StrLit.is(expression) ? StrLit.value(expression) : undefined;
}

/** Every commit directive of `module`, in document order. */
export function commitDirectiveRowsV1(module: NormNode): readonly CommitDirectiveRowV1[] {
  const cached = ROWS.get(module);
  if (cached !== undefined) return cached;
  const rows: CommitDirectiveRowV1[] = [];
  const topLevel = new Map<NormNode, Pick<CommitDirectiveRowV1, "owner" | "name">>();
  const statements = moduleStatements(module);
  for (const statement of statements) {
    if (FuncDecl.is(statement)) {
      topLevel.set(statement, {
        owner: FuncDecl.serverTier(statement) ? "server-function" : "function",
        name: FuncDecl.name(statement),
      });
    }
    const callable = serverModuleExportCallable<NormNode>(statement as never);
    if (callable !== undefined) topLevel.set(callable, { owner: "server-function", name: null });
  }
  const scan = (
    list: readonly NormNode[],
    owner: Pick<CommitDirectiveRowV1, "owner" | "name"> | undefined,
  ): void => {
    let prologue = owner !== undefined;
    let repeated = false;
    for (const statement of list) {
      const text = directiveOf(statement);
      if (text === undefined) {
        prologue = false;
        continue;
      }
      if (!isCommitDirectiveV1(text)) continue;
      rows.push(
        Object.freeze(
          prologue
            ? { directive: text, owner: owner!.owner, name: owner!.name, repeated }
            : { directive: text, owner: "misplaced" as const, name: null, repeated: false },
        ),
      );
      if (prologue) repeated = true;
    }
  };
  const ownerOfBody = (
    parent: NormNode | undefined,
  ): Pick<CommitDirectiveRowV1, "owner" | "name"> | undefined => {
    if (parent === undefined) return undefined;
    const top = topLevel.get(parent);
    if (top !== undefined) return top;
    if (InlineServerFunction.is(parent) || InlineServerCallableDecl.is(parent))
      return { owner: "server-function", name: null };
    return FunctionLike.is(parent) || ComponentDecl.is(parent)
      ? { owner: "other", name: null }
      : undefined;
  };
  const walk = (node: NormNode, parent: NormNode | undefined): void => {
    if (Block.is(node)) scan(Block.statements(node) as readonly NormNode[], ownerOfBody(parent));
    // A switch clause holds statements directly, so no Block row reaches a directive there.
    else if (node.kind === "Case" || node.kind === "Default") {
      const clause: NormNode[] = [];
      forEachRuntimeChild(node, (child) => {
        if (child !== null && typeof child === "object" && "kind" in child) {
          clause.push(child as NormNode);
        }
      });
      scan(clause, undefined);
    }
    forEachRuntimeChild(node, (child) => {
      if (child !== null && typeof child === "object" && "kind" in child) {
        walk(child as NormNode, node);
      }
    });
  };
  scan(statements as readonly NormNode[], undefined);
  walk(module, undefined);
  const frozen = Object.freeze(rows);
  ROWS.set(module, frozen);
  return frozen;
}

/** The commit directive of the top-level plain function `name`; undefined without one. */
export function commitDirectiveOfFunctionV1(
  module: NormNode,
  name: string,
): CommitDirectiveV1 | undefined {
  return commitDirectiveRowsV1(module).find((row) => row.owner === "function" && row.name === name)
    ?.directive;
}

/** The commit directive of a server callable's own node (a declaration or an inline function). */
export function commitDirectiveOfServerCallableV1(node: NormNode): CommitDirectiveV1 | undefined {
  const callable = serverModuleExportCallable<NormNode>(node as never) ?? node;
  let found: CommitDirectiveV1 | undefined;
  forEachRuntimeChild(callable, (child) => {
    if (found !== undefined || child === null || typeof child !== "object") return;
    if (!("kind" in child) || !Block.is(child as NormNode)) return;
    const block = child as NormNode & { readonly kind: "Block" };
    for (const statement of Block.statements(block) as readonly NormNode[]) {
      const text = directiveOf(statement);
      if (text === undefined) return;
      if (isCommitDirectiveV1(text)) {
        found = text;
        return;
      }
    }
  });
  return found;
}

function refusal(
  file: string,
  directive: CommitDirectiveV1,
  reason: CommitDirectiveRefusalV1,
  detail: string,
): FileRouteDiagnosticV1 {
  return Object.freeze({
    code: "KST_COMMIT_DIRECTIVE_INVALID" as const,
    fault: "user" as const,
    file,
    message: `KST_COMMIT_DIRECTIVE_INVALID: "${directive}" in ${file} ${detail}`,
    repair: Object.freeze({
      id: "fix-commit-directive",
      params: Object.freeze({ file, directive, reason }),
    }),
  });
}

/**
 * Refusals of the commit directives of `files`, a complete project. `isHandler` answers whether a
 * top-level function is an HTTP handler, which only the route inventory knows: a route file may
 * re-export a handler another module declares.
 */
export function commitDirectiveDiagnosticsV1(
  files: Iterable<{ readonly path: string; readonly module: NormNode }>,
  isHandler: (path: string, name: string) => boolean,
  /** A program has no immediate mode, so the directive there would silently do nothing. */
  program = false,
): readonly FileRouteDiagnosticV1[] {
  const diagnostics: FileRouteDiagnosticV1[] = [];
  for (const { path, module } of files) {
    const rows = commitDirectiveRowsV1(module);
    if (rows.length === 0) continue;
    for (const row of rows) {
      if (row.owner === "misplaced") {
        diagnostics.push(
          refusal(path, row.directive, "misplaced", "is outside a function's directive prologue"),
        );
      } else if (row.owner === "other") {
        diagnostics.push(refusal(path, row.directive, "not-handler", "is not on an HTTP handler"));
      } else if (row.owner === "function" && !isHandler(path, row.name!)) {
        diagnostics.push(
          refusal(path, row.directive, "not-handler", `is on ${row.name}, not an HTTP handler`),
        );
      } else if (program && row.owner === "server-function" && row.directive === "use autocommit") {
        diagnostics.push(
          refusal(path, row.directive, "program", "is on a program's server function"),
        );
      }
      if (row.repeated) {
        diagnostics.push(
          refusal(
            path,
            row.directive,
            "conflicting",
            `repeats a directive on ${row.name ?? "a server function"}`,
          ),
        );
      }
    }
  }
  return Object.freeze(
    diagnostics.sort((left, right) => canonicalBytewiseCompare(left.message, right.message)),
  );
}
