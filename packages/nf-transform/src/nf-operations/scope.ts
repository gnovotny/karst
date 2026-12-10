/**
 * Path-aware lexical references for collision and capture checks. The walk
 * follows `collectFreeReferences` (binding Idents are not references,
 * ComponentParams binds, RefWire is structural) and adds JSX component heads,
 * which name a binding through an Element tag atom instead of an Ident, and
 * the names type nodes use (the type walker).
 */
import {
  childCount,
  childAt,
  collectScopeBindings,
  COMPILED_HANDLER_GLOBAL_IDENT_NAMES,
  declarationLocalNames,
  declaredTypeParamNamesForChild,
  DETERMINISTIC_STDLIB_GLOBAL_NAMES,
  forEachRuntimeChild,
  forEachTypeName,
  isTypeEdgeChild,
  jsxDirectiveNameV1,
  sharedLexicalBindingsForChild,
  moduleImportLocalsOf,
  moduleBindingsV1,
  nodeAtPath,
  paramListBindingNames,
  resolutionCacheV1,
  resolveBindingV1,
  scopeChainAtV1,
  PINNED_OPEN_CLIENT_AMBIENT_NAMES,
  type NormNode,
} from "@karst/nf-core";
import { workCount } from "@karst/crypto/work";

import {
  ArrayPattern,
  Arrow,
  Attr,
  Block,
  Case,
  ClassDecl,
  EnumDecl,
  CollectionDecl,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  ComputedName,
  Default,
  Element,
  ForOf,
  Ident,
  ImportDecl,
  InterfaceDecl,
  NamespaceImportDecl,
  ObjectPattern,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  PropRead,
  RestElement,
  TypeAliasDecl,
  TypeQuery,
  TypeRef,
  VarDecl,
} from "@karst/nf-core/nodes";

import { LANGUAGE_VALUE_IDENTS } from "../language-value-idents";
import { collectionDeclarationCall } from "../decl-shape";

/**
 * Library and host globals the normalizer resolves a free read to. A read of
 * one of these names is bound (to the global), never "resolves to nothing".
 */
export function isKnownGlobal(name: string): boolean {
  return (
    DETERMINISTIC_STDLIB_GLOBAL_NAMES.has(name) ||
    PINNED_OPEN_CLIENT_AMBIENT_NAMES.has(name) ||
    COMPILED_HANDLER_GLOBAL_IDENT_NAMES.has(name) ||
    LANGUAGE_VALUE_IDENTS.has(name)
  );
}

import { statementsOf, type Path, type Plain } from "./tree";
import { isPrefix, pathsOfId, samePath } from "./tree";
import type { NormFile } from "../project";
import type { NfNodeHandleV1, NfOperationDiagnosticV1 } from "./types";
import { NfOperationRefusal, refuseNf, refuseStaleHandle } from "./refusal";

export interface ReferenceSite {
  readonly name: string;
  /**
   * Path of the Ident, of the Element whose tag names the binding, of the `use:<name>` directive
   * `Attr` whose name does, or of the `TypeRef`, `TypeQuery` or `ComputedName` whose first name
   * segment it is.
   */
  readonly path: Path;
  /**
   * Path of the node whose scope binds the name; `[]` is the module scope.
   * `import` when only an import binds it; null when nothing in the module does.
   */
  readonly binder: Path | "import" | null;
  /**
   * `type` for a type reference, which resolves among type parameters, module types and imports
   * and never to a value; `value` otherwise, `typeof` and computed member names included.
   */
  readonly namespace: "value" | "type";
  /** The site is below a type edge. */
  readonly inType: boolean;
  /**
   * A `PropRead`, reported only when asked for (`referenceSites` `propReads`): `name` is the
   * template parameter or the component parameter local that the read goes through.
   */
  readonly prop?: true;
}

interface Scope {
  readonly names: ReadonlySet<string>;
  readonly path: Path;
}

/**
 * The type names a module binds at its scope: its type aliases, interfaces, classes and enums. A
 * class or enum binds its name in both namespaces.
 */
export function moduleTypeNames(module: Plain): ReadonlySet<string> {
  return new Set(
    statementsOf(module).flatMap((node) =>
      TypeAliasDecl.is(node)
        ? [TypeAliasDecl.name(node)]
        : InterfaceDecl.is(node)
          ? [InterfaceDecl.name(node)]
          : ClassDecl.is(node)
            ? [ClassDecl.name(node)]
            : EnumDecl.is(node)
              ? [EnumDecl.name(node)]
              : [],
    ),
  );
}

/**
 * The type names the statement lists around `path` declare (a `type` or `interface` below the
 * module), each mapped to the innermost list declaring it. No reference site binds one: the walk
 * resolves a type name among type parameters, module types and imports, so a site naming a block
 * type has `binder: null` (BACKLOG #1492). An operation that moves such a site refuses unless the
 * same list declares the name around its new place.
 */
export function enclosingBlockTypes(root: Plain, path: Path): ReadonlyMap<string, Path> {
  const types = new Map<string, Path>();
  for (let depth = 1; depth < path.length; depth += 1) {
    const at = path.slice(0, depth);
    const node = nodeAtPath(root, at);
    const statements =
      node === undefined
        ? []
        : Block.is(node)
          ? Block.statements(node)
          : Case.is(node)
            ? Case.statements(node)
            : Default.is(node)
              ? Default.statements(node)
              : [];
    for (const statement of statements) {
      if (TypeAliasDecl.is(statement)) types.set(TypeAliasDecl.name(statement), at);
      else if (InterfaceDecl.is(statement)) types.set(InterfaceDecl.name(statement), at);
    }
  }
  return types;
}

/** Names a statement declares, type aliases included (they share the collision namespace). */
export function declaredNames(node: Plain): readonly string[] {
  const typeName = TypeAliasDecl.is(node)
    ? TypeAliasDecl.name(node)
    : InterfaceDecl.is(node)
      ? InterfaceDecl.name(node)
      : null;
  if (typeName !== null) return typeName === undefined ? [] : [typeName];
  if (ImportDecl.is(node) || NamespaceImportDecl.is(node)) return [];
  return declarationLocalNames(node as never);
}

/**
 * The atoms of a reference site's node renamed to `to`, where its spelling of the binding is
 * the whole first atom or, for a JSX head, its root, or for a directive the name after `use:`.
 * Name-segment nodes (`TypeRef`, `TypeQuery`, `ComputedName`) keep their later segments.
 */
export function renamedReferenceAtoms(node: Plain, to: string): readonly string[] {
  if (Element.is(node)) {
    const tag = Element.tag(node);
    return Element.withTag(node, `${to}${tag.slice(tagBindingRoot(tag)!.length)}`);
  }
  if (Attr.is(node)) return Attr.withName(node, `use:${to}`);
  if (Ident.is(node)) return Ident.withName(node, to);
  if (PropRead.is(node)) return PropRead.withRoot(node, to);
  if (TypeRef.is(node)) return TypeRef.withSegment(node, 0, to);
  if (TypeQuery.is(node)) return TypeQuery.withSegment(node, 0, to);
  if (ComputedName.is(node)) return ComputedName.withSegment(node, 0, to);
  throw new Error(`renamedReferenceAtoms: a ${node.kind} is not a reference site`);
}

/** The JSX head root that a tag atom names as a binding, if it names one. */
export function tagBindingRoot(tag: string | undefined): string | undefined {
  if (tag === undefined) return undefined;
  const root = tag.split(".", 1)[0]!;
  return tag.includes(".") || /^[A-Z_$]/u.test(root) ? root : undefined;
}

/**
 * Each module tree's walk: every site, `PropRead`s included, with a name no scope binds left at
 * `binder: null`. A tree is never mutated (`tree.ts`: an edit rebuilds the path to the change), so
 * the walk of one root serves every caller and every import set.
 */
const MODULE_SITES = new WeakMap<Plain, readonly ReferenceSite[]>();

/**
 * Every reference in `module`, resolved. Below a type edge the type walker reports the names type
 * nodes use: a type reference resolves among enclosing type parameters, module types and imports,
 * a `typeof` or computed member name among values like an `Ident`. A name a binder inside the type
 * subtree binds (a signature's parameters and type parameters, `infer`, a mapped key) is no site.
 * A name no scope binds resolves to `import` when `importLocals` has it. Calls on one tree share
 * the site objects; the array is the caller's.
 */
export function referenceSites(
  module: Plain,
  importLocals: ReadonlySet<string>,
  propReads = false,
): ReferenceSite[] {
  const sites: ReferenceSite[] = [];
  for (const site of moduleReferenceSites(module)) {
    if (site.prop === true && !propReads) continue;
    sites.push(
      site.binder === null && importLocals.has(site.name) ? { ...site, binder: "import" } : site,
    );
  }
  return sites;
}

/**
 * The binder of the first non-`PropRead` site of `module` named `name` at `path`, as
 * `referenceSites` reports it when `importLocal` says whether `name` is an import local; undefined
 * when there is no such site. One lookup without the caller's copy of every site.
 */
export function referenceSiteBinder(
  module: Plain,
  name: string,
  path: Path,
  importLocal: boolean,
): ReferenceSite["binder"] | undefined {
  for (const site of moduleReferenceSites(module)) {
    if (site.prop === true || site.name !== name || !samePath(site.path, path)) continue;
    return site.binder === null && importLocal ? "import" : site.binder;
  }
  return undefined;
}

function moduleReferenceSites(module: Plain): readonly ReferenceSite[] {
  let walked = MODULE_SITES.get(module);
  if (walked === undefined) {
    walked = walkReferenceSites(module);
    MODULE_SITES.set(module, walked);
  }
  return walked;
}

function walkReferenceSites(module: Plain): readonly ReferenceSite[] {
  const sites: ReferenceSite[] = [];
  // The open `<For>` template parameters, innermost last, and the enclosing component's locals.
  const templates: (readonly string[])[] = [];
  let componentLocal: (root: string) => string | undefined = () => undefined;
  const moduleScope: Scope = {
    // Import locals are no module bindings here; `referenceSites` resolves them as `import`.
    names: declaredModuleBindings(module),
    path: [],
  };
  const scopes: Scope[] = [moduleScope];
  const moduleTypes: Scope = { names: moduleTypeNames(module), path: [] };
  const typeScopes: Scope[] = [moduleTypes];
  const resolve = (name: string): Path | null => {
    for (let at = scopes.length - 1; at >= 0; at -= 1)
      if (scopes[at]!.names.has(name)) return scopes[at]!.path;
    return null;
  };
  const resolveType = (name: string): Path | null => {
    for (let at = typeScopes.length - 1; at >= 0; at -= 1) {
      if (typeScopes[at]!.names.has(name)) return typeScopes[at]!.path;
    }
    return null;
  };
  const reference = (name: string, path: Path): void => {
    sites.push({ name, path: [...path], binder: resolve(name), namespace: "value", inType: false });
  };
  /** Enter child `index` of `parent` with the value and type names `parent` opens for it. */
  const within = (parent: Plain, path: Path, index: number, visit: () => void): void => {
    const opened = sharedLexicalBindingsForChild(parent as never, index);
    const typeNames = declaredTypeParamNamesForChild(parent, index);
    if (opened.size !== 0) scopes.push({ names: opened, path });
    if (typeNames.length !== 0) typeScopes.push({ names: new Set(typeNames), path });
    try {
      visit();
    } finally {
      if (opened.size !== 0) scopes.pop();
      if (typeNames.length !== 0) typeScopes.pop();
    }
  };
  /** Every type-edge child of `node`: the type walker's uses, resolved in the scope at the edge. */
  const typeEdges = (node: Plain, path: number[]): void => {
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isTypeEdgeChild(node, index)) continue;
      within(node, path, index, () =>
        forEachTypeName(node, index, (use) => {
          if (use.boundBy !== undefined) return;
          sites.push({
            name: use.name,
            path: [...path, index, ...use.path],
            binder: use.namespace === "value" ? resolve(use.name) : resolveType(use.name),
            namespace: use.namespace,
            inType: true,
          });
        }),
      );
    }
  };

  const walkBindingTarget = (target: Plain, path: number[]): void => {
    // Pattern element lists start at child 0, so a list index is the child index.
    if (ArrayPattern.is(target)) {
      for (let index = 0; index < ArrayPattern.elementCount(target); index += 1) {
        walkBindingTarget(ArrayPattern.element(target, index), [...path, index]);
      }
    } else if (ObjectPattern.is(target)) {
      for (let index = 0; index < ObjectPattern.propertyCount(target); index += 1) {
        walkBindingTarget(ObjectPattern.property(target, index), [...path, index]);
      }
    } else if (PatternProp.is(target)) {
      walkBindingTarget(PatternProp.target(target), [...path, PatternProp.slots.target]);
      const value = PatternProp.default(target);
      if (value !== undefined) walk(value, [...path, PatternProp.slots.default], false);
    } else if (PatternDefault.is(target)) {
      walkBindingTarget(PatternDefault.target(target), [...path, PatternDefault.slots.target]);
      walk(PatternDefault.default(target), [...path, PatternDefault.slots.default], false);
    } else if (RestElement.is(target)) {
      walkBindingTarget(RestElement.target(target), [...path, RestElement.slots.target]);
    }
  };
  const walkParam = (param: Plain, path: number[]): void => {
    typeEdges(param, path);
    if (Param.is(param)) {
      const value = Param.default(param);
      if (value !== undefined) walk(value, [...path, Param.slots.default], false);
    } else if (PatternParam.is(param)) {
      walkBindingTarget(PatternParam.pattern(param), [...path, PatternParam.slots.pattern]);
      const value = PatternParam.default(param);
      if (value !== undefined) walk(value, [...path, PatternParam.slots.default], false);
    }
  };
  const walkChild = (
    parent: Plain,
    path: number[],
    index: number,
    binding: boolean,
    visit?: (child: Plain, path: number[]) => void,
  ): void => {
    // Type-edge children are walked once per node, by `typeEdges`.
    if (index >= childCount(parent) || isTypeEdgeChild(parent, index)) return;
    const child = childAt(parent, index);
    within(parent, path, index, () =>
      (visit ?? ((node, at) => walk(node, at, binding)))(child, [...path, index]),
    );
  };
  function walk(node: Plain, path: number[], binding: boolean): void {
    if (Ident.is(node)) {
      if (!binding) reference(Ident.name(node), path);
      return;
    }
    if (PropRead.is(node)) {
      const root = PropRead.root(node);
      const name = templates.some((names) => names.includes(root)) ? root : componentLocal(root);
      if (name !== undefined)
        sites.push({
          name,
          path: [...path],
          binder: resolve(name),
          namespace: "value",
          inType: false,
          prop: true,
        });
      return;
    }
    typeEdges(node, path);
    if (ComponentParams.is(node) || ComponentPropsParam.is(node)) return;
    if (ComponentDecl.is(node)) {
      const outer = componentLocal;
      const params = ComponentDecl.params(node);
      const locals = new Map(
        params !== undefined && ComponentParams.is(params)
          ? Array.from(
              { length: ComponentParams.bindingCount(params) },
              (_, at) =>
                [
                  ComponentParams.bindingProp(params, at),
                  ComponentParams.bindingLocal(params, at),
                ] as const,
            )
          : [],
      );
      componentLocal =
        params !== undefined && ComponentPropsParam.is(params)
          ? () => ComponentPropsParam.local(params)
          : (root) => locals.get(root);
      try {
        for (let index = 0; index < childCount(node); index += 1)
          walkChild(node, path, index, false);
      } finally {
        componentLocal = outer;
      }
      return;
    }
    if (ParamList.is(node)) {
      // Parameters start at child 0, so a list index is the child index.
      for (let index = 0; index < ParamList.paramCount(node); index += 1) {
        walkParam(ParamList.param(node, index), [...path, index]);
      }
      return;
    }
    if (ForOf.is(node)) {
      walkChild(node, path, ForOf.slots.target, true, walkBindingTarget);
      walkChild(node, path, ForOf.slots.iterable, false);
      walkChild(node, path, ForOf.slots.body, false);
      return;
    }
    if (VarDecl.is(node)) {
      walkChild(node, path, VarDecl.slots.target, true, walkBindingTarget);
      const collection = collectionDeclarationCall(node);
      if (collection === undefined || !CollectionDecl.is(collection))
        walkChild(node, path, VarDecl.slots.init, false);
      else {
        // The canonical callee is a compiler marker, not an authored reference.
        const initPath = [...path, VarDecl.slots.init];
        walkChild(collection, initPath, CollectionDecl.slots.name, false);
        walkChild(collection, initPath, CollectionDecl.slots.fields, false);
        if (CollectionDecl.options(collection) !== undefined)
          walkChild(collection, initPath, CollectionDecl.slots.options, false);
      }
      return;
    }
    if (Element.is(node)) {
      const root = tagBindingRoot(Element.tag(node));
      if (root !== undefined) reference(root, path);
      // The RefWire is structural: never a reference.
      for (let index = 0; index < Element.attrCount(node); index += 1) {
        const attr = Element.attr(node, index);
        const attrPath = [...path, ...Element.attrPath(node, index)];
        if (Attr.is(attr)) {
          // A directive reads its binding (`use:tip` calls `tip`).
          const directive = jsxDirectiveNameV1(Attr.name(attr));
          if (directive !== undefined) reference(directive, attrPath);
          walk(Attr.value(attr), [...attrPath, Attr.slots.value], false);
        } else walk(attr, attrPath, false);
      }
      const template = Element.tag(node) === "For";
      for (let index = 0; index < Element.contentChildCount(node); index += 1) {
        const slot = Element.contentChildSlot(node, index);
        const child = childAt(node, slot);
        const params =
          template && Arrow.is(child)
            ? paramListBindingNames(Arrow.params(child) as never)
            : undefined;
        if (params !== undefined) templates.push(params);
        try {
          walkChild(node, path, slot, false);
        } finally {
          if (params !== undefined) templates.pop();
        }
      }
      return;
    }
    for (let index = 0; index < childCount(node); index += 1) walkChild(node, path, index, false);
  }
  for (let index = 0; index < childCount(module); index += 1) walkChild(module, [], index, false);
  return sites;
}

/** `namesBoundWithin` of each module statement; a tree is never mutated. */
const STATEMENT_NAMES = new WeakMap<Plain, ReadonlySet<string>>();

/**
 * Every name bound anywhere in the module by a declaration, parameter, pattern or loop. A
 * runtime-analysis walker: names below a type edge (signature parameters) are not runtime bindings.
 */
export function namesBoundAnywhere(module: Plain): ReadonlySet<string> {
  // `namesBoundWithin(module)`, reusing each statement's names while the statement is unchanged:
  // an edit rebuilds only the statements on its path.
  const names = new Set(declaredNames(module));
  forEachRuntimeChild(module, (child, index) => {
    for (const name of sharedLexicalBindingsForChild(module as never, index)) names.add(name);
    let within = STATEMENT_NAMES.get(child);
    if (within === undefined) {
      within = namesBoundWithin(child);
      STATEMENT_NAMES.set(child, within);
    }
    for (const name of within) names.add(name);
  });
  for (const name of declaredModuleBindings(module)) names.add(name);
  return names;
}

/**
 * Every name `node` and the code below it bind: its own declared names, and each name a scope it
 * or a descendant opens binds (a function's parameters and self-name included). Runtime-analysis
 * walker, as `namesBoundAnywhere`.
 */
export function namesBoundWithin(node: Plain): Set<string> {
  const names = new Set<string>();
  const visit = (current: Plain): void => {
    for (const name of declaredNames(current)) names.add(name);
    forEachRuntimeChild(current, (child, index) => {
      for (const name of sharedLexicalBindingsForChild(current as never, index)) names.add(name);
      visit(child);
    });
  };
  visit(node);
  return names;
}

/** The module scope's bindings without the locals of its import statements. */
function declaredModuleBindings(module: Plain): Set<string> {
  const names = collectScopeBindings(module as never);
  for (const name of moduleImportLocalsOf(module as never) ?? []) names.delete(name);
  return names;
}

/** Each issued module's JSX component heads: the reference sites an Element's tag names. */
const JSX_MOUNT_SITES = new WeakMap<
  NormNode,
  readonly { readonly site: ReferenceSite; readonly node: NormNode }[]
>();

/**
 * `module`'s JSX component heads, as `uniqueNfJsxReferenceV1` reads them. An issued tree never
 * changes, so each module is walked once; an edited module is a new tree.
 */
function jsxMountSites(
  module: NormNode,
): readonly { readonly site: ReferenceSite; readonly node: NormNode }[] {
  let mounts = JSX_MOUNT_SITES.get(module);
  if (mounts === undefined) {
    workCount("nf.jsx-reference.modules-walked");
    mounts = referenceSites(module, new Set(moduleImportLocalsOf(module) ?? [])).flatMap((site) => {
      const node = nodeAtPath(module, site.path)!;
      return Element.is(node) && Element.tag(node) === site.name ? [{ site, node }] : [];
    });
    JSX_MOUNT_SITES.set(module, mounts);
  }
  return mounts;
}

export type NfUniqueJsxReferenceV1 =
  | { readonly kind: "none" }
  | { readonly kind: "unique"; readonly target: NfNodeHandleV1 }
  | { readonly kind: "multiple"; readonly targets: readonly NfNodeHandleV1[] }
  | { readonly kind: "refused"; readonly diagnostic: NfOperationDiagnosticV1 };

/** Resolved JSX mounts outside the supplied owned declarations, never a spelling census. */
export function uniqueNfJsxReferenceV1(input: {
  readonly files: readonly NormFile[];
  readonly target: NfNodeHandleV1;
  readonly exclude?: readonly NfNodeHandleV1[];
}): NfUniqueJsxReferenceV1 {
  try {
    const files = new Map(input.files.map((file) => [file.path, file]));
    const occurrence = (handle: NfNodeHandleV1): Path => {
      const file = files.get(handle.path);
      if (file === undefined) return refuseStaleHandle(0, handle.path, handle.id);
      const paths =
        handle.occurrence === undefined ? pathsOfId(file.nf, handle.id) : [handle.occurrence];
      if (paths.length === 0 || nodeAtPath(file.nf, paths[0]!)?.id !== handle.id) {
        return refuseStaleHandle(0, handle.path, handle.id);
      }
      if (paths.length !== 1)
        return refuseNf("ambiguous-node", handle.path, "the target needs an exact occurrence");
      return paths[0]!;
    };
    const targetPath = occurrence(input.target);
    const excluded = (input.exclude ?? []).map((handle) => ({
      path: handle.path,
      occurrence: occurrence(handle),
    }));
    const project = { moduleAt: (path: string) => files.get(path)?.nf };
    const cache = resolutionCacheV1();
    const targets: NfNodeHandleV1[] = [];
    for (const file of [...input.files].sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    )) {
      const mounts = jsxMountSites(file.nf);
      if (mounts.length === 0) continue;
      const bindings = moduleBindingsV1(file.nf);
      for (const { site, node } of mounts) {
        if (
          excluded.some(
            (handle) => handle.path === file.path && isPrefix(handle.occurrence, site.path),
          )
        )
          continue;
        const binding = scopeChainAtV1(file.nf, site.path, bindings, cache.scopes).lookup(
          site.name,
        );
        if (binding === undefined) continue;
        const { value } = resolveBindingV1(project, file.path, binding, { cache });
        if (
          value.kind === "node" &&
          value.path === input.target.path &&
          samePath(value.occurrence, targetPath)
        ) {
          targets.push({ kind: "node", path: file.path, id: node.id, occurrence: site.path });
        }
      }
    }
    return targets.length === 0
      ? { kind: "none" }
      : targets.length === 1
        ? { kind: "unique", target: targets[0]! }
        : { kind: "multiple", targets };
  } catch (error) {
    if (error instanceof NfOperationRefusal)
      return {
        kind: "refused",
        diagnostic: {
          code: error.code,
          message: error.message,
          repair: error.repair,
        },
      };
    throw error;
  }
}
