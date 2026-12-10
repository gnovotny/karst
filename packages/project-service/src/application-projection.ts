/**
 * The application projection's derivation: every node, edge and `incomplete` reason of one basis, with each node's detail
 * material, from that basis's source facts, accepted NF, collections and catalog listings as plain
 * data. Equal inputs give equal output. `application-projection-read.ts` fits the overview, pages lists and caches by basis.
 *
 * Edges come only from resolved bindings and the constructs named below: roster component
 * heads, the declaration reference graph, `resolveValueV1` over `karst/db` and `karst/catalog`
 * exports, the `createRouter` Router and intrinsic `<a href>`. Nothing is inferred from names. What
 * the projection cannot follow marks its node `incomplete`.
 */
import type { AuthoredSiteAddress } from "@karst/atlas";
import { authoredSiteRefKey, SOLID_CONTROL_SPECIFIERS } from "@karst/atlas";
import {
  NativeRouterTreeError,
  nativeRecordRoutesOfProjectV1,
} from "@karst/authoring/native-router-tree";
import { compareUtf8 } from "@karst/authoring-surface/authoring-results-v2";
import {
  APPLICATION_EDGE_KINDS_V1,
  APPLICATION_NODE_KINDS_V1,
  applicationModuleStemV1,
  formatApplicationNodeIdV1,
  type ApplicationCodeDeclarationV1,
  type ApplicationCollectionFieldV1,
  type ApplicationEdgeV1,
  type ApplicationElementSiteV1,
  type ApplicationGeneratedByV1,
  type ApplicationIncompleteReasonV1,
  type ApplicationLocalSiteV1,
  type ApplicationNodeIdV1,
  type ApplicationNodeKindV1,
  type ApplicationPlainEdgeV1,
  type ApplicationRowV1,
  type ApplicationValueSiteV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  sourceSignatureForRowV1,
  type SourceFactsV1,
  type SourceRouteRefV1,
  type SourceSignatureFactV1,
  type SourceStructuralFactV1,
  type SourceStructuralRowV1,
} from "@karst/authoring-surface/source-facts";
import {
  bindingPathV1,
  collectionFieldMembersV1,
  instanceMetadataV1,
  isProjectSpecifier,
  resolveSpecifier,
  instanceRecordFromNodeV1,
  isNativeIntrinsicTagName,
  isThisParam,
  classifyInitializer,
  moduleBindingsV1,
  moduleStatements,
  nodeAtPath,
  relationshipOptionsReadsV1,
  resolutionCacheV1,
  resolveBindingV1,
  resolveValueV1,
  scopeChainAtV1,
  walkBindingsV1,
  type BindingV1,
  type NormNode,
  type ResolutionProjectV1,
  type ResolvedValueV1,
  type RoutingConfigurationV1,
  type ScopeChainV1,
} from "@karst/nf-core";
import {
  ArrayLit,
  Arrow,
  AsExpr,
  Attr,
  Binary,
  Block,
  Call,
  ChainCall,
  Cond,
  DynamicImport,
  Element,
  ExprStmt,
  Fragment,
  FunctionExpr,
  Ident,
  Index,
  Instance,
  InstanceMember,
  Logical,
  Member,
  MethodProp,
  NonNull,
  ObjectLit,
  OptionalChain,
  Param,
  Prop,
  PropRead,
  Return,
  SpreadAttr,
  StrLit,
  TemplateLit,
  Unary,
  VarDecl,
} from "@karst/nf-core/nodes";
import { areaBlocksOfV1, projectExportRowsV1, type NormProject } from "@karst/nf-transform";
import { isCompiledCallableServerRoot, nfDeclarationGraphCold } from "@karst/nf-interpreter";
import { deriveApplicationAreasV1, type ApplicationAreaStateV1 } from "./application-areas.js";
import type {
  ApplicationProjectionCatalogV1,
  ApplicationProjectionCollectionV1,
} from "./application-projection-inputs.js";
import {
  applicationRosterRowHandleV1,
  isApplicationLocalRowV1,
} from "./application-projection-sites.js";
import { sourceValueLiteralsV1 } from "./source-element-edit.js";

export interface ApplicationProjectionDerivationInputV1 {
  /** Source facts of the basis (`targetSourceFactsV1(inputs.snapshot)`). */
  readonly facts: SourceFactsV1;
  /** The accepted NF of the same basis, in gate order. */
  readonly norm: NormProject;
  readonly collections: readonly ApplicationProjectionCollectionV1[];
  /** Absent without catalog templates: no `generated-by`, no assemblies. */
  readonly catalog?: ApplicationProjectionCatalogV1;
  /** The accepted admission configuration's `routing`; record and list routes are read under it. */
  readonly routing?: RoutingConfigurationV1;
}

/** Descriptor member values canonical `collection()` source leaves out (`canonicalizeCollectionDeclaration`). */
const IMPLIED_MEMBERS: Readonly<Record<string, boolean>> = {
  required: false,
  unique: false,
  hasMany: true,
};

/**
 * A JSX element a declaration node holds, as the read serves it but for `line`: the read finds the
 * line from the element's NF occurrence when it serves the element, so the derivation counts no
 * lines.
 */
export type ApplicationElementMaterialV1 = Omit<ApplicationElementSiteV1, "line"> & {
  readonly occurrencePath: SourceStructuralRowV1["occurrencePath"];
};

/** What a node's detail serves besides its edges. */
interface ApplicationNodeMaterialV1 {
  readonly row: ApplicationRowV1;
  /** A declaration node's roster declaration rows (its instance members' included), or a route's address. */
  readonly sites: readonly (AuthoredSiteAddress | SourceRouteRefV1)[];
  /** A declaration node's JSX elements and values, its instance members' included, in source order. */
  readonly elements?: readonly ApplicationElementMaterialV1[];
  readonly values?: readonly ApplicationValueSiteV1[];
  /** A declaration node's component-local declarations, in source order. */
  readonly locals?: readonly ApplicationLocalSiteV1[];
  readonly signature?: SourceSignatureFactV1;
  /** The leading JSDoc without `@template-instance*`, `@assembly`, `@area`, `@area-record` and `@internal` tags. */
  readonly doc?: string;
  readonly fields?: readonly ApplicationCollectionFieldV1[];
  readonly generatedBy?: ApplicationGeneratedByV1;
}

export interface ApplicationProjectionV1 {
  /** The application's own reasons: `route-gap` at the top level, and `dynamic-import` in a module statement that declares no node. */
  readonly incomplete?: readonly ApplicationIncompleteReasonV1[];
  /** Every node, by kind (contract order) then id. Instance members are not nodes. */
  readonly rows: readonly ApplicationRowV1[];
  /** Every edge once, by kind (contract order), then `from`, then `to`, then a `relates` edge's name. */
  readonly edges: readonly ApplicationEdgeV1[];
  /** Each module's path by its stem, the module part of its declarations' ids. */
  readonly modules: ReadonlyMap<string, string>;
  /** Each node's detail material, by node id. */
  readonly details: Readonly<Record<string, ApplicationNodeMaterialV1>>;
  /** Instance members by their own declaration id: the root node whose detail serves them. */
  readonly members: Readonly<
    Record<string, { readonly root: ApplicationNodeIdV1; readonly member: string }>
  >;
  /** Areas beyond rows and edges: diagnostics, records, tag sites and each node's rule. Not served as is. */
  readonly areas: ApplicationAreaStateV1;
}

const DATA_OPERATION_NF_KINDS: ReadonlySet<string> = new Set([
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
  "CoreActionDecl",
  "InlineServerCallableDecl",
]);
/** Solid controls (`SOLID_CONTROL_SPECIFIERS`) a `createRouter` render-prop child may wrap its layout in. */
const RENDER_WRAPPERS: ReadonlySet<string> = new Set(["Suspense", "ErrorBoundary", "Show"]);
const IMPORT_NF_KINDS: ReadonlySet<string> = new Set(["ImportDecl", "NamespaceImportDecl"]);
const DB_READS: ReadonlySet<string> = new Set([
  "find",
  "findById",
  "findOne",
  "count",
  "aggregate",
  "distinct",
]);
const DB_WRITES: ReadonlySet<string> = new Set([
  "create",
  "createMany",
  "update",
  "remove",
  "updateMany",
  "removeMany",
]);
const KIND_ORDER = new Map<string, number>(
  APPLICATION_NODE_KINDS_V1.map((kind, index) => [kind, index]),
);
const EDGE_ORDER = new Map<string, number>(
  APPLICATION_EDGE_KINDS_V1.map((kind, index) => [kind, index]),
);

const isPackageExport = (value: ResolvedValueV1, pkg: string, name: string): boolean =>
  value.kind === "package-export" && value.package === pkg && value.export === name;

/**
 * The leading JSDoc's prose without catalog marker and area tags; undefined when nothing else
 * remains. A marker or `@area-record` runs to the next tag; `@area` and `@internal` take only their
 * own line, so prose after them stays.
 */
function docText(comment: string): string | undefined {
  const lines = comment
    .replace(/^\/\*\*/u, "")
    .replace(/\*\/$/u, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*? ?/u, ""));
  const kept: string[] = [];
  let dropping = false;
  for (const line of lines) {
    const tag = /^\s*@([A-Za-z-]+)/u.exec(line)?.[1];
    if (tag !== undefined)
      dropping = tag === "assembly" || tag === "area-record" || tag.startsWith("template-instance");
    if (tag === "area" || tag === "internal") continue;
    if (!dropping) kept.push(line.trimEnd());
  }
  const text = kept.join("\n").trim();
  return text === "" ? undefined : text;
}

/** Whether `href`'s path matches route `pattern` as Router does: static segments case-insensitively, `:p`, `:p?` and `*rest`. */
function hrefMatches(pattern: readonly string[], href: readonly string[]): boolean {
  if (pattern.length === 0) return href.length === 0;
  const [head, ...rest] = pattern;
  if (head!.startsWith("*")) return true;
  if (head!.startsWith(":") && head!.endsWith("?"))
    return hrefMatches(rest, href) || (href.length > 0 && hrefMatches(rest, href.slice(1)));
  if (href.length === 0) return false;
  return (
    (head!.startsWith(":") || head!.toLowerCase() === href[0]!.toLowerCase()) &&
    hrefMatches(rest, href.slice(1))
  );
}
/** As in JavaScript, the last member of a key is the effective one. */
function lastIndex<T>(list: readonly T[], predicate: (item: T) => boolean): number {
  for (let index = list.length - 1; index >= 0; index -= 1)
    if (predicate(list[index]!)) return index;
  return -1;
}
const segmentsOf = (path: string): string[] =>
  path.split("/").filter((segment) => segment.length > 0);

interface DeclarationRow {
  readonly path: string;
  readonly index: number;
  readonly name: string;
  readonly fact: SourceStructuralFactV1;
  readonly nfKind: string;
}

/** What a `code` declaration declares, by its NF kind and, for a variable, its initializer. */
function codeDeclarationOf(
  nfKind: string,
  statement: NormNode | undefined,
): ApplicationCodeDeclarationV1 {
  switch (nfKind) {
    case "TypeAliasDecl":
    case "InterfaceDecl":
      return "type";
    case "FuncDecl":
      return "function";
    case "ClassDecl":
      return "class";
    default:
      return statement !== undefined &&
        VarDecl.is(statement) &&
        classifyInitializer(VarDecl.init(statement)) === "function"
        ? "function"
        : "value";
  }
}

interface HrefCall {
  readonly path: string;
  readonly occurrence: readonly number[];
  readonly node: Parameters<typeof Call.argCount>[0];
  readonly list: boolean;
}

interface RouteRow {
  readonly id: ApplicationNodeIdV1;
  readonly ref: SourceRouteRefV1;
  readonly layout: boolean;
}

export function deriveApplicationProjectionV1(
  input: ApplicationProjectionDerivationInputV1,
): ApplicationProjectionV1 {
  const { facts, norm, catalog } = input;
  const nf = new Map<string, NormNode>(norm.files.map((file) => [file.path, file.nf]));
  // Declaration ids name modules by stem; the save gate refuses `.ts` / `.tsx` twins (KST_MODULE_PATH_INVALID), so stems are unique.
  const modules = new Map<string, string>();
  for (const file of norm.files) {
    const stem = applicationModuleStemV1(file.path);
    if (stem === undefined)
      throw new TypeError(`application projection: module ${file.path} has no stem`);
    const other = modules.get(stem);
    if (other !== undefined)
      throw new TypeError(
        `application projection: modules ${other} and ${file.path} share the stem ${stem}`,
      );
    modules.set(stem, file.path);
  }
  const declId = (path: string, name: string) =>
    formatApplicationNodeIdV1({ form: "decl", stem: applicationModuleStemV1(path)!, name });
  const project: ResolutionProjectV1<NormNode> = { moduleAt: (path) => nf.get(path) };
  const cache = resolutionCacheV1();
  const statementAt = (path: string, index: number): NormNode | undefined => {
    const module = nf.get(path);
    return module === undefined ? undefined : moduleStatements(module)[index];
  };

  // --- Declarations: module-level roster declaration rows, imports excluded. -----------------------------------
  const declarations: DeclarationRow[] = [];
  const statementIds = new Map<string, ApplicationNodeIdV1[]>();
  const idByName = new Map<string, ApplicationNodeIdV1>();
  const collectionByName = new Map(
    input.collections.map((collection) => [collection.name, collection]),
  );
  const collectionAt = new Map(
    input.collections.map((collection) => [
      `${collection.declaration.path}\0${collection.declaration.index}`,
      collection,
    ]),
  );
  const statementKey = (path: string, index: number) => `${path}\0${index}`;
  for (const fact of facts.rows) {
    const row = fact.row;
    if (
      row.kind !== "declaration" ||
      IMPORT_NF_KINDS.has(row.nfKind) ||
      row.declarations.some((ref) => ref.scope !== "module")
    )
      continue;
    const step = row.occurrencePath[0];
    if (step === undefined || row.occurrencePath.length !== 1) continue;
    const path = fact.coverage.path;
    const collection = collectionAt.get(statementKey(path, step.index));
    for (const ref of row.declarations) {
      const id =
        collection === undefined
          ? declId(path, ref.localName)
          : formatApplicationNodeIdV1({ form: "collection", name: collection.name });
      idByName.set(`${path}#${ref.localName}`, id);
      const ids = statementIds.get(statementKey(path, step.index)) ?? [];
      if (!ids.includes(id)) ids.push(id);
      statementIds.set(statementKey(path, step.index), ids);
      if (collection === undefined)
        declarations.push({
          path,
          index: step.index,
          name: ref.localName,
          fact,
          nfKind: row.nfKind,
        });
    }
  }
  const idsAt = (path: string, index: number): readonly ApplicationNodeIdV1[] =>
    statementIds.get(statementKey(path, index)) ?? [];
  /** The declaration node a resolved value names: a module statement, or the initializer of a module `const`. */
  const nodeOfValue = (value: ResolvedValueV1<NormNode>): ApplicationNodeIdV1 | undefined => {
    if (value.kind !== "node") return undefined;
    const [index, slot, ...rest] = value.occurrence;
    if (index === undefined || rest.length > 0) return undefined;
    if (
      slot !== undefined &&
      (slot !== VarDecl.slots.init || !VarDecl.is(statementAt(value.path, index)!))
    )
      return undefined;
    const ids = idsAt(value.path, index);
    return ids.length === 1 ? ids[0] : undefined;
  };

  // --- Accumulators, keyed by the ids before instance members fold into their roots. ----------------------------
  const reasons = new Map<ApplicationNodeIdV1, Set<ApplicationIncompleteReasonV1>>();
  const appReasons = new Set<ApplicationIncompleteReasonV1>();
  const mark = (ids: readonly ApplicationNodeIdV1[], reason: ApplicationIncompleteReasonV1) => {
    for (const id of ids) reasons.set(id, (reasons.get(id) ?? new Set()).add(reason));
  };
  /** Edges whose kind is final, and declaration references whose kind (`invokes` or `uses`) waits for folding. */
  const edges: ApplicationEdgeV1[] = [];
  const references: { from: ApplicationNodeIdV1; to: ApplicationNodeIdV1 }[] = [];
  const edge = (
    kind: ApplicationPlainEdgeV1["kind"],
    from: readonly ApplicationNodeIdV1[],
    to: ApplicationNodeIdV1,
  ) => {
    for (const source of from) edges.push({ kind, from: source, to });
  };
  const shells = new Set<ApplicationNodeIdV1>();
  /** The declarations rendering a `createRouter` Router, by the Router's module. */
  const routerHosts = new Map<string, ApplicationNodeIdV1[]>();

  // --- Routes. --------------------------------------------------------------------------------------------------
  const refKey = (ref: SourceRouteRefV1) =>
    `${ref.path}\0${ref.fullPath}\0${ref.occurrence.join(".")}`;
  const layoutKeys = new Set<string>();
  for (const route of facts.routes)
    if (route.parent !== undefined) layoutKeys.add(refKey(route.parent));
  for (const gap of facts.routeGaps) if (gap.parent !== null) layoutKeys.add(refKey(gap.parent));
  const layoutRefs = new Map<string, SourceRouteRefV1>();
  for (const route of facts.routes)
    if (layoutKeys.has(refKey(route.address))) layoutRefs.set(refKey(route.address), route.address);
  const sharedPaths = new Map<string, number>();
  for (const ref of layoutRefs.values())
    sharedPaths.set(ref.fullPath, (sharedPaths.get(ref.fullPath) ?? 0) + 1);
  // A file layout's group is the innermost group segment of its file path: its own file name, else its nearest directory.
  const filePages = input.routing?.pages === "files";
  const fileGroupOf = (
    ref: SourceRouteRefV1,
  ): { readonly group: string; readonly own: boolean } | undefined => {
    const directory = `${input.routing!.directory}/`;
    const segments = (ref.path.startsWith(directory) ? ref.path.slice(directory.length) : ref.path)
      .replace(/\.[cm]?[jt]sx?$/u, "")
      .split("/");
    for (let index = segments.length - 1; index >= 0; index -= 1) {
      const group = /^\(([A-Za-z0-9][A-Za-z0-9\-_]*)\)$/u.exec(segments[index]!)?.[1];
      if (group !== undefined) return { group, own: index === segments.length - 1 };
    }
    return undefined;
  };
  // A layout carries its group (file pages) or its occurrence (Router tables) only beside another layout at its full path;
  // a group file always carries its own group, so adding a sibling layout renames nothing.
  const layoutIdOf = (ref: SourceRouteRefV1): ApplicationNodeIdV1 => {
    const shared = sharedPaths.get(ref.fullPath)! > 1;
    if (!filePages)
      return formatApplicationNodeIdV1(
        shared
          ? { form: "layout", fullPath: ref.fullPath, occurrence: ref.occurrence }
          : { form: "layout", fullPath: ref.fullPath },
      );
    const group = fileGroupOf(ref);
    return formatApplicationNodeIdV1(
      group !== undefined && (group.own || shared)
        ? { form: "layout", fullPath: ref.fullPath, group: group.group }
        : { form: "layout", fullPath: ref.fullPath },
    );
  };
  const routeIdOf = new Map<string, ApplicationNodeIdV1>();
  const layoutsById = new Map<ApplicationNodeIdV1, SourceRouteRefV1[]>();
  for (const [key, ref] of layoutRefs) {
    const id = layoutIdOf(ref);
    routeIdOf.set(key, id);
    layoutsById.set(id, [...(layoutsById.get(id) ?? []), ref]);
  }
  // Distinct file layouts that still share an id (one group at one full path) take their ordinal in file-path order.
  for (const refs of layoutsById.values()) {
    if (refs.length < 2) continue;
    [...refs]
      .sort((left, right) => compareUtf8(left.path, right.path))
      .forEach((ref, ordinal) =>
        routeIdOf.set(
          refKey(ref),
          formatApplicationNodeIdV1({
            form: "layout",
            fullPath: ref.fullPath,
            occurrence: [ordinal],
          }),
        ),
      );
  }
  for (const route of facts.routes) {
    if (!layoutKeys.has(refKey(route.address)))
      routeIdOf.set(
        refKey(route.address),
        formatApplicationNodeIdV1({ form: "route", fullPath: route.address.fullPath }),
      );
  }
  const routes = new Map<ApplicationNodeIdV1, RouteRow>();
  for (const route of facts.routes) {
    const id = routeIdOf.get(refKey(route.address))!;
    const parent = route.parent;
    // Two page rows at one full path (a Router table may list one twice) are one route node.
    if (!routes.has(id))
      routes.set(id, { id, ref: route.address, layout: layoutKeys.has(refKey(route.address)) });
    if (parent !== undefined) edge("contains", [routeIdOf.get(refKey(parent))!], id);
    // `renders`: the component identifier as written, resolved through its module's bindings and imports.
    if (route.componentName === null) {
      mark([id], "dynamic-component");
      continue;
    }
    const module = nf.get(route.coverage.path);
    const binding =
      module === undefined ? undefined : moduleBindingsV1(module).get(route.componentName);
    if (binding === undefined) {
      mark([id], "unresolved-binding");
      continue;
    }
    const value = resolveBindingV1(project, route.coverage.path, binding, { cache }).value;
    const target = nodeOfValue(value);
    if (target !== undefined) edge("renders", [id], target);
    else if (value.kind === "unresolved") mark([id], "unresolved-binding");
    else if (value.kind !== "package-export") mark([id], "dynamic-component");
  }
  for (const gap of facts.routeGaps) {
    if (gap.parent === null) appReasons.add("route-gap");
    else mark([routeIdOf.get(refKey(gap.parent))!], "route-gap");
  }
  const pageNodes = [...routes.values()].filter((route) => !route.layout);
  const routeTargets = (fullPath: string): readonly ApplicationNodeIdV1[] => {
    const pages = pageNodes
      .filter((route) => route.ref.fullPath === fullPath)
      .map((route) => route.id);
    return pages.length > 0
      ? pages
      : [...routes.values()]
          .filter((route) => route.ref.fullPath === fullPath)
          .map((route) => route.id);
  };
  /** The page a literal href reaches; the most static segments win, as Router ranks routes. */
  const routeOfHref = (href: string): ApplicationNodeIdV1 | undefined => {
    if (!href.startsWith("/") || href.startsWith("//")) return undefined;
    const segments = segmentsOf(href.replace(/[?#].*$/u, ""));
    let best: { id: ApplicationNodeIdV1; score: number } | undefined;
    for (const route of pageNodes) {
      const pattern = segmentsOf(route.ref.fullPath);
      if (!hrefMatches(pattern, segments)) continue;
      const score = pattern.filter((segment) => !/^[:*]/u.test(segment)).length;
      if (
        best === undefined ||
        score > best.score ||
        (score === best.score && compareUtf8(route.id, best.id) < 0)
      )
        best = { id: route.id, score };
    }
    return best?.id;
  };
  // The record and list routes the running Router serves (`recordHref` reads them); undefined when its route tree does not read.
  let recordRoutes: ReturnType<typeof nativeRecordRoutesOfProjectV1> | null | undefined;
  const recordRoutesOf = () => {
    if (recordRoutes === undefined) {
      try {
        recordRoutes = nativeRecordRoutesOfProjectV1(norm, input.routing);
      } catch (error) {
        if (!(error instanceof NativeRouterTreeError)) throw error;
        recordRoutes = null;
      }
    }
    return recordRoutes ?? undefined;
  };

  // --- One pass per module over its NF. -------------------------------------------------------------------------
  const literalOf = (value: ResolvedValueV1<NormNode>): string | undefined => {
    if (value.kind !== "node") return undefined;
    if (StrLit.is(value.node)) return StrLit.value(value.node);
    return TemplateLit.is(value.node) && TemplateLit.substitutionCount(value.node) === 0
      ? TemplateLit.quasi(value.node, 0)
      : undefined;
  };
  const literalAt = (
    path: string,
    occurrence: readonly number[],
    chain?: ScopeChainV1,
  ): string | undefined =>
    literalOf(
      resolveValueV1(project, path, occurrence, {
        cache,
        ...(chain === undefined ? {} : { chain }),
      }).value,
    );
  /**
   * The value at `occurrence`, looking through type-only `as` and `!` wrappers (operand slot 0) as
   * the collection operation decoder does (`unwrapAsExpr`), so both read a call's options alike.
   */
  const unwrappedAt = (
    path: string,
    occurrence: readonly number[],
    chain?: ScopeChainV1,
  ): ResolvedValueV1<NormNode> => {
    let value = resolveValueV1(project, path, occurrence, {
      cache,
      ...(chain === undefined ? {} : { chain }),
    }).value;
    while (value.kind === "node" && (AsExpr.is(value.node) || NonNull.is(value.node))) {
      value = resolveValueV1(project, value.path, [...value.occurrence, 0], { cache }).value;
    }
    return value;
  };
  /** The `recordHref` / `listHref` call the expression at `occurrence` resolves to. */
  const hrefCallAt = (
    path: string,
    occurrence: readonly number[],
    chain?: ScopeChainV1,
  ): HrefCall | undefined => {
    const { value } = resolveValueV1(project, path, occurrence, {
      cache,
      ...(chain === undefined ? {} : { chain }),
    });
    if (value.kind !== "node" || !Call.is(value.node)) return undefined;
    const callee = resolveValueV1(project, value.path, [...value.occurrence, Call.slots.callee], {
      cache,
    }).value;
    return isPackageExport(callee, "karst/catalog", "recordHref") ||
      isPackageExport(callee, "karst/catalog", "listHref")
      ? {
          path: value.path,
          occurrence: value.occurrence,
          node: value.node,
          list: callee.kind === "package-export" && callee.export === "listHref",
        }
      : undefined;
  };
  /** The record or list routes a literal collection name reaches are `links-to` edges of `ids`. */
  const hrefCallLinks = (
    ids: readonly ApplicationNodeIdV1[],
    call: HrefCall,
    chain?: ScopeChainV1,
  ) => {
    const name =
      Call.argCount(call.node) === 0
        ? undefined
        : literalAt(call.path, [...call.occurrence, Call.argSlot(call.node, 0)], chain);
    const served = name === undefined ? undefined : recordRoutesOf();
    if (served === undefined) {
      mark(ids, "computed-href");
      return;
    }
    const targets = [
      ...new Set(
        ((call.list ? served.lists : served.records).get(name!) ?? []).flatMap(routeTargets),
      ),
    ];
    if (targets.length === 0) mark(ids, "no-record-route");
    for (const target of targets) edge("links-to", ids, target);
  };
  /** A literal href: `links-to` the page it reaches; one Router resolves against the current URL is computed. */
  const literalHrefLinks = (ids: readonly ApplicationNodeIdV1[], href: string) => {
    const target = routeOfHref(href);
    if (target !== undefined) edge("links-to", ids, target);
    else if (href !== "" && !/^(?:[/#?]|[A-Za-z][A-Za-z0-9+.-]*:)/u.test(href))
      mark(ids, "computed-href");
  };
  /**
   * Whether `binding` is a parameter, without a default, of the function written in the `fallback`
   * attribute of Solid's `Errored` (one without a `this` parameter): the error accessor, then
   * `reset`, which run no project code.
   */
  const erroredFallbackParameter = (path: string, binding: BindingV1): boolean => {
    if (binding.kind !== "parameter") return false;
    // The function is the attribute's value: its path ends `[...Element.attrPath, Attr.slots.value]`.
    const fn = binding.scope;
    const module = nf.get(path)!;
    const attr = nodeAtPath(module, fn.slice(0, -1));
    if (attr === undefined || !Attr.is(attr) || Attr.name(attr) !== "fallback") return false;
    const element = nodeAtPath(module, fn.slice(0, -3));
    const parameter = nodeAtPath(module, bindingPathV1(binding));
    // A `this` parameter moves the accessor off the first position: such a function is not read.
    const first = nodeAtPath(module, [...bindingPathV1(binding).slice(0, -1), 0]);
    if (
      element === undefined ||
      !Element.is(element) ||
      parameter === undefined ||
      !Param.is(parameter) ||
      Param.default(parameter) !== undefined ||
      first === undefined ||
      isThisParam(first)
    )
      return false;
    const head = scopeChainAtV1(
      module,
      fn.slice(0, -3),
      moduleBindingsV1(module),
      cache.scopes,
    ).lookup(Element.tag(element));
    if (head === undefined) return false;
    const tag = resolveBindingV1(project, path, head, { cache }).value;
    return (
      tag.kind === "package-export" &&
      SOLID_CONTROL_SPECIFIERS.has(tag.package) &&
      tag.export === "Errored"
    );
  };
  /**
   * Whether the value an `Errored` caught, the result of the call whose callee is at `callee`, goes
   * only where neither its declaration nor a receiver calls it: below members, `as`, `!`, `?.`, a
   * logical operand and a conditional branch, it is an argument, an operand, a statement, the value
   * of an attribute that is no `ref` or `on…` handler or, once a member is read from it, a JSX
   * child. A callee, a `const`, a chain that calls again and any other place are not.
   */
  const caughtStays = (path: string, callee: readonly number[]): boolean => {
    const module = nf.get(path)!;
    const calls = (chain: NormNode) =>
      OptionalChain.is(chain)
        ? OptionalChain.segments(chain).filter((segment) => ChainCall.is(segment)).length
        : 0;
    let at = callee.slice(0, -1);
    const call = nodeAtPath(module, at)!;
    if (calls(call) > 1) return false;
    // Whether the value reaching the parent is a member of the caught value, not the value itself.
    let member = OptionalChain.is(call) && OptionalChain.segments(call).length > 1;
    for (;;) {
      const slot = at.at(-1);
      at = at.slice(0, -1);
      const parent = nodeAtPath(module, at);
      if (parent === undefined) return false;
      if (OptionalChain.is(parent)) {
        if (calls(parent) > 0) return false;
        member = true;
      } else if (Member.is(parent) || (Index.is(parent) && slot === Index.slots.object))
        member = true;
      else if (
        !AsExpr.is(parent) &&
        !NonNull.is(parent) &&
        !Logical.is(parent) &&
        !(Cond.is(parent) && slot !== Cond.slots.test)
      ) {
        if (Call.is(parent)) return slot !== Call.slots.callee;
        if (Attr.is(parent)) return !/^(?:ref$|on)/u.test(Attr.name(parent));
        if (Element.is(parent) || Fragment.is(parent)) return member;
        return (
          ChainCall.is(parent) ||
          (Binary.is(parent) && Binary.op(parent) !== ",") ||
          Unary.is(parent) ||
          Index.is(parent) ||
          Cond.is(parent) ||
          TemplateLit.is(parent) ||
          ExprStmt.is(parent)
        );
      }
    }
  };
  /**
   * The reason a call through the expression at `occurrence` may hide an edge. Below members, `!`
   * and `as`, the expression's root is a component prop, a call, or a name. A prop, a parameter,
   * a `let` and a call whose callee is not a package export (a project function, `useContext`)
   * give values of unknown origin; a package export's result (`createSignal`, `createAsync`) does
   * not, nor does a parameter of an `Errored` fallback called by name (`erroredFallbackParameter`,
   * `caughtStays`). A global (a free name) and a value the projection reads name no declaration.
   * A `const` defers to its initializer's root; a name that resolves to nothing is
   * `unresolved-binding`.
   */
  const rootReason = (
    path: string,
    occurrence: readonly number[],
    chain: ScopeChainV1 | undefined,
    depth = 0,
  ): ApplicationIncompleteReasonV1 | undefined => {
    const module = nf.get(path)!;
    let root = occurrence;
    let node = nodeAtPath(module, root);
    while (
      node !== undefined &&
      (Member.is(node) ||
        Index.is(node) ||
        NonNull.is(node) ||
        AsExpr.is(node) ||
        OptionalChain.is(node))
    ) {
      root = [...root, 0];
      node = nodeAtPath(module, root);
    }
    if (node !== undefined && PropRead.is(node)) return "unknown-callee";
    if (node !== undefined && Call.is(node)) {
      const callee = resolveValueV1(project, path, [...root, Call.slots.callee], {
        cache,
        ...(chain === undefined ? {} : { chain }),
      }).value;
      return callee.kind === "package-export" && !isPackageExport(callee, "solid-js", "useContext")
        ? undefined
        : "unknown-callee";
    }
    if (node === undefined || !Ident.is(node)) return undefined;
    const binding = (
      chain ?? scopeChainAtV1(module, root, moduleBindingsV1(module), cache.scopes)
    ).lookup(Ident.name(node));
    if (binding === undefined) return undefined;
    const bound = resolveBindingV1(project, path, binding, { cache }).value;
    if (bound.kind === "package-member-dynamic") return "unknown-callee";
    // A `const` that holds a call (`const api = useApi()`, under `!` or `as` too) resolves to that expression.
    if (bound.kind === "node")
      return depth < 16
        ? rootReason(bound.path, bound.occurrence, undefined, depth + 1)
        : undefined;
    if (bound.kind !== "opaque" && bound.kind !== "unresolved") return undefined;
    const fallback = bound.kind === "opaque" ? "unknown-callee" : "unresolved-binding";
    // An opaque value names the binding that holds it, which an import reaches in another module.
    const [origin, originPath] =
      bound.kind === "opaque" ? [bound.binding, bound.path] : [binding, path];
    // The callee is the parameter itself: `reset` always, the error accessor where the caught value stays put.
    if (
      depth === 0 &&
      root === occurrence &&
      erroredFallbackParameter(originPath, origin) &&
      (origin.binder.at(-1) !== 0 || caughtStays(path, occurrence))
    )
      return undefined;
    if (origin.kind !== "const" || depth >= 16) return fallback;
    // The `const` declaration whose target (a name or a destructuring pattern) holds the binder.
    const originModule = nf.get(originPath)!;
    const binder = bindingPathV1(origin);
    for (let at = binder.length - 1; at >= 1; at -= 1) {
      const declaration = nodeAtPath(originModule, binder.slice(0, at));
      if (declaration === undefined || !VarDecl.is(declaration)) continue;
      if (binder[at] !== VarDecl.slots.target || VarDecl.init(declaration) === undefined)
        return fallback;
      return rootReason(
        originPath,
        [...binder.slice(0, at), VarDecl.slots.init],
        undefined,
        depth + 1,
      );
    }
    return fallback;
  };
  const calleeReason = (
    path: string,
    occurrence: readonly number[],
    value: ResolvedValueV1<NormNode>,
    chain: ScopeChainV1,
  ): ApplicationIncompleteReasonV1 | undefined =>
    value.kind === "package-member-dynamic" || (value.kind === "node" && PropRead.is(value.node))
      ? "unknown-callee"
      : value.kind === "opaque" || value.kind === "unresolved"
        ? rootReason(path, occurrence, chain)
        : undefined;

  for (const file of norm.files) {
    const module = file.nf;
    const path = file.path;
    // Import locals whose target names no module, or a module without that export (unreachable on an accepted head).
    const unresolvedImports = new Map<string, ApplicationIncompleteReasonV1>();
    const missingExports = new Set((file.unresolvedProjectImports ?? []).map((row) => row.local));
    for (const binding of moduleBindingsV1(module).values()) {
      if (binding.kind !== "import" || binding.import === undefined) continue;
      if (binding.import.target.kind === "unresolved")
        unresolvedImports.set(binding.name, "unresolved-import");
      else if (binding.import.target.kind === "project" && missingExports.has(binding.name))
        unresolvedImports.set(binding.name, "unresolved-export");
    }
    const renderPropBodies = new Set<string>();
    const importReason = (
      name: string,
      chain: ScopeChainV1,
    ): ApplicationIncompleteReasonV1 | undefined => {
      const reason = unresolvedImports.get(name);
      if (reason === undefined) return undefined;
      const binding = chain.lookup(name);
      return binding?.kind === "import" && binding.scope.length === 0 ? reason : undefined;
    };
    walkBindingsV1(module, (node, at, chain) => {
      const ids = idsAt(path, at[0]!);
      // A module statement that declares no node can still load any module when its module loads: the application's own mark.
      if (ids.length === 0) {
        if (DynamicImport.is(node)) appReasons.add("dynamic-import");
        return;
      }
      if (Ident.is(node)) {
        const reason = importReason(Ident.name(node), chain);
        if (reason !== undefined) mark(ids, reason);
      } else if (DynamicImport.is(node)) {
        mark(ids, "dynamic-import");
      } else if (
        Call.is(node) ||
        (OptionalChain.is(node) &&
          OptionalChain.segments(node).some((segment) => ChainCall.is(segment)))
      ) {
        const callee = Call.is(node)
          ? [...at, Call.slots.callee]
          : [...at, OptionalChain.slots.base];
        const value = resolveValueV1(project, path, callee, { cache, chain }).value;
        const reason = calleeReason(path, callee, value, chain);
        if (reason !== undefined) mark(ids, reason);
        if (!Call.is(node) || value.kind !== "package-export") return;
        if (value.package === "karst/db") {
          if (value.export === "drizzle") mark(ids, "drizzle");
          const relationOptions = value.export === "relationshipOptions";
          if (!DB_READS.has(value.export) && !DB_WRITES.has(value.export) && !relationOptions)
            return;
          const options =
            Call.argCount(node) === 0
              ? undefined
              : unwrappedAt(path, [...at, Call.argSlot(node, 0)], chain);
          /**
           * The value of the object literal `value`'s last `key` member, with no spread or computed
           * key after it that could replace it; undefined when it has none, `"computed"` when one
           * could replace it.
           */
          const memberOf = (
            value: ResolvedValueV1<NormNode> | undefined,
            key: string,
          ): ResolvedValueV1<NormNode> | "computed" | undefined => {
            if (value?.kind !== "node" || !ObjectLit.is(value.node)) return "computed";
            const members = ObjectLit.properties(value.node);
            const member = lastIndex(
              members,
              (property) => Prop.is(property) && Prop.key(property) === key,
            );
            if (
              members
                .slice(member + 1)
                .some((property) => !Prop.is(property) && !MethodProp.is(property))
            )
              return "computed";
            return member < 0
              ? undefined
              : unwrappedAt(value.path, [...value.occurrence, member, Prop.slots.value]);
          };
          const literalMember = (key: string): string | undefined => {
            const member = memberOf(options, key);
            return member === undefined || member === "computed" ? undefined : literalOf(member);
          };
          const name = literalMember("collection");
          if (relationOptions) {
            // The targets of the relationships the call can name; every collection when `collection` is not one literal collection.
            const targets = relationshipOptionsReadsV1(
              name === undefined ? undefined : collectionByName.get(name)?.view.relations,
              literalMember("field"),
            );
            if (targets === "every") mark(ids, "computed-collection");
            else
              for (const target of targets)
                edge("reads", ids, formatApplicationNodeIdV1({ form: "collection", name: target }));
          } else if (name === undefined) mark(ids, "computed-collection");
          else
            edge(
              DB_READS.has(value.export) ? "reads" : "writes",
              ids,
              formatApplicationNodeIdV1({ form: "collection", name }),
            );
          // A `find` or `findById` also reads each rollup's `from`: removing that collection is
          // refused while the read names it. A rollups object, entry or `from` that is not literal
          // names no edge.
          const rollups =
            value.export === "find" || value.export === "findById"
              ? memberOf(options, "rollups")
              : undefined;
          if (rollups !== undefined) {
            const sources: (string | undefined)[] = [];
            if (rollups === "computed" || rollups.kind !== "node" || !ObjectLit.is(rollups.node))
              sources.push(undefined);
            else
              ObjectLit.properties(rollups.node).forEach((entry, index) => {
                const from = Prop.is(entry)
                  ? memberOf(
                      unwrappedAt(rollups.path, [...rollups.occurrence, index, Prop.slots.value]),
                      "from",
                    )
                  : "computed";
                sources.push(
                  from === undefined || from === "computed" ? undefined : literalOf(from),
                );
              });
            if (sources.includes(undefined)) mark(ids, "computed-collection");
            for (const source of new Set(sources))
              if (source !== undefined)
                edge("reads", ids, formatApplicationNodeIdV1({ form: "collection", name: source }));
          }
        } else if (
          value.package === "karst/catalog" &&
          (value.export === "recordHref" || value.export === "listHref")
        ) {
          hrefCallLinks(
            ids,
            { path, occurrence: at, node, list: value.export === "listHref" },
            chain,
          );
        }
      } else if (Element.is(node)) {
        const tag = Element.tag(node);
        const attributes = Element.attrs(node);
        const attribute = (name: string) =>
          lastIndex(attributes, (attr) => Attr.is(attr) && Attr.name(attr) === name);
        const spread = attributes.some((attr) => SpreadAttr.is(attr));
        if (tag === "a") {
          const href = attribute("href");
          if (href < 0) return;
          const occurrence = [...at, ...Element.attrPath(node, href), Attr.slots.value];
          const literal = literalAt(path, occurrence, chain);
          const call = literal === undefined ? hrefCallAt(path, occurrence, chain) : undefined;
          if (literal !== undefined) literalHrefLinks(ids, literal);
          // A `recordHref` / `listHref` value links where the call does, wherever it is written.
          else if (call !== undefined) hrefCallLinks(ids, call);
          else mark(ids, "computed-href");
          return;
        }
        if (isNativeIntrinsicTagName(tag)) return;
        const root = tag.split(".")[0]!;
        const reason = importReason(root, chain);
        if (reason !== undefined) mark(ids, reason);
        const binding = chain.lookup(root);
        if (binding === undefined) return;
        const value = resolveBindingV1(project, path, binding, { cache }).value;
        const key = at.join(".");
        if (renderPropBodies.has(key)) {
          // The `createRouter` Router's render-prop child, below `Suspense`, `ErrorBoundary` and `Show`: their first element child.
          if (
            value.kind === "package-export" &&
            SOLID_CONTROL_SPECIFIERS.has(value.package) &&
            RENDER_WRAPPERS.has(value.export)
          ) {
            const child = Element.content(node).findIndex((candidate) => Element.is(candidate));
            if (child >= 0)
              renderPropBodies.add([...at, Element.contentChildSlot(node, child)].join("."));
          } else {
            const target = nodeOfValue(value);
            if (target !== undefined) shells.add(target);
          }
        }
        if (isPackageExport(value, "karst/catalog", "AppNav")) {
          // The declaration holding AppNav is a shell; each item's href is a link.
          for (const id of ids) shells.add(id);
          const items = attribute("items");
          const list =
            items < 0
              ? undefined
              : resolveValueV1(
                  project,
                  path,
                  [...at, ...Element.attrPath(node, items), Attr.slots.value],
                  { cache, chain },
                ).value;
          if (list?.kind !== "node" || !ArrayLit.is(list.node) || spread) {
            mark(ids, "computed-href");
            return;
          }
          ArrayLit.elements(list.node).forEach((_, index) => {
            const item = resolveValueV1(project, list.path, [...list.occurrence, index], {
              cache,
            }).value;
            if (
              item.kind !== "node" ||
              !ObjectLit.is(item.node) ||
              ObjectLit.properties(item.node).some((member) => !Prop.is(member))
            ) {
              mark(ids, "computed-href");
              return;
            }
            const found = lastIndex(
              ObjectLit.properties(item.node),
              (member) => Prop.is(member) && Prop.key(member) === "href",
            );
            const occurrence = [...item.occurrence, found, Prop.slots.value];
            const href = found < 0 ? undefined : literalAt(item.path, occurrence);
            const call =
              found < 0 || href !== undefined ? undefined : hrefCallAt(item.path, occurrence);
            if (href !== undefined) literalHrefLinks(ids, href);
            else if (call !== undefined) hrefCallLinks(ids, call);
            else mark(ids, "computed-href");
          });
          return;
        }
        if (isPackageExport(value, "@solidjs/web", "Dynamic")) {
          // `<Dynamic component={Name}>` renders what `Name` resolves to; any other component value is computed.
          const component = attribute("component");
          const occurrence =
            component < 0
              ? undefined
              : [...at, ...Element.attrPath(node, component), Attr.slots.value];
          const named = occurrence === undefined ? undefined : nodeAtPath(module, occurrence);
          const target =
            occurrence === undefined || named === undefined || !Ident.is(named)
              ? undefined
              : nodeOfValue(resolveValueV1(project, path, occurrence, { cache, chain }).value);
          if (target === undefined) mark(ids, "dynamic-component");
          else edge("renders", ids, target);
          return;
        }
        if (
          value.kind === "node" &&
          Call.is(value.node) &&
          value.occurrence.length === 2 &&
          value.occurrence[1] === VarDecl.slots.init &&
          isPackageExport(
            resolveValueV1(project, value.path, [...value.occurrence, Call.slots.callee], { cache })
              .value,
            "@solidjs/router",
            "createRouter",
          )
        ) {
          routerHosts.set(value.path, [...(routerHosts.get(value.path) ?? []), ...ids]);
          // Children of the Router that are functions: their returned element is the layout (`route.layout`).
          Element.content(node).forEach((child, index) => {
            if (!Arrow.is(child) && !FunctionExpr.is(child)) return;
            const fn = [...at, Element.contentChildSlot(node, index)];
            const body = Arrow.is(child) ? Arrow.body(child) : FunctionExpr.body(child);
            if (Element.is(body)) renderPropBodies.add([...fn, Arrow.slots.body].join("."));
            else if (Block.is(body))
              Block.statements(body).forEach((statement, position) => {
                const returned = Return.is(statement) ? Return.value(statement) : undefined;
                if (returned !== undefined && Element.is(returned))
                  renderPropBodies.add(
                    [...fn, Arrow.slots.body, position, Return.slots.value].join("."),
                  );
              });
          });
        }
      }
    });
  }

  // A declaration rendering a Router contains its top-level routes: all of them under file pages, which have one
  // Router, else those of the table in the Router's module. A module with a second table does not say which Router
  // its rows are.
  for (const [module, hosts] of routerHosts) {
    if (facts.routeGaps.some((gap) => gap.reason === "table" && gap.table === module)) continue;
    for (const route of facts.routes)
      if (route.parent === undefined && (filePages || route.address.path === module))
        edge("contains", hosts, routeIdOf.get(refKey(route.address))!);
  }

  // --- Component heads from the roster: `renders` between components, `lexical-head`. ---------------------------
  for (const fact of facts.rows) {
    const row = fact.row;
    if (row.kind !== "element") continue;
    const ids = idsAt(fact.coverage.path, row.occurrencePath[0]?.index ?? -1);
    if (ids.length === 0) continue;
    if (row.head.kind === "lexical") mark(ids, "lexical-head");
    if (row.head.kind !== "component" || row.head.binding.scope !== "module") continue;
    const target = idByName.get(`${row.head.binding.modulePath}#${row.head.binding.localName}`);
    if (target !== undefined) edge("renders", ids, target);
  }

  // --- Declaration references: `invokes` and `uses` (every module path, so nothing is out of the graph). ---------
  const paths = new Set(nf.keys());
  const graph = nfDeclarationGraphCold({
    // Unresolved imports (refused KST_UNRESOLVED_IMPORT on save) bind nothing; their reasons come from the walk.
    project: {
      files: norm.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports.filter(
          (row) =>
            !(file.unresolvedProjectImports ?? []).some(
              (unresolved) => unresolved.local === row.local,
            ) &&
            (!isProjectSpecifier(row.specifier) ||
              resolveSpecifier(file.path, row.specifier, paths) !== null),
        ),
      })),
      exports: [...projectExportRowsV1(norm.files)],
    },
    interpretedModulePaths: norm.files.map((file) => file.path),
    serverPartitionId: "application-projection",
  });
  if (!graph.ok)
    throw new TypeError(
      `application projection: the declaration graph refused (${graph.diagnostics.map((row) => row.code).join(", ")})`,
    );
  for (const rows of graph.graph.modules.values()) {
    for (const node of rows.nodes) {
      const from = node.names.flatMap((name) => idByName.get(`${node.modulePath}#${name}`) ?? []);
      for (const reference of node.references) {
        const to = idByName.get(`${reference.target.modulePath}#${reference.target.localName}`);
        if (to !== undefined) for (const source of from) references.push({ from: source, to });
      }
    }
  }

  // --- Collections: fields, and one `relates` edge per stored relationship. ---------------------------------------
  const collectionMaterial = new Map<
    ApplicationNodeIdV1,
    { fields: ApplicationCollectionFieldV1[]; collection: ApplicationProjectionCollectionV1 }
  >();
  for (const collection of input.collections) {
    const id = formatApplicationNodeIdV1({ form: "collection", name: collection.name });
    // Each field as canonical source declares it, without the members canonical source leaves out.
    const fields = Object.entries(collection.view.descriptors).map(([name, descriptor]) => {
      const members = descriptor as Readonly<Record<string, unknown>>;
      return {
        name,
        ...Object.fromEntries(
          collectionFieldMembersV1(descriptor.type).flatMap((member) =>
            members[member] === undefined ||
            (Object.hasOwn(IMPLIED_MEMBERS, member) && members[member] === IMPLIED_MEMBERS[member])
              ? []
              : [[member, members[member]]],
          ),
        ),
      } as ApplicationCollectionFieldV1;
    });
    for (const [name, relation] of Object.entries(collection.view.relations)) {
      if (relation.kind !== "relationship") continue;
      // The target's join that reads this relationship backwards: a join on this collection over this field.
      const join = Object.entries(collectionByName.get(relation.target)?.view.descriptors ?? {})
        .filter(
          ([, descriptor]) =>
            descriptor.type === "join" &&
            descriptor.collection === collection.name &&
            descriptor.on === name,
        )
        .map(([joinName]) => joinName)
        .sort(compareUtf8)[0];
      edges.push({
        kind: "relates",
        from: id,
        to: formatApplicationNodeIdV1({ form: "collection", name: relation.target }),
        name,
        cardinality: relation.cardinality,
        ...(join === undefined ? {} : { join }),
      });
    }
    collectionMaterial.set(id, { fields, collection });
  }

  // --- Catalog: instance roots, members and assemblies. ---------------------------------------------------------
  const rootOf = new Map<ApplicationNodeIdV1, ApplicationNodeIdV1>();
  const memberRows: Record<
    string,
    { readonly root: ApplicationNodeIdV1; readonly member: string }
  > = {};
  const generatedBy = new Map<ApplicationNodeIdV1, ApplicationGeneratedByV1>();
  const assemblyRows: ApplicationRowV1[] = [];
  const assemblyParts: { id: ApplicationNodeIdV1; path: string; parts: ApplicationNodeIdV1[] }[] =
    [];
  if (catalog !== undefined) {
    const ownedOf = new Map<string, (typeof catalog.owned)[number][]>();
    for (const owned of catalog.owned)
      ownedOf.set(owned.instance, [...(ownedOf.get(owned.instance) ?? []), owned]);
    const instanceRoots = new Map<string, ApplicationNodeIdV1>();
    for (const instance of catalog.instances) {
      const root = idByName.get(`${instance.path}#${instance.name}`);
      if (root === undefined)
        throw new TypeError(
          `instance ${instance.id} names no declaration ${instance.path}#${instance.name}`,
        );
      instanceRoots.set(instance.id, root);
      const owned = [...(ownedOf.get(instance.id) ?? [])].sort(
        (left, right) => compareUtf8(left.path, right.path) || left.index - right.index,
      );
      const rootRow = owned.find((row) => row.path === instance.path && row.name === instance.name);
      const marker =
        rootRow === undefined
          ? undefined
          : instanceMetadataV1(statementAt(rootRow.path, rootRow.index)!);
      if (marker === undefined || !Instance.is(marker))
        throw new TypeError(
          `instance ${instance.id} has no root marker at ${instance.path}#${instance.name}`,
        );
      const record = instanceRecordFromNodeV1(marker);
      const members: ApplicationGeneratedByV1["members"][number][] = [
        { key: "root", use: 0, path: instance.path, name: instance.name },
      ];
      for (const row of owned) {
        if (row === rootRow) continue;
        const member = instanceMetadataV1(statementAt(row.path, row.index)!);
        if (member === undefined || !InstanceMember.is(member))
          throw new TypeError(
            `instance ${instance.id} member ${row.path}#${row.name} has no member marker`,
          );
        members.push({
          key: InstanceMember.key(member),
          use: Number(InstanceMember.use(member)),
          path: row.path,
          name: row.name,
        });
        const id = idByName.get(`${row.path}#${row.name}`);
        if (id === undefined || id === root) continue;
        rootOf.set(id, root);
        memberRows[id] = { root, member: row.name };
      }
      generatedBy.set(root, {
        instance: instance.id,
        item: instance.item,
        version: record.version,
        fills: record.fills,
        status: instance.status,
        ...(instance.assembly === undefined ? {} : { assembly: instance.assembly }),
        members,
      });
    }
    for (const assembly of catalog.assemblies) {
      const id = formatApplicationNodeIdV1({ form: "assembly", id: assembly.id });
      assemblyRows.push({
        id,
        kind: "assembly",
        name: assembly.blueprint.name,
        blueprint: { ...assembly.blueprint },
        integrity: assembly.integrity,
      });
      const parts: ApplicationNodeIdV1[] = [];
      for (const part of Object.values(assembly.parts)) {
        const root = part.instance === undefined ? undefined : instanceRoots.get(part.instance);
        if (root !== undefined) {
          edge("contains", [id], root);
          parts.push(root);
        }
      }
      assemblyParts.push({ id, path: assembly.path, parts });
    }
  }
  const fold = (id: ApplicationNodeIdV1): ApplicationNodeIdV1 => rootOf.get(id) ?? id;

  // --- Kinds. -----------------------------------------------------------------------------------------------------
  const pageComponents = new Set<ApplicationNodeIdV1>();
  const layoutComponents = new Set<ApplicationNodeIdV1>();
  for (const row of edges) {
    if (row.kind !== "renders" || !row.from.startsWith("route:")) continue;
    (routes.get(row.from)!.layout ? layoutComponents : pageComponents).add(fold(row.to));
  }
  const shellRoots = new Set([...shells].map(fold));
  const kindOf = new Map<ApplicationNodeIdV1, ApplicationNodeKindV1>();
  for (const declaration of declarations) {
    const id = idByName.get(`${declaration.path}#${declaration.name}`)!;
    const statement = statementAt(declaration.path, declaration.index)!;
    const kind: ApplicationNodeKindV1 =
      DATA_OPERATION_NF_KINDS.has(declaration.nfKind) || isCompiledCallableServerRoot(statement)
        ? "data-operation"
        : declaration.nfKind === "TypeAliasDecl" || declaration.nfKind === "InterfaceDecl"
          ? "code"
          : pageComponents.has(id) && declaration.nfKind === "ComponentDecl"
            ? "screen"
            : shellRoots.has(id) ||
                (layoutComponents.has(id) && declaration.nfKind === "ComponentDecl")
              ? "shell"
              : declaration.nfKind === "ComponentDecl"
                ? "component"
                : "code";
    kindOf.set(id, kind);
  }
  for (const id of collectionMaterial.keys()) kindOf.set(id, "collection");
  for (const id of routes.keys()) kindOf.set(id, "route");
  for (const row of assemblyRows) kindOf.set(row.id, "assembly");

  // --- Edges after folding: members' edges are their root's, once each; every endpoint is a node. -----------------
  const folded = new Map<string, ApplicationEdgeV1>();
  const add = (row: ApplicationEdgeV1) => {
    const source = fold(row.from);
    const target = fold(row.to);
    if ((source === target && row.kind !== "relates") || !kindOf.has(source) || !kindOf.has(target))
      return;
    // A collection's relationships are one edge each; every other kind is one edge per pair of ends.
    folded.set(
      `${row.kind}\0${source}\0${target}${row.kind === "relates" ? `\0${row.name}` : ""}`,
      { ...row, from: source, to: target },
    );
  };
  for (const row of edges) add(row);
  for (const row of references) {
    const target = fold(row.to);
    // A component reference the roster already reads as `renders` is not a second edge.
    if (folded.has(`renders\0${fold(row.from)}\0${target}`)) continue;
    add({
      kind: kindOf.get(target) === "data-operation" ? "invokes" : "uses",
      from: row.from,
      to: row.to,
    });
  }
  const edgeOrder = (left: ApplicationEdgeV1, right: ApplicationEdgeV1) =>
    EDGE_ORDER.get(left.kind)! - EDGE_ORDER.get(right.kind)! ||
    compareUtf8(left.from, right.from) ||
    compareUtf8(left.to, right.to) ||
    compareUtf8(
      left.kind === "relates" ? left.name : "",
      right.kind === "relates" ? right.name : "",
    );

  // --- Areas: membership, area nodes and their edges, the provides note. -------------------------------------
  const isExported = (path: string, index: number) => {
    const statement = statementAt(path, index) as
      | { exported?: boolean; defaultExport?: boolean }
      | undefined;
    return statement?.exported === true || statement?.defaultExport === true;
  };
  const declarationOf = new Map<
    ApplicationNodeIdV1,
    { path: string; index: number; exported: boolean }
  >();
  for (const declaration of declarations) {
    const id = idByName.get(`${declaration.path}#${declaration.name}`)!;
    if (!declarationOf.has(id))
      declarationOf.set(id, {
        path: declaration.path,
        index: declaration.index,
        exported: isExported(declaration.path, declaration.index),
      });
  }
  for (const { collection } of collectionMaterial.values()) {
    const { path, index } = collection.declaration;
    declarationOf.set(formatApplicationNodeIdV1({ form: "collection", name: collection.name }), {
      path,
      index,
      exported: isExported(path, index),
    });
  }
  const areas = deriveApplicationAreasV1({
    modules: norm.files.map((file) => ({ path: file.path, blocks: areaBlocksOfV1(file) })),
    idsAt,
    rootOf,
    kindOf,
    declarationOf,
    assemblies: assemblyParts,
    edges: [...folded.values()],
  });
  const edgeList = [...areas.edges].sort(edgeOrder);
  const foldedReasons = new Map<ApplicationNodeIdV1, Set<ApplicationIncompleteReasonV1>>();
  for (const [id, set] of reasons) {
    const target = fold(id);
    foldedReasons.set(target, new Set([...(foldedReasons.get(target) ?? []), ...set]));
  }
  const incomplete = (id: ApplicationNodeIdV1) => {
    const set = foldedReasons.get(id);
    return set === undefined || set.size === 0 ? {} : { incomplete: [...set].sort(compareUtf8) };
  };
  const provenance = (id: ApplicationNodeIdV1) => {
    const by = generatedBy.get(id);
    return by === undefined
      ? {}
      : {
          generatedBy: { instance: by.instance, item: by.item },
          ...(by.assembly === undefined ? {} : { assembly: by.assembly.id }),
        };
  };

  // --- Rows and detail material. --------------------------------------------------------------------------------
  const details: Record<string, ApplicationNodeMaterialV1> = {};
  // Every leading JSDoc block of a declaration, in source order; a catalog marker strips to nothing.
  const docs = new Map<string, string[]>();
  for (const comment of facts.comments) {
    if (
      comment.owner === null ||
      comment.style !== "block" ||
      comment.placement !== "leading" ||
      !comment.text.startsWith("/**")
    )
      continue;
    const text = docText(comment.text);
    const key = `${comment.coverage.path}\0${authoredSiteRefKey(comment.owner.ref)}`;
    if (text !== undefined) docs.set(key, [...(docs.get(key) ?? []), text]);
  }
  const docOf = (fact: SourceStructuralFactV1) =>
    docs.get(`${fact.coverage.path}\0${authoredSiteRefKey(fact.address.ref)}`)?.join("\n");
  const sitesOf = new Map<ApplicationNodeIdV1, AuthoredSiteAddress[]>();
  for (const declaration of declarations) {
    const id = fold(idByName.get(`${declaration.path}#${declaration.name}`)!);
    const sites = sitesOf.get(id) ?? [];
    if (!sites.includes(declaration.fact.address)) sites.push(declaration.fact.address);
    sitesOf.set(id, sites);
  }
  for (const fact of facts.rows) {
    if (fact.row.kind !== "declaration" || fact.row.occurrencePath.length !== 1) continue;
    const collection = collectionAt.get(
      statementKey(fact.coverage.path, fact.row.occurrencePath[0]!.index),
    );
    if (collection !== undefined)
      sitesOf.set(formatApplicationNodeIdV1({ form: "collection", name: collection.name }), [
        fact.address,
      ]);
  }
  // Element rows, and the declaration rows of value declarations (`sourceValueLiteralsV1`), under the nodes of their module statement.
  const elementsOf = new Map<ApplicationNodeIdV1, ApplicationElementMaterialV1[]>();
  const valuesOf = new Map<ApplicationNodeIdV1, ApplicationValueSiteV1[]>();
  const localsOf = new Map<ApplicationNodeIdV1, ApplicationLocalSiteV1[]>();
  const valueLiteral = sourceValueLiteralsV1(norm.files);
  const inSourceOrder = [...facts.rows].sort(
    (left, right) =>
      compareUtf8(left.coverage.path, right.coverage.path) ||
      left.coverage.startByte - right.coverage.startByte ||
      left.coverage.endByte - right.coverage.endByte,
  );
  for (const fact of inSourceOrder) {
    const row = fact.row;
    if (row.kind !== "element" && (row.kind !== "declaration" || row.nfKind !== "VarDecl"))
      continue;
    const owners = new Set(idsAt(fact.coverage.path, row.occurrencePath[0]?.index ?? -1).map(fold));
    if (owners.size === 0) continue;
    if (row.kind === "element") {
      const site: ApplicationElementMaterialV1 = {
        address: fact.address,
        head: row.head,
        ...(row.syntacticParent === null ? {} : { parent: row.syntacticParent }),
        direct:
          row.syntacticParent !== null &&
          row.childPath.length === 1 &&
          row.childPath[0]!.role === "content",
        occurrencePath: row.occurrencePath,
      };
      for (const id of owners) {
        const list = elementsOf.get(id);
        if (list === undefined) elementsOf.set(id, [site]);
        else list.push(site);
      }
      continue;
    }
    // A declaration in a component's body (`[component, body, statement]`), which a rename takes by its address.
    if (isApplicationLocalRowV1(row)) {
      const local: ApplicationLocalSiteV1 = {
        address: fact.address,
        names: row.declarations.map((ref) => ref.localName),
      };
      for (const id of owners) {
        const list = localsOf.get(id);
        if (list === undefined) localsOf.set(id, [local]);
        else list.push(local);
      }
    }
    const value = valueLiteral(
      applicationRosterRowHandleV1({
        ref: fact.address.ref,
        contentId: row.contentId,
        occurrencePath: row.occurrencePath,
      }),
    );
    if (value === undefined) continue;
    const site: ApplicationValueSiteV1 = {
      address: fact.address,
      names: row.declarations.map((ref) => ref.localName),
      form: value.form,
      value: value.value.value,
    };
    for (const id of owners) {
      const list = valuesOf.get(id);
      if (list === undefined) valuesOf.set(id, [site]);
      else list.push(site);
    }
  }
  const rows: ApplicationRowV1[] = [];
  const seen = new Set<ApplicationNodeIdV1>();
  for (const declaration of declarations) {
    const id = idByName.get(`${declaration.path}#${declaration.name}`)!;
    if (rootOf.has(id) || seen.has(id)) continue;
    seen.add(id);
    const kind = kindOf.get(id)! as Exclude<
      ApplicationNodeKindV1,
      "area" | "collection" | "route" | "assembly"
    >;
    const fields = {
      id,
      name: declaration.name,
      ...provenance(id),
      ...incomplete(id),
      ...areas.fieldsOf(id),
    };
    const row: ApplicationRowV1 =
      kind === "code"
        ? {
            ...fields,
            kind,
            declaration: codeDeclarationOf(
              declaration.nfKind,
              statementAt(declaration.path, declaration.index),
            ),
          }
        : { ...fields, kind };
    rows.push(row);
    const signature = sourceSignatureForRowV1(facts, declaration.fact);
    const doc = docOf(declaration.fact);
    const by = generatedBy.get(id);
    details[id] = {
      row,
      sites: sitesOf.get(id) ?? [],
      elements: elementsOf.get(id) ?? [],
      values: valuesOf.get(id) ?? [],
      locals: localsOf.get(id) ?? [],
      ...(signature === undefined ? {} : { signature }),
      ...(doc === undefined ? {} : { doc }),
      ...(by === undefined ? {} : { generatedBy: by }),
    };
  }
  for (const [id, { fields, collection }] of collectionMaterial) {
    const row: ApplicationRowV1 = {
      id,
      kind: "collection",
      name: collection.name,
      fields,
      ...provenance(id),
      ...incomplete(id),
      ...areas.fieldsOf(id),
    };
    rows.push(row);
    const by = generatedBy.get(id);
    details[id] = {
      row,
      sites: sitesOf.get(id) ?? [],
      fields,
      ...(by === undefined ? {} : { generatedBy: by }),
    };
  }
  for (const route of routes.values()) {
    const row: ApplicationRowV1 = {
      id: route.id,
      kind: "route",
      name: route.ref.fullPath,
      ...incomplete(route.id),
      ...areas.fieldsOf(route.id),
    };
    rows.push(row);
    details[route.id] = { row, sites: [route.ref] };
  }
  for (const assembly of assemblyRows) {
    const row = { ...assembly, ...areas.fieldsOf(assembly.id) };
    rows.push(row);
    details[row.id] = { row, sites: [] };
  }
  for (const row of areas.rows) {
    rows.push(row);
    details[row.id] = { row, sites: [] };
  }
  rows.sort(
    (left, right) =>
      KIND_ORDER.get(left.kind)! - KIND_ORDER.get(right.kind)! || compareUtf8(left.id, right.id),
  );
  return {
    ...(appReasons.size === 0 ? {} : { incomplete: [...appReasons].sort(compareUtf8) }),
    rows,
    edges: edgeList,
    modules,
    details,
    members: memberRows,
    areas: areas.state,
  };
}
