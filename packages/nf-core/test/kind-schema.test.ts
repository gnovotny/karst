import { describe, expect, test } from "vitest";
import {
  AUTHORED_NF_CHILD_ROLES,
  AUTHORED_NF_CHILD_ROLES_BY_KIND,
  AUTHORED_NORM_KINDS,
} from "@karst/atlas";
import {
  EXPR_KINDS,
  KINDS,
  STMT_KINDS,
  TYPE_KINDS,
  validateNode,
  type NormKind,
} from "../src/index";
import {
  CHILD_ROLES,
  KIND_CLASSES,
  KIND_SCHEMA,
  allowedKinds,
  d1Violations,
  s03ExitViolations,
} from "../src/schema/index";
import { n, tree } from "./helpers";
import { typeAnnFrom } from "./type-text";

// The kind schema's declarations themselves (docs/specs/nf-ir.md#node-model).

const TYPE_EDGE_KINDS: ReadonlySet<NormKind> = new Set([
  "TypeAnn",
  "TypeArgs",
  "TypeParams",
  "InterfaceMembers",
  "InterfaceHeritageList",
  ...TYPE_KINDS,
]);

describe("kind schema declarations", () => {
  test("declares every kind once, in kind order", () => {
    expect(Object.keys(KIND_SCHEMA)).toEqual([...KINDS]);
    expect(KINDS).toHaveLength(154);
  });

  test("every kind satisfies the encoding rules, so the whole-schema check is empty", () => {
    expect(KINDS.flatMap((kind) => d1Violations(kind).map((v) => `${kind}: ${v}`))).toEqual([]);
    expect(s03ExitViolations()).toEqual([]);
  });

  test("statement and expression classes equal today's kind classification", () => {
    const plain = (name: keyof typeof KIND_CLASSES) =>
      KIND_CLASSES[name]
        .filter((e) => e.variant === undefined && e.context === undefined)
        .map((e) => e.kind);
    expect(new Set(plain("Stmt"))).toEqual(STMT_KINDS);
    expect(new Set(plain("Expr"))).toEqual(new Set([...EXPR_KINDS].filter((k) => k !== "Spread")));
  });

  test("type edges are exactly the fields of value-space kinds that hold type-space kinds", () => {
    for (const kind of KINDS) {
      // Below the edge every field of a type kind is type space.
      if (TYPE_KINDS.has(kind)) continue;
      for (const field of KIND_SCHEMA[kind].childFields) {
        const allowed = [...allowedKinds(field.allow)];
        const typeSpace = allowed.every((k) => TYPE_EDGE_KINDS.has(k));
        expect(field.typeEdge === true, `${kind}.${field.name}`).toBe(typeSpace);
      }
    }
  });

  test("atlas's roster vocabulary is the schema's: tag orders and every declared role", () => {
    expect(AUTHORED_NORM_KINDS).toEqual(KINDS);
    expect(AUTHORED_NF_CHILD_ROLES).toEqual(CHILD_ROLES);
    const refused: string[] = [];
    for (const kind of KINDS) {
      const allowed = new Set<string>(AUTHORED_NF_CHILD_ROLES_BY_KIND[kind]);
      for (const field of KIND_SCHEMA[kind].childFields) {
        for (const role of [field.role, ...Object.values(field.roleByKind ?? {})]) {
          if (!allowed.has(role)) refused.push(`${kind}.${field.name}: ${role}`);
        }
      }
    }
    expect(refused).toEqual([]);
  });
});

describe("consistency and placement rules", () => {
  type Proto = ReturnType<typeof n>;
  const m = (): Proto => n("Missing");
  const block = (...statements: Proto[]): Proto => n("Block", [], statements);
  const fn = (params: Proto[], ...body: Proto[]): Proto =>
    n("FuncDecl", ["f"], [n("ParamList", [], params), m(), block(...body), m()]);
  const module = (...statements: Proto[]) => tree(n("Module", [], statements));
  const ok = (node: ReturnType<typeof tree>) => expect(() => validateNode(node)).not.toThrow();
  const refused = (node: ReturnType<typeof tree>) =>
    expect(() => validateNode(node)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);

  test("a switch has at most one Default, and clauses sit only in a SwitchStmt", () => {
    const sw = (...clauses: Proto[]) =>
      module(fn([], n("SwitchStmt", [], [n("Ident", ["x"]), ...clauses])));
    ok(sw(n("Case", [], [n("NumLit", ["1"]), n("Break")]), n("Default", [], [n("Break")])));
    refused(sw(n("Default"), n("Default")));
    refused(module(fn([], n("Default"))));
  });

  test("an optional parameter takes no default; a rest parameter neither default nor optional", () => {
    const rest = n("RestElement", [], [n("Ident", ["r"])]);
    const pattern = n("ObjectPattern", [], [n("PatternProp", ["a"], [n("Ident", ["a"]), m()])]);
    ok(module(fn([n("Param", ["a", "optional"], [m(), m()])])));
    refused(module(fn([n("Param", ["a", "optional"], [m(), n("NumLit", ["1"])])])));
    ok(module(fn([n("PatternParam", [], [m(), rest, m()])])));
    refused(module(fn([n("PatternParam", [], [m(), rest, n("ArrayLit")])])));
    refused(module(fn([n("PatternParam", ["optional"], [m(), rest, m()])])));
    ok(module(fn([n("PatternParam", ["optional"], [typeAnnFrom("X", n), pattern, m()])])));
    refused(module(fn([n("PatternParam", ["optional"], [m(), pattern, n("ObjectLit")])])));
  });

  test("a `this` parameter is first and bare, on a function with a call receiver", () => {
    const self = (atoms: string[] = [], value: Proto = m()) =>
      n("Param", ["this", ...atoms], [typeAnnFrom("HTMLElement", n), value]);
    const event = n("Param", ["event"], [m(), m()]);
    const refusedWith = (node: ReturnType<typeof tree>, detail: RegExp) =>
      expect(() => validateNode(node)).toThrowError(detail);
    ok(module(fn([self(), event])));
    refusedWith(
      module(fn([event, self()])),
      /KST_MALFORMED_WIRE_INPUT.*must be the first parameter/,
    );
    refusedWith(
      module(fn([self(["optional"])])),
      /KST_MALFORMED_WIRE_INPUT.*takes only a type annotation/,
    );
    refusedWith(
      module(fn([self([], n("NumLit", ["1"]))])),
      /KST_MALFORMED_WIRE_INPUT.*takes only a type annotation/,
    );
    const value = (callable: Proto) => module(n("ExprStmt", [], [callable]));
    const fnChildren = [n("ParamList", [], [self()]), m(), block(), m()];
    ok(value(n("FunctionExpr", ["ordinary"], fnChildren)));
    refusedWith(
      value(n("Arrow", [], fnChildren)),
      /KST_MALFORMED_WIRE_INPUT.*Arrow has no `this` parameter/,
    );
    refusedWith(
      module(n("FuncDecl", ["f", "server"], fnChildren)),
      /KST_MALFORMED_WIRE_INPUT.*FuncDecl has no `this` parameter/,
    );
  });

  test("an array-pattern default requires its default", () => {
    const param = (element: Proto) =>
      module(fn([n("PatternParam", [], [m(), n("ArrayPattern", [], [element]), m()])]));
    ok(param(n("PatternDefault", [], [n("Ident", ["a"]), n("NumLit", ["1"])])));
    refused(param(n("PatternDefault", [], [n("Ident", ["a"]), m()])));
    refused(param(n("PatternDefault", [], [n("Ident", ["a"])])));
  });

  test("a for initializer's VarDeclList holds one or more declarators of one let or const kind", () => {
    const decl = (kind: string, name: string, marker: string[] = []) =>
      n("VarDecl", [kind, ...marker], [n("Ident", [name]), m(), n("NumLit", ["0"])]);
    const loop = (...declarations: Proto[]) =>
      module(fn([], n("For", [], [n("VarDeclList", [], declarations), m(), m(), block()])));
    ok(loop(decl("let", "i"), decl("let", "j")));
    ok(loop(decl("const", "i")));
    refused(loop(decl("let", "i"), decl("const", "j")));
    refused(loop(decl("const", "i", ["server-export"])));
    refused(loop());
    refused(module(fn([], n("For", [], [decl("let", "i"), m(), m(), block()]))));
  });

  test("CollectionDecl stands only as a top-level const initializer or expression statement", () => {
    const collection = () =>
      n("CollectionDecl", [], [n("StrLit", ["todos"]), n("ObjectLit"), n("Missing")]);
    const declare = (kind: string) =>
      n("VarDecl", [kind], [n("Ident", ["todos"]), m(), collection()]);
    // The marker callee prints from an authored import node.
    const marker = () =>
      n("ImportDecl", ["package", "karst/db", "value", "collection", "collection"]);
    const withMarker = (...statements: Proto[]) => module(marker(), ...statements);
    ok(withMarker(declare("const")));
    ok(withMarker(n("ExprStmt", [], [collection()])));
    refused(module(declare("const")));
    refused(withMarker(declare("let")));
    refused(withMarker(fn([], declare("const"))));
    refused(withMarker(fn([], n("ExprStmt", [], [collection()]))));
    refused(withMarker(n("ExprStmt", [], [n("Call", [], [n("Ident", ["f"]), m(), collection()])])));
  });

  test("an element's attribute names are unique", () => {
    const element = (...attributes: Proto[]) =>
      module(
        n(
          "VarDecl",
          ["const"],
          [
            n("Ident", ["view"]),
            m(),
            n("Element", ["div"], [n("AttrList", [], attributes), m(), m()]),
          ],
        ),
      );
    const attr = (name: string) => n("Attr", [name], [n("StrLit", ["v"])]);
    ok(element(attr("id"), attr("title")));
    refused(element(attr("id"), attr("id")));
  });

  test("imports: a re-export binds no local; namespace members are sorted and never re-exported", () => {
    ok(module(n("ImportDecl", ["project", "src/m.ts", "value", "a", "a"], [], true)));
    refused(module(n("ImportDecl", ["project", "src/m.ts", "value", "a", "b"], [], true)));
    ok(module(n("NamespaceImportDecl", ["package", "m", "value", "ns", "a", "b"])));
    refused(module(n("NamespaceImportDecl", ["package", "m", "value", "ns", "b", "a"])));
    refused(module(n("NamespaceImportDecl", ["package", "m", "value", "ns"], [], true)));
  });

  test("importTarget: each kind's target grammar and admissible target kinds", () => {
    const importDecl = (kind: string, target: string, exported?: true) =>
      module(n("ImportDecl", [kind, target, "value", "a", "a"], [], exported));
    ok(importDecl("project", "src/m.tsx"));
    ok(importDecl("package", "@solidjs/router"));
    ok(importDecl("unresolved", "src/missing"));
    ok(importDecl("unresolved", "src/missing.ts"));
    refused(importDecl("project", "src/m"));
    refused(importDecl("project", "../m.ts"));
    refused(importDecl("package", "./m"));
    refused(importDecl("package", "/abs"));
    refused(importDecl("package", "a\\b"));
    refused(importDecl("unresolved", "src/../m"));
    refused(importDecl("unresolved", "src//m"));
    refused(importDecl("unresolved", "./m"));
    refused(importDecl("relative", "src/m.ts"));
    // A re-export names a project module (or an unresolved one), never a package.
    ok(importDecl("unresolved", "src/m.ts", true));
    refused(importDecl("package", "solid-js", true));
    // A namespace import names a package.
    ok(module(n("NamespaceImportDecl", ["package", "solid-js", "value", "S"])));
    refused(module(n("NamespaceImportDecl", ["project", "src/m.ts", "value", "S"])));
    // A side-effect import names a project module or CSS file, or an unresolved one.
    ok(module(n("SideEffectImport", ["project", "src/m.ts"])));
    ok(module(n("SideEffectImport", ["project", "src/app.css"])));
    ok(module(n("SideEffectImport", ["unresolved", "src/missing"])));
    refused(module(n("SideEffectImport", ["package", "solid-js"])));
    refused(module(n("SideEffectImport", ["unresolved"])));
    refused(module(n("ImportDecl", ["project", "src/app.css", "value", "a", "a"])));
  });

  test("typeOnlyBindings: `import type` binds only types", () => {
    ok(module(n("ImportDecl", ["package", "m", "type-only", "type", "A", "A", "type", "B", "B"])));
    refused(
      module(n("ImportDecl", ["package", "m", "type-only", "type", "A", "A", "value", "b", "b"])),
    );
    ok(module(n("ImportDecl", ["package", "m", "type", "A", "A", "value", "b", "b"])));
  });

  test("moduleReferences: sorted unique path and lib references", () => {
    const withReferences = (...atoms: string[]) => tree(n("Module", atoms, []));
    ok(withReferences("lib", "dom", "lib", "es2022", "path", "src/globals.d.ts"));
    ok(withReferences("server-module", "path", "types/a.d.ts"));
    refused(withReferences("lib", "es2022", "lib", "dom"));
    refused(withReferences("lib", "dom", "lib", "dom"));
    refused(withReferences("path", "a.d.ts", "lib", "dom"));
    refused(withReferences("lib", "DOM"));
    refused(withReferences("path", "../a.d.ts"));
    refused(withReferences("path", "a\\b.d.ts"));
  });

  test('the module "use server" atom agrees with its exports', () => {
    const serverModule = (...statements: Proto[]) =>
      tree(n("Module", ["server-module"], statements));
    const varDecl = (atoms: string[], exported?: true) =>
      n("VarDecl", atoms, [n("Ident", ["v"]), m(), n("NumLit", ["1"])], exported);
    const funcDecl = (atoms: string[], exported?: true) =>
      n("FuncDecl", ["f", ...atoms], [n("ParamList"), m(), block(), m()], exported);
    const message = (node: ReturnType<typeof tree>, pattern: RegExp) =>
      expect(() => validateNode(node)).toThrowError(pattern);
    ok(serverModule(varDecl(["const", "server-export"], true), funcDecl(["server"], true)));
    // Unexported declarations in a server module stay ordinary.
    ok(serverModule(varDecl(["const"]), funcDecl([])));
    ok(module(funcDecl(["server"], true), varDecl(["const"], true)));
    message(
      module(varDecl(["const", "server-export"], true)),
      /KST_MALFORMED_WIRE_INPUT: a server-module export marker requires the Module server-module directive atom/,
    );
    message(
      serverModule(varDecl(["const"], true)),
      /KST_MALFORMED_WIRE_INPUT: an exported top-level VarDecl in a server module requires the server-module export marker/,
    );
    message(
      serverModule(funcDecl([], true)),
      /KST_MALFORMED_WIRE_INPUT: an exported FuncDecl in a server module requires the server tier marker/,
    );
    message(
      serverModule(funcDecl(["async"], true)),
      /KST_MALFORMED_WIRE_INPUT: an exported FuncDecl in a server module requires the server tier marker/,
    );
    refused(tree(n("Module", ["use server"])));
  });
});
