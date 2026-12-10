/**
 * Hand-written predicates the generated local-shape table calls: atom
 * variants a field admits, and the consistency rules between one node's fields that the schema
 * keeps. Rules run after the node's atoms and child kinds passed, so they read the node through
 * its accessors; its children are validated on their own visit, later, so a rule that reads below
 * a child must not assume that child's shape. Each is exported under the name `./kind-schema.ts`
 * gives it, one binding per rule, so a bundle keeps only the rules of the kinds it checks.
 */
import { assemblyRecordFromNodeV1 } from "../assembly-record";
import {
  instanceRecordFromNodeV1,
  isInstanceIdV1,
  isInstanceMemberKeyV1,
  isInstanceUseV1,
} from "../instance-record";
import { declarationLocalNames, type DeclNode } from "../decl-index";
import { moduleImportLocalsOf } from "../lexical-scope";
import type { NormKind, NormNodeOf } from "../generated/kinds.gen";
import {
  ArrayPattern,
  Assign,
  AssignArrayPattern,
  AssignObjectPattern,
  AssignRest,
  Attr,
  AttrList,
  ChainSegment,
  ClassConstructor,
  ClassDecl,
  ClassField,
  ClassComputedField,
  ClassComputedMethod,
  ClassMethod,
  ClassMethodOverload,
  ComponentParams,
  ComputedMethodProp,
  Default,
  FuncDecl,
  FunctionExpr,
  ImportDecl,
  InstanceMember,
  IndexSig,
  Module,
  InterfaceDecl,
  LiteralType,
  Ident,
  Member,
  MethodSig,
  NamedTupleMember,
  MethodProp,
  NamespaceImportDecl,
  NumLit,
  ObjectLit,
  ObjectPattern,
  OptionalChain,
  Param,
  ParamList,
  PatternParam,
  Prop,
  RouterActionDeclaration,
  RouterQueryDeclaration,
  SetterSig,
  ComputedSetterSig,
  SwitchStmt,
  TemplateLit,
  TemplateType,
  TypeAliasDecl,
  TypePredicate,
  TypeRef,
  TypeParam,
  TypeParams,
  VarDecl,
  VarDeclList,
  Yield,
} from "../generated/nodes.gen";
import {
  SERVER_ONLY_MARKER,
  importTargetOf,
  isJoinedRelativePath,
  isWellFormedImportTarget,
} from "../import-target";
import { ASYNC_ATOM, OPTIONAL_CHAIN_ATOM } from "../marker";
import type { NormNode } from "../node";
import { isIdentAtom, isStrictModuleReferenceName, isTypeBinderAtom } from "./atom-grammar";
import { TYPE_KEYWORDS } from "../kinds";

/** A variant reads a child not yet validated; a rule reads the node whose own fields passed. */
type Variant = (n: NormNode) => boolean;
type Rule<K extends NormKind> = (node: NormNodeOf<K>) => boolean;

/**
 * Atom refinements of a child kind. They read a child not yet validated, so they check its shape.
 * A binding `Ident` below the type edge may be any identifier (a signature parameter pattern binds
 * no runtime name); `validateNode` fences binding names above it.
 */
export const bindingIdent: Variant = (n) => n.atoms.length === 1 && isIdentAtom(n.atoms[0]!);
export const identLeaf: Variant = (n) =>
  n.atoms.length === 1 && n.children.length === 0 && isIdentAtom(n.atoms[0]!);
export const propPath: Variant = (n) => n.atoms.length >= 2;

/**
 * Words a type reference's first segment never spells: TypeScript reads them as keyword types,
 * literal types, `this` or type operators, which have their own kinds. `const` is admitted here and
 * fenced to `as const` by `validateNode`.
 */
const NON_REFERENCE_TYPE_WORDS: ReadonlySet<string> = new Set([
  ...TYPE_KEYWORDS,
  "this",
  "true",
  "false",
  "keyof",
  "unique",
  "readonly",
  "infer",
  "typeof",
  "asserts",
]);

/**
 * Reserved words that start a type (`new () => T`, `typeof x`, `void`): TypeScript reads one as a
 * tuple label before `:` or `?:`. After `...` it reads any reserved word as a label.
 */
const TUPLE_LABEL_WORDS: ReadonlySet<string> = new Set([
  "false",
  "function",
  "import",
  "new",
  "null",
  "this",
  "true",
  "typeof",
  "void",
]);

/** A canonical bigint literal: decimal digits, no leading zero, no `-0n`. */
const CANONICAL_BIGINT_RE = /^-?(?:0|[1-9][0-9]*)n$/u;

// The tier marker combines only with the async flavor.
export const serverTierFlavor: Rule<"FuncDecl"> = (n) => {
  if (!FuncDecl.serverTier(n)) return true;
  const flavor = FuncDecl.flavor(n);
  return flavor === undefined || flavor === ASYNC_ATOM;
};

// A `GET(...)` definition is a server function.
export const getServerTier: Rule<"FuncDecl"> = (n) =>
  FuncDecl.get(n) === undefined || FuncDecl.serverTier(n);

/**
 * `{}` or `{ pollIntervalMs: <positive finite number literal> }`. The property is a grandchild
 * not yet validated, so its value may be absent.
 */
const inertLiveRefreshOptions = (node: NormNode): boolean => {
  if (!ObjectLit.is(node)) return false;
  const count = ObjectLit.propertyCount(node);
  if (count === 0) return true;
  if (count !== 1) return false;
  const property = ObjectLit.property(node, 0);
  if (!Prop.is(property) || Prop.key(property) !== "pollIntervalMs") return false;
  const value: NormNode | undefined = Prop.value(property);
  if (value === undefined || !NumLit.is(value)) return false;
  const number = Number(NumLit.value(value));
  return Number.isFinite(number) && number > 0;
};

/** A plain `Param` with an annotation, no `?` and no default: an index signature's key. */
const isPlainTypedParam = (param: NormNode): boolean =>
  Param.is(param) &&
  !Param.optional(param) &&
  Param.type(param) !== undefined &&
  Param.default(param) === undefined;

/** A parameter carrying the `optional` marker, in either form. Reads an unvalidated child. */
const isOptionalParam = (param: NormNode): boolean =>
  Param.is(param) ? Param.optional(param) : PatternParam.is(param) && PatternParam.optional(param);

/** A parameter carrying a default expression, in either form. Reads an unvalidated child. */
const paramHasDefault = (param: NormNode): boolean =>
  Param.is(param)
    ? Param.default(param) !== undefined
    : PatternParam.is(param) && PatternParam.default(param) !== undefined;

/** A rest parameter (`...a`). Reads an unvalidated child. */
const isRestParam = (param: NormNode): boolean => {
  if (!PatternParam.is(param)) return false;
  const pattern: NormNode | undefined = PatternParam.pattern(param);
  return pattern?.kind === "RestElement";
};

/** No type parameter of the list carries the `const` modifier. */
const noConstTypeParam = (list: NormNodeOf<"TypeParams"> | undefined): boolean => {
  if (list === undefined) return true;
  for (let i = 0; i < TypeParams.paramCount(list); i += 1) {
    if (TypeParam.const(TypeParams.param(list, i))) return false;
  }
  return true;
};

export const templateQuasis: Rule<"TemplateLit"> = (n) =>
  TemplateLit.quasiCount(n) === TemplateLit.substitutionCount(n) + 1;
// A bare `yield*` is a JS syntax error.
export const yieldDelegateOperand: Rule<"Yield"> = (n) =>
  !Yield.delegate(n) || Yield.operand(n) !== undefined;
export const routerActionOptions: Rule<"RouterClientActionDecl" | "RouterServerActionDecl"> = (
  n,
) => {
  const options = RouterActionDeclaration.options(n);
  return (
    options === undefined ||
    (RouterActionDeclaration.optimismMode(n) !== undefined && options.kind === "ObjectLit")
  );
};
export const routerQueryOptions: Rule<"RouterClientQueryDecl" | "RouterServerQueryDecl"> = (n) => {
  const options = RouterQueryDeclaration.options(n);
  return (
    options === undefined ||
    (RouterQueryDeclaration.liveRefreshMode(n) !== undefined && inertLiveRefreshOptions(options))
  );
};
// TypeScript admits `const` type parameters on functions only.
export const noConstTypeParams: Rule<"TypeAliasDecl" | "InterfaceDecl"> = (n) =>
  noConstTypeParam(TypeAliasDecl.is(n) ? TypeAliasDecl.typeParams(n) : InterfaceDecl.typeParams(n));
export const optionalChainHasOptional: Rule<"OptionalChain"> = (n) => {
  for (let i = 0; i < OptionalChain.segmentCount(n); i += 1) {
    if (ChainSegment.mode(OptionalChain.segment(n, i)) === OPTIONAL_CHAIN_ATOM) return true;
  }
  return false;
};
export const singleDefaultClause: Rule<"SwitchStmt"> = (n) => {
  let defaults = 0;
  for (let i = 0; i < SwitchStmt.clauseCount(n); i += 1) {
    if (Default.is(SwitchStmt.clause(n, i))) defaults += 1;
  }
  return defaults <= 1;
};
// Rest is last; after an optional parameter only optional, defaulted or rest parameters follow.
export const paramListOrder: Rule<"ParamList"> = (n) => {
  let restSeen = false;
  let optionalSeen = false;
  for (let i = 0; i < ParamList.paramCount(n); i += 1) {
    const param: NormNode = ParamList.param(n, i);
    if (restSeen) return false;
    const rest = isRestParam(param);
    if (isOptionalParam(param)) optionalSeen = true;
    else if (optionalSeen && !paramHasDefault(param) && !rest) return false;
    if (rest) restSeen = true;
  }
  return true;
};
// `a?: T` takes no default.
export const optionalParamNoDefault: Rule<"Param" | "PatternParam"> = (n) =>
  !isOptionalParam(n) || !paramHasDefault(n);
// A rest parameter takes no default and is never optional.
export const restParamPlain: Rule<"PatternParam"> = (n) =>
  !isRestParam(n) || (!PatternParam.optional(n) && PatternParam.default(n) === undefined);
// A method's value is an anonymous FunctionExpr (the body carrier).
export const objectMethodValue: Rule<"MethodProp" | "ComputedMethodProp"> = (n) => {
  const method = MethodProp.is(n) ? MethodProp.method(n) : ComputedMethodProp.method(n);
  return FunctionExpr.name(method) === undefined;
};
export const uniqueTypeParamNames: Rule<"TypeParams"> = (n) => {
  const names = new Set<string>();
  const count = TypeParams.paramCount(n);
  for (let i = 0; i < count; i += 1) names.add(TypeParam.name(TypeParams.param(n, i)));
  return names.size === count;
};
export const restLast: Rule<"ArrayPattern" | "ObjectPattern"> = (n) => {
  const count = ArrayPattern.is(n) ? ArrayPattern.elementCount(n) : ObjectPattern.propertyCount(n);
  for (let i = 0; i < count - 1; i += 1) {
    const member = ArrayPattern.is(n) ? ArrayPattern.element(n, i) : ObjectPattern.property(n, i);
    if (member.kind === "RestElement") return false;
  }
  return true;
};
/** A destructuring assignment takes a plain `=` only; JavaScript has no compound pattern write. */
export const assignPatternOp: Rule<"Assign"> = (n) => {
  const target = Assign.target(n);
  return (
    Assign.op(n) === "=" || (!AssignArrayPattern.is(target) && !AssignObjectPattern.is(target))
  );
};
/** A rest element comes last; an object rest writes one reference, never a nested pattern. */
export const assignRestLast: Rule<"AssignArrayPattern" | "AssignObjectPattern"> = (n) => {
  const members = AssignArrayPattern.is(n)
    ? AssignArrayPattern.elements(n)
    : AssignObjectPattern.properties(n);
  for (let i = 0; i < members.length; i += 1) {
    const member = members[i]!;
    if (!AssignRest.is(member)) continue;
    if (i !== members.length - 1) return false;
    const target = AssignRest.target(member);
    if (
      AssignObjectPattern.is(n) &&
      (AssignArrayPattern.is(target) || AssignObjectPattern.is(target))
    )
      return false;
  }
  return true;
};
export const uniqueAttrNames: Rule<"AttrList"> = (n) => {
  const names = new Set<string>();
  for (let i = 0; i < AttrList.attributeCount(n); i += 1) {
    const attribute = AttrList.attribute(n, i);
    if (!Attr.is(attribute)) continue;
    const name: string | undefined = Attr.name(attribute);
    if (name === undefined || names.has(name)) return false;
    names.add(name);
  }
  return true;
};
// Declarators of one `let`/`const` kind, none marked as a server-module export.
export const varDeclListKind: Rule<"VarDeclList"> = (n) => {
  const first = VarDecl.declKind(VarDeclList.declaration(n, 0));
  for (let i = 0; i < VarDeclList.declarationCount(n); i += 1) {
    const declaration = VarDeclList.declaration(n, i);
    if (VarDecl.declKind(declaration) !== first || VarDecl.serverExport(declaration)) return false;
  }
  return true;
};
// Duplicate property or local names are refused.
export const uniqueComponentBindings: Rule<"ComponentParams"> = (n) => {
  const props = new Set<string>();
  const locals = new Set<string>();
  const count = ComponentParams.bindingCount(n);
  for (let i = 0; i < count; i += 1) {
    props.add(ComponentParams.bindingProp(n, i));
    locals.add(ComponentParams.bindingLocal(n, i));
  }
  return props.size === count && locals.size === count;
};
// A re-export binds no local: each exported name is its own imported name.
export const reexportBindings: Rule<"ImportDecl"> = (n) => {
  if (n.exported !== true) return true;
  for (let i = 0; i < ImportDecl.bindingCount(n); i += 1) {
    if (ImportDecl.bindingImported(n, i) !== ImportDecl.bindingLocal(n, i)) return false;
  }
  return true;
};
// Member names are strictly ascending; a namespace import is never re-exported.
export const namespaceImportMembers: Rule<"NamespaceImportDecl"> = (n) => {
  if (n.exported === true) return false;
  for (let i = 1; i < NamespaceImportDecl.memberCount(n); i += 1) {
    if (NamespaceImportDecl.member(n, i) <= NamespaceImportDecl.member(n, i - 1)) return false;
  }
  return true;
};
// The target is well formed for its kind. A namespace import names a package; a
// re-export or side-effect import names a project module (or an unresolved one); only a
// side-effect import names a project CSS file, or the `server-only` marker package.
export const importTarget: Rule<
  "ImportDecl" | "NamespaceImportDecl" | "SideEffectImport" | "ImportType"
> = (n) => {
  const target = importTargetOf(n)!;
  if (!isWellFormedImportTarget(target, n.kind === "SideEffectImport" && target.kind === "project"))
    return false;
  switch (n.kind) {
    case "NamespaceImportDecl":
      return target.kind === "package";
    case "SideEffectImport":
      return target.kind !== "package" || target.target === SERVER_ONLY_MARKER;
    case "ImportDecl":
      return n.exported !== true || target.kind !== "package";
    default:
      return true;
  }
};
// `import type { … }` binds only types.
export const typeOnlyBindings: Rule<"ImportDecl"> = (n) => {
  if (!ImportDecl.typeOnly(n)) return true;
  for (let i = 0; i < ImportDecl.bindingCount(n); i += 1) {
    if (ImportDecl.bindingMode(n, i) !== "type") return false;
  }
  return true;
};
const LIB_REFERENCE_RE = /^[a-z0-9][a-z0-9.-]*$/u;
// `/// <reference path|lib>` directives: strictly ascending by (kind, target), so canonical means
// sorted and unique; a path is a joined project-relative path, a lib a lowercase lib name.
export const moduleReferences: Rule<"Module"> = (n) => {
  for (let i = 0; i < Module.referenceCount(n); i += 1) {
    const kind = Module.referenceKind(n, i);
    const target = Module.referenceTarget(n, i);
    if (kind === "lib" ? !LIB_REFERENCE_RE.test(target) : !isJoinedRelativePath(target))
      return false;
    if (i === 0) continue;
    const previousKind = Module.referenceKind(n, i - 1);
    const previousTarget = Module.referenceTarget(n, i - 1);
    if (previousKind > kind || (previousKind === kind && previousTarget >= target)) return false;
  }
  return true;
};
export const templateTypeTexts: Rule<"TemplateType"> = (n) =>
  TemplateType.textCount(n) === TemplateType.spanCount(n) + 1;
// The sign folds into the value; numbers and bigints are canonical, so `-1` and `- 1` share an id.
export const literalTypeValue: Rule<"LiteralType"> = (n) => {
  const value = LiteralType.value(n);
  switch (LiteralType.type(n)) {
    case "string":
      return true;
    case "boolean":
      return value === "true" || value === "false";
    case "bigint":
      return CANONICAL_BIGINT_RE.test(value) && value !== "-0n";
    // Canonical as `NumLit`'s, plus `Infinity`: TypeScript folds a literal past the double range
    // (`1e400`) to it.
    case "number": {
      const number = Number(value);
      return value !== "" && !Number.isNaN(number) && String(number) === value;
    }
  }
};
export const typeRefName: Rule<"TypeRef"> = (n) => {
  const first = TypeRef.segment(n, 0);
  return (
    first === "const" ||
    (isStrictModuleReferenceName(first) && !NON_REFERENCE_TYPE_WORDS.has(first))
  );
};
// `x is T` names its type; `asserts x` may omit it.
export const typePredicateType: Rule<"TypePredicate"> = (n) =>
  TypePredicate.mode(n) === "asserts" || TypePredicate.type(n) !== undefined;
// A setter signature takes exactly one parameter, never rest.
export const setterParam: Rule<"SetterSig" | "ComputedSetterSig"> = (n) => {
  const params = SetterSig.is(n) ? SetterSig.params(n) : ComputedSetterSig.params(n);
  return ParamList.paramCount(params) === 1 && !isRestParam(ParamList.param(params, 0));
};
// `[key: K]: V`: one plain typed parameter.
export const indexSigParam: Rule<"IndexSig"> = (n) => {
  const params = IndexSig.params(n);
  return ParamList.paramCount(params) === 1 && isPlainTypedParam(ParamList.param(params, 0));
};
// A label TypeScript parses back as one (`[new: T]`, `[...if: T[]]`; never `[if: T]`).
export const tupleLabel: Rule<"NamedTupleMember"> = (n) => {
  const label = NamedTupleMember.label(n);
  return (
    isTypeBinderAtom(label) || TUPLE_LABEL_WORDS.has(label) || NamedTupleMember.marker(n) === "rest"
  );
};

// `extends` names an identifier or a member path over one (`Base`, `ns.Base`), never a call;
// type arguments stand only with it.
export const classHeritage: Rule<"ClassDecl"> = (n) => {
  let heritage: NormNode | undefined = ClassDecl.heritage(n);
  if (heritage === undefined) return ClassDecl.heritageTypeArgList(n) === undefined;
  while (Member.is(heritage)) heritage = heritage.children[0]!;
  return heritage.kind === "Ident";
};
export const singleClassConstructor: Rule<"ClassDecl"> = (n) => {
  let constructors = 0;
  for (let i = 0; i < ClassDecl.memberCount(n); i += 1) {
    if (ClassConstructor.is(ClassDecl.member(n, i))) constructors += 1;
  }
  return constructors <= 1;
};
/**
 * Member names JavaScript gives a meaning or refuses: an instance member named `constructor` is
 * the constructor (`ClassConstructor`), and no field or static member is named `constructor` or
 * `prototype`, except a static method named `constructor`.
 */
const reservedClassMemberKey = (key: string, isStatic: boolean, method: boolean): boolean =>
  key.startsWith("#")
    ? !isPrivateClassKeyV1(key) || key === "#constructor"
    : key === "prototype"
      ? isStatic
      : key === "constructor" && (!isStatic || !method);
/** A class member key spelling a private name: `#` and an identifier. */
export const isPrivateClassKeyV1 = (key: string | undefined): boolean =>
  typeof key === "string" && key.startsWith("#") && isIdentAtom(key.slice(1));
/** The well-known symbols a computed class member key may name (`Symbol.<name>`). */
export const CLASS_COMPUTED_KEY_SYMBOLS: ReadonlySet<string> = new Set([
  "iterator",
  "asyncIterator",
]);
/** An accessor's or constructor's FunctionExpr: anonymous, ordinary, no type parameters. */
const plainMemberFunction = (method: NormNodeOf<"FunctionExpr">): boolean =>
  FunctionExpr.name(method) === undefined &&
  FunctionExpr.flavor(method) === "ordinary" &&
  FunctionExpr.typeParams(method) === undefined;
// `x!: T` has a type and no value.
export const classFieldShape: Rule<"ClassField"> = (n) =>
  !reservedClassMemberKey(ClassField.key(n), ClassField.static(n), false) &&
  (ClassField.marker(n) !== "definite" ||
    (ClassField.type(n) !== undefined && ClassField.value(n) === undefined));
// A getter takes no parameter; a setter one plain parameter and no return type.
export const classMethodShape: Rule<"ClassMethod"> = (n) => {
  const method = ClassMethod.method(n);
  if (reservedClassMemberKey(ClassMethod.key(n), ClassMethod.static(n), true)) return false;
  const role = ClassMethod.role(n);
  if (role === "method") return FunctionExpr.name(method) === undefined;
  if (!plainMemberFunction(method)) return false;
  const params = FunctionExpr.params(method);
  if (role === "get") return ParamList.paramCount(params) === 0;
  if (ParamList.paramCount(params) !== 1 || FunctionExpr.returnType(method) !== undefined)
    return false;
  const param: NormNode = ParamList.param(params, 0);
  return !isRestParam(param) && !isOptionalParam(param) && !paramHasDefault(param);
};
// A computed key is `Symbol.iterator` or `Symbol.asyncIterator`: a symbol no string key equals,
// which only the iteration protocols, a computed read or a foreign holder reaches.
export const classComputedKey: Rule<"ClassComputedField" | "ClassComputedMethod"> = (n) => {
  const key: NormNode = ClassComputedMethod.is(n)
    ? ClassComputedMethod.key(n)
    : ClassComputedField.key(n as NormNodeOf<"ClassComputedField">);
  if (!Member.is(key) || !CLASS_COMPUTED_KEY_SYMBOLS.has(Member.name(key))) return false;
  const object = Member.object(key);
  return Ident.is(object) && Ident.name(object) === "Symbol";
};
// As `classMethodShape`, without the reserved keys.
export const classComputedMethodShape: Rule<"ClassComputedMethod"> = (n) => {
  const method = ClassComputedMethod.method(n);
  const role = ClassComputedMethod.role(n);
  if (role === "method") return FunctionExpr.name(method) === undefined;
  if (!plainMemberFunction(method)) return false;
  const params = FunctionExpr.params(method);
  if (role === "get") return ParamList.paramCount(params) === 0;
  if (ParamList.paramCount(params) !== 1 || FunctionExpr.returnType(method) !== undefined)
    return false;
  const param: NormNode = ParamList.param(params, 0);
  return !isRestParam(param) && !isOptionalParam(param) && !paramHasDefault(param);
};
// Each private name is declared once, or as one getter and one setter of one placement; an
// overload signature names no private member.
export const classPrivateNames: Rule<"ClassDecl"> = (n) => {
  const seen = new Map<string, string>();
  for (let i = 0; i < ClassDecl.memberCount(n); i += 1) {
    const member: NormNode = ClassDecl.member(n, i);
    // A malformed member is its own validation's refusal.
    if (ClassMethodOverload.is(member)) {
      const signature: NormNode | undefined = member.children[0];
      if (signature === undefined || !MethodSig.is(signature)) continue;
      if (isPrivateClassKeyV1(signature.atoms[0])) return false;
      continue;
    }
    let key: string;
    let use: string;
    if (ClassField.is(member)) {
      key = ClassField.key(member);
      use = "field";
    } else if (ClassMethod.is(member)) {
      key = ClassMethod.key(member);
      use = `${ClassMethod.role(member)}:${ClassMethod.static(member) ? "static" : "instance"}`;
    } else continue;
    if (!isPrivateClassKeyV1(key)) continue;
    const previous = seen.get(key);
    if (previous === undefined) {
      seen.set(key, use);
      continue;
    }
    const pair = (a: string, b: string): boolean =>
      a.startsWith("get:") && b === `set:${a.slice(4)}`;
    if (!pair(previous, use) && !pair(use, previous)) return false;
    seen.set(key, "accessor-pair");
  }
  return true;
};
export const classConstructorShape: Rule<"ClassConstructor"> = (n) => {
  const method = ClassConstructor.method(n);
  return plainMemberFunction(method) && FunctionExpr.returnType(method) === undefined;
};

/**
 * The value of an enum member initializer `init` of enum `enumName`, whose earlier members'
 * values `earlier` holds, or why it is no constant enum initializer. Admitted: a string literal
 * as the whole initializer; otherwise number literals, reads of an earlier numeric member as `A`,
 * `E.A` or `E["A"]`, and `+`/`-`/`~` and arithmetic and bitwise operators over these, whose value
 * is not `-0`. The client build (Babel) and the server build (`transpileModule`) then emit the
 * same object: they differ on a string under an operator (`+"7"`), on a read of a string member
 * (Babel adds a reverse mapping) and on `-0` (`transpileModule` prints `0`). Reads raw fields: the
 * initializer is not yet validated.
 */
export function enumInitializerValueV1(
  init: NormNode,
  enumName: string,
  earlier: ReadonlyMap<string, string | number>,
): string | number | { readonly refused: string } {
  if (init.kind === "StrLit") return init.atoms[0] ?? "";
  const refusals: string[] = [];
  const refuse = (reason: string): number => {
    refusals.push(reason);
    return 0;
  };
  const member = (key: string | undefined): number => {
    const value = key === undefined ? undefined : earlier.get(key);
    if (value === undefined) return refuse(`${key ?? "it"} is no earlier member of ${enumName}`);
    if (typeof value === "string") {
      return refuse(
        `a read of the string member ${enumName}.${key} is not admitted; repeat its literal`,
      );
    }
    return value;
  };
  const fold = (node: NormNode): number => {
    const [first, second] = node.children;
    const op = node.atoms[0] ?? "";
    switch (node.kind) {
      case "NumLit":
        return Number(op);
      // Normalization folds a template literal without substitutions to a `StrLit`.
      case "StrLit":
        return refuse(
          "a string literal is admitted only as a whole initializer, not under an operator",
        );
      case "Unary":
        if (first === undefined) break;
        if (op === "+") return +fold(first);
        if (op === "-") return -fold(first);
        if (op === "~") return ~fold(first);
        break;
      case "Binary": {
        if (first === undefined || second === undefined) break;
        const left = fold(first);
        const right = fold(second);
        switch (op) {
          case "+":
            return left + right;
          case "-":
            return left - right;
          case "*":
            return left * right;
          case "/":
            return left / right;
          case "%":
            return left % right;
          case "**":
            return left ** right;
          case "|":
            return left | right;
          case "&":
            return left & right;
          case "^":
            return left ^ right;
          case "<<":
            return left << right;
          case ">>":
            return left >> right;
          case ">>>":
            return left >>> right;
        }
        break;
      }
      case "Ident":
        return member(op);
      case "Member":
        if (first?.kind !== "Ident" || first.atoms[0] !== enumName) break;
        return member(op);
      case "Index":
        if (first?.kind !== "Ident" || first.atoms[0] !== enumName || second?.kind !== "StrLit")
          break;
        return member(second.atoms[0]);
      default:
        break;
    }
    return refuse(`${node.kind} is not admitted`);
  };
  const value = fold(init);
  if (refusals.length > 0) return { refused: refusals[0]! };
  if (Object.is(value, -0))
    return { refused: "its value is -0, which the server build prints as 0" };
  return value;
}

/** Each member's value of enum `node`, in member order, or the first refusal (`enumInitializerValueV1`). */
export function enumMemberValuesV1(
  node: NormNode,
): readonly (string | number)[] | { readonly refused: string } {
  const name = node.atoms[0]!;
  const earlier = new Map<string, string | number>();
  for (const member of node.children) {
    const key = member.atoms[0]!;
    const init = member.children[0];
    const previous = earlier.size === 0 ? -1 : [...earlier.values()].at(-1)!;
    let value: string | number | { readonly refused: string };
    if (init !== undefined && init.kind !== "Missing")
      value = enumInitializerValueV1(init, name, earlier);
    else if (typeof previous === "number") value = previous + 1;
    else value = { refused: `${name}.${key} follows a string member, so it needs an initializer` };
    if (typeof value === "object") return value;
    earlier.set(key, value);
  }
  return [...earlier.values()];
}

/** Whether `module` binds `name` at its scope: an import local or a declaration. */
export function moduleBindsNameV1(module: NormNode, name: string): boolean {
  if (moduleImportLocalsOf(module)?.has(name) === true) return true;
  for (const statement of module.children) {
    try {
      if (declarationLocalNames(statement as DeclNode).includes(name)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

/**
 * A module binding (`const Infinity = 5`) of the global name an enum member of `module` is
 * emitted as, with that enum's name, or undefined. Both emitters write a non-finite member value
 * as the identifier `Infinity` or `NaN`, which such a binding changes on the ESM executors only.
 */
export function enumGlobalShadowV1(
  module: NormNode,
): { readonly enumName: string; readonly name: string } | undefined {
  // Each global name a non-finite member is emitted as, with its enum.
  const emitted = new Map<string, string>();
  for (const statement of module.children) {
    if (statement.kind !== "EnumDecl") continue;
    const values = enumMemberValuesV1(statement);
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      if (typeof value !== "number" || Number.isFinite(value)) continue;
      emitted.set(Number.isNaN(value) ? "NaN" : "Infinity", statement.atoms[0]!);
    }
  }
  if (emitted.size === 0) return undefined;
  // Validation runs this before the statements' own shape checks: a malformed statement refuses on
  // its own visit, so it binds nothing here.
  const bound = new Set(moduleImportLocalsOf(module));
  for (const statement of module.children) {
    try {
      for (const name of declarationLocalNames(statement as DeclNode)) bound.add(name);
    } catch {
      continue;
    }
  }
  for (const [name, enumName] of emitted) if (bound.has(name)) return { enumName, name };
  return undefined;
}

/** The refusal of an {@link enumGlobalShadowV1} result, naming the enum and the binding. */
export function enumGlobalShadowMessageV1(shadow: {
  readonly enumName: string;
  readonly name: string;
}): string {
  return `a member of enum ${shadow.enumName} is ${shadow.name}, and this module binds the name ${shadow.name}, which the emitted enum would read; rename the binding`;
}

// Unique member keys; each initializer a constant enum initializer over earlier members.
export const enumMembers: Rule<"EnumDecl"> = (n) => {
  // The name is atom 0; every child is a member (EnumDecl's only field).
  const keys = new Set<string | undefined>(n.children.map((member) => member.atoms[0]));
  if (keys.has(undefined) || keys.size !== n.children.length) return false;
  return Array.isArray(enumMemberValuesV1(n));
};

// A component's props contract: an unannotated props parameter needs a declarator type, which
// only an arrow `const` spells.
export const componentContract: Rule<"ComponentDecl"> = (n) => {
  // Raw slots: params 0 (its type is its child 0), declaratorType 4; the `arrow` flag is atom 1.
  const declarator = n.children[4];
  const typed = declarator !== undefined && declarator.kind !== "Missing";
  if (typed && n.atoms[1] !== "arrow") return false;
  const params = n.children[0];
  if (params === undefined || params.kind === "Missing") return true;
  const type = params.children[0];
  return typed || (type !== undefined && type.kind !== "Missing");
};

// Catalog metadata is identity-bearing but never executable.
export const instanceRecord: Rule<"Instance"> = (n) => {
  try {
    instanceRecordFromNodeV1(n);
    return true;
  } catch {
    return false;
  }
};
export const instanceMemberRecord: Rule<"InstanceMember"> = (n) =>
  isInstanceIdV1(InstanceMember.id(n)) &&
  isInstanceMemberKeyV1(InstanceMember.key(n)) &&
  isInstanceUseV1(InstanceMember.use(n));
export const assemblyRecord: Rule<"Assembly"> = (n) => {
  try {
    assemblyRecordFromNodeV1(n);
    return true;
  } catch {
    return false;
  }
};
