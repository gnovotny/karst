/**
 * Value resolution across project modules: what an expression occurrence
 * names once `const` aliases, imports, re-export hops and package namespace members are followed.
 * Built on the scope chains of `lexical-scope.ts` (every value import is a binding there) and the
 * import nodes' targets. Accepts unhashed protos and hashed NF. Every call takes a caller-owned
 * {@link ResolutionCacheV1}: the scope layer caches only issued nodes, and a pass that resolves
 * many occurrences of the same protos would otherwise rebuild scopes and re-follow alias chains
 * per call (quadratic in module size).
 *
 * The model reports `unresolved` for a free name, an unresolved import target, a missing module, a
 * project namespace import (refused KST_IMPORT_EXPORT_FORM_UNSUPPORTED at lowering) and a cycle; admission owns the refusal
 * (KST_UNRESOLVED_IMPORT for a re-export chain that names no declaration).
 */
import { moduleStatements, type DeclNode } from "./decl-index";
import { Ident, Index, Member, StrLit, VarDecl } from "./generated/nodes.gen";
import { routeImportBindingHopsV1 } from "./import-routing";
import {
  bindingPathV1,
  moduleBindingsV1,
  scopeChainAtV1,
  type BindingV1,
  type ScopeChainV1,
  type ScopeOccurrenceCacheV1,
} from "./lexical-scope";
import { IrError } from "./node";
import { nodeAtPath } from "./schema/walk";

/** The project modules a resolution may read, by canonical path. */
export interface ResolutionProjectV1<N extends DeclNode = DeclNode> {
  moduleAt(path: string): N | undefined;
}

/** The import binding a package value came through: its module and local name. */
export interface PackageImportOriginV1 {
  readonly path: string;
  readonly local: string;
}

export type ResolvedValueV1<N extends DeclNode = DeclNode> =
  | {
      readonly kind: "package-export";
      readonly package: string;
      readonly export: string;
      readonly origin: PackageImportOriginV1;
    }
  | {
      readonly kind: "package-namespace";
      readonly package: string;
      readonly origin: PackageImportOriginV1;
    }
  /** `R[expr]` with a non-literal key on a package namespace `R`. */
  | {
      readonly kind: "package-member-dynamic";
      readonly package: string;
      readonly origin: PackageImportOriginV1;
    }
  /**
   * A declaration (`FuncDecl`, `ComponentDecl`, a `server-export` `VarDecl`, …) or an expression
   * the chain reached. `AsExpr` and `NonNull` are not looked through.
   */
  | {
      readonly kind: "node";
      readonly path: string;
      readonly node: N;
      readonly occurrence: readonly number[];
    }
  /** A `let`, parameter, pattern, loop or catch binding, or a `const` without an initializer. */
  | { readonly kind: "opaque"; readonly path: string; readonly binding: BindingV1 }
  | { readonly kind: "unresolved" };

export interface ValueResolutionV1<N extends DeclNode = DeclNode> {
  readonly value: ResolvedValueV1<N>;
  /** Paths of modules other than the start module whose NF this resolution read (for invalidation). */
  readonly reads: ReadonlySet<string>;
}

/**
 * Caches one pass shares across its resolutions. Valid while the project's modules (`moduleAt`)
 * and the cached nodes do not change: one pass over one set of modules.
 */
export interface ResolutionCacheV1 {
  /** `moduleBindingsV1` per module object. */
  readonly bindings: WeakMap<DeclNode, ReadonlyMap<string, BindingV1>>;
  /** Binders each scope-opening proto exposes to its children. */
  readonly scopes: ScopeOccurrenceCacheV1;
  /** Resolved values of whole-target `const` bindings, per module object and binder path. */
  readonly values: WeakMap<DeclNode, Map<string, ValueResolutionV1<DeclNode>>>;
}

export function resolutionCacheV1(): ResolutionCacheV1 {
  return { bindings: new WeakMap(), scopes: new WeakMap(), values: new WeakMap() };
}

export interface ValueResolutionOptionsV1 {
  /** The scope chain at the start occurrence, as a `walkBindingsV1` visit received it. */
  readonly chain?: ScopeChainV1;
  readonly cache: ResolutionCacheV1;
}

/** Options of a binding or export resolution. */
export interface BindingResolutionOptionsV1 {
  readonly cache: ResolutionCacheV1;
  /**
   * A whole-target `const` whose initializer names nothing the model sees through (an `opaque`
   * binding, an `unresolved` name or member, a dynamic namespace member) names its own
   * initializer instead: `const label = row.name` is the value `row.name`, and an alias of it
   * (`const copy = label`, an import of an exported `label`) names that same initializer.
   * Reference values and export targets read this rule; callee resolution does not (a callee
   * through `const run = row.fn` stays unresolved, `R[k]` a dynamic package member).
   */
  readonly ownInitializer?: boolean;
}

const UNRESOLVED = Object.freeze({ kind: "unresolved" as const });

/** Nested `const` alias hops one resolution follows before it refuses. */
export const MAX_VALUE_RESOLUTION_DEPTH = 256;

/** An alias chain deeper than {@link MAX_VALUE_RESOLUTION_DEPTH}; callers refuse with their own code. */
export class ValueResolutionDepthError extends Error {
  constructor(readonly path: string) {
    super(`value resolution: alias chain in ${path} exceeds ${MAX_VALUE_RESOLUTION_DEPTH} hops`);
    this.name = "ValueResolutionDepthError";
  }
}

class Resolution<N extends DeclNode> {
  reads = new Set<string>();
  private depth = 0;
  private readonly visited = new Set<string>();

  constructor(
    private readonly project: ResolutionProjectV1<N>,
    private readonly cache: ResolutionCacheV1,
    private readonly ownInitializer = false,
  ) {}

  private bindingsOf(module: N): ReadonlyMap<string, BindingV1> {
    let bindings = this.cache.bindings.get(module);
    if (bindings === undefined) {
      bindings = moduleBindingsV1(module);
      this.cache.bindings.set(module, bindings);
    }
    return bindings;
  }

  private module(path: string): N | undefined {
    this.reads.add(path);
    return this.project.moduleAt(path);
  }

  /** The value at `occurrence` of module `path`; `chain` is the scope chain there when known. */
  at(path: string, occurrence: readonly number[], chain?: ScopeChainV1): ResolvedValueV1<N> {
    const module = this.module(path);
    if (module === undefined) return UNRESOLVED;
    const key = `${path}\0${occurrence.join(",")}`;
    if (this.visited.has(key)) return UNRESOLVED;
    this.visited.add(key);
    const node = nodeAtPath(module, occurrence) as N | undefined;
    if (node === undefined) {
      throw new IrError(
        "KST_MALFORMED_WIRE_INPUT",
        `value resolution: occurrence [${occurrence.join(",")}] leaves ${path}`,
      );
    }
    if (Ident.is(node)) {
      const binding = (
        chain ?? scopeChainAtV1(module, occurrence, this.bindingsOf(module), this.cache.scopes)
      ).lookup(Ident.name(node));
      return binding === undefined ? UNRESOLVED : this.binding(path, module, binding);
    }
    if (Member.is(node)) {
      return this.member(
        this.at(path, [...occurrence, Member.slots.object], chain),
        Member.name(node),
      );
    }
    if (Index.is(node)) {
      const object = this.at(path, [...occurrence, Index.slots.object], chain);
      const key = Index.index(node);
      if (StrLit.is(key)) return this.member(object, StrLit.value(key));
      return object.kind === "package-namespace"
        ? { kind: "package-member-dynamic", package: object.package, origin: object.origin }
        : UNRESOLVED;
    }
    return { kind: "node", path, node, occurrence };
  }

  private member(object: ResolvedValueV1<N>, name: string): ResolvedValueV1<N> {
    return object.kind === "package-namespace"
      ? { kind: "package-export", package: object.package, export: name, origin: object.origin }
      : UNRESOLVED;
  }

  /** The value `binding` of module `path` names. */
  binding(path: string, module: N, binding: BindingV1): ResolvedValueV1<N> {
    switch (binding.kind) {
      case "import": {
        const { target, imported } = binding.import!;
        if (target.kind === "package") {
          const origin = { path, local: binding.name };
          return imported === "*"
            ? { kind: "package-namespace", package: target.target, origin }
            : { kind: "package-export", package: target.target, export: imported, origin };
        }
        // A project namespace import is refused at lowering (KST_IMPORT_EXPORT_FORM_UNSUPPORTED).
        return target.kind === "project" && imported !== "*"
          ? this.export(target.target, imported)
          : UNRESOLVED;
      }
      // A function's or class's value is its declaration.
      case "function":
      case "class": {
        const occurrence = bindingPathV1(binding);
        return { kind: "node", path, node: nodeAtPath(module, occurrence) as N, occurrence };
      }
      case "const":
      case "let":
      case "var": {
        // Only an `Ident` that is the whole `VarDecl` target names the declaration.
        const occurrence = bindingPathV1(binding);
        const declarationPath = occurrence.slice(0, -1);
        const declaration = nodeAtPath(module, declarationPath) as N | undefined;
        if (
          declaration === undefined ||
          !VarDecl.is(declaration) ||
          occurrence.at(-1) !== VarDecl.slots.target
        ) {
          return { kind: "opaque", path, binding };
        }
        // A `"use server"` module's export is a server function at run time whatever its
        // declaration kind.
        if (VarDecl.serverExport(declaration))
          return { kind: "node", path, node: declaration, occurrence: declarationPath };
        // Only a `const` aliases its initializer.
        if (binding.kind !== "const" || VarDecl.init(declaration) === undefined)
          return { kind: "opaque", path, binding };
        const init = [...declarationPath, VarDecl.slots.init];
        return this.memoized(path, module, declarationPath, () => {
          const value = this.at(path, init);
          return this.ownInitializer &&
            (value.kind === "opaque" ||
              value.kind === "unresolved" ||
              value.kind === "package-member-dynamic")
            ? { kind: "node", path, node: nodeAtPath(module, init) as N, occurrence: init }
            : value;
        });
      }
      default:
        return { kind: "opaque", path, binding };
    }
  }

  /**
   * The value of the `const` at `declarationPath` of `module`, computed once per cache: an alias
   * chain is followed once however many occurrences read it. The reads it made are replayed.
   */
  private memoized(
    path: string,
    module: N,
    declarationPath: readonly number[],
    compute: () => ResolvedValueV1<N>,
  ): ResolvedValueV1<N> {
    let values = this.cache.values.get(module);
    if (values === undefined) {
      values = new Map();
      this.cache.values.set(module, values);
    }
    // The two rules differ on a `const` and its aliases: each keeps its own entries.
    const key = `${this.ownInitializer ? "own:" : ""}${declarationPath.join(",")}`;
    const hit = values.get(key) as ValueResolutionV1<N> | undefined;
    if (hit !== undefined) {
      for (const read of hit.reads) this.reads.add(read);
      return hit.value;
    }
    if (this.depth >= MAX_VALUE_RESOLUTION_DEPTH) throw new ValueResolutionDepthError(path);
    const outer = this.reads;
    const inner = new Set<string>();
    this.reads = inner;
    this.depth += 1;
    let value: ResolvedValueV1<N>;
    try {
      value = compute();
    } finally {
      this.depth -= 1;
      this.reads = outer;
      for (const read of inner) outer.add(read);
    }
    values.set(key, { value, reads: inner });
    return value;
  }

  /** Exported `name` of project module `path`, routed through re-export hops. */
  export(path: string, name: string): ResolvedValueV1<N> {
    const { declaring, hops } = routeImportBindingHopsV1(path, name, (hop) =>
      this.project.moduleAt(hop),
    );
    for (const hop of hops) this.reads.add(hop);
    if (declaring === null) return UNRESOLVED;
    const module = this.module(declaring);
    if (module === undefined) return UNRESOLVED;
    // `export default` flags one top-level `FuncDecl` or `ComponentDecl` (it binds its own name).
    if (name === "default") {
      const index = moduleStatements(module).findIndex(
        (statement) => statement.defaultExport === true,
      );
      return index < 0
        ? UNRESOLVED
        : {
            kind: "node",
            path: declaring,
            node: nodeAtPath(module, [index]) as N,
            occurrence: [index],
          };
    }
    const binding = this.bindingsOf(module).get(name);
    if (
      binding === undefined ||
      binding.kind === "import" ||
      nodeAtPath(module, binding.binder.slice(0, 1))?.exported !== true
    ) {
      return UNRESOLVED;
    }
    return this.binding(declaring, module, binding);
  }
}

function finish<N extends DeclNode>(
  resolution: Resolution<N>,
  start: string,
  value: ResolvedValueV1<N>,
): ValueResolutionV1<N> {
  resolution.reads.delete(start);
  return { value, reads: resolution.reads };
}

/**
 * The value the expression at `occurrence` (a child-index path from the module root) of project
 * module `path` names. Rules: an `Ident` resolves through its scope chain (a whole-target
 * `server-export` `VarDecl` of any declaration kind is the value; another whole-target `const`
 * follows its initializer; a function
 * name is its declaration; a package import is a package export or namespace; a project import is
 * the exporting module's declaration); `Member` and string-keyed `Index` select a package
 * namespace member; any other node is itself the value.
 */
export function resolveValueV1<N extends DeclNode>(
  project: ResolutionProjectV1<N>,
  path: string,
  occurrence: readonly number[],
  options: ValueResolutionOptionsV1,
): ValueResolutionV1<N> {
  const resolution = new Resolution(project, options.cache);
  return finish(resolution, path, resolution.at(path, occurrence, options.chain));
}

/** The value `binding` (visible in project module `path`) names, by the `Ident` rule of {@link resolveValueV1}. */
export function resolveBindingV1<N extends DeclNode>(
  project: ResolutionProjectV1<N>,
  path: string,
  binding: BindingV1,
  options: BindingResolutionOptionsV1,
): ValueResolutionV1<N> {
  const resolution = new Resolution(project, options.cache, options.ownInitializer);
  const module = project.moduleAt(path);
  return finish(
    resolution,
    path,
    module === undefined ? UNRESOLVED : resolution.binding(path, module, binding),
  );
}

/** Whether the expression at `occurrence` resolves to export `name` of package `pkg`. */
export function referencesPackageExportV1<N extends DeclNode>(
  project: ResolutionProjectV1<N>,
  path: string,
  occurrence: readonly number[],
  pkg: string,
  name: string,
  options: ValueResolutionOptionsV1,
): boolean {
  const { value } = resolveValueV1(project, path, occurrence, options);
  return value.kind === "package-export" && value.package === pkg && value.export === name;
}

/** The value of exported `name` of project module `path`, routed through re-export hops. */
export function resolveExportV1<N extends DeclNode>(
  project: ResolutionProjectV1<N>,
  path: string,
  name: string,
  options: BindingResolutionOptionsV1,
): ValueResolutionV1<N> {
  const resolution = new Resolution(project, options.cache, options.ownInitializer);
  return finish(resolution, path, resolution.export(path, name));
}
