import { expect, test } from "vitest";

import { KINDS, declarationLocalNames, decode, encode, validateNode } from "../src/index";
import { n, tree } from "./helpers";

const LEGACY_APP_STATE_KINDS = ["SignalDecl", "MemoDecl", "EffectDecl"] as const;

test("legacy SignalDecl/MemoDecl/EffectDecl kind strings fail KST_MALFORMED_WIRE_INPUT as unknown kind", () => {
  for (const kind of LEGACY_APP_STATE_KINDS) {
    expect(KINDS as readonly string[]).not.toContain(kind);
    expect(() => validateNode(tree(n(kind, ["x"], [])))).toThrowError(
      /KST_MALFORMED_WIRE_INPUT: unknown kind/,
    );
    const honest = tree(n("ExprStmt", [], [n("Ident", ["x"])]));
    const wire = encode(honest);
    const corrupted = {
      ...wire,
      strings: wire.strings.map((entry) => (entry === "ExprStmt" ? kind : entry)),
    };
    expect(() => decode(corrupted)).toThrowError(/KST_MALFORMED_WIRE_INPUT: unknown kind/);
  }
});

test("ordinary VarDecl array-pattern binders keep every bound name", () => {
  const decl = tree(
    n(
      "VarDecl",
      ["const"],
      [
        n("ArrayPattern", [], [n("Ident", ["draft"]), n("Ident", ["setDraft"])]),
        n("Missing"),
        n("Call", [], [n("Ident", ["createSignal"]), n("Missing"), n("NumLit", ["0"])]),
      ],
    ),
  );
  expect(() => validateNode(decl)).not.toThrow();
  expect(declarationLocalNames(decl)).toEqual(["draft", "setDraft"]);
});
