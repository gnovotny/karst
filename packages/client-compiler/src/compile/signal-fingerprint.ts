import type { types as t } from "@babel/core";
import { hashCanonicalId } from "@karst/crypto";

/** Domain of the local-shape state fingerprint. */
export const SIGNAL_STATE_FINGERPRINT_DOMAIN = "signal-state-fingerprint-v1";

const ENCODER = new TextEncoder();

/**
 * Canonical shape, built once from either an explicit type argument (Rule A)
 * or a widened literal initializer (Rule B), then rendered to text by
 * `render`. Sharing one representation and renderer between both rules is
 * what makes `createSignal<number>(0)` and `createSignal(0)` produce the
 * identical text `"number"` (the fingerprint is the local shape, so `0` to `1` still transfers).
 */
type Shape =
  | { readonly kind: "keyword"; readonly text: string }
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "array"; readonly element: Shape }
  | { readonly kind: "tuple"; readonly elements: readonly Shape[] }
  | { readonly kind: "union"; readonly members: readonly Shape[] }
  | { readonly kind: "object"; readonly members: readonly ObjectMemberShape[] };

interface ObjectMemberShape {
  readonly key: string;
  readonly optional: boolean;
  readonly readonly: boolean;
  readonly value: Shape;
}

function keyword(text: string): Shape {
  return { kind: "keyword", text };
}

function literal(text: string): Shape {
  return { kind: "literal", text };
}

/** Flattens nested unions, dedupes by rendered text and sorts; a singleton union degenerates to its member. */
function buildUnion(members: readonly Shape[]): Shape {
  const flat: Shape[] = [];
  for (const member of members) {
    if (member.kind === "union") flat.push(...member.members);
    else flat.push(member);
  }
  const byText = new Map<string, Shape>();
  for (const member of flat) {
    const text = render(member);
    if (!byText.has(text)) byText.set(text, member);
  }
  const unique = [...byText.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, s]) => s);
  return unique.length === 1 ? unique[0]! : { kind: "union", members: unique };
}

function renderArrayElement(shape: Shape): string {
  return shape.kind === "union" ? `(${render(shape)})` : render(shape);
}

function renderMember(member: ObjectMemberShape): string {
  const readonlyText = member.readonly ? "readonly " : "";
  const optionalText = member.optional ? "?" : "";
  return `${readonlyText}${member.key}${optionalText}: ${render(member.value)}`;
}

function render(shape: Shape): string {
  switch (shape.kind) {
    case "keyword":
    case "literal":
      return shape.text;
    case "array":
      return `${renderArrayElement(shape.element)}[]`;
    case "tuple":
      return `[${shape.elements.map(render).join(", ")}]`;
    case "union":
      return shape.members.map(render).join(" | ");
    case "object":
      return shape.members.length === 0
        ? "{}"
        : `{ ${shape.members.map(renderMember).join("; ")} }`;
  }
}

const IDENTIFIER_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

function canonicalKeyText(name: string): string {
  return IDENTIFIER_KEY.test(name) ? name : JSON.stringify(name);
}

/** Plain identifier or string-literal key; every other key form (including a private name) fails closed. */
function memberKeyText(key: t.Expression | t.PrivateName): string | undefined {
  if (key.type === "Identifier") return canonicalKeyText(key.name);
  if (key.type === "StringLiteral") return canonicalKeyText(key.value);
  return undefined;
}

function buildObjectShape(members: readonly ObjectMemberShape[]): Shape {
  const sorted = [...members].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { kind: "object", members: sorted };
}

// ---------------------------------------------------------------------------
// Rule A: an explicit type argument, read structurally, literal types kept
// exact (never widened — an explicit literal type is the author's fixed type).
// ---------------------------------------------------------------------------

function literalTypeShape(literalNode: t.TSLiteralType["literal"]): Shape | undefined {
  switch (literalNode.type) {
    case "StringLiteral":
      return literal(JSON.stringify(literalNode.value));
    case "NumericLiteral":
      return literal(String(literalNode.value));
    case "BooleanLiteral":
      return literal(literalNode.value ? "true" : "false");
    case "BigIntLiteral":
      return literal(`${literalNode.value}n`);
    case "TemplateLiteral": {
      if (literalNode.expressions.length > 0 || literalNode.quasis.length !== 1) return undefined;
      const quasi = literalNode.quasis[0];
      if (quasi === undefined) return undefined;
      return literal(JSON.stringify(quasi.value.cooked ?? quasi.value.raw));
    }
    case "UnaryExpression": {
      if (literalNode.operator !== "-") return undefined;
      const arg = literalNode.argument;
      if (arg.type === "NumericLiteral") return literal(`-${arg.value}`);
      if (arg.type === "BigIntLiteral") return literal(`-${arg.value}n`);
      return undefined;
    }
    default:
      return undefined;
  }
}

function propertySignatureShape(member: t.TSTypeElement): ObjectMemberShape | undefined {
  if (member.type !== "TSPropertySignature" || member.computed) return undefined;
  const key = memberKeyText(member.key);
  if (key === undefined) return undefined;
  const annotation = member.typeAnnotation;
  if (annotation == null) return undefined;
  const value = readTypeNode(annotation.typeAnnotation);
  if (value === undefined) return undefined;
  return {
    key,
    optional: member.optional === true,
    readonly: member.readonly === true,
    value,
  };
}

/** Structural reader for Rule A. Anything not in the allow-list fails closed to `undefined`. */
function readTypeNode(node: t.TSType): Shape | undefined {
  switch (node.type) {
    case "TSStringKeyword":
      return keyword("string");
    case "TSNumberKeyword":
      return keyword("number");
    case "TSBooleanKeyword":
      return keyword("boolean");
    case "TSBigIntKeyword":
      return keyword("bigint");
    case "TSNullKeyword":
      return keyword("null");
    case "TSUndefinedKeyword":
      return keyword("undefined");
    case "TSLiteralType":
      return literalTypeShape(node.literal);
    case "TSParenthesizedType":
      return readTypeNode(node.typeAnnotation);
    case "TSTypeOperator":
      // `readonly` does not change the runtime shape of the array/tuple it
      // qualifies; every other type operator (`keyof`, `unique`) fails closed.
      return node.operator === "readonly" ? readTypeNode(node.typeAnnotation) : undefined;
    case "TSArrayType": {
      const element = readTypeNode(node.elementType);
      return element === undefined ? undefined : { kind: "array", element };
    }
    case "TSTupleType": {
      const elements: Shape[] = [];
      for (const el of node.elementTypes) {
        if (
          el.type === "TSNamedTupleMember" ||
          el.type === "TSOptionalType" ||
          el.type === "TSRestType"
        ) {
          return undefined;
        }
        const shape = readTypeNode(el);
        if (shape === undefined) return undefined;
        elements.push(shape);
      }
      return { kind: "tuple", elements };
    }
    case "TSUnionType": {
      const members: Shape[] = [];
      for (const member of node.types) {
        const shape = readTypeNode(member);
        if (shape === undefined) return undefined;
        members.push(shape);
      }
      return buildUnion(members);
    }
    case "TSTypeLiteral": {
      const members: ObjectMemberShape[] = [];
      for (const member of node.members) {
        const shape = propertySignatureShape(member);
        if (shape === undefined) return undefined;
        members.push(shape);
      }
      return buildObjectShape(members);
    }
    default:
      // TSTypeReference, TSAnyKeyword, TSUnknownKeyword, TSNeverKeyword,
      // TSObjectKeyword, TSSymbolKeyword, TSVoidKeyword, function/constructor
      // types, TSTypeQuery (typeof), TSIndexedAccessType, TSMappedType,
      // TSConditionalType, TSIntersectionType, TSImportType and every other
      // type not on the fingerprint allow-list.
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// Rule B: no type argument — the first argument's value, widened the way
// TypeScript widens a mutable `let`/signal binding.
// ---------------------------------------------------------------------------

function objectMemberValueShape(
  prop: t.ObjectExpression["properties"][number],
): ObjectMemberShape | undefined {
  if (prop.type !== "ObjectProperty" || prop.computed || prop.shorthand) return undefined;
  const key = memberKeyText(prop.key);
  if (key === undefined) return undefined;
  const value = readValueShape(prop.value);
  if (value === undefined) return undefined;
  return { key, optional: false, readonly: false, value };
}

/** Widening reader for Rule B. Anything not a self-contained literal fails closed to `undefined`. */
function readValueShape(node: t.Node | null | undefined): Shape | undefined {
  if (node === null || node === undefined) return keyword("undefined");
  switch (node.type) {
    case "NumericLiteral":
      return keyword("number");
    case "StringLiteral":
      return keyword("string");
    case "TemplateLiteral":
      return node.expressions.length === 0 ? keyword("string") : undefined;
    case "BooleanLiteral":
      return keyword("boolean");
    case "BigIntLiteral":
      return keyword("bigint");
    case "NullLiteral":
      return keyword("null");
    case "Identifier":
      return node.name === "undefined" ? keyword("undefined") : undefined;
    case "UnaryExpression":
      return (node.operator === "-" || node.operator === "+") &&
        node.argument.type === "NumericLiteral"
        ? keyword("number")
        : undefined;
    case "ArrayExpression": {
      if (node.elements.length === 0) return { kind: "array", element: keyword("never") };
      const memberShapes: Shape[] = [];
      for (const el of node.elements) {
        if (el === null || el.type === "SpreadElement") return undefined;
        const shape = readValueShape(el);
        if (shape === undefined) return undefined;
        memberShapes.push(shape);
      }
      return { kind: "array", element: buildUnion(memberShapes) };
    }
    case "ObjectExpression": {
      const members: ObjectMemberShape[] = [];
      for (const prop of node.properties) {
        const shape = objectMemberValueShape(prop);
        if (shape === undefined) return undefined;
        members.push(shape);
      }
      return buildObjectShape(members);
    }
    default:
      // Identifiers other than `undefined`, calls, member access, arrow/function
      // expressions, `as`/`satisfies`/non-null assertions, substituted template
      // literals, conditionals, binary expressions, `new`, JSX, regex, and
      // every other expression the call alone does not fix a type for.
      return undefined;
  }
}

/**
 * The call's TypeScript type-argument list. Babel 7 files it under
 * `typeParameters`; Babel 8 renames the field `typeArguments`. Read both so a
 * present, disqualified type argument can never fall through to Rule B.
 */
function typeArgumentList(call: t.CallExpression): readonly t.TSType[] | undefined {
  const node = (call as { typeArguments?: t.Node | null }).typeArguments ?? call.typeParameters;
  if (node === null || node === undefined) return undefined;
  return node.type === "TSTypeParameterInstantiation" ? node.params : [];
}

/**
 * Canonical local-shape text of a `createSignal` call's value type, or null
 * when the call alone does not fix the type.
 */
export function signalStateShapeText(call: t.CallExpression): string | null {
  const typeArguments = typeArgumentList(call);
  if (typeArguments !== undefined) {
    // A present-but-disqualified type argument stays null even when the
    // initializer is a literal: the fingerprint never reads past the type the
    // author wrote.
    const shape = typeArguments.length === 1 ? readTypeNode(typeArguments[0]!) : undefined;
    return shape === undefined ? null : render(shape);
  }
  const shape = readValueShape(call.arguments[0]);
  return shape === undefined ? null : render(shape);
}

/** Domain-separated payload bytes: `domain \0 text`. Shared by every b3 text digest in this package. */
export function domainPayload(domain: string, text: string): Uint8Array {
  const domainBytes = ENCODER.encode(domain);
  const textBytes = ENCODER.encode(text);
  const payload = new Uint8Array(domainBytes.byteLength + 1 + textBytes.byteLength);
  payload.set(domainBytes, 0);
  payload[domainBytes.byteLength] = 0;
  payload.set(textBytes, domainBytes.byteLength + 1);
  return payload;
}

/** `b3:` id of the primitive kind and shape text; null never transfers. */
export function signalStateFingerprint(
  call: t.CallExpression,
  primitive: "signal" | "store" = "signal",
): `b3:${string}` | null {
  const text = signalStateShapeText(call);
  if (text === null) return null;
  return hashCanonicalId(
    "b3:",
    domainPayload(SIGNAL_STATE_FINGERPRINT_DOMAIN, `${primitive}:${text}`),
  );
}
