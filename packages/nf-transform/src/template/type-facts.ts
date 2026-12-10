/**
 * Template type facts from type nodes (covered fills' bounded checker inputs). Reads the type
 * node an annotation or hole type argument holds; no checker and no name resolution: the caller
 * says whether `Date` is shadowed where the type appears. A type outside the closed language is
 * `opaque`, kept as the type printer's text for the checker and diagnostics.
 */
import {
  forEachChild,
  forEachTypeNameIn,
  typeNodeText,
  type ExpressionSlotFact,
  type ImportSpecifierSpelling,
  type NodeLike,
  type ScopeBindingFact,
  type TypeFact,
} from "@karst/nf-core";
import {
  ArrayType,
  FunctionType,
  Ident,
  InferType,
  LiteralType,
  MappedType,
  ObjectType,
  Param,
  ParamList,
  PatternParam,
  PropertySig,
  RestElement,
  TypeAnn,
  TypeKeyword,
  TypeOperator,
  TypeParam,
  TypeRef,
  UnionType,
} from "@karst/nf-core/nodes";

/** Facts of one type. */
export interface TemplateTypeFacts {
  /** The whole type as a fact; a function type is `opaque` here. */
  readonly fact: TypeFact;
  /**
   * Present when the type is a function type. With parameters it is `{ params, result }` and the
   * fill is an arrow matching `params` by position. A `this` parameter is not positional and is
   * left out; a destructured parameter has an empty name and its annotation's fact. With no
   * parameters it is `{ params: [], result: opaque(<whole function type>) }`: the fill is a bare
   * expression of the function type (for example `listProjects`), checked by the checker, never a bare
   * expression of the return type.
   */
  readonly arrow?: ExpressionSlotFact;
  /**
   * First segments of the names the type uses that no binder inside it binds (the type walker):
   * type references, `typeof` queries and computed member names.
   */
  readonly references: readonly string[];
  /** The value names among `references`: `typeof` queries and computed member names. */
  readonly valueReferences: readonly string[];
}

/** A binding whose type is not spelled out: known only to the checker in the template's context. */
export const UNSPELLED_TYPE: TypeFact = Object.freeze({ kind: "opaque", text: "" });

/**
 * A row-key prop's literal record shape: one record or an array of records. Members keep the
 * type's member order (a table's canonical JSON sorts object keys, so a record would lose it).
 */
export interface TemplateRowKeysShapeV1 {
  readonly kind: "array" | "object";
  readonly members: readonly { readonly name: string; readonly type: TypeFact }[];
}

/** The fact of row-key member `name`; undefined when the shape has none. */
export function templateRowKeyMemberV1(
  shape: TemplateRowKeysShapeV1,
  name: string,
): TypeFact | undefined {
  return shape.members.find((member) => member.name === name)?.type;
}

/** `T | undefined`, without nesting an optional in an optional. */
export function optionalFact(inner: TypeFact): TypeFact {
  return inner.kind === "optional" ? inner : { kind: "optional", inner };
}

/** True when the fact, or anything nested in it, is a literal union, nullable or optional. */
export function typeFactNarrows(fact: TypeFact): boolean {
  switch (fact.kind) {
    case "literal-union":
    case "nullable":
    case "optional":
      return true;
    case "object":
      return Object.values(fact.members).some(typeFactNarrows);
    default:
      return false;
  }
}

const isKeyword = (type: NodeLike | undefined, keyword: string): boolean =>
  type !== undefined && TypeKeyword.is(type) && TypeKeyword.keyword(type as never) === keyword;

/** A reference `name` with `argCount` type arguments; its arguments when it is one. */
function referenceArgs(
  type: NodeLike | undefined,
  name: string,
  argCount: number,
): readonly NodeLike[] | undefined {
  if (type === undefined || !TypeRef.is(type)) return undefined;
  const segments: readonly string[] = TypeRef.name(type as never);
  if (segments.length !== 1 || segments[0] !== name || TypeRef.argCount(type as never) !== argCount)
    return undefined;
  return TypeRef.args(type as never);
}

/** The `TypeRef` `A.B` without type arguments. */
export function isPlainTypeReference(
  type: NodeLike | undefined,
  ...segments: readonly string[]
): boolean {
  if (type === undefined || !TypeRef.is(type) || TypeRef.argCount(type as never) !== 0)
    return false;
  const name: readonly string[] = TypeRef.name(type as never);
  return (
    name.length === segments.length && name.every((segment, index) => segment === segments[index])
  );
}

/**
 * The written accessor contract shared by data glue and derived row views:
 * `() => readonly Readonly<Record<string, unknown>>[] | undefined`.
 */
export function isTemplateRowAccessorType(type: NodeLike): boolean {
  if (
    !FunctionType.is(type) ||
    FunctionType.typeParams(type as never) !== undefined ||
    ParamList.paramCount(FunctionType.params(type as never)) !== 0
  )
    return false;
  const result: NodeLike = FunctionType.returns(type as never);
  if (!UnionType.is(result) || UnionType.memberCount(result as never) !== 2) return false;
  const rows: NodeLike = UnionType.member(result as never, 0);
  if (
    !isKeyword(UnionType.member(result as never, 1), "undefined") ||
    !TypeOperator.is(rows) ||
    TypeOperator.op(rows as never) !== "readonly"
  )
    return false;
  const array: NodeLike = TypeOperator.type(rows as never);
  if (!ArrayType.is(array)) return false;
  const record = referenceArgs(
    referenceArgs(ArrayType.element(array as never), "Readonly", 1)?.[0],
    "Record",
    2,
  );
  return record !== undefined && isKeyword(record[0], "string") && isKeyword(record[1], "unknown");
}

/** The return type node of a fact written as a zero-parameter, non-generic function type. */
function accessorResultType(fact: TypeFact): NodeLike | undefined {
  const type = fact.kind === "opaque" ? fact.type : undefined;
  if (
    type === undefined ||
    !FunctionType.is(type) ||
    FunctionType.typeParams(type as never) !== undefined ||
    ParamList.paramCount(FunctionType.params(type as never)) !== 0
  )
    return undefined;
  return FunctionType.returns(type as never);
}

/**
 * The result fact of an accessor fact (a zero-parameter, non-generic function type with its type
 * node): `() => number` gives `number`, `() => string | undefined` gives `string | undefined`.
 * Undefined for any other fact. A literal `of` a scope-binding slot is typed from this fact.
 * `dateShadowed` is true when the template that declares the
 * binding may name another `Date` (`templateShadowsDateV1`); `Date` then stays opaque.
 * Undefined, too, for a result with no literal core (`templateLiteralCoreV1`): such a result types
 * no literal, and an opaque part of it would need the declaring module to spell its `import("…")`
 * targets.
 */
export function accessorResult(fact: TypeFact, dateShadowed: boolean): TypeFact | undefined {
  const type = accessorResultType(fact);
  if (type === undefined) return undefined;
  // A literal core holds no opaque fact, so its text never reads this spelling.
  const result = templateTypeFacts(type, dateShadowed, (target) => target.target).fact;
  return templateLiteralCoreV1(result) === undefined ? undefined : result;
}

/**
 * The fact without its `null` and `undefined` members when what remains is a literal's type:
 * `string`, `number`, `boolean`, `Date` or a literal union. Undefined for any other fact. A
 * scope binding whose accessor result has no such core cannot type a literal.
 */
export function templateLiteralCoreV1(fact: TypeFact): TypeFact | undefined {
  switch (fact.kind) {
    case "nullable":
    case "optional":
      return templateLiteralCoreV1(fact.inner);
    case "string":
    case "number":
    case "boolean":
    case "date":
    case "literal-union":
      return fact;
    default:
      return undefined;
  }
}

/**
 * A slot written `() => unknown` (Conditional's `when`): it calls whatever accessor fills it and
 * reads only its truthiness, so any value accessor fits (`templateValueAccessorFactV1`).
 */
export function templateAnyAccessorFactV1(fact: TypeFact): boolean {
  return isKeyword(accessorResultType(fact), "unknown");
}

/**
 * A binding written as a zero-parameter function that returns a value: `value`, `selectedId`,
 * `record`, `rows`. A `() => void` binding (`refresh`, `toggle`) is an action, never read.
 */
export function templateValueAccessorFactV1(fact: TypeFact): boolean {
  const result = accessorResultType(fact);
  return result !== undefined && !isKeyword(result, "void");
}

/**
 * Whether a binding can never fit a slot because one is an accessor and the other a plain value: a
 * string, number, boolean, date or literal union, nullable or not, is no function, and a function
 * is none of those. Answers false whenever the installed checker has to decide.
 */
export function templateAccessorMismatchV1(binding: TypeFact, slot: TypeFact): boolean {
  const plain = (fact: TypeFact) => templateLiteralCoreV1(fact) !== undefined;
  const accessor = (fact: TypeFact) => accessorResultType(fact) !== undefined;
  return (accessor(slot) && plain(binding)) || (accessor(binding) && plain(slot));
}

/** Whether a binder inside `type` names `Date` (a type parameter, `infer` name or mapped key). */
function bindsDate(type: NodeLike): boolean {
  if (
    (TypeParam.is(type) && TypeParam.name(type as never) === "Date") ||
    (InferType.is(type) && InferType.name(type as never) === "Date") ||
    (MappedType.is(type) && MappedType.key(type as never) === "Date")
  )
    return true;
  let found = false;
  forEachChild(type, (child: NodeLike) => {
    found ||= bindsDate(child);
  });
  return found;
}

/** A literal type's value in the closed language: a string or a number. */
function literalValue(type: NodeLike): string | number | undefined {
  if (!LiteralType.is(type)) return undefined;
  const kind = LiteralType.type(type as never);
  const value: string = LiteralType.value(type as never);
  return kind === "string" ? value : kind === "number" ? Number(value) : undefined;
}

/**
 * Facts of `type`, a type node (an annotation's or a hole type argument's). `dateShadowed` is true
 * when a type named `Date` other than the built-in is in scope where the type appears (module
 * type, import or type parameter); a binder named `Date` inside the type shadows it too.
 */
export function templateTypeFacts(
  type: NodeLike,
  dateShadowed: boolean,
  spell: ImportSpecifierSpelling,
): TemplateTypeFacts {
  const builtInDate = !dateShadowed && !bindsDate(type);
  // An `import("…")` type spells its target from the template module.
  const opaque = (node: NodeLike): TypeFact => ({
    kind: "opaque",
    text: typeNodeText(node, spell),
    type: node,
  });
  const factOf = (node: NodeLike): TypeFact => {
    if (TypeKeyword.is(node)) {
      const keyword = TypeKeyword.keyword(node as never);
      if (keyword === "string" || keyword === "number" || keyword === "boolean")
        return { kind: keyword };
      return opaque(node);
    }
    if (isPlainTypeReference(node, "Date")) return builtInDate ? { kind: "date" } : opaque(node);
    if (LiteralType.is(node)) {
      const value = literalValue(node);
      return value === undefined ? opaque(node) : { kind: "literal-union", values: [value] };
    }
    if (UnionType.is(node)) return unionFact(node);
    if (ObjectType.is(node)) return objectFact(node);
    return opaque(node);
  };

  const unionFact = (node: NodeLike): TypeFact => {
    let nullable = false;
    let optional = false;
    const rest: NodeLike[] = [];
    for (const member of UnionType.members(node as never) as readonly NodeLike[]) {
      if (isKeyword(member, "null")) nullable = true;
      else if (isKeyword(member, "undefined")) optional = true;
      else rest.push(member);
    }
    let inner: TypeFact;
    // The checker expands `boolean` to `false | true` in derived prop declarations.
    const booleans = new Set(
      rest.flatMap((member) =>
        LiteralType.is(member) && LiteralType.type(member as never) === "boolean"
          ? [LiteralType.value(member as never)]
          : [],
      ),
    );
    if (rest.length === 2 && booleans.size === 2) {
      inner = { kind: "boolean" };
    } else if (rest.length === 1) {
      inner = factOf(rest[0]!);
    } else {
      const values: (string | number)[] = [];
      for (const member of rest) {
        const value = literalValue(member);
        if (value === undefined) return opaque(node);
        if (!values.includes(value)) values.push(value);
      }
      if (values.length === 0) return opaque(node);
      inner = { kind: "literal-union", values };
    }
    if (inner.kind === "opaque" && (nullable || optional)) return opaque(node);
    if (nullable && inner.kind !== "nullable") inner = { kind: "nullable", inner };
    if (optional) inner = optionalFact(inner);
    return inner;
  };

  const objectFact = (node: NodeLike): TypeFact => {
    const list = ObjectType.members(node as never) as readonly NodeLike[];
    if (list.length === 0) return opaque(node);
    const members: Record<string, TypeFact> = {};
    for (const member of list) {
      const memberType: NodeLike | undefined = PropertySig.is(member)
        ? PropertySig.type(member as never)
        : undefined;
      if (memberType === undefined) return opaque(node);
      const name: string = PropertySig.name(member as never);
      if (Object.prototype.hasOwnProperty.call(members, name)) return opaque(node);
      const fact = factOf(memberType);
      // A defined own property, so a `__proto__` member never reaches the prototype.
      Object.defineProperty(members, name, {
        value: PropertySig.optional(member as never) ? optionalFact(fact) : fact,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return { kind: "object", members };
  };

  const references: string[] = [];
  const valueReferences: string[] = [];
  forEachTypeNameIn(type, (use) => {
    if (use.boundBy !== undefined) return;
    references.push(use.name);
    if (use.namespace === "value") valueReferences.push(use.name);
  });

  if (!FunctionType.is(type)) return { fact: factOf(type), references, valueReferences };
  const params: ScopeBindingFact[] = [];
  for (const param of ParamList.params(FunctionType.params(type as never)) as readonly NodeLike[]) {
    const named = Param.is(param);
    if (named && Param.name(param as never) === "this") continue;
    const pattern: NodeLike | undefined = named ? undefined : PatternParam.pattern(param as never);
    // A rest parameter (`...rows: T[]`) is a pattern parameter over a `RestElement`.
    const rest = pattern !== undefined && RestElement.is(pattern);
    const restTarget: NodeLike | undefined = rest
      ? RestElement.target(pattern as never)
      : undefined;
    const annotation: NodeLike | undefined = named
      ? Param.type(param as never)
      : PatternParam.type(param as never);
    const declared =
      annotation === undefined
        ? UNSPELLED_TYPE
        : rest
          ? opaque(TypeAnn.type(annotation as never))
          : factOf(TypeAnn.type(annotation as never));
    const optional: boolean = named
      ? Param.optional(param as never)
      : PatternParam.optional(param as never);
    params.push({
      name: named
        ? Param.name(param as never)
        : restTarget !== undefined && Ident.is(restTarget)
          ? Ident.name(restTarget as never)
          : "",
      type: optional ? optionalFact(declared) : declared,
    });
  }
  const arrow: ExpressionSlotFact =
    params.length === 0
      ? { params: [], result: opaque(type) }
      : { params, result: factOf(FunctionType.returns(type as never)) };
  return { fact: opaque(type), arrow, references, valueReferences };
}

/**
 * The row-key shape of `type`: an object type with a closed fact, or a (readonly) array of one.
 * Undefined for any other type.
 */
export function templateRowKeysShapeOf(
  type: NodeLike,
  dateShadowed: boolean,
  spell: ImportSpecifierSpelling,
): TemplateRowKeysShapeV1 | undefined {
  const facts = (node: NodeLike) => templateTypeFacts(node, dateShadowed, spell).fact;
  const members = (fact: Extract<TypeFact, { kind: "object" }>) =>
    Object.entries(fact.members).map(([name, member]) => ({ name, type: member }));
  const whole = facts(type);
  if (whole.kind === "object") return { kind: "object", members: members(whole) };
  const array: NodeLike =
    TypeOperator.is(type) && TypeOperator.op(type as never) === "readonly"
      ? TypeOperator.type(type as never)
      : type;
  if (!ArrayType.is(array)) return undefined;
  const element = facts(ArrayType.element(array as never));
  return element.kind === "object" ? { kind: "array", members: members(element) } : undefined;
}
