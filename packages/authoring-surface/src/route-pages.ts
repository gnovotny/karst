/**
 * Named pages over the source facts.
 *
 * A page is a leaf row of the project's Router table as the facts read it (`facts.routes`); its
 * chain is the rows from the table root to it, so a layout or shell row comes first. A URL
 * resolves to a page as Router itself matches it. A page's source is the static closure of its
 * chain: each route row's own object, and every module-scope declaration that source reaches,
 * by a JSX tag (the roster's head binding, which already names the declaring module) or by a value
 * reference (an identifier resolved through the module's import facts). Following value
 * references covers components passed as props, held in data or chosen by `Dynamic`: each such
 * value is named at some module scope the closure reaches.
 *
 * Module-level statements of every module the closure loads (statically imported, transitively)
 * are scanned too, so a component registered at load time is reached.
 *
 * What the closure cannot follow is reported as an unresolved edge, and any one of them makes the
 * traversal incomplete: a caller then widens to project-wide candidates (tier 3) instead of
 * omitting the target. Router table source the facts could not read (`facts.routeGaps`) makes a
 * URL match `incomplete` wherever it could apply. Nothing here needs the page to be loaded.
 */
import {
  authoredSiteRefKey,
  type AuthoredSiteAddress,
  type FinalProjectHeadRefV2,
} from "@karst/atlas";
import {
  constantImportSpecifierV1,
  forEachRuntimeChild,
  importTargetSpecifier,
  isProjectSpecifier,
  nodeAtPath,
  resolveProjectSpecifier,
  type NormNode,
} from "@karst/nf-core";
import {
  ArrayLit,
  Attr,
  Element,
  FunctionLike,
  ObjectLit,
  Prop,
  SpreadAttr,
  StrLit,
} from "@karst/nf-core/nodes";
import { nativeModuleFactsV1 } from "@karst/nf-transform/native-facts";
import { routeFullPathV1, routeMatchPathV1 } from "@karst/nf-transform/nf-operations/route-paths";
import {
  sourceRowOccurrenceV1,
  type SourceComponentRefV1,
  type SourceModuleIdentityV1,
  type SourceRouteFactV1,
  type SourceRouteGapV1,
  type SourceRouteRefV1,
  type SourceStructuralFactV1,
  type SourceFactsV1,
} from "./source-facts.js";

import { sourceCandidatesV1, type SourceCandidateV1 } from "./source-candidates.js";

/** One page: a leaf route with the chain that renders it. */
export interface RoutePageV1 {
  /** The leaf row's address: the `ref` of its route candidate. */
  readonly route: SourceRouteRefV1;
  /** Route rows from the table root to the leaf, the leaf last; the rows before it are its layouts. */
  readonly chain: readonly SourceRouteFactV1[];
  readonly fullPath: string;
  /**
   * The page's menu label: its item in the nearest enclosing layout's one literal `AppNav` from
   * `karst/catalog`, found where `nfRouteNavItemsV1` looks: in the
   * layout row's component and the same-module components it renders directly. Absent when that
   * menu lists no item for the page, cannot be read, or no layout holds one.
   */
  readonly label?: string;
  /** The project component the leaf row's `component` names, when it resolves to one. */
  readonly component?: SourceComponentRefV1;
}

/** The pages of the facts' Router table, with the table source the facts could not read. */
export interface RoutePageTableV1 {
  readonly pages: readonly RoutePageV1[];
  /** Every route row, pages and layouts, in table order. */
  readonly routes: readonly SourceRouteFactV1[];
  /** `facts.routeGaps`: routes may exist that `pages` does not list. */
  readonly gaps: readonly SourceRouteGapV1[];
}

export type RoutePageMatchV1 =
  | {
      readonly kind: "matched";
      readonly page: RoutePageV1;
      /** Route params as Router matched them, from every level of the chain. */
      readonly params: Readonly<Record<string, string>>;
      /** The URL's search params; a repeated key keeps every value in order. */
      readonly search: Readonly<Record<string, string | readonly string[]>>;
    }
  | { readonly kind: "unmatched"; readonly pathname: string }
  /**
   * The read table cannot settle the URL: a gap could hold a route that matches it, or a row on
   * the matched chain has `matchFilters`. `page` is what the read rows alone would match.
   */
  | {
      readonly kind: "incomplete";
      readonly pathname: string;
      readonly page?: RoutePageV1;
      readonly gaps: readonly SourceRouteGapV1[];
      /** Rows of the matched chain that declare `matchFilters`. */
      readonly filtered: readonly SourceRouteRefV1[];
    };

/**
 * Why the closure stopped at an edge:
 * - `dynamic-import`: an `import(…)` call, as in `lazy(() => import("./page"))` or lazy route
 *   children. The module's default export is not a named binding the facts resolve.
 * - `unresolved-import`: a project specifier that names no module, two (`.ts` and `.tsx`), or
 *   escapes the project.
 * - `unresolved-export`: a value imported from a module that declares no such module-scope binding
 *   and does not import it either, such as a re-export `export { X } from "./x"`.
 * - `unresolved-binding`: a JSX tag whose roster binding names neither a declaration nor an import.
 */
type RoutePageEdgeReasonV1 =
  | "dynamic-import"
  | "unresolved-import"
  | "unresolved-export"
  | "unresolved-binding";

interface RoutePageEdgeV1 {
  readonly reason: RoutePageEdgeReasonV1;
  /**
   * The innermost roster site whose source holds the edge, or the route row it is written in;
   * null for an import statement of a loaded module, which no roster row holds.
   */
  readonly at: AuthoredSiteAddress | SourceRouteRefV1 | null;
  readonly module: SourceModuleIdentityV1;
  /**
   * The specifier. An `unresolved-import` or `unresolved-export` edge prints the import's NF target
   * in its canonical spelling (`importTargetSpecifier`: `./lib.tsx` and `../src/lib` from `src/`
   * both print `./lib`); a `dynamic-import` edge has the string literal as written.
   */
  readonly specifier?: string;
  /** The binding the edge names in its target module. */
  readonly name?: string;
  /** The project module the specifier resolves to. */
  readonly target?: string;
}

/** The source basis the traversal read: every candidate address and route ref belongs to it. */
type RoutePageBasisV1 =
  | {
      readonly kind: "project";
      readonly rosterId: AuthoredSiteAddress["rosterId"];
      readonly head: FinalProjectHeadRefV2;
    }
  | {
      readonly kind: "program";
      readonly rosterId: AuthoredSiteAddress["rosterId"];
      readonly programId: string;
      readonly revisionId: `mpr1_b3:${string}` | null;
      readonly sourceId: `b3:${string}`;
    };

export interface RoutePageSourceV1 {
  readonly basis: RoutePageBasisV1;
  readonly page: RoutePageV1;
  /**
   * The chain's route candidates and the declaration, component and JSX candidates the closure
   * reaches, as `sourceCandidatesV1` lists them and in its order.
   */
  readonly candidates: readonly SourceCandidateV1[];
  /** Edges not followed, in traversal order. */
  readonly unresolved: readonly RoutePageEdgeV1[];
  /** No unresolved edge: the candidates hold all project source the page can render. */
  readonly complete: boolean;
}

/** Import statement kinds: their roster rows declare import locals, not module-scope values. */
const IMPORT_KINDS: ReadonlySet<string> = new Set(["ImportDecl", "NamespaceImportDecl"]);
/** Declaration kinds no part of which runs at module load. */
const BODY_ONLY_KINDS: ReadonlySet<string> = new Set([
  "ComponentDecl",
  "FuncDecl",
  "TypeAliasDecl",
  "InterfaceDecl",
]);

const routeKey = (ref: SourceRouteRefV1): string => `${ref.path}\0${ref.occurrence.join(".")}`;
/**
 * The key of the row `row` nests under: a file page's layout (`parent`), or the declared table row
 * one occurrence up. A top-level row's key names no row.
 */
const candidateParentKey = (row: SourceRouteFactV1): string =>
  row.parent !== undefined
    ? routeKey(row.parent)
    : routeKey({ ...row.address, occurrence: row.address.occurrence.slice(0, -1) });
const bindingKey = (path: string, name: string): string => `${path}\0${name}`;
const freeze = Object.freeze;
/** Whether NF occurrence `inner` is `outer` or lies below it. */
const within = (outer: readonly number[], inner: readonly number[]): boolean =>
  inner.length >= outer.length && outer.every((step, index) => inner[index] === step);
/** Document (pre-)order of two NF occurrences of one module. */
const documentOrder = (left: readonly number[], right: readonly number[]): number => {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1)
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  return left.length - right.length;
};
/**
 * Kinds whose evaluation itself calls, constructs and assigns nothing, so a module-scope
 * initializer built only of them registers no value at load. Every other kind may.
 */
const INERT_KINDS: ReadonlySet<string> = new Set(
  [
    "VarDeclList VarDecl Missing Ident This NumLit StrLit BoolLit NullLit TemplateLit",
    "ObjectLit Prop ComputedProp MethodProp ComputedMethodProp ArrayLit Spread Member Index OptionalChain",
    "ChainMember ChainIndex Unary Binary Logical Cond AsExpr NonNull Element Fragment",
    "AttrList Attr SpreadAttr JsxText ArrayPattern ObjectPattern PatternProp PatternDefault ComputedPatternProp RestElement",
  ].flatMap((line) => line.split(" ")),
);
/** Whether evaluating `node` may call, construct or assign; a function body runs later, if at all. */
const effect = (node: NormNode): boolean => {
  if (FunctionLike.is(node)) return false;
  if (!INERT_KINDS.has(node.kind)) return true;
  let found = false;
  forEachRuntimeChild(node, (child: NormNode) => {
    found ||= effect(child);
  });
  return found;
};

interface Closure {
  readonly rows: ReadonlySet<string>;
  readonly routes: ReadonlySet<string>;
  readonly elements: readonly SourceStructuralFactV1[];
  readonly edges: readonly RoutePageEdgeV1[];
}

type Resolved =
  | { readonly kind: "declaration"; readonly fact: SourceStructuralFactV1 }
  | { readonly kind: "package"; readonly specifier: string; readonly imported: string }
  | { readonly kind: "edge"; readonly edge: Omit<RoutePageEdgeV1, "at" | "module"> }
  | { readonly kind: "none" };

/**
 * The leaf rows and their chains, in table order. A row whose `children` the facts could not read
 * (a lazy subtree) is no leaf: Router renders it only under one of those children.
 */
function pageChains(
  routes: readonly SourceRouteFactV1[],
  gaps: readonly SourceRouteGapV1[],
): readonly { readonly chain: readonly SourceRouteFactV1[] }[] {
  // The first row at each key, as a search in row order finds it.
  const byKey = new Map<string, SourceRouteFactV1>();
  for (const row of routes) {
    const key = routeKey(row.address);
    if (!byKey.has(key)) byKey.set(key, row);
  }
  const parents = new Map(routes.map((row) => [row, byKey.get(candidateParentKey(row))]));
  const parentOf = (row: SourceRouteFactV1) => parents.get(row);
  const nesting = new Set(parents.values());
  const unread = new Set(
    gaps.flatMap((gap) =>
      gap.reason === "children" && gap.parent !== null ? [routeKey(gap.parent)] : [],
    ),
  );
  return routes
    .filter((row) => !unread.has(routeKey(row.address)) && !nesting.has(row))
    .map((leaf) => {
      const chain = [leaf];
      for (let parent = parentOf(leaf); parent !== undefined; parent = parentOf(parent))
        chain.unshift(parent);
      return { chain };
    });
}

/**
 * The table `matchRoutePageV1` reads, from route rows and gaps alone: its pages carry no menu label
 * or component, which matching does not read.
 */
export function routeMatchTableV1(
  routes: readonly SourceRouteFactV1[],
  gaps: readonly SourceRouteGapV1[],
): RoutePageTableV1 {
  const pages = pageChains(routes, gaps).map(({ chain }) =>
    freeze({
      route: chain.at(-1)!.address,
      chain: freeze(chain),
      fullPath: chain.at(-1)!.address.fullPath,
    }),
  );
  return freeze({ pages: freeze(pages), routes, gaps });
}

/** The facts' module, import, declaration and source-tree indexes, and a closure over them. */
function pageGraph(facts: SourceFactsV1) {
  const modules = new Map(facts.modules.map((module) => [module.path, module]));
  const paths = new Set(modules.keys());
  const children = new Map<string, SourceStructuralFactV1[]>();
  const declared = new Map<string, SourceStructuralFactV1>();
  /**
   * Module-level statements and value declarations, by module. `runsAtLoad` keeps the
   * declarations whose initializer can register a value when the module loads.
   */
  const statements = new Map<string, SourceStructuralFactV1[]>();
  for (const fact of facts.rows) {
    const parent = fact.row.sourceParent;
    if (parent !== null) {
      const key = authoredSiteRefKey(parent.ref);
      children.set(key, [...(children.get(key) ?? []), fact]);
    } else if (
      fact.row.kind === "statement" ||
      (fact.row.kind === "declaration" &&
        !IMPORT_KINDS.has(fact.row.nfKind) &&
        !BODY_ONLY_KINDS.has(fact.row.nfKind))
    ) {
      statements.set(fact.coverage.path, [...(statements.get(fact.coverage.path) ?? []), fact]);
    }
    if (fact.row.kind !== "declaration" || IMPORT_KINDS.has(fact.row.nfKind)) continue;
    for (const binding of fact.row.declarations) {
      if (binding.scope === "module")
        declared.set(bindingKey(binding.modulePath, binding.localName), fact);
    }
  }
  const nfAt = (path: string): NormNode => modules.get(path)!.file.nf;
  /** Route objects by module, as NF occurrences. */
  const routeObjects = new Map<string, (readonly number[])[]>();
  for (const { at } of facts.routes)
    routeObjects.set(at.path, [...(routeObjects.get(at.path) ?? []), at.occurrence]);
  /**
   * A module-level row whose source can register a value at load: a statement, or a declaration
   * outside the Router table whose initializer calls, constructs or assigns. Over-includes: the
   * whole initializer is followed.
   */
  const runsAtLoad = (fact: SourceStructuralFactV1): boolean => {
    if (fact.row.kind !== "declaration") return true;
    const at = sourceRowOccurrenceV1(fact.row);
    if ((routeObjects.get(fact.coverage.path) ?? []).some((route) => within(at, route)))
      return false;
    const node = nodeAtPath(nfAt(fact.coverage.path), at);
    return node === undefined || effect(node);
  };
  const identity = (path: string): SourceModuleIdentityV1 =>
    freeze({ path, sourceHash: modules.get(path)!.contentHash });

  /** What `name` names at module scope of `path`, following project imports to the declaring module. */
  const resolve = (path: string, name: string, seen: ReadonlySet<string> = new Set()): Resolved => {
    const key = bindingKey(path, name);
    const fact = declared.get(key);
    if (fact !== undefined) return { kind: "declaration", fact };
    const binding = modules.get(path)?.imports.find((row) => row.local === name);
    if (binding === undefined || seen.has(key)) return { kind: "none" };
    const { target } = binding;
    if (target.kind === "package")
      return { kind: "package", specifier: target.target, imported: binding.imported };
    const specifier = importTargetSpecifier(target, path, paths);
    if (target.kind === "unresolved" || !modules.has(target.target))
      return {
        kind: "edge",
        edge: { reason: "unresolved-import", specifier, name: binding.imported },
      };
    const next = resolve(target.target, binding.imported, new Set(seen).add(key));
    return next.kind !== "none"
      ? next
      : {
          kind: "edge",
          edge: {
            reason: "unresolved-export",
            specifier,
            name: binding.imported,
            target: target.target,
          },
        };
  };

  /** What a JSX tag renders: its roster binding already names the declaring module of a project import. */
  const tag = (fact: SourceStructuralFactV1): Resolved => {
    if (
      fact.row.kind !== "element" ||
      fact.row.head.kind !== "component" ||
      fact.row.head.binding.scope !== "module"
    )
      return { kind: "none" };
    const binding = fact.row.head.binding;
    const found = resolve(binding.modulePath, binding.localName);
    return found.kind !== "none"
      ? found
      : {
          kind: "edge",
          edge: {
            reason: "unresolved-binding",
            name: binding.localName,
            target: binding.modulePath,
          },
        };
  };

  const descendants = (fact: SourceStructuralFactV1): SourceStructuralFactV1[] => {
    const out: SourceStructuralFactV1[] = [];
    const visit = (parent: SourceStructuralFactV1): void => {
      for (const child of children.get(authoredSiteRefKey(parent.address.ref)) ?? []) {
        out.push(child);
        visit(child);
      }
    };
    visit(fact);
    return out;
  };

  /** The closure of `start` route rows: each row's own object, without its child rows. */
  const close = (start: readonly SourceRouteFactV1[]): Closure => {
    const rows = new Set<string>();
    const routes = new Set<string>();
    const elements: SourceStructuralFactV1[] = [];
    const edges = new Map<string, RoutePageEdgeV1>();
    const units = new Set<string>();
    const queue: SourceStructuralFactV1[] = [];
    const edge = (
      path: string,
      at: RoutePageEdgeV1["at"],
      found: Omit<RoutePageEdgeV1, "at" | "module">,
    ): void => {
      const row: RoutePageEdgeV1 = freeze({ ...found, at, module: identity(path) });
      const where =
        at === null ? path : "rosterId" in at ? authoredSiteRefKey(at.ref) : routeKey(at);
      edges.set(JSON.stringify([found.reason, where, found.specifier, found.name]), row);
    };
    const follow = (path: string, at: RoutePageEdgeV1["at"], found: Resolved): void => {
      if (found.kind === "declaration" && !units.has(authoredSiteRefKey(found.fact.address.ref))) {
        units.add(authoredSiteRefKey(found.fact.address.ref));
        queue.push(found.fact);
      } else if (found.kind === "edge") edge(path, at, found.edge);
    };
    const include = (members: readonly SourceStructuralFactV1[]): void => {
      for (const member of members) {
        const key = authoredSiteRefKey(member.address.ref);
        if (rows.has(key)) continue;
        rows.add(key);
        if (member.row.kind !== "element") continue;
        elements.push(member);
        follow(member.coverage.path, member.address, tag(member));
      }
    };
    /** Value references and `import(…)` calls below `unit` of `path`, outside `skip`, in document order. */
    const scan = (
      path: string,
      unit: readonly number[],
      skip: readonly (readonly number[])[],
      at: (occurrence: readonly number[]) => RoutePageEdgeV1["at"],
    ): void => {
      const nf = nfAt(path);
      const local = nativeModuleFactsV1(nf);
      const inside = (occurrence: readonly number[]) =>
        within(unit, occurrence) && !skip.some((nested) => within(nested, occurrence));
      const uses: { readonly occurrence: readonly number[]; readonly name: string | null }[] = [
        ...local.references.filter((row) => inside(row.occurrence)),
        ...local.dynamicImports.filter(inside).map((occurrence) => ({ occurrence, name: null })),
      ].sort((left, right) => documentOrder(left.occurrence, right.occurrence));
      for (const { occurrence, name } of uses) {
        if (name !== null) {
          follow(path, at(occurrence), resolve(path, name));
          continue;
        }
        const node = nodeAtPath(nf, occurrence);
        const specifier = node === undefined ? undefined : constantImportSpecifierV1(nf, node);
        const found =
          specifier === undefined || !isProjectSpecifier(specifier)
            ? undefined
            : resolveProjectSpecifier(path, specifier, paths);
        edge(path, at(occurrence), {
          reason: "dynamic-import",
          ...(specifier === undefined ? {} : { specifier }),
          ...(found?.kind === "resolved" ? { target: found.path } : {}),
        });
      }
    };
    /** Every module-level statement of each module the page loads, its static imports first followed. */
    const loaded = new Set<string>();
    const load = (path: string): void => {
      if (loaded.has(path)) return;
      loaded.add(path);
      for (const { target } of modules.get(path)!.imports) {
        if (target.kind === "package") continue;
        if (target.kind === "project" && modules.has(target.target)) load(target.target);
        else
          edge(path, null, {
            reason: "unresolved-import",
            specifier: importTargetSpecifier(target, path, paths),
          });
      }
      for (const fact of statements.get(path) ?? [])
        if (runsAtLoad(fact)) follow(path, fact.address, { kind: "declaration", fact });
    };
    /** The innermost of `members` that holds an occurrence. */
    const innermost =
      (members: readonly SourceStructuralFactV1[], fallback: RoutePageEdgeV1["at"]) =>
      (occurrence: readonly number[]): RoutePageEdgeV1["at"] => {
        let best:
          | { readonly at: readonly number[]; readonly fact: SourceStructuralFactV1 }
          | undefined;
        for (const fact of members) {
          const at = sourceRowOccurrenceV1(fact.row);
          if (within(at, occurrence) && (best === undefined || at.length > best.at.length))
            best = { at, fact };
        }
        return best?.fact.address ?? fallback;
      };

    for (const route of start) {
      if (routes.has(routeKey(route.address))) continue;
      routes.add(routeKey(route.address));
      load(route.address.path);
      const path = route.coverage.path;
      load(path);
      const nested = facts.routes
        .filter(
          (row) =>
            row.address.path === route.address.path &&
            row.at.path === path &&
            row.address.occurrence.length === route.address.occurrence.length + 1 &&
            route.address.occurrence.every((index, at) => row.address.occurrence[at] === index),
        )
        .map((row) => row.at.occurrence);
      // Source written in the row's own object, such as an inline component.
      const own = facts.rows.filter((fact) => {
        if (fact.coverage.path !== path) return false;
        const at = sourceRowOccurrenceV1(fact.row);
        return within(route.at.occurrence, at) && !nested.some((low) => within(low, at));
      });
      include(own);
      scan(path, route.at.occurrence, nested, innermost(own, route.address));
    }
    while (queue.length > 0) {
      const unit = queue.shift()!;
      load(unit.coverage.path);
      const members = [unit, ...descendants(unit)];
      include(members);
      scan(
        unit.coverage.path,
        sourceRowOccurrenceV1(unit.row),
        [],
        innermost(members, unit.address),
      );
    }
    return { rows, routes, elements, edges: [...edges.values()] };
  };

  const pages = () => pageChains(facts.routes, facts.routeGaps);
  /** The project component a route row's `component` names. */
  const component = (row: SourceRouteFactV1): SourceStructuralFactV1 | undefined => {
    const found =
      row.componentName === null ? undefined : resolve(row.coverage.path, row.componentName);
    return found?.kind === "declaration" &&
      found.fact.row.kind === "declaration" &&
      found.fact.row.nfKind === "ComponentDecl"
      ? found.fact
      : undefined;
  };

  /** Literal `items` of one `AppNav` element: each item's string `href` and string `label`, or undefined when unreadable. */
  const navItems = (
    element: SourceStructuralFactV1,
  ): readonly { readonly href: string; readonly label?: string }[] | undefined => {
    const node = nodeAtPath(nfAt(element.coverage.path), sourceRowOccurrenceV1(element.row));
    if (node === undefined || !Element.is(node)) return undefined;
    const attrs: readonly NormNode[] = Element.attrs(node);
    if (attrs.some((attr) => SpreadAttr.is(attr))) return undefined;
    const items = attrs.find((attr) => Attr.is(attr) && Attr.name(attr) === "items");
    const array: NormNode | undefined =
      items === undefined ? undefined : Attr.value(items as never);
    if (array === undefined || !ArrayLit.is(array)) return undefined;
    const rows: { href: string; label?: string }[] = [];
    for (const item of ArrayLit.elements(array) as readonly NormNode[]) {
      if (!ObjectLit.is(item)) return undefined;
      const text = (name: string) => {
        const property = (ObjectLit.properties(item) as readonly NormNode[]).find(
          (prop) => Prop.is(prop) && Prop.key(prop) === name,
        );
        const value: NormNode | undefined =
          property === undefined ? undefined : Prop.value(property as never);
        return value !== undefined && StrLit.is(value) ? StrLit.value(value) : undefined;
      };
      const href = text("href");
      if (href === undefined) return undefined;
      const label = text("label");
      rows.push(label === undefined ? { href } : { href, label });
    }
    return rows;
  };
  /**
   * `AppNav` uses from `karst/catalog` where `nfRouteNavItemsV1` looks for a row's menu: the
   * row's component and the module-scope components of the same module it renders directly.
   */
  const navs = (row: SourceRouteFactV1): readonly SourceStructuralFactV1[] => {
    const layout = component(row);
    if (layout === undefined) return [];
    const elements = (fact: SourceStructuralFactV1) =>
      descendants(fact).filter((member) => member.row.kind === "element");
    const own = elements(layout);
    const direct = new Set<SourceStructuralFactV1>([layout]);
    for (const element of own) {
      const found = tag(element);
      if (
        found.kind === "declaration" &&
        found.fact.coverage.path === layout.coverage.path &&
        found.fact.row.kind === "declaration" &&
        found.fact.row.nfKind === "ComponentDecl"
      )
        direct.add(found.fact);
    }
    return [...direct].flatMap(elements).filter((element) => {
      const found = tag(element);
      return (
        found.kind === "package" &&
        found.specifier === "karst/catalog" &&
        found.imported === "AppNav"
      );
    });
  };

  return { close, pages, component, navItems, navs };
}

/**
 * The project's pages, in table order, with their menu labels and components, and the table
 * source the facts could not read. No pages when the facts hold no Router table (a
 * program's facts, or a project without routes).
 */
export function routePagesV1(facts: SourceFactsV1): RoutePageTableV1 {
  const graph = pageGraph(facts);
  const pages = graph.pages().map(({ chain }) => {
    const leaf = chain.at(-1)!;
    // The nearest menu decides, as `route.create` links a page into it (nfRouteOfComponentV1).
    let label: string | undefined;
    for (const ancestor of chain.slice(0, -1).reverse()) {
      const navs = graph.navs(ancestor);
      if (navs.length === 0) continue;
      const items = navs.length === 1 ? graph.navItems(navs[0]!) : undefined;
      const match = (href: string) => routeMatchPathV1(routeFullPathV1("", href));
      const listed =
        items?.filter((item) => match(item.href) === match(leaf.address.fullPath)) ?? [];
      if (listed.length === 1) label = listed[0]!.label;
      break;
    }
    const declaration = graph.component(leaf);
    const found =
      declaration === undefined
        ? undefined
        : facts.components.find((row) => row.declaration === declaration);
    return freeze({
      route: leaf.address,
      chain: freeze(chain),
      fullPath: leaf.address.fullPath,
      ...(label === undefined ? {} : { label }),
      ...(found === undefined
        ? {}
        : {
            component: freeze({ kind: "component" as const, path: found.path, name: found.name }),
          }),
    });
  });
  return freeze({ pages: freeze(pages), routes: facts.routes, gaps: facts.routeGaps });
}

/**
 * The source a page renders, whether or not it is loaded: its chain's route candidates (layouts
 * included) and the candidates its static closure reaches, with the edges the closure could not
 * follow. `complete` is false when any edge is unresolved. The page is read again from `facts` by
 * its route, so its chain, label and component are these facts'; a route these facts do not hold
 * at the same source throws.
 */
export function routePageSourceV1(facts: SourceFactsV1, page: RoutePageV1): RoutePageSourceV1 {
  const current = routePagesV1(facts).pages.find(
    (row) => routeKey(row.route) === routeKey(page.route),
  );
  if (
    current === undefined ||
    current.route.sourceHash !== page.route.sourceHash ||
    current.fullPath !== page.fullPath
  ) {
    throw new TypeError("the page was not read from these source facts");
  }
  const closure = pageGraph(facts).close(current.chain);
  const candidates = sourceCandidatesV1(facts).filter((candidate) =>
    candidate.kind === "route"
      ? closure.routes.has(routeKey(candidate.ref))
      : "rosterId" in candidate.address &&
        closure.rows.has(authoredSiteRefKey(candidate.address.ref)),
  );
  const roster = facts.roster;
  const basis: RoutePageBasisV1 =
    roster.revision === 1
      ? freeze({ kind: "project", rosterId: roster.rosterId, head: roster.head })
      : freeze({
          kind: "program",
          rosterId: roster.rosterId,
          programId: roster.basis.programId,
          revisionId: roster.basis.revisionId,
          sourceId: roster.basis.sourceId,
        });
  return freeze({
    basis,
    page: current,
    candidates: freeze(candidates),
    unresolved: freeze(closure.edges),
    complete: closure.edges.length === 0,
  });
}

// Router 2.0.0 matching, mirrored (solid-router src/utils.ts `normalizePath`, `joinPaths`,
// `expandOptionals`, `createMatcher`, `decodeParam`, `scoreRoute`; src/routing.ts `createRoutes`,
// `createBranches`, `getRouteMatches`). `matchFilters` are not run: a matched chain holding one is `incomplete`.
const MOCK_BASE = "http://sr";
const normalizePath = (path: string): string => {
  const value = path.replace(/^\/+|(\/)\/+$/g, "$1");
  return value ? (/^[?#]/.test(value) ? value : `/${value}`) : "";
};
const joinPaths = (from: string, to: string): string =>
  normalizePath(from).replace(/\/*(\*.*)?$/g, "") + normalizePath(to);
const encodeSegment = (segment: string): string =>
  encodeURIComponent(segment).replace(/%(2B|40|3A|24|26|2C|3B|3D)/g, (match) =>
    decodeURIComponent(match),
  );
function expandOptionals(pattern: string): string[] {
  let match = /(\/?:[^/]+)\?/.exec(pattern);
  if (match === null) return [pattern];
  let prefix = pattern.slice(0, match.index);
  let suffix = pattern.slice(match.index + match[0].length);
  const prefixes = [prefix, (prefix += match[1])];
  while ((match = /^(\/:[^/]+)\?/.exec(suffix)) !== null) {
    prefixes.push((prefix += match[1]));
    suffix = suffix.slice(match[0].length);
  }
  return expandOptionals(suffix).flatMap((expansion) => prefixes.map((base) => base + expansion));
}
// Params are decoded per segment after matching: `%2F` stays inside its segment, a malformed escape stays raw.
const decodeParam = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};
function routerMatch(
  pattern: string,
  partial: boolean,
  location: string,
): Record<string, string> | null {
  const [head, splat] = pattern.split("/*", 2) as [string, string | undefined];
  const segments = head.split("/").filter(Boolean);
  const located = location.split("/");
  if (located[0] === "") located.shift();
  if (located.length > 0 && located.at(-1) === "") located.pop();
  if (located.includes("")) return null;
  const extra = located.length - segments.length;
  if (extra < 0 || (extra > 0 && splat === undefined && !partial)) return null;
  const params: Record<string, string> = {};
  for (const [index, segment] of segments.entries()) {
    if (segment.startsWith(":")) params[segment.slice(1)] = decodeParam(located[index]!);
    else if (located[index]!.toLowerCase() !== segment.toLowerCase()) return null;
  }
  if (splat) params[splat] = extra > 0 ? located.slice(-extra).map(decodeParam).join("/") : "";
  return params;
}
const scoreRoute = (pattern: string): number => {
  const [head, splat] = pattern.split("/*", 2) as [string, string | undefined];
  const segments = head.split("/").filter(Boolean);
  return segments.reduce(
    (score, segment) => score + (segment.startsWith(":") ? 2 : 3),
    segments.length - (splat === undefined ? 0 : 1),
  );
};

interface MatchNode {
  readonly row: SourceRouteFactV1;
  readonly children: MatchNode[];
  readonly stacks: (readonly MatchLevel[])[];
}
interface MatchLevel {
  readonly pattern: string;
  readonly partial: boolean;
  readonly row: SourceRouteFactV1;
}
interface MatchTree {
  readonly nodes: ReadonlyMap<string, MatchNode>;
  /** Page branches, best score first. */
  readonly branches: readonly {
    readonly levels: readonly MatchLevel[];
    readonly page: RoutePageV1;
    readonly score: number;
  }[];
}
/** Each table's route tree and branches, built once on its first match. */
const MATCH_TREES = new WeakMap<RoutePageTableV1, MatchTree>();

/** The route tree of `table`, from its rows in table order, and its page branches. */
function matchTree(table: RoutePageTableV1): MatchTree {
  const known = MATCH_TREES.get(table);
  if (known !== undefined) return known;
  type Node = MatchNode;
  type Level = MatchLevel;
  const nodes = new Map<string, Node>();
  const roots: Node[] = [];
  for (const row of table.routes) {
    const node: Node = { row, children: [], stacks: [] };
    nodes.set(routeKey(row.address), node);
    const parent = nodes.get(candidateParentKey(row));
    (parent !== undefined && (row.parent !== undefined || row.address.occurrence.length > 1)
      ? parent.children
      : roots
    ).push(node);
  }
  const pages = new Map(table.pages.map((page) => [routeKey(page.route), page]));
  const branches: {
    readonly levels: readonly Level[];
    readonly page: RoutePageV1;
    readonly score: number;
  }[] = [];
  const build = (siblings: readonly Node[], base: string, stack: readonly Level[]): void => {
    for (const node of siblings) {
      const page = pages.get(routeKey(node.row.address));
      for (const expanded of expandOptionals(node.row.routePath)) {
        const path = joinPaths(base, expanded);
        const pattern = (page !== undefined ? path : path.split("/*", 1)[0]!)
          .split("/")
          .map((segment) => (/^[:*]/.test(segment) ? segment : encodeSegment(segment)))
          .join("/");
        const levels = [...stack, { pattern, partial: page === undefined, row: node.row }];
        node.stacks.push(levels.map((level) => ({ ...level, partial: true })));
        if (page !== undefined)
          branches.push({ levels, page, score: scoreRoute(pattern) * 10000 - branches.length });
        else build(node.children, pattern, levels);
      }
    }
  };
  build(roots, "", []);
  const tree: MatchTree = {
    nodes,
    branches: branches.sort((left, right) => right.score - left.score),
  };
  MATCH_TREES.set(table, tree);
  return tree;
}

/**
 * Each page branch's full pattern as matching reads it, with its page: layouts joined, optionals
 * expanded, literal segments encoded, a catch-all as `/*name`. A path a page serves matches its
 * pattern.
 */
export function routePagePatternsV1(
  table: RoutePageTableV1,
): readonly { readonly pattern: string; readonly page: RoutePageV1 }[] {
  return matchTree(table).branches.map((branch) => ({
    pattern: branch.levels.at(-1)!.pattern,
    page: branch.page,
  }));
}

/**
 * The page Router renders for `url` (a path, or an absolute URL whose path is used), with its
 * params; `incomplete` when the table's gaps or `matchFilters` leave the answer open.
 */
export function matchRoutePageV1(table: RoutePageTableV1, url: string): RoutePageMatchV1 {
  type Level = MatchLevel;
  const { nodes, branches } = matchTree(table);
  const parsed = new URL(url, MOCK_BASE);
  const matches = (levels: readonly Level[], params: Record<string, string>): boolean =>
    levels.every((level) => {
      const matched = routerMatch(level.pattern, level.partial, parsed.pathname);
      return matched !== null && Object.assign(params, matched);
    });
  let chosen:
    | {
        readonly page: RoutePageV1;
        readonly params: Record<string, string>;
        readonly levels: readonly Level[];
      }
    | undefined;
  for (const branch of branches) {
    const params: Record<string, string> = {};
    if (matches(branch.levels, params)) {
      chosen = { page: branch.page, params, levels: branch.levels };
      break;
    }
  }
  // A gap may hold a route under any URL its parent row matches; at the top level, under any URL.
  const open = table.gaps.filter(
    (gap) =>
      gap.parent === null ||
      (nodes.get(routeKey(gap.parent))?.stacks ?? []).some((stack) => matches(stack, {})),
  );
  const filtered =
    chosen?.levels.flatMap((level) =>
      level.row.matchFilters === true ? [level.row.address] : [],
    ) ?? [];
  if (open.length > 0 || filtered.length > 0) {
    return freeze({
      kind: "incomplete",
      pathname: parsed.pathname,
      ...(chosen === undefined ? {} : { page: chosen.page }),
      gaps: freeze(open),
      filtered: freeze([...new Set(filtered)]),
    });
  }
  if (chosen === undefined) return freeze({ kind: "unmatched", pathname: parsed.pathname });
  const search: Record<string, string | string[]> = {};
  parsed.searchParams.forEach((value, key) => {
    const held = search[key];
    search[key] =
      held === undefined ? value : Array.isArray(held) ? [...held, value] : [held, value];
  });
  return freeze({
    kind: "matched",
    page: chosen.page,
    params: freeze(chosen.params),
    search: freeze(search),
  });
}
