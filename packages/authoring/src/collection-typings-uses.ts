/**
 * Which collections' typings a module can read, and which collections a typings change affects.
 *
 * A module reads the collection typings through `karst/db`. When it reaches `karst/db` only through
 * direct calls that name a collection with a string literal, its diagnostics depend on those
 * collections alone (and the collections they reach, which `affectedCollectionsV1` folds in).
 * Anything else makes the module `all`: the rule fails closed, because a module it narrows wrongly
 * is not re-checked. The caller keeps the byte scan for `KarstCollection` and `\u`.
 */
import { COLLECTION_OPERATION_NAMES } from "@karst/db";
import type { CollectionDtsEntryV1 } from "@karst/nf-transform";
import { atomAt, atomCount, forEachChild, type NormNode } from "@karst/nf-core";
import {
  Call,
  CollectionDecl,
  DynamicImport,
  Element,
  Ident,
  ImportDecl,
  ImportType,
  MethodProp,
  NamespaceImportDecl,
  ObjectLit,
  Prop,
  SideEffectImport,
  StrLit,
} from "@karst/nf-core/nodes";

/** The specifier whose named value imports a closed module may use. */
const DB_SPECIFIER = "karst/db";
/** Every other `karst/db/...` package target (`karst/db/schema`) makes a module `all`. */
const DB_SUBPATH_PREFIX = "karst/db/";
/** The `karst/db` operations that take `{ collection: "<name>", ... }` as their one argument. */
const OPERATION_NAMES: ReadonlySet<string> = new Set(COLLECTION_OPERATION_NAMES);
const COLLECTION_EXPORT = "collection";
const TRANSACTION_EXPORT = "transaction";
const COLLECTION_KEY = "collection";
const ROLLUPS_KEY = "rollups";
const FROM_KEY = "from";

/**
 * Kinds whose atoms are property names, literal text or metadata, never a reference to or a
 * declaration of a binding. Every other kind's atoms are compared with the tracked locals: a
 * declaration, parameter, type parameter, `TypeRef`/`TypeQuery` head or JSX tag with a tracked
 * name makes the module `all`, so a shadowing local cannot pass for the import.
 */
const NON_BINDING_ATOM_KINDS: ReadonlySet<string> = new Set([
  "Assembly",
  "Attr",
  "BoolLit",
  "ChainMember",
  "GetterSig",
  "ImportAttrs",
  "Instance",
  "InstanceMember",
  "JsxText",
  "LiteralType",
  "Member",
  "MethodProp",
  "MethodSig",
  "NamedTupleMember",
  "NumLit",
  "PatternProp",
  // A component prop-path read: its atoms are the prop and its path, not the props binding.
  "PropRead",
  "Prop",
  "PropertySig",
  "SetterSig",
  "StrLit",
  "TemplateLit",
  "TemplateType",
]);

interface WalkState {
  /** Local name of each `karst/db` value import, to its imported name. */
  readonly locals: ReadonlyMap<string, string>;
  readonly names: Set<string>;
  all: boolean;
}

function isDbFamily(targetKind: string, target: string): boolean {
  return (
    targetKind === "package" && (target === DB_SPECIFIER || target.startsWith(DB_SUBPATH_PREFIX))
  );
}

/**
 * The `karst/db` value imports of a module, local to imported name, or `all` when a top-level
 * import reaches `karst/db` in any other form: a namespace or side-effect import, a type-only or
 * exported binding, a name that is not an operation, `collection` or `transaction` (`drizzle`
 * included), or any `karst/db/...` subpath.
 */
function dbImportLocals(nf: NormNode): Map<string, string> | "all" {
  const locals = new Map<string, string>();
  let all = false;
  forEachChild(nf, (statement) => {
    if (all) return;
    if (ImportDecl.is(statement)) {
      const targetKind = ImportDecl.targetKind(statement);
      const target = ImportDecl.target(statement);
      if (!isDbFamily(targetKind, target)) return;
      if (
        target !== DB_SPECIFIER ||
        ImportDecl.typeOnly(statement) ||
        statement.exported === true ||
        statement.defaultExport === true
      ) {
        all = true;
        return;
      }
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        const imported = ImportDecl.bindingImported(statement, index);
        if (
          ImportDecl.bindingMode(statement, index) !== "value" ||
          !(
            OPERATION_NAMES.has(imported) ||
            imported === COLLECTION_EXPORT ||
            imported === TRANSACTION_EXPORT
          )
        ) {
          all = true;
          return;
        }
        locals.set(ImportDecl.bindingLocal(statement, index), imported);
      }
    } else if (NamespaceImportDecl.is(statement)) {
      if (
        isDbFamily(NamespaceImportDecl.targetKind(statement), NamespaceImportDecl.target(statement))
      )
        all = true;
    } else if (SideEffectImport.is(statement)) {
      if (isDbFamily(SideEffectImport.targetKind(statement), SideEffectImport.target(statement)))
        all = true;
    }
  });
  return all ? "all" : locals;
}

/**
 * The collections a direct operation call names, or undefined when the call could range over
 * other collections: type arguments, not exactly one argument, or an argument that is not an
 * object literal with no spread or computed member and exactly one `collection` member, a `Prop`
 * holding a `StrLit`. A `rollups` member adds each entry's `from`, since `find` types a rollup by
 * its `from` collection's typings: it is an object literal with no spread or computed member whose
 * every entry is an object literal with no spread or computed member and one literal `from`.
 */
function operationCollections(call: NormNode & { readonly kind: "Call" }): string[] | undefined {
  if (Call.typeArgCount(call) !== 0 || Call.argCount(call) !== 1) return undefined;
  const options = Call.arg(call, 0);
  const name = literalMember(options, COLLECTION_KEY);
  if (name === undefined) return undefined;
  const names = [name];
  const rollups = memberValue(options, ROLLUPS_KEY);
  if (rollups === undefined) return undefined;
  if (rollups === "absent") return names;
  if (!ObjectLit.is(rollups)) return undefined;
  for (let index = 0; index < ObjectLit.propertyCount(rollups); index += 1) {
    const entry = ObjectLit.property(rollups, index);
    if (!Prop.is(entry)) return undefined;
    const from = literalMember(Prop.value(entry), FROM_KEY);
    if (from === undefined) return undefined;
    names.push(from);
  }
  return names;
}

/**
 * The value of `object`'s one `key` member: `"absent"` when it has none, undefined when `object`
 * is not an object literal, holds a spread or computed member, repeats `key` or has a `key` method.
 */
function memberValue(object: NormNode, key: string): NormNode | "absent" | undefined {
  if (!ObjectLit.is(object)) return undefined;
  let value: NormNode | undefined;
  for (let index = 0; index < ObjectLit.propertyCount(object); index += 1) {
    const member = ObjectLit.property(object, index);
    if (Prop.is(member)) {
      if (Prop.key(member) !== key) continue;
      if (value !== undefined) return undefined;
      value = Prop.value(member);
    } else if (MethodProp.is(member)) {
      // `{ collection() {} }` names no literal collection.
      if (MethodProp.key(member) === key) return undefined;
    } else {
      // `Spread`, `ComputedProp`, `ComputedMethodProp`.
      return undefined;
    }
  }
  return value ?? "absent";
}

/** The string literal of `object`'s one `key` member, as `memberValue` reads it. */
function literalMember(object: NormNode, key: string): string | undefined {
  const value = memberValue(object, key);
  return value !== undefined && value !== "absent" && StrLit.is(value)
    ? StrLit.value(value)
    : undefined;
}

function visit(node: NormNode, _index: number, state: WalkState): void {
  if (state.all) return;
  const { locals } = state;
  switch (node.kind) {
    case "Ident":
      // Only a direct callee may name a tracked binding; `Call` below skips its callee.
      if (locals.has(Ident.name(node))) state.all = true;
      return;
    case "Call": {
      const callee = Call.callee(node);
      const imported = Ident.is(callee) ? locals.get(Ident.name(callee)) : undefined;
      if (imported === undefined) break;
      if (imported !== TRANSACTION_EXPORT) {
        // `collection(...)` outside a `CollectionDecl` is not a form the rule reads.
        const names = imported === COLLECTION_EXPORT ? undefined : operationCollections(node);
        if (names === undefined) {
          state.all = true;
          return;
        }
        for (const name of names) state.names.add(name);
      }
      forEachChild(node, visitBesideCallee, state);
      return;
    }
    case "CollectionDecl": {
      const name = CollectionDecl.name(node);
      if (!StrLit.is(name)) {
        state.all = true;
        return;
      }
      state.names.add(StrLit.value(name));
      break;
    }
    case "DynamicImport": {
      const specifier = DynamicImport.specifier(node);
      if (!StrLit.is(specifier) || isDbFamily("package", StrLit.value(specifier))) {
        state.all = true;
        return;
      }
      break;
    }
    case "ImportType":
      if (isDbFamily(ImportType.targetKind(node), ImportType.target(node))) {
        state.all = true;
        return;
      }
      break;
    case "ImportDecl":
      // Read by `dbImportLocals`; its atoms are the tracked bindings themselves.
      if (isDbFamily(ImportDecl.targetKind(node), ImportDecl.target(node))) return;
      break;
    case "Element": {
      // `<find.X />` stores the tag `find.X`; its head is the reference.
      const tag = Element.tag(node);
      const dot = tag.indexOf(".");
      if (locals.has(dot === -1 ? tag : tag.slice(0, dot))) {
        state.all = true;
        return;
      }
      forEachChild(node, visit, state);
      return;
    }
    default:
      break;
  }
  if (locals.size !== 0 && !NON_BINDING_ATOM_KINDS.has(node.kind)) {
    for (let index = 0; index < atomCount(node); index += 1) {
      if (locals.has(atomAt(node, index)!)) {
        state.all = true;
        return;
      }
    }
  }
  forEachChild(node, visit, state);
}

function visitBesideCallee(child: NormNode, index: number, state: WalkState): void {
  if (index !== Call.slots.callee) visit(child, index, state);
}

/**
 * The collections whose typings one normalized module reads, or `all` when the module reaches
 * `karst/db` in a form this rule does not read. The set holds each literal collection name of a
 * direct operation call on a `karst/db` import, each literal rollup `from` of one, and each
 * `CollectionDecl` name. A `karst/db/...` subpath import, a namespace import, an
 * `import("karst/db")` type, a dynamic import of `karst/db` or with a computed specifier, a
 * reference to an imported binding that is not the callee of a call (matched by name, so a
 * shadowing local counts), or an operation call that does not name one literal collection and
 * literal rollup `from`s makes the module `all`.
 */
export function collectionTypingsUsesV1(nf: NormNode): ReadonlySet<string> | "all" {
  const locals = dbImportLocals(nf);
  // A module is read only because it reaches `karst/db`; with no named value import of it, it
  // reaches it in a form this rule does not read (or one the walk below makes `all`).
  if (locals === "all" || locals.size === 0) return "all";
  const state: WalkState = { locals, names: new Set(), all: false };
  forEachChild(nf, visit, state);
  return state.all ? "all" : state.names;
}

/** The per-collection entries of one typings file and the digest of the rest of it. */
export interface CollectionTypingsShapeV1 {
  readonly entries: ReadonlyMap<string, CollectionDtsEntryV1>;
  readonly remainderSha256: string;
}

/**
 * The collections whose types differ between two typings files, or `all` when the rest of the file
 * differs. A collection is changed when one side lacks it or its registry or title entry differs;
 * it is affected when it is changed or a relationship or join field of it, on either side, names
 * an affected collection (least fixed point).
 */
export function affectedCollectionsV1(
  accepted: CollectionTypingsShapeV1,
  candidate: CollectionTypingsShapeV1,
): ReadonlySet<string> | "all" {
  if (accepted.remainderSha256 !== candidate.remainderSha256) return "all";
  const affected = new Set<string>();
  const referrers = new Map<string, string[]>();
  for (const [side, other] of [
    [accepted.entries, candidate.entries],
    [candidate.entries, accepted.entries],
  ] as const) {
    for (const [name, entry] of side) {
      const counterpart = other.get(name);
      if (
        counterpart === undefined ||
        counterpart.registry !== entry.registry ||
        counterpart.title !== entry.title
      )
        affected.add(name);
      for (const target of entry.targets) {
        const names = referrers.get(target);
        if (names === undefined) referrers.set(target, [name]);
        else names.push(name);
      }
    }
  }
  const queue = [...affected];
  for (let index = 0; index < queue.length; index += 1) {
    for (const referrer of referrers.get(queue[index]!) ?? []) {
      if (affected.has(referrer)) continue;
      affected.add(referrer);
      queue.push(referrer);
    }
  }
  return affected;
}
