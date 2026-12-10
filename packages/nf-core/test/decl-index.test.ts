import { describe, expect, test } from "vitest";
import { canonicalBytewiseCompare } from "@karst/crypto";

import {
  bindingNames,
  buildBoundedDeclIndex,
  buildDeclIndex,
  canonicalDeclKey,
  classifyInitializer,
  declarationLocalName,
  declarationLocalNames,
  declarationNameAtomV1,
  declIndexModulePart,
  exportedDeclKey,
  isExportableDeclaration,
  moduleDeclRecords,
  solidPrimitiveImportFacts,
  type DeclIndex,
  type DeclModule,
  type DeclNode,
  type NormKind,
  withDeclarationNameV1,
} from "../src/index";
import { typeAnnFrom } from "./type-text";

const node = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly DeclNode[] = [],
  exported = false,
): DeclNode => ({ kind, atoms, children, ...(exported ? { exported: true as const } : {}) });

const variable = (
  binding: "const" | "let",
  name: string,
  init: DeclNode,
  exported = false,
): DeclNode => node("VarDecl", [binding], [node("Ident", [name]), node("Missing"), init], exported);

const patternVar = (
  binding: "const" | "let",
  names: readonly string[],
  init: DeclNode,
  exported = false,
): DeclNode =>
  node(
    "VarDecl",
    [binding],
    [
      node(
        "ArrayPattern",
        [],
        names.map((name) => node("Ident", [name])),
      ),
      node("Missing"),
      init,
    ],
    exported,
  );

const moduleFile = (
  path: string,
  declarations: readonly DeclNode[],
  imports: DeclModule["imports"] = [],
): DeclModule => ({ path, module: node("Module", [], declarations), imports });

function serializable(index: DeclIndex): unknown {
  return {
    decls: [...index.decls].map(([key, record]) => [
      key,
      {
        declKind: record.declKind,
        exported: record.exported,
        bindingKind: record.bindingKind,
        initializerClass: record.initializerClass,
        runtimeIdentity: record.runtimeIdentity,
      },
    ]),
    locals: [...index.locals].map(([path, locals]) => [path, [...locals]]),
    imports: [...index.imports].map(([path, imports]) => [path, [...imports]]),
    exports: [...index.moduleExports].map(([path, exports]) => [path, [...exports]]),
  };
}

describe("DeclIndex", () => {
  test("declaration keys retain UTF-8 lengths for ASCII, Unicode and lone surrogates", () => {
    expect(canonicalDeclKey({ modulePath: "app/a.tsx", localName: "x" })).toBe("9:app/a.tsx1:x");
    expect(canonicalDeclKey({ modulePath: "app/café.tsx", localName: "π" })).toBe(
      "13:app/café.tsx2:π",
    );
    expect(canonicalDeclKey({ modulePath: "a\ud83d\ude00", localName: "\ud800" })).toBe(
      "5:a\ud83d\ude003:\ud800",
    );
    expect(canonicalDeclKey({ modulePath: "a\u007f", localName: "x\0" })).toBe("2:a\u007f2:x\0");
  });

  // A well-formed NF ForOf carries the loop binding keyword in atoms[0] and
  // children [Ident, iterable, Block] (node.ts ForOf spec). Before the fix its
  // else-branch returned atoms[0] ("const"), so two top-level loops collided.
  const forOfLoop = (): DeclNode =>
    node("ForOf", ["const"], [node("Ident", ["x"]), node("Ident", ["items"]), node("Block")]);

  test("declarationLocalName returns undefined for a non-declaration statement (ForOf), not its binding keyword", () => {
    expect(declarationLocalName(forOfLoop())).toBeUndefined();
  });
  test("two top-level for-of loops index no name and do not collide", () => {
    const acc = variable("const", "acc", node("NumLit", ["0"]));
    const main = moduleFile("app/main.tsx", [acc, forOfLoop(), forOfLoop()]);
    let index!: DeclIndex;
    expect(() => {
      index = buildDeclIndex([main]);
    }).not.toThrow();
    // Only `acc` is a named declaration; the loops contribute no `"const"` (or any) name.
    expect(index.decls.size).toBe(1);
    expect(index.locals.get("app/main.tsx")?.get("acc")).toEqual({
      modulePath: "app/main.tsx",
      localName: "acc",
    });
    expect(index.locals.get("app/main.tsx")?.get("const")).toBeUndefined();
  });

  test("indexes every top-level declaration, including private helpers", () => {
    const factor = variable("const", "factor", node("NumLit", ["2"]));
    const helper = node(
      "FuncDecl",
      ["helper"],
      [node("ParamList"), node("Missing"), node("Block"), node("Missing")],
      true,
    );
    const main = moduleFile("app/a.tsx", [factor, helper]);
    const index = buildDeclIndex([main]);

    expect(index.decls.size).toBe(2);
    expect(index.decls.get({ modulePath: "app/a.tsx", localName: "factor" })).toMatchObject({
      exported: false,
      bindingKind: "const",
      initializerClass: "closed-literal",
      declaration: factor,
      runtimeIdentity: "app/a.tsx#factor",
    });
    expect(index.decls.get({ modulePath: "app/a.tsx", localName: "helper" })).toMatchObject({
      exported: true,
      declKind: "FuncDecl",
      runtimeIdentity: "app/a.tsx#helper",
    });
    expect(index.locals.get("app/a.tsx")?.get("factor")).toEqual({
      modulePath: "app/a.tsx",
      localName: "factor",
    });
    expect(exportedDeclKey(index, "app/a.tsx", "factor")).toBeUndefined();
    expect(exportedDeclKey(index, "app/a.tsx", "helper")).toEqual({
      modulePath: "app/a.tsx",
      localName: "helper",
    });
  });

  test("classifies initializer syntax without evaluating it", () => {
    const closed = node(
      "ObjectLit",
      [],
      [node("Prop", ["items"], [node("ArrayLit", [], [node("NumLit", ["1"]), node("NullLit")])])],
    );
    expect(classifyInitializer(closed)).toBe("closed-literal");
    expect(
      classifyInitializer(
        node("Element", ["Text"], [node("AttrList"), node("Missing"), node("Missing")]),
      ),
    ).toBe("element");
    expect(
      classifyInitializer(node("Call", [], [node("Ident", ["compute"]), node("Missing")])),
    ).toBe("other");
    expect(
      classifyInitializer(
        node("ObjectLit", [], [node("Prop", ["x"], [node("Ident", ["outside"])])]),
      ),
    ).toBe("other");
  });

  test("build is order-independent and all three indexes iterate canonically", () => {
    const a = moduleFile("app/a.tsx", [
      variable("const", "zeta", node("NumLit", ["1"]), true),
      variable("const", "alpha", node("NumLit", ["2"])),
    ]);
    const b = moduleFile(
      "app/b.tsx",
      [
        node(
          "FuncDecl",
          ["useZeta"],
          [node("ParamList"), node("Missing"), node("Block"), node("Missing")],
          true,
        ),
      ],
      [{ local: "z", imported: "zeta", specifier: "./a" }],
    );
    const forward = buildDeclIndex([a, b]);
    const reverse = buildDeclIndex([
      { ...b, imports: [...(b.imports ?? [])].reverse() },
      { ...a, module: { ...a.module, children: [...a.module.children].reverse() } },
    ]);

    expect(JSON.stringify(serializable(reverse))).toBe(JSON.stringify(serializable(forward)));
    expect(forward.imports.get("app/b.tsx")?.get("z")).toEqual({
      modulePath: "app/a.tsx",
      localName: "zeta",
    });
  });

  test("declarations iterate in canonical key order across paths and names of different byte lengths", () => {
    const declare = (names: readonly string[]) =>
      names.map((name) => variable("const", name, node("NumLit", ["1"])));
    const index = buildDeclIndex([
      moduleFile("app/b.tsx", declare(["zz", "a", "émile"])),
      moduleFile("app/aa.tsx", declare(["y", "xx"])),
      moduleFile("app/café.tsx", declare(["k"])),
      moduleFile("z.tsx", declare(["m"])),
    ]);
    const keys = [...index.decls.keys()].map(canonicalDeclKey);
    expect(keys).toEqual([...keys].sort(canonicalBytewiseCompare));
    expect(keys).toHaveLength(7);
    expect(index.decls.get({ modulePath: "app/b.tsx", localName: "émile" })?.localName).toBe(
      "émile",
    );
    expect(index.decls.has({ modulePath: "app/b.tsx", localName: "y" })).toBe(false);
  });

  test("two modules exporting one name: an import binds the module its specifier names", () => {
    const helperOf = () =>
      node(
        "FuncDecl",
        ["helper"],
        [node("ParamList"), node("Missing"), node("Block"), node("Missing")],
        true,
      );
    const a = moduleFile("app/a.tsx", [helperOf()]);
    const b = moduleFile("app/b.tsx", [helperOf()]);
    const fromA = moduleFile(
      "app/from-a.tsx",
      [],
      [{ local: "helper", imported: "helper", specifier: "./a" }],
    );
    const fromB = moduleFile(
      "app/from-b.tsx",
      [],
      [{ local: "helper", imported: "helper", specifier: "./b" }],
    );
    const both = moduleFile(
      "app/both.tsx",
      [],
      [
        { local: "first", imported: "helper", specifier: "./a" },
        { local: "second", imported: "helper", specifier: "./b" },
      ],
    );
    const index = buildDeclIndex([both, fromB, fromA, b, a]);
    expect(exportedDeclKey(index, "app/a.tsx", "helper")).toEqual({
      modulePath: "app/a.tsx",
      localName: "helper",
    });
    expect(exportedDeclKey(index, "app/b.tsx", "helper")).toEqual({
      modulePath: "app/b.tsx",
      localName: "helper",
    });
    expect(index.imports.get("app/from-a.tsx")?.get("helper")).toEqual({
      modulePath: "app/a.tsx",
      localName: "helper",
    });
    expect(index.imports.get("app/from-b.tsx")?.get("helper")).toEqual({
      modulePath: "app/b.tsx",
      localName: "helper",
    });
    expect(index.imports.get("app/both.tsx")?.get("first")).toEqual({
      modulePath: "app/a.tsx",
      localName: "helper",
    });
    expect(index.imports.get("app/both.tsx")?.get("second")).toEqual({
      modulePath: "app/b.tsx",
      localName: "helper",
    });
    expect(index.decls.get({ modulePath: "app/a.tsx", localName: "helper" })?.runtimeIdentity).toBe(
      "app/a.tsx#helper",
    );
    expect(index.decls.get({ modulePath: "app/b.tsx", localName: "helper" })?.runtimeIdentity).toBe(
      "app/b.tsx#helper",
    );
  });

  test("duplicate module paths refuse deterministically", () => {
    const first = moduleFile("app/main.tsx", [variable("const", "one", node("NumLit", ["1"]))]);
    const second = moduleFile("app/main.tsx", [variable("const", "two", node("NumLit", ["2"]))]);

    expect(() => buildDeclIndex([second, first])).toThrow(
      "duplicate declaration-index module path: app/main.tsx",
    );
  });

  test("export const [a, b] explodes into the decl index and the module's exports", () => {
    const decl = patternVar(
      "const",
      ["a", "b"],
      node("ArrayLit", [], [node("NumLit", ["1"]), node("NumLit", ["2"])]),
      true,
    );
    const index = buildDeclIndex([moduleFile("lib/vals.tsx", [decl])]);
    expect(declarationLocalNames(decl)).toEqual(["a", "b"]);
    expect([...index.locals.get("lib/vals.tsx")!.keys()]).toEqual(["a", "b"]);
    expect(exportedDeclKey(index, "lib/vals.tsx", "a")).toEqual({
      modulePath: "lib/vals.tsx",
      localName: "a",
    });
    expect(exportedDeclKey(index, "lib/vals.tsx", "b")).toEqual({
      modulePath: "lib/vals.tsx",
      localName: "b",
    });
    expect(index.decls.size).toBe(2);
  });

  test("import { a } from an exported array pattern resolves", () => {
    const lib = moduleFile("lib/vals.tsx", [
      patternVar(
        "const",
        ["a", "b"],
        node("ArrayLit", [], [node("NumLit", ["1"]), node("NumLit", ["2"])]),
        true,
      ),
    ]);
    const main = moduleFile(
      "app/main.tsx",
      [variable("const", "c", node("NumLit", ["0"]))],
      [{ local: "a", imported: "a", specifier: "../lib/vals" }],
    );
    const index = buildDeclIndex([lib, main]);
    expect(index.imports.get("app/main.tsx")?.get("a")).toEqual({
      modulePath: "lib/vals.tsx",
      localName: "a",
    });
  });

  test("two modules exporting the same destructured name each keep their own declaration", () => {
    const left = moduleFile("app/a.tsx", [
      patternVar("const", ["x"], node("ArrayLit", [], [node("NumLit", ["1"])]), true),
    ]);
    const right = moduleFile("app/b.tsx", [
      patternVar("const", ["x"], node("ArrayLit", [], [node("NumLit", ["2"])]), true),
    ]);
    const index = buildDeclIndex([left, right]);
    expect(exportedDeclKey(index, "app/a.tsx", "x")).toEqual({
      modulePath: "app/a.tsx",
      localName: "x",
    });
    expect(exportedDeclKey(index, "app/b.tsx", "x")).toEqual({
      modulePath: "app/b.tsx",
      localName: "x",
    });
  });

  test("a destructured name collides with a later Ident of the same name", () => {
    const file = moduleFile("app/main.tsx", [
      patternVar("const", ["a"], node("ArrayLit", [], [node("NumLit", ["1"])])),
      variable("const", "a", node("NumLit", ["2"])),
    ]);
    expect(() => buildDeclIndex([file])).toThrow("duplicate top-level declaration app/main.tsx#a");
  });

  test("InlineServerFunction is not an authored DeclIndex binding", () => {
    const inline = node(
      "InlineServerFunction",
      [],
      [node("ParamList"), typeAnnFrom("Promise<string>", node), node("Block"), node("Missing")],
    );
    expect(declarationLocalNames(inline)).toEqual([]);
    expect(declarationLocalName(inline)).toBeUndefined();
    const owner = node(
      "RouterServerQueryDecl",
      ["todos"],
      [
        node(
          "Call",
          [],
          [node("Ident", ["query"]), node("Missing"), inline, node("StrLit", ["todos"])],
        ),
        node("Missing"),
      ],
    );
    const index = buildDeclIndex([moduleFile("app/main.tsx", [owner])]);
    expect([...index.locals.get("app/main.tsx")!.keys()]).toEqual(["todos"]);
    expect(index.decls.size).toBe(1);
  });
});

describe("class declarations", () => {
  const method = (key: string): DeclNode =>
    node(
      "ClassMethod",
      [key, "method"],
      [
        node(
          "FunctionExpr",
          ["ordinary"],
          [node("ParamList"), node("Missing"), node("Block"), node("Missing")],
        ),
      ],
    );
  const field = (key: string): DeclNode =>
    node("ClassField", [key], [node("Missing"), node("NumLit", ["0"])]);
  const counter = node(
    "ClassDecl",
    ["Counter"],
    [
      node("Missing"),
      node("Missing"),
      node("Missing"),
      node("Missing"),
      field("value"),
      method("increment"),
    ],
    true,
  );

  test("a class names its declaration and is exportable; its member keys bind nothing", () => {
    expect(declarationLocalNames(counter)).toEqual(["Counter"]);
    expect(isExportableDeclaration(counter)).toBe(true);
    expect(declarationNameAtomV1(counter)).toBe(0);
    expect(withDeclarationNameV1(counter, "Tally")).toEqual(["Tally"]);

    const index = buildDeclIndex([moduleFile("app/counter.ts", [counter])]);
    expect([...index.locals.get("app/counter.ts")!.keys()]).toEqual(["Counter"]);
    expect(index.decls.get({ modulePath: "app/counter.ts", localName: "Counter" })).toMatchObject({
      declKind: "ClassDecl",
      exported: true,
      bindingKind: null,
      initializerClass: "other",
      runtimeIdentity: "app/counter.ts#Counter",
    });
    expect(exportedDeclKey(index, "app/counter.ts", "Counter")).toEqual({
      modulePath: "app/counter.ts",
      localName: "Counter",
    });
  });

  test("a class collides with a same-named top-level declaration", () => {
    const value = variable("const", "Counter", node("NumLit", ["1"]));
    expect(() => moduleDeclRecords("app/counter.ts", node("Module", [], [counter, value]))).toThrow(
      "duplicate top-level declaration app/counter.ts#Counter",
    );
  });
});

describe("moduleDeclRecords (per-module part of the index)", () => {
  const funcSlots = [node("ParamList"), node("Missing"), node("Block"), node("Missing")];
  const helper = node("FuncDecl", ["helper"], funcSlots, true);
  const factor = variable("const", "factor", node("NumLit", ["2"]));

  test("assembles once for equal module parts and invalidates imports and declaration nodes", () => {
    const a = moduleFile("app/a.ts", [helper]);
    const b = moduleFile("app/b.ts", [helper]);
    const consumer = moduleFile(
      "app/main.ts",
      [],
      [{ local: "read", imported: "helper", specifier: "./a" }],
    );
    const first = buildDeclIndex([a, b, consumer]);
    expect(
      buildDeclIndex(
        [consumer, b, a].map((file) => ({ ...file, imports: [...(file.imports ?? [])] })),
      ),
    ).toBe(first);
    const redirected = {
      ...consumer,
      imports: [{ local: "read", imported: "helper", specifier: "./b" }],
    };
    const next = buildDeclIndex([a, b, redirected]);
    expect(next).not.toBe(first);
    expect(next.imports.get(consumer.path)?.get("read")).toEqual({
      modulePath: b.path,
      localName: "helper",
    });
    const detachedHelper = { ...helper };
    const detached = { ...a, module: { ...a.module, children: [detachedHelper] } };
    expect(
      buildDeclIndex([detached, b, redirected]).decls.get({
        modulePath: a.path,
        localName: "helper",
      })?.declaration,
    ).toBe(detachedHelper);
    expect(() =>
      buildDeclIndex([
        a,
        b,
        { ...consumer, imports: [{ local: "read", imported: "missing", specifier: "./a" }] },
      ]),
    ).toThrow("unresolved declaration-index import");
  });

  test("a bounded index reads the whole index's parts and binds as the resolved: false vector did", () => {
    const a = moduleFile("app/a.ts", [helper]);
    const outside = moduleFile("app/outside.ts", [
      variable("const", "factor", node("NumLit", ["2"]), true),
    ]);
    const consumer = moduleFile(
      "app/main.ts",
      [],
      [
        { local: "read", imported: "helper", specifier: "./a" },
        { local: "missing", imported: "absent", specifier: "./a" },
        { local: "far", imported: "factor", specifier: "./outside" },
      ],
    );
    const whole = {
      ...consumer,
      imports: consumer.imports!.slice(0, 1).concat(consumer.imports![2]!),
    };
    buildDeclIndex([a, outside, whole]);
    const part = declIndexModulePart(whole);
    // The subset without `outside`: the whole index refuses it, the bounded one leaves `far` unbound.
    expect(() => buildDeclIndex([a, whole])).toThrow("unresolved declaration-index import");
    const bounded = buildBoundedDeclIndex([a, whole]);
    expect(declIndexModulePart(whole)).toBe(part);
    // Cold: the index callers built before, each unbindable import marked `resolved: false`.
    const marked = (file: DeclModule, unbound: readonly string[]) => ({
      ...file,
      module: { ...file.module },
      imports: file.imports!.map((binding) =>
        unbound.includes(binding.local) ? { ...binding, resolved: false } : binding,
      ),
    });
    const coldA = { ...a, module: { ...a.module } };
    expect(serializable(bounded)).toEqual(
      serializable(buildDeclIndex([coldA, marked(whole, ["far"])])),
    );
    // A missing export of a module in the set is left unbound too.
    expect(serializable(buildBoundedDeclIndex([a, consumer]))).toEqual(
      serializable(buildDeclIndex([coldA, marked(consumer, ["missing", "far"])])),
    );
    // A kept bounded index never answers the whole one.
    expect(() => buildDeclIndex([a, whole])).toThrow("unresolved declaration-index import");
  });

  test("what a caller marks unresolved shares the part and keys the assembled index", () => {
    const a = moduleFile("app/a.ts", [helper]);
    const consumer = moduleFile(
      "app/main.ts",
      [],
      [{ local: "read", imported: "helper", specifier: "./a" }],
    );
    const marked = {
      ...consumer,
      imports: consumer.imports!.map((binding) => ({ ...binding, resolved: false })),
    };
    const bound = buildDeclIndex([a, consumer]);
    const part = declIndexModulePart(consumer);
    const skipped = buildDeclIndex([a, marked]);
    expect(declIndexModulePart(marked)).toBe(part);
    expect(bound.imports.get("app/main.ts")!.has("read")).toBe(true);
    expect(skipped.imports.get("app/main.ts")!.has("read")).toBe(false);
    // Each marking keeps its own assembled index, equal to a cold one.
    expect(buildDeclIndex([a, marked])).toBe(skipped);
    expect(buildDeclIndex([a, consumer])).not.toBe(skipped);
    const cold = (file: DeclModule) => ({ ...file, module: { ...file.module } });
    expect(serializable(buildDeclIndex([a, consumer]))).toEqual(
      serializable(buildDeclIndex([cold(a), cold(consumer)])),
    );
    expect(serializable(skipped)).toEqual(serializable(buildDeclIndex([cold(a), cold(marked)])));
  });

  test("a new version of a module supersedes the old one's assembled index; other module sets stay", () => {
    const a = moduleFile("app/a.ts", [helper]);
    const b1 = moduleFile("app/b.ts", [factor]);
    const b2 = moduleFile("app/b.ts", [factor, variable("const", "extra", node("NumLit", ["3"]))]);
    const c = moduleFile("app/c.ts", [factor]);
    const old = buildDeclIndex([a, b1, c]);
    const subset = buildDeclIndex([a, c]);
    const current = buildDeclIndex([a, b2, c]);
    // `b1` stays alive here, yet no longer reaches its assembled index: a request rebuilds it.
    const rebuilt = buildDeclIndex([a, b1, c]);
    expect(rebuilt).not.toBe(old);
    expect(serializable(rebuilt)).toEqual(serializable(old));
    expect(buildDeclIndex([a, b1, c])).toBe(rebuilt);
    expect(buildDeclIndex([a, b2, c])).not.toBe(current);
    // A module set without `b` keeps its own branch.
    expect(buildDeclIndex([a, c])).toBe(subset);
  });

  test("gives the index's records, keys and locals rows, computed once per module node", () => {
    const main = moduleFile("app/a.tsx", [helper, factor]);
    const declared = moduleDeclRecords(main.path, main.module);
    expect(declared.records.map((record) => record.localName)).toEqual(["factor", "helper"]);
    expect([...declared.locals.keys()]).toEqual(["factor", "helper"]);
    expect(declared.byName.get("helper")).toMatchObject({
      exported: true,
      declKind: "FuncDecl",
      sourceOrder: 0,
      runtimeIdentity: "app/a.tsx#helper",
    });
    expect(moduleDeclRecords(main.path, main.module)).toBe(declared);

    // `buildDeclIndex` reads the same cached records, so cold and warm indexes share one answer.
    const index = buildDeclIndex([main]);
    expect(index.decls.get({ modulePath: "app/a.tsx", localName: "factor" })).toBe(
      declared.byName.get("factor"),
    );
    expect(index.locals.get("app/a.tsx")).toBe(declared.locals);
    expect(exportedDeclKey(index, "app/a.tsx", "helper")).toBe(declared.byName.get("helper")!.key);
  });

  test("keys records by path: the same node at another path is computed again", () => {
    const module = node("Module", [], [factor]);
    const first = moduleDeclRecords("app/a.tsx", module);
    const moved = moduleDeclRecords("app/b.tsx", module);
    expect(moved).not.toBe(first);
    expect(moved.byName.get("factor")).toMatchObject({
      ownerPath: "app/b.tsx",
      runtimeIdentity: "app/b.tsx#factor",
    });
  });

  test("refuses a duplicate top-level name as the index does", () => {
    const module = node("Module", [], [factor, variable("let", "factor", node("NumLit", ["3"]))]);
    expect(() => moduleDeclRecords("app/a.tsx", module)).toThrow(
      "duplicate top-level declaration app/a.tsx#factor",
    );
    expect(() => buildDeclIndex([{ path: "app/a.tsx", module }])).toThrow(
      "duplicate top-level declaration app/a.tsx#factor",
    );
  });
});

describe("FuncDecl markers, FunctionExpr, SwitchStmt, and OptionalChain indexing", () => {
  const funcSlots = [node("ParamList"), node("Missing"), node("Block"), node("Missing")];

  test("FuncDecl async/async-generator markers do not change indexed local name or export identity", () => {
    const ordinary = node("FuncDecl", ["helper"], funcSlots, true);
    const asyncFn = node("FuncDecl", ["helper", "async"], funcSlots, true);
    const asyncGen = node("FuncDecl", ["helper", "async-generator"], funcSlots, true);

    expect(declarationLocalNames(ordinary)).toEqual(["helper"]);
    expect(declarationLocalNames(asyncFn)).toEqual(["helper"]);
    expect(declarationLocalNames(asyncGen)).toEqual(["helper"]);

    const identity = (decl: DeclNode) =>
      serializable(buildDeclIndex([moduleFile("app/a.tsx", [decl])]));
    const expected = {
      decls: [
        [
          { modulePath: "app/a.tsx", localName: "helper" },
          {
            declKind: "FuncDecl",
            exported: true,
            bindingKind: null,
            initializerClass: "other",
            runtimeIdentity: "app/a.tsx#helper",
          },
        ],
      ],
      locals: [["app/a.tsx", [["helper", { modulePath: "app/a.tsx", localName: "helper" }]]]],
      imports: [["app/a.tsx", []]],
      exports: [["app/a.tsx", [["helper", { modulePath: "app/a.tsx", localName: "helper" }]]]],
    };
    expect(identity(ordinary)).toEqual(expected);
    expect(identity(asyncFn)).toEqual(expected);
    expect(identity(asyncGen)).toEqual(expected);

    const index = buildDeclIndex([moduleFile("app/a.tsx", [asyncGen])]);
    expect(index.locals.get("app/a.tsx")?.get("helper")).toEqual({
      modulePath: "app/a.tsx",
      localName: "helper",
    });
    expect(exportedDeclKey(index, "app/a.tsx", "helper")).toEqual({
      modulePath: "app/a.tsx",
      localName: "helper",
    });
    expect([...index.locals.get("app/a.tsx")!.keys()]).toEqual(["helper"]);
    expect([...index.moduleExports.get("app/a.tsx")!.keys()]).toEqual(["helper"]);
  });

  test("FunctionExpr optional self-name in a VarDecl initializer is not a module local or export", () => {
    const named = node("FunctionExpr", ["ordinary", "self"], funcSlots);
    const anonymous = node("FunctionExpr", ["async-generator"], funcSlots);
    expect(declarationLocalNames(named)).toEqual([]);
    expect(declarationLocalNames(anonymous)).toEqual([]);
    expect(declarationLocalName(named)).toBeUndefined();

    const factory = variable("const", "factory", named, true);
    const index = buildDeclIndex([moduleFile("app/main.tsx", [factory])]);
    expect(index.decls.size).toBe(1);
    expect([...index.locals.get("app/main.tsx")!.keys()]).toEqual(["factory"]);
    expect(index.locals.get("app/main.tsx")?.get("factory")).toEqual({
      modulePath: "app/main.tsx",
      localName: "factory",
    });
    expect(index.locals.get("app/main.tsx")?.get("self")).toBeUndefined();
    expect(index.locals.get("app/main.tsx")?.get("ordinary")).toBeUndefined();
    expect(exportedDeclKey(index, "app/main.tsx", "factory")).toEqual({
      modulePath: "app/main.tsx",
      localName: "factory",
    });
    expect(exportedDeclKey(index, "app/main.tsx", "self")).toBeUndefined();
    expect([...index.moduleExports.get("app/main.tsx")!.keys()]).toEqual(["factory"]);
  });

  test("SwitchStmt clause-local VarDecl and FuncDecl names are not module declarations", () => {
    const disc = variable("const", "disc", node("NumLit", ["0"]));
    const inner = variable("const", "inner", node("NumLit", ["1"]));
    const helper = node("FuncDecl", ["helper"], funcSlots, true);
    const stmt = node(
      "SwitchStmt",
      [],
      [
        node("Ident", ["disc"]),
        node("Case", [], [node("NumLit", ["1"]), inner]),
        node("Default", [], [helper]),
      ],
    );
    expect(declarationLocalNames(stmt)).toEqual([]);

    const topInner = variable("const", "inner", node("NumLit", ["2"]));
    let index!: DeclIndex;
    expect(() => {
      index = buildDeclIndex([moduleFile("app/main.tsx", [disc, stmt, topInner])]);
    }).not.toThrow();
    expect(index.decls.size).toBe(2);
    expect([...index.locals.get("app/main.tsx")!.keys()]).toEqual(["disc", "inner"]);
    expect(index.locals.get("app/main.tsx")?.get("disc")).toEqual({
      modulePath: "app/main.tsx",
      localName: "disc",
    });
    expect(index.locals.get("app/main.tsx")?.get("inner")).toEqual({
      modulePath: "app/main.tsx",
      localName: "inner",
    });
    expect(index.locals.get("app/main.tsx")?.get("helper")).toBeUndefined();
    expect(exportedDeclKey(index, "app/main.tsx", "helper")).toBeUndefined();
    expect([...index.moduleExports.get("app/main.tsx")!]).toEqual([]);
  });

  test("OptionalChain and Chain* atoms never create declaration names", () => {
    const member = node("ChainMember", ["optional", "prop"]);
    const indexSeg = node("ChainIndex", ["continuous"], [node("Ident", ["key"])]);
    const call = node("ChainCall", ["optional"], [node("Missing"), node("Ident", ["arg"])]);
    const chain = node("OptionalChain", [], [node("Ident", ["obj"]), member, indexSeg, call]);
    expect(declarationLocalNames(chain)).toEqual([]);
    expect(declarationLocalNames(member)).toEqual([]);
    expect(declarationLocalNames(indexSeg)).toEqual([]);
    expect(declarationLocalNames(call)).toEqual([]);

    const value = variable("const", "value", chain);
    const index = buildDeclIndex([
      moduleFile("app/main.tsx", [value, node("ExprStmt", [], [chain])]),
    ]);
    expect(index.decls.size).toBe(1);
    expect([...index.locals.get("app/main.tsx")!.keys()]).toEqual(["value"]);
    expect(index.locals.get("app/main.tsx")?.get("value")).toEqual({
      modulePath: "app/main.tsx",
      localName: "value",
    });
    expect(index.locals.get("app/main.tsx")?.get("prop")).toBeUndefined();
    expect(index.locals.get("app/main.tsx")?.get("optional")).toBeUndefined();
    expect(index.locals.get("app/main.tsx")?.get("continuous")).toBeUndefined();
    expect(index.locals.get("app/main.tsx")?.get("obj")).toBeUndefined();
    expect(index.locals.get("app/main.tsx")?.get("key")).toBeUndefined();
    expect(index.locals.get("app/main.tsx")?.get("arg")).toBeUndefined();
    expect([...index.moduleExports.get("app/main.tsx")!]).toEqual([]);
  });
});

describe("solidPrimitiveImportFacts", () => {
  test("records every named primitive alias and namespace local, not foreign lookalikes", () => {
    const facts = solidPrimitiveImportFacts([
      { local: "solidMemo", imported: "createMemo", specifier: "solid-js" },
      { local: "makeSignal", imported: "createSignal", specifier: "solid-js" },
      { local: "optimistic", imported: "createOptimistic", specifier: "solid-js" },
      { local: "watchEffect", imported: "createEffect", specifier: "solid-js" },
      { local: "Solid", imported: "*", specifier: "solid-js" },
      { local: "foreignMemo", imported: "createMemo", specifier: "foreign-memos" },
    ]);
    expect(facts).toBeDefined();
    expect([...facts!.namespaceLocals]).toEqual(["Solid"]);
    expect([...facts!.exportOfLocal]).toEqual([
      ["solidMemo", "createMemo"],
      ["makeSignal", "createSignal"],
      ["optimistic", "createOptimistic"],
      ["watchEffect", "createEffect"],
    ]);
    expect(facts!.exportOfLocal.get("foreignMemo")).toBeUndefined();
  });

  test("a namespace-only solid-js import still yields facts", () => {
    const facts = solidPrimitiveImportFacts([
      { local: "Solid", imported: "*", specifier: "solid-js" },
    ]);
    expect(facts).toBeDefined();
    expect([...facts!.namespaceLocals]).toEqual(["Solid"]);
    expect(facts!.exportOfLocal.size).toBe(0);
  });
});

describe("bindingNames", () => {
  test("Ident returns its atom; Missing returns nothing", () => {
    expect(bindingNames(node("Ident", ["title"]))).toEqual(["title"]);
    expect(bindingNames(node("Missing"))).toEqual([]);
  });

  test("ArrayPattern walks nested targets and skips holes", () => {
    expect(
      bindingNames(
        node(
          "ArrayPattern",
          [],
          [node("Ident", ["a"]), node("Missing"), node("ArrayPattern", [], [node("Ident", ["b"])])],
        ),
      ),
    ).toEqual(["a", "b"]);
  });

  test("ObjectPattern, PatternProp, and RestElement recurse so destructuring shares this walk", () => {
    expect(
      bindingNames(
        node(
          "ObjectPattern",
          [],
          [
            node("PatternProp", ["x"], [node("Ident", ["x"]), node("Missing")]),
            node("RestElement", [], [node("Ident", ["rest"])]),
          ],
        ),
      ),
    ).toEqual(["x", "rest"]);
  });

  test("nested and defaulted object/array shapes name only the bound Idents", () => {
    expect(
      bindingNames(
        node(
          "ObjectPattern",
          [],
          [
            node(
              "PatternProp",
              ["a"],
              [
                node(
                  "ObjectPattern",
                  [],
                  [
                    node(
                      "PatternProp",
                      ["b"],
                      [
                        node(
                          "ArrayPattern",
                          [],
                          [
                            node(
                              "PatternDefault",
                              [],
                              [node("Ident", ["c"]), node("NumLit", ["1"])],
                            ),
                            node("RestElement", [], [node("Ident", ["d"])]),
                          ],
                        ),
                        node("Ident", ["fallback"]),
                      ],
                    ),
                  ],
                ),
                node("Ident", ["unusedDefault"]),
              ],
            ),
          ],
        ),
      ),
    ).toEqual(["c", "d"]);
  });

  test("an unknown kind is loud — it must not look unbound", () => {
    expect(() => bindingNames(node("NumLit", ["1"]))).toThrow(
      "bindingNames: unknown binding-target kind NumLit",
    );
  });
});
