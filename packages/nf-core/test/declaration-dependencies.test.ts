import { expect, test } from "vitest";
import { canonicalDigestBytes, hashCanonical } from "@karst/crypto";

import {
  assignContentIds,
  declarationReferences,
  readsImportMetaEnv,
  type DeclNode,
  type NormKind,
} from "../src/index";
import { walkDeclarationReferenceGraph } from "../src/declaration-dependencies";
import { n, tree } from "./helpers";

const node = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly DeclNode[] = [],
): DeclNode => ({ kind, atoms, children });

const ident = (name: string): DeclNode => node("Ident", [name]);
const typeAnn = (text: string, children: readonly DeclNode[] = []): DeclNode =>
  node("TypeAnn", [], [node("TypeRef", [text], children)]);
const typeArgs = (...children: readonly DeclNode[]): DeclNode => node("TypeArgs", [], children);
const missing = (): DeclNode => node("Missing");
const call = (...children: readonly DeclNode[]): DeclNode => node("Call", [], children);
const variable = (name: string, init: DeclNode): DeclNode =>
  node("VarDecl", ["const"], [ident(name), node("Missing"), init]);

test("generic Call named-callee walk skips TypeArgs and keeps runtime occurrence paths", () => {
  const typed = variable(
    "value",
    call(ident("helper"), typeArgs(typeAnn("Dep", [ident("secret")])), ident("target")),
  );
  const untyped = variable("value", call(ident("helper"), missing(), ident("target")));
  expect(declarationReferences(typed)).toEqual(declarationReferences(untyped));
  expect(declarationReferences(typed)).toEqual([
    {
      kind: "call",
      name: "helper",
      path: [],
      occurrencePath: [2, 0],
    },
    {
      kind: "name",
      name: "target",
      path: [],
      occurrencePath: [2, 2],
    },
  ]);
});

test("a collection declaration references only its arguments and records no callee", () => {
  const fields = node("ObjectLit", [], [node("Prop", ["title"], [ident("descriptor")])]);
  const declaration = variable(
    "Todos",
    node("CollectionDecl", [], [node("StrLit", ["todos"]), fields, node("Missing")]),
  );
  expect(declarationReferences(declaration)).toEqual([
    { kind: "name", name: "descriptor", path: [], occurrencePath: [2, 1, 0, 0] },
  ]);
  const standalone = node(
    "ExprStmt",
    [],
    [node("CollectionDecl", [], [node("StrLit", ["todos"]), node("ObjectLit"), node("Missing")])],
  );
  expect(declarationReferences(standalone)).toEqual([]);
});

test("generic Call fallback walk skips TypeArgs when the callee is bound", () => {
  const body = node(
    "Block",
    [],
    [
      node(
        "ExprStmt",
        [],
        [call(ident("helper"), typeArgs(typeAnn("Dep", [ident("secret")])), ident("target"))],
      ),
    ],
  );
  const run = node(
    "FuncDecl",
    ["run"],
    [
      node("ParamList", [], [node("Param", ["helper"], [node("Missing")])]),
      node("Missing"),
      body,
      node("Missing"),
    ],
  );
  expect(declarationReferences(run)).toEqual([
    {
      kind: "name",
      name: "target",
      path: [],
      occurrencePath: [2, 0, 0, 2],
    },
  ]);
});

test("generic ChainCall walk skips TypeArgs and keeps runtime occurrence paths", () => {
  const typed = variable(
    "value",
    node(
      "OptionalChain",
      [],
      [
        ident("obj"),
        node("ChainMember", ["optional", "method"]),
        node(
          "ChainCall",
          ["continuous"],
          [typeArgs(typeAnn("Dep", [ident("secret")])), ident("target")],
        ),
      ],
    ),
  );
  const untyped = variable(
    "value",
    node(
      "OptionalChain",
      [],
      [
        ident("obj"),
        node("ChainMember", ["optional", "method"]),
        node("ChainCall", ["continuous"], [missing(), ident("target")]),
      ],
    ),
  );
  expect(declarationReferences(typed)).toEqual(declarationReferences(untyped));
  expect(declarationReferences(typed)).toEqual([
    {
      kind: "call",
      name: "obj",
      path: ["method"],
      occurrencePath: [2],
    },
    {
      kind: "name",
      name: "target",
      path: [],
      occurrencePath: [2, 2, 1],
    },
  ]);
});

test("issued scans keep capture and construction defaults separate in either query order", () => {
  for (const modes of [
    ["capture", "construction"],
    ["construction", "capture"],
  ] as const) {
    const fn = assignContentIds(
      tree(
        n(
          "FuncDecl",
          ["run"],
          [
            n("ParamList", [], [n("Param", ["arg"], [n("Missing"), n("Ident", ["fallback"])])]),
            n("Missing"),
            n("Block", [], [n("Return", [], [n("Member", ["value"], [n("Ident", ["external"])])])]),
            n("Missing"),
          ],
        ),
      ),
      (payload) => canonicalDigestBytes(hashCanonical(payload)),
    );
    for (const mode of [...modes, ...modes]) {
      const refs = declarationReferences(fn, { mode });
      expect(refs.map((ref) => ref.name)).toEqual(
        mode === "capture" ? ["external"] : ["external", "fallback"],
      );
      expect(Object.isFrozen(refs)).toBe(true);
      for (const ref of refs) {
        expect(Object.isFrozen(ref)).toBe(true);
        expect(Object.isFrozen(ref.path)).toBe(true);
        expect(Object.isFrozen(ref.occurrencePath)).toBe(true);
        expect(Reflect.set(ref, "name", "changed")).toBe(false);
      }
    }
    expect(declarationReferences(fn)).toEqual(declarationReferences(fn, { mode: "capture" }));
  }
});

test("a shallow-frozen input still reflects mutable references and unchanged supplied ids", () => {
  const names = ["before"];
  const body = Object.freeze(tree(n("Block", [], [n("Return", [], [n("Ident", names)])])));
  const first = declarationReferences(body);
  names[0] = "after";
  expect(declarationReferences(body).map((ref) => ref.name)).toEqual(["after"]);
  expect(first.map((ref) => ref.name)).toEqual(["before"]);
});

test("reusing issued reference scans still resolves against each current traversal state", () => {
  const body = assignContentIds(
    tree(n("Call", [], [n("Ident", ["helper"]), n("Missing")])),
    (payload) => canonicalDigestBytes(hashCanonical(payload)),
  );
  const seen: string[] = [];
  for (const state of ["first-module", "successor-module"]) {
    walkDeclarationReferenceGraph(
      { body, state },
      {
        resolve: (current, reference) => `${current.state}:${reference.name}`,
        visit: ({ resolution }) => {
          seen.push(resolution);
        },
      },
    );
  }
  expect(seen).toEqual(["first-module:helper", "successor-module:helper"]);
});

test("a use: directive references its binding at the attribute", () => {
  const element = node(
    "Element",
    ["i"],
    [
      node(
        "AttrList",
        [],
        [
          node("Attr", ["use:tip"], [node("BoolLit", ["true"])]),
          node("Attr", ["title"], [ident("label")]),
        ],
      ),
      missing(),
      missing(),
    ],
  );
  expect(declarationReferences(variable("view", element))).toEqual([
    { kind: "name", name: "label", path: [], occurrencePath: [2, 0, 1, 0] },
    { kind: "name", name: "tip", path: [], occurrencePath: [2, 0, 0] },
  ]);
});

test("an import.meta.env read is found in runtime code, nested function bodies included, and has no reference", () => {
  const read = node("Member", ["PUBLIC_URL"], [node("ImportMetaEnv")]);
  const computed = node("Index", [], [node("ImportMetaEnv"), ident("key")]);
  const body = node("Block", [], [node("ExprStmt", [], [call(ident("use"), missing(), read)])]);
  const run = node(
    "FuncDecl",
    ["run"],
    [node("ParamList"), node("Missing"), body, node("Missing")],
  );
  for (const reader of [variable("url", read), variable("url", computed), run])
    expect(readsImportMetaEnv(reader)).toBe(true);
  // `declarationReferences` names bindings; no name spells the read, so it reports none for it.
  expect(declarationReferences(variable("url", read))).toEqual([]);
  expect(declarationReferences(run).map((reference) => reference.name)).toEqual(["use"]);
  // Another read, and a type edge, hold none.
  expect(readsImportMetaEnv(variable("url", node("Member", ["env"], [ident("process")])))).toBe(
    false,
  );
  const typed = variable(
    "value",
    call(ident("helper"), typeArgs(typeAnn("Dep", [node("ImportMetaEnv")])), ident("target")),
  );
  expect(readsImportMetaEnv(typed)).toBe(false);
});
