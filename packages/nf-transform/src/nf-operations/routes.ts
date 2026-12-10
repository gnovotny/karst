/** Structural route table access. Router paths append to their parent even when prefixed by '/'. */
import { observedWorkingModule, type WorkingModule } from "./working";
import { pathsOfId, statementsOf, type Path, type Plain } from "./tree";
import type { NormFile } from "../project";
import type { ImportBinding } from "../normalize";
import type { NfJsxContainerV1, NfRouteRefV1 } from "./types";
import {
  ArrayLit,
  Attr,
  Block,
  Call,
  ComponentDecl,
  Element,
  Fragment,
  Ident,
  MethodProp,
  Module,
  ObjectLit,
  Prop,
  PropRead,
  Return,
  SpreadAttr,
  StrLit,
  VarDecl,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";
import {
  forEachRuntimeChild,
  exportedDeclarationLocalNameV1,
  lazyRouteRowV1,
  resolveSpecifier,
  nodeAtPath,
  type DeclNode,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import { importLocalsOfRoot } from "./imports";
import {
  namesBoundAnywhere,
  referenceSiteBinder,
  referenceSites,
  tagBindingRoot,
  type ReferenceSite,
} from "./scope";
import { nativeFactsViewV1 } from "../native-facts";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "../native-facts-file-routes";
import { nativeFileRoutePagesV1 } from "../native-route-projection";
import { routeFullPathV1, routeMatchPathV1, routeRequiredParamsV1 } from "./route-paths";

interface ResolvedComponent {
  readonly module: WorkingModule;
  readonly index: number;
}

export interface KeyedProperty {
  readonly key: string;
  readonly value: Plain;
  readonly slot: number;
}

/** A keyed object property; a method (`MethodProp`) counts as one whose value is its function. */
export function keyedProperty(property: Plain): KeyedProperty | undefined {
  if (Prop.is(property))
    return { key: Prop.key(property), value: Prop.value(property), slot: Prop.slots.value };
  if (MethodProp.is(property)) {
    return {
      key: MethodProp.key(property),
      value: MethodProp.method(property),
      slot: MethodProp.slots.method,
    };
  }
  return undefined;
}

/** A route row's properties; a row is always an object literal, whose properties start at child 0. */
const rowProperties = (row: Pick<NfRouteRowV1, "node">): readonly Plain[] =>
  ObjectLit.is(row.node) ? ObjectLit.properties(row.node) : [];

/**
 * Where a row keeps `info.record`, as NF operations edit it: `index` is the row's `info`
 * property (-1 without one), `record` that object's `record` property (-1 without one), and `value`
 * the record when it is a string literal; a repeated key reads its last member. Undefined when
 * `info` is not an object literal of keyed properties. Project-service admission is the authority on what
 * the value means.
 */
/** `list`: the row's string literal `info.list`, a list page's collection. */
export interface NfRouteInfoV1 {
  readonly index: number;
  readonly record: number;
  readonly value?: string;
  readonly list?: string;
}

export function nfRouteRowInfoV1(row: Pick<NfRouteRowV1, "node">): NfRouteInfoV1 | undefined {
  // As in JavaScript, the last member of a key is the effective one.
  const lastIndex = (members: readonly Plain[], key: string): number => {
    for (let at = members.length - 1; at >= 0; at -= 1)
      if (keyedProperty(members[at]!)?.key === key) return at;
    return -1;
  };
  const properties = rowProperties(row);
  const index = lastIndex(properties, "info");
  if (index < 0) return { index, record: -1 };
  const info = keyedProperty(properties[index]!)!.value;
  if (!Prop.is(properties[index]!) || !ObjectLit.is(info)) return undefined;
  const members = ObjectLit.properties(info);
  if (members.some((member) => !Prop.is(member))) return undefined;
  const record = lastIndex(members, "record");
  const value = record < 0 ? undefined : keyedProperty(members[record]!)!.value;
  const listAt = lastIndex(members, "list");
  const list = listAt < 0 ? undefined : keyedProperty(members[listAt]!)!.value;
  return {
    index,
    record,
    ...(value !== undefined && StrLit.is(value) ? { value: StrLit.value(value) } : {}),
    ...(list !== undefined && StrLit.is(list) ? { list: StrLit.value(list) } : {}),
  };
}

/** Index of the module-level component declaration named `name`, or -1. */
const componentIndex = (root: Plain, name: string): number =>
  !Module.is(root)
    ? -1
    : Module.statements(root).findIndex(
        (node) => ComponentDecl.is(node) && ComponentDecl.name(node) === name,
      );

/** The reference sites of `owner`'s root under its imports. */
function moduleSites(owner: Pick<WorkingModule, "root" | "imports">): readonly ReferenceSite[] {
  return referenceSites(owner.root, new Set(owner.imports.map((binding) => binding.local)));
}

/** The component declaration a reference site names: a module-scope local or a project import. */
function resolveComponent(
  owner: WorkingModule,
  name: string,
  path: Path,
  modules: ReadonlyMap<string, WorkingModule>,
): ResolvedComponent | undefined {
  const binding = owner.imports.find((binding) => binding.local === name);
  const binder = referenceSiteBinder(owner.root, name, path, binding !== undefined);
  let target = owner;
  let imported: string | undefined;
  if (binder === "import") {
    const targetPath =
      binding === undefined ? null : resolveSpecifier(owner.path, binding.specifier, modules);
    if (targetPath === null) return undefined;
    target = modules.get(targetPath)!;
    imported = binding!.imported;
  } else if (!Array.isArray(binder) || binder.length !== 0) return undefined;
  return imported === undefined
    ? exportedComponent(target, name, false)
    : exportedComponent(target, imported, true);
}

/**
 * The component declaration of `target` named `name`: the one it exports as `name` when `exported`
 * (`default` is the declaration flagged `defaultExport`), else the module-scope local.
 */
function exportedComponent(
  target: WorkingModule,
  name: string,
  exported: boolean,
): ResolvedComponent | undefined {
  const local = exported ? exportedDeclarationLocalNameV1(target.root, name) : name;
  const index = local === undefined ? -1 : componentIndex(target.root, local);
  return index < 0 ? undefined : { module: target, index };
}

/**
 * The declaration of a row's `component`: a plain identifier that resolves, or the declaration a
 * read lazy row (`lazyRouteRowV1`, as the gate reads it) loads from its target module. An unread
 * lazy row names none.
 */
function rowComponent(
  module: WorkingModule,
  row: NfRouteRowV1,
  modules: ReadonlyMap<string, WorkingModule>,
): ResolvedComponent | undefined {
  const properties = rowProperties(row);
  const index = properties.findIndex((prop) => keyedProperty(prop)?.key === "component");
  const property = index < 0 ? undefined : keyedProperty(properties[index]!);
  const component = property?.value;
  if (component === undefined) return undefined;
  const path = [...row.path, index, property!.slot];
  const lazy = lazyRouteRowV1(module.root as DeclNode, () => module.imports, path);
  if (lazy === undefined)
    return Ident.is(component)
      ? resolveComponent(module, Ident.name(component), path, modules)
      : undefined;
  if (lazy.kind !== "read") return undefined;
  // Normalization refuses an `import()` of a module with re-exports (KST_IMPORT_EXPORT_FORM_UNSUPPORTED), so the target
  // declares what it exports.
  const targetPath = resolveSpecifier(module.path, lazy.specifier, modules);
  const target = targetPath === null ? undefined : modules.get(targetPath);
  return target === undefined ? undefined : exportedComponent(target, lazy.exportName, true);
}

/** The project component a row's `component` names: an identifier that resolves, or a lazy row. */
export function nfRouteRowComponentV1(
  module: WorkingModule,
  row: NfRouteRowV1,
  modules: ReadonlyMap<string, WorkingModule>,
): { readonly path: string; readonly name: string } | undefined {
  const resolved = rowComponent(module, row, modules);
  const declaration =
    resolved === undefined ? undefined : statementsOf(resolved.module.root)[resolved.index];
  return declaration === undefined || !ComponentDecl.is(declaration)
    ? undefined
    : { path: resolved!.module.path, name: ComponentDecl.name(declaration) };
}

/** Bounded proof of children forwarding through unconditional JSX and project wrappers. */
export function nfRouteParentRendersChildrenV1(
  module: WorkingModule,
  row: NfRouteRowV1,
  modules: ReadonlyMap<string, WorkingModule>,
): boolean {
  const resolve = (owner: WorkingModule, name: string, path: Path) =>
    resolveComponent(owner, name, path, modules);
  const forwards = (owner: WorkingModule, index: number, visiting: ReadonlySet<Plain>): boolean => {
    const component = nodeAtPath(owner.root, [index])!;
    if (visiting.has(component) || !ComponentDecl.is(component)) return false;
    const next = new Set(visiting).add(component);
    const blockIndex = ComponentDecl.bodySlot(component);
    const block = ComponentDecl.body(component);
    // Only one direct return; conditional or computed outlets need an explicit repair.
    let returns = 0;
    // Runtime-analysis walker: counts the returns the component body executes.
    const count = (node: Plain): void => {
      if (["ComponentDecl", "FuncDecl", "Arrow", "FunctionExpr"].includes(node.kind)) return;
      if (node.kind === "Return") returns += 1;
      forEachRuntimeChild(node, count);
    };
    count(block);
    // Block statements start at child 0, so a statement's list index is its child index.
    const statements = Block.statements(block);
    const returnIndex = statements.findIndex((node) => node.kind === "Return");
    const returned = statements[returnIndex];
    const value =
      returned !== undefined && Return.is(returned) ? Return.value(returned) : undefined;
    if (returns !== 1 || value === undefined) return false;
    const renders = (node: Plain, path: Path): boolean => {
      if (PropRead.is(node))
        return PropRead.root(node) === "children" && PropRead.pathSegmentCount(node) === 0;
      if (Element.is(node)) {
        if (
          Element.attrs(node).some(
            (child) =>
              SpreadAttr.is(child) ||
              (Attr.is(child) &&
                ["children", "innerHTML", "textContent"].includes(Attr.name(child))),
          )
        )
          return false;
        const tag = Element.tag(node);
        if (tagBindingRoot(tag) !== undefined) {
          if (tag.includes(".")) return false;
          const wrapper = resolve(owner, tag, path);
          if (wrapper === undefined || !forwards(wrapper.module, wrapper.index, next)) return false;
        }
        return Element.content(node).some((child, at) =>
          renders(child, [...path, Element.contentChildSlot(node, at)]),
        );
      }
      if (!Fragment.is(node)) return false;
      // Fragment content starts at child 0.
      return Fragment.content(node).some((child, at) => renders(child, [...path, at]));
    };
    return renders(value, [index, blockIndex, returnIndex, Return.slots.value]);
  };
  // A grouping row without a component passes its descendants through Router itself.
  const properties = rowProperties(row);
  if (properties.some((child) => keyedProperty(child) === undefined)) return false;
  if (!properties.some((prop) => keyedProperty(prop)!.key === "component")) return true;
  const target = rowComponent(module, row, modules);
  return target !== undefined && forwards(target.module, target.index, new Set());
}

/**
 * A row's component and the module-scope components it renders directly as JSX tags in its own
 * module, one level deep, by statement index; `sites` are that module's element tag sites.
 */
function rowRenderedComponents(
  module: WorkingModule,
  row: NfRouteRowV1,
  modules: ReadonlyMap<string, WorkingModule>,
):
  | {
      readonly owner: WorkingModule;
      readonly components: ReadonlySet<number>;
      readonly sites: readonly ReferenceSite[];
    }
  | undefined {
  const layout = rowComponent(module, row, modules);
  return layout === undefined ? undefined : renderedComponents(layout);
}

function renderedComponents(layout: ResolvedComponent): {
  readonly owner: WorkingModule;
  readonly components: ReadonlySet<number>;
  readonly sites: readonly ReferenceSite[];
} {
  const owner = layout.module;
  const sites = moduleSites(owner).filter((site) => {
    const node = nodeAtPath(owner.root, site.path);
    return node !== undefined && Element.is(node) && Element.tag(node) === site.name;
  });
  const components = new Set([layout.index]);
  for (const site of sites) {
    if (site.path[0] !== layout.index || !Array.isArray(site.binder) || site.binder.length !== 0)
      continue;
    const index = componentIndex(owner.root, site.name);
    if (index >= 0) components.add(index);
  }
  return { owner, components, sites };
}

/**
 * The literal `items` array of a layout's one catalog AppNav, with the hrefs it lists and their
 * string literal labels (undefined for any other).
 */
export interface NfRouteNavItemsV1 {
  readonly module: WorkingModule;
  readonly path: Path;
  readonly hrefs: readonly string[];
  readonly labels: readonly (string | undefined)[];
}

/**
 * Where a link to a page under `row` goes. `undefined`: the row's component and the same-module
 * components it renders hold no `AppNav` from `karst/catalog`. `unusable`: they hold more than
 * one, or one with a spread attribute or with `items` that is not an array of object literals with
 * string `href`s.
 */
export function nfRouteNavItemsV1(
  module: WorkingModule,
  row: NfRouteRowV1,
  modules: ReadonlyMap<string, WorkingModule>,
): NfRouteNavItemsV1 | "unusable" | undefined {
  // Without an AppNav import in the row component's module there is nothing to walk.
  const owner = rowComponent(module, row, modules)?.module;
  if (
    owner === undefined ||
    !owner.imports.some(
      (binding) => binding.specifier === "karst/catalog" && binding.imported === "AppNav",
    )
  )
    return undefined;
  const rendered = rowRenderedComponents(module, row, modules)!;
  const { components, sites } = rendered;
  const navLocals = new Set(
    owner.imports
      .filter((binding) => binding.specifier === "karst/catalog" && binding.imported === "AppNav")
      .map((binding) => binding.local),
  );
  const navs = sites.filter(
    (site) => site.binder === "import" && navLocals.has(site.name) && components.has(site.path[0]!),
  );
  if (navs.length === 0) return undefined;
  if (navs.length > 1) return "unusable";
  const element = nodeAtPath(owner.root, navs[0]!.path)!;
  if (!Element.is(element)) return "unusable";
  const attrs = Element.attrs(element);
  if (attrs.some((child) => SpreadAttr.is(child))) return "unusable";
  const attr = attrs.findIndex((child) => Attr.is(child) && Attr.name(child) === "items");
  const itemsAttr = attrs[attr];
  const items = itemsAttr !== undefined && Attr.is(itemsAttr) ? Attr.value(itemsAttr) : undefined;
  if (items === undefined || !ArrayLit.is(items)) return "unusable";
  const prop = (item: Plain, key: string) =>
    !ObjectLit.is(item)
      ? undefined
      : ObjectLit.properties(item)
          .map(keyedProperty)
          .find((row) => row?.key === key)?.value;
  const hrefs = ArrayLit.elements(items).map((item) => prop(item, "href"));
  const hrefValues: string[] = [];
  for (const href of hrefs) {
    if (href === undefined || !StrLit.is(href)) return "unusable";
    hrefValues.push(StrLit.value(href));
  }
  return {
    module: owner,
    path: [...navs[0]!.path, ...Element.attrPath(element, attr), Attr.slots.value],
    hrefs: hrefValues,
    labels: ArrayLit.elements(items).map((item) => {
      const label = prop(item, "label");
      return label !== undefined && StrLit.is(label) ? StrLit.value(label) : undefined;
    }),
  };
}

/**
 * One route object. `path` is the object; `element` the array element holding it: the object, or
 * the `defineRoute(...)` call around it. `childArray`: the array its `children` names, where it is
 * written. `hasComponent`: it names a `component`. `leaf`: it has no `children`, or an empty array,
 * which Router also treats as a leaf.
 */
export interface NfRouteRowV1 {
  readonly path: Path;
  readonly element: Path;
  readonly childArray?: Path;
  readonly fullPath: string;
  readonly routePath: string;
  readonly node: Plain;
  readonly occurrence: readonly number[];
  readonly hasComponent: boolean;
  readonly leaf: boolean;
}
/**
 * A module's route table: `path` is its top-level array. `defineRoute`: the local of `defineRoute`
 * when a row is written as a `defineRoute(...)` call, so a new row takes that form too.
 */
export interface NfRouteTableV1 {
  readonly path: Path;
  readonly rows: readonly NfRouteRowV1[];
  readonly defineRoute?: string;
}

/** One page file of a file-pages project: its full path, role and module. */
export interface NfFileRoutePageRowV1 {
  readonly file: string;
  readonly fullPath: string;
  readonly role: "page" | "layout";
}

/** Page rows per observed module list (never mutated) and the configuration they were read under. */
const PAGE_ROWS = new WeakMap<
  readonly NormFile[],
  Readonly<{ routing: RoutingConfigurationV1; rows: readonly NfFileRoutePageRowV1[] }>
>();

/**
 * The page files of a file-pages project in manifest order, from the same inventory admission
 * reads. A configuration with no pages, or with diagnostics admission refuses, still lists the
 * page files it finds. Computed once per module list and configuration.
 */
export function nfFileRoutePageRowsV1(
  files: readonly NormFile[],
  routing: RoutingConfigurationV1,
): readonly NfFileRoutePageRowV1[] {
  const retained = PAGE_ROWS.get(files);
  if (retained !== undefined && retained.routing === routing) return retained.rows;
  const rows = filePageRowsV1(files, routing);
  PAGE_ROWS.set(files, Object.freeze({ routing, rows }));
  return rows;
}

function filePageRowsV1(
  files: readonly NormFile[],
  routing: RoutingConfigurationV1,
): readonly NfFileRoutePageRowV1[] {
  const view = nativeFactsViewV1({
    files: files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const project = { moduleAt: (path: string) => view.moduleAt(path) as never };
  const modules = files.flatMap(
    (file) => fileRouteModuleFactsV1(project, routing, file.path, file.nf) ?? [],
  );
  const inventory = fileRouteInventoryV1({ routing, modules, reservedHostPath: () => undefined });
  return nativeFileRoutePagesV1(inventory).map((page) => ({
    file: page.file,
    fullPath: page.fullPath,
    role: page.role,
  }));
}

/** Index of a module's default-export component declaration, or -1. */
const defaultComponentIndex = (root: Plain): number =>
  !Module.is(root)
    ? -1
    : Module.statements(root).findIndex(
        (node) => ComponentDecl.is(node) && node.defaultExport === true,
      );

/**
 * The names bound in the module a `route.create` imports its page component into: the module
 * holding the route table (`nfRouteTableV1`); none without one. Its import refuses a local bound
 * there (`ensureImport`), so a routed fill names its page around them. Every import statement's
 * locals count, `type` bindings included: the value manifest (`imports`) lists none of those, and
 * an unread binding is `type` (BUGS #1482).
 */
export function nfRouterModuleBoundNamesV1(files: readonly NormFile[]): ReadonlySet<string> {
  const module = files.find(
    (file) => routeTableOf({ root: file.nf, imports: file.imports }) !== undefined,
  );
  return new Set(
    module === undefined
      ? []
      : [
          ...namesBoundAnywhere(module.nf as Plain),
          ...module.imports.map((row) => row.local),
          ...importLocalsOfRoot(module.nf as Plain),
        ],
  );
}

/**
 * The module's route table: the `routes` array of its one module-level
 * `const Router = createRouter({ routes })`.
 * `routes` and each row's `children` are a literal array, a `defineRoutes([...])` call or a
 * same-module `const` of either, edited where they are written; a row is an object literal of
 * keyed properties, with `path` (a string literal), `component` and `children` once at most, or a
 * `defineRoute({...})` call of one. Undefined without a table, or when the table holds any other
 * shape ({@link nfRouteTablesV1}).
 */
export function nfRouteTableV1(module: NfRouteModuleV1): NfRouteTableV1 | undefined {
  const table = routeTableOf(module);
  return table === "unread" ? undefined : table;
}

/** What a route table is read from: a module's root and its import manifest. */
export interface NfRouteModuleV1 {
  readonly root: Plain;
  readonly imports: readonly ImportBinding[];
}

/** Raised inside `readRouteTable` at the first shape it does not read. */
const UNREAD = Symbol("unread");

type RouteTableRead = NfRouteTableV1 | "unread" | undefined;

/**
 * Tables by module root, with the `@solidjs/router` bindings each was read under. A table reads
 * only the root and those bindings; a root is never changed in place (issued NF is frozen, and an
 * edit builds a new root), so the same root under equal bindings reads the same table.
 */
const ROUTE_TABLES = new WeakMap<
  Plain,
  { readonly router: string; readonly table: RouteTableRead }
>();

function routeTableOf(module: NfRouteModuleV1): RouteTableRead {
  const router = module.imports.filter((binding) => binding.specifier === "@solidjs/router");
  // Without a `createRouter` local no statement declares a table.
  if (!router.some((binding) => binding.imported === "createRouter")) return undefined;
  const key = JSON.stringify(router.map((binding) => [binding.imported, binding.local]));
  const kept = ROUTE_TABLES.get(module.root);
  if (kept?.router === key) return kept.table;
  const table = readRouteTable(module.root, router);
  ROUTE_TABLES.set(module.root, { router: key, table });
  return table;
}

function readRouteTable(root: Plain, router: readonly ImportBinding[]): RouteTableRead {
  const locals = (name: string) =>
    new Set(router.filter((binding) => binding.imported === name).map((binding) => binding.local));
  const createRouter = locals("createRouter");
  const defineRoutes = locals("defineRoutes");
  const defineRoute = locals("defineRoute");
  const statements = statementsOf(root);
  // A one-argument call of one of `names`.
  const callOf = (
    node: Plain | undefined,
    names: ReadonlySet<string>,
  ): SplitNodeOf<"Call", Plain> | undefined => {
    // CollectionDecl fails `Call.is` (it has no callee, so it is never a router local).
    if (node === undefined || !Call.is(node) || Call.argCount(node) !== 1) return undefined;
    const callee = Call.callee(node);
    return Ident.is(callee) && names.has(Ident.name(callee)) ? node : undefined;
  };
  const read = (path: Path, start: number): NfRouteTableV1 => {
    // Module statements a route list was read from; each is read once.
    const reached = new Set([start]);
    // The array a route list value names, through `defineRoutes(...)` and same-module consts.
    const arrayAt = (
      path: Path,
    ): { readonly array: SplitNodeOf<"ArrayLit", Plain>; readonly path: Path } => {
      const node = nodeAtPath(root, path) as Plain | undefined;
      if (node !== undefined && ArrayLit.is(node)) return { array: node, path };
      const composed = callOf(node, defineRoutes);
      if (composed !== undefined) return arrayAt([...path, Call.argSlot(composed, 0)]);
      if (node === undefined || !Ident.is(node)) throw UNREAD;
      const index = statements.findIndex((statement) => {
        if (!VarDecl.is(statement) || VarDecl.declKind(statement) !== "const") return false;
        const target = VarDecl.target(statement);
        return Ident.is(target) && Ident.name(target) === Ident.name(node);
      });
      if (index < 0 || reached.has(index)) throw UNREAD;
      reached.add(index);
      return arrayAt([index, VarDecl.slots.init]);
    };
    const rows: NfRouteRowV1[] = [];
    let styled: string | undefined;
    // Array elements start at child 0, so an element's list index is its child index.
    const walk = (
      list: ReturnType<typeof arrayAt>,
      parent: string,
      occurrence: readonly number[],
    ): void => {
      for (const [index, element] of ArrayLit.elements(list.array).entries()) {
        const elementPath = [...list.path, index];
        const wrapper = callOf(element, defineRoute);
        const node = wrapper === undefined ? element : Call.arg(wrapper, 0);
        if (node === undefined || !ObjectLit.is(node)) throw UNREAD;
        const properties = ObjectLit.properties(node).map(keyedProperty);
        const keys = properties.map((property) => property?.key);
        // A spread may set any key, and JavaScript takes a repeated key's last member (`info`,
        // which `nfRouteRowInfoV1` reads so, may repeat).
        if (
          keys.some(
            (key, at) =>
              key === undefined ||
              (["path", "component", "children"].includes(key) && keys.indexOf(key) !== at),
          )
        )
          throw UNREAD;
        const prop = (name: string) => keys.indexOf(name);
        const route = properties[prop("path")]?.value;
        if (route !== undefined && !StrLit.is(route)) throw UNREAD;
        if (wrapper !== undefined) styled ??= Ident.name(Call.callee(wrapper) as never);
        const routePath = route === undefined ? "" : StrLit.value(route);
        const fullPath = routeFullPathV1(parent, routePath);
        const rowPath =
          wrapper === undefined ? elementPath : [...elementPath, Call.argSlot(wrapper, 0)];
        const childIndex = prop("children");
        const children =
          childIndex < 0
            ? undefined
            : arrayAt([...rowPath, childIndex, properties[childIndex]!.slot]);
        rows.push({
          path: rowPath,
          element: elementPath,
          ...(children === undefined ? {} : { childArray: children.path }),
          fullPath,
          routePath,
          node,
          occurrence: [...occurrence, index],
          hasComponent: prop("component") >= 0,
          leaf: children === undefined || ArrayLit.elementCount(children.array) === 0,
        });
        if (children !== undefined) walk(children, fullPath, [...occurrence, index]);
      }
    };
    const top = arrayAt(path);
    walk(top, "", []);
    return { path: top.path, rows, ...(styled === undefined ? {} : { defineRoute: styled }) };
  };
  try {
    const routers = statements.flatMap((declaration, index) => {
      if (!VarDecl.is(declaration) || VarDecl.declKind(declaration) !== "const") return [];
      const call = callOf(VarDecl.init(declaration), createRouter);
      return call === undefined ? [] : [{ index, call }];
    });
    if (routers.length > 1) throw UNREAD;
    if (routers.length === 1) {
      const { index, call } = routers[0]!;
      const options = Call.arg(call, 0);
      if (options === undefined || !ObjectLit.is(options)) throw UNREAD;
      const members = ObjectLit.properties(options);
      const routes = members.flatMap((member, at) =>
        Prop.is(member) && Prop.key(member) === "routes" ? [at] : [],
      );
      // A spread or method may set `routes`, and JavaScript takes a repeated key's last member.
      if (routes.length !== 1 || members.some((member) => !Prop.is(member))) throw UNREAD;
      return read(
        [index, VarDecl.slots.init, Call.argSlot(call, 0), routes[0]!, Prop.slots.value],
        index,
      );
    }
    return undefined;
  } catch (error) {
    if (error === UNREAD) return "unread";
    throw error;
  }
}

/**
 * The project's route tables, one per module that has one; `unread` when a module declares a table
 * route operations cannot edit without missing rows the gate serves, so no reader takes another
 * table for the project's: several `createRouter` consts, a `routes` key that is missing, repeated
 * or beside a spread or method, file pages' `fileRoutes(…)`, a row or route list of any shape
 * `nfRouteTableV1` does not read, or a `const` route list reached twice (a shared list would take
 * one edit under every row naming it).
 */
export function nfRouteTablesV1<M extends NfRouteModuleV1>(
  modules: Iterable<M>,
): readonly { readonly module: M; readonly table: NfRouteTableV1 }[] | "unread" {
  const tables: { readonly module: M; readonly table: NfRouteTableV1 }[] = [];
  for (const module of modules) {
    const table = routeTableOf(module);
    if (table === "unread") return "unread";
    if (table !== undefined) tables.push({ module, table });
  }
  return tables;
}

/**
 * The rows of the project's one route table that can hold child routes (a component proven to
 * render children): each as the route reference `route.create` takes for a parent, with the
 * project component the row renders; none without exactly one table. A stored blueprint placement
 * resolves its parent here, and a group update checks the component.
 */
export function nfRouteParentsV1(files: readonly NormFile[]): readonly {
  readonly ref: NfRouteRefV1;
  readonly component: { readonly path: string; readonly name: string };
}[] {
  const modules = new Map(files.map((file) => [file.path, observedWorkingModule(file)]));
  const tables = nfRouteTablesV1(modules.values());
  if (tables === "unread" || tables.length !== 1) return [];
  const { module, table } = tables[0]!;
  return table.rows.flatMap((row) => {
    const component =
      row.hasComponent && nfRouteParentRendersChildrenV1(module, row, modules)
        ? nfRouteRowComponentV1(module, row, modules)
        : undefined;
    return component === undefined
      ? []
      : [
          {
            ref: {
              kind: "route" as const,
              path: module.path,
              fullPath: row.fullPath,
              occurrence: row.occurrence,
            },
            component,
          },
        ];
  });
}

/**
 * The one row of the project's one route table whose component is `component`: its route path,
 * relative to its parent row, its full path, and its menu item in the nearest ancestor layout's literal AppNav
 * (`link`: the item's label; none when that menu lists no item for the row's path;
 * `inexpressible` when the menu cannot be read, lists several, or the item holds more than a
 * string label and its href). Undefined without exactly one row. A blueprint page part restored
 * from history goes back to this path and menu item. `record` is the row's
 * string literal `info.record`, which a RecordPage collection update rewrites; `list` its
 * string literal `info.list`. `menu` is where a readable nearest menu is: its module and the index
 * of the module statement that holds its AppNav, which a page link under a template instance's
 * menu reads to find that instance. `unusableMenu` is the module of a nearest menu that cannot be
 * read (link `inexpressible`, no `menu`).
 */
export function nfRouteOfComponentV1(
  files: readonly NormFile[],
  component: { readonly path: string; readonly name: string },
):
  | {
      readonly routePath: string;
      readonly fullPath: string;
      readonly link?: { readonly label: string } | "inexpressible";
      readonly record?: string;
      readonly list?: string;
      readonly menu?: { readonly path: string; readonly statement: number };
      readonly unusableMenu?: string;
    }
  | undefined {
  const modules = new Map(files.map((file) => [file.path, observedWorkingModule(file)]));
  const tables = nfRouteTablesV1(modules.values());
  if (tables === "unread" || tables.length !== 1) return undefined;
  const { module, table } = tables[0]!;
  const rows = table.rows.filter((row) => {
    const rendered = row.hasComponent ? nfRouteRowComponentV1(module, row, modules) : undefined;
    return rendered?.path === component.path && rendered.name === component.name;
  });
  if (rows.length !== 1) return undefined;
  const row = rows[0]!;
  const info = nfRouteRowInfoV1(row);
  const record = info?.value;
  const at = {
    routePath: row.routePath,
    fullPath: row.fullPath,
    ...(record === undefined ? {} : { record }),
    ...(info?.list === undefined ? {} : { list: info.list }),
  };
  const parent = row.occurrence.slice(0, -1);
  const ancestors = table.rows
    .filter(
      (candidate) =>
        candidate.occurrence.length <= parent.length &&
        candidate.occurrence.every((index, at) => parent[at] === index),
    )
    .sort((left, right) => right.occurrence.length - left.occurrence.length);
  const match = (path: string) => routeMatchPathV1(routeFullPathV1("", path));
  // The nearest menu decides, as `route.create` links a page into it.
  for (const ancestor of ancestors) {
    const nav = nfRouteNavItemsV1(module, ancestor, modules);
    if (nav === undefined) continue;
    // A menu is found only in the module of the layout's component.
    if (nav === "unusable")
      return {
        ...at,
        link: "inexpressible",
        unusableMenu: rowComponent(module, ancestor, modules)!.module.path,
      };
    const menu = { path: nav.module.path, statement: nav.path[0]! };
    const indices = nav.hrefs.flatMap((href, index) =>
      match(href) === match(row.fullPath) ? [index] : [],
    );
    if (indices.length === 0) return { ...at, menu };
    // A usable menu's items are object literals in a literal array.
    const items = nodeAtPath(nav.module.root, nav.path)!;
    const item = ArrayLit.is(items) ? ArrayLit.elements(items)[indices[0]!] : undefined;
    const props =
      item !== undefined && ObjectLit.is(item) ? ObjectLit.properties(item).map(keyedProperty) : [];
    const label = props.find((prop) => prop?.key === "label")?.value;
    return indices.length === 1 && props.length === 2 && label !== undefined && StrLit.is(label)
      ? { ...at, menu, link: { label: StrLit.value(label) } }
      : { ...at, menu, link: "inexpressible" };
  }
  return at;
}

/** Where a fill is rendered: a new route (`parent` plus `routePath`), or a JSX container. */
export type NfRouteParamsTargetV1 =
  | { readonly kind: "route"; readonly parent?: NfRouteRefV1; readonly routePath: string }
  | NfJsxContainerV1;

/**
 * The route params every route that renders `target` supplies: a new route's own full path, or for
 * a JSX container, the common required params of each row whose component is the container's
 * component or renders it directly in its own module, one level deep (as `nfRouteNavItemsV1`).
 * A component reached only from another module or deeper, or by no route, has none; so has a
 * project without exactly one route table. Under file pages (`routing`) each page file's
 * default-export component is its row's component.
 */
export function nfRouteParamsOfTargetV1(
  files: readonly NormFile[],
  target: NfRouteParamsTargetV1,
  routing?: RoutingConfigurationV1,
): readonly string[] {
  if (typeof target === "string" || target.kind === "alias" || target.kind === "expression")
    return [];
  if (target.kind === "route")
    return routeRequiredParamsV1(routeFullPathV1(target.parent?.fullPath ?? "", target.routePath));
  const modules = new Map(files.map((file) => [file.path, observedWorkingModule(file)]));
  const owner = modules.get(target.path);
  if (owner === undefined) return [];
  // A node handle's component is the top-level declaration holding it.
  const found =
    target.kind === "node"
      ? target.occurrence !== undefined
        ? [target.occurrence]
        : pathsOfId(owner.observed!.nf, target.id)
      : [];
  const statement = found.length === 1 && found[0]!.length > 0 ? found[0]![0]! : -1;
  const declaration = nodeAtPath(owner.root, [statement]);
  const index =
    target.kind === "component"
      ? componentIndex(owner.root, target.name)
      : declaration !== undefined && ComponentDecl.is(declaration)
        ? statement
        : -1;
  if (index < 0) return [];
  if (routing?.pages === "files") {
    let common: string[] | undefined;
    for (const row of nfFileRoutePageRowsV1(files, routing)) {
      if (row.file !== owner.path) continue;
      const layout = defaultComponentIndex(owner.root);
      if (layout < 0 || !renderedComponents({ module: owner, index: layout }).components.has(index))
        continue;
      const params = routeRequiredParamsV1(row.fullPath);
      common = common === undefined ? params : common.filter((name) => params.includes(name));
    }
    return common ?? [];
  }
  const tables = nfRouteTablesV1(modules.values());
  if (tables === "unread" || tables.length !== 1) return [];
  let common: string[] | undefined;
  for (const row of tables[0]!.table.rows) {
    if (!row.hasComponent) continue;
    const rendered = rowRenderedComponents(tables[0]!.module, row, modules);
    if (rendered?.owner !== owner || !rendered.components.has(index)) continue;
    const params = routeRequiredParamsV1(row.fullPath);
    common = common === undefined ? params : common.filter((name) => params.includes(name));
  }
  return common ?? [];
}
