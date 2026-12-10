/**
 * The shared route projection: the project's one page-tree owner and its
 * route rows, from either owner. Consumers read this instead of rediscovering a Router table.
 *
 * A declared owner's rows are the NF route rows of its `createRouter` table, unchanged. A file-routes owner's rows come from the retained file-route inventory: one row per
 * page file and one generated outlet, the root, which holds the top-level pages. Their ids hash
 * the route root, the file's path relative to the route directory (extension included, so a
 * rename changes it) and its role, never a parent, sibling index or preload slot, so adding a
 * sibling leaves every existing id unchanged. Rows name actual authored sources:
 * the page module's default export and its `route` configuration object.
 */
import type {
  NativeRouteRootOwnerV1,
  NativeRouteSourceAnchorV1,
  NativeRouteSourceV1,
  SlotId,
} from "@karst/atlas";
import { canonicalBytewiseCompare, hashCanonicalId, utf8Bytes } from "@karst/crypto";
import {
  declarationLocalNames,
  deriveImportManifestV1,
  importTargetOf,
  lazyRouteRowV1,
  moduleStatements,
  nodeAtPath,
  resolutionCacheV1,
  resolveValueV1,
  type NormNode,
  type ResolutionProjectV1,
  type RoutingConfigurationV1,
  walkBindingsV1,
} from "@karst/nf-core";
import {
  Arrow,
  Call,
  Element,
  FunctionExpr,
  Ident,
  Member,
  MethodProp,
  Module,
  ObjectLit,
  Prop,
  VarDecl,
} from "@karst/nf-core/nodes";

import { peelOccurrenceV1, type NativeFactsViewV1, type NativeTargetV1 } from "./native-facts";
import {
  FILE_ROUTE_MANIFEST_SPECIFIER,
  fileRouteInventoryV1,
  fileRouteModuleFactsV1,
  fileRouteRootDeclarationsV1,
  stripRouteGroups,
  type FileRouteDiagnosticV1,
  type FileRouteInventoryV1,
} from "./native-facts-file-routes";
import type { NativeRouteAnchorV1, NativeRouteV1 } from "./native-facts-routes";

const ROUTER_FS_PACKAGE = "@solidjs/router/fs";

type DeclaredSourceV1 = Extract<NativeRouteSourceV1, { readonly kind: "declared" }>;
type FileSourceV1 = Extract<NativeRouteSourceV1, { readonly kind: "file" }>;

/** A declared route row: an NF route row and the module holding its route call. */
export interface NativeDeclaredRouteRowV1 {
  readonly source: DeclaredSourceV1;
  readonly modulePath: string;
  readonly row: NativeRouteV1;
}

/** A file route (page or layout) or a generated outlet, derived from the file-route inventory. */
export interface NativeFileRouteV1 {
  readonly kind: "file-route";
  /** Equal to `source.fileRouteId`. */
  readonly routeId: string;
  /** The parent row's id; null for the root outlet. */
  readonly parentId: string | null;
  /** The Router path relative to the parent: groups and one trailing slash stripped (Router matches both alike). */
  readonly routePath: string;
  /** The full served path: groups stripped, joined from the root. */
  readonly fullPath: string;
  /** What the page module's default export names; null for an outlet. */
  readonly component: NativeTargetV1 | null;
  /** The `route` configuration's `preload` property, when the configuration declares one. */
  readonly preload: {
    readonly site: NativeRouteAnchorV1;
    readonly target: NativeTargetV1 | null;
  } | null;
  /** The configuration has a `search` property other than `undefined`. */
  readonly declaresSearch: boolean;
  /**
   * Whether every property of the `route` configuration was read: false when the module exports
   * `route` but no static object literal holds it, or that literal has a spread or computed key.
   * `preload`, `search` and `info` are then not known, and admission refuses the row (KST_ROUTE_CONFIGURATION_INVALID).
   */
  readonly configRead: boolean;
  /** Child row ids in manifest order. */
  readonly children: readonly string[];
}

export interface NativeFileRouteRowV1 {
  readonly source: FileSourceV1;
  readonly row: NativeFileRouteV1;
}

export type NativeRouteProjectionRowV1 = NativeDeclaredRouteRowV1 | NativeFileRouteRowV1;

/**
 * The project's page-tree owner and its rows. `owner` is null when no single owner is derivable:
 * no route rows, several route calls, a `createRouter` table that initializes no single
 * module-level `const` or names no `routes`, or file pages without exactly one router root. With a file page the inventory then
 * reports KST_ROUTER_ROOT_CONFLICT or KST_ROUTER_ROOT_MISSING; an API-only route directory without a root has no page tree
 * (`nativeRouteFilePagesV1`). A generated root is not derived here; the caller that resolves the
 * client entry supplies it.
 */
export interface NativeRouteProjectionV1 {
  readonly owner: Exclude<NativeRouteRootOwnerV1, { readonly kind: "generated-root" }> | null;
  readonly rows: readonly NativeRouteProjectionRowV1[];
}

/** A snapshot's routing configuration and its retained file-route inventory. */
export interface NativeRouteRoutingInputV1 {
  /** The admission configuration's `routing`; undefined without a route directory. */
  readonly routing: RoutingConfigurationV1 | undefined;
  /** The file-route inventory of the same snapshot; present exactly with `pages: "files"`. */
  readonly inventory: FileRouteInventoryV1 | undefined;
  /**
   * The project scope of file-route identities: the producer's project id.
   * A projection of file pages requires it; nothing else reads it.
   */
  readonly projectScope?: string;
}

/** The routing input of a project without a route directory. */
export const NO_ROUTE_DIRECTORY_V1: NativeRouteRoutingInputV1 = Object.freeze({
  routing: undefined,
  inventory: undefined,
});

/**
 * The routing input of `project` under `routing`, deriving its file-route inventory with file
 * pages, for a consumer that holds no retained snapshot inventory (shared publish admission,
 * eject). It reads rows only: reserved host paths are not checked here, since admission owns
 * that refusal (KST_ROUTE_RESERVED_HOST_PATH).
 */
export function nativeRouteRoutingOfProjectV1(
  project: Pick<NativeFactsViewV1, "moduleAt">,
  paths: readonly string[],
  routing: RoutingConfigurationV1 | undefined,
  projectScope?: string,
): NativeRouteRoutingInputV1 {
  const scope = projectScope === undefined ? {} : { projectScope };
  if (routing?.pages !== "files") return freeze({ routing, inventory: undefined, ...scope });
  const resolution: ResolutionProjectV1 = { moduleAt: (path) => project.moduleAt(path) as never };
  const modules = paths.flatMap((path) => {
    const module = project.moduleAt(path);
    return module === undefined
      ? []
      : (fileRouteModuleFactsV1(resolution, routing, path, module) ?? []);
  });
  return freeze({
    routing,
    inventory: fileRouteInventoryV1({ routing, modules, reservedHostPath: () => undefined }),
    ...scope,
  });
}

export interface NativeRouteProjectionInputV1 extends NativeRouteRoutingInputV1 {
  readonly view: NativeFactsViewV1;
  /** Project module paths in project order. */
  readonly paths: readonly string[];
  /** The declared route rows of `path`; defaults to `view.routes(path)` (retention seam). */
  readonly declaredRows?: (path: string) => readonly NativeRouteV1[];
}

const freeze = <T extends object>(value: T): T => Object.freeze(value);
const NO_DECLARED_ROUTES: NativeRouteProjectionV1 = Object.freeze({
  owner: null,
  rows: Object.freeze([]),
});
const id = (prefix: string, parts: readonly unknown[]): string =>
  hashCanonicalId(prefix, utf8Bytes(JSON.stringify(parts)));

/**
 * Route-root identity: the project scope, routing directory and page mode; independent of the
 * inventory digest.
 */
export function nativeRouteRootIdV1(projectScope: string, routing: RoutingConfigurationV1): string {
  return id("route-root:b3:", ["route-root", projectScope, routing.directory, routing.pages]);
}

/**
 * File-route identity: root, the file's path relative to the route directory with its extension
 * (`users/[id].tsx`, so a rename to another extension changes it) and role; no parent or sibling
 * index.
 */
export function nativeFileRouteIdV1(
  rootId: string,
  relFile: string,
  role: "page" | "layout",
): string {
  return id("route:b3:", ["file-route", rootId, relFile, role]);
}

/** Generated outlet identity: owned by its parent (the root at the top level) and its directory. */
export function nativeFileRouteOutletIdV1(
  parentId: string | null,
  rootId: string,
  relDir: string,
): string {
  return id("route:b3:", ["outlet", parentId ?? rootId, relDir]);
}

const sameOccurrence = (left: readonly number[], right: readonly number[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/**
 * The declaration a route call initializes: a module-level `const` with one name whose initializer
 * (through `as`/`!`) is exactly the call.
 */
export function nativeRouteOwnerSlotOfCallV1(
  module: NormNode,
  path: string,
  call: readonly number[],
): SlotId | undefined {
  if (call.length < 2 || !Module.is(module)) return undefined;
  const statement = nodeAtPath(module, call.slice(0, 1));
  if (statement === undefined || !VarDecl.is(statement) || VarDecl.init(statement) === undefined)
    return undefined;
  const target: NormNode = VarDecl.target(statement);
  if (
    !Ident.is(target) ||
    !sameOccurrence(peelOccurrenceV1(module, [call[0]!, VarDecl.slots.init]), call)
  )
    return undefined;
  return `${path}#${Ident.name(target)}` as SlotId;
}

function declarationOwner(
  rows: readonly NativeDeclaredRouteRowV1[],
  view: NativeFactsViewV1,
): NativeRouteProjectionV1["owner"] {
  const calls = new Map<string, NativeDeclaredRouteRowV1>();
  for (const route of rows) calls.set(`${route.modulePath}\0${route.row.call.join(".")}`, route);
  if (calls.size !== 1) return null;
  const { modulePath, row } = [...calls.values()][0]!;
  const module = view.moduleAt(modulePath);
  const slot =
    module === undefined ? undefined : nativeRouteOwnerSlotOfCallV1(module, modulePath, row.call);
  if (slot === undefined) return null;
  const routes = nativeRouterTableRoutesV1(module!, row.call);
  return routes === undefined
    ? null
    : nativeDeclarationOwnerV1(
        modulePath,
        row.call,
        slot,
        freeze({ path: modulePath, occurrence: routes }),
      );
}

/** Whether the route call at `call` of `path` is a `createRouter` call. */
function isRouterCall(view: NativeFactsViewV1, path: string, call: readonly number[]): boolean {
  const native = view
    .calls(path)
    .find((candidate) => sameOccurrence(candidate.occurrence, call))?.native;
  return (
    native?.kind === "native" &&
    native.package === "@solidjs/router" &&
    native.export === "createRouter"
  );
}

/**
 * The `routes` value of the `createRouter({ routes })` call at `call` of `module`: the property
 * value occurrence, as written. Undefined when the options are not an object literal naming it.
 */
export function nativeRouterTableRoutesV1(
  module: NormNode,
  call: readonly number[],
): readonly number[] | undefined {
  const node = nodeAtPath(module, call);
  if (node === undefined || !Call.is(node) || Call.argCount(node) === 0) return undefined;
  const options = peelOccurrenceV1(module, [...call, Call.argSlot(node, 0)]);
  const object = nodeAtPath(module, options);
  if (object === undefined || !ObjectLit.is(object)) return undefined;
  const index = ObjectLit.properties(object).findIndex(
    (property) => Prop.is(property) && Prop.key(property) === "routes",
  );
  return index === -1 ? undefined : freeze([...options, index, Prop.slots.value]);
}

/**
 * The declaration owner of the `createRouter` call at `call` of `path`, which initializes `slot`;
 * `anchor` names its `routes` value.
 */
export function nativeDeclarationOwnerV1(
  path: string,
  call: readonly number[],
  slot: SlotId,
  anchor: NativeRouteSourceAnchorV1,
): Extract<NativeRouteRootOwnerV1, { readonly kind: "declaration" }> {
  return freeze({
    kind: "declaration" as const,
    rootId: id("route-root:b3:", ["route-root", "declaration", slot]),
    call: freeze({ path, occurrence: call }),
    slot,
    anchor,
  });
}

/** The `createRouter` table declaration that declares an owner's rows; undefined for any other owner. */
export function nativeRouteDeclarationSlotV1(
  owner: NativeRouteRootOwnerV1 | null | undefined,
): SlotId | undefined {
  return owner?.kind === "declaration" ? owner.slot : undefined;
}

/**
 * The authored Router declaration the client entry renders: a file-pages root or a
 * `createRouter` table; undefined for a generated root.
 */
export function nativeRouteAuthoredRouterSlotV1(
  owner: NativeRouteRootOwnerV1 | null | undefined,
): SlotId | undefined {
  return owner?.kind === "file-routes" ? owner.routerSlot : nativeRouteDeclarationSlotV1(owner);
}

/** The client entry a generated root owner renders; undefined for any other owner. */
export function nativeRouteGeneratedEntrySlotV1(
  owner: NativeRouteRootOwnerV1 | null | undefined,
): SlotId | undefined {
  return owner?.kind === "generated-root" ? owner.entrySlot : undefined;
}

/**
 * The path of the generated root's one route: Router's unnamed catch-all, so the entry renders on
 * every path, as a Solid application without a router does.
 */
export const NATIVE_GENERATED_ROOT_PATH_V1 = "/*";

/** The generated root owner: no authored page tree; a generated catch-all root renders `entrySlot`. */
export function nativeGeneratedRootOwnerV1(
  entrySlot: SlotId,
): Extract<NativeRouteRootOwnerV1, { readonly kind: "generated-root" }> {
  return freeze({
    kind: "generated-root" as const,
    rootId: id("route-root:b3:", ["route-root", "generated", entrySlot]),
    entrySlot,
  });
}

/**
 * The file-routes owner of a snapshot with file pages: the one router root of the inventory's one
 * root module, when it initializes a named module-level `const`; else null.
 */
export function nativeFileRoutesOwnerV1(
  view: Pick<NativeFactsViewV1, "moduleAt">,
  inventory: FileRouteInventoryV1,
  projectScope: string,
): Extract<NativeRouteRootOwnerV1, { readonly kind: "file-routes" }> | null {
  const { routing } = inventory;
  if (routing.pages !== "files" || inventory.roots.length !== 1) return null;
  const path = inventory.roots[0]!;
  const module = view.moduleAt(path);
  if (module === undefined) return null;
  const roots = fileRouteRootDeclarationsV1(
    { moduleAt: (at) => view.moduleAt(at) as never },
    path,
    module,
  );
  if (roots.length !== 1) return null;
  return freeze({
    kind: "file-routes" as const,
    rootId: nativeRouteRootIdV1(projectScope, routing),
    directory: routing.directory,
    anchor: freeze({ path, occurrence: roots[0]!.anchor }),
    routerSlot: `${path}#${roots[0]!.name}` as SlotId,
    structureVersion: inventory.structureVersion,
  });
}

function joinPath(parent: string, path: string): string {
  return `/${[parent, path]
    .flatMap((part) => part.split("/"))
    .filter(Boolean)
    .join("/")}`;
}

/**
 * One file page as the shared projection paths it, without identities: the id-free half of the
 * file rows, for readers that need paths and files only (route links, semantic observation).
 */
export interface NativeFileRoutePageRowV1 {
  /** The page module's project path. */
  readonly file: string;
  /** The path relative to the route directory, extension included (`users/[id].tsx`). */
  readonly relFile: string;
  /** `layout`: the page has child pages it renders. */
  readonly role: "page" | "layout";
  /** The parent page's file; null at the top level, under the root outlet. */
  readonly parent: string | null;
  /** The Router path relative to the parent: groups and one trailing slash stripped. */
  readonly routePath: string;
  /** The full served path: groups stripped, joined from the root. */
  readonly fullPath: string;
  /** The module exports `route` configuration. */
  readonly config: boolean;
}

/** The file pages of `inventory` in manifest (pre-)order; empty without file pages. */
export function nativeFileRoutePagesV1(
  inventory: FileRouteInventoryV1,
): readonly NativeFileRoutePageRowV1[] {
  const { directory } = inventory.routing;
  const roles = new Map(inventory.entries.map((entry) => [entry.file, entry.roles]));
  const fullPaths = new Map<string | null, string>([[null, "/"]]);
  return freeze(
    inventory.pages.map((page) => {
      // Router ignores one trailing slash when matching; without it, joined full paths agree with
      // the served paths the inventory admits (`/users/index` serves `/users`).
      const stripped = stripRouteGroups(page.treePath);
      const routePath =
        stripped.length > 1 && stripped.endsWith("/") ? stripped.slice(0, -1) : stripped;
      const fullPath = joinPath(fullPaths.get(page.parent)!, routePath);
      fullPaths.set(page.file, fullPath);
      return freeze({
        file: page.file,
        relFile: page.file.slice(directory.length + 1),
        role: page.layout ? ("layout" as const) : ("page" as const),
        parent: page.parent,
        routePath,
        fullPath,
        config: roles.get(page.file)?.config === true,
      });
    }),
  );
}

interface FileRouteConfigV1 {
  readonly config: NativeRouteSourceAnchorV1 | null;
  readonly preload: NativeFileRouteV1["preload"];
  readonly declaresSearch: boolean;
  readonly configRead: boolean;
}

const NO_CONFIG: FileRouteConfigV1 = freeze({
  config: null,
  preload: null,
  declaresSearch: false,
  configRead: true,
});
const unread = (config: NativeRouteSourceAnchorV1 | null): FileRouteConfigV1 =>
  freeze({ ...NO_CONFIG, config, configRead: false });

/**
 * Where the `route` export of page module `path` keeps its configuration object, through export
 * lists and re-exports (`const route = { ... }; export { route };`): a `const` initialized by an
 * object literal or by `defineFileRoute(path, { ... })`, each peeled of parentheses, `as` and
 * `satisfies`. `none` without a `route` export or for `defineFileRoute(path)`, an empty
 * configuration; `unread` for any other form, with the node Router admission names; `object` the
 * literal's module, the index of its `const` statement there and its occurrence. Admission
 * (`fileRouteConfig`) and the catalog's rewrite of a filled page's `info` read it here.
 */
export type NativeFileRouteConfigObjectV1 =
  | { readonly kind: "none" }
  | { readonly kind: "unread"; readonly anchor: NativeRouteSourceAnchorV1 | null }
  | {
      readonly kind: "object";
      readonly path: string;
      readonly statement: number;
      readonly occurrence: readonly number[];
    };

const NO_CONFIG_OBJECT: NativeFileRouteConfigObjectV1 = freeze({ kind: "none" });
const unreadObject = (anchor: NativeRouteSourceAnchorV1 | null): NativeFileRouteConfigObjectV1 =>
  freeze({ kind: "unread", anchor });

export function nativeFileRouteConfigObjectV1(
  view: NativeFactsViewV1,
  path: string,
  exportsConfig: boolean,
): NativeFileRouteConfigObjectV1 {
  if (!exportsConfig) return NO_CONFIG_OBJECT;
  const target = view.exportTarget(path, "route");
  if (target.kind !== "decl" || target.within.length !== 0) return unreadObject(null);
  const at = target.key.modulePath;
  const module = view.moduleAt(at);
  if (module === undefined) return unreadObject(null);
  const statements = moduleStatements(module);
  const index = statements.findIndex((statement) => {
    if (!VarDecl.is(statement) || VarDecl.init(statement) === undefined) return false;
    const binding = VarDecl.target(statement);
    return Ident.is(binding) && Ident.name(binding) === target.key.localName;
  });
  if (index === -1) return unreadObject(null);
  // A reassignable binding may hold another value by the time Router reads it: unread (KST_ROUTE_CONFIGURATION_INVALID).
  const declaration = statements[index]!;
  if (!VarDecl.is(declaration) || VarDecl.declKind(declaration) !== "const") {
    return unreadObject(freeze({ path: at, occurrence: freeze([index]) }));
  }
  const project: ResolutionProjectV1 = { moduleAt: (other) => view.moduleAt(other) as never };
  const init = peelOccurrenceV1(module, [index, VarDecl.slots.init]);
  const initAnchor = freeze({ path: at, occurrence: freeze([...init]) });
  let object = init;
  const node = nodeAtPath(module, init);
  if (node !== undefined && Call.is(node)) {
    const callee = resolveValueV1(project, at, [...init, Call.slots.callee], {
      cache: resolutionCacheV1(),
    }).value;
    const defineFileRoute =
      callee.kind === "package-export" &&
      callee.package === ROUTER_FS_PACKAGE &&
      callee.export === "defineFileRoute";
    if (!defineFileRoute) return unreadObject(initAnchor);
    if (Call.argCount(node) === 1) return NO_CONFIG_OBJECT;
    if (Call.argCount(node) !== 2) return unreadObject(initAnchor);
    object = peelOccurrenceV1(module, [...init, Call.argSlot(node, 1)]);
  }
  const literal = nodeAtPath(module, object);
  if (literal === undefined || !ObjectLit.is(literal))
    return unreadObject(freeze({ path: at, occurrence: freeze([...object]) }));
  return freeze({ kind: "object", path: at, statement: index, occurrence: freeze([...object]) });
}

/** The `route` configuration of page module `path` (`nativeFileRouteConfigObjectV1`), read. */
function fileRouteConfig(
  view: NativeFactsViewV1,
  path: string,
  exportsConfig: boolean,
): FileRouteConfigV1 {
  const found = nativeFileRouteConfigObjectV1(view, path, exportsConfig);
  if (found.kind === "none") return NO_CONFIG;
  if (found.kind === "unread") return unread(found.anchor);
  const { path: at, occurrence: object } = found;
  const module = view.moduleAt(at)!;
  const literal = nodeAtPath(module, object) as NormNode & { readonly kind: "ObjectLit" };
  const project: ResolutionProjectV1 = { moduleAt: (other) => view.moduleAt(other) as never };
  const cache = resolutionCacheV1();
  let preload: NativeFileRouteV1["preload"] = null;
  let declaresSearch = false;
  let configRead = true;
  for (let property = 0; property < ObjectLit.propertyCount(literal); property += 1) {
    const member = ObjectLit.property(literal, property);
    if (!Prop.is(member)) {
      if (!MethodProp.is(member)) configRead = false;
      continue;
    }
    const value = peelOccurrenceV1(module, [...object, property, Prop.slots.value]);
    if (Prop.key(member) === "preload") {
      preload = freeze({
        site: freeze({ path: at, occurrence: freeze([...value]) }),
        target: valueTarget(view, project, cache, at, value),
      });
    } else if (Prop.key(member) === "search") {
      const schema = nodeAtPath(module, value);
      declaresSearch = !(
        schema !== undefined &&
        Ident.is(schema) &&
        Ident.name(schema) === "undefined"
      );
    }
  }
  return freeze({
    config: freeze({ path: at, occurrence: freeze([...object]) }),
    preload,
    declaresSearch,
    configRead,
  });
}

/** What a configuration value names: an inline function itself, or an identifier's resolved node. */
function valueTarget(
  view: NativeFactsViewV1,
  project: ResolutionProjectV1,
  cache: ReturnType<typeof resolutionCacheV1>,
  path: string,
  occurrence: readonly number[],
): NativeTargetV1 | null {
  const node = nodeAtPath(view.moduleAt(path)!, occurrence);
  if (node === undefined) return null;
  if (Arrow.is(node) || FunctionExpr.is(node)) return view.targetAt(path, occurrence);
  if (!Ident.is(node) && !(Member.is(node) && Ident.is(Member.object(node)))) return null;
  const value = resolveValueV1(project, path, occurrence, { cache }).value;
  return value.kind === "node" ? view.targetAt(value.path, value.occurrence) : null;
}

function fileRouteRows(
  view: NativeFactsViewV1,
  inventory: FileRouteInventoryV1,
  owner: Extract<NativeRouteRootOwnerV1, { readonly kind: "file-routes" }>,
): readonly NativeFileRouteRowV1[] {
  const { rootId } = owner;
  const outletId = nativeFileRouteOutletIdV1(null, rootId, "");
  const pages = nativeFileRoutePagesV1(inventory);
  const ids = new Map(
    pages.map((page) => [page.file, nativeFileRouteIdV1(rootId, page.relFile, page.role)]),
  );
  const children = new Map<string, string[]>();
  for (const page of pages) {
    const parent = page.parent === null ? outletId : ids.get(page.parent)!;
    (children.get(parent) ?? children.set(parent, []).get(parent)!).push(ids.get(page.file)!);
  }
  const childrenOf = (routeId: string): readonly string[] =>
    freeze([...(children.get(routeId) ?? [])]);
  const rows: NativeFileRouteRowV1[] = [
    freeze({
      source: freeze({
        kind: "file" as const,
        fileRouteId: outletId,
        file: FILE_ROUTE_MANIFEST_SPECIFIER,
        role: "outlet" as const,
        component: null,
        config: null,
      }),
      row: freeze({
        kind: "file-route" as const,
        routeId: outletId,
        parentId: null,
        routePath: "/",
        fullPath: "/",
        component: null,
        preload: null,
        declaresSearch: false,
        configRead: true,
        children: childrenOf(outletId),
      }),
    }),
  ];
  for (const page of pages) {
    const routeId = ids.get(page.file)!;
    const parentId = page.parent === null ? outletId : ids.get(page.parent)!;
    const config = fileRouteConfig(view, page.file, page.config);
    rows.push(
      freeze({
        source: freeze({
          kind: "file" as const,
          fileRouteId: routeId,
          file: page.file,
          role: page.role,
          component: freeze({ path: page.file, export: "default" as const }),
          config: config.config,
        }),
        row: freeze({
          kind: "file-route" as const,
          routeId,
          parentId,
          routePath: page.routePath,
          fullPath: page.fullPath,
          component: view.exportTarget(page.file, "default"),
          preload: config.preload,
          declaresSearch: config.declaresSearch,
          configRead: config.configRead,
          children: childrenOf(routeId),
        }),
      }),
    );
  }
  return freeze(rows);
}

/**
 * Whether the snapshot's page tree is its file pages: `pages: "files"` with a page or a router
 * root. An API-only route directory without a root has no page tree, so its client entry renders
 * under a generated root, as without file pages.
 */
export function nativeRouteFilePagesV1(routing: NativeRouteRoutingInputV1): boolean {
  if (routing.routing?.pages !== "files") return false;
  const inventory = routing.inventory;
  if (inventory === undefined)
    throw new TypeError("file pages require the snapshot's file-route inventory");
  return inventory.pages.length > 0 || inventory.roots.length > 0;
}

/**
 * The shared route projection of one snapshot. Without file pages: the declared rows of `paths`
 * in project order, then each call's rows in route-array order, and their `createRouter` owner.
 * Without a `createRouter` table no row is projected: a `defineRoutes` or `defineRoute` value
 * nothing routes is an ordinary value, and a generated root renders the client entry. With
 * `pages: "files"`: the file-routes owner and the inventory's rows (root outlet first, then pages
 * in manifest order); declared rows are not projected, since KST_ROUTER_ROOT_CONFLICT refuses them there.
 */
export function nativeRouteProjectionV1(
  input: NativeRouteProjectionInputV1,
): NativeRouteProjectionV1 {
  if (input.routing?.pages === "files") {
    const inventory = input.inventory;
    if (
      inventory === undefined ||
      inventory.routing.directory !== input.routing.directory ||
      inventory.routing.pages !== input.routing.pages
    ) {
      throw new TypeError("file pages require the snapshot's file-route inventory");
    }
    if (input.projectScope === undefined)
      throw new TypeError("file pages require the project scope of their route ids");
    const owner = nativeFileRoutesOwnerV1(input.view, inventory, input.projectScope);
    return freeze({
      owner,
      rows: owner === null ? freeze([]) : fileRouteRows(input.view, inventory, owner),
    });
  }
  const declaredRows = input.declaredRows ?? ((path: string) => input.view.routes(path));
  const rows = freeze(
    input.paths.flatMap((modulePath) =>
      declaredRows(modulePath).map((row): NativeDeclaredRouteRowV1 =>
        freeze({ source: freeze({ kind: "declared" as const, at: row.at }), modulePath, row }),
      ),
    ),
  );
  const checked = new Set<string>();
  const routed = rows.some((route) => {
    const key = `${route.modulePath}\0${route.row.call.join(".")}`;
    if (checked.has(key)) return false;
    checked.add(key);
    return isRouterCall(input.view, route.modulePath, route.row.call);
  });
  if (!routed) return NO_DECLARED_ROUTES;
  return freeze({ owner: declarationOwner(rows, input.view), rows });
}

/**
 * The coded refusals of file pages in this snapshot: the inventory's diagnostics, then KST_ROUTE_CONFIGURATION_INVALID
 * for each page whose `route` configuration was not read (`configRead`). Empty without file
 * pages; under `pages: "explicit"` admission policy reports the inventory's diagnostics.
 */
export function nativeFileRouteDiagnosticsV1(
  routing: NativeRouteRoutingInputV1,
  projection: NativeRouteProjectionV1,
): readonly FileRouteDiagnosticV1[] {
  if (routing.routing?.pages !== "files") return freeze([]);
  const diagnostics: FileRouteDiagnosticV1[] = [...routing.inventory!.diagnostics];
  for (const { source, row } of projection.rows) {
    if (source.kind !== "file" || row.kind !== "file-route" || row.configRead) continue;
    diagnostics.push(
      freeze({
        code: "KST_ROUTE_CONFIGURATION_INVALID" as const,
        fault: "user" as const,
        message:
          `${source.file} exports \`route\`, but Karst reads only a const object literal with keyed properties, ` +
          "or defineFileRoute(path, { ... }) over one",
        file: source.file,
        repair: freeze({
          id: "route-config-invalid",
          params: freeze({ file: source.file, reason: "config-unread" }),
        }),
      }),
    );
  }
  return freeze(diagnostics);
}

/** Per module NF and path: `nativeModuleTagSlotsV1`. */
const MODULE_TAG_SLOTS = new WeakMap<NormNode, Map<string, ReadonlySet<string>>>();

/**
 * The module-level declarations the JSX tags of module `path` name (`<Router>`), as slots: a
 * plain tag whose name binds a module-level declaration of the module, or a named import of a
 * project module (the declaration it imports, without following re-exports). Read once per
 * module NF and path.
 */
export function nativeModuleTagSlotsV1(path: string, module: NormNode): ReadonlySet<string> {
  let byPath = MODULE_TAG_SLOTS.get(module);
  const known = byPath?.get(path);
  if (known !== undefined) return known;
  const slots = new Set<string>();
  walkBindingsV1(module as never, (node, _occurrence, chain) => {
    if (!Element.is(node as NormNode)) return;
    const tag = Element.tag(node as never);
    if (tag.includes(".")) return;
    const binding = chain.lookup(tag);
    if (binding === undefined || binding.scope.length !== 0) return;
    if (binding.import === undefined) slots.add(`${path}#${tag}`);
    else if (binding.import.target.kind === "project" && binding.import.imported !== "*")
      slots.add(`${binding.import.target.target}#${binding.import.imported}`);
  });
  const read = freeze(slots);
  if (byPath === undefined) MODULE_TAG_SLOTS.set(module, (byPath = new Map()));
  byPath.set(path, read);
  return read;
}

/** Per module NF: whether it imports or re-exports the generated route manifest. */
const MANIFEST_IMPORTS = new WeakMap<NormNode, boolean>();

function importsManifest(module: NormNode): boolean {
  let known = MANIFEST_IMPORTS.get(module);
  if (known === undefined) {
    known = moduleStatements(module).some((statement) => {
      const target = importTargetOf(statement);
      return target?.kind === "package" && target.target === FILE_ROUTE_MANIFEST_SPECIFIER;
    });
    MANIFEST_IMPORTS.set(module, known);
  }
  return known;
}

/**
 * Whether component `from` renders `router`: a JSX tag in its declaration names it, or names a
 * component (or a direct call calls one) that does. Reads each visited module's view rows.
 */
function rendersRouter(view: NativeFactsViewV1, from: string, router: string): boolean {
  const seen = new Set<string>();
  const pending = [from];
  while (pending.length > 0) {
    const slot = pending.pop()!;
    if (slot === router) return true;
    if (seen.has(slot)) continue;
    seen.add(slot);
    const separator = slot.lastIndexOf("#");
    const path = slot.slice(0, separator);
    const module = view.moduleAt(path);
    if (module === undefined) continue;
    const name = slot.slice(separator + 1);
    const statement = moduleStatements(module).findIndex((node) =>
      declarationLocalNames(node).includes(name),
    );
    if (statement === -1) continue;
    const visit = (occurrence: readonly number[], target: NativeTargetV1): void => {
      if (occurrence[0] === statement && target.kind === "decl")
        pending.push(`${target.key.modulePath}#${target.key.localName}`);
    };
    for (const reference of view.references(path))
      if (reference.form === "jsx-tag") visit(reference.occurrence, reference.value);
    for (const call of view.calls(path))
      if (call.edge?.kind === "direct-call") visit(call.occurrence, call.edge.target);
  }
  return false;
}

/**
 * KST_ROUTER_ROOT_CONFLICT refusals of the snapshot's Router owner, under any routing:
 *
 * - `manifest-without-file-pages`, without file pages (no routing or `pages: "explicit"`): a
 *   module imports the generated route manifest, which only file pages generate. It refuses here,
 *   before any owner compiles, since the client compiler cannot bind the import. Each module's
 *   import is a per-NF fact.
 * - `router-unrendered`: no module renders the authored Router declaration (the file-pages root
 *   or a `createRouter` table) as a JSX tag imported from its declaring module (re-exports are
 *   not followed), or the selected client entry (`entry`) renders it neither directly nor through
 *   a component it renders; either way no page is served.
 * - Without file pages, declared route rows with no owner: `several-tables` when they come from
 *   more than one route call beside a `createRouter` table (a `defineRoutes` or `defineRoute`
 *   const another module's table imports is one of its own), `unread-table` when the one call is
 *   no module-level `const` initializer or its options name no `routes`.
 * - `unread-rows`: the owned table has rows Karst does not read: a `routes` or `children` value,
 *   or an entry of one, that is no route object literal (`routes: make()`, `[...base]`,
 *   `children: { … }`), or a lazy row whose `lazy(...)` it does not read or whose module lacks the
 *   export (`lazy`). It comes before `router-unrendered`.
 *
 * Each module's tags are a per-NF fact (`nativeModuleTagSlotsV1`).
 */
export function nativeRouterOwnerDiagnosticsV1(
  routing: NativeRouteRoutingInputV1,
  projection: NativeRouteProjectionV1,
  view: NativeFactsViewV1,
  paths: readonly string[],
  /** The selected client entry's slot, read only to check that it renders an authored Router. */
  entry: () => string | null = () => null,
): readonly FileRouteDiagnosticV1[] {
  const refusal = (
    reason: string,
    files: readonly string[],
    message: string,
    extra: Readonly<{ entry?: string }> = {},
  ): FileRouteDiagnosticV1 =>
    freeze({
      code: "KST_ROUTER_ROOT_CONFLICT" as const,
      fault: "user" as const,
      message: `KST_ROUTER_ROOT_CONFLICT: ${message}`,
      file: files[0]!,
      repair: freeze({
        id: "route-root-conflict",
        params: freeze({ reason, files: freeze([...files]), ...extra }),
      }),
    });
  if (routing.routing?.pages !== "files") {
    const configured =
      routing.routing === undefined
        ? "this project configures no routing"
        : 'this project\'s `routing.pages` is "explicit"';
    const manifests = paths.filter((path) => {
      const module = view.moduleAt(path);
      return module !== undefined && importsManifest(module);
    });
    if (manifests.length > 0)
      return freeze(
        manifests.map((file) =>
          refusal(
            "manifest-without-file-pages",
            [file],
            `${file} imports "${FILE_ROUTE_MANIFEST_SPECIFIER}", which exists only under \`routing.pages: "files"\`, and ${configured}; remove the import and declare the routes in a module-level \`const Router = createRouter({ routes: [...] })\``,
          ),
        ),
      );
  }
  const owner = projection.owner;
  if (owner === null) {
    if (routing.routing?.pages === "files" || projection.rows.length === 0) return freeze([]);
    const calls = new Map<string, string>();
    for (const route of projection.rows as readonly NativeDeclaredRouteRowV1[])
      calls.set(`${route.modulePath}\0${route.row.call.join(".")}`, route.modulePath);
    const files = freeze([...new Set(calls.values())].sort(canonicalBytewiseCompare));
    return freeze([
      calls.size > 1
        ? refusal(
            "several-tables",
            files,
            `route tables in ${files.join(", ")}: an app has one Router table, a module-level \`const Router = createRouter({ routes: [...] })\`; a \`defineRoutes\` or \`defineRoute\` const it composes belongs in the same module`,
          )
        : refusal(
            "unread-table",
            files,
            `the createRouter call in ${files[0]} is not read as the Router table: write it as a module-level \`const Router = createRouter({ routes: [...] })\``,
          ),
    ]);
  }
  const unread = owner.kind === "declaration" ? unreadRows(owner, projection, view) : undefined;
  const refused =
    unread === undefined ? [] : [refusal("unread-rows", unread.files, unread.message)];
  const router = nativeRouteAuthoredRouterSlotV1(owner);
  if (router === undefined) return freeze(refused);
  const separator = router.lastIndexOf("#");
  const file = router.slice(0, separator);
  const name = router.slice(separator + 1);
  for (const path of paths) {
    const module = view.moduleAt(path);
    if (module === undefined || !nativeModuleTagSlotsV1(path, module).has(router)) continue;
    const selected = entry();
    return selected === null || rendersRouter(view, selected, router)
      ? freeze(refused)
      : freeze([
          ...refused,
          refusal(
            "router-unrendered",
            [file],
            `the client entry ${selected} does not render the Router ${name} declared in ${file}, so its pages render outside the Router; make the component that renders it the entry module's default export: \`export default function App() { return <${name}>{(props) => props.children}</${name}>; }\``,
            { entry: selected },
          ),
        ]);
  }
  return freeze([
    ...refused,
    refusal(
      "router-unrendered",
      [file],
      `nothing renders the Router ${name} declared in ${file}, so no page is served; render it from the entry's default export, importing it from the module that declares it (${file}, not a re-export): \`export default function App() { return <${name}>{(props) => props.children}</${name}>; }\``,
    ),
  ]);
}

/**
 * The owned table's rows Karst does not read (`unread-rows`): the modules holding them and a
 * message naming each; undefined when every row is read.
 */
function unreadRows(
  owner: Extract<NativeRouteRootOwnerV1, { readonly kind: "declaration" }>,
  projection: NativeRouteProjectionV1,
  view: NativeFactsViewV1,
): Readonly<{ files: readonly string[]; message: string }> | undefined {
  const declared = projection.rows as readonly NativeDeclaredRouteRowV1[];
  const at = (anchor: NativeRouteAnchorV1) => `${anchor.path}\0${anchor.occurrence.join(".")}`;
  const within = (anchor: NativeRouteAnchorV1, outer: NativeRouteAnchorV1) =>
    anchor.path === outer.path &&
    outer.occurrence.every((step, index) => anchor.occurrence[index] === step);
  const paths = new Map<string, string | null>();
  for (const { row } of declared) if (row.kind === "route") paths.set(at(row.at), row.routePath);
  const named = (anchor: NativeRouteAnchorV1) => JSON.stringify(paths.get(at(anchor)) ?? "?");
  const rows: string[] = [];
  const files = new Set<string>();
  const kinds = new Set<"rows" | "options" | "lazy" | "kept">();
  for (const { row } of declared) {
    if (row.kind === "route") {
      if (row.lazy !== "unread") continue;
      if (keptLazyRow(view, row.at)) {
        kinds.add("kept");
        rows.push(
          `the \`component\` of route ${named(row.at)} is a \`lazy(...)\` in a table the server copy keeps (a \`defineRoute(...)\` row, a \`paths\` export or another server reference), where its \`import()\` would run`,
        );
      } else {
        kinds.add("lazy");
        rows.push(
          `the \`component\` of route ${named(row.at)} is a \`lazy(...)\` Karst does not read`,
        );
      }
    } else if (row.parent !== null) {
      kinds.add("rows");
      rows.push(`a \`children\` value of route ${named(row.parent)} is no route object`);
    } else if (within(row.at, owner.call) && !within(row.at, owner.anchor)) {
      // The call itself: an options spread, computed key or `routes` method, or another argument.
      kinds.add("options");
      rows.push(
        "its `createRouter` call has an option or argument other than one options object of keyed properties",
      );
    } else {
      kinds.add("rows");
      rows.push(
        at(row.at) === at(owner.anchor)
          ? "its `routes` value is no array literal"
          : "an entry of its `routes` is no route object",
      );
    }
    files.add(row.at.path);
  }
  if (rows.length === 0) return undefined;
  const repairs = [
    ...(kinds.has("options")
      ? [
          "Write the call as `createRouter({ routes: [...], ...options })` with keyed options and no spread",
        ]
      : []),
    ...(kinds.has("rows")
      ? [
          "Write `routes` and each `children` as an array literal of route objects in the table's module",
        ]
      : []),
    ...(kinds.has("lazy")
      ? [
          'Write a lazy component as `lazy(() => import("./page"))` or `lazy(() => import("./page"), { export: "Page" })`, ' +
            "with `lazy` imported from solid-js, in a row or a `const` of the table's module, of a module that exports that component",
        ]
      : []),
    ...(kinds.has("kept")
      ? [
          'In a table the server copy keeps, import the page statically: `import Page from "./page"` and `component: Page`',
        ]
      : []),
  ];
  return freeze({
    files: freeze([...files].sort(canonicalBytewiseCompare)),
    message: `the Router table in ${owner.call.path} has rows Karst does not read: ${rows.join("; ")}. ${repairs.join(". ")}`,
  });
}

/**
 * Whether the `lazy(...)` component of the route object at `route` is one `lazyRouteRowV1` reads
 * but the server copy keeps (`kept`). Read only for a refusal.
 */
function keptLazyRow(view: NativeFactsViewV1, route: NativeRouteAnchorV1): boolean {
  const module = view.moduleAt(route.path);
  const object = module === undefined ? undefined : nodeAtPath(module, route.occurrence);
  if (module === undefined || object === undefined || !ObjectLit.is(object)) return false;
  const index = ObjectLit.properties(object).findIndex(
    (property) => Prop.is(property) && Prop.key(property) === "component",
  );
  if (index === -1) return false;
  const row = lazyRouteRowV1(
    module,
    () => deriveImportManifestV1(route.path, module, (path) => view.moduleAt(path)),
    [...route.occurrence, index, Prop.slots.value],
  );
  return row !== undefined && "kept" in row;
}

/**
 * A file-pages snapshot reached a consumer that needs the generated route manifest or page
 * execution. Carries the snapshot's own coded refusals (`nativeFileRouteDiagnosticsV1`),
 * which admission reports for every such candidate.
 */
export class FileRouteRefusalError extends Error {
  readonly code: FileRouteDiagnosticV1["code"];
  readonly fault = "user" as const;
  readonly repair: FileRouteDiagnosticV1["repair"];

  constructor(readonly diagnostics: readonly [FileRouteDiagnosticV1, ...FileRouteDiagnosticV1[]]) {
    super(`${diagnostics[0].code}: ${diagnostics[0].message}`);
    this.name = "FileRouteRefusalError";
    this.code = diagnostics[0].code;
    this.repair = diagnostics[0].repair;
  }
}

/** Refuse file pages with the snapshot's coded refusals; a snapshot without one is a system fault. */
export function refuseFileRoutesV1(
  routing: NativeRouteRoutingInputV1,
  projection: NativeRouteProjectionV1,
): never {
  const diagnostics = nativeFileRouteDiagnosticsV1(routing, projection);
  if (diagnostics.length === 0)
    throw new TypeError(
      "file pages reached a consumer that does not serve them without a coded refusal",
    );
  throw new FileRouteRefusalError(
    diagnostics as readonly [FileRouteDiagnosticV1, ...FileRouteDiagnosticV1[]],
  );
}
