import { expect, test } from "vitest";
import { attributeListFacts, elementAttributeFacts, validateNode } from "../src/index";
import { n, tree } from "./helpers";

const str = (value: string) => n("StrLit", [value]);
const attr = (name: string, value: string) => n("Attr", [name], [str(value)]);
const prop = (name: string, value: string) => n("Prop", [name], [str(value)]);
const spread = (...fields: ReturnType<typeof n>[]) =>
  n("SpreadAttr", [], [n("ObjectLit", [], fields)]);
// Element children: [AttrList, TypeArgs|Missing, RefWire|Missing, ...content].
const element = (attrs: ReturnType<typeof n>[], ...content: ReturnType<typeof n>[]) =>
  n("Element", ["div"], [n("AttrList", [], attrs), n("Missing"), n("Missing"), ...content]);

test("ordered literal and nested spreads expose only final known values and exact occurrences", () => {
  const root = tree(
    element([
      attr("title", "before"),
      spread(
        prop("title", "middle"),
        n("Spread", [], [n("ObjectLit", [], [prop("title", "after")])]),
      ),
      attr("id", "last"),
    ]),
  );
  validateNode(root);
  const facts = elementAttributeFacts(root);
  expect(facts.unknown).toBe(false);
  expect(facts.hasSpreads).toBe(true);
  expect(facts.known.get("title")).toEqual({
    value:
      root.children[0]!.children[1]!.children[0]!.children[1]!.children[0]!.children[0]!
        .children[0],
    occurrencePath: [0, 1, 0, 1, 0, 0, 0],
  });
  expect(facts.known.get("id")?.value.atoms).toEqual(["last"]);
  expect(facts.content).toEqual([]);
});

test("opaque spreads invalidate previous keys without claiming absent keys", () => {
  const root = tree(
    element(
      [
        attr("title", "before"),
        n("SpreadAttr", [], [n("Ident", ["props"])]),
        spread(prop("id", "known")),
      ],
      n("JsxText", ["content"]),
    ),
  );
  const facts = elementAttributeFacts(root);
  expect(facts.unknown).toBe(true);
  expect([...facts.known.keys()]).toEqual(["id"]);
  expect(facts.content.map((child) => child.kind)).toEqual(["JsxText"]);
});

test("a dynamic computed key invalidates earlier keys; a later explicit key restores certainty", () => {
  const root = tree(
    element([
      spread(
        prop("title", "before"),
        n("ComputedProp", [], [n("Ident", ["key"]), str("unknown")]),
        prop("id", "last"),
      ),
    ]),
  );
  const facts = elementAttributeFacts(root);
  expect(facts.unknown).toBe(true);
  expect([...facts.known.keys()]).toEqual(["id"]);
});

test("spread object keys retain their spelling and prototype syntax supplies no own-prop proof", () => {
  const root = tree(
    element([
      spread(
        prop("__proto__", "not-an-own-key"),
        prop("className", "authored"),
        n("ComputedProp", [], [str("__proto__"), str("own")]),
      ),
    ]),
  );
  const facts = elementAttributeFacts(root);
  expect(facts.unknown).toBe(true);
  expect(facts.known.has("class")).toBe(false);
  expect(facts.known.get("className")?.value.atoms).toEqual(["authored"]);
  expect(facts.known.get("__proto__")?.value.atoms).toEqual(["own"]);
});

test.each([
  n("SpreadAttr", [], [str("orphan")]),
  // A spread in the content (outside the AttrList).
  element([], n("JsxText", ["body"]), spread(prop("title", "late"))),
  element([n("SpreadAttr", ["named"], [str("invalid")])]),
  element([n("SpreadAttr")]),
])("malformed spread placement or shape is a coded refusal", (node) => {
  expect(() => validateNode(tree(node))).toThrow(/KST_MALFORMED_WIRE_INPUT/);
});

test("an attribute list given directly yields the element's facts with list-relative paths", () => {
  const root = tree(
    element([attr("title", "before"), spread(prop("title", "after"))], n("JsxText", ["text"])),
  );
  validateNode(root);
  const facts = attributeListFacts(root.children[0]!.children);
  const whole = elementAttributeFacts(root);
  expect([facts.unknown, facts.hasSpreads]).toEqual([whole.unknown, whole.hasSpreads]);
  expect([...facts.known.keys()]).toEqual([...whole.known.keys()]);
  // Same occurrence; the element's path adds the AttrList step.
  expect(facts.known.get("title")?.value).toBe(whole.known.get("title")?.value);
  expect(facts.known.get("title")?.occurrencePath).toEqual([1, 0, 0, 0]);
  expect(whole.known.get("title")?.occurrencePath).toEqual([0, 1, 0, 0, 0]);
});
