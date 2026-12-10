import { expect, test } from "vitest";

import { typeNodeText, validateNode, type NormNode } from "../src/index";
import { Call, ChainCall, New, TaggedTemplate, TypeAnn } from "../src/generated/nodes.gen";
import { n, tree } from "./helpers";
import { typeAnnFrom } from "./type-text";
import { packageImportSpecifier } from "../src/index";

// Call, New, ChainCall and TaggedTemplate store type arguments in a `TypeArgs` child (or
// `Missing`) before the runtime arguments.

const ident = (name: string) => n("Ident", [name]);
const num = (value: string) => n("NumLit", [value]);
const typeAnn = (text: string) => typeAnnFrom(text, n);
const typeArgs = (...texts: string[]) => n("TypeArgs", [], texts.map(typeAnn));
const missing = () => n("Missing");

const optionalChain = (...segments: ReadonlyArray<ReturnType<typeof n>>) =>
  tree(n("OptionalChain", [], [ident("fn"), ...segments]));

const asCall = (node: NormNode) => {
  if (!Call.is(node)) throw new Error(`expected a Call, got ${node.kind}`);
  return node;
};

test("a non-generic Call is callee, Missing, then its arguments", () => {
  const call = asCall(tree(n("Call", [], [ident("f"), missing(), num("1"), num("2")])));
  expect(() => validateNode(call)).not.toThrow();
  expect(Call.callee(call)).toBe(call.children[0]);
  expect(Call.args(call)).toEqual([call.children[2], call.children[3]]);
  expect([Call.argSlot(call, 0), Call.argSlot(call, 1)]).toEqual([2, 3]);
  expect(Call.typeArgList(call)).toBeUndefined();
  expect(Call.typeArgs(call)).toEqual([]);
  expect(Call.typeArgCount(call)).toBe(0);
});

test("Call type arguments sit in a TypeArgs child, never among the runtime operands", () => {
  const call = asCall(
    tree(
      n(
        "Call",
        [],
        [
          ident("createMemo"),
          typeArgs("number"),
          n("Arrow", [], [n("ParamList"), missing(), num("1"), missing()]),
        ],
      ),
    ),
  );
  expect(() => validateNode(call)).not.toThrow();
  expect(Call.args(call).map((child) => child.kind)).toEqual(["Arrow"]);
  expect(Call.typeArgCount(call)).toBe(1);
  expect(Call.typeArg(call, 0)).toBe(call.children[1]!.children[0]);
  expect(typeNodeText(TypeAnn.type(Call.typeArg(call, 0) as never), packageImportSpecifier)).toBe(
    "number",
  );
  expect(Call.typeArgPath(call, 0)).toEqual([1, 0]);
});

test("a zero-argument generic Call is callee plus TypeArgs", () => {
  const call = asCall(tree(n("Call", [], [ident("createSignal"), typeArgs("number")])));
  expect(() => validateNode(call)).not.toThrow();
  expect(Call.argCount(call)).toBe(0);
  expect(Call.typeArgs(call).map((type) => type.children[0]!.atoms[0])).toEqual(["number"]);
});

test.each([
  ["no type-argument slot", [ident("f")]],
  ["a TypeAnn in the type-argument slot", [ident("f"), typeAnn("number"), num("1")]],
  ["a TypeAnn among the arguments", [ident("f"), missing(), num("1"), typeAnn("number")]],
  ["a TypeAnn callee", [typeAnn("number"), missing()]],
  ["a Spread callee", [n("Spread", [], [ident("f")]), missing()]],
])("a Call with %s is a coded wire refusal", (_case, children) => {
  expect(() => validateNode(tree(n("Call", [], children)))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("an empty TypeArgs is refused: absent type arguments are Missing", () => {
  expect(() => validateNode(tree(n("Call", [], [ident("f"), n("TypeArgs")])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("ChainCall is TypeArgs or Missing, then its arguments", () => {
  const chain = optionalChain(n("ChainCall", ["optional"], [typeArgs("string"), num("1")]));
  expect(() => validateNode(chain)).not.toThrow();
  const segment = chain.children[1]!;
  if (!ChainCall.is(segment)) throw new Error("expected a ChainCall");
  expect(ChainCall.args(segment)).toEqual([segment.children[1]]);
  expect(ChainCall.argSlot(segment, 0)).toBe(1);
  expect(
    typeNodeText(TypeAnn.type(ChainCall.typeArg(segment, 0) as never), packageImportSpecifier),
  ).toBe("string");

  const plain = optionalChain(n("ChainCall", ["optional"], [missing(), num("1")]));
  expect(() => validateNode(plain)).not.toThrow();
  const interleaved = optionalChain(n("ChainCall", ["optional"], [num("1"), typeArgs("string")]));
  expect(() => validateNode(interleaved)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("reordered type arguments hash distinctly from each other and from untyped calls", () => {
  const typed = tree(n("Call", [], [ident("f"), typeArgs("A", "B"), num("1")]));
  const reordered = tree(n("Call", [], [ident("f"), typeArgs("B", "A"), num("1")]));
  const untyped = tree(n("Call", [], [ident("f"), missing(), num("1")]));
  expect(typed.id).not.toBe(reordered.id);
  expect(typed.id).not.toBe(untyped.id);
  expect(reordered.id).not.toBe(untyped.id);
});

test("New shares the typed layout without admitting constructor spread", () => {
  const construct = tree(n("New", [], [ident("Map"), typeArgs("string", "number"), num("1")]));
  expect(() => validateNode(construct)).not.toThrow();
  if (!New.is(construct)) throw new Error("expected a New");
  expect(New.callee(construct)).toBe(construct.children[0]);
  expect(New.args(construct)).toEqual([construct.children[2]]);
  expect(New.typeArgs(construct)).toEqual(construct.children[1]!.children);
  const spread = tree(n("New", [], [ident("Map"), missing(), n("Spread", [], [ident("args")])]));
  expect(() => validateNode(spread)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("TaggedTemplate stores its type arguments as nodes between tag and template", () => {
  const template = n("TemplateLit", ["a"]);
  const tagged = tree(n("TaggedTemplate", [], [ident("sql"), typeArgs("Row"), template]));
  expect(() => validateNode(tagged)).not.toThrow();
  if (!TaggedTemplate.is(tagged)) throw new Error("expected a TaggedTemplate");
  expect(TaggedTemplate.tag(tagged)).toBe(tagged.children[0]);
  expect(TaggedTemplate.template(tagged)).toBe(tagged.children[2]);
  expect(
    typeNodeText(TypeAnn.type(TaggedTemplate.typeArg(tagged, 0) as never), packageImportSpecifier),
  ).toBe("Row");
  expect(() =>
    validateNode(tree(n("TaggedTemplate", ["Row"], [ident("sql"), missing(), template]))),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});
