/**
 * The project reference analysis of one binding: every site
 * that uses the binding across project modules, and every site that might use it but cannot be
 * proven to. A binding is its declaring module, the node opening its scope, its name and its
 * namespace. Sites resolve through the lexical scope chain (`referenceSites`) and, across modules,
 * through import and re-export edges (`routeImportBindingV1`), never through value resolution: a
 * `const` alias is a use of its initializer's binding, not that binding.
 *
 * Admission already closes the other ways a name can reach a module: project namespace imports and
 * star exports (KST_IMPORT_EXPORT_FORM_UNSUPPORTED), dynamic imports of modules with re-exports (KST_IMPORT_EXPORT_FORM_UNSUPPORTED), unresolved
 * project imports and unbound value names (KST_UNRESOLVED_IMPORT), renamed exports and default re-exports
 * (`normalize.ts`), and Router wrapper handles other than the reactive-data package's (KST_UNSUPPORTED_SOURCE_FORM). A local
 * export list and `export default Name` are folded into the declaration's flags, so the
 * declaration site stands for them.
 */
import {
  childAt,
  childCount,
  DEFAULT_EXPORT_NAME,
  lexicalBindingOccurrencesForChild,
  moduleBindingsV1,
  nodeAtPath,
  resolveProjectSpecifier,
  routeImportBindingV1,
  walkBindingsV1,
  type ScopeChainV1,
  isAssignmentWriteSlot,
} from "@karst/nf-core";
import {
  Arrow,
  Await,
  Call,
  ClassDecl,
  EnumDecl,
  ComponentDecl,
  ComputedPatternProp,
  DynamicImport,
  Element,
  FuncDecl,
  FunctionLike,
  Ident,
  ImportDecl,
  ImportType,
  InlineServerCallableDecl,
  InterfaceDecl,
  Member,
  New,
  ObjectPattern,
  PatternProp,
  RestElement,
  StrLit,
  TaggedTemplate,
  TypeAliasDecl,
  VarDecl,
} from "@karst/nf-core/nodes";

import { authenticatedAuthoredSourceTextOf, type NormFile } from "../project";
import { nativeNearestSpanOfV1 } from "../native-facts";
import { importLocalsOfRoot } from "./imports";
import { moduleTypeNames, referenceSites } from "./scope";
import { samePath, statementsOf, type Path, type Plain } from "./tree";

export type NfReferenceNamespaceV1 = "value" | "type";

/**
 * A binding: `path` is its declaring module, `scope` the occurrence of the node whose scope binds
 * it (`[]` for the module scope). Type bindings are module-scope type aliases and interfaces. A
 * class is a value binding whose uses include its type uses.
 */
export interface NfBindingRefV1 {
  readonly path: string;
  readonly scope: Path;
  readonly name: string;
  readonly namespace: NfReferenceNamespaceV1;
}

/**
 * - `declaration`: the binder. `import`: an import binding of the target, or a destructured key of
 *   an awaited `import()`. `re-export`: an exported import binding naming it.
 * - `jsx`: an element tag. `call`: a call, `new` or tagged-template callee. `write`: an assignment
 *   or update target. `type`: a use below a type edge, `typeof` and `import("…").Name` included.
 * - `value`: any other read, a `const` alias's initializer and a written member of an awaited
 *   `import()` included.
 */
export type NfReferenceSiteKindV1 =
  | "declaration"
  | "import"
  | "re-export"
  | "jsx"
  | "call"
  | "write"
  | "type"
  | "value";

export interface NfReferenceSiteV1 {
  /** The module holding the site. */
  readonly path: string;
  /** The node: the binder, the `Ident`, the `Element`, the import statement, the type node. */
  readonly occurrence: Path;
  readonly kind: NfReferenceSiteKindV1;
  /**
   * The site's spelling is the binding's name and changes with a rename. False for a use through
   * an aliased or default import's local, and for an import of the default export.
   */
  readonly renamed: boolean;
  /** `import` and `re-export`: the binding's index in the import statement. */
  readonly binding?: number;
  /** A `PropRead` that reads the binding (a component parameter local or a `<For>` binder). */
  readonly prop?: true;
}

/**
 * - `unresolved`: a type name spelled like an exported binding resolves to nothing. Admission
 *   refuses an unbound value name (KST_UNRESOLVED_IMPORT).
 * - `dynamic-import`: an `import()` of the declaring module whose namespace is used other than by
 *   awaiting it and destructuring or reading written names, or by Solid's `lazy`.
 * - `computed-dynamic-import`: an `import()` whose specifier is not a string literal.
 * - `import-type-namespace`: `typeof import("…")` of the declaring module, without a qualifier.
 * - `merged-name`: an import of a name the declaring module binds in both namespaces.
 */
export type NfUnprovenReasonV1 =
  | "unresolved"
  | "dynamic-import"
  | "computed-dynamic-import"
  | "import-type-namespace"
  | "merged-name";

export interface NfUnprovenSiteV1 {
  readonly path: string;
  readonly occurrence: Path;
  readonly reason: NfUnprovenReasonV1;
}

export interface NfProjectReferencesV1 {
  /** Every proven use, in module path order, then walk order within a module. */
  readonly sites: readonly NfReferenceSiteV1[];
  readonly unproven: readonly NfUnprovenSiteV1[];
}

/** One import binding of a module that names the target: its local and whether its spelling is tied. */
interface TargetImport {
  readonly renamed: boolean;
}

/**
 * Every use of `target` across `files`, and every site that cannot be proven not to use it. `files`
 * holds every project module; a binding that is not exported is only searched in its own module.
 * Throws when `target` names no binding of its module.
 */
export function projectReferencesV1(input: {
  readonly files: readonly NormFile[];
  readonly target: NfBindingRefV1;
}): NfProjectReferencesV1 {
  const { target } = input;
  const files = new Map(input.files.map((file) => [file.path, file]));
  const moduleAt = (path: string) => files.get(path)?.nf;
  const declaring = files.get(target.path);
  if (declaring === undefined) throw new Error(`projectReferencesV1: no module ${target.path}`);
  const declaration = declarationOccurrence(declaring.nf, target);
  if (declaration === undefined) {
    throw new Error(
      `projectReferencesV1: ${target.path} binds no ${target.namespace} ${JSON.stringify(target.name)} at [${target.scope.join(",")}]`,
    );
  }
  // A class or enum binds its name in both namespaces: a type use is a use of the same binding.
  const declaringNode = nodeAtPath(declaring.nf as Plain, declaration)!;
  const bothNamespaces =
    target.scope.length === 0 && (ClassDecl.is(declaringNode) || EnumDecl.is(declaringNode));
  const inNamespace = (namespace: NfReferenceNamespaceV1): boolean =>
    bothNamespaces || namespace === target.namespace;
  const exportNames = target.scope.length === 0 ? moduleExportNames(declaring.nf, target) : [];
  // A module-scope name the declaring module also binds, exported, in the other namespace.
  const merged =
    exportNames.length !== 0 &&
    moduleExportNames(declaring.nf, {
      ...target,
      namespace: target.namespace === "value" ? "type" : "value",
    }).length !== 0;

  const selfScope = selfNamedScope(declaring.nf as Plain, declaration, target);

  const sites: NfReferenceSiteV1[] = [];
  const unproven: NfUnprovenSiteV1[] = [];
  sites.push({ path: target.path, occurrence: declaration, kind: "declaration", renamed: true });
  // Interfaces of one name merge into one binding: each later declaration is a binder too.
  if (InterfaceDecl.is(nodeAtPath(declaring.nf as Plain, declaration)!)) {
    statementsOf(declaring.nf as Plain).forEach((statement, index) => {
      if (
        index !== declaration[0] &&
        InterfaceDecl.is(statement) &&
        InterfaceDecl.name(statement) === target.name
      )
        sites.push({ path: target.path, occurrence: [index], kind: "declaration", renamed: true });
    });
  }

  const scanned =
    exportNames.length === 0
      ? [declaring]
      : [...input.files].sort((left, right) =>
          left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
        );
  for (const file of scanned) {
    const module = file.nf as Plain;
    const own = file.path === target.path;
    // Import statements: the bindings that name the target, and its re-exports.
    const targetImports = new Map<string, TargetImport>();
    statementsOf(module).forEach((statement, index) => {
      if (!ImportDecl.is(statement) || ImportDecl.targetKind(statement) !== "project") return;
      for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
        const imported = ImportDecl.bindingImported(statement, at);
        if (
          !exportNames.includes(imported) ||
          routeImportBindingV1(ImportDecl.target(statement), imported, moduleAt) !== target.path
        )
          continue;
        const renamed = imported === target.name;
        if (merged) {
          unproven.push({ path: file.path, occurrence: [index], reason: "merged-name" });
        } else if (statement.exported === true) {
          sites.push({
            path: file.path,
            occurrence: [index],
            kind: "re-export",
            renamed,
            binding: at,
          });
        } else {
          sites.push({
            path: file.path,
            occurrence: [index],
            kind: "import",
            renamed,
            binding: at,
          });
          const local = ImportDecl.bindingLocal(statement, at);
          targetImports.set(local, { renamed: renamed && local === imported });
        }
      }
    });
    const bindings = moduleBindingsV1(module as never);
    const moduleTypes = moduleTypeNames(module);
    const resolvesToTarget = (
      name: string,
      binder: Path | "import" | null,
      namespace: NfReferenceNamespaceV1,
    ): TargetImport | undefined => {
      if (!inNamespace(namespace) || binder === null) return undefined;
      // `referenceSites` may resolve a module-scope value name that an import binds to the module scope.
      if (
        binder === "import" ||
        (binder.length === 0 && namespace === "value" && bindings.get(name)?.kind === "import")
      ) {
        return targetImports.get(name);
      }
      if (binder.length === 0 && namespace === "type" && !moduleTypes.has(name)) return undefined;
      if (!own || name !== target.name) return undefined;
      return samePath(binder, target.scope) ||
        (selfScope !== undefined && samePath(binder, selfScope))
        ? { renamed: true }
        : undefined;
    };

    for (const site of referenceSites(module, importLocalsOfRoot(module), true)) {
      const use = resolvesToTarget(site.name, site.binder, site.namespace);
      if (use !== undefined) {
        sites.push({
          path: file.path,
          occurrence: site.path,
          kind: site.inType ? "type" : siteKind(module, site.path),
          renamed: use.renamed,
          ...(site.prop === true ? { prop: true as const } : {}),
        });
      } else if (
        site.binder === null &&
        site.namespace === "type" &&
        exportNames.includes(site.name) &&
        !own
      ) {
        unproven.push({ path: file.path, occurrence: site.path, reason: "unresolved" });
      }
    }

    if (exportNames.length === 0) continue;
    walkBindingsV1(module as never, (node, path, chain) => {
      if (DynamicImport.is(node)) {
        dynamicImportUses(
          module,
          file.path,
          path,
          node as Plain,
          chain,
          files,
          target,
          exportNames,
          sites,
          unproven,
        );
      }
    });
    importTypeUses(module, file.path, moduleAt, target, inNamespace, exportNames, sites, unproven);
  }
  return { sites, unproven };
}

/** A declaration that binds its own name inside its scope as well as in the enclosing one. */
/**
 * A function, component or inline server callable declaration binds its own name in the scope it
 * opens, beside its parameters: a recursive read resolves there and is a use. A parameter or prop
 * local of the same name shadows the self-name, so a read of it is not. The declaration's
 * occurrence when its scope binds `target`'s name only as the self-name; undefined otherwise.
 */
function selfNamedScope(
  module: Plain,
  declaration: Path,
  target: NfBindingRefV1,
): Path | undefined {
  if (target.namespace !== "value") return undefined;
  const node = nodeAtPath(module, declaration);
  if (
    node === undefined ||
    !(FuncDecl.is(node) || ComponentDecl.is(node) || InlineServerCallableDecl.is(node))
  )
    return undefined;
  // The body sees the declaration's whole scope: its parameters and its self-name.
  const body = ComponentDecl.is(node) ? ComponentDecl.slots.body : FunctionLike.slots.body;
  const binders = lexicalBindingOccurrencesForChild(node as never, body).filter(
    (binder) => binder.name === target.name,
  );
  return binders.length === 1 && binders[0]!.occurrencePath.length === 0 ? declaration : undefined;
}

/**
 * The binder occurrence of `target` in `module`, or undefined when it binds no such name. For
 * merged interfaces, the first declaration.
 */
function declarationOccurrence(module: Plain, target: NfBindingRefV1): Path | undefined {
  if (target.namespace === "type") {
    if (target.scope.length !== 0) return undefined;
    const index = statementsOf(module).findIndex(
      (node) =>
        (TypeAliasDecl.is(node) && TypeAliasDecl.name(node) === target.name) ||
        (InterfaceDecl.is(node) && InterfaceDecl.name(node) === target.name),
    );
    return index < 0 ? undefined : [index];
  }
  if (target.scope.length === 0) {
    const binding = moduleBindingsV1(module as never).get(target.name);
    return binding === undefined || binding.kind === "import"
      ? undefined
      : [...binding.scope, ...binding.binder];
  }
  const scope = nodeAtPath(module, target.scope);
  if (scope === undefined) return undefined;
  for (let index = 0; index < childCount(scope); index += 1) {
    const occurrence = lexicalBindingOccurrencesForChild(scope as never, index).find(
      (binder) => binder.name === target.name,
    );
    if (occurrence !== undefined) return [...target.scope, ...occurrence.occurrencePath];
  }
  return undefined;
}

/** The names a module-scope binding is exported under: its own name, `default`, both or none. */
function moduleExportNames(module: Plain, target: NfBindingRefV1): readonly string[] {
  const occurrence = declarationOccurrence(module, target);
  if (occurrence === undefined) return [];
  const statement = childAt(module as never, occurrence[0]!) as Plain;
  const names: string[] = [];
  if (statement.exported === true) names.push(target.name);
  if (statement.defaultExport === true) names.push(DEFAULT_EXPORT_NAME);
  return names;
}

/** The authored source and the offset where the basis node at `occurrence` (or its nearest spanned ancestor) starts. */
function siteStart(
  file: NormFile | undefined,
  occurrence: Path,
): { readonly source: string; readonly start: number } | undefined {
  if (file === undefined) return undefined;
  const source = authenticatedAuthoredSourceTextOf(file);
  const span = nativeNearestSpanOfV1(file, occurrence);
  return source === null || span === undefined ? undefined : { source, start: span.start };
}

/**
 * The 1-based source line of the basis node at `occurrence`, or of its nearest spanned ancestor
 * (`nativeNearestSpanOfV1`); 0 when the file has no authenticated source. For refusals that name
 * sites.
 */
export function nfSiteLineV1(file: NormFile | undefined, occurrence: Path): number {
  const at = siteStart(file, occurrence);
  if (at === undefined) return 0;
  let line = 1;
  for (
    let next = at.source.indexOf("\n");
    next >= 0 && next < at.start;
    next = at.source.indexOf("\n", next + 1)
  )
    line += 1;
  return line;
}

/**
 * `nfSiteLineV1` for many sites of one file (an element page): the file's line breaks are found
 * once, and each site's line is a search among them. A single site scans with `nfSiteLineV1`, which
 * allocates nothing. Only `\n` breaks a line, as the Files viewer splits rows, so a CRLF
 * line is one line and a lone CR none; offsets are UTF-16 units on both sides.
 */
export function nfSiteLinesV1(file: NormFile | undefined): (occurrence: Path) => number {
  const source = file === undefined ? null : authenticatedAuthoredSourceTextOf(file);
  if (source === null) return () => 0;
  const breaks: number[] = [];
  for (let at = source.indexOf("\n"); at >= 0; at = source.indexOf("\n", at + 1)) breaks.push(at);
  return (occurrence) => {
    const span = nativeNearestSpanOfV1(file!, occurrence);
    if (span === undefined) return 0;
    // The line is one more than the breaks before the start.
    let low = 0;
    let high = breaks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (breaks[middle]! < span.start) low = middle + 1;
      else high = middle;
    }
    return low + 1;
  };
}

/** The text of the line `nfSiteLineV1` names, without its line break; undefined when the file has no authenticated source. */
export function nfSiteLineTextV1(file: NormFile | undefined, occurrence: Path): string | undefined {
  const at = siteStart(file, occurrence);
  if (at === undefined) return undefined;
  const begin = at.start === 0 ? 0 : at.source.lastIndexOf("\n", at.start - 1) + 1;
  const end = at.source.indexOf("\n", at.start);
  return at.source.slice(begin, end < 0 ? at.source.length : end).replace(/\r$/u, "");
}

/** The project modules an operation reads, by path, and the site forms its refusals name. */
export interface NfProjectFilesV1 {
  readonly files: readonly NormFile[];
  readonly at: ReadonlyMap<string, NormFile>;
  /** `<path>:<line>` of a basis node. */
  line(path: string, occurrence: Path): string;
  /** A refusal site: the basis node's module, line and `kind`. */
  site(
    path: string,
    occurrence: Path,
    kind: string,
  ): { readonly path: string; readonly line: number; readonly kind: string };
}

export function nfProjectFilesV1(files: readonly NormFile[]): NfProjectFilesV1 {
  const at = new Map(files.map((file) => [file.path, file]));
  return {
    files,
    at,
    line: (path, occurrence) => `${path}:${nfSiteLineV1(at.get(path), occurrence)}`,
    site: (path, occurrence, kind) => ({
      path,
      line: nfSiteLineV1(at.get(path), occurrence),
      kind,
    }),
  };
}

/** The kind of a runtime reference site at `path`. */
function siteKind(module: Plain, path: Path): NfReferenceSiteKindV1 {
  const node = nodeAtPath(module, path)!;
  if (Element.is(node)) return "jsx";
  const parent = nodeAtPath(module, path.slice(0, -1))!;
  const slot = path[path.length - 1];
  if (
    (Call.is(parent) && slot === Call.slots.callee) ||
    (New.is(parent) && slot === New.slots.callee) ||
    (TaggedTemplate.is(parent) && slot === TaggedTemplate.slots.tag)
  )
    return "call";
  if (isAssignmentWriteSlot(parent, slot)) return "write";
  return "value";
}

/**
 * The uses of an `import()` at `path`. Proven: a string specifier of another module, an awaited
 * namespace read by a written member or destructured by written keys, or `lazy(() => import(…))`,
 * which reads only `default`. Anything else that loads the declaring module is unproven.
 */
function dynamicImportUses(
  module: Plain,
  modulePath: string,
  path: Path,
  node: Plain,
  chain: ScopeChainV1,
  files: ReadonlyMap<string, NormFile>,
  target: NfBindingRefV1,
  exportNames: readonly string[],
  sites: NfReferenceSiteV1[],
  unproven: NfUnprovenSiteV1[],
): void {
  const specifier = DynamicImport.specifier(node as never) as Plain;
  if (!StrLit.is(specifier)) {
    unproven.push({ path: modulePath, occurrence: path, reason: "computed-dynamic-import" });
    return;
  }
  const resolved = resolveProjectSpecifier(modulePath, StrLit.value(specifier), {
    has: (key: string) => files.has(key),
  });
  if (resolved.kind !== "resolved" || resolved.path !== target.path) return;
  if (isSolidLazyBody(module, path, chain)) {
    if (exportNames.includes(DEFAULT_EXPORT_NAME)) {
      sites.push({ path: modulePath, occurrence: path, kind: "value", renamed: false });
    }
    return;
  }
  const awaited = nodeAtPath(module, path.slice(0, -1));
  if (path.length >= 2 && awaited !== undefined && Await.is(awaited)) {
    const awaitPath = path.slice(0, -1);
    const holder = nodeAtPath(module, awaitPath.slice(0, -1))!;
    const slot = awaitPath[awaitPath.length - 1];
    if (Member.is(holder) && slot === Member.slots.object) {
      const name = Member.name(holder);
      if (exportNames.includes(name)) {
        sites.push({
          path: modulePath,
          occurrence: awaitPath.slice(0, -1),
          kind: "value",
          renamed: name === target.name,
        });
      }
      return;
    }
    if (VarDecl.is(holder) && slot === VarDecl.slots.init) {
      const pattern = VarDecl.target(holder) as Plain;
      if (ObjectPattern.is(pattern)) {
        const patternPath = [...awaitPath.slice(0, -1), VarDecl.slots.target];
        for (let index = 0; index < ObjectPattern.propertyCount(pattern); index += 1) {
          const property = ObjectPattern.property(pattern, index) as Plain;
          if (ComputedPatternProp.is(property) || RestElement.is(property)) {
            unproven.push({
              path: modulePath,
              occurrence: [...patternPath, index],
              reason: "dynamic-import",
            });
          } else if (PatternProp.is(property) && exportNames.includes(PatternProp.key(property))) {
            sites.push({
              path: modulePath,
              occurrence: [...patternPath, index],
              kind: "import",
              renamed: PatternProp.key(property) === target.name,
            });
          }
        }
        return;
      }
    }
  }
  unproven.push({ path: modulePath, occurrence: path, reason: "dynamic-import" });
}

/** The `import()` at `path` is the expression body of the only argument of `solid-js`'s `lazy`. */
function isSolidLazyBody(module: Plain, path: Path, chain: ScopeChainV1): boolean {
  if (path.length < 3 || path[path.length - 1] !== Arrow.slots.body) return false;
  const call = nodeAtPath(module, path.slice(0, -2))!;
  if (
    !Call.is(call) ||
    Call.argCount(call) !== 1 ||
    Call.arg(call, 0) !== nodeAtPath(module, path.slice(0, -1))
  )
    return false;
  const callee = Call.callee(call);
  if (!Ident.is(callee)) return false;
  const binding = chain.lookup(Ident.name(callee));
  return (
    binding?.import?.target.kind === "package" &&
    binding.import.target.target === "solid-js" &&
    binding.import.imported === "lazy"
  );
}

/** `import("…").Name` and `typeof import("…").Name` type nodes naming the target. */
function importTypeUses(
  module: Plain,
  modulePath: string,
  moduleAt: (path: string) => Plain | undefined,
  target: NfBindingRefV1,
  inNamespace: (namespace: NfReferenceNamespaceV1) => boolean,
  exportNames: readonly string[],
  sites: NfReferenceSiteV1[],
  unproven: NfUnprovenSiteV1[],
): void {
  const walk = (node: Plain, path: Path): void => {
    if (ImportType.is(node) && ImportType.targetKind(node) === "project") {
      const first = ImportType.segmentCount(node) === 0 ? undefined : ImportType.segment(node, 0);
      const namespace: NfReferenceNamespaceV1 =
        ImportType.mode(node) === "typeof" ? "value" : "type";
      if (first === undefined) {
        // `typeof import("…")` types the module's value namespace; no type binding is in it.
        if (target.namespace === "value" && ImportType.target(node) === target.path) {
          unproven.push({ path: modulePath, occurrence: path, reason: "import-type-namespace" });
        }
      } else if (
        inNamespace(namespace) &&
        exportNames.includes(first) &&
        routeImportBindingV1(ImportType.target(node), first, moduleAt as never) === target.path
      ) {
        sites.push({
          path: modulePath,
          occurrence: path,
          kind: "type",
          renamed: first === target.name,
        });
      }
    }
    for (let index = 0; index < childCount(node as never); index += 1) {
      walk(childAt(node as never, index) as Plain, [...path, index]);
    }
  };
  walk(module, []);
}
