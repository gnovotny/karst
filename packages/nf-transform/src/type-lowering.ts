/**
 * TypeScript type syntax → type nodes (docs/specs/nf-ir.md#representation). One spelling
 * per type: parentheses, a leading `|` or `&`, a literal's sign and spelling, and a literal computed
 * key fold away, and `null` is the keyword type. Signature parameters below the type edge accept
 * any identifier (`this` included) and take no default.
 *
 * Every lowered type-domain node carries a `span`, the comment-owner span of its authored
 * syntax; it never enters identity.
 *
 * Depth: `d` is a node's exact depth below its type edge (the `TypeAnn`, interface member or
 * heritage reference at 0), and lowering refuses past `MAX_NF_DEPTH` (KST_SOURCE_NESTING_DEPTH_EXCEEDED). The printer
 * counts the same depth, so every admitted type prints within that bound.
 */
import ts from "@typescript/typescript6";
import { TYPE_PARAM_CONST_ATOM, type ImportTargetV1 } from "@karst/nf-core";
import { MAX_NF_DEPTH, NormalizeError, proto, type ProtoNameSpan, type ProtoNode } from "./proto";

/** What lowering reports through: the caller's KST_UNSUPPORTED_SOURCE_FORM refusal, failure and depth bound. */
export interface TypeLoweringContext {
  readonly sf: ts.SourceFile;
  /** Refuse a form the type nodes cannot represent (KST_UNSUPPORTED_SOURCE_FORM, at the node's span). */
  unsupported(node: ts.Node): never;
  /** KST_UNSUPPORTED_SOURCE_FORM with a detail. */
  fail(detail: string): never;
  /** KST_SOURCE_NESTING_DEPTH_EXCEEDED: nesting beyond the normal-form depth bound. */
  failDepth(): never;
  /** The target an `import("…")` type names; refuses one that has none. */
  importTarget(specifier: string, node: ts.Node): ImportTargetV1;
}

/** Attach the comment-owner span of `node`'s authored syntax; not part of identity. */
function spanned(cx: TypeLoweringContext, lowered: ProtoNode, node: ts.Node): ProtoNode {
  return { ...lowered, span: { start: node.getStart(cx.sf), end: node.end } };
}

/** A parameter list spans its parameters, or the empty position inside `()`, as it prints. */
export function paramListSpanned(
  sf: ts.SourceFile,
  lowered: ProtoNode,
  list: ts.NodeArray<ts.Node>,
): ProtoNode {
  const start = list.length === 0 ? list.pos : list[0]!.getStart(sf);
  return { ...lowered, span: { start, end: list.length === 0 ? list.pos : list.at(-1)!.end } };
}

/** A type parameter list spans its `<…>`, as it prints. */
export function typeParamsSpanned(
  sf: ts.SourceFile,
  lowered: ProtoNode,
  list: ts.NodeArray<ts.Node>,
): ProtoNode {
  return { ...lowered, span: { start: list.pos - 1, end: sf.text.indexOf(">", list.end) + 1 } };
}

/**
 * A type parameter's constraint or default annotation spans its `extends` or `=` lead, as it
 * prints: from the first non-space character at or after `from`.
 */
export function leadSpanned(sf: ts.SourceFile, annotation: ProtoNode, from: number): ProtoNode {
  if (annotation.span === undefined) return annotation;
  let start = from;
  while (start < annotation.span.start && /\s/u.test(sf.text[start]!)) start += 1;
  return { ...annotation, span: { start, end: annotation.span.end } };
}

/** KST_COMPUTED_TYPE_KEY_UNSUPPORTED: a computed type key that is not an entity name. */
function refuseComputedKey(cx: TypeLoweringContext, key: ts.ComputedPropertyName): never {
  const start = key.expression.getStart(cx.sf);
  const { line, character } = cx.sf.getLineAndCharacterOfPosition(start);
  throw new NormalizeError(
    "KST_COMPUTED_TYPE_KEY_UNSUPPORTED",
    `a computed key inside a type must name a constant: ${key.expression.getText(cx.sf)} is not an entity name; ` +
      "declare it as a module-scope const and write the key as that name",
    {
      id: "name-computed-type-key",
      params: {
        key: key.expression.getText(cx.sf),
        candidateStart: start,
        candidateEnd: key.expression.end,
        candidateLine: line + 1,
        candidateColumn: character + 1,
      },
    },
  );
}

/**
 * The keyword a keyword type node spells. A function, not a module-level table: reading
 * `ts.SyntaxKind` at load would keep TypeScript in bundles that import normalization but never
 * lower a type (the served host child).
 */
function keywordType(kind: ts.SyntaxKind): string | undefined {
  switch (kind) {
    case ts.SyntaxKind.AnyKeyword:
      return "any";
    case ts.SyntaxKind.UnknownKeyword:
      return "unknown";
    case ts.SyntaxKind.NeverKeyword:
      return "never";
    case ts.SyntaxKind.VoidKeyword:
      return "void";
    case ts.SyntaxKind.UndefinedKeyword:
      return "undefined";
    case ts.SyntaxKind.StringKeyword:
      return "string";
    case ts.SyntaxKind.NumberKeyword:
      return "number";
    case ts.SyntaxKind.BigIntKeyword:
      return "bigint";
    case ts.SyntaxKind.BooleanKeyword:
      return "boolean";
    case ts.SyntaxKind.SymbolKeyword:
      return "symbol";
    case ts.SyntaxKind.ObjectKeyword:
      return "object";
    default:
      return undefined;
  }
}

/** Words a type reference never names first (`typeRefName`); `const` stands only in `as const`. */
const NON_REFERENCE_WORDS: ReadonlySet<string> = new Set([
  "any",
  "unknown",
  "never",
  "void",
  "undefined",
  "null",
  "string",
  "number",
  "bigint",
  "boolean",
  "symbol",
  "object",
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
 * A canonical number atom, as `NumLit`'s: separators removed, `String(Number(raw))`. A literal past
 * the double range is `Infinity`, as TypeScript folds it (`1e400`).
 */
function numberValue(
  cx: TypeLoweringContext,
  literal: ts.NumericLiteral,
  negative: boolean,
): string {
  const raw = literal.getText(cx.sf).replace(/_/g, "");
  const value = Number(raw);
  if (Number.isNaN(value)) return cx.fail(`unrepresentable numeric literal type ${raw}`);
  return String(negative ? -value : value);
}

/** A canonical bigint atom: decimal digits and `n`, `-0n` folded to `0n`. */
function bigintValue(
  cx: TypeLoweringContext,
  literal: ts.BigIntLiteral,
  negative: boolean,
): string {
  const raw = literal.getText(cx.sf).replace(/_/g, "").replace(/n$/u, "");
  const value = BigInt(raw);
  return `${negative ? -value : value}n`;
}

/** Segments of an entity name (`A.B.C`). */
function entitySegments(name: ts.EntityName): string[] {
  return ts.isIdentifier(name) ? [name.text] : [...entitySegments(name.left), name.right.text];
}

/** Segments of an entity-name expression (`A.B.C`), or undefined for any other expression. */
function expressionSegments(expression: ts.Expression): string[] | undefined {
  if (ts.isIdentifier(expression)) return [expression.text];
  if (
    ts.isPropertyAccessExpression(expression) &&
    expression.questionDotToken === undefined &&
    ts.isIdentifier(expression.name)
  ) {
    const left = expressionSegments(expression.expression);
    return left === undefined ? undefined : [...left, expression.name.text];
  }
  return undefined;
}

/** A member or pattern key: a static name, or the entity name of a computed key. */
type LoweredKey =
  | { readonly kind: "static"; readonly name: string }
  | { readonly kind: "computed"; readonly name: ProtoNode };

function lowerKey(cx: TypeLoweringContext, name: ts.PropertyName): LoweredKey {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return { kind: "static", name: name.text };
  if (ts.isNumericLiteral(name)) return { kind: "static", name: numberValue(cx, name, false) };
  if (ts.isComputedPropertyName(name)) {
    const expression = name.expression;
    // A literal key is the static key it names.
    if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
      return { kind: "static", name: expression.text };
    }
    if (ts.isNumericLiteral(expression))
      return { kind: "static", name: numberValue(cx, expression, false) };
    // A signed number names the property TypeScript spells as the sign and the number: `[-1]` is
    // `"-1"`, `[+1]` is `"1"` (`getPropertyNameForPropertyNameNode`).
    if (
      ts.isPrefixUnaryExpression(expression) &&
      ts.isNumericLiteral(expression.operand) &&
      (expression.operator === ts.SyntaxKind.MinusToken ||
        expression.operator === ts.SyntaxKind.PlusToken)
    ) {
      const sign = expression.operator === ts.SyntaxKind.MinusToken ? "-" : "";
      return { kind: "static", name: `${sign}${numberValue(cx, expression.operand, false)}` };
    }
    const segments = expressionSegments(expression);
    if (segments === undefined) return refuseComputedKey(cx, name);
    return { kind: "computed", name: spanned(cx, proto("ComputedName", segments), name) };
  }
  return cx.unsupported(name);
}

/** `readonly` is the only member modifier; anything else refuses. */
function memberReadonly(
  cx: TypeLoweringContext,
  member: ts.Node,
  modifiers: ts.NodeArray<ts.ModifierLike> | undefined,
  allowReadonly: boolean,
): boolean {
  let readonly = false;
  for (const modifier of modifiers ?? []) {
    if (!allowReadonly || modifier.kind !== ts.SyntaxKind.ReadonlyKeyword)
      return cx.unsupported(member);
    readonly = true;
  }
  return readonly;
}

/**
 * Lower one TypeScript type to its type node. `asAssertion` admits `const`, the type of `as const`.
 * `d` is the normal-form depth of the type's position.
 */
function lowerType(
  cx: TypeLoweringContext,
  type: ts.TypeNode,
  d: number,
  asAssertion = false,
): ProtoNode {
  if (d > MAX_NF_DEPTH) return cx.failDepth();
  const next = d + 1;
  const sub = (child: ts.TypeNode): ProtoNode => lowerType(cx, child, next);
  const args = (list: ts.NodeArray<ts.TypeNode> | undefined): ProtoNode[] => (list ?? []).map(sub);
  const at = (lowered: ProtoNode): ProtoNode => spanned(cx, lowered, type);

  const keyword = keywordType(type.kind);
  if (keyword !== undefined) return at(proto("TypeKeyword", [keyword]));
  if (ts.isParenthesizedTypeNode(type)) return lowerType(cx, type.type, d);
  if (ts.isTypeReferenceNode(type)) {
    const segments = entitySegments(type.typeName);
    const first = segments[0]!;
    if (first === "const") {
      if (!asAssertion || segments.length !== 1 || type.typeArguments !== undefined)
        return cx.unsupported(type);
    } else if (NON_REFERENCE_WORDS.has(first)) {
      return cx.unsupported(type);
    }
    return at(proto("TypeRef", segments, args(type.typeArguments)));
  }
  if (ts.isLiteralTypeNode(type)) {
    const literal = type.literal;
    if (literal.kind === ts.SyntaxKind.NullKeyword) return at(proto("TypeKeyword", ["null"]));
    if (literal.kind === ts.SyntaxKind.TrueKeyword)
      return at(proto("LiteralType", ["boolean", "true"]));
    if (literal.kind === ts.SyntaxKind.FalseKeyword)
      return at(proto("LiteralType", ["boolean", "false"]));
    if (ts.isStringLiteral(literal) || ts.isNoSubstitutionTemplateLiteral(literal)) {
      return at(proto("LiteralType", ["string", literal.text]));
    }
    if (ts.isNumericLiteral(literal))
      return at(proto("LiteralType", ["number", numberValue(cx, literal, false)]));
    if (ts.isBigIntLiteral(literal))
      return at(proto("LiteralType", ["bigint", bigintValue(cx, literal, false)]));
    if (ts.isPrefixUnaryExpression(literal) && literal.operator === ts.SyntaxKind.MinusToken) {
      const operand = literal.operand;
      if (ts.isNumericLiteral(operand))
        return at(proto("LiteralType", ["number", numberValue(cx, operand, true)]));
      if (ts.isBigIntLiteral(operand))
        return at(proto("LiteralType", ["bigint", bigintValue(cx, operand, true)]));
    }
    return cx.unsupported(type);
  }
  if (ts.isTemplateLiteralTypeNode(type)) {
    const texts: string[] = [type.head.text];
    const spans: ProtoNode[] = [];
    for (const span of type.templateSpans) {
      spans.push(sub(span.type));
      texts.push(span.literal.text);
    }
    return at(proto("TemplateType", texts, spans));
  }
  if (ts.isUnionTypeNode(type) || ts.isIntersectionTypeNode(type)) {
    // A leading `|` or `&` before one constituent is that constituent.
    if (type.types.length === 1) return lowerType(cx, type.types[0]!, d);
    // The span starts at the first constituent, as the printed type does: a comment before a
    // leading `|` then belongs to the constituent on every print, not to the union only once.
    return {
      ...proto(
        ts.isUnionTypeNode(type) ? "UnionType" : "IntersectionType",
        [],
        type.types.map(sub),
      ),
      span: { start: type.types[0]!.getStart(cx.sf), end: type.end },
    };
  }
  if (ts.isArrayTypeNode(type)) return at(proto("ArrayType", [], [sub(type.elementType)]));
  if (ts.isTupleTypeNode(type)) {
    return at(
      proto(
        "TupleType",
        [],
        type.elements.map((element) => {
          if (ts.isNamedTupleMember(element)) {
            if (element.dotDotDotToken !== undefined && element.questionToken !== undefined)
              return cx.unsupported(element);
            const marker =
              element.dotDotDotToken !== undefined
                ? ["rest"]
                : element.questionToken !== undefined
                  ? ["optional"]
                  : [];
            return spanned(
              cx,
              proto(
                "NamedTupleMember",
                [element.name.text, ...marker],
                [lowerType(cx, element.type, next + 1)],
              ),
              element,
            );
          }
          if (ts.isOptionalTypeNode(element)) {
            return spanned(
              cx,
              proto("OptionalType", [], [lowerType(cx, element.type, next + 1)]),
              element,
            );
          }
          if (ts.isRestTypeNode(element))
            return spanned(
              cx,
              proto("RestType", [], [lowerType(cx, element.type, next + 1)]),
              element,
            );
          return sub(element);
        }),
      ),
    );
  }
  if (ts.isFunctionTypeNode(type) || ts.isConstructorTypeNode(type)) {
    let atoms: string[] = [];
    if (ts.isConstructorTypeNode(type)) {
      for (const modifier of type.modifiers ?? []) {
        if (modifier.kind !== ts.SyntaxKind.AbstractKeyword) return cx.unsupported(type);
        atoms = ["abstract"];
      }
    }
    return at(
      proto(ts.isFunctionTypeNode(type) ? "FunctionType" : "ConstructorType", atoms, [
        lowerSignatureParams(cx, type.parameters, next),
        lowerType(cx, type.type, next),
        lowerSignatureTypeParams(cx, type.typeParameters, next),
      ]),
    );
  }
  if (ts.isTypeLiteralNode(type)) {
    return at(
      proto(
        "ObjectType",
        [],
        type.members.map((member) => lowerTypeMember(cx, member, next)),
      ),
    );
  }
  if (ts.isTypeOperatorNode(type)) {
    const op =
      type.operator === ts.SyntaxKind.KeyOfKeyword
        ? "keyof"
        : type.operator === ts.SyntaxKind.ReadonlyKeyword
          ? "readonly"
          : "unique";
    return at(proto("TypeOperator", [op], [sub(type.type)]));
  }
  if (ts.isIndexedAccessTypeNode(type)) {
    return at(proto("IndexedAccessType", [], [sub(type.objectType), sub(type.indexType)]));
  }
  if (ts.isConditionalTypeNode(type)) {
    return at(
      proto(
        "ConditionalType",
        [],
        [sub(type.checkType), sub(type.extendsType), sub(type.trueType), sub(type.falseType)],
      ),
    );
  }
  if (ts.isInferTypeNode(type)) {
    const parameter = type.typeParameter;
    if (parameter.modifiers?.length || parameter.default !== undefined)
      return cx.unsupported(parameter);
    return at(
      proto(
        "InferType",
        [parameter.name.text],
        [parameter.constraint === undefined ? proto("Missing") : sub(parameter.constraint)],
      ),
    );
  }
  if (ts.isMappedTypeNode(type)) {
    // A mapped type without a template is TypeScript TS7039; extra members are TypeScript error recovery.
    if (type.type === undefined || (type.members?.length ?? 0) > 0) return cx.unsupported(type);
    const parameter = type.typeParameter;
    if (
      parameter.constraint === undefined ||
      parameter.modifiers?.length ||
      parameter.default !== undefined
    ) {
      return cx.unsupported(parameter);
    }
    const readonly =
      type.readonlyToken === undefined
        ? []
        : [
            type.readonlyToken.kind === ts.SyntaxKind.PlusToken
              ? "+readonly"
              : type.readonlyToken.kind === ts.SyntaxKind.MinusToken
                ? "-readonly"
                : "readonly",
          ];
    const optional =
      type.questionToken === undefined
        ? []
        : [
            type.questionToken.kind === ts.SyntaxKind.PlusToken
              ? "+?"
              : type.questionToken.kind === ts.SyntaxKind.MinusToken
                ? "-?"
                : "?",
          ];
    return at(
      proto(
        "MappedType",
        [parameter.name.text, ...readonly, ...optional],
        [
          sub(parameter.constraint),
          type.nameType === undefined ? proto("Missing") : sub(type.nameType),
          sub(type.type),
        ],
      ),
    );
  }
  if (ts.isTypeQueryNode(type)) {
    return at(proto("TypeQuery", entitySegments(type.exprName), args(type.typeArguments)));
  }
  if (ts.isImportTypeNode(type)) {
    const argument = type.argument;
    if (!ts.isLiteralTypeNode(argument) || !ts.isStringLiteral(argument.literal))
      return cx.unsupported(argument);
    let attributes: ProtoNode = proto("Missing");
    // Empty attributes (`{ with: {} }`) are no attributes.
    if (type.attributes !== undefined && type.attributes.elements.length > 0) {
      if (type.attributes.token !== ts.SyntaxKind.WithKeyword)
        return cx.unsupported(type.attributes);
      const pairs: string[] = [];
      for (const element of type.attributes.elements) {
        if (!ts.isStringLiteral(element.value)) return cx.unsupported(element);
        pairs.push(element.name.text, element.value.text);
      }
      attributes = spanned(cx, proto("ImportAttrs", pairs), type.attributes);
    }
    const target = cx.importTarget(argument.literal.text, argument);
    return at(
      proto(
        "ImportType",
        [
          target.kind,
          target.target,
          type.isTypeOf ? "typeof" : "type",
          ...(type.qualifier === undefined ? [] : entitySegments(type.qualifier)),
        ],
        [attributes, ...args(type.typeArguments)],
      ),
    );
  }
  if (ts.isThisTypeNode(type)) return at(proto("ThisType"));
  if (ts.isTypePredicateNode(type)) {
    const subject = ts.isIdentifier(type.parameterName) ? type.parameterName.text : "this";
    if (type.assertsModifier === undefined && type.type === undefined) return cx.unsupported(type);
    return at(
      proto(
        "TypePredicate",
        [type.assertsModifier === undefined ? "is" : "asserts", subject],
        [type.type === undefined ? proto("Missing") : sub(type.type)],
      ),
    );
  }
  return cx.unsupported(type);
}

/** A `TypeAnn` holding `type`, or `Missing` when there is none. */
export function lowerTypeAnn(
  cx: TypeLoweringContext,
  type: ts.TypeNode | undefined,
  d: number,
  asAssertion = false,
): ProtoNode {
  if (type === undefined) return proto("Missing");
  // The annotation spans its `:` when it has one, as the printed `: T` does.
  const typeStart = type.getStart(cx.sf);
  let colon = typeStart - 1;
  while (colon > 0 && /\s/u.test(cx.sf.text[colon]!)) colon -= 1;
  return {
    ...proto("TypeAnn", [], [lowerType(cx, type, d + 1, asAssertion)]),
    span: { start: cx.sf.text[colon] === ":" ? colon : typeStart, end: type.end },
  };
}

/** The name token of a static member key written as an identifier; a quoted or numeric key has none. */
function keyName(cx: TypeLoweringContext, name: ts.PropertyName): readonly ProtoNameSpan[] {
  return ts.isIdentifier(name) ? [{ atom: 0, start: name.getStart(cx.sf), end: name.end }] : [];
}

/**
 * A bodiless overload signature: a method's as `MethodSig` named `key` (optional with `m?(…)`), a
 * function's as `CallSig`. It spans the whole declaration.
 */
export function lowerOverloadSignature(
  cx: TypeLoweringContext,
  node: ts.MethodDeclaration | ts.FunctionDeclaration,
  key: string | undefined,
  d: number,
): ProtoNode {
  if (d > MAX_NF_DEPTH) return cx.failDepth();
  const children = [
    lowerSignatureParams(cx, node.parameters, d + 1),
    node.type === undefined ? proto("Missing") : lowerType(cx, node.type, d + 1),
    lowerSignatureTypeParams(cx, node.typeParameters, d + 1),
  ];
  if (key === undefined || !ts.isMethodDeclaration(node))
    return spanned(cx, proto("CallSig", [], children), node);
  return spanned(
    cx,
    proto(
      "MethodSig",
      [key, ...(node.questionToken !== undefined ? ["optional"] : [])],
      children,
      undefined,
      keyName(cx, node.name),
    ),
    node,
  );
}

/** One member of an object type or interface. */
export function lowerTypeMember(
  cx: TypeLoweringContext,
  member: ts.TypeElement,
  d: number,
): ProtoNode {
  if (d > MAX_NF_DEPTH) return cx.failDepth();
  const next = d + 1;
  const at = (lowered: ProtoNode): ProtoNode => spanned(cx, lowered, member);
  const returns = (type: ts.TypeNode | undefined): ProtoNode =>
    type === undefined ? proto("Missing") : lowerType(cx, type, next);
  const signature = (node: ts.SignatureDeclarationBase): ProtoNode[] => [
    lowerSignatureParams(cx, node.parameters, next),
    returns(node.type),
    lowerSignatureTypeParams(cx, node.typeParameters, next),
  ];
  if (ts.isPropertySignature(member)) {
    // An initializer is TypeScript's error recovery (TypeScript TS1247); it has no type-node form.
    if ((member as { readonly initializer?: ts.Expression }).initializer !== undefined)
      return cx.unsupported(member);
    const readonly = memberReadonly(cx, member, member.modifiers, true);
    const flags = [
      ...(readonly ? ["readonly"] : []),
      ...(member.questionToken !== undefined ? ["optional"] : []),
    ];
    const key = lowerKey(cx, member.name);
    return key.kind === "static"
      ? at(
          proto(
            "PropertySig",
            [key.name, ...flags],
            [returns(member.type)],
            undefined,
            keyName(cx, member.name),
          ),
        )
      : at(proto("ComputedPropertySig", flags, [key.name, returns(member.type)]));
  }
  if (ts.isMethodSignature(member)) {
    memberReadonly(cx, member, member.modifiers, false);
    const optional = member.questionToken !== undefined ? ["optional"] : [];
    const key = lowerKey(cx, member.name);
    return key.kind === "static"
      ? at(
          proto(
            "MethodSig",
            [key.name, ...optional],
            signature(member),
            undefined,
            keyName(cx, member.name),
          ),
        )
      : at(proto("ComputedMethodSig", optional, [key.name, ...signature(member)]));
  }
  if (ts.isGetAccessorDeclaration(member)) {
    memberReadonly(cx, member, member.modifiers, false);
    if (
      member.body !== undefined ||
      member.parameters.length > 0 ||
      member.typeParameters !== undefined
    ) {
      return cx.unsupported(member);
    }
    // A getter returns a type, never a type predicate (TypeScript TS1228).
    if (member.type !== undefined && ts.isTypePredicateNode(member.type))
      return cx.unsupported(member.type);
    const key = lowerKey(cx, member.name);
    return key.kind === "static"
      ? at(
          proto(
            "GetterSig",
            [key.name],
            [returns(member.type)],
            undefined,
            keyName(cx, member.name),
          ),
        )
      : at(proto("ComputedGetterSig", [], [key.name, returns(member.type)]));
  }
  if (ts.isSetAccessorDeclaration(member)) {
    memberReadonly(cx, member, member.modifiers, false);
    if (
      member.body !== undefined ||
      member.type !== undefined ||
      member.typeParameters !== undefined ||
      member.parameters.length !== 1 ||
      member.parameters[0]!.dotDotDotToken !== undefined
    ) {
      return cx.unsupported(member);
    }
    const params = lowerSignatureParams(cx, member.parameters, next);
    const key = lowerKey(cx, member.name);
    return key.kind === "static"
      ? at(proto("SetterSig", [key.name], [params], undefined, keyName(cx, member.name)))
      : at(proto("ComputedSetterSig", [], [key.name, params]));
  }
  if (ts.isCallSignatureDeclaration(member)) return at(proto("CallSig", [], signature(member)));
  if (ts.isConstructSignatureDeclaration(member))
    return at(proto("ConstructSig", [], signature(member)));
  if (ts.isIndexSignatureDeclaration(member)) {
    const readonly = memberReadonly(cx, member, member.modifiers, true);
    const parameter = member.parameters[0];
    if (
      member.parameters.length !== 1 ||
      parameter === undefined ||
      parameter.type === undefined ||
      parameter.questionToken !== undefined ||
      parameter.dotDotDotToken !== undefined ||
      parameter.initializer !== undefined ||
      !ts.isIdentifier(parameter.name) ||
      member.type === undefined
    ) {
      return cx.unsupported(member);
    }
    return at(
      proto("IndexSig", readonly ? ["readonly"] : [], [
        lowerSignatureParams(cx, member.parameters, next),
        lowerType(cx, member.type, next),
      ]),
    );
  }
  return cx.unsupported(member);
}

/**
 * A signature's parameter list. Rest comes last and only optional parameters follow an optional
 * one (TypeScript's own errors); a parameter takes no default and no modifier.
 */
function lowerSignatureParams(
  cx: TypeLoweringContext,
  parameters: ts.NodeArray<ts.ParameterDeclaration>,
  d: number,
): ProtoNode {
  if (d > MAX_NF_DEPTH) return cx.failDepth();
  const next = d + 1;
  let optionalSeen = false;
  let restSeen = false;
  const lowered = proto(
    "ParamList",
    [],
    parameters.map((parameter) => {
      if (parameter.modifiers?.length || parameter.initializer !== undefined || restSeen)
        return cx.unsupported(parameter);
      const optional = parameter.questionToken !== undefined;
      const rest = parameter.dotDotDotToken !== undefined;
      if (rest && optional) return cx.unsupported(parameter);
      if (optional) optionalSeen = true;
      else if (optionalSeen && !rest) return cx.unsupported(parameter);
      restSeen = rest;
      // The parameter sits at `next`; its type and pattern one below, a rest target two below.
      const type = lowerTypeAnn(cx, parameter.type, next + 1);
      if (rest) {
        const target = lowerSignaturePattern(cx, parameter.name, next + 2);
        const restElement = {
          ...proto("RestElement", [], [target]),
          span: { start: parameter.getStart(cx.sf), end: parameter.name.end },
        };
        return spanned(
          cx,
          proto("PatternParam", [], [type, restElement, proto("Missing")]),
          parameter,
        );
      }
      if (ts.isIdentifier(parameter.name)) {
        return spanned(
          cx,
          proto("Param", optional ? [parameter.name.text, "optional"] : [parameter.name.text], [
            type,
            proto("Missing"),
          ]),
          parameter,
        );
      }
      return spanned(
        cx,
        proto("PatternParam", optional ? ["optional"] : [], [
          type,
          lowerSignaturePattern(cx, parameter.name, next + 1),
          proto("Missing"),
        ]),
        parameter,
      );
    }),
  );
  return paramListSpanned(cx.sf, lowered, parameters);
}

/** A binding pattern of a signature parameter: it binds no runtime name and takes no default. */
function lowerSignaturePattern(
  cx: TypeLoweringContext,
  pattern: ts.BindingName,
  d: number,
): ProtoNode {
  if (d > MAX_NF_DEPTH) return cx.failDepth();
  const next = d + 1;
  if (ts.isIdentifier(pattern)) return spanned(cx, proto("Ident", [pattern.text]), pattern);
  if (ts.isArrayBindingPattern(pattern)) {
    return spanned(
      cx,
      proto(
        "ArrayPattern",
        [],
        pattern.elements.map((element, index) => {
          if (ts.isOmittedExpression(element)) return proto("Missing");
          if (element.initializer !== undefined || element.propertyName !== undefined)
            return cx.unsupported(element);
          if (element.dotDotDotToken !== undefined) {
            if (index !== pattern.elements.length - 1) return cx.unsupported(element);
            return spanned(
              cx,
              proto("RestElement", [], [lowerSignaturePattern(cx, element.name, next + 1)]),
              element,
            );
          }
          return lowerSignaturePattern(cx, element.name, next);
        }),
      ),
      pattern,
    );
  }
  return spanned(
    cx,
    proto(
      "ObjectPattern",
      [],
      pattern.elements.map((element, index) => {
        if (element.initializer !== undefined) return cx.unsupported(element);
        if (element.dotDotDotToken !== undefined) {
          if (index !== pattern.elements.length - 1 || !ts.isIdentifier(element.name))
            return cx.unsupported(element);
          return spanned(
            cx,
            proto("RestElement", [], [lowerSignaturePattern(cx, element.name, next + 1)]),
            element,
          );
        }
        const target = lowerSignaturePattern(cx, element.name, next + 1);
        if (element.propertyName === undefined) {
          if (!ts.isIdentifier(element.name)) return cx.unsupported(element);
          return spanned(
            cx,
            proto("PatternProp", [element.name.text], [target, proto("Missing")]),
            element,
          );
        }
        const key = lowerKey(cx, element.propertyName);
        return key.kind === "static"
          ? spanned(cx, proto("PatternProp", [key.name], [target, proto("Missing")]), element)
          : spanned(cx, proto("ComputedPatternProp", [], [key.name, target]), element);
      }),
    ),
    pattern,
  );
}

/** A signature's type parameter list, or `Missing`. Names are any identifier; `in`/`out` refuse. */
function lowerSignatureTypeParams(
  cx: TypeLoweringContext,
  list: ts.NodeArray<ts.TypeParameterDeclaration> | undefined,
  d: number,
): ProtoNode {
  if (list === undefined || list.length === 0) return proto("Missing");
  if (d > MAX_NF_DEPTH) return cx.failDepth();
  const next = d + 1;
  const seen = new Set<string>();
  let defaulted = false;
  const lowered = proto(
    "TypeParams",
    [],
    list.map((parameter) => {
      let isConst = false;
      for (const modifier of parameter.modifiers ?? []) {
        if (modifier.kind !== ts.SyntaxKind.ConstKeyword) return cx.unsupported(parameter);
        isConst = true;
      }
      const name = parameter.name.text;
      if (seen.has(name)) return cx.fail(`duplicate type parameter ${name}`);
      seen.add(name);
      if (defaulted && parameter.default === undefined) {
        return cx.fail(`required type parameter ${name} follows a parameter with a default`);
      }
      defaulted ||= parameter.default !== undefined;
      return spanned(
        cx,
        proto("TypeParam", isConst ? [name, TYPE_PARAM_CONST_ATOM] : [name], [
          leadSpanned(cx.sf, lowerTypeAnn(cx, parameter.constraint, next + 1), parameter.name.end),
          leadSpanned(
            cx.sf,
            lowerTypeAnn(cx, parameter.default, next + 1),
            (parameter.constraint ?? parameter.name).end,
          ),
        ]),
        parameter,
      );
    }),
  );
  return typeParamsSpanned(cx.sf, lowered, list);
}

/** An interface heritage clause: an entity-name type reference with its type arguments. */
export function lowerHeritageReference(
  cx: TypeLoweringContext,
  type: ts.ExpressionWithTypeArguments,
  d: number,
): ProtoNode {
  const segments = expressionSegments(type.expression);
  if (segments === undefined || NON_REFERENCE_WORDS.has(segments[0]!) || segments[0] === "const") {
    return cx.unsupported(type);
  }
  return spanned(
    cx,
    proto(
      "TypeRef",
      segments,
      (type.typeArguments ?? []).map((arg) => lowerType(cx, arg, d + 1)),
    ),
    type,
  );
}
