/**
 * Native facts from NF, group d (docs/specs/nf-ir.md#native-facts): `defineRoutes` /
 * `defineRoute` route trees and `createRouter({ routes })` tables, component render edges, and
 * Router query authority violations. A `defineRoute(...)` or `defineRoutes(...)` call at a route
 * position is its argument: the call is consumed and declares no tree of its own.
 *
 * It walks no module: calls and their edges are group c's (`view.calls`), value uses group b's
 * (`view.references`), and the module walk records `DynamicImport` occurrences. Route values
 * resolve on read through `resolveValueV1`.
 *
 * Route rows belong to the module holding the `defineRoutes` call; their own anchors (the route
 * object literal, its parent and children, a preload site) name the module holding that literal,
 * which an imported route subtree places in another module.
 */
import {
  bindingPathV1,
  declarationLocalNames,
  deriveImportManifestV1,
  isProjectSpecifier,
  lazyRouteRowV1,
  moduleBindingsV1,
  moduleStatements,
  nodeAtPath,
  resolveExportV1,
  resolveProjectSpecifier,
  resolveValueV1,
  routeImportBindingHopsV1,
  scopeChainAtV1,
  type BindingV1,
  type LazyRouteRowV1,
  type DeclNode,
  type NormNode,
  type ResolutionCacheV1,
  type ResolutionProjectV1,
  type ResolvedValueV1,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import {
  ArrayLit,
  Arrow,
  AsExpr,
  Call,
  CoreActionDecl,
  FunctionExpr,
  Ident,
  ImportDecl,
  Index,
  Member,
  MethodProp,
  NonNull,
  ObjectLit,
  Prop,
  RouterDeclaration,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";

import type { NativeFactsViewV1, NativeTargetV1 } from "./native-facts";
import type { NativeCallV1 } from "./native-facts-calls";

const ROUTER_PACKAGE = "@solidjs/router";
const ROUTER_FS_PACKAGE = "@solidjs/router/fs";
const ROUTE_FACTORIES: ReadonlySet<string> = new Set(["defineRoutes", "defineRoute"]);
const UNREAD_LAZY = Object.freeze({ component: null, lazy: "unread" as const });
const NO_COMPONENT = Object.freeze({ component: null, lazy: null });

/** A node of module `path`. */
export interface NativeRouteAnchorV1 {
  readonly path: string;
  readonly occurrence: readonly number[];
}

/** Why a route position has no static route object; only `cycle` is read (`route-cycle`). */
export type NativeUnresolvedRouteReasonV1 = "cycle" | "dynamic" | "missing" | "arity";

interface NativeRouteCommonV1 {
  /**
   * The `defineRoutes` / `defineRoute` call, or the `createRouter` call whose `routes` holds the
   * table, in the module the row belongs to.
   */
  readonly call: readonly number[];
  /** The call's owner (nearest function-like ancestor, `[]` = the module). */
  readonly owner: readonly number[];
  /** The route object literal, or the expression that names no static route. */
  readonly at: NativeRouteAnchorV1;
  /** The route object whose `children` hold this one; null at the top level. */
  readonly parent: NativeRouteAnchorV1 | null;
}

export interface NativeResolvedRouteV1 extends NativeRouteCommonV1 {
  readonly kind: "route";
  /** The literal `path`; `""` for a route whose every key is read and none is `path`; else null. */
  readonly routePath: string | null;
  /**
   * What `component` names; null for a value that is no reference or inline function. A lazy row
   * (`lazy`) names the declaration its module exports.
   */
  readonly component: NativeTargetV1 | null;
  /**
   * Whether `component` is a call of `solid-js`'s `lazy`, inline or through a `const` of the
   * row's module: `read` when `lazyRouteComponentV1` reads it and its module exports that
   * declaration, `unread` otherwise (`component` is then null); null for any other value.
   */
  readonly lazy: "read" | "unread" | null;
  readonly preload: {
    readonly site: NativeRouteAnchorV1;
    readonly target: NativeTargetV1 | null;
  } | null;
  /** The object has a `search` property other than `undefined`. */
  readonly declaresSearch: boolean;
  /** The object has a `matchFilters` key: a URL matched through the row is not known to render it. */
  readonly matchFilters: boolean;
  /**
   * The object has a spread or computed key, which may set any key: its `path`, `children` and
   * `matchFilters` are then not known from the written ones.
   */
  readonly spread: boolean;
  /** Child route objects, or the child expressions that name none, in order. */
  readonly childRoutes: readonly NativeRouteAnchorV1[];
}

export interface NativeUnresolvedRouteV1 extends NativeRouteCommonV1 {
  readonly kind: "unresolved";
  readonly reason: NativeUnresolvedRouteReasonV1;
}

export type NativeRouteV1 = NativeResolvedRouteV1 | NativeUnresolvedRouteV1;

/** A returned JSX tag or returned direct call whose value is a declaration (or a site in one). */
export interface NativeRenderEdgeV1 {
  /** The owner rendering the target; never the module. */
  readonly owner: readonly number[];
  readonly target: NativeTargetV1;
}

export type NativeQueryAuthorityViolationReasonV1 =
  | "cache-write"
  | "dynamic-query-member"
  | "query-factory-escape"
  | "router-namespace-escape";

/** An authored use that can inject or obscure Router query-cache provenance (KST_INTERNAL_FAULT). */
export interface NativeQueryAuthorityViolationV1 {
  readonly occurrence: readonly number[];
  readonly reason: NativeQueryAuthorityViolationReasonV1;
}

/** What group d reads from the view that owns it. */
export interface NativeRouteFactsContextV1 {
  readonly view: NativeFactsViewV1;
  readonly project: ResolutionProjectV1;
  readonly cache: ResolutionCacheV1;
  /** A resolved value as a declaration target. */
  targetOf(value: ResolvedValueV1): NativeTargetV1;
  /** `DynamicImport` occurrences of `module`, from the module walk. */
  dynamicImports(module: NormNode): readonly (readonly number[])[];
}

/** Group d facts of one path. */
export interface NativeRouteFactsV1 {
  readonly routes: readonly NativeRouteV1[];
  readonly renderEdges: readonly NativeRenderEdgeV1[];
  readonly violations: readonly NativeQueryAuthorityViolationV1[];
  /**
   * Modules other than `path` whose NF these facts read directly; the facts also read the path's
   * own `calls` and `references`, whose reads the view tracks.
   */
  readonly reads: ReadonlySet<string>;
}

/** Group d facts of module `path` over the view in `context`; the view memoizes them. */
export function nativeRouteFactsV1(
  context: NativeRouteFactsContextV1,
  path: string,
  module: NormNode,
): NativeRouteFactsV1 {
  return new PathDerivation(context, path, module).facts();
}

// ---------------------------------------------------------------------------------------------
// NF helpers.

/** `at` (relative to `node`) looked through `as`/`!`. */
function peeled(node: DeclNode, at: readonly number[]): readonly number[] {
  const out = [...at];
  for (let current = nodeAtPath(node, out); current !== undefined;) {
    if (AsExpr.is(current)) out.push(AsExpr.slots.operand);
    else if (NonNull.is(current)) out.push(NonNull.slots.operand);
    else break;
    current = nodeAtPath(node, out);
  }
  return out;
}

/** The string literal at `at` (relative to `node`, through `as`/`!`), else undefined. */
function stringValue(node: DeclNode, at: readonly number[]): string | undefined {
  const value = nodeAtPath(node, peeled(node, at));
  return value !== undefined && StrLit.is(value) ? StrLit.value(value) : undefined;
}

/** The outermost of the `as`/`!` wrappers directly around `occurrence`. */
function carrierOf(module: DeclNode, occurrence: readonly number[]): readonly number[] {
  let carrier = occurrence;
  while (carrier.length > 0) {
    const parent = nodeAtPath(module, carrier.slice(0, -1));
    const slot = carrier.at(-1);
    if (parent === undefined) break;
    if (
      !(AsExpr.is(parent) && slot === AsExpr.slots.operand) &&
      !(NonNull.is(parent) && slot === NonNull.slots.operand)
    )
      break;
    carrier = carrier.slice(0, -1);
  }
  return carrier;
}

// ---------------------------------------------------------------------------------------------
// Resolved facts of one path.

type Ancestors = ReadonlySet<string>;

type StaticRouteV1 =
  | {
      readonly kind: "resolved";
      readonly at: NativeRouteAnchorV1;
      readonly node: DeclNode;
      readonly ancestors: Ancestors;
    }
  | { readonly kind: "unresolved"; readonly reason: "cycle" | "dynamic" };

const NO_ANCESTORS: Ancestors = Object.freeze(new Set<string>());

const anchorId = (prefix: "declaration" | "expression", at: NativeRouteAnchorV1): string =>
  `${prefix}\0${at.path}\0${at.occurrence.join(".")}`;

/** `ancestors` plus `id`, or null when `id` is already there (a cycle). */
function withAncestor(ancestors: Ancestors, id: string): Ancestors | null {
  if (ancestors.has(id)) return null;
  const next = new Set(ancestors);
  next.add(id);
  return next;
}

class PathDerivation {
  readonly #reads = new Set<string>();
  readonly #routes: NativeRouteV1[] = [];
  /** Occurrences of this path's factory calls a route position consumed (`#static`). */
  readonly #consumed = new Set<string>();

  constructor(
    private readonly context: NativeRouteFactsContextV1,
    private readonly path: string,
    private readonly module: NormNode,
  ) {}

  facts(): NativeRouteFactsV1 {
    const renderEdges: NativeRenderEdgeV1[] = [];
    // Each route call's rows, kept apart until every call has named the factory calls it consumed.
    const tables: { readonly call: NativeCallV1; readonly rows: readonly NativeRouteV1[] }[] = [];
    for (const call of this.context.view.calls(this.path)) {
      const native = call.native;
      if (
        native !== null &&
        native.kind === "native" &&
        native.package === ROUTER_PACKAGE &&
        (ROUTE_FACTORIES.has(native.export) || native.export === "createRouter")
      ) {
        const start = this.#routes.length;
        if (native.export === "createRouter") this.#routerTable(call);
        else this.#routeCall(call);
        tables.push({ call, rows: this.#routes.splice(start) });
      }
      // A returned direct call renders its declaration.
      if (call.edge?.kind === "direct-call" && call.returned && call.owner.length > 0) {
        renderEdges.push(Object.freeze({ owner: call.owner, target: call.edge.target }));
      }
    }
    for (const reference of this.context.view.references(this.path)) {
      if (
        reference.form !== "jsx-tag" ||
        reference.returned !== true ||
        reference.owner.length === 0
      )
        continue;
      if (reference.value.kind === "decl" || reference.value.kind === "site") {
        renderEdges.push(Object.freeze({ owner: reference.owner, target: reference.value }));
      }
    }
    for (const { call, rows } of tables)
      if (!this.#consumed.has(call.occurrence.join("."))) this.#routes.push(...rows);
    const violations = this.#violations();
    this.#reads.delete(this.path);
    return Object.freeze({
      routes: Object.freeze(this.#routes),
      renderEdges: Object.freeze(renderEdges),
      violations: Object.freeze(violations),
      reads: Object.freeze(this.#reads),
    });
  }

  #resolve(path: string, occurrence: readonly number[]): ResolvedValueV1 {
    const resolution = resolveValueV1(this.context.project, path, occurrence, {
      cache: this.context.cache,
    });
    this.#reads.add(path);
    for (const read of resolution.reads) this.#reads.add(read);
    return resolution.value;
  }

  #moduleAt(path: string): NormNode | undefined {
    this.#reads.add(path);
    return this.context.view.moduleAt(path);
  }

  #bindings(module: NormNode): ReadonlyMap<string, BindingV1> {
    let bindings = this.context.cache.bindings.get(module as DeclNode);
    if (bindings === undefined) {
      bindings = moduleBindingsV1(module as DeclNode);
      this.context.cache.bindings.set(module as DeclNode, bindings);
    }
    return bindings;
  }

  // ---- routes ------------------------------------------------------------------------------

  #routeCall(call: NativeCallV1): void {
    // An optional call (`defineRoutes?.(...)`) anchors on its `OptionalChain` and declares no tree.
    const callNode = nodeAtPath(this.module, call.occurrence);
    if (callNode === undefined || !Call.is(callNode)) return;
    const common = { call: call.occurrence, owner: call.owner };
    const here = (occurrence: readonly number[]): NativeRouteAnchorV1 =>
      Object.freeze({ path: this.path, occurrence: Object.freeze(occurrence) });
    const argCount = Call.argCount(callNode);
    if (argCount === 0) {
      this.#unresolved(common, here(call.occurrence), "missing", null);
      return;
    }
    const argument = (index: number): readonly number[] => [
      ...call.occurrence,
      Call.argSlot(callNode, index),
    ];
    this.#table(common, here(argument(0)));
    for (let index = 1; index < argCount; index += 1) {
      this.#unresolved(common, here(argument(index)), "arity", null);
    }
  }

  /**
   * A `createRouter({ routes })` call's table: the rows of its `routes` value. A file-pages root
   * (`routes: fileRoutes(…)`) has none here; its rows are the file pages'.
   */
  #routerTable(call: NativeCallV1): void {
    const callNode = nodeAtPath(this.module, call.occurrence);
    if (callNode === undefined || !Call.is(callNode)) return;
    const common = { call: call.occurrence, owner: call.owner };
    const here = (occurrence: readonly number[]): NativeRouteAnchorV1 =>
      Object.freeze({ path: this.path, occurrence: Object.freeze(occurrence) });
    if (Call.argCount(callNode) === 0) {
      this.#unresolved(common, here(call.occurrence), "missing", null);
      return;
    }
    const optionsAt = peeled(this.module as DeclNode, [
      ...call.occurrence,
      Call.argSlot(callNode, 0),
    ]);
    const options = nodeAtPath(this.module, optionsAt);
    if (options === undefined || !ObjectLit.is(options)) {
      this.#unresolved(common, here(optionsAt), "dynamic", null);
      return;
    }
    let routes = -1;
    for (let index = 0; index < ObjectLit.propertyCount(options); index += 1) {
      const property = ObjectLit.property(options, index);
      // A method option other than `routes` runs nothing at load (`transformUrl(u) { … }`). A
      // spread, a computed key or a `routes` method may set `routes`; the table is then not read.
      if (MethodProp.is(property) && MethodProp.key(property) !== "routes") continue;
      if (!Prop.is(property)) {
        this.#unresolved(common, here([...optionsAt, index]), "dynamic", null);
        return;
      }
      if (Prop.key(property) === "routes") routes = index;
    }
    if (routes === -1) {
      this.#unresolved(common, here(optionsAt), "missing", null);
      return;
    }
    const routesAt = [...optionsAt, routes, Prop.slots.value];
    const value = peeled(this.module as DeclNode, routesAt);
    const valueNode = nodeAtPath(this.module, value);
    if (valueNode !== undefined && Call.is(valueNode)) {
      const callee = this.#resolve(this.path, [...value, Call.slots.callee]);
      if (
        callee.kind === "package-export" &&
        callee.package === ROUTER_FS_PACKAGE &&
        callee.export === "fileRoutes"
      )
        return;
    }
    for (let index = 1; index < Call.argCount(callNode); index += 1) {
      this.#unresolved(
        common,
        here([...call.occurrence, Call.argSlot(callNode, index)]),
        "arity",
        null,
      );
    }
    this.#table(common, here(routesAt), true);
  }

  /**
   * The top-level rows of a route value at `at`: an array's elements, or one route object. A
   * Router table (`arrayOnly`) reads an array only: Router materializes `routes` as a list.
   */
  #table(
    common: Pick<NativeRouteCommonV1, "call" | "owner">,
    at: NativeRouteAnchorV1,
    arrayOnly = false,
  ): void {
    const first = this.#static(at, NO_ANCESTORS);
    if (first.kind === "unresolved") {
      this.#unresolved(common, at, first.reason, null);
    } else if (arrayOnly && !ArrayLit.is(first.node)) {
      this.#unresolved(common, first.at, "dynamic", null);
    } else if (ArrayLit.is(first.node)) {
      const ancestors = withAncestor(first.ancestors, anchorId("expression", first.at));
      if (ancestors === null) {
        this.#unresolved(common, first.at, "cycle", null);
      } else {
        for (let index = 0; index < ArrayLit.elementCount(first.node); index += 1) {
          const element = { path: first.at.path, occurrence: [...first.at.occurrence, index] };
          const resolved = this.#static(element, ancestors);
          if (resolved.kind === "unresolved")
            this.#unresolved(common, element, resolved.reason, null);
          else this.#routeObject(common, resolved, null);
        }
      }
    } else {
      this.#routeObject(common, first, null);
    }
  }

  /**
   * The argument of the `defineRoute(...)` / `defineRoutes(...)` call at `occurrence` of `path`,
   * recording the call as consumed; undefined for any other node.
   */
  #factoryArgument(path: string, occurrence: readonly number[]): readonly number[] | undefined {
    const module = this.#moduleAt(path);
    const node = module === undefined ? undefined : nodeAtPath(module, occurrence);
    if (node === undefined || !Call.is(node) || Call.argCount(node) !== 1) return undefined;
    const callee = this.#resolve(path, [...occurrence, Call.slots.callee]);
    if (
      callee.kind !== "package-export" ||
      callee.package !== ROUTER_PACKAGE ||
      !ROUTE_FACTORIES.has(callee.export)
    )
      return undefined;
    if (path === this.path) this.#consumed.add(occurrence.join("."));
    return peeled(module as DeclNode, [...occurrence, Call.argSlot(node, 0)]);
  }

  #unresolved(
    common: Pick<NativeRouteCommonV1, "call" | "owner">,
    at: NativeRouteAnchorV1,
    reason: NativeUnresolvedRouteReasonV1,
    parent: NativeRouteAnchorV1 | null,
  ): NativeRouteAnchorV1 {
    const anchor = Object.freeze({ path: at.path, occurrence: Object.freeze([...at.occurrence]) });
    this.#routes.push(Object.freeze({ kind: "unresolved", ...common, at: anchor, parent, reason }));
    return anchor;
  }

  /**
   * The static route value at `at`: an array or object literal (through `as`/`!`),
   * or an `Ident` / `Ident.member` whose value is one. A literal already on the path is a cycle.
   */
  #static(at: NativeRouteAnchorV1, ancestors: Ancestors): StaticRouteV1 {
    const module = this.#moduleAt(at.path);
    if (module === undefined) return { kind: "unresolved", reason: "dynamic" };
    let occurrence = peeled(module as DeclNode, at.occurrence);
    for (
      let argument = this.#factoryArgument(at.path, occurrence);
      argument !== undefined;
      argument = this.#factoryArgument(at.path, occurrence)
    )
      occurrence = argument;
    let node = nodeAtPath(module, occurrence);
    if (node === undefined) return { kind: "unresolved", reason: "dynamic" };
    if (ArrayLit.is(node) || ObjectLit.is(node)) {
      const literal = { path: at.path, occurrence };
      return ancestors.has(anchorId("expression", literal))
        ? { kind: "unresolved", reason: "cycle" }
        : { kind: "resolved", at: literal, node, ancestors };
    }
    if (!Ident.is(node) && !(Member.is(node) && Ident.is(Member.object(node))))
      return { kind: "unresolved", reason: "dynamic" };
    // A `const` alias through `as`/`!` (`const a = b as T`) keeps following.
    let path = at.path;
    const seen = new Set<string>();
    for (;;) {
      const value = this.#resolve(path, occurrence);
      if (value.kind === "unresolved")
        return { kind: "unresolved", reason: this.#unresolvedReason(path, occurrence) };
      if (value.kind !== "node") return { kind: "unresolved", reason: "dynamic" };
      path = value.path;
      occurrence = peeled(this.#moduleAt(path) as DeclNode, value.occurrence);
      node = nodeAtPath(this.#moduleAt(path)!, occurrence);
      const key = `${path}\0${occurrence.join(".")}`;
      if (node === undefined || seen.has(key)) return { kind: "unresolved", reason: "cycle" };
      seen.add(key);
      if (!Ident.is(node) && !Member.is(node)) break;
    }
    if (!ArrayLit.is(node) && !ObjectLit.is(node) && !Call.is(node))
      return { kind: "unresolved", reason: "dynamic" };
    const literal = { path, occurrence };
    const next = withAncestor(ancestors, anchorId("declaration", literal));
    if (next === null) return { kind: "unresolved", reason: "cycle" };
    return this.#static(literal, next);
  }

  /**
   * Why a route reference resolves to nothing: a `const` alias or import chain that comes back
   * to itself is a `cycle`; one that ends at a free name or a non-namespace member is `dynamic`.
   */
  #unresolvedReason(path: string, occurrence: readonly number[]): "cycle" | "dynamic" {
    const seen = new Set<string>();
    let modulePath = path;
    let module = this.#moduleAt(path);
    let at = occurrence;
    for (;;) {
      if (module === undefined) return "dynamic";
      at = peeled(module as DeclNode, at);
      const node = nodeAtPath(module, at);
      if (node === undefined) return "dynamic";
      if (Member.is(node)) {
        at = [...at, Member.slots.object];
        continue;
      }
      if (!Ident.is(node)) return "dynamic";
      let binding = scopeChainAtV1(
        module as DeclNode,
        at,
        this.#bindings(module),
        this.context.cache.scopes,
      ).lookup(Ident.name(node));
      for (;;) {
        if (binding === undefined) return "dynamic";
        const key = `${modulePath}\0${bindingPathV1(binding).join(".")}\0${binding.name}`;
        if (seen.has(key)) return "cycle";
        seen.add(key);
        if (binding.kind !== "import") break;
        const imported = binding.import;
        if (
          imported === undefined ||
          imported.target.kind !== "project" ||
          imported.imported === "*"
        )
          return "dynamic";
        const { declaring } = routeImportBindingHopsV1(
          imported.target.target,
          imported.imported,
          (hop) => this.#moduleAt(hop),
        );
        if (declaring === null) return "dynamic";
        modulePath = declaring;
        module = this.#moduleAt(declaring);
        if (module === undefined) return "dynamic";
        binding = this.#bindings(module).get(imported.imported);
      }
      const binder = bindingPathV1(binding);
      const declaration = nodeAtPath(module, binder.slice(0, -1));
      if (
        binding.kind !== "const" ||
        declaration === undefined ||
        !VarDecl.is(declaration) ||
        binder.at(-1) !== VarDecl.slots.target ||
        VarDecl.init(declaration) === undefined
      )
        return "dynamic";
      at = [...binder.slice(0, -1), VarDecl.slots.init];
    }
  }

  /** The route row of a resolved route position, with its children. */
  #routeObject(
    common: Pick<NativeRouteCommonV1, "call" | "owner">,
    resolved: Extract<StaticRouteV1, { readonly kind: "resolved" }>,
    parent: NativeRouteAnchorV1 | null,
  ): NativeRouteAnchorV1 {
    const { node } = resolved;
    if (!ObjectLit.is(node)) return this.#unresolved(common, resolved.at, "dynamic", parent);
    const objectAncestors = withAncestor(resolved.ancestors, anchorId("expression", resolved.at));
    if (objectAncestors === null) return this.#unresolved(common, resolved.at, "cycle", parent);
    const { path } = resolved.at;
    const route = Object.freeze({ path, occurrence: Object.freeze([...resolved.at.occurrence]) });
    const inRoute = (occurrence: readonly number[]): NativeRouteAnchorV1 => ({ path, occurrence });
    let routePath: string | null = null;
    let component: NativeTargetV1 | null = null;
    let lazy: NativeResolvedRouteV1["lazy"] = null;
    let preload: NativeResolvedRouteV1["preload"] = null;
    let declaresSearch = false;
    let matchFilters = false;
    let spread = false;
    let children: readonly number[] | undefined;
    // Router (next.40 `createBranches`) gives a route without a `path` the pathless path "". Only
    // an object whose every property is read can be proven to lack one: a spread or computed key
    // may carry a `path`, and a non-literal `path` stays unresolved (null).
    let pathless = true;
    for (let index = 0; index < ObjectLit.propertyCount(node); index += 1) {
      const property = ObjectLit.property(node, index);
      if (!Prop.is(property)) {
        if (!MethodProp.is(property) || MethodProp.key(property) === "path") pathless = false;
        if (!MethodProp.is(property)) spread = true;
        else if (MethodProp.key(property) === "matchFilters") matchFilters = true;
        continue;
      }
      const key = Prop.key(property);
      if (key === "matchFilters") matchFilters = true;
      const value = [...route.occurrence, index, Prop.slots.value];
      if (key === "path") {
        pathless = false;
        routePath = stringValue(this.#moduleAt(path) as DeclNode, value) ?? null;
      } else if (key === "component") {
        ({ component, lazy } = this.#componentTarget(path, value));
      } else if (key === "preload") {
        const site = peeled(this.#moduleAt(path) as DeclNode, value);
        preload = Object.freeze({
          site: Object.freeze(inRoute(site)),
          target: this.#routeValueTarget(path, site),
        });
      } else if (key === "children") {
        children = value;
      } else if (key === "search") {
        // Router treats an absent and an explicitly `undefined` schema alike.
        const schema = nodeAtPath(
          this.#moduleAt(path)!,
          peeled(this.#moduleAt(path) as DeclNode, value),
        );
        declaresSearch = !(
          schema !== undefined &&
          Ident.is(schema) &&
          Ident.name(schema) === "undefined"
        );
      }
    }
    if (pathless) routePath = "";

    const childAnchors: NativeRouteAnchorV1[] = [];
    const childEntries: Extract<StaticRouteV1, { readonly kind: "resolved" }>[] = [];
    if (children !== undefined) {
      const resolvedChildren = this.#static(inRoute(children), objectAncestors);
      if (resolvedChildren.kind === "unresolved") {
        childAnchors.push(
          this.#unresolved(common, inRoute(children), resolvedChildren.reason, route),
        );
      } else if (ArrayLit.is(resolvedChildren.node)) {
        const arrayAncestors = withAncestor(
          resolvedChildren.ancestors,
          anchorId("expression", resolvedChildren.at),
        );
        if (arrayAncestors === null) {
          childAnchors.push(this.#unresolved(common, resolvedChildren.at, "cycle", route));
        } else {
          for (let index = 0; index < ArrayLit.elementCount(resolvedChildren.node); index += 1) {
            const element = {
              path: resolvedChildren.at.path,
              occurrence: [...resolvedChildren.at.occurrence, index],
            };
            const resolved = this.#static(element, arrayAncestors);
            if (resolved.kind === "unresolved") {
              childAnchors.push(this.#unresolved(common, element, resolved.reason, route));
            } else if (!ObjectLit.is(resolved.node)) {
              childAnchors.push(this.#unresolved(common, resolved.at, "dynamic", route));
            } else {
              childAnchors.push(
                Object.freeze({
                  path: resolved.at.path,
                  occurrence: Object.freeze([...resolved.at.occurrence]),
                }),
              );
              childEntries.push(resolved);
            }
          }
        }
      } else {
        // Router materializes `children` as a list; one route object is not read as a child.
        childAnchors.push(this.#unresolved(common, resolvedChildren.at, "dynamic", route));
      }
    }
    this.#routes.push(
      Object.freeze({
        kind: "route",
        ...common,
        at: route,
        parent,
        routePath,
        component,
        lazy,
        preload,
        declaresSearch,
        matchFilters,
        spread,
        childRoutes: Object.freeze(childAnchors),
      }),
    );
    for (const child of childEntries) this.#routeObject(common, child, route);
    return route;
  }

  /**
   * What a route value names: an `Ident` or `Ident.member` names its
   * resolved value (null when that is no node); an inline function names itself; anything else
   * names nothing.
   */
  #routeValueTarget(path: string, occurrence: readonly number[]): NativeTargetV1 | null {
    const module = this.#moduleAt(path);
    if (module === undefined) return null;
    const at = peeled(module as DeclNode, occurrence);
    const node = nodeAtPath(module, at);
    if (node === undefined) return null;
    if (Arrow.is(node) || FunctionExpr.is(node)) return this.context.view.targetAt(path, at);
    if (!Ident.is(node) && !(Member.is(node) && Ident.is(Member.object(node)))) return null;
    const value = this.#resolve(path, at);
    return value.kind === "node" ? this.context.targetOf(value) : null;
  }

  /**
   * What a route's `component` at `occurrence` of `path` names (`#routeValueTarget`), and whether
   * it is a lazy row (`lazyRouteRowV1`, which reads one only where the server copy omits it). A
   * `read` row names the declaration its module exports; an `unread` one, or a name reaching a
   * `lazy` call through an alias or an import (whose server copy keeps it), names none.
   */
  #componentTarget(
    path: string,
    occurrence: readonly number[],
  ): Pick<NativeResolvedRouteV1, "component" | "lazy"> {
    const module = this.#moduleAt(path);
    if (module === undefined) return NO_COMPONENT;
    const at = peeled(module as DeclNode, occurrence);
    const node = nodeAtPath(module, at);
    if (node === undefined) return NO_COMPONENT;
    if (Arrow.is(node) || FunctionExpr.is(node))
      return { component: this.context.view.targetAt(path, at), lazy: null };
    const lazy = this.#lazyRow(path, at);
    if (lazy !== undefined) {
      if (lazy.kind === "unread") return UNREAD_LAZY;
      const resolved = resolveProjectSpecifier(path, lazy.specifier, {
        has: (candidate) => this.#moduleAt(candidate) !== undefined,
      });
      if (resolved.kind !== "resolved") return UNREAD_LAZY;
      const exported = resolveExportV1(this.context.project, resolved.path, lazy.exportName, {
        cache: this.context.cache,
      });
      this.#reads.add(resolved.path);
      for (const read of exported.reads) this.#reads.add(read);
      return exported.value.kind === "node"
        ? { component: this.context.targetOf(exported.value), lazy: "read" }
        : UNREAD_LAZY;
    }
    if (!Ident.is(node) && !(Member.is(node) && Ident.is(Member.object(node)))) return NO_COMPONENT;
    const value = this.#resolve(path, at);
    if (value.kind !== "node") return NO_COMPONENT;
    // A name reaching a `lazy` call another way (an alias, an import) is no lazy row Karst reads.
    if (Ident.is(node) && this.#lazyRow(value.path, value.occurrence) !== undefined)
      return UNREAD_LAZY;
    return { component: this.context.targetOf(value), lazy: null };
  }

  /** `lazyRouteRowV1` of the value at `occurrence` of module `path`. */
  #lazyRow(path: string, occurrence: readonly number[]): LazyRouteRowV1 | undefined {
    const module = this.#moduleAt(path);
    return module === undefined
      ? undefined
      : lazyRouteRowV1(
          module as DeclNode,
          () => deriveImportManifestV1(path, module, (hop) => this.#moduleAt(hop)),
          occurrence,
        );
  }

  // ---- violations --------------------------------------------------------------------------

  #violations(): NativeQueryAuthorityViolationV1[] {
    const violations: NativeQueryAuthorityViolationV1[] = [];
    const push = (violation: NativeQueryAuthorityViolationV1 | null): void => {
      if (violation !== null) violations.push(Object.freeze(violation));
    };
    const module = this.module as DeclNode;
    for (const reference of this.context.view.references(this.path)) {
      if (
        reference.form !== "ident" ||
        reference.value.kind !== "package" ||
        reference.value.package !== ROUTER_PACKAGE
      )
        continue;
      if (reference.value.export === "query") {
        push(routerQueryViolation(module, reference.occurrence));
      } else if (reference.value.export === "*") {
        // A namespace member that is `query` is a query use; the namespace use is checked too.
        const carrier = carrierOf(module, reference.occurrence);
        const parentAt = carrier.slice(0, -1);
        const parent = carrier.length === 0 ? undefined : nodeAtPath(module, parentAt);
        if (
          parent !== undefined &&
          Member.is(parent) &&
          carrier.at(-1) === Member.slots.object &&
          Member.name(parent) === "query"
        ) {
          push(routerQueryViolation(module, parentAt));
        } else if (
          parent !== undefined &&
          Index.is(parent) &&
          carrier.at(-1) === Index.slots.object &&
          stringValue(parent, [Index.slots.index]) === "query"
        ) {
          push(routerQueryViolation(module, parentAt));
        }
        push(routerNamespaceViolation(module, reference.occurrence));
      }
    }
    for (const occurrence of this.context.dynamicImports(this.module)) {
      const node = nodeAtPath(module, occurrence);
      const specifier = node === undefined ? undefined : constantImportSpecifierV1(module, node);
      if (specifier === undefined) continue;
      let exposes = specifier === ROUTER_PACKAGE;
      if (!exposes && isProjectSpecifier(specifier)) {
        const target = resolveProjectSpecifier(this.path, specifier, {
          has: (path) => this.#moduleAt(path) !== undefined,
        });
        exposes = target.kind === "resolved" && this.#exposesRouterQuery(target.path, new Set());
      }
      if (exposes) push({ occurrence, reason: "router-namespace-escape" });
    }
    return violations;
  }

  /** Whether some export of module `path` is Router's `query` or the Router namespace. */
  #exposesRouterQuery(path: string, seen: Set<string>): boolean {
    if (seen.has(path)) return false;
    seen.add(path);
    const module = this.#moduleAt(path);
    if (module === undefined) return false;
    for (const name of exportedNamesV1(module)) {
      const resolution = resolveExportV1(this.context.project, path, name, {
        cache: this.context.cache,
      });
      for (const read of resolution.reads) this.#reads.add(read);
      const value = resolution.value;
      if (
        (value.kind === "package-export" &&
          value.package === ROUTER_PACKAGE &&
          value.export === "query") ||
        (value.kind === "package-namespace" && value.package === ROUTER_PACKAGE)
      )
        return true;
    }
    return false;
  }
}

/** Every name `module` exports: exported declarations, `default`, and re-exported bindings. */
export function exportedNamesV1(module: NormNode): readonly string[] {
  const names: string[] = [];
  for (const statement of moduleStatements(module as DeclNode)) {
    if (statement.defaultExport === true) names.push("default");
    if (statement.exported !== true) continue;
    if (ImportDecl.is(statement)) {
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (ImportDecl.bindingMode(statement, index) === "value")
          names.push(ImportDecl.bindingLocal(statement, index));
      }
    } else {
      names.push(...declarationLocalNames(statement));
    }
  }
  return names;
}

/**
 * The violation, if any, at a use of Router's `query`: a callee is allowed only as
 * a declaration's initializer call; a closed `const` alias is allowed; a member read is a cache
 * write (`.set`, `["set"]`), a dynamic member, or an escape; anything else is an escape.
 */
function routerQueryViolation(
  module: DeclNode,
  occurrence: readonly number[],
): NativeQueryAuthorityViolationV1 | null {
  const carrier = carrierOf(module, occurrence);
  if (carrier.length === 0) return null;
  const parentAt = carrier.slice(0, -1);
  const parent = nodeAtPath(module, parentAt);
  const slot = carrier.at(-1);
  if (parent !== undefined && Call.is(parent) && slot === Call.slots.callee) {
    return declarationInitializer(module, parentAt)
      ? null
      : { occurrence: carrier, reason: "query-factory-escape" };
  }
  if (closedConstAlias(module, carrier)) return null;
  if (parent !== undefined && Member.is(parent) && slot === Member.slots.object) {
    return {
      occurrence: parentAt,
      reason: Member.name(parent) === "set" ? "cache-write" : "query-factory-escape",
    };
  }
  if (parent !== undefined && Index.is(parent) && slot === Index.slots.object) {
    return {
      occurrence: parentAt,
      reason:
        stringValue(parent, [Index.slots.index]) === "set" ? "cache-write" : "dynamic-query-member",
    };
  }
  return { occurrence: carrier, reason: "query-factory-escape" };
}

/** The violation, if any, at a use of the Router namespace. */
function routerNamespaceViolation(
  module: DeclNode,
  occurrence: readonly number[],
): NativeQueryAuthorityViolationV1 | null {
  const carrier = carrierOf(module, occurrence);
  if (carrier.length === 0 || closedConstAlias(module, carrier)) return null;
  const parentAt = carrier.slice(0, -1);
  const parent = nodeAtPath(module, parentAt);
  const slot = carrier.at(-1);
  if (parent !== undefined && Member.is(parent) && slot === Member.slots.object) return null;
  return {
    occurrence:
      parent !== undefined && Index.is(parent) && slot === Index.slots.object ? parentAt : carrier,
    reason: "router-namespace-escape",
  };
}

/**
 * Whether the call at `occurrence` (through `as`/`!`) is a declaration's value: a variable
 * initializer, or the call of a Router or core action declaration (which lowering lifted from one,
 * through a `withLiveRefresh` / `withOptimism` wrapper too).
 */
function declarationInitializer(module: DeclNode, occurrence: readonly number[]): boolean {
  const carrier = carrierOf(module, occurrence);
  if (carrier.length === 0) return false;
  const parent = nodeAtPath(module, carrier.slice(0, -1));
  const slot = carrier.at(-1);
  if (parent === undefined) return false;
  return (
    (VarDecl.is(parent) && slot === VarDecl.slots.init) ||
    (RouterDeclaration.is(parent) && slot === RouterDeclaration.slots.call) ||
    (CoreActionDecl.is(parent) && slot === CoreActionDecl.slots.call)
  );
}

/** `const x = <carrier>`. */
function closedConstAlias(module: DeclNode, carrier: readonly number[]): boolean {
  if (carrier.length === 0) return false;
  const parent = nodeAtPath(module, carrier.slice(0, -1));
  return (
    parent !== undefined &&
    VarDecl.is(parent) &&
    carrier.at(-1) === VarDecl.slots.init &&
    VarDecl.declKind(parent) === "const" &&
    Ident.is(VarDecl.target(parent))
  );
}
