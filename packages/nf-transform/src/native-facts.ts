/**
 * Native facts from NF (docs/specs/nf-ir.md#native-facts).
 *
 * Facts are derived per module from that module's NF and resolved across modules on read. Facts
 * inside a module name nodes by occurrence path (child indexes from the module root); facts that
 * name something in another module name it by declaration identity (`DeclKey`, plus a path within
 * the declaration when the target is nested), or by `(package, export)`.
 *
 * The view (`nativeFactsViewV1`) serves owners, references, directives and export targets (here),
 * calls, argument sites, server functions, action members and server roots
 * (`native-facts-calls.ts`), and routes, render edges and Router query violations
 * (`native-facts-routes.ts`); `nativeSpanOfV1` locates a fact's node for diagnostics.
 */
import {
  isComponentDeclarationNameV1,
  bindingPathV1,
  callParams,
  childAt,
  declarationLocalNames,
  moduleBindingsV1,
  nodeAtPath,
  platformSlotOf,
  resolutionCacheV1,
  resolveBindingV1,
  resolveExportV1,
  walkBindingsV1,
  type BindingV1,
  type DeclKey,
  type DeclNode,
  type NormNode,
  type ResolutionCacheV1,
  type ResolvedValueV1,
} from "@karst/nf-core";
import { KIND_SCHEMA } from "@karst/nf-core/kind-schema";
import {
  Arrow,
  ArrayPattern,
  AsExpr,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  CoreActionDecl,
  DynamicImport,
  Element,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  InlineServerCallableDecl,
  InlineServerFunction,
  MethodProp,
  Module,
  NonNull,
  ObjectPattern,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  PropRead,
  Return,
  RouterActionDeclaration,
  RouterDeclaration,
  RouterQueryDeclaration,
  VarDecl,
} from "@karst/nf-core/nodes";

import {
  NativeCallCollectorV1,
  nativeServerFunctionsV1,
  nativeServerRootsV1,
  recordNativeFactReadsV1,
  resolveNativeCallFactsV1,
  type NativeActionMemberV1,
  type NativeArgumentSiteV1,
  type NativeCallV1,
  type NativeModuleCallFactsV1,
  type NativeServerFunctionV1,
  type NativeServerRootsV1,
  type ResolvedCallFactsV1,
} from "./native-facts-calls";
import { tagBindingRoot } from "./nf-operations/scope";
import {
  authenticatedAuthoredSourceTextOf,
  issuedSpansOfV1,
  type SpanV1,
  type NormFile,
} from "./nf-model";
import {
  nativeRouteFactsV1,
  type NativeQueryAuthorityViolationV1,
  type NativeRenderEdgeV1,
  type NativeRouteFactsContextV1,
  type NativeRouteFactsV1,
  type NativeRouteV1,
} from "./native-facts-routes";

/** What a fact names: a package export, a declaration, a site, a lexical binding, or nothing. */
export type NativeTargetV1 =
  | { readonly kind: "package"; readonly package: string; readonly export: string }
  /** `within` is the target's occurrence relative to the declaration statement; `[]` = the declaration. */
  | { readonly kind: "decl"; readonly key: DeclKey; readonly within: readonly number[] }
  /** A node inside a top-level statement that has no `DeclKey` for it. */
  | { readonly kind: "site"; readonly path: string; readonly occurrence: readonly number[] }
  /** A `let`, parameter, pattern or catch binding. */
  | { readonly kind: "binding"; readonly path: string; readonly binding: BindingV1 }
  | { readonly kind: "unresolved" };

/** The project a view reads: every module's current NF by canonical path. */
export interface NativeFactsProjectV1 {
  readonly files: readonly { readonly path: string; readonly module: { readonly nf: NormNode } }[];
}

/** A function-like node (or the module) that owns the references below it. */
export interface NativeOwnerV1 {
  /** `[]` = the module. */
  readonly occurrence: readonly number[];
  /** `component` iff the name is capitalized. */
  readonly kind: "module" | "function" | "component";
  /** Its own name, else the `VarDecl` it initializes or the `MethodProp` key; null for the module. */
  readonly name: string | null;
}

/** Static path of a binder inside its parameter (`[]` = the parameter itself). */
export type NativeParameterPathV1 = readonly (string | number)[];

/** Identity of a lexical binding: who owns it and, for a parameter, where it sits. */
export interface NativeBindingIdentityV1 {
  /** `variable` covers every `const`/`let`/loop binder and the `const`-authored declarations NF lifts. */
  readonly kind: "import" | "function" | "variable" | "parameter" | "catch";
  /** Nearest function-like node owning the binder (`[]` = the module). */
  readonly owner: readonly number[];
  readonly parameterIndex: number | null;
  /** Null for a rest or computed binder, which no static path reconstructs. */
  readonly parameterPath: NativeParameterPathV1 | null;
}

/**
 * A value use: an `Ident` that is not its binder, a component JSX tag root, a `PropRead` root, or
 * the wrapper handle atom of a Router declaration.
 */
export interface NativeReferenceV1 {
  /** The `Ident`, `Element`, `PropRead` or Router declaration. */
  readonly occurrence: readonly number[];
  readonly owner: readonly number[];
  /** The name as authored: the identifier, the tag root, or the props binder a `PropRead` reads through. */
  readonly name: string;
  readonly form: "ident" | "jsx-tag" | "prop-read" | "wrapper";
  /** A plain JSX tag whose element its owner returns. */
  readonly returned?: true;
  /** The binding the name resolves to; null for a free name. */
  readonly binding: NativeBindingIdentityV1 | null;
  /**
   * What the binding names (`ownInitializer` resolution): a `const` whose initializer names
   * nothing visible (`const label = row.name`) names that initializer.
   */
  readonly value: NativeTargetV1;
}

/** A `"use server"` directive: the module prologue's, or a server function body's. */
export interface NativeDirectiveV1 {
  /** `[]` for the module directive, else the server function owner. */
  readonly owner: readonly number[];
  readonly placement: "module" | "function-body";
}

/** Facts of one project version, resolved on read. */
export interface NativeFactsViewV1 {
  /** Current NF of module `path`. */
  moduleAt(path: string): NormNode | undefined;
  /** The declaration target naming the node at `occurrence` of module `path` ({@link nativeTargetAtV1}). */
  targetAt(path: string, occurrence: readonly number[], name?: string): NativeTargetV1;
  /** The module (first) and every function-like node of `path`, in document order. */
  owners(path: string): readonly NativeOwnerV1[];
  /** Nearest function-like strict ancestor of `occurrence` (`[]` = the module). */
  ownerOf(path: string, occurrence: readonly number[]): readonly number[];
  /** Value uses of `path`, in document order, with their values resolved over the current project. */
  references(path: string): readonly NativeReferenceV1[];
  /** `createRouter` table and `defineRoutes` / `defineRoute` route rows of the calls in `path` (group d). */
  routes(path: string): readonly NativeRouteV1[];
  /** Route rows of every module's calls whose route position (`at`) lies in `path`. */
  anchoredRoutes(path: string): readonly NativeRouteV1[];
  /** `"use server"` directives of `path`: the module's, then each server-function body's. */
  directives(path: string): readonly NativeDirectiveV1[];
  /** Returned JSX tags and returned direct calls of `path` naming a declaration. */
  renderEdges(path: string): readonly NativeRenderEdgeV1[];
  /** Router query authority violations of `path` (KST_INTERNAL_FAULT). */
  violations(path: string): readonly NativeQueryAuthorityViolationV1[];
  /** What export `name` of `path` names, routed through re-export hops (`ownInitializer` resolution). */
  exportTarget(path: string, name: string): NativeTargetV1;
  /** Modules other than `path` whose NF the resolved rows of `path` read (invalidation). */
  reads(path: string): ReadonlySet<string>;
  /**
   * Modules other than `path` whose value uses (`references`) read `path`'s NF while resolving:
   * every module with a reference resolving to a declaration of `path`. Indexed once per view.
   */
  referenceReaders(path: string): ReadonlySet<string>;
  /** Calls of `path` with a native classification or an edge, in document order. */
  calls(path: string): readonly NativeCallV1[];
  /** Argument sites of the native and query-read calls of `path`. */
  argumentSites(path: string): readonly NativeArgumentSiteV1[];
  /** Server functions of `path`, with `usedByNativeCall` from the project. */
  serverFunctions(path: string): readonly NativeServerFunctionV1[];
  /** `.with` / `.onSubmit` / `.onSettled` members of `path` on a Router action. */
  actionMembers(path: string): readonly NativeActionMemberV1[];
  /** The project's server roots, aggregated once per view. */
  serverRoots(): NativeServerRootsV1;
}

const VIEWS = new WeakMap<NativeFactsProjectV1["files"], NativeFactsViewV1>();

/**
 * `nativeTargetAtV1` results per module node, by path, occurrence and name: a pure function of
 * them, so every view over an unchanged module reads the targets an earlier view took.
 */
const TARGETS = new WeakMap<NormNode, Map<string, NativeTargetV1>>();

function targetAtModuleV1(
  path: string,
  module: NormNode,
  occurrence: readonly number[],
  name?: string,
): NativeTargetV1 {
  let byKey = TARGETS.get(module);
  if (byKey === undefined) TARGETS.set(module, (byKey = new Map()));
  const key = `${path}\0${occurrence.join(".")}\0${name ?? ""}`;
  let target = byKey.get(key);
  if (target === undefined)
    byKey.set(key, (target = nativeTargetAtV1(path, module, occurrence, name)));
  return target;
}

/** Resolved rows of one module and family, with the module nodes their resolution read. */
interface CarriedRowsV1<T> {
  readonly rows: T;
  /** Each module path the rows read (other than their own) and the node it held then. */
  readonly reads: readonly (readonly [string, NormNode | undefined])[];
}

/** One module's resolved rows per family, carried from view to view while everything they read is unchanged. */
interface ModuleCarryV1 {
  readonly path: string;
  readonly families: Map<"references" | "calls" | "routes", CarriedRowsV1<unknown>>;
}

/**
 * Resolved rows per module object. A row family of module `path` is a function of that module's
 * NF and the NF at the paths its resolution read (`reads`), so a later view reuses it exactly
 * when each of those paths still holds the same node: an edit resolves only the modules that read
 * the edited one.
 */
const CARRIED_ROWS = new WeakMap<NormNode, ModuleCarryV1>();

/** The view over `project`, one per files array. */
export function nativeFactsViewV1(project: NativeFactsProjectV1): NativeFactsViewV1 {
  const cached = VIEWS.get(project.files);
  if (cached !== undefined) return cached;
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const resolution: ResolutionProject = {
    moduleAt: (path) => modules.get(path) as DeclNode | undefined,
  };
  const cache = resolutionCacheV1();
  const unchanged = (reads: CarriedRowsV1<unknown>["reads"]): boolean => {
    for (const [path, node] of reads) if (modules.get(path) !== node) return false;
    return true;
  };
  /** Family `family` of module `path`, reused from an earlier view when its reads are unchanged. */
  const rowsOf = <T>(
    family: "references" | "calls" | "routes",
    path: string,
    module: NormNode,
    derive: () => T,
    readsOf: (rows: T) => Iterable<string>,
  ): T => {
    let carry = CARRIED_ROWS.get(module);
    if (carry === undefined || carry.path !== path)
      CARRIED_ROWS.set(module, (carry = { path, families: new Map() }));
    const prior = carry.families.get(family);
    if (prior !== undefined && unchanged(prior.reads)) return prior.rows as T;
    const rows = derive();
    const reads: (readonly [string, NormNode | undefined])[] = [];
    for (const read of new Set(readsOf(rows)))
      if (read !== path) reads.push([read, modules.get(read)]);
    carry.families.set(family, { rows, reads });
    return rows;
  };
  const resolved = new Map<
    string,
    { readonly references: readonly NativeReferenceV1[]; readonly reads: ReadonlySet<string> }
  >();
  const resolvedAt = (path: string) => {
    let entry = resolved.get(path);
    if (entry === undefined) {
      const module = modules.get(path);
      entry =
        module === undefined
          ? { references: NO_REFERENCES, reads: NO_READS }
          : rowsOf(
              "references",
              path,
              module,
              () => resolveReferences(path, module, resolution, cache),
              (rows) => rows.reads,
            );
      resolved.set(path, entry);
    }
    return entry;
  };
  // Group c (native-facts-calls.ts): resolved per path, server roots once per view.
  const callFacts = new Map<string, ResolvedCallFactsV1>();
  const callsAt = (path: string): ResolvedCallFactsV1 => {
    let entry = callFacts.get(path);
    if (entry === undefined) {
      const module = modules.get(path);
      entry =
        module === undefined
          ? NO_CALL_FACTS
          : rowsOf(
              "calls",
              path,
              module,
              () =>
                resolveNativeCallFactsV1(path, module, nativeModuleFactsV1(module).calls, {
                  project: resolution,
                  cache,
                  target: (value) => targetOfValue(value, modules),
                  targetAt: (at, occurrence) => {
                    const owner = modules.get(at);
                    return owner === undefined
                      ? UNRESOLVED
                      : targetAtModuleV1(at, owner, occurrence);
                  },
                }),
              (rows) => rows.reads,
            );
      callFacts.set(path, entry);
    }
    return entry;
  };
  // Group d (native-facts-routes.ts): it reads the path's calls and references, so its carried
  // reads include theirs.
  const routeContext: NativeRouteFactsContextV1 = {
    get view() {
      return view;
    },
    project: resolution,
    cache,
    targetOf: (value) => targetOfValue(value, modules),
    dynamicImports: (module) => nativeModuleFactsV1(module).dynamicImports,
  };
  const routeFacts = new Map<string, NativeRouteFactsV1>();
  const routesAt = (path: string): NativeRouteFactsV1 => {
    let entry = routeFacts.get(path);
    if (entry === undefined) {
      const module = modules.get(path);
      entry =
        module === undefined
          ? NO_ROUTE_FACTS
          : rowsOf(
              "routes",
              path,
              module,
              () => nativeRouteFactsV1(routeContext, path, module),
              (rows) => [...rows.reads, ...callsAt(path).reads, ...resolvedAt(path).reads],
            );
      routeFacts.set(path, entry);
    }
    return entry;
  };
  const localCalls = (path: string): NativeModuleCallFactsV1 => {
    const module = modules.get(path);
    return module === undefined ? NO_LOCAL_CALLS : nativeModuleFactsV1(module).calls;
  };
  let roots: NativeServerRootsV1 | undefined;
  const serverRoots = (): NativeServerRootsV1 =>
    (roots ??= nativeServerRootsV1(
      [...modules.keys()],
      callsAt,
      (path) => localCalls(path).serverFunctions,
    ));
  let anchored: ReadonlyMap<string, readonly NativeRouteV1[]> | undefined;
  // Only modules calling `createRouter` or a route factory have route rows; their anchors may lie
  // in other modules.
  const anchoredRoutes = (path: string): readonly NativeRouteV1[] =>
    (anchored ??= (() => {
      const byPath = new Map<string, NativeRouteV1[]>();
      for (const at of modules.keys()) {
        if (
          !callsAt(at).calls.some(
            (call) =>
              call.native?.kind === "native" &&
              call.native.package === "@solidjs/router" &&
              (call.native.export === "createRouter" ||
                call.native.export === "defineRoutes" ||
                call.native.export === "defineRoute"),
          )
        )
          continue;
        for (const row of routesAt(at).routes) {
          const rows = byPath.get(row.at.path);
          if (rows === undefined) byPath.set(row.at.path, [row]);
          else rows.push(row);
        }
      }
      return byPath;
    })()).get(path) ?? NO_ROUTES;
  const allReads = new Map<string, ReadonlySet<string>>();
  let readers: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  const referenceReaders = (path: string): ReadonlySet<string> =>
    (readers ??= (() => {
      const byPath = new Map<string, Set<string>>();
      for (const at of modules.keys()) {
        for (const read of resolvedAt(at).reads) {
          if (read === at) continue;
          const rows = byPath.get(read);
          if (rows === undefined) byPath.set(read, new Set([at]));
          else rows.add(at);
        }
      }
      return byPath;
    })()).get(path) ?? NO_READS;
  const view: NativeFactsViewV1 = Object.freeze({
    moduleAt: (path: string) => modules.get(path),
    targetAt(path: string, occurrence: readonly number[], name?: string): NativeTargetV1 {
      const module = modules.get(path);
      if (module === undefined) return UNRESOLVED;
      return targetAtModuleV1(path, module, occurrence, name);
    },
    owners(path: string): readonly NativeOwnerV1[] {
      const module = modules.get(path);
      return module === undefined ? NO_OWNERS : nativeModuleFactsV1(module).owners;
    },
    ownerOf(path: string, occurrence: readonly number[]): readonly number[] {
      const module = modules.get(path);
      return module === undefined ? NO_OCCURRENCE : ownerAbove(module, occurrence);
    },
    references: (path: string) => resolvedAt(path).references,
    routes: (path: string) => routesAt(path).routes,
    anchoredRoutes,
    directives(path: string): readonly NativeDirectiveV1[] {
      const module = modules.get(path);
      return module === undefined ? NO_DIRECTIVES : directivesOf(module);
    },
    renderEdges: (path: string) => routesAt(path).renderEdges,
    violations: (path: string) => routesAt(path).violations,
    exportTarget(path: string, name: string): NativeTargetV1 {
      return targetOfValue(
        resolveExportV1(resolution, path, name, { cache, ownInitializer: true }).value,
        modules,
      );
    },
    reads(path: string): ReadonlySet<string> {
      let reads = allReads.get(path);
      if (reads === undefined) {
        reads = Object.freeze(
          new Set([...resolvedAt(path).reads, ...callsAt(path).reads, ...routesAt(path).reads]),
        );
        allReads.set(path, reads);
      }
      return reads;
    },
    referenceReaders,
    calls: (path: string) => callsAt(path).calls,
    argumentSites: (path: string) => callsAt(path).argumentSites,
    serverFunctions: (path: string) =>
      nativeServerFunctionsV1(path, localCalls(path), serverRoots()),
    actionMembers: (path: string) => callsAt(path).actionMembers,
    serverRoots,
  });
  VIEWS.set(project.files, view);
  return view;
}

type ResolutionProject = { moduleAt(path: string): DeclNode | undefined };

const NO_OCCURRENCE: readonly number[] = Object.freeze([]);
const NO_OWNERS: readonly NativeOwnerV1[] = Object.freeze([]);
const NO_REFERENCES: readonly NativeReferenceV1[] = Object.freeze([]);
const NO_ROUTES: readonly NativeRouteV1[] = Object.freeze([]);
const NO_DIRECTIVES: readonly NativeDirectiveV1[] = Object.freeze([]);
const NO_ROUTE_FACTS: NativeRouteFactsV1 = Object.freeze({
  routes: NO_ROUTES,
  renderEdges: Object.freeze([]),
  violations: Object.freeze([]),
  reads: Object.freeze(new Set<string>()),
});

/**
 * NF keeps the module directive atom and the server function forms; a body directive is an
 * `InlineServerFunction`, an `InlineServerCallableDecl`, or a server-tier `FuncDecl` outside a
 * `"use server"` module.
 */
function directivesOf(module: NormNode): readonly NativeDirectiveV1[] {
  let rows = DIRECTIVES.get(module);
  if (rows === undefined) DIRECTIVES.set(module, (rows = deriveDirectives(module)));
  return rows;
}

const DIRECTIVES = new WeakMap<NormNode, readonly NativeDirectiveV1[]>();

function deriveDirectives(module: NormNode): readonly NativeDirectiveV1[] {
  if (!Module.is(module)) return NO_DIRECTIVES;
  const moduleDirective = Module.serverDirective(module);
  const rows: NativeDirectiveV1[] = moduleDirective
    ? [Object.freeze({ owner: NO_OCCURRENCE, placement: "module" as const })]
    : [];
  for (const owner of nativeModuleFactsV1(module).owners) {
    const node = nodeAtPath(module, owner.occurrence);
    if (node === undefined) continue;
    if (
      InlineServerFunction.is(node) ||
      InlineServerCallableDecl.is(node) ||
      (FuncDecl.is(node) && FuncDecl.serverTier(node) && !moduleDirective)
    ) {
      rows.push(Object.freeze({ owner: owner.occurrence, placement: "function-body" as const }));
    }
  }
  return Object.freeze(rows);
}
const NO_READS: ReadonlySet<string> = Object.freeze(new Set<string>());
const NO_LOCAL_CALLS: NativeModuleCallFactsV1 = Object.freeze({
  calls: Object.freeze([]),
  actionMembers: Object.freeze([]),
  serverFunctions: Object.freeze([]),
});
const NO_CALL_FACTS: ResolvedCallFactsV1 = Object.freeze({
  calls: Object.freeze([]),
  argumentSites: Object.freeze([]),
  actionMembers: Object.freeze([]),
  rootUses: Object.freeze([]),
  used: Object.freeze([]),
  reads: NO_READS,
});

function resolveReferences(
  path: string,
  module: NormNode,
  project: ResolutionProject,
  cache: ResolutionCacheV1,
): { readonly references: readonly NativeReferenceV1[]; readonly reads: ReadonlySet<string> } {
  const reads = new Set<string>();
  const modules = { get: (at: string) => project.moduleAt(at) as NormNode | undefined };
  const references = nativeModuleFactsV1(module).references.map((local): NativeReferenceV1 => {
    let value: NativeTargetV1 = UNRESOLVED;
    let own: ReadonlySet<string> | undefined;
    if (local.resolvedBy !== undefined) {
      const resolution = resolveBindingV1(project, path, local.resolvedBy, {
        cache,
        ownInitializer: true,
      });
      for (const read of resolution.reads) reads.add(read);
      own = resolution.reads;
      value = targetOfValue(resolution.value, modules);
    }
    const row = Object.freeze({
      occurrence: local.occurrence,
      owner: local.owner,
      name: local.name,
      form: local.form,
      ...(local.returned === true ? { returned: true as const } : {}),
      binding: local.binding,
      value,
    });
    if (own !== undefined) recordNativeFactReadsV1(row, own);
    return row;
  });
  return { references: Object.freeze(references), reads: Object.freeze(reads) };
}

/** A resolved value as a declaration target. A package namespace is its `*` export. */
function targetOfValue(
  value: ResolvedValueV1,
  modules: { get(path: string): NormNode | undefined },
): NativeTargetV1 {
  switch (value.kind) {
    case "package-export":
      return Object.freeze({ kind: "package", package: value.package, export: value.export });
    case "package-namespace":
      return Object.freeze({ kind: "package", package: value.package, export: "*" });
    case "node": {
      const module = modules.get(value.path);
      return module === undefined
        ? UNRESOLVED
        : targetAtModuleV1(value.path, module, value.occurrence);
    }
    case "opaque":
      return Object.freeze({ kind: "binding", path: value.path, binding: value.binding });
    default:
      return UNRESOLVED;
  }
}

const UNRESOLVED: NativeTargetV1 = Object.freeze({ kind: "unresolved" });

/** An injective string for `target`: two targets are equal exactly when their keys are. */
export function nativeTargetKeyV1(target: NativeTargetV1): string {
  switch (target.kind) {
    case "package":
      return JSON.stringify(["package", target.package, target.export]);
    case "decl":
      return JSON.stringify(["decl", target.key.modulePath, target.key.localName, target.within]);
    case "site":
      return JSON.stringify(["site", target.path, target.occurrence]);
    case "binding":
      return JSON.stringify([
        "binding",
        target.path,
        target.binding.scope,
        target.binding.binder,
        target.binding.name,
      ]);
    case "unresolved":
      return "unresolved";
  }
}

/** Whether two targets name the same thing ({@link nativeTargetKeyV1} equality, without building keys). */
export function sameNativeTargetV1(left: NativeTargetV1, right: NativeTargetV1): boolean {
  if (left === right) return true;
  switch (left.kind) {
    case "package":
      return (
        right.kind === "package" && left.package === right.package && left.export === right.export
      );
    case "decl":
      return (
        right.kind === "decl" &&
        left.key.modulePath === right.key.modulePath &&
        left.key.localName === right.key.localName &&
        sameOccurrence(left.within, right.within)
      );
    case "site":
      return (
        right.kind === "site" &&
        left.path === right.path &&
        sameOccurrence(left.occurrence, right.occurrence)
      );
    case "binding":
      return (
        right.kind === "binding" &&
        left.path === right.path &&
        left.binding.name === right.binding.name &&
        sameOccurrence(left.binding.scope, right.binding.scope) &&
        sameOccurrence(left.binding.binder, right.binding.binder)
      );
    case "unresolved":
      return right.kind === "unresolved";
  }
}

/** The module a target lies in: a declaration's module, a site's or a binding's; undefined otherwise. */
export function nativeTargetPathV1(target: NativeTargetV1): string | undefined {
  return target.kind === "decl"
    ? target.key.modulePath
    : target.kind === "site" || target.kind === "binding"
      ? target.path
      : undefined;
}

/**
 * `occurrence` with `AsExpr` and `NonNull` wrappers looked through: the occurrence of the
 * innermost operand. Consumers anchor on the wrapped value.
 */
export function peelOccurrenceV1(
  module: NormNode,
  occurrence: readonly number[],
): readonly number[] {
  let node: NormNode | undefined = nodeAtPath(module, occurrence);
  if (node === undefined || (!AsExpr.is(node) && !NonNull.is(node))) return occurrence;
  const out = [...occurrence];
  while (node !== undefined) {
    if (AsExpr.is(node)) {
      out.push(AsExpr.slots.operand);
      node = AsExpr.operand(node);
    } else if (NonNull.is(node)) {
      out.push(NonNull.slots.operand);
      node = NonNull.operand(node);
    } else {
      break;
    }
  }
  return out;
}

/**
 * The declaration target naming the node at `occurrence` of module `path`: the `DeclKey` of the top-level
 * declaration statement holding it, with `within` its occurrence relative to the statement. The
 * declaration's whole value (a `VarDecl` initializer, a Router or core action declaration's call,
 * looked through `as`/`!`) is the declaration itself. A statement binding several names (a
 * destructuring) needs `name`, one of them; a statement binding none, or several without `name`,
 * yields a `site`.
 */
export function nativeTargetAtV1(
  path: string,
  module: NormNode,
  occurrence: readonly number[],
  name?: string,
): NativeTargetV1 {
  const peeled = peelOccurrenceV1(module, occurrence);
  const site: NativeTargetV1 = Object.freeze({
    kind: "site",
    path,
    occurrence: Object.freeze([...peeled]),
  });
  if (peeled.length === 0 || !Module.is(module)) return site;
  const statement = nodeAtPath(module, peeled.slice(0, 1));
  if (statement === undefined) return site;
  const names = declarationLocalNames(statement);
  const localName =
    names.length === 1 ? names[0] : name !== undefined && names.includes(name) ? name : undefined;
  if (localName === undefined) return site;
  return Object.freeze({
    kind: "decl",
    key: Object.freeze({ modulePath: path, localName }),
    within: Object.freeze(declarationWithinV1(statement, peeled.slice(1))),
  });
}

/**
 * `within` relative to `statement`, with a declaration's whole value collapsed onto the
 * declaration: the statement itself (`[]`), or a nested Router or core action declaration, which
 * absorbs its `const` (a component-body `const x = query(...)` names the declaration). A nested
 * `VarDecl` keeps naming its initializer.
 */
function declarationWithinV1(statement: NormNode, within: readonly number[]): readonly number[] {
  for (let length = 0; length < within.length; length += 1) {
    const declaration = length === 0 ? statement : nodeAtPath(statement, within.slice(0, length));
    if (declaration === undefined || declarationLocalNames(declaration).length !== 1) continue;
    if (length > 0 && !RouterDeclaration.is(declaration) && !CoreActionDecl.is(declaration))
      continue;
    const rest = within.slice(length);
    if (valueSpineV1(declaration).some((spine) => sameOccurrence(spine, rest)))
      return within.slice(0, length);
  }
  return within;
}

/** Occurrences (relative to `statement`) that are the declaration's whole value. */
function valueSpineV1(statement: NormNode): readonly (readonly number[])[] {
  const slot = VarDecl.is(statement)
    ? VarDecl.init(statement) === undefined
      ? undefined
      : VarDecl.slots.init
    : RouterDeclaration.is(statement)
      ? RouterDeclaration.slots.call
      : CoreActionDecl.is(statement)
        ? CoreActionDecl.slots.call
        : undefined;
  if (slot === undefined) return [];
  const spine: (readonly number[])[] = [];
  let at: readonly number[] = [slot];
  for (;;) {
    spine.push(at);
    const node = nodeAtPath(statement, at);
    if (node === undefined) return spine;
    if (AsExpr.is(node)) at = [...at, AsExpr.slots.operand];
    else if (NonNull.is(node)) at = [...at, NonNull.slots.operand];
    else return spine;
  }
}

function sameOccurrence(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

// ---------------------------------------------------------------------------------------------
// Local facts: a pure function of one module's NF, cached per module object.
// One `walkBindingsV1` per module. Cross-module references stop at their binding; the view
// resolves them on read.

/** A reference before resolution: the binding its value resolves through. */
interface LocalReferenceV1 extends Omit<NativeReferenceV1, "value"> {
  readonly resolvedBy: BindingV1 | undefined;
}

/** One module's local facts. */
export interface NativeModuleFactsV1 {
  readonly owners: readonly NativeOwnerV1[];
  readonly references: readonly LocalReferenceV1[];
  /** Group c: calls, action members, server functions (native-facts-calls.ts). */
  readonly calls: NativeModuleCallFactsV1;
  /** Group d: `DynamicImport` occurrences (native-facts-routes.ts). */
  readonly dynamicImports: readonly (readonly number[])[];
}

const MODULE_FACTS = new WeakMap<NormNode, NativeModuleFactsV1>();

/** Kinds that own the references below them. Methods are `FunctionExpr`s under `MethodProp`. */
const OWNER_KINDS: ReadonlySet<string> = new Set<string>([
  ...FunctionLike.kinds,
  ComponentDecl.kind,
]);

const isOwner = (node: { readonly kind: string }): boolean => OWNER_KINDS.has(node.kind);

/** The local facts of `module`, derived once per module object. */
export function nativeModuleFactsV1(module: NormNode): NativeModuleFactsV1 {
  const cached = MODULE_FACTS.get(module);
  if (cached !== undefined) return cached;
  const owners: NativeOwnerV1[] = [
    Object.freeze({ occurrence: NO_OCCURRENCE, kind: "module", name: null }),
  ];
  const references: LocalReferenceV1[] = [];
  const dynamicImports: (readonly number[])[] = [];
  const bindings = moduleBindingsV1(module);
  const identities = new Map<string, NativeBindingIdentityV1 | null>();
  const identityOf = (binding: BindingV1): NativeBindingIdentityV1 | null => {
    const key = `${binding.scope.join(".")}/${binding.binder.join(".")}/${binding.name}`;
    let identity = identities.get(key);
    if (identity === undefined && !identities.has(key)) {
      identity = bindingIdentity(module, binding);
      identities.set(key, identity);
    }
    return identity ?? null;
  };
  // `stack[i]` is the node at `path.slice(0, i + 1)`: the walk is depth first, pre-order.
  const stack: DeclNode[] = [];
  const ownerAt = (depth: number, path: readonly number[]): readonly number[] => {
    for (let index = depth - 1; index >= 0; index -= 1) {
      if (isOwner(stack[index]!)) return Object.freeze(path.slice(0, index + 1));
    }
    return NO_OCCURRENCE;
  };
  const reference = (
    path: readonly number[],
    name: string,
    form: NativeReferenceV1["form"],
    binding: BindingV1 | undefined,
    returned = false,
  ): void => {
    references.push(
      Object.freeze({
        occurrence: Object.freeze([...path]),
        owner: ownerAt(path.length - 1, path),
        name,
        form,
        ...(returned ? { returned: true as const } : {}),
        binding: binding === undefined ? null : identityOf(binding),
        resolvedBy: binding,
      }),
    );
  };
  const calls = new NativeCallCollectorV1(module, {
    stack,
    owner: (path) => ownerAt(path.length - 1, path),
    returned: (path) => returnedFromOwner(stack, path),
    ownerName: () => owners.at(-1)!.name,
  });
  walkBindingsV1(
    module,
    (node, path, chain) => {
      stack.length = path.length - 1;
      stack.push(node);
      if (isOwner(node)) {
        const name = ownerName(node, stack, path);
        owners.push(
          Object.freeze({
            occurrence: Object.freeze([...path]),
            kind: name !== null && isComponentDeclarationNameV1(name) ? "component" : "function",
            name,
          }),
        );
      } else if (Ident.is(node)) {
        const name = Ident.name(node);
        const binding = chain.lookup(name);
        // A binder `Ident` is no use of its binding.
        if (binding === undefined || !sameOccurrence(bindingPathV1(binding), path))
          reference(path, name, "ident", binding);
      } else if (Element.is(node)) {
        const tag = Element.tag(node);
        const root = tagBindingRoot(tag);
        if (root !== undefined) {
          reference(
            path,
            root,
            "jsx-tag",
            chain.lookup(root),
            !tag.includes(".") && returnedFromOwner(stack, path),
          );
        }
      } else if (PropRead.is(node)) {
        const name = propReadBinderName(
          PropRead.root(node),
          chain.lookup(PropRead.root(node)),
          stack,
        );
        reference(path, name, "prop-read", chain.lookup(name));
      } else if (DynamicImport.is(node)) {
        dynamicImports.push(Object.freeze([...path]));
      } else if (RouterDeclaration.is(node)) {
        // A `withLiveRefresh` / `withOptimism` wrapper lowers into its declaration's handle atom.
        const handle = wrapperHandle(node);
        if (handle !== undefined) reference(path, handle, "wrapper", chain.lookup(handle));
      }
      calls.visit(node, path, chain);
    },
    bindings,
  );
  const facts: NativeModuleFactsV1 = Object.freeze({
    owners: Object.freeze(owners),
    references: Object.freeze(references),
    calls: calls.finish(),
    dynamicImports: Object.freeze(dynamicImports),
  });
  MODULE_FACTS.set(module, facts);
  return facts;
}

/** The local name of the `karst/reactive-data` wrapper a Router declaration was authored through. */
function wrapperHandle(declaration: DeclNode): string | undefined {
  if (RouterQueryDeclaration.is(declaration))
    return RouterQueryDeclaration.liveRefreshHandle(declaration);
  if (RouterActionDeclaration.is(declaration))
    return RouterActionDeclaration.optimismHandle(declaration);
  return undefined;
}

/** Own name, else the `VarDecl` whose whole value (through `as`/`!`) it is, else its `MethodProp` key. */
function ownerName(
  node: DeclNode,
  stack: readonly DeclNode[],
  path: readonly number[],
): string | null {
  if (FuncDecl.is(node)) return FuncDecl.name(node);
  if (ComponentDecl.is(node)) return ComponentDecl.name(node);
  if (InlineServerCallableDecl.is(node)) return InlineServerCallableDecl.name(node);
  if (FunctionExpr.is(node) && FunctionExpr.name(node) !== undefined)
    return FunctionExpr.name(node)!;
  let depth = stack.length - 1;
  while (depth > 0 && (AsExpr.is(stack[depth - 1]!) || NonNull.is(stack[depth - 1]!))) depth -= 1;
  const parent = depth > 0 ? stack[depth - 1]! : undefined;
  if (parent === undefined) return null;
  if (VarDecl.is(parent) && path[depth] === VarDecl.slots.init) {
    const target = VarDecl.target(parent);
    return Ident.is(target) ? Ident.name(target) : null;
  }
  return MethodProp.is(parent) ? MethodProp.key(parent) : null;
}

/**
 * Whether the JSX element at the top of `stack` is returned by its owner: a `Return` reaches it
 * through expressions only, or it is (inside) an arrow's expression body.
 */
function returnedFromOwner(stack: readonly DeclNode[], path: readonly number[]): boolean {
  for (let index = stack.length - 2; index >= 0; index -= 1) {
    const parent = stack[index]!;
    if (Return.is(parent)) return true;
    if (isOwner(parent)) {
      return (
        Arrow.is(parent) &&
        path[index + 1] === Arrow.slots.body &&
        KIND_SCHEMA[stack[index + 1]!.kind].class !== "stmt"
      );
    }
    if (KIND_SCHEMA[parent.kind].class === "stmt") return false;
  }
  return false;
}

/**
 * The binder a `PropRead` reads through. Lowering stores only the prop path: `root` is a `<For>`
 * template binder when one of that name is in scope (template reads win; a component prop of the
 * same name is refused, KST_INVALID_JSX_ATTRIBUTE_OR_CHILD), else a prop of the nearest component, read through its props
 * parameter (`props.root`) or the alias it destructures `root` to.
 */
function propReadBinderName(
  root: string,
  rootBinding: BindingV1 | undefined,
  stack: readonly DeclNode[],
): string {
  if (rootBinding?.kind === "parameter" && isTemplateArrowAt(stack, rootBinding.scope.length - 1))
    return root;
  for (let index = stack.length - 2; index >= 0; index -= 1) {
    const node = stack[index]!;
    if (!ComponentDecl.is(node)) continue;
    const params = ComponentDecl.params(node);
    if (params !== undefined && ComponentPropsParam.is(params))
      return ComponentPropsParam.local(params);
    if (params !== undefined && ComponentParams.is(params)) {
      for (let binding = 0; binding < ComponentParams.bindingCount(params); binding += 1) {
        if (ComponentParams.bindingProp(params, binding) === root)
          return ComponentParams.bindingLocal(params, binding);
      }
    }
    break;
  }
  return root;
}

/** Whether `stack[index]` is a `<For>`-style template arrow: an `Arrow` content child of a template slot. */
function isTemplateArrowAt(stack: readonly DeclNode[], index: number): boolean {
  const arrow = stack[index];
  const parent = index > 0 ? stack[index - 1] : undefined;
  return (
    arrow !== undefined &&
    Arrow.is(arrow) &&
    parent !== undefined &&
    Element.is(parent) &&
    platformSlotOf(Element.tag(parent), "children")?.kind === "template"
  );
}

/** Nearest function-like strict ancestor of `occurrence` in `module` (`[]` = the module). */
function ownerAbove(module: DeclNode, occurrence: readonly number[]): readonly number[] {
  let owner: readonly number[] = NO_OCCURRENCE;
  let node: DeclNode = module;
  for (let depth = 0; depth < occurrence.length - 1; depth += 1) {
    node = childAt(node, occurrence[depth]!);
    if (isOwner(node)) owner = occurrence.slice(0, depth + 1);
  }
  return Object.freeze([...owner]);
}

/**
 * The identity of `binding` in `module`. A declaration's own name inside its body names the same
 * binding as its hoisted name; a `FunctionExpr` self-name is owned by the expression. NF lifts
 * some `const` declarations into their own kinds (an arrow-form component, Router and core action
 * declarations); they stay `variable`s. Type declarations and expression statements bind no value.
 */
function bindingIdentity(module: DeclNode, binding: BindingV1): NativeBindingIdentityV1 | null {
  const identity = (
    kind: NativeBindingIdentityV1["kind"],
    owner: readonly number[],
    parameterIndex: number | null = null,
    parameterPath: NativeParameterPathV1 | null = null,
  ): NativeBindingIdentityV1 => Object.freeze({ kind, owner, parameterIndex, parameterPath });
  const binder = bindingPathV1(binding);
  switch (binding.kind) {
    case "import":
      return identity("import", NO_OCCURRENCE);
    case "const":
    case "let":
    case "loop":
      return identity("variable", ownerAbove(module, binder));
    case "catch":
      return identity("catch", ownerAbove(module, binder));
    case "parameter": {
      const scope = nodeAtPath(module, binding.scope);
      if (scope === undefined) return null;
      const position = parameterPosition(scope, binding);
      return identity(
        "parameter",
        Object.freeze([...binding.scope]),
        position.index,
        position.path,
      );
    }
    case "function": {
      const declaration = nodeAtPath(module, binder);
      if (declaration === undefined) return null;
      if (binding.binder.length === 0 && FunctionExpr.is(declaration))
        return identity("function", Object.freeze([...binder]));
      const kind = declarationBindingKind(declaration);
      return kind === undefined ? null : identity(kind, ownerAbove(module, binder));
    }
    default:
      return null;
  }
}

function declarationBindingKind(
  declaration: DeclNode,
): NativeBindingIdentityV1["kind"] | undefined {
  if (FuncDecl.is(declaration) || InlineServerCallableDecl.is(declaration)) return "function";
  if (ComponentDecl.is(declaration))
    return ComponentDecl.arrow(declaration) ? "variable" : "function";
  if (RouterDeclaration.is(declaration) || CoreActionDecl.is(declaration)) return "variable";
  return undefined;
}

/** A parameter binder's index in its parameter list and static path inside the parameter. */
function parameterPosition(
  scope: DeclNode,
  binding: BindingV1,
): { readonly index: number | null; readonly path: NativeParameterPathV1 | null } {
  if (ComponentDecl.is(scope)) {
    const params = ComponentDecl.params(scope);
    if (params !== undefined && ComponentParams.is(params) && binding.atomIndex !== undefined) {
      return {
        index: 0,
        path: Object.freeze([ComponentParams.bindingProp(params, (binding.atomIndex - 1) / 2)]),
      };
    }
    return { index: 0, path: NO_OCCURRENCE };
  }
  // `[params slot, parameter index, ...path inside the parameter]`.
  const [slot, index, ...inside] = binding.binder;
  if (!FunctionLike.is(scope)) return { index: null, path: null };
  if (slot !== FunctionLike.slots.params || index === undefined) return { index: null, path: null };
  const list = FunctionLike.params(scope);
  if (!ParamList.is(list)) return { index: null, path: null };
  let node: DeclNode = ParamList.param(list, index);
  // The argument index, which call sites compare: a leading `this` parameter takes no argument
  // (`callParams`). `binding.binder` keeps the raw child index.
  const argument = index - (ParamList.paramCount(list) - callParams(list).length);
  const path: (string | number)[] = [];
  for (const step of inside) {
    if (Param.is(node) || RestElementLike(node)) return { index: argument, path: null };
    const child: DeclNode = childAt(node, step);
    if (ObjectPattern.is(node)) {
      if (!PatternProp.is(child)) return { index: argument, path: null };
      path.push(PatternProp.key(child));
    } else if (ArrayPattern.is(node)) {
      if (RestElementLike(child)) return { index: argument, path: null };
      path.push(step);
    } else if (!PatternParam.is(node) && !PatternProp.is(node) && !PatternDefault.is(node)) {
      return { index: argument, path: null };
    }
    node = child;
  }
  return { index: argument, path: Object.freeze(path) };
}

const RestElementLike = (node: { readonly kind: string }): boolean => node.kind === "RestElement";

// ---------------------------------------------------------------------------------------------
// Spans: an issued file's span table (`issuedSpansOfV1`), read by occurrence path. Diagnostic
// locations only; nothing keys identity on them.

/** The span of the node at `occurrence` of an issued file; undefined for a node without a span or a copied file. */
export function nativeSpanOfV1(file: NormFile, occurrence: readonly number[]): SpanV1 | undefined {
  return issuedSpansOfV1(file)?.get(occurrence.join("."));
}

/**
 * The span of the node at `occurrence` or, for a node without a span, of its nearest ancestor with
 * one (the module spans the whole source); undefined only for a file no normalization issued.
 */
export function nativeNearestSpanOfV1(
  file: NormFile,
  occurrence: readonly number[],
): SpanV1 | undefined {
  const spans = issuedSpansOfV1(file);
  if (spans === null) return undefined;
  for (let length = occurrence.length; length > 0; length -= 1) {
    const span = spans.get(occurrence.slice(0, length).join("."));
    if (span !== undefined) return span;
  }
  return spans.get("");
}

/** One occurrence of a file: its canonical node and child-index path, and its position. */
export interface NfOccurrenceV1 {
  readonly file: NormFile;
  readonly node: NormNode;
  readonly path: readonly number[];
  /** The node's span (`nativeSpanOfV1`): undefined for a node without a span or a copied file. */
  readonly span: SpanV1 | undefined;
}

/**
 * The occurrence at `path` of `file`, or undefined when no node is there; a caller holding the
 * node passes it. Readers take positions through it.
 */
export function nfOccurrenceV1(
  file: NormFile,
  path: readonly number[],
  node: NormNode | undefined = nodeAtPath(file.nf, path),
): NfOccurrenceV1 | undefined {
  return node === undefined ? undefined : { file, node, path, span: nativeSpanOfV1(file, path) };
}

/**
 * The 1-based first and last source lines of top-level statement `statement` (its index among the
 * module node's statements) of an issued file; undefined for a copy or a statement without a span.
 * A run-time refusal at module initialization names its statement this way
 * (`initializationSiteOf`).
 */
export function nfStatementLinesV1(
  file: NormFile,
  statement: number,
): { readonly first: number; readonly last: number } | undefined {
  const source = authenticatedAuthoredSourceTextOf(file);
  const span = issuedSpansOfV1(file)?.get(String(statement));
  if (source === null || span === undefined) return undefined;
  const lineAt = (offset: number, from: { line: number; offset: number }): void => {
    for (; from.offset < offset; from.offset += 1) {
      const code = source.charCodeAt(from.offset);
      // CRLF is one break, as TypeScript counts lines.
      if (code === 13 && source.charCodeAt(from.offset + 1) === 10) continue;
      if (code === 10 || code === 13 || code === 0x2028 || code === 0x2029) from.line += 1;
    }
  };
  const at = { line: 1, offset: 0 };
  lineAt(span.start, at);
  const first = at.line;
  lineAt(Math.max(span.start, span.end - 1), at);
  return Object.freeze({ first, last: at.line });
}
