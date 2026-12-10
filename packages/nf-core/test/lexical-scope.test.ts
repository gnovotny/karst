import { describe, expect, it } from "vitest";

import {
  bindingPathV1,
  boundInScopeStack,
  collectFreeReferences,
  collectScopeBindings,
  declarationLocalNames,
  declaredTypeParamNames,
  isHoistedDeclaration,
  lexicalBindingOccurrencesForChild,
  lexicalBindingsForChild,
  moduleBindingsV1,
  opensScope,
  scopeChainAtV1,
  STMT_KINDS,
  walkLexicalScopes,
  type NormKind,
  type NormNode,
} from "../src/index";
import { lexicalBindingOccurrencesForChildren } from "../src/lexical-scope";
import { n, tree } from "./helpers";
import { typeAnnFrom } from "./type-text";

const nativeCall = () =>
  n("Call", [], [n("Ident", ["native"]), n("Missing"), n("Ident", ["source"])]);

/** Real name location per kind. Default is the untaught shape (empty atoms,
 *  name in children) so a grammar kind the reader cannot name is emptyNames. */
function declShape(kind: string, name: string): NormNode {
  switch (kind) {
    case "Block":
      return tree(
        n(
          "Block",
          [],
          [n("VarDecl", ["const"], [n("Ident", [name]), n("Missing"), n("NumLit", ["1"])])],
        ),
      );
    case "VarDecl":
      return tree(n("VarDecl", ["const"], [n("Ident", [name]), n("Missing"), n("NumLit", ["1"])]));
    case "FuncDecl":
      return tree(n("FuncDecl", [name], [n("ParamList"), n("Missing"), n("Block"), n("Missing")]));
    case "ComponentDecl":
      return tree(
        n(
          "ComponentDecl",
          [name],
          [
            n("ComponentPropsParam", ["props"], [typeAnnFrom("Props", n)]),
            n("Missing"),
            n(
              "Block",
              [],
              [
                n(
                  "Return",
                  [],
                  [n("Element", ["div"], [n("AttrList"), n("Missing"), n("Missing")])],
                ),
              ],
            ),
            n("Missing"),
          ],
        ),
      );
    case "InlineServerCallableDecl":
      return tree(
        n(
          "InlineServerCallableDecl",
          [name],
          [n("ParamList"), typeAnnFrom("void", n), n("Block"), n("Missing")],
        ),
      );
    case "CoreActionDecl":
      return tree(n(kind, [name], [nativeCall()]));
    case "RouterClientActionDecl":
    case "RouterServerActionDecl":
    case "RouterClientQueryDecl":
    case "RouterServerQueryDecl":
      return tree(n(kind, [name], [nativeCall(), n("Missing")]));
    case "TypeAliasDecl":
      return tree(n("TypeAliasDecl", [name], [typeAnnFrom("string", n), n("Missing")]));
    case "InterfaceDecl":
      return tree(n("InterfaceDecl", [name], [n("InterfaceMembers"), n("Missing"), n("Missing")]));
    case "ImportDecl":
      return tree(n("ImportDecl", ["project", "src/types.ts", "type", "Remote", name]));
    case "NamespaceImportDecl":
      return tree(n("NamespaceImportDecl", ["package", "types", "type", name]));
    case "SideEffectImport":
      return tree(n("SideEffectImport", ["project", "src/types.ts"]));
    case "ClassDecl":
      return tree(n("ClassDecl", [name], [n("Missing"), n("Missing"), n("Missing"), n("Missing")]));
    case "EnumDecl":
      return tree(n("EnumDecl", [name], [n("EnumMember", ["A"], [n("Missing")])]));
    case "GlobalAugmentation":
      return tree(
        n("GlobalAugmentation", [], [n("AmbientVar", ["var", name], [typeAnnFrom("number", n)])]),
      );
    default:
      return tree(n(kind, [], [n("Ident", [name])]));
  }
}

describe("shared NF lexical-scope resolver", () => {
  it("keeps occurrence paths and membership aligned across conditional scope edges", () => {
    const caught = tree(
      n("Try", [], [n("Block"), n("Ident", ["error"]), n("Missing"), n("Block"), n("Block")]),
    );
    const switched = tree(
      n(
        "SwitchStmt",
        [],
        [
          n("Ident", ["value"]),
          n(
            "Case",
            [],
            [
              n("NumLit", ["1"]),
              n("VarDecl", ["let"], [n("Ident", ["local"]), n("Missing"), n("NumLit", ["2"])]),
            ],
          ),
          n(
            "Default",
            [],
            [n("FuncDecl", ["helper"], [n("ParamList"), n("Missing"), n("Block"), n("Missing")])],
          ),
        ],
      ),
    );
    // Try: the catch binder (1) and catch Block (3) see the catch scope; Switch: both clauses.
    for (const [parent, scoped] of [
      [caught, 3],
      [switched, 2],
    ] as const) {
      const siblings = lexicalBindingOccurrencesForChildren(parent);
      expect(siblings).toHaveLength(parent.children.length);
      expect(siblings[1]).toBe(siblings[scoped]);
      for (let child = 0; child < parent.children.length; child++) {
        const occurrences = lexicalBindingOccurrencesForChild(parent, child);
        expect(siblings[child]).toEqual(occurrences);
        expect(new Set(occurrences.map((binding) => binding.name))).toEqual(
          lexicalBindingsForChild(parent, child),
        );
        expect(Object.isFrozen(occurrences)).toBe(true);
      }
    }
    for (const child of [0, 2, 4]) {
      expect(lexicalBindingOccurrencesForChild(caught, child)).toEqual([]);
    }
    for (const child of [1, 3]) {
      expect(lexicalBindingOccurrencesForChild(caught, child)).toEqual([
        { name: "error", occurrencePath: [1], atomIndex: 0, bindingKind: "catch" },
      ]);
    }
    expect(lexicalBindingOccurrencesForChild(switched, 0)).toEqual([]);
    for (const child of [1, 2]) {
      expect(lexicalBindingOccurrencesForChild(switched, child)).toEqual([
        { name: "local", occurrencePath: [1, 1, 0], atomIndex: 0, bindingKind: "let" },
        { name: "helper", occurrencePath: [2, 0], atomIndex: 0, bindingKind: "function" },
      ]);
    }
  });

  it("retains parameter and self occurrences even when their names coincide", () => {
    const callable = tree(
      n(
        "FuncDecl",
        ["self"],
        [
          n("ParamList", [], [n("Param", ["self"], [n("Missing"), n("Missing")])]),
          n("Missing"),
          n("Block"),
        ],
      ),
    );
    expect(lexicalBindingOccurrencesForChild(callable, 2)).toEqual([
      { name: "self", occurrencePath: [0, 0], atomIndex: 0, bindingKind: "parameter" },
      { name: "self", occurrencePath: [], atomIndex: 0, bindingKind: "function" },
    ]);
    expect([...lexicalBindingsForChild(callable, 2)]).toEqual(["self"]);
  });

  it("keeps sibling snapshots local and reflects changed binders on the next traversal", () => {
    const names = ["before"];
    const parent = tree(
      n(
        "Block",
        [],
        [
          n("VarDecl", ["let"], [n("Ident", names), n("Missing"), n("NumLit", ["1"])]),
          n("ExprStmt", [], [n("Ident", ["before"])]),
        ],
      ),
    );
    const first = lexicalBindingOccurrencesForChildren(parent);
    expect(first[0]).toBe(first[1]);
    expect(first[0]).toEqual([
      { name: "before", occurrencePath: [0, 0], atomIndex: 0, bindingKind: "let" },
    ]);
    expect(Object.isFrozen(first[0])).toBe(true);
    expect(Object.isFrozen(first[0]![0])).toBe(true);
    expect(Object.isFrozen(first[0]![0]!.occurrencePath)).toBe(true);
    names[0] = "after";
    const second = lexicalBindingOccurrencesForChildren(parent);
    expect(second[0]).toBe(second[1]);
    expect(second[0]).toEqual([
      { name: "after", occurrencePath: [0, 0], atomIndex: 0, bindingKind: "let" },
    ]);
    expect(first[0]![0]!.name).toBe("before");
  });

  it("collects direct bindings without leaking nested scopes", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n("VarDecl", ["const"], [n("Ident", ["outer"]), n("Missing"), n("NumLit", ["1"])]),
          n(
            "If",
            [],
            [
              n("BoolLit", ["true"]),
              n(
                "Block",
                [],
                [
                  n(
                    "VarDecl",
                    ["const"],
                    [n("Ident", ["inner"]), n("Missing"), n("NumLit", ["2"])],
                  ),
                ],
              ),
              n("Missing"),
            ],
          ),
          n(
            "FuncDecl",
            ["shadow"],
            [
              n("ParamList", [], [n("Param", ["arg"], [n("Missing"), n("Missing")])]),
              n("Missing"),
              n("Block", [], []),
              n("Missing"),
            ],
          ),
        ],
      ),
    );

    expect([...collectScopeBindings(module)].sort()).toEqual(["outer", "shadow"]);
    expect([...collectScopeBindings(module.children[2]!)]).toEqual(["arg"]);
    expect(boundInScopeStack("outer", [new Set(["outer"]), new Set(["inner"])])).toBe(true);
  });

  it("keeps function params lexical and applies for-of TDZ scope to the iterable", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n("ExprStmt", [], [n("Ident", ["grant"])]),
          n(
            "FuncDecl",
            ["shadow"],
            [
              n("ParamList", [], [n("Param", ["grant"], [n("Missing"), n("Missing")])]),
              n("Missing"),
              n("Block", [], [n("Return", [], [n("Ident", ["grant"])])]),
              n("Missing"),
            ],
          ),
          n(
            "ForOf",
            ["const"],
            [
              n("Ident", ["grant"]),
              n("Ident", ["grant"]),
              n("Block", [], [n("ExprStmt", [], [n("Ident", ["grant"])])]),
            ],
          ),
        ],
      ),
    );
    const found: { readonly bound: boolean; readonly top: string }[] = [];

    walkLexicalScopes(module, (node, bound, top) => {
      if (node.kind === "Ident" && node.atoms[0] === "grant") {
        found.push({
          bound: bound("grant"),
          top: top.kind === "FuncDecl" ? top.atoms[0]! : top.kind,
        });
      }
    });

    expect(found).toEqual([
      { bound: false, top: "ExprStmt" },
      { bound: true, top: "shadow" },
      { bound: true, top: "ForOf" },
      { bound: true, top: "ForOf" },
      { bound: true, top: "ForOf" },
    ]);
  });

  it("binds a for init declaration in every loop slot and nowhere outside the loop", () => {
    const ref = () => n("Ident", ["i"]);
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "For",
            [],
            [
              n(
                "VarDeclList",
                [],
                [n("VarDecl", ["let"], [n("Ident", ["i"]), n("Missing"), ref()])],
              ),
              ref(),
              ref(),
              n("Block", [], [n("ExprStmt", [], [ref()])]),
            ],
          ),
          n("ExprStmt", [], [ref()]),
        ],
      ),
    );
    const found: { readonly bound: boolean; readonly top: string }[] = [];
    walkLexicalScopes(module, (node, bound, top, ancestors) => {
      const parent = ancestors[ancestors.length - 1];
      if (
        node.kind === "Ident" &&
        node.atoms[0] === "i" &&
        !(parent?.kind === "VarDecl" && parent.children[0] === node)
      ) {
        found.push({ bound: bound("i"), top: top.kind });
      }
    });
    expect(found).toEqual([
      { bound: true, top: "For" },
      { bound: true, top: "For" },
      { bound: true, top: "For" },
      { bound: true, top: "For" },
      { bound: false, top: "ExprStmt" },
    ]);
    expect([...collectScopeBindings(module)]).toEqual([]);
    expect([...collectScopeBindings(module.children[0]!)]).toEqual(["i"]);
  });

  it("binds every declarator of a for init list, the second one included", () => {
    // for (let i = 0, j = i; j; j) { j; } j;
    const j = () => n("Ident", ["j"]);
    const loop = n(
      "For",
      [],
      [
        n(
          "VarDeclList",
          [],
          [
            n("VarDecl", ["let"], [n("Ident", ["i"]), n("Missing"), n("NumLit", ["0"])]),
            n("VarDecl", ["let"], [n("Ident", ["j"]), n("Missing"), n("Ident", ["i"])]),
          ],
        ),
        j(),
        j(),
        n("Block", [], [n("ExprStmt", [], [j()])]),
      ],
    );
    const module = tree(n("Module", [], [loop, n("ExprStmt", [], [j()])]));
    const found: { readonly name: string; readonly bound: boolean; readonly top: string }[] = [];
    walkLexicalScopes(module, (node, bound, top, ancestors) => {
      const parent = ancestors[ancestors.length - 1];
      if (node.kind !== "Ident" || (parent?.kind === "VarDecl" && parent.children[0] === node))
        return;
      found.push({ name: node.atoms[0]!, bound: bound(node.atoms[0]!), top: top.kind });
    });
    expect(found).toEqual([
      { name: "i", bound: true, top: "For" },
      { name: "j", bound: true, top: "For" },
      { name: "j", bound: true, top: "For" },
      { name: "j", bound: true, top: "For" },
      { name: "j", bound: false, top: "ExprStmt" },
    ]);
    expect([...collectScopeBindings(module.children[0]!)]).toEqual(["i", "j"]);
  });

  it("applies a for-of pattern binder to defaults, the RHS, and the body", () => {
    const call = () => n("Call", [], [n("Ident", ["operation"]), n("Missing")]);
    const module = tree(
      n(
        "Module",
        [],
        [
          n("ExprStmt", [], [call()]),
          n(
            "ForOf",
            ["const"],
            [
              n("ArrayPattern", [], [n("PatternDefault", [], [n("Ident", ["operation"]), call()])]),
              call(),
              n("Block", [], [n("ExprStmt", [], [call()])]),
            ],
          ),
        ],
      ),
    );
    const calls: boolean[] = [];

    walkLexicalScopes(module, (node, bound) => {
      if (node.kind === "Call") calls.push(bound("operation"));
    });

    expect(calls).toEqual([false, true, true, true]);
  });

  it("binds arrow parameters only inside the arrow scope", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n("ExprStmt", [], [n("Ident", ["item"])]),
          n(
            "ExprStmt",
            [],
            [
              n(
                "Arrow",
                [],
                [
                  n("ParamList", [], [n("Param", ["item"], [n("Missing"), n("Missing")])]),
                  n("Missing"),
                  n("Ident", ["item"]),
                  n("Missing"),
                ],
              ),
            ],
          ),
        ],
      ),
    );
    const found: boolean[] = [];

    walkLexicalScopes(module, (node, bound) => {
      if (node.kind === "Ident" && node.atoms[0] === "item") found.push(bound("item"));
    });

    expect(found).toEqual([false, true]);
  });

  it("hoists function names into their direct Module or Block scope", () => {
    const block = tree(
      n(
        "Block",
        [],
        [
          n("ExprStmt", [], [n("Ident", ["before"])]),
          n("FuncDecl", ["before"], [n("ParamList"), n("Missing"), n("Block"), n("Missing")]),
        ],
      ),
    );
    const module = tree(
      n(
        "Module",
        [],
        [n("FuncDecl", ["top"], [n("ParamList"), n("Missing"), n("Block"), n("Missing")])],
      ),
    );

    expect([...collectScopeBindings(block)]).toEqual(["before"]);
    expect([...collectScopeBindings(module)]).toEqual(["top"]);
  });

  it("does not leak a nested Block binder to a sibling", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "Block",
            [],
            [
              n("VarDecl", ["const"], [n("Ident", ["local"]), n("Missing"), n("NumLit", ["1"])]),
              n("ExprStmt", [], [n("Ident", ["local"])]),
            ],
          ),
          n("ExprStmt", [], [n("Ident", ["local"])]),
        ],
      ),
    );
    const references: boolean[] = [];

    walkLexicalScopes(module, (node, bound) => {
      if (
        node.kind === "Ident" &&
        node.atoms[0] === "local" &&
        node !== module.children[0]!.children[0]!.children[0]
      ) {
        references.push(bound("local"));
      }
    });

    expect(references).toEqual([true, false]);
  });

  it("collects every name an ArrayPattern VarDecl or ForOf binder introduces", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "VarDecl",
            ["const"],
            [
              n("ArrayPattern", [], [n("Ident", ["a"]), n("Missing"), n("Ident", ["b"])]),
              n("Missing"),
              n("Ident", ["xs"]),
            ],
          ),
          n(
            "ForOf",
            ["const"],
            [
              n("ArrayPattern", [], [n("Ident", ["k"]), n("Ident", ["v"])]),
              n("Ident", ["pairs"]),
              n("Block"),
            ],
          ),
        ],
      ),
    );

    expect([...collectScopeBindings(module)].sort()).toEqual(["a", "b"]);
    expect([...collectScopeBindings(module.children[1]!)]).toEqual(["k", "v"]);
  });

  it("stops the walk when the callback returns true", () => {
    const module = tree(
      n(
        "Module",
        [],
        [n("ExprStmt", [], [n("Ident", ["first"])]), n("ExprStmt", [], [n("Ident", ["second"])])],
      ),
    );
    const visited: string[] = [];

    walkLexicalScopes(module, (node) => {
      visited.push(node.kind === "Ident" ? node.atoms[0]! : node.kind);
      return node.kind === "Ident" && node.atoms[0] === "first";
    });

    expect(visited).toEqual(["ExprStmt", "first"]);
  });

  it("reports distinct ancestor paths for repeated shared-node occurrences", () => {
    const shared = tree(n("Ident", ["DB"]));
    const expression = {
      ...tree(n("ExprStmt")),
      children: [shared],
    } satisfies NormNode;
    const returned = {
      ...tree(n("Return")),
      children: [shared],
    } satisfies NormNode;
    const module = {
      ...tree(n("Module")),
      children: [expression, returned],
    } satisfies NormNode;
    const parentKinds: string[] = [];

    walkLexicalScopes(module, (node, _bound, _top, ancestors) => {
      if (node === shared) parentKinds.push(ancestors.at(-1)!.kind);
    });

    expect(parentKinds).toEqual(["ExprStmt", "Return"]);
  });

  it("distinguishes nested shadows from the root module binding", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n("VarDecl", ["const"], [n("Ident", ["Table"]), n("Missing"), n("NumLit", ["1"])]),
          n(
            "FuncDecl",
            ["read"],
            [
              n("ParamList", [], [n("Param", ["Table"], [n("Missing"), n("Missing")])]),
              n("Missing"),
              n("Block", [], [n("Return", [], [n("Ident", ["Table"])])]),
              n("Missing"),
            ],
          ),
        ],
      ),
    );
    const nested: boolean[] = [];

    walkLexicalScopes(module, (node, _bound, top, _ancestors, boundBelowRoot) => {
      if (node.kind === "Ident" && node.atoms[0] === "Table" && top.kind === "FuncDecl") {
        nested.push(boundBelowRoot("Table"));
      }
    });

    expect(nested).toEqual([true]);
  });

  it("collects destructured, rest, renamed, and array PatternParam binders the way ForOf does", () => {
    const callit = (pattern: ReturnType<typeof n>) =>
      tree(
        n(
          "FuncDecl",
          ["callit"],
          [
            n("ParamList", [], [n("PatternParam", [], [n("Missing"), pattern, n("Missing")])]),
            n("Missing"),
            n("Block"),
            n("Missing"),
          ],
        ),
      );
    const entityPattern = () =>
      n(
        "ObjectPattern",
        [],
        [n("PatternProp", ["entity"], [n("Ident", ["entity"]), n("Missing")])],
      );
    const dest = callit(entityPattern());
    const rest = callit(n("RestElement", [], [n("Ident", ["entity"])]));
    const renamed = callit(
      n("ObjectPattern", [], [n("PatternProp", ["e"], [n("Ident", ["entity"]), n("Missing")])]),
    );
    const arr = callit(n("ArrayPattern", [], [n("Ident", ["entity"])]));
    const arrow = tree(
      n(
        "Arrow",
        [],
        [
          n(
            "ParamList",
            [],
            [n("PatternParam", [], [n("Missing"), entityPattern(), n("Missing")])],
          ),
          n("Missing"),
          n("Ident", ["entity"]),
          n("Missing"),
        ],
      ),
    );

    expect([...collectScopeBindings(dest)]).toEqual(["entity"]);
    expect([...collectScopeBindings(rest)]).toEqual(["entity"]);
    expect([...collectScopeBindings(renamed)]).toEqual(["entity"]);
    expect([...collectScopeBindings(arr)]).toEqual(["entity"]);
    expect([...collectScopeBindings(arrow)]).toEqual(["entity"]);
  });

  it("does not hoist a ComponentDecl inner function into module scope", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "ComponentDecl",
            ["App"],
            [
              n("ComponentPropsParam", ["props"], [typeAnnFrom("Props", n)]),
              n("Missing"),
              n(
                "Block",
                [],
                [
                  n(
                    "FuncDecl",
                    ["entity"],
                    [n("ParamList"), n("Missing"), n("Block"), n("Missing")],
                  ),
                  n(
                    "Return",
                    [],
                    [n("Element", ["div"], [n("AttrList"), n("Missing"), n("Missing")])],
                  ),
                ],
              ),
              n("Missing"),
            ],
          ),
          n("ExprStmt", [], [n("Ident", ["entity"])]),
        ],
      ),
    );

    expect([...collectScopeBindings(module)].sort()).toEqual(["App"]);
    expect([...collectScopeBindings(module.children[0]!)].sort()).toEqual(["props"]);
    expect([...collectScopeBindings(module.children[0]!.children[2]!)].sort()).toEqual(["entity"]);

    const found: boolean[] = [];
    walkLexicalScopes(module, (node, bound) => {
      if (node.kind === "Ident" && node.atoms[0] === "entity") found.push(bound("entity"));
    });
    expect(found).toEqual([false]);
  });

  it("does not hoist InlineServerFunction as a binding; params still bind", () => {
    const inline = tree(
      n(
        "InlineServerFunction",
        [],
        [
          n("ParamList", [], [n("Param", ["title"], [typeAnnFrom("string", n), n("Missing")])]),
          typeAnnFrom("Promise<string>", n),
          n("Block"),
          n("Missing"),
        ],
      ),
    );
    expect(declarationLocalNames(inline)).toEqual([]);
    expect([...collectScopeBindings(inline)].sort()).toEqual(["title"]);
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "VarDecl",
            ["const"],
            [
              n("Ident", ["todos"]),
              n("Missing"),
              n("Call", [], [n("Ident", ["wrap"]), n("Missing"), inline]),
            ],
          ),
        ],
      ),
    );
    expect([...collectScopeBindings(module)].sort()).toEqual(["todos"]);
    expect(opensScope(inline)).toBe(true);
  });

  it("treats InlineServerCallableDecl as a function scope: name hoists, children do not", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "InlineServerCallableDecl",
            ["save"],
            [
              n("ParamList", [], [n("Param", ["ctx"], [typeAnnFrom("Ctx", n), n("Missing")])]),
              typeAnnFrom("void", n),
              n(
                "Block",
                [],
                [
                  n(
                    "FuncDecl",
                    ["inner"],
                    [n("ParamList"), n("Missing"), n("Block"), n("Missing")],
                  ),
                ],
              ),
              n("Missing"),
            ],
          ),
          n("ExprStmt", [], [n("Ident", ["inner"])]),
        ],
      ),
    );

    expect([...collectScopeBindings(module)].sort()).toEqual(["save"]);
    expect([...collectScopeBindings(module.children[0]!)]).toEqual(["ctx"]);

    const found: boolean[] = [];
    walkLexicalScopes(module, (node, bound) => {
      if (node.kind === "Ident" && node.atoms[0] === "inner") found.push(bound("inner"));
    });
    expect(found).toEqual([false]);
  });

  it("binds a catch Ident only in the catch clause, not the try or finally", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "Try",
            [],
            [
              n("Block", [], [n("ExprStmt", [], [n("Ident", ["entity"])])]),
              n("Ident", ["entity"]),
              n("Missing"),
              n("Block", [], [n("ExprStmt", [], [n("Ident", ["entity"])])]),
              n("Block", [], [n("ExprStmt", [], [n("Ident", ["entity"])])]),
            ],
          ),
        ],
      ),
    );

    expect([...collectScopeBindings(module)]).toEqual([]);
    expect([...collectScopeBindings(module.children[0]!)]).toEqual(["entity"]);

    const found: { readonly bound: boolean; readonly top: string }[] = [];
    walkLexicalScopes(module, (node, bound, top) => {
      if (node.kind === "Ident" && node.atoms[0] === "entity") {
        found.push({ bound: bound("entity"), top: top.kind });
      }
    });
    expect(found).toEqual([
      { bound: false, top: "Try" },
      { bound: true, top: "Try" },
      { bound: true, top: "Try" },
      { bound: false, top: "Try" },
    ]);
  });

  it("resolves a parameter default in the function scope, not as a binder", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "FuncDecl",
            ["f"],
            [
              n(
                "ParamList",
                [],
                [
                  n(
                    "Param",
                    ["x"],
                    [n("Missing"), n("Call", [], [n("Ident", ["entity"]), n("Missing")])],
                  ),
                ],
              ),
              n("Missing"),
              n("Block"),
              n("Missing"),
            ],
          ),
        ],
      ),
    );

    expect([...collectScopeBindings(module.children[0]!)]).toEqual(["x"]);
    const found: boolean[] = [];
    walkLexicalScopes(module, (node, bound) => {
      if (node.kind === "Ident" && node.atoms[0] === "entity") found.push(bound("entity"));
    });
    expect(found).toEqual([false]);
  });

  it("11R10: Try is not opensScope — catch must not leak into try/finally", () => {
    const node = tree(
      n("Try", [], [n("Block"), n("Ident", ["ctx"]), n("Missing"), n("Block"), n("Block")]),
    );
    expect(opensScope(node)).toBe(false);
  });

  it("11R10: every statement kind has fixed Module and component-Block binding behavior", () => {
    const cases: ReadonlyArray<readonly [NormKind, readonly string[]]> = [
      ["Block", []],
      ["VarDecl", ["probeName"]],
      ["ExprStmt", []],
      ["Return", []],
      ["If", []],
      ["While", []],
      ["ForOf", []],
      ["SwitchStmt", []],
      ["Break", []],
      ["Continue", []],
      ["FuncDecl", ["probeName"]],
      ["InlineServerCallableDecl", ["probeName"]],
      ["CoreActionDecl", ["probeName"]],
      ["RouterClientActionDecl", ["probeName"]],
      ["RouterServerActionDecl", ["probeName"]],
      ["RouterClientQueryDecl", ["probeName"]],
      ["RouterServerQueryDecl", ["probeName"]],
      ["TypeAliasDecl", []],
      ["InterfaceDecl", []],
      ["ImportDecl", []],
      ["NamespaceImportDecl", []],
      ["ComponentDecl", ["probeName"]],
      ["Throw", []],
      ["Try", []],
      ["For", []],
      ["SideEffectImport", []],
      ["ClassDecl", ["probeName"]],
      ["EnumDecl", ["probeName"]],
      // Its declarations are global: it binds no module name.
      ["GlobalAugmentation", []],
      // An overload signature binds nothing; its implementation's FuncDecl binds the name.
      ["FuncOverload", []],
    ];

    expect(cases.map(([kind]) => kind)).toEqual([...STMT_KINDS]);
    for (const [kind, expected] of cases) {
      const stub = declShape(kind, "probeName");
      expect([...collectScopeBindings(tree(n("Module", [], [stub])))], `${kind}:Module`).toEqual(
        expected,
      );
      expect(
        [...collectScopeBindings(tree(n("Block", [], [stub])))],
        `${kind}:component Block`,
      ).toEqual(expected);
    }
  });

  it("11R11: declarationLocalNames has no atoms[0] fallthrough — an untaught kind is emptyNames", () => {
    // Seat A's executed case: a kind the reader is not taught (TypeAliasDecl names a type, not a
    // value), with its name in children or in atoms[0]. Today's reader (no fallthrough) names neither.
    const childrenShape = {
      kind: "TypeAliasDecl" as const,
      atoms: [] as const,
      children: [{ kind: "Ident" as const, atoms: ["probeName"], children: [] as const }],
    };
    const atomsStub = {
      kind: "TypeAliasDecl" as const,
      atoms: ["probeName"] as const,
      children: [] as const,
    };
    expect(declarationLocalNames(childrenShape), "name-in-children").toEqual([]);
    expect(declarationLocalNames(atomsStub), "atoms[0] stub of untaught kind").toEqual([]);
  });

  it("11R15: project import locals are module-scope binders; walk option matches the import node", () => {
    const statement = n(
      "VarDecl",
      ["const"],
      [n("Ident", ["x"]), n("Missing"), n("Ident", ["fetch"])],
    );
    expect(
      boundInScopeStack("fetch", [collectScopeBindings(tree(n("Module", [], [statement])))]),
    ).toBe(false);
    // A package import is not a module-scope binder: importing `fetch` from a package stays ambient.
    const packageImport = tree(
      n("Module", [], [n("ImportDecl", ["package", "m", "value", "fetch", "fetch"]), statement]),
    );
    expect([...collectScopeBindings(packageImport)].sort()).toEqual(["x"]);
    const module = tree(
      n(
        "Module",
        [],
        [n("ImportDecl", ["project", "src/m.ts", "value", "fetch", "fetch"]), statement],
      ),
    );
    expect([...collectScopeBindings(module)].sort()).toEqual(["fetch", "x"]);
    const viaOption: boolean[] = [];
    walkLexicalScopes(
      module,
      (node, bound) => {
        if (node.kind === "Ident" && node.atoms[0] === "fetch") viaOption.push(bound("fetch"));
      },
      { importLocals: new Set(["fetch"]) },
    );
    expect(viaOption).toEqual([true]);
  });

  it("binds FunctionExpr self-name and params inside the body, not the enclosing Module or Block", () => {
    const expr = n(
      "FunctionExpr",
      ["ordinary", "self"],
      [
        n("ParamList", [], [n("Param", ["arg"], [n("Missing"), n("Missing")])]),
        n("Missing"),
        n(
          "Block",
          [],
          [n("ExprStmt", [], [n("Ident", ["self"])]), n("ExprStmt", [], [n("Ident", ["arg"])])],
        ),
        n("Missing"),
      ],
    );
    const module = tree(
      n("Module", [], [n("ExprStmt", [], [expr]), n("ExprStmt", [], [n("Ident", ["self"])])]),
    );
    const block = tree(n("Block", [], [n("ExprStmt", [], [expr])]));
    const functionExpr = module.children[0]!.children[0]!;

    expect(opensScope(functionExpr)).toBe(true);
    expect([...collectScopeBindings(functionExpr)].sort()).toEqual(["arg", "self"]);
    expect([...collectScopeBindings(module)]).toEqual([]);
    expect([...collectScopeBindings(block)]).toEqual([]);

    const found: boolean[] = [];
    walkLexicalScopes(module, (node, bound) => {
      if (node.kind === "Ident") found.push(bound(node.atoms[0]!));
    });
    expect(found).toEqual([true, true, false]);
  });

  it("does not invent a name for an anonymous FunctionExpr", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "ExprStmt",
            [],
            [
              n(
                "FunctionExpr",
                ["ordinary"],
                [
                  n("ParamList"),
                  n("Missing"),
                  n("Block", [], [n("ExprStmt", [], [n("Ident", ["ordinary"])])]),
                  n("Missing"),
                ],
              ),
            ],
          ),
        ],
      ),
    );
    const functionExpr = module.children[0]!.children[0]!;

    expect(functionExpr.atoms).toEqual(["ordinary"]);
    expect([...collectScopeBindings(functionExpr)]).toEqual([]);
    expect([...collectScopeBindings(module)]).toEqual([]);

    const found: boolean[] = [];
    walkLexicalScopes(module, (node, bound) => {
      if (node.kind === "Ident" && node.atoms[0] === "ordinary") found.push(bound("ordinary"));
    });
    expect(found).toEqual([false]);
  });

  it("shares one SwitchStmt scope across clause tests and bodies without leaking", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n("VarDecl", ["const"], [n("Ident", ["disc"]), n("Missing"), n("NumLit", ["0"])]),
          n(
            "SwitchStmt",
            [],
            [
              n("Ident", ["disc"]),
              n(
                "Case",
                [],
                [
                  n("Ident", ["inner"]),
                  n(
                    "VarDecl",
                    ["const"],
                    [n("Ident", ["inner"]), n("Missing"), n("NumLit", ["1"])],
                  ),
                  n("ExprStmt", [], [n("Ident", ["fromB"])]),
                ],
              ),
              n(
                "Default",
                [],
                [
                  n(
                    "VarDecl",
                    ["const"],
                    [n("Ident", ["fromB"]), n("Missing"), n("NumLit", ["2"])],
                  ),
                  n("ExprStmt", [], [n("Ident", ["inner"])]),
                ],
              ),
            ],
          ),
          n("ExprStmt", [], [n("Ident", ["inner"])]),
        ],
      ),
    );
    const switchStmt = module.children[1]!;

    expect(opensScope(switchStmt)).toBe(true);
    expect(opensScope(switchStmt.children[1]!)).toBe(false);
    expect(opensScope(switchStmt.children[2]!)).toBe(false);
    expect([...collectScopeBindings(module)].sort()).toEqual(["disc"]);
    expect([...collectScopeBindings(switchStmt)].sort()).toEqual(["fromB", "inner"]);

    const found: { readonly name: string; readonly bound: boolean }[] = [];
    let discriminantSeesInner = true;
    walkLexicalScopes(module, (node, bound) => {
      if (node === switchStmt.children[0]) discriminantSeesInner = bound("inner");
      if (node.kind === "Ident") {
        found.push({ name: node.atoms[0]!, bound: bound(node.atoms[0]!) });
      }
    });
    expect(discriminantSeesInner).toBe(false);
    expect(found).toEqual([
      { name: "disc", bound: true },
      { name: "disc", bound: true },
      { name: "inner", bound: true },
      { name: "inner", bound: true },
      { name: "fromB", bound: true },
      { name: "fromB", bound: true },
      { name: "inner", bound: true },
      { name: "inner", bound: false },
    ]);
  });

  it("applies for-await binder TDZ scope to the iterable and body", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n("ExprStmt", [], [n("Ident", ["grant"])]),
          n(
            "ForOf",
            ["const", "await"],
            [
              n("Ident", ["grant"]),
              n("Ident", ["grant"]),
              n("Block", [], [n("ExprStmt", [], [n("Ident", ["grant"])])]),
            ],
          ),
        ],
      ),
    );
    const found: { readonly bound: boolean; readonly top: string }[] = [];

    walkLexicalScopes(module, (node, bound, top) => {
      if (node.kind === "Ident" && node.atoms[0] === "grant") {
        found.push({ bound: bound("grant"), top: top.kind });
      }
    });

    expect([...collectScopeBindings(module)]).toEqual([]);
    expect([...collectScopeBindings(module.children[1]!)]).toEqual(["grant"]);
    expect(found).toEqual([
      { bound: false, top: "ExprStmt" },
      { bound: true, top: "ForOf" },
      { bound: true, top: "ForOf" },
      { bound: true, top: "ForOf" },
    ]);
  });

  it("visits OptionalChain and segment expression children without adding bindings", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "ExprStmt",
            [],
            [
              n(
                "OptionalChain",
                [],
                [
                  n("Ident", ["obj"]),
                  n("ChainMember", ["optional", "prop"]),
                  n("ChainIndex", ["continuous"], [n("Ident", ["key"])]),
                  n("ChainCall", ["optional"], [n("Missing"), n("Ident", ["arg"])]),
                ],
              ),
            ],
          ),
        ],
      ),
    );
    const chain = module.children[0]!.children[0]!;

    expect(opensScope(chain)).toBe(false);
    expect(opensScope(chain.children[1]!)).toBe(false);
    expect(opensScope(chain.children[2]!)).toBe(false);
    expect(opensScope(chain.children[3]!)).toBe(false);
    expect([...collectScopeBindings(module)]).toEqual([]);
    expect([...collectScopeBindings(chain)]).toEqual([]);

    const visited: string[] = [];
    walkLexicalScopes(module, (node, bound) => {
      visited.push(node.kind === "Ident" ? node.atoms[0]! : node.kind);
      if (node.kind === "Ident") expect(bound(node.atoms[0]!)).toBe(false);
    });
    expect(visited).toEqual([
      "ExprStmt",
      "OptionalChain",
      "obj",
      "ChainMember",
      "ChainIndex",
      "key",
      "ChainCall",
      "arg",
    ]);
  });
});

describe("scope chains with bindings", () => {
  it("binds every value import at module scope and excludes type-mode and re-export bindings", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n("ImportDecl", [
            "package",
            "@solidjs/router",
            "value",
            "query",
            "q",
            "type",
            "Router",
            "R",
          ]),
          n("ImportDecl", ["project", "src/api.ts", "value", "load", "load"]),
          n("ImportDecl", ["unresolved", "src/missing", "value", "gone", "gone"]),
          n("NamespaceImportDecl", ["package", "solid-js", "value", "Solid"]),
          n("NamespaceImportDecl", ["package", "types", "type", "Types"]),
          n("ImportDecl", ["project", "src/api.ts", "type-only", "type", "Shape", "Shape"]),
          n("ImportDecl", ["project", "src/api.ts", "value", "save", "save"], [], true),
          n("VarDecl", ["const"], [n("Ident", ["local"]), n("Missing"), n("NumLit", ["1"])]),
        ],
      ),
    );
    const bindings = moduleBindingsV1(module);

    expect([...bindings.keys()].sort()).toEqual(["Solid", "gone", "load", "local", "q"]);
    expect(bindings.get("q")).toEqual({
      name: "q",
      kind: "import",
      scope: [],
      binder: [0],
      atomIndex: 4,
      import: { target: { kind: "package", target: "@solidjs/router" }, imported: "query" },
    });
    expect(bindings.get("Solid")).toMatchObject({
      kind: "import",
      binder: [3],
      atomIndex: 3,
      import: { target: { kind: "package", target: "solid-js" }, imported: "*" },
    });
    expect(bindings.get("gone")!.import!.target).toEqual({
      kind: "unresolved",
      target: "src/missing",
    });
    expect(bindings.get("local")).toEqual({
      name: "local",
      kind: "const",
      scope: [],
      binder: [7, 0],
      atomIndex: 0,
    });
    // The name-level API keeps package imports ambient.
    expect([...collectScopeBindings(module)].sort()).toEqual(["gone", "load", "local"]);
  });

  it("honours the catch, switch discriminant and type-parameter exceptions", () => {
    const module = tree(
      n(
        "Module",
        [],
        [
          n(
            "Try",
            [],
            [
              n("Block", [], [n("ExprStmt", [], [n("Ident", ["error"])])]),
              n("Ident", ["error"]),
              n("Missing"),
              n("Block", [], [n("ExprStmt", [], [n("Ident", ["error"])])]),
              n("Block", [], [n("ExprStmt", [], [n("Ident", ["error"])])]),
            ],
          ),
          n(
            "SwitchStmt",
            [],
            [
              n("Ident", ["local"]),
              n(
                "Case",
                [],
                [
                  n("NumLit", ["1"]),
                  n(
                    "VarDecl",
                    ["let"],
                    [n("Ident", ["local"]), n("Missing"), n("Ident", ["local"])],
                  ),
                ],
              ),
            ],
          ),
          n(
            "FuncDecl",
            ["f"],
            [
              n("ParamList", [], [n("Param", ["p"], [n("Missing"), n("Missing")])]),
              n("Missing"),
              n("Block", [], [n("ExprStmt", [], [n("Ident", ["p"])])]),
              n("TypeParams", [], [n("TypeParam", ["T"], [n("Missing"), n("Missing")])]),
            ],
          ),
        ],
      ),
    );

    // Try: the try (0) and finally (4) Blocks do not see the catch binder; the catch Block (3) does.
    expect(scopeChainAtV1(module, [0, 0, 0, 0]).lookup("error")).toBeUndefined();
    expect(scopeChainAtV1(module, [0, 4, 0, 0]).lookup("error")).toBeUndefined();
    const caught = scopeChainAtV1(module, [0, 3, 0, 0]).lookup("error")!;
    expect(caught).toEqual({ name: "error", kind: "catch", scope: [0], binder: [1], atomIndex: 0 });
    expect(bindingPathV1(caught)).toEqual([0, 1]);
    // Switch: the discriminant is outside the switch scope; a clause sees it.
    expect(scopeChainAtV1(module, [1, 0]).lookup("local")).toBeUndefined();
    expect(scopeChainAtV1(module, [1, 1, 1, 2]).lookup("local")).toEqual({
      name: "local",
      kind: "let",
      scope: [1],
      binder: [1, 1, 0],
      atomIndex: 0,
    });
    // Function: the body sees the parameter; the type parameter list sees only the self-name.
    expect(scopeChainAtV1(module, [2, 2, 0, 0]).lookup("p")).toEqual({
      name: "p",
      kind: "parameter",
      scope: [2],
      binder: [0, 0],
      atomIndex: 0,
    });
    expect(scopeChainAtV1(module, [2, 3, 0]).lookup("p")).toBeUndefined();
    expect(scopeChainAtV1(module, [2, 3, 0]).lookup("f")).toEqual({
      name: "f",
      kind: "function",
      scope: [2],
      binder: [],
      atomIndex: 0,
    });
    expect(() => scopeChainAtV1(module, [9])).toThrow(/leaves the tree/u);
  });

  describe("class declarations", () => {
    const expr = (name: string) => n("ExprStmt", [], [n("Ident", [name])]);
    // 0: Counter; 1: later; 2: class Counter extends Base { count = helper; increment(step) {
    // step; helper; Counter; count } } 3: let later; 4: const helper; 5: function hoisted.
    const module = tree(
      n(
        "Module",
        [],
        [
          expr("Counter"),
          expr("later"),
          n(
            "ClassDecl",
            ["Counter"],
            [
              n("Ident", ["Base"]),
              n("Missing"),
              n("Missing"),
              n("Missing"),
              n("ClassField", ["count"], [n("Missing"), n("Ident", ["helper"])]),
              n(
                "ClassMethod",
                ["increment", "method"],
                [
                  n(
                    "FunctionExpr",
                    ["ordinary"],
                    [
                      n("ParamList", [], [n("Param", ["step"], [n("Missing"), n("Missing")])]),
                      n("Missing"),
                      n(
                        "Block",
                        [],
                        [expr("step"), expr("helper"), expr("Counter"), expr("count")],
                      ),
                      n("Missing"),
                    ],
                  ),
                ],
              ),
            ],
          ),
          n("VarDecl", ["let"], [n("Ident", ["later"]), n("Missing"), n("NumLit", ["1"])]),
          n("VarDecl", ["const"], [n("Ident", ["helper"]), n("Missing"), n("NumLit", ["1"])]),
          n("FuncDecl", ["hoisted"], [n("ParamList"), n("Missing"), n("Block"), n("Missing")]),
        ],
      ),
    );
    const methodBody = [2, 5, 0, 2];
    const counterBinding = {
      name: "Counter",
      kind: "class",
      scope: [],
      binder: [2],
      atomIndex: 0,
    };

    it("binds the class name in its Module like let: not hoisted, a TDZ read before it", () => {
      expect(moduleBindingsV1(module).get("Counter")).toEqual(counterBinding);
      // A read before the declaration resolves to the class binding, whose declaration is not
      // hoisted: like a `let`, its cell is uninitialized until its statement runs.
      const early = scopeChainAtV1(module, [0, 0]).lookup("Counter")!;
      expect(early).toEqual(counterBinding);
      const earlyLet = scopeChainAtV1(module, [1, 0]).lookup("later")!;
      expect(earlyLet).toMatchObject({ kind: "let", scope: [], binder: [3, 0] });
      expect(isHoistedDeclaration(module.children[bindingPathV1(early)[0]!]!)).toBe(false);
      expect(isHoistedDeclaration(module.children[bindingPathV1(earlyLet)[0]!]!)).toBe(false);
      expect(isHoistedDeclaration(module.children[5]!)).toBe(true);
      expect(opensScope(module.children[2]!)).toBe(false);
      expect([...collectScopeBindings(module)].sort()).toEqual([
        "Counter",
        "helper",
        "hoisted",
        "later",
      ]);
    });

    it("resolves member bodies' free names to module bindings; member keys bind nothing", () => {
      // The method's FunctionExpr opens a function scope holding its parameter.
      expect(scopeChainAtV1(module, [...methodBody, 0, 0]).lookup("step")).toEqual({
        name: "step",
        kind: "parameter",
        scope: [2, 5, 0],
        binder: [0, 0],
        atomIndex: 0,
      });
      const helper = { name: "helper", kind: "const", scope: [], binder: [4, 0], atomIndex: 0 };
      expect(scopeChainAtV1(module, [...methodBody, 1, 0]).lookup("helper")).toEqual(helper);
      // The class name inside its own body is the Module binding.
      expect(scopeChainAtV1(module, [...methodBody, 2, 0]).lookup("Counter")).toEqual(
        counterBinding,
      );
      // A field initializer resolves in the Module scope.
      expect(scopeChainAtV1(module, [2, 4, 1]).lookup("helper")).toEqual(helper);
      // A member key binds nothing: a bare read of it is free, as is the heritage `Base`.
      expect(scopeChainAtV1(module, [...methodBody, 3, 0]).lookup("count")).toBeUndefined();
      expect(collectFreeReferences(module)).toEqual(["Base", "count"]);
    });

    it("a class declares its type parameters for the walkers that scope its members", () => {
      const generic = tree(
        n(
          "ClassDecl",
          ["Box"],
          [
            n("Missing"),
            n("Missing"),
            n("TypeParams", [], [n("TypeParam", ["T"], [n("Missing"), n("Missing")])]),
            n("Missing"),
          ],
        ),
      );
      expect(declaredTypeParamNames(generic)).toEqual(["T"]);
    });
  });
});
