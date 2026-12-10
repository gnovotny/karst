import { canonicalDigestBytes, hashCanonical } from "@karst/crypto";
import { expect, test } from "vitest";
import { assignContentIds } from "../src/content-address";
import {
  collectScopeBindings,
  lexicalBindingOccurrencesForChild,
  lexicalBindingsForChild,
} from "../src/lexical-scope";
import { n, tree } from "./helpers";

const block = (names: string[]) =>
  tree(
    n("Block", [], [n("VarDecl", ["let"], [n("Ident", names), n("Missing"), n("NumLit", ["1"])])]),
  );

test("issued binding facts stay immutable while returned name sets remain independent", () => {
  const parent = assignContentIds(block(["local"]), (payload) =>
    canonicalDigestBytes(hashCanonical(payload)),
  );
  const occurrences = lexicalBindingOccurrencesForChild(parent, 0);
  expect(occurrences).toEqual([
    { name: "local", occurrencePath: [0, 0], atomIndex: 0, bindingKind: "let" },
  ]);
  expect(Object.isFrozen(occurrences)).toBe(true);
  expect(Object.isFrozen(occurrences[0])).toBe(true);
  expect(Object.isFrozen(occurrences[0]!.occurrencePath)).toBe(true);
  expect(Reflect.set(occurrences[0]!, "name", "changed")).toBe(false);
  collectScopeBindings(parent).clear();
  const childNames = lexicalBindingsForChild(parent, 0);
  expect(childNames).toBeInstanceOf(Set);
  Set.prototype.clear.call(childNames);
  expect([...collectScopeBindings(parent)]).toEqual(["local"]);
  expect([...lexicalBindingsForChild(parent, 0)]).toEqual(["local"]);
  expect(lexicalBindingOccurrencesForChild(parent, 0)).toEqual(occurrences);
});

test("a frozen unissued parent does not hide mutable descendants or reuse a claimed id", () => {
  const names = ["before"];
  const parent = Object.freeze(block(names));
  const original = lexicalBindingOccurrencesForChild(parent, 0);
  expect([...collectScopeBindings(parent)]).toEqual(["before"]);
  names[0] = "after";
  expect(lexicalBindingOccurrencesForChild(parent, 0)[0]!.name).toBe("after");
  expect([...collectScopeBindings(parent)]).toEqual(["after"]);
  expect(original[0]!.name).toBe("before");
});
