/**
 * The type printer: TypeScript text of type nodes and
 * of the type-domain nodes they hold (signature parameters and their binding patterns, type
 * parameters, annotations). One spelling per node, so `parse(print(g)) ≅ g`: parentheses appear
 * only where TypeScript's grammar needs them, and `(A)` and `A` share an id.
 *
 * The printer writes through a `TypePrintSink`. The NF printer's sink attaches comments and
 * records sites; `typeNodeText` uses a plain string sink (template facts keep an opaque type's
 * printed text for the checker and diagnostics).
 */
import {
  ArrayPattern,
  ArrayType,
  CallSig,
  ComputedGetterSig,
  ComputedMethodSig,
  ComputedName,
  ComputedPatternProp,
  ComputedPropertySig,
  ComputedSetterSig,
  ConditionalType,
  ConstructSig,
  ConstructorType,
  FunctionType,
  GetterSig,
  Ident,
  ImportAttrs,
  ImportType,
  IndexSig,
  IndexedAccessType,
  InferType,
  IntersectionType,
  LiteralType,
  MappedType,
  MethodSig,
  NamedTupleMember,
  ObjectPattern,
  ObjectType,
  OptionalType,
  Param,
  ParamList,
  PatternParam,
  PatternProp,
  PropertySig,
  RestElement,
  RestType,
  SetterSig,
  TemplateType,
  TupleType,
  TypeAnn,
  TypeKeyword,
  TypeOperator,
  TypeParam,
  TypeParams,
  TypePredicate,
  TypeQuery,
  TypeRef,
  UnionType,
} from "./generated/nodes.gen";
import type { ImportTargetV1 } from "./import-target";
import { importTargetOf } from "./import-target";
import type { NormNode } from "./node";
import type { NodeLike } from "./schema/node-family";

/**
 * Binding strength of a type, weakest first: function, constructor, conditional and constrained
 * `infer` types extend rightward as far as they can; postfix types (`T[]`, `T[K]`) bind tightest
 * after primaries.
 */
export const TYPE_PREC = Object.freeze({
  top: 0,
  union: 1,
  intersection: 2,
  operator: 3,
  postfix: 4,
  primary: 5,
});

/**
 * Where the printer writes. The NF printer's implementation attaches comments and records sites.
 *
 * The calls nest as brackets (`enter`/`exit`, `open`/`close`, `sameLineOpen`/`sameLineClose`)
 * instead of taking callbacks, so one type level costs few native frames. A throw abandons the
 * print and its sink, so the brackets need no unwinding.
 */
export interface TypePrintSink {
  write(text: string): void;
  /**
   * Write `text`, which spells atom `atom` of the node at the current path, as its name token.
   */
  writeName(text: string, atom: number): void;
  /** Enter child `index` of the node being printed; `exit` leaves it. */
  enter(index: number): void;
  exit(): void;
  /** Start `node` (its path already entered), after `(` when `grouped`; `close` ends it. */
  open(node: NormNode, grouped: boolean): void;
  close(node: NormNode, grouped: boolean): void;
  /** Until `sameLineClose`, the next token must follow on the same line (`T[]`, `C extends`, `T?`). */
  sameLineOpen(): void;
  sameLineClose(): void;
  /** Comments at an inline anchor of the node being printed (`inside` an empty object type). */
  inline(anchor: string): void;
  /**
   * Whether a comment trails the node at the current path. An object type's last member then keeps
   * its `;`, so the comment still follows the member and not the member's type when reparsed.
   */
  hasTrailingComment(): boolean;
  /** The next `}` continues a template literal type; comment attachment reads its offset. */
  continueTemplate(): void;
  /** The specifier an `ImportType` target prints as in the module being printed. */
  importSpecifier(target: ImportTargetV1): string;
}

/**
 * Whether a conditional type may print bare here. TypeScript parses the `extends` type of a
 * conditional (and an `infer` constraint) with conditional types disallowed, until a primary type
 * or a function's return type re-allows them; a conditional printed bare there would change shape.
 */
type ConditionalContext = "allow" | "disallow";

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

const fail = (detail: string): never => {
  throw new Error(`KST_MALFORMED_WIRE_INPUT: type printer: ${detail}`);
};

/** The binding strength of a type node (`TYPE_PREC`). */
export function typePrec(node: NodeLike): number {
  switch (node.kind) {
    case "FunctionType":
    case "ConstructorType":
    case "ConditionalType":
    case "TypePredicate":
      return TYPE_PREC.top;
    case "InferType":
      return InferType.constraint(node as never) === undefined ? TYPE_PREC.operator : TYPE_PREC.top;
    case "UnionType":
      return TYPE_PREC.union;
    case "IntersectionType":
      return TYPE_PREC.intersection;
    case "TypeOperator":
      return TYPE_PREC.operator;
    case "ArrayType":
    case "IndexedAccessType":
      return TYPE_PREC.postfix;
    default:
      return TYPE_PREC.primary;
  }
}

/** A static member, property-pattern or label key: an identifier or a JSON string. */
export function typeMemberKeyText(key: string): string {
  return IDENT_RE.test(key) ? key : JSON.stringify(key);
}

/**
 * A method signature's static name. A bare `new` followed by `(` or `<` is a construct signature,
 * so a method named `new` prints quoted. No other bare member name changes the parse: `get`, `set`
 * and `readonly` act as keywords only before a member name, which a method's `(`, `<` or `?` is not.
 */
function methodNameText(name: string): string {
  return name === "new" ? JSON.stringify(name) : typeMemberKeyText(name);
}

/** A static member name, `text` as it prints: a name token when it is the name itself, not quoted. */
function memberName(name: string, text: string, sink: TypePrintSink): void {
  if (text === name) sink.writeName(text, 0);
  else sink.write(text);
}

/**
 * A number literal type's value. TypeScript folds a literal past the double range (`1e400`) to
 * `Infinity`, which has no literal spelling; it prints as a literal that folds back to it.
 */
function numberLiteralText(value: string): string {
  return value === "Infinity" ? "1e999" : value === "-Infinity" ? "-1e999" : value;
}

function escapeTemplate(cooked: string): string {
  return cooked
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\$\{/g, "\\${")
    .replace(/\r/g, "\\r");
}

/**
 * Print a type node (a `ReturnType` class member or a tuple element) at binding strength
 * `minPrec`; its path is already entered.
 */
export function printType(node: NormNode, minPrec: number, sink: TypePrintSink): void {
  printTypeIn(node, minPrec, "allow", sink);
}

/** One type level: `printTypeIn` → the kind's printer → `childType` → `printTypeIn`. */
function printTypeIn(
  node: NormNode,
  minPrec: number,
  context: ConditionalContext,
  sink: TypePrintSink,
): void {
  const prec = typePrec(node);
  // A constrained `infer` keeps its constraint only where no `?` follows or conditionals are disallowed.
  const grouped =
    prec < minPrec ||
    (context === "disallow" && ConditionalType.is(node)) ||
    (context === "allow" && InferType.is(node) && InferType.constraint(node) !== undefined);
  sink.open(node, grouped);
  // Inside parentheses TypeScript re-allows conditional types.
  const inner = grouped ? "allow" : context;
  switch (node.kind) {
    case "TypeRef":
      typeRef(node, sink);
      break;
    case "TypeKeyword":
      sink.write(TypeKeyword.keyword(node as NormNode & { readonly kind: "TypeKeyword" }));
      break;
    case "LiteralType":
      literalType(node, sink);
      break;
    case "TemplateType":
      templateType(node, sink);
      break;
    case "UnionType":
    case "IntersectionType":
      unionOrIntersection(node, inner, sink);
      break;
    case "ArrayType":
      arrayType(node, sink);
      break;
    case "TupleType":
      tupleType(node, sink);
      break;
    case "OptionalType":
      optionalType(node, sink);
      break;
    case "RestType":
      restType(node, sink);
      break;
    case "NamedTupleMember":
      namedTupleMember(node, sink);
      break;
    case "FunctionType":
    case "ConstructorType":
      functionType(node, inner, sink);
      break;
    case "ObjectType":
      objectType(node, sink);
      break;
    case "TypeOperator":
      typeOperator(node, inner, sink);
      break;
    case "IndexedAccessType":
      indexedAccessType(node, sink);
      break;
    case "ConditionalType":
      conditionalType(node, inner, sink);
      break;
    case "InferType":
      inferType(node, sink);
      break;
    case "MappedType":
      mappedType(node, sink);
      break;
    case "TypeQuery":
      typeQuery(node, sink);
      break;
    case "ImportType":
      importType(node, sink);
      break;
    case "ThisType":
      sink.write("this");
      break;
    case "TypePredicate":
      typePredicate(node, sink);
      break;
    default:
      fail(`${node.kind} is not a type`);
  }
  sink.close(node, grouped);
}

/** A child type at `index` of the node being printed. */
function childType(
  index: number,
  child: NormNode,
  minPrec: number,
  context: ConditionalContext,
  sink: TypePrintSink,
): void {
  sink.enter(index);
  printTypeIn(child, minPrec, context, sink);
  sink.exit();
}

/**
 * The binding strength a type argument needs. A leading generic function or constructor type
 * would print `<<T>`, which TypeScript reads as a shift (its `parenthesizeLeadingTypeArgument`).
 */
function typeArgPrec(arg: NormNode, leading: boolean): number {
  if (!leading) return TYPE_PREC.top;
  const generic =
    (FunctionType.is(arg) && FunctionType.typeParams(arg) !== undefined) ||
    (ConstructorType.is(arg) && ConstructorType.typeParams(arg) !== undefined);
  return generic ? TYPE_PREC.union : TYPE_PREC.top;
}

function typeArgs(args: readonly NormNode[], base: number, sink: TypePrintSink): void {
  if (args.length === 0) return;
  sink.write("<");
  for (let index = 0; index < args.length; index += 1) {
    if (index > 0) sink.write(", ");
    const arg = args[index]!;
    childType(base + index, arg, typeArgPrec(arg, index === 0), "allow", sink);
  }
  sink.write(">");
}

function typeRef(node: NormNode, sink: TypePrintSink): void {
  const ref = node as NormNode & { readonly kind: "TypeRef" };
  sink.write(TypeRef.name(ref).join("."));
  typeArgs(TypeRef.args(ref), 0, sink);
}

function literalType(node: NormNode, sink: TypePrintSink): void {
  const literal = node as NormNode & { readonly kind: "LiteralType" };
  const value = LiteralType.value(literal);
  const type = LiteralType.type(literal);
  sink.write(
    type === "string"
      ? JSON.stringify(value)
      : type === "number"
        ? numberLiteralText(value)
        : value,
  );
}

function templateType(node: NormNode, sink: TypePrintSink): void {
  const template = node as NormNode & { readonly kind: "TemplateType" };
  sink.write("`");
  const count = TemplateType.spanCount(template);
  for (let index = 0; index < count; index += 1) {
    sink.write(`${escapeTemplate(TemplateType.text(template, index))}\${`);
    childType(index, TemplateType.span(template, index), TYPE_PREC.top, "allow", sink);
    sink.continueTemplate();
    sink.write("}");
  }
  sink.write(`${escapeTemplate(TemplateType.text(template, count))}\``);
}

function unionOrIntersection(
  node: NormNode,
  context: ConditionalContext,
  sink: TypePrintSink,
): void {
  const union = UnionType.is(node);
  const members: readonly NormNode[] = union
    ? UnionType.members(node)
    : IntersectionType.members(node as never);
  const minPrec = union ? TYPE_PREC.intersection : TYPE_PREC.operator;
  for (let index = 0; index < members.length; index += 1) {
    if (index > 0) sink.write(union ? " | " : " & ");
    childType(index, members[index]!, minPrec, context, sink);
  }
}

function arrayType(node: NormNode, sink: TypePrintSink): void {
  const array = node as NormNode & { readonly kind: "ArrayType" };
  sink.sameLineOpen();
  childType(ArrayType.slots.element, ArrayType.element(array), TYPE_PREC.postfix, "allow", sink);
  sink.sameLineClose();
  sink.write("[]");
}

function tupleType(node: NormNode, sink: TypePrintSink): void {
  const elements: readonly NormNode[] = TupleType.elements(
    node as NormNode & { readonly kind: "TupleType" },
  );
  sink.write("[");
  for (let index = 0; index < elements.length; index += 1) {
    if (index > 0) sink.write(", ");
    childType(index, elements[index]!, TYPE_PREC.top, "allow", sink);
  }
  sink.write("]");
}

function optionalType(node: NormNode, sink: TypePrintSink): void {
  const optional = node as NormNode & { readonly kind: "OptionalType" };
  sink.sameLineOpen();
  childType(OptionalType.slots.type, OptionalType.type(optional), TYPE_PREC.postfix, "allow", sink);
  sink.sameLineClose();
  sink.write("?");
}

function restType(node: NormNode, sink: TypePrintSink): void {
  const rest = node as NormNode & { readonly kind: "RestType" };
  sink.write("...");
  childType(RestType.slots.type, RestType.type(rest), TYPE_PREC.top, "allow", sink);
}

function namedTupleMember(node: NormNode, sink: TypePrintSink): void {
  const member = node as NormNode & { readonly kind: "NamedTupleMember" };
  const marker = NamedTupleMember.marker(member);
  sink.write(
    `${marker === "rest" ? "..." : ""}${NamedTupleMember.label(member)}${marker === "optional" ? "?" : ""}: `,
  );
  childType(
    NamedTupleMember.slots.type,
    NamedTupleMember.type(member),
    TYPE_PREC.top,
    "allow",
    sink,
  );
}

function functionType(node: NormNode, context: ConditionalContext, sink: TypePrintSink): void {
  if (ConstructorType.is(node))
    sink.write(ConstructorType.abstract(node) ? "abstract new " : "new ");
  const fn = node as NormNode & { readonly kind: "FunctionType" };
  signature(
    FunctionType.typeParams(fn),
    FunctionType.params(fn),
    FunctionType.slots,
    context,
    sink,
  );
  sink.write(" => ");
  // A function's return type re-allows conditional types.
  childType(FunctionType.slots.returns, FunctionType.returns(fn)!, TYPE_PREC.top, "allow", sink);
}

function objectType(node: NormNode, sink: TypePrintSink): void {
  const members: readonly NormNode[] = ObjectType.members(
    node as NormNode & { readonly kind: "ObjectType" },
  );
  if (members.length === 0) {
    sink.write("{");
    sink.inline("inside");
    sink.write("}");
    return;
  }
  sink.write("{ ");
  for (let index = 0; index < members.length; index += 1) {
    if (index > 0) sink.write(" ");
    sink.enter(index);
    printTypeMember(
      members[index]!,
      index < members.length - 1 || sink.hasTrailingComment() ? ";" : "",
      sink,
    );
    sink.exit();
  }
  sink.write(" }");
}

function typeOperator(node: NormNode, context: ConditionalContext, sink: TypePrintSink): void {
  const operator = node as NormNode & { readonly kind: "TypeOperator" };
  sink.write(`${TypeOperator.op(operator)} `);
  childType(
    TypeOperator.slots.type,
    TypeOperator.type(operator),
    TYPE_PREC.operator,
    context,
    sink,
  );
}

function indexedAccessType(node: NormNode, sink: TypePrintSink): void {
  const access = node as NormNode & { readonly kind: "IndexedAccessType" };
  sink.sameLineOpen();
  childType(
    IndexedAccessType.slots.object,
    IndexedAccessType.object(access),
    TYPE_PREC.postfix,
    "allow",
    sink,
  );
  sink.sameLineClose();
  sink.write("[");
  childType(
    IndexedAccessType.slots.index,
    IndexedAccessType.index(access),
    TYPE_PREC.top,
    "allow",
    sink,
  );
  sink.write("]");
}

function conditionalType(node: NormNode, context: ConditionalContext, sink: TypePrintSink): void {
  const conditional = node as NormNode & { readonly kind: "ConditionalType" };
  sink.sameLineOpen();
  childType(
    ConditionalType.slots.check,
    ConditionalType.check(conditional),
    TYPE_PREC.union,
    context,
    sink,
  );
  sink.sameLineClose();
  sink.write(" extends ");
  childType(
    ConditionalType.slots.extends,
    ConditionalType.extends(conditional),
    TYPE_PREC.top,
    "disallow",
    sink,
  );
  sink.write(" ? ");
  childType(
    ConditionalType.slots.whenTrue,
    ConditionalType.whenTrue(conditional),
    TYPE_PREC.top,
    "allow",
    sink,
  );
  sink.write(" : ");
  childType(
    ConditionalType.slots.whenFalse,
    ConditionalType.whenFalse(conditional),
    TYPE_PREC.top,
    "allow",
    sink,
  );
}

function inferType(node: NormNode, sink: TypePrintSink): void {
  const infer = node as NormNode & { readonly kind: "InferType" };
  sink.write(`infer ${InferType.name(infer)}`);
  const constraint = InferType.constraint(infer);
  if (constraint !== undefined) {
    sink.write(" extends ");
    childType(InferType.slots.constraint, constraint, TYPE_PREC.top, "disallow", sink);
  }
}

function mappedType(node: NormNode, sink: TypePrintSink): void {
  const mapped = node as NormNode & { readonly kind: "MappedType" };
  const readonly = MappedType.readonly(mapped);
  const optional = MappedType.optional(mapped);
  sink.write(`{ ${readonly === undefined ? "" : `${readonly} `}[${MappedType.key(mapped)} in `);
  childType(
    MappedType.slots.constraint,
    MappedType.constraint(mapped),
    TYPE_PREC.top,
    "allow",
    sink,
  );
  const as = MappedType.as(mapped);
  if (as !== undefined) {
    sink.write(" as ");
    childType(MappedType.slots.as, as, TYPE_PREC.top, "allow", sink);
  }
  sink.write(`]${optional ?? ""}: `);
  childType(MappedType.slots.template, MappedType.template(mapped), TYPE_PREC.top, "allow", sink);
  sink.write(" }");
}

function typeQuery(node: NormNode, sink: TypePrintSink): void {
  const query = node as NormNode & { readonly kind: "TypeQuery" };
  sink.write(`typeof ${TypeQuery.name(query).join(".")}`);
  typeArgs(TypeQuery.args(query), 0, sink);
}

function importType(node: NormNode, sink: TypePrintSink): void {
  const imported = node as NormNode & { readonly kind: "ImportType" };
  if (ImportType.mode(imported) === "typeof") sink.write("typeof ");
  sink.write(`import(${JSON.stringify(sink.importSpecifier(importTargetOf(imported)!))}`);
  const attributes = ImportType.attributes(imported);
  if (attributes !== undefined) {
    // The attributes node spans the inner braces, as TypeScript's `ImportAttributes` does.
    sink.write(", { with: ");
    sink.enter(ImportType.slots.attributes);
    sink.open(attributes, false);
    const pairs: string[] = [];
    for (let index = 0; index < ImportAttrs.pairCount(attributes); index += 1) {
      pairs.push(
        `${typeMemberKeyText(ImportAttrs.pairKey(attributes, index))}: ` +
          JSON.stringify(ImportAttrs.pairValue(attributes, index)),
      );
    }
    sink.write(`{ ${pairs.join(", ")} }`);
    sink.close(attributes, false);
    sink.exit();
    sink.write(" }");
  }
  sink.write(")");
  for (const segment of ImportType.qualifier(imported)) sink.write(`.${segment}`);
  typeArgs(ImportType.args(imported), ImportType.slots.attributes + 1, sink);
}

function typePredicate(node: NormNode, sink: TypePrintSink): void {
  const predicate = node as NormNode & { readonly kind: "TypePredicate" };
  const type = TypePredicate.type(predicate);
  sink.write(
    `${TypePredicate.mode(predicate) === "asserts" ? "asserts " : ""}${TypePredicate.subject(predicate)}`,
  );
  if (type !== undefined) {
    sink.write(" is ");
    childType(TypePredicate.slots.type, type, TYPE_PREC.top, "allow", sink);
  }
}

/** `<T>(params)`: a signature's type parameters and parameter list. */
function signature(
  typeParams: NormNode | undefined,
  params: NormNode,
  slots: { readonly params: number; readonly typeParams: number },
  context: ConditionalContext,
  sink: TypePrintSink,
): void {
  if (typeParams !== undefined) {
    sink.enter(slots.typeParams);
    printTypeParams(typeParams, sink, context);
    sink.exit();
  }
  sink.write("(");
  sink.enter(slots.params);
  signatureParams(params, context, sink);
  sink.exit();
  sink.write(")");
}

/** `: R` after a member signature's parameters, when it has a return type. */
function memberReturn(slot: number, returns: NormNode | undefined, sink: TypePrintSink): void {
  if (returns === undefined) return;
  sink.write(": ");
  childType(slot, returns, TYPE_PREC.top, "allow", sink);
}

/** `[A.B]` of a computed member or pattern key, at `slot`. */
function computedName(slot: number, name: NormNode, sink: TypePrintSink): void {
  sink.enter(slot);
  sink.open(name, false);
  sink.write(
    `[${ComputedName.name(name as NormNode & { readonly kind: "ComputedName" }).join(".")}]`,
  );
  sink.close(name, false);
  sink.exit();
}

/**
 * Print one `TypeMember` (its path already entered), followed by `terminator` inside its span, so a
 * comment after the member's `;` stays the member's.
 */
export function printTypeMember(member: NormNode, terminator: string, sink: TypePrintSink): void {
  sink.open(member, false);
  memberInner(member, sink);
  if (terminator !== "") sink.write(terminator);
  sink.close(member, false);
}

function memberInner(member: NormNode, sink: TypePrintSink): void {
  if (PropertySig.is(member) || ComputedPropertySig.is(member)) {
    const computed = ComputedPropertySig.is(member);
    const readonly = computed
      ? ComputedPropertySig.readonly(member)
      : PropertySig.readonly(member as never);
    const optional = computed
      ? ComputedPropertySig.optional(member)
      : PropertySig.optional(member as never);
    if (readonly) sink.write("readonly ");
    if (computed)
      computedName(ComputedPropertySig.slots.name, ComputedPropertySig.name(member), sink);
    else
      memberName(
        PropertySig.name(member as never),
        typeMemberKeyText(PropertySig.name(member as never)),
        sink,
      );
    if (optional) sink.write("?");
    const type = computed ? ComputedPropertySig.type(member) : PropertySig.type(member as never);
    const slot = computed ? ComputedPropertySig.slots.type : PropertySig.slots.type;
    memberReturn(slot, type, sink);
  } else if (MethodSig.is(member) || ComputedMethodSig.is(member)) {
    const computed = ComputedMethodSig.is(member);
    if (computed) computedName(ComputedMethodSig.slots.name, ComputedMethodSig.name(member), sink);
    else
      memberName(
        MethodSig.name(member as never),
        methodNameText(MethodSig.name(member as never)),
        sink,
      );
    const optional = computed
      ? ComputedMethodSig.optional(member)
      : MethodSig.optional(member as never);
    if (optional) sink.write("?");
    const fields = computed
      ? {
          typeParams: ComputedMethodSig.typeParams(member),
          params: ComputedMethodSig.params(member),
          returns: ComputedMethodSig.returns(member),
          slots: ComputedMethodSig.slots,
        }
      : {
          typeParams: MethodSig.typeParams(member as never),
          params: MethodSig.params(member as never),
          returns: MethodSig.returns(member as never),
          slots: MethodSig.slots,
        };
    signature(fields.typeParams, fields.params, fields.slots, "allow", sink);
    memberReturn(fields.slots.returns, fields.returns, sink);
  } else if (GetterSig.is(member) || ComputedGetterSig.is(member)) {
    sink.write("get ");
    if (ComputedGetterSig.is(member)) {
      computedName(ComputedGetterSig.slots.name, ComputedGetterSig.name(member), sink);
      sink.write("()");
      memberReturn(ComputedGetterSig.slots.returns, ComputedGetterSig.returns(member), sink);
    } else {
      memberName(
        GetterSig.name(member as never),
        typeMemberKeyText(GetterSig.name(member as never)),
        sink,
      );
      sink.write("()");
      memberReturn(GetterSig.slots.returns, GetterSig.returns(member as never), sink);
    }
  } else if (SetterSig.is(member) || ComputedSetterSig.is(member)) {
    sink.write("set ");
    let params: NormNode;
    let slot: number;
    if (ComputedSetterSig.is(member)) {
      computedName(ComputedSetterSig.slots.name, ComputedSetterSig.name(member), sink);
      params = ComputedSetterSig.params(member);
      slot = ComputedSetterSig.slots.params;
    } else {
      memberName(
        SetterSig.name(member as never),
        typeMemberKeyText(SetterSig.name(member as never)),
        sink,
      );
      params = SetterSig.params(member as never);
      slot = SetterSig.slots.params;
    }
    sink.write("(");
    sink.enter(slot);
    signatureParams(params, "allow", sink);
    sink.exit();
    sink.write(")");
  } else if (CallSig.is(member) || ConstructSig.is(member)) {
    const construct = ConstructSig.is(member);
    if (construct) sink.write("new ");
    const call = member as NormNode & { readonly kind: "CallSig" };
    signature(CallSig.typeParams(call), CallSig.params(call), CallSig.slots, "allow", sink);
    memberReturn(CallSig.slots.returns, CallSig.returns(call), sink);
  } else if (IndexSig.is(member)) {
    if (IndexSig.readonly(member)) sink.write("readonly ");
    sink.write("[");
    sink.enter(IndexSig.slots.params);
    signatureParams(IndexSig.params(member), "allow", sink);
    sink.exit();
    sink.write("]: ");
    childType(IndexSig.slots.type, IndexSig.type(member), TYPE_PREC.top, "allow", sink);
  } else {
    fail(`${member.kind} is not a type member`);
  }
}

/** `<const T extends C = D, U>`: a signature's type parameter list (its path already entered). */
export function printTypeParams(
  list: NormNode,
  sink: TypePrintSink,
  context: ConditionalContext = "allow",
): void {
  sink.open(list, false);
  sink.write("<");
  const params: readonly NormNode[] = TypeParams.params(
    list as NormNode & { readonly kind: "TypeParams" },
  );
  for (let index = 0; index < params.length; index += 1) {
    if (index > 0) sink.write(", ");
    sink.enter(index);
    printTypeParam(params[index]!, context, sink);
    sink.exit();
  }
  sink.write(">");
  sink.close(list, false);
}

function printTypeParam(param: NormNode, context: ConditionalContext, sink: TypePrintSink): void {
  const typed = param as NormNode & { readonly kind: "TypeParam" };
  sink.open(param, false);
  if (TypeParam.const(typed)) sink.write("const ");
  sink.write(TypeParam.name(typed));
  const constraint = TypeParam.constraint(typed);
  if (constraint !== undefined) {
    sink.enter(TypeParam.slots.constraint);
    typeAnnBody(constraint, " extends ", TYPE_PREC.top, context, sink);
    sink.exit();
  }
  const fallback = TypeParam.default(typed);
  if (fallback !== undefined) {
    sink.enter(TypeParam.slots.default);
    typeAnnBody(fallback, " = ", TYPE_PREC.top, context, sink);
    sink.exit();
  }
  sink.close(param, false);
}

/** A `TypeAnn` (its path already entered) as `<lead><type>`, the `TypeAnn` spanning both. */
function typeAnnBody(
  typeAnn: NormNode,
  lead: string,
  minPrec: number,
  context: ConditionalContext,
  sink: TypePrintSink,
): void {
  sink.open(typeAnn, false);
  sink.write(lead);
  sink.enter(TypeAnn.slots.type);
  printTypeIn(
    TypeAnn.type(typeAnn as NormNode & { readonly kind: "TypeAnn" }),
    minPrec,
    context,
    sink,
  );
  sink.exit();
  sink.close(typeAnn, false);
}

/**
 * The type of a `TypeAnn` (its path already entered), printed as `<lead><type>` within the
 * `TypeAnn`'s span: `: T` of an annotation, `as T`.
 */
export function printTypeAnn(typeAnn: NormNode, lead: string, sink: TypePrintSink): void {
  typeAnnBody(typeAnn, lead, TYPE_PREC.top, "allow", sink);
}

/**
 * A value-side type argument (`f<T>()`, `<C<T> />`): a `TypeAnn` (its path already entered),
 * parenthesized when it is the `leading` argument and would otherwise print `<<`.
 */
export function printTypeArgAnn(typeAnn: NormNode, leading: boolean, sink: TypePrintSink): void {
  const type = TypeAnn.type(typeAnn as NormNode & { readonly kind: "TypeAnn" });
  typeAnnBody(typeAnn, "", typeArgPrec(type, leading), "allow", sink);
}

/** The parameters of a signature's `ParamList` (its path already entered), without parentheses. */
function signatureParams(list: NormNode, context: ConditionalContext, sink: TypePrintSink): void {
  sink.open(list, false);
  const params: readonly NormNode[] = ParamList.params(
    list as NormNode & { readonly kind: "ParamList" },
  );
  for (let index = 0; index < params.length; index += 1) {
    if (index > 0) sink.write(", ");
    sink.enter(index);
    signatureParam(params[index]!, context, sink);
    sink.exit();
  }
  sink.close(list, false);
}

function signatureParam(param: NormNode, context: ConditionalContext, sink: TypePrintSink): void {
  sink.open(param, false);
  let type: NormNode | undefined;
  let typeSlot: number;
  if (Param.is(param)) {
    if (Param.default(param) !== undefined) fail("a signature parameter has a default");
    sink.write(`${Param.name(param)}${Param.optional(param) ? "?" : ""}`);
    type = Param.type(param);
    typeSlot = Param.slots.type;
  } else if (PatternParam.is(param)) {
    if (PatternParam.default(param) !== undefined) fail("a signature parameter has a default");
    sink.enter(PatternParam.slots.pattern);
    bindingPattern(PatternParam.pattern(param), sink);
    sink.exit();
    if (PatternParam.optional(param)) sink.write("?");
    type = PatternParam.type(param);
    typeSlot = PatternParam.slots.type;
  } else {
    return fail(`${param.kind} is not a parameter`);
  }
  if (type !== undefined) {
    sink.enter(typeSlot);
    typeAnnBody(type, ": ", TYPE_PREC.top, context, sink);
    sink.exit();
  }
  sink.close(param, false);
}

/** A binding pattern or name of a signature parameter (its path already entered). */
function bindingPattern(node: NormNode, sink: TypePrintSink): void {
  sink.open(node, false);
  if (Ident.is(node)) {
    sink.write(Ident.name(node));
  } else if (RestElement.is(node)) {
    sink.write("...");
    sink.enter(RestElement.slots.target);
    bindingPattern(RestElement.target(node), sink);
    sink.exit();
  } else if (ArrayPattern.is(node)) {
    sink.write("[");
    const count = ArrayPattern.elementCount(node);
    for (let index = 0; index < count; index += 1) {
      const element: NormNode = ArrayPattern.element(node, index);
      if (index > 0) sink.write(", ");
      if (element.kind !== "Missing") {
        sink.enter(index);
        bindingPattern(element, sink);
        sink.exit();
      }
    }
    // `[a, ,]`: a trailing hole needs its comma.
    if (count > 0 && ArrayPattern.element(node, count - 1).kind === "Missing") sink.write(",");
    sink.write("]");
  } else if (ObjectPattern.is(node)) {
    const count = ObjectPattern.propertyCount(node);
    if (count === 0) {
      sink.write("{}");
    } else {
      sink.write("{ ");
      for (let index = 0; index < count; index += 1) {
        if (index > 0) sink.write(", ");
        sink.enter(index);
        bindingPattern(ObjectPattern.property(node, index), sink);
        sink.exit();
      }
      sink.write(" }");
    }
  } else if (PatternProp.is(node)) {
    if (PatternProp.default(node) !== undefined)
      fail("a signature parameter pattern has a default");
    const key = PatternProp.key(node);
    const target = PatternProp.target(node);
    if (!(Ident.is(target) && Ident.name(target) === key))
      sink.write(`${typeMemberKeyText(key)}: `);
    sink.enter(PatternProp.slots.target);
    bindingPattern(target, sink);
    sink.exit();
  } else if (ComputedPatternProp.is(node)) {
    computedName(ComputedPatternProp.slots.key, ComputedPatternProp.key(node), sink);
    sink.write(": ");
    sink.enter(ComputedPatternProp.slots.target);
    bindingPattern(ComputedPatternProp.target(node), sink);
    sink.exit();
  } else {
    fail(`${node.kind} is not a signature binding pattern`);
  }
  sink.close(node, false);
}

/** Spells an import target in the module being printed. */
export type ImportSpecifierSpelling = (target: ImportTargetV1) => string;

/**
 * The spelling available without a module path: a package target prints its name; a project or
 * unresolved target needs the module's path and the project path set, so printing one without
 * them is a system fault (KST_NORMALIZATION_INVARIANT_BROKEN), never a guessed spelling.
 */
export const packageImportSpecifier: ImportSpecifierSpelling = (target) => {
  if (target.kind === "package") return target.target;
  throw new Error(
    `KST_NORMALIZATION_INVARIANT_BROKEN: cannot print the ${target.kind} import target ${JSON.stringify(target.target)} without its module path`,
  );
};

/** A sink that only accumulates text: no comments, no sites. */
class TextTypeSink implements TypePrintSink {
  text = "";
  constructor(readonly importSpecifier: ImportSpecifierSpelling) {}
  write(text: string): void {
    this.text += text;
  }
  writeName(text: string): void {
    this.text += text;
  }
  enter(_index: number): void {}
  exit(): void {}
  open(_node: NormNode, grouped: boolean): void {
    if (grouped) this.text += "(";
  }
  close(_node: NormNode, grouped: boolean): void {
    if (grouped) this.text += ")";
  }
  sameLineOpen(): void {}
  sameLineClose(): void {}
  inline(_anchor: string): void {}
  hasTrailingComment(): boolean {
    return false;
  }
  continueTemplate(): void {}
}

/**
 * A type node printed as TypeScript type text without comments; a type member prints as the object
 * type `{ member }` that holds only it.
 */
export function typeNodeText(node: NodeLike, importSpecifier: ImportSpecifierSpelling): string {
  const sink = new TextTypeSink(importSpecifier);
  if (isTypeMemberKind(node.kind)) {
    sink.write("{ ");
    printTypeMember(node as NormNode, "", sink);
    sink.write(" }");
  } else {
    printType(node as NormNode, TYPE_PREC.top, sink);
  }
  return sink.text;
}

/** The `TypeMember` class: members of an object type or interface. */
export function isTypeMemberKind(kind: string): boolean {
  switch (kind) {
    case "PropertySig":
    case "MethodSig":
    case "GetterSig":
    case "SetterSig":
    case "CallSig":
    case "ConstructSig":
    case "IndexSig":
    case "ComputedPropertySig":
    case "ComputedMethodSig":
    case "ComputedGetterSig":
    case "ComputedSetterSig":
      return true;
    default:
      return false;
  }
}
