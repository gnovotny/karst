/**
 * Project declaration index.
 *
 * This module is deliberately structural and depends only on graph's generic
 * byte-ordering primitive: service and runtime can build the same index from
 * admitted NF files without importing one another.
 */

import { canonicalBytewiseCompare } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";

import { bindingNames } from "./binding-names";
import type { NormKind } from "./generated/kinds.gen";
import {
  ArrayLit,
  ClassDecl,
  EnumDecl,
  ComponentDecl,
  CoreActionDecl,
  FuncDecl,
  ImportDecl,
  InlineServerCallableDecl,
  InterfaceDecl,
  Module,
  NamespaceImportDecl,
  ObjectLit,
  Prop,
  RouterDeclaration,
  TypeAliasDecl,
  VarDecl,
} from "./generated/nodes.gen";
import { IrError } from "./node";
import { isProjectSpecifier, resolveSpecifier } from "./project-path";
import type { NodeLike } from "./schema/node-family";

/** Minimum NF shape needed by declaration indexing and capture planning. */
export interface DeclNode {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly DeclNode[];
  readonly id?: string;
  readonly exported?: true;
  readonly defaultExport?: true;
}

/**
 * The top-level statements of a module root (a project file's NF, a proto, a linked view). Every
 * such root is a `Module`; any other root is malformed input and throws KST_MALFORMED_WIRE_INPUT.
 */
export function moduleStatements<N extends NodeLike>(module: N): readonly N["children"][number][] {
  if (!Module.is(module))
    throw new IrError("KST_MALFORMED_WIRE_INPUT", `expected a Module root, got ${module.kind}`);
  return Module.statements(module);
}

const moduleTypeScopeNames = new WeakMap<object, ReadonlySet<string>>();

/**
 * The names a module binds at its scope in the type namespace: its type aliases, interfaces,
 * classes and enums, and every import local (an import can bind a type). A type declared below
 * module top level may not reuse one (`nestedTypeShadowMessageV1`).
 */
export function moduleTypeScopeNamesV1(module: NodeLike): ReadonlySet<string> {
  const cached = moduleTypeScopeNames.get(module);
  if (cached !== undefined) return cached;
  const names = new Set<string>();
  for (const statement of moduleStatements(module) as readonly DeclNode[]) {
    if (TypeAliasDecl.is(statement)) names.add(TypeAliasDecl.name(statement));
    else if (InterfaceDecl.is(statement)) names.add(InterfaceDecl.name(statement));
    else if (ClassDecl.is(statement)) names.add(ClassDecl.name(statement));
    else if (EnumDecl.is(statement)) names.add(EnumDecl.name(statement));
    else if (ImportDecl.is(statement)) {
      if (statement.exported === true) continue;
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1)
        names.add(ImportDecl.bindingLocal(statement, index));
    } else if (NamespaceImportDecl.is(statement) && statement.exported !== true)
      names.add(NamespaceImportDecl.local(statement));
  }
  moduleTypeScopeNames.set(module, names);
  return names;
}

/**
 * A type alias or interface below module top level resolves only in its block, and no reader
 * models block type scopes: each resolves a type name among type parameters, module types and
 * imports. So a nested type may not reuse a module-scope type name, and every such reader stays
 * exact.
 */
export function nestedTypeShadowMessageV1(name: string): string {
  return `a type declared below module top level may not reuse the module-scope type name ${name}; rename one of them`;
}

/** Declaration identity inside a project: the declaring module and the declared name. */
export interface DeclKey {
  readonly modulePath: string;
  readonly localName: string;
}

export type InitializerClass = "closed-literal" | "element" | "function" | "other";
export type VariableBindingKind = "const" | "let" | null;

/** All capture-relevant facts about one top-level NF declaration. */
export interface DeclRecord {
  readonly key: DeclKey;
  readonly ownerPath: string;
  readonly localName: string;
  readonly declKind: string;
  readonly exported: boolean;
  readonly bindingKind: VariableBindingKind;
  readonly initializerClass: InitializerClass;
  readonly declaration: DeclNode;
  /** Zero-based declaration position in its owning admitted module, when known. */
  readonly sourceOrder?: number;
  /** `<path>#<name>` for every top-level declaration, exported or private. */
  readonly runtimeIdentity: string;
}

export interface DeclImport {
  readonly local: string;
  readonly imported: string;
  /** False only for an authenticated current unresolved project binding. */
  readonly resolved?: boolean;
  /**
   * The routed specifier of the module that declares `imported`, relative to the importing
   * module. A project specifier must resolve to an indexed module that exports `imported`: an
   * unresolvable one is a forged or stale manifest and throws. A specifier naming something
   * outside the project (`karst/db`, `zod`, `node:fs`) is SKIPPED: it names a module, not a
   * project declaration, so there is no `DeclKey` to bind.
   */
  readonly specifier: string;
}

/** Project specifier syntax; owned by `./project-path.ts`, re-exported for index callers. */
export { isProjectSpecifier };

/**
 * Predicate for {@link planCaptures}: a local bound by a non-project import
 * that is NOT a reserved `@karst/` capability. Those stay inert until
 * the capability lane gives them an origin. Undefined when the file has none.
 */
export function resolvedImportLocalPredicate(
  imports: ReadonlyArray<{
    readonly local: string;
    readonly specifier?: string;
    readonly resolved?: boolean;
  }>,
): ((name: string) => boolean) | undefined {
  const locals = new Set<string>();
  for (const binding of imports) {
    if (binding.resolved === false) {
      locals.add(binding.local);
      continue;
    }
    if (binding.specifier === undefined || isProjectSpecifier(binding.specifier)) continue;
    if (binding.specifier.startsWith("@karst/")) continue;
    locals.add(binding.local);
  }
  if (locals.size === 0) return undefined;
  return (name: string): boolean => locals.has(name);
}

const SOLID_JS_PRIMITIVE_IMPORTS: ReadonlySet<string> = new Set([
  "createMemo",
  "createSignal",
  "createOptimistic",
  "createEffect",
]);

/**
 * Exact installed `solid-js` primitive import facts for one module.
 *
 * `exportOfLocal` maps every named primitive local onto its exported name,
 * including aliases. `namespaceLocals` are
 * `import * as Solid from "solid-js"` bindings; member access is resolved by
 * the capture classifier, not by this name set.
 */
export interface SolidPrimitiveImportFacts {
  readonly namespaceLocals: ReadonlySet<string>;
  readonly exportOfLocal: ReadonlyMap<string, string>;
}

/** Exact native Solid primitive constructor locals, including aliases and namespaces. */
export function solidPrimitiveImportFacts(
  imports: ReadonlyArray<{
    readonly local: string;
    readonly imported: string;
    readonly specifier?: string;
  }>,
): SolidPrimitiveImportFacts | undefined {
  const exportOfLocal = new Map<string, string>();
  const namespaceLocals = new Set<string>();
  for (const binding of imports) {
    if (binding.specifier !== "solid-js") continue;
    if (binding.imported === "*") namespaceLocals.add(binding.local);
    else if (SOLID_JS_PRIMITIVE_IMPORTS.has(binding.imported)) {
      exportOfLocal.set(binding.local, binding.imported);
    }
  }
  if (exportOfLocal.size === 0 && namespaceLocals.size === 0) return undefined;
  return Object.freeze({
    namespaceLocals,
    exportOfLocal,
  });
}

export interface DeclModule {
  readonly path: string;
  readonly module: DeclNode;
  readonly imports?: readonly DeclImport[];
}

/** Exact current export addressed by a source-local retained import. */
export interface DeclExternalExport {
  readonly modulePath: string;
  readonly exportedName: string;
  readonly localName: string;
  readonly declaration: DeclNode;
  /** Authenticated imports of the declaration's owning external module. */
  readonly imports?: readonly DeclImport[];
}

/**
 * The canonical index shape. `decls.get` compares DeclKeys by value, not
 * object identity, so callers may use a freshly constructed DeclKey.
 *
 * No table is keyed by a bare exported name: two modules may export one name, and an
 * import binds the export of the module it names.
 */
export interface DeclIndex {
  readonly decls: ReadonlyMap<DeclKey, DeclRecord>;
  /** Module path to its top-level declarations by local name. */
  readonly locals: ReadonlyMap<string, ReadonlyMap<string, DeclKey>>;
  /** Importing module path to its project import locals, each bound to the declaration it names. */
  readonly imports: ReadonlyMap<string, ReadonlyMap<string, DeclKey>>;
  /** Module path to the declarations it exports, by exported name. */
  readonly moduleExports: ReadonlyMap<string, ReadonlyMap<string, DeclKey>>;
}

/**
 * The host route path of a server callable. A declared server function's
 * callable id is its declaration identity `<module path>#<local name>`; `#` starts a URL fragment,
 * so its route path is `<module path>/<local name>`. An identifier holds no `#`, `/` or `.`, so
 * the split at the last `#` is exact; a module path ends in a file extension, so the path's last
 * segment is the name and no other callable id maps to the same string. Every other callable id
 * (a function-level directive's content id) holds no `#` and is its own route path.
 */
export function serverRoutePathOf(callableId: string): string {
  const separator = callableId.lastIndexOf("#");
  return separator < 0
    ? callableId
    : `${callableId.slice(0, separator)}/${callableId.slice(separator + 1)}`;
}

/** The declaration module `modulePath` exports as `exportedName`, if any. */
export function exportedDeclKey(
  index: DeclIndex,
  modulePath: string,
  exportedName: string,
): DeclKey | undefined {
  return index.moduleExports.get(modulePath)?.get(exportedName);
}

/**
 * Declaration kinds whose direct-Module exportedness is part of NF identity.
 * This is the one syntax predicate shared by wire validation and consumers;
 * project-level name/index checks remain the declaration index's concern.
 */
const EXPORTABLE_DECLARATION_KINDS: ReadonlySet<string> = new Set([
  "VarDecl",
  "FuncDecl",
  // Split kind: InlineServerFunction stays out (an expression, never an exported declaration).
  "InlineServerCallableDecl",
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
  "ComponentDecl",
  "TypeAliasDecl",
  "InterfaceDecl",
  "ClassDecl",
  "EnumDecl",
]);

export function isExportableDeclaration(node: Pick<DeclNode, "kind">): boolean {
  return EXPORTABLE_DECLARATION_KINDS.has(node.kind);
}

const textEncoder = new TextEncoder();
// oxlint-disable-next-line eslint/no-control-regex -- the ASCII range starts at U+0000
const NON_ASCII = /[^\x00-\x7f]/;

function utf8ByteLength(value: string): number {
  return NON_ASCII.test(value) ? textEncoder.encode(value).length : value.length;
}

/** Injective internal encoding for structural DeclKey lookup. */
export function canonicalDeclKey(key: DeclKey): string {
  const pathBytes = utf8ByteLength(key.modulePath);
  const nameBytes = utf8ByteLength(key.localName);
  return `${pathBytes}:${key.modulePath}${nameBytes}:${key.localName}`;
}

/** One module's records in canonical key order, by local name too. */
interface DeclChunk {
  readonly path: string;
  /** The module's key prefix: every key of the module starts with it, and it starts no other's. */
  readonly prefix: string;
  readonly entries: readonly (readonly [DeclKey, DeclRecord])[];
  readonly byName: ReadonlyMap<string, DeclRecord>;
}

function declChunk(path: string, records: readonly (readonly [DeclKey, DeclRecord])[]): DeclChunk {
  // Each key is spelled once, not once per comparison.
  const keyed = records
    .map((entry) => [canonicalDeclKey(entry[0]), entry] as const)
    .sort(([a], [b]) => canonicalBytewiseCompare(a, b));
  return Object.freeze({
    path,
    prefix: `${utf8ByteLength(path)}:${path}`,
    entries: Object.freeze(keyed.map(([, entry]) => entry)),
    byName: new Map(records.map(([key, record]) => [key.localName, record])),
  });
}

/**
 * Declarations by structural key, iterated in `canonicalDeclKey` order. A key is its module's
 * prefix and its name's suffix, and no module's prefix starts another's, so that order is the
 * modules' in prefix order, each in its own key order: a module's chunk is built once with its part
 * and the map holds the chunks.
 */
class StructuralDeclMap implements ReadonlyMap<DeclKey, DeclRecord> {
  readonly #chunks: readonly DeclChunk[];
  readonly #byPath: ReadonlyMap<string, DeclChunk>;
  readonly size: number;

  /** `chunks` name distinct paths. */
  constructor(chunks: readonly DeclChunk[]) {
    this.#chunks = Object.freeze(
      [...chunks].sort((a, b) => canonicalBytewiseCompare(a.prefix, b.prefix)),
    );
    this.#byPath = new Map(chunks.map((chunk) => [chunk.path, chunk]));
    this.size = chunks.reduce((sum, chunk) => sum + chunk.entries.length, 0);
  }

  get(key: DeclKey): DeclRecord | undefined {
    return this.#byPath.get(key.modulePath)?.byName.get(key.localName);
  }

  has(key: DeclKey): boolean {
    return this.get(key) !== undefined;
  }

  forEach(
    callbackfn: (value: DeclRecord, key: DeclKey, map: ReadonlyMap<DeclKey, DeclRecord>) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this.entries()) callbackfn.call(thisArg, value, key, this);
  }

  *entries(): MapIterator<[DeclKey, DeclRecord]> {
    for (const chunk of this.#chunks) for (const [key, value] of chunk.entries) yield [key, value];
  }

  *keys(): MapIterator<DeclKey> {
    for (const [key] of this.entries()) yield key;
  }

  *values(): MapIterator<DeclRecord> {
    for (const [, value] of this.entries()) yield value;
  }

  [Symbol.iterator](): MapIterator<[DeclKey, DeclRecord]> {
    return this.entries();
  }

  get [Symbol.toStringTag](): string {
    return "StructuralDeclMap";
  }
}

const CLOSED_LITERAL_KINDS: ReadonlySet<string> = new Set([
  "Missing",
  "StrLit",
  "NumLit",
  "BoolLit",
  "NullLit",
]);

/** IR syntax classification only; evaluation of the value remains runtime-owned. */
export function classifyInitializer(node: DeclNode | undefined): InitializerClass {
  if (node?.kind === "Element") return "element";
  if (node?.kind === "Arrow" || node?.kind === "FunctionExpr") return "function";
  if (node === undefined) return "other";
  if (CLOSED_LITERAL_KINDS.has(node.kind)) return "closed-literal";
  if (ArrayLit.is(node)) {
    return ArrayLit.elements(node).every((child) => classifyInitializer(child) === "closed-literal")
      ? "closed-literal"
      : "other";
  }
  if (ObjectLit.is(node)) {
    // A method (`MethodProp`) is a function value, never a closed literal, so `Prop.is` excluding
    // it changes nothing.
    return ObjectLit.properties(node).every(
      (prop) => Prop.is(prop) && classifyInitializer(Prop.value(prop)) === "closed-literal",
    )
      ? "closed-literal"
      : "other";
  }
  return "other";
}

/**
 * The declared name of a kind that names itself. Not a fallthrough: a kind
 * absent here and not VarDecl contributes no names, even when it carries a
 * name-like atom. That is the lock — a grammar kind the reader has not been
 * taught cannot hide behind the Ident-atom stub. The anonymous inline server
 * function (`InlineServerFunction`) names nothing.
 */
const declaredName = (declaration: DeclNode): string | undefined =>
  FuncDecl.is(declaration)
    ? FuncDecl.name(declaration)
    : ComponentDecl.is(declaration)
      ? ComponentDecl.name(declaration)
      : InlineServerCallableDecl.is(declaration)
        ? InlineServerCallableDecl.name(declaration)
        : CoreActionDecl.is(declaration)
          ? CoreActionDecl.name(declaration)
          : RouterDeclaration.is(declaration)
            ? RouterDeclaration.name(declaration)
            : ClassDecl.is(declaration)
              ? ClassDecl.name(declaration)
              : EnumDecl.is(declaration)
                ? EnumDecl.name(declaration)
                : undefined;

/**
 * The index of a named declaration's name atom, the atom its name tokens spell (name rows): the
 * kinds `declaredName` reads (a class among them), type aliases and interfaces. Undefined for any
 * other kind; a `VarDecl` names its bindings in its target.
 */
export function declarationNameAtomV1(declaration: NodeLike): number | undefined {
  const node = declaration as DeclNode;
  return FuncDecl.is(node)
    ? FuncDecl.nameAtom(node)
    : ComponentDecl.is(node)
      ? ComponentDecl.nameAtom(node)
      : InlineServerCallableDecl.is(node)
        ? InlineServerCallableDecl.nameAtom(node)
        : CoreActionDecl.is(node)
          ? CoreActionDecl.nameAtom(node)
          : RouterDeclaration.is(node)
            ? RouterDeclaration.nameAtom(node)
            : TypeAliasDecl.is(node)
              ? TypeAliasDecl.nameAtom(node)
              : InterfaceDecl.is(node)
                ? InterfaceDecl.nameAtom(node)
                : ClassDecl.is(node)
                  ? ClassDecl.nameAtom(node)
                  : EnumDecl.is(node)
                    ? EnumDecl.nameAtom(node)
                    : undefined;
}

/** A named declaration's atoms with its name replaced; undefined for a kind `declarationNameAtomV1` does not name. */
export function withDeclarationNameV1(declaration: NodeLike, name: string): string[] | undefined {
  const node = declaration as DeclNode;
  return FuncDecl.is(node)
    ? FuncDecl.withName(node, name)
    : ComponentDecl.is(node)
      ? ComponentDecl.withName(node, name)
      : InlineServerCallableDecl.is(node)
        ? InlineServerCallableDecl.withName(node, name)
        : CoreActionDecl.is(node)
          ? CoreActionDecl.withName(node, name)
          : RouterDeclaration.is(node)
            ? RouterDeclaration.withName(node, name)
            : TypeAliasDecl.is(node)
              ? TypeAliasDecl.withName(node, name)
              : InterfaceDecl.is(node)
                ? InterfaceDecl.withName(node, name)
                : ClassDecl.is(node)
                  ? ClassDecl.withName(node, name)
                  : EnumDecl.is(node)
                    ? EnumDecl.withName(node, name)
                    : undefined;
}

/**
 * Every name a top-level declaration binds. A VarDecl pattern explodes into
 * one name per bound Ident — N records, not one synthetic key. Non-declaration
 * statements (ForOf, Throw, Try, …) bind nothing. Untaught kinds bind
 * nothing — there is no `atoms[0]` fallthrough.
 */
export function declarationLocalNames(declaration: DeclNode): readonly string[] {
  if (VarDecl.is(declaration)) {
    // Read before validation's local shape check reaches the statement (lexical hoisting scans
    // siblings first), so the target may be absent.
    const target: DeclNode | undefined = VarDecl.target(declaration);
    return target === undefined ? [] : bindingNames(target);
  }
  const name = declaredName(declaration);
  return name === undefined ? [] : [name];
}

/**
 * Single-name form. Undefined when the node binds no name or more than one.
 * Multi-name consumers (export maps, splice identities, free-ident walks)
 * must use {@link declarationLocalNames}. Kept for Ident-only call sites
 * (server-host InlineServerCallableDecl / QueryDecl cannot be patterns).
 */
export function declarationLocalName(declaration: DeclNode): string | undefined {
  const names = declarationLocalNames(declaration);
  return names.length === 1 ? names[0] : undefined;
}

/** A top-level declaration's name: a type alias's or interface's, else its first bound name. */
export const declarationNameV1 = (node: DeclNode): string | undefined =>
  TypeAliasDecl.is(node)
    ? TypeAliasDecl.name(node)
    : InterfaceDecl.is(node)
      ? InterfaceDecl.name(node)
      : declarationLocalNames(node)[0];

/** The export name of a module's default binding. */
export const DEFAULT_EXPORT_NAME = "default";

/**
 * The local name of the declaration `module` exports as `exportName`, or undefined. `default` names
 * the declaration flagged `defaultExport`; any other name is a named export's local name.
 * Re-exports are routed by the caller (`routeImportBindingV1`); a default is never re-exported.
 */
export function exportedDeclarationLocalNameV1<N extends NodeLike>(
  module: N,
  exportName: string,
): string | undefined {
  for (const statement of moduleStatements(module) as readonly DeclNode[]) {
    if (exportName === DEFAULT_EXPORT_NAME) {
      if (statement.defaultExport === true) return declarationLocalName(statement);
    } else if (
      statement.exported === true &&
      statement.kind !== "ImportDecl" &&
      declarationLocalNames(statement).includes(exportName)
    ) {
      return exportName;
    }
  }
  return undefined;
}

/** The local name of `module`'s default export declaration, or undefined. */
export function defaultExportLocalNameV1<N extends NodeLike>(module: N): string | undefined {
  return exportedDeclarationLocalNameV1(module, DEFAULT_EXPORT_NAME);
}

/** A `VarDecl`'s kind; an enum binds its object once, as a `const` does. */
function variableBindingKind(declaration: DeclNode): VariableBindingKind {
  if (EnumDecl.is(declaration)) return "const";
  return VarDecl.is(declaration) ? VarDecl.declKind(declaration) : null;
}

function declarationInitializerClass(declaration: DeclNode): InitializerClass {
  if (!VarDecl.is(declaration)) return classifyInitializer(undefined);
  // An absent initializer (`let x;`, a stored `Missing`) classifies as `Missing` does.
  const init = VarDecl.init(declaration);
  return init === undefined ? "closed-literal" : classifyInitializer(init);
}

const mapByCanonicalName = <V>(
  entries: readonly (readonly [string, V])[],
): ReadonlyMap<string, V> =>
  new Map([...entries].sort(([a], [b]) => canonicalBytewiseCompare(a, b)));

/** One module's top-level declaration records: the per-module part of {@link buildDeclIndex}. */
export interface ModuleDeclRecords {
  readonly path: string;
  /** By local name, in canonical bytewise order. */
  readonly records: readonly DeclRecord[];
  /** Local name to declaration key, in canonical order (the module's `DeclIndex.locals` row). */
  readonly locals: ReadonlyMap<string, DeclKey>;
  /** Local name to record. */
  readonly byName: ReadonlyMap<string, DeclRecord>;
}

/**
 * Keyed by module node identity. NF nodes are immutable, so a module's records are computed once
 * however many indexes (cold `buildDeclIndex`, a warm per-module resolution index) read them.
 */
const MODULE_DECL_RECORDS = new WeakMap<DeclNode, ModuleDeclRecords>();

/**
 * The declaration records of one module at `path`, with the field rules every declaration index
 * uses. Throws on a duplicate top-level name (and KST_MALFORMED_WIRE_INPUT on a non-`Module` root).
 */
export function moduleDeclRecords(path: string, module: DeclNode): ModuleDeclRecords {
  const cached = MODULE_DECL_RECORDS.get(module);
  if (cached !== undefined && cached.path === path) return cached;
  const declarations = moduleStatements(module)
    .flatMap((declaration, sourceOrder) =>
      declarationLocalNames(declaration).map((localName) => ({
        declaration,
        localName,
        sourceOrder,
      })),
    )
    .sort((a, b) => canonicalBytewiseCompare(a.localName, b.localName));
  const records: DeclRecord[] = [];
  const locals = new Map<string, DeclKey>();
  const byName = new Map<string, DeclRecord>();
  for (const { declaration, localName, sourceOrder } of declarations) {
    if (byName.has(localName)) {
      throw new Error(`duplicate top-level declaration ${path}#${localName}`);
    }
    const key = Object.freeze({ modulePath: path, localName });
    const exported = declaration.exported === true;
    const record: DeclRecord = Object.freeze({
      key,
      ownerPath: path,
      localName,
      declKind: declaration.kind,
      exported,
      bindingKind: variableBindingKind(declaration),
      initializerClass: declarationInitializerClass(declaration),
      declaration,
      sourceOrder,
      runtimeIdentity: `${path}#${localName}`,
    });
    records.push(record);
    locals.set(localName, key);
    byName.set(localName, record);
  }
  const result: ModuleDeclRecords = Object.freeze({
    path,
    records: Object.freeze(records),
    locals,
    byName,
  });
  MODULE_DECL_RECORDS.set(module, result);
  return result;
}

/**
 * Whether the import `binding` of the module at `path` names an export among `modules`, as the index
 * built over them binds it. A module a bounded derivation does not normalize keeps the resolutions
 * of its own derivation, so its caller asks this for the current project.
 */
export function declImportResolves(
  path: string,
  binding: Pick<DeclImport, "specifier" | "imported">,
  modules: ReadonlyMap<string, DeclNode>,
): boolean {
  if (!isProjectSpecifier(binding.specifier)) return true;
  const target = resolveSpecifier(path, binding.specifier, modules);
  if (target === null) return false;
  const declared = moduleDeclRecords(target, modules.get(target)!);
  return binding.imported === DEFAULT_EXPORT_NAME
    ? declared.records.some((record) => record.declaration.defaultExport === true)
    : declared.byName.get(binding.imported)?.exported === true;
}

/**
 * One module's share of the declaration index: its records, locals and exports, and its sorted
 * import bindings. It reads only the module, so a caller may retain it while the module is unchanged
 * and assemble the index with {@link assembleDeclIndex}. A binding's `resolved` flag is not part of
 * it: the assembly reads that from the caller's bindings.
 */
export interface DeclIndexModulePart {
  readonly path: string;
  /** Records in local-name order. */
  readonly records: readonly (readonly [DeclKey, DeclRecord])[];
  readonly locals: ReadonlyMap<string, DeclKey>;
  /** Exported local names with their keys, in local-name order. */
  readonly exports: readonly (readonly [string, DeclKey])[];
  /** Import bindings in local-name order; each resolves to its target module's export at assembly. */
  readonly imports: readonly Omit<DeclImport, "resolved">[];
}

// An NF node is immutable. Its import bindings (local, imported, specifier) are the only input
// beside its path; keep the part of its latest bindings, so rebuilding wrappers never rebuilds this
// module's contribution. Every caller passes a module's own bindings, so the one kept part serves
// them all, whatever each marks unresolved.
const MODULE_INDEX_PARTS = new WeakMap<
  DeclNode,
  Readonly<{
    path: string;
    imports: readonly Omit<DeclImport, "resolved">[];
    part: DeclIndexModulePart;
  }>
>();

const importBinding = (binding: DeclImport): Omit<DeclImport, "resolved"> =>
  Object.freeze({ local: binding.local, imported: binding.imported, specifier: binding.specifier });

/** {@link moduleDeclRecords} with the module's sorted import bindings, as {@link assembleDeclIndex} reads it. */
export function declIndexModulePart(file: DeclModule): DeclIndexModulePart {
  const prior = MODULE_INDEX_PARTS.get(file.module);
  const imports = file.imports ?? [];
  if (
    prior?.path === file.path &&
    prior.imports.length === imports.length &&
    prior.imports.every((binding, at) => {
      const current = imports[at]!;
      return (
        binding.local === current.local &&
        binding.imported === current.imported &&
        binding.specifier === current.specifier
      );
    })
  )
    return prior.part;
  workCount("nf-core.decl-index.part-built");
  const declared = moduleDeclRecords(file.path, file.module);
  const bindings = Object.freeze(imports.map(importBinding));
  const part: DeclIndexModulePart = Object.freeze({
    path: file.path,
    records: Object.freeze(declared.records.map((record) => [record.key, record] as const)),
    locals: declared.locals,
    // A default declaration is also exported as `default`.
    exports: Object.freeze(
      declared.records.flatMap((record) => [
        ...(record.exported ? [[record.localName, record.key] as const] : []),
        ...(record.declaration.defaultExport === true
          ? [[DEFAULT_EXPORT_NAME, record.key] as const]
          : []),
      ]),
    ),
    imports: Object.freeze(
      [...bindings].sort((a, b) => canonicalBytewiseCompare(a.local, b.local)),
    ),
  });
  MODULE_INDEX_PARTS.set(file.module, { path: file.path, imports: bindings, part });
  return part;
}

/**
 * Build the canonical project declaration index.
 *
 * Preconditions are the NF project's ordinary validity laws: module paths
 * are unique and every project import names an export of the module it targets.
 * Violations throw deterministic errors. Input arrays and NF nodes are never
 * mutated; every public map is populated in canonical bytewise order.
 */
export function buildDeclIndex(
  modules: readonly DeclModule[],
  externalExports: readonly DeclExternalExport[] = [],
): DeclIndex {
  return assembleDeclIndex(modules, declIndexModulePart, externalExports);
}

/**
 * {@link buildDeclIndex} over a subset of a project's modules: a project import that does not name
 * an export of a module in the set (its target lies outside it) is left unbound, where the whole
 * index throws, so a caller passes each module's own bindings unmarked. A part does not depend on
 * the set or on what a caller marks unresolved, so the subset reads the same parts as every
 * whole-project index.
 */
export function buildBoundedDeclIndex(modules: readonly DeclModule[]): DeclIndex {
  return assembleDeclIndex(modules, declIndexModulePart, [], true);
}

/**
 * {@link buildDeclIndex} over module parts: `partOf` supplies each module's part, derived or
 * retained, in path order, so checks and their errors run in the same order.
 */
interface DeclIndexPartsNode {
  readonly next: WeakMap<DeclIndexModulePart, DeclIndexPartsNode>;
  /** Per module path, the part whose branch `next` holds: the latest assembled at this position. */
  readonly latest: Map<string, WeakRef<DeclIndexModulePart>>;
  /**
   * After a module with bindings marked unresolved: its marked locals and their branch, the latest
   * only. A module with none goes on through `next`.
   */
  unresolved?: { readonly locals: string; readonly next: DeclIndexPartsNode };
  index?: DeclIndex;
}
const partsNode = (): DeclIndexPartsNode => ({ next: new WeakMap(), latest: new Map() });
const INDEX_PARTS = partsNode();
// A bounded index leaves what the whole index refuses unbound: never answer one from the other.
const BOUNDED_INDEX_PARTS = partsNode();

export function assembleDeclIndex(
  modules: readonly DeclModule[],
  partOf: (module: DeclModule) => DeclIndexModulePart,
  externalExports: readonly DeclExternalExport[] = [],
  bounded = false,
): DeclIndex {
  const orderedModules = [...modules].sort((a, b) => canonicalBytewiseCompare(a.path, b.path));
  const parts = orderedModules.map(partOf);
  // What the caller marks unresolved is not in the part: the assembly skips those bindings.
  const unresolved = orderedModules.map((module) => {
    let locals: string[] | undefined;
    for (const binding of module.imports ?? [])
      if (binding.resolved === false) (locals ??= []).push(binding.local);
    return locals;
  });
  // Parts are weak keys: the assembled index lives only while every immutable input does. No
  // source/body hash or project-sized encoding is needed to recognize the same aggregate. Each
  // node keeps one branch per module path, so only the latest version of a module is recognized.
  let retained = bounded ? BOUNDED_INDEX_PARTS : INDEX_PARTS;
  for (let at = 0; at < parts.length; at += 1) {
    const part = parts[at]!;
    if (part.path !== orderedModules[at]!.path)
      throw new Error(`declaration-index part does not name ${orderedModules[at]!.path}`);
    if (at > 0 && part.path === parts[at - 1]!.path)
      throw new Error(`duplicate declaration-index module path: ${part.path}`);
    if (externalExports.length > 0) continue;
    let next = retained.next.get(part);
    if (next === undefined) {
      // A new part of the same path at the same position supersedes the older one: its branch
      // goes, so an old module version (alive in other caches) does not pin a branch only it uses.
      const superseded = retained.latest.get(part.path)?.deref();
      if (superseded !== undefined) retained.next.delete(superseded);
      next = partsNode();
      retained.next.set(part, next);
      retained.latest.set(part.path, new WeakRef(part));
    }
    retained = next;
    const marked = unresolved[at];
    if (marked !== undefined) {
      const locals = marked.join("\0");
      if (retained.unresolved?.locals !== locals)
        retained.unresolved = { locals, next: partsNode() };
      retained = retained.unresolved.next;
    }
  }
  if (externalExports.length === 0 && retained.index !== undefined) return retained.index;
  // Assemblies and their module parts: a bounded derivation assembles small indexes too.
  workCount("nf-core.decl-index.assembled");
  workCount("nf-core.decl-index.assembled.modules", parts.length);
  const index = assembleDeclIndexParts(
    parts,
    unresolved.map((locals) => (locals === undefined ? undefined : new Set(locals))),
    externalExports,
    bounded,
  );
  if (externalExports.length === 0) retained.index = index;
  return index;
}

/** What an assembly reads of a part beyond its fields: its declaration chunk and sorted exports. */
interface PartAssemblyV1 {
  readonly chunk: DeclChunk;
  readonly exports: ReadonlyMap<string, DeclKey>;
}
// A part is immutable and retained with its module, so an assembly derives these once per part.
const PART_ASSEMBLY = new WeakMap<DeclIndexModulePart, PartAssemblyV1>();
function partAssemblyOf(part: DeclIndexModulePart): PartAssemblyV1 {
  let assembly = PART_ASSEMBLY.get(part);
  if (assembly === undefined) {
    assembly = Object.freeze({
      chunk: declChunk(part.path, part.records),
      exports: mapByCanonicalName(part.exports),
    });
    PART_ASSEMBLY.set(part, assembly);
  }
  return assembly;
}

function assembleDeclIndexParts(
  moduleParts: readonly DeclIndexModulePart[],
  unresolved: readonly (ReadonlySet<string> | undefined)[],
  externalExports: readonly DeclExternalExport[],
  bounded: boolean,
): DeclIndex {
  const seenPaths = new Set<string>();
  const localsEntries: Array<readonly [string, ReadonlyMap<string, DeclKey>]> = [];
  const exportsByPath = new Map<string, ReadonlyMap<string, DeclKey>>();
  const externalLocalsByPath = new Map<string, Map<string, DeclKey>>();
  const externalExportsByPath = new Map<string, Map<string, DeclKey>>();
  const externalRecordsByPath = new Map<string, (readonly [DeclKey, DeclRecord])[]>();
  const parts: DeclIndexModulePart[] = [];
  const chunks: DeclChunk[] = [];

  for (const part of moduleParts) {
    seenPaths.add(part.path);
    parts.push(part);
    const assembly = partAssemblyOf(part);
    exportsByPath.set(part.path, assembly.exports);
    chunks.push(assembly.chunk);
    localsEntries.push([part.path, part.locals]);
  }

  for (const external of [...externalExports].sort(
    (a, b) =>
      canonicalBytewiseCompare(a.modulePath, b.modulePath) ||
      canonicalBytewiseCompare(a.exportedName, b.exportedName),
  )) {
    if (
      (external.exportedName === "default"
        ? external.declaration.defaultExport !== true
        : external.declaration.exported !== true) ||
      !declarationLocalNames(external.declaration).includes(external.localName)
    ) {
      throw new Error(
        `invalid external declaration-index export ${external.modulePath}#${external.exportedName}`,
      );
    }
    let externalLocals = externalLocalsByPath.get(external.modulePath);
    if (externalLocals === undefined) {
      if (seenPaths.has(external.modulePath)) {
        throw new Error(`duplicate declaration-index module path: ${external.modulePath}`);
      }
      externalLocals = new Map();
      externalLocalsByPath.set(external.modulePath, externalLocals);
      externalExportsByPath.set(external.modulePath, new Map());
      externalRecordsByPath.set(external.modulePath, []);
    }
    const moduleExports = externalExportsByPath.get(external.modulePath)!;
    if (moduleExports.has(external.exportedName)) {
      throw new Error(
        `duplicate exported declaration ${external.modulePath}#${external.exportedName}`,
      );
    }
    const key = Object.freeze({
      modulePath: external.modulePath,
      localName: external.localName,
    });
    // One declaration may arrive under two export names (its own and `default`): one record.
    if (!externalLocals.has(external.localName)) {
      const record: DeclRecord = Object.freeze({
        key,
        ownerPath: external.modulePath,
        localName: external.localName,
        declKind: external.declaration.kind,
        exported: true,
        bindingKind: variableBindingKind(external.declaration),
        initializerClass: declarationInitializerClass(external.declaration),
        declaration: external.declaration,
        runtimeIdentity: `${external.modulePath}#${external.localName}`,
      });
      externalRecordsByPath.get(external.modulePath)!.push([key, record]);
      externalLocals.set(external.localName, key);
    }
    moduleExports.set(external.exportedName, externalLocals.get(external.localName)!);
  }

  for (const [modulePath, locals] of externalLocalsByPath) {
    localsEntries.push([modulePath, mapByCanonicalName([...locals])]);
    chunks.push(declChunk(modulePath, externalRecordsByPath.get(modulePath)!));
    exportsByPath.set(modulePath, mapByCanonicalName([...externalExportsByPath.get(modulePath)!]));
  }

  // An import binds the export of the module its specifier names, never a name alone.
  const indexedPaths = { has: (path: string): boolean => exportsByPath.has(path) };
  const importsEntries: Array<readonly [string, ReadonlyMap<string, DeclKey>]> = [];
  for (const [at, file] of parts.entries()) {
    const marked = unresolved[at];
    const importPairs: Array<readonly [string, DeclKey]> = [];
    const seenAliases = new Set<string>();
    for (const binding of file.imports) {
      if (seenAliases.has(binding.local)) {
        throw new Error(`duplicate import alias ${file.path}#${binding.local}`);
      }
      seenAliases.add(binding.local);
      if (marked?.has(binding.local) === true) continue;
      if (!isProjectSpecifier(binding.specifier)) continue;
      const targetPath = resolveSpecifier(file.path, binding.specifier, indexedPaths);
      const target =
        targetPath === null ? undefined : exportsByPath.get(targetPath)!.get(binding.imported);
      if (target === undefined) {
        if (bounded) continue;
        throw new Error(
          `unresolved declaration-index import ${file.path}#${binding.local} -> ${binding.specifier}#${binding.imported}`,
        );
      }
      importPairs.push([binding.local, target]);
    }
    importsEntries.push([file.path, mapByCanonicalName(importPairs)]);
  }

  return Object.freeze({
    decls: new StructuralDeclMap(chunks),
    locals: mapByCanonicalName(localsEntries),
    imports: mapByCanonicalName(importsEntries),
    moduleExports: mapByCanonicalName([...exportsByPath]),
  });
}
