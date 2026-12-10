import type { NormNode, NormNodeOf } from "@karst/nf-core";
import { ClassDecl } from "@karst/nf-core/nodes";
import { describe, expect, test } from "vitest";

import { parseModuleToProto, SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { NormalizeError, type ProtoNode } from "../src/proto";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

// Class declarations lower to `ClassDecl`; every other class form refuses KST_CLASS_FORM_UNSUPPORTED with its
// reason. `normalizeSource` validates each lowered tree (`validateNode`).

const lower = (source: string): Promise<NormNode> =>
  normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });

const refusal = (source: string): Promise<unknown> =>
  normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
    () => null,
    (caught: unknown) => caught,
  );

/** Kinds and atoms, children recursively; a leaf without atoms is its kind. */
const shape = (node: NormNode): unknown =>
  node.children.length === 0 && node.atoms.length === 0
    ? node.kind
    : {
        kind: node.kind,
        ...(node.atoms.length === 0 ? {} : { atoms: node.atoms }),
        ...(node.children.length === 0 ? {} : { children: node.children.map(shape) }),
      };

const classes = (root: NormNode): readonly NormNodeOf<"ClassDecl">[] =>
  root.children.filter((node): node is NormNodeOf<"ClassDecl"> => ClassDecl.is(node));

/** Each member's kind and atoms. */
const memberHeads = (decl: NormNodeOf<"ClassDecl">): unknown[] =>
  ClassDecl.members(decl).map((member) => [member.kind, ...member.atoms]);

/** The FunctionExpr of a class method or constructor. */
const method = (member: NormNode): NormNode => member.children[0]!;

/** The first node of `kind` in a depth-first walk. */
const find = (node: NormNode, kind: string): NormNode | undefined => {
  if (node.kind === kind) return node;
  for (const child of node.children) {
    const found = find(child, kind);
    if (found !== undefined) return found;
  }
  return undefined;
};

describe("class declarations lower to ClassDecl", () => {
  test("the outcome example lowers with fields, constructor, accessors and super", async () => {
    const root = await lower(`export class HttpError extends Error {
  static readonly kind = "http";
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
  }
  get retryable(): boolean { return this.status >= 500; }
}
export class Counter {
  private value = 0;
  label?: string;
  increment() { this.value++; return this.value; }
}
`);
    const [httpError, counter] = classes(root);
    expect(httpError!.atoms).toEqual(["HttpError"]);
    expect(shape(ClassDecl.heritage(httpError!)!)).toEqual({ kind: "Ident", atoms: ["Error"] });
    expect(ClassDecl.heritageTypeArgList(httpError!)).toBeUndefined();
    expect(ClassDecl.typeParams(httpError!)).toBeUndefined();
    expect(ClassDecl.implementsList(httpError!)).toBeUndefined();
    expect(memberHeads(httpError!)).toEqual([
      ["ClassField", "kind", "static", "readonly"],
      ["ClassField", "status"],
      ["ClassConstructor"],
      ["ClassMethod", "retryable", "get"],
    ]);
    const constructor = method(ClassDecl.member(httpError!, 2));
    expect(constructor.atoms).toEqual(["ordinary"]);
    const superCall = find(constructor, "Call")!;
    expect(shape(superCall)).toEqual({
      kind: "Call",
      children: ["Super", "Missing", { kind: "Ident", atoms: ["message"] }],
    });
    expect(memberHeads(counter!)).toEqual([
      ["ClassField", "value", "private"],
      ["ClassField", "label", "optional"],
      ["ClassMethod", "increment", "method"],
    ]);
    expect(ClassDecl.member(httpError!, 0).children.map(shape)).toEqual([
      "Missing",
      { kind: "StrLit", atoms: ["http"] },
    ]);
  });

  test("an unexported class, type parameters, implements and ns.Base heritage lower", async () => {
    const root = await lower(`import * as ns from "lib";
interface Shape { area(): number }
class Box<T extends object> extends ns.Base implements Shape {
  x!: number;
  public static override readonly id?: string = "box";
  area(): number { return 0; }
}
`);
    const [box] = classes(root);
    expect(box!.atoms).toEqual(["Box"]);
    expect((box as { exported?: true }).exported).toBeUndefined();
    expect(shape(ClassDecl.heritage(box!)!)).toEqual({
      kind: "Member",
      atoms: ["Base"],
      children: [{ kind: "Ident", atoms: ["ns"] }],
    });
    expect(ClassDecl.typeParams(box!)?.kind).toBe("TypeParams");
    expect(ClassDecl.implements(box!)).toHaveLength(1);
    expect(memberHeads(box!)).toEqual([
      ["ClassField", "x", "definite"],
      ["ClassField", "id", "public", "static", "override", "readonly", "optional"],
      ["ClassMethod", "area", "method"],
    ]);
    expect(ClassDecl.member(box!, 0).children[0]!.kind).toBe("TypeAnn");
  });

  test("static, async, generator, getter and setter members keep their atoms and flavors", async () => {
    const root = await lower(`export class Store {
  static count = 0;
  protected static create() { return new Store(); }
  async load(url: string) { return await fetch(url); }
  *ids() { yield 1; }
  async *stream() { yield await Promise.resolve(1); }
  set size(value: number) {}
  get size() { return 1; }
  "quoted key"() {}
  2() {}
}
`);
    const [store] = classes(root);
    expect(memberHeads(store!)).toEqual([
      ["ClassField", "count", "static"],
      ["ClassMethod", "create", "method", "protected", "static"],
      ["ClassMethod", "load", "method"],
      ["ClassMethod", "ids", "method"],
      ["ClassMethod", "stream", "method"],
      ["ClassMethod", "size", "set"],
      ["ClassMethod", "size", "get"],
      ["ClassMethod", "quoted key", "method"],
      ["ClassMethod", "2", "method"],
    ]);
    expect(
      ClassDecl.members(store!)
        .slice(2, 5)
        .map((member) => method(member).atoms[0]),
    ).toEqual(["async", "generator", "async-generator"]);
    expect(find(method(ClassDecl.member(store!, 2)), "Await")).toBeDefined();
  });

  test("heritage type arguments lower to the extends operand's TypeArgs", async () => {
    const root = await lower(`export class Registry extends Map<string, number> {}
class List<T> extends Array<T> {}
`);
    const [registry, list] = classes(root);
    expect(shape(ClassDecl.heritage(registry!)!)).toEqual({ kind: "Ident", atoms: ["Map"] });
    expect(ClassDecl.heritageTypeArgs(registry!).map(shape)).toEqual([
      { kind: "TypeAnn", children: [{ kind: "TypeKeyword", atoms: ["string"] }] },
      { kind: "TypeAnn", children: [{ kind: "TypeKeyword", atoms: ["number"] }] },
    ]);
    expect(ClassDecl.heritageTypeArgCount(list!)).toBe(1);
    expect(ClassDecl.typeParams(list!)?.kind).toBe("TypeParams");
  });

  test("super property reads lower in members, field initializers and arrows", async () => {
    const root = await lower(`class Base { m() { return 1; } }
export class Derived extends Base {
  f = () => super.m();
  constructor() { super(); const g = () => super.m(); }
  m() { return super.m() + super["m"](); }
  static s() { return super.name; }
}
`);
    const derived = classes(root)[1]!;
    const supers: NormNode[] = [];
    const collect = (node: NormNode): void => {
      if (node.kind === "Super") supers.push(node);
      node.children.forEach(collect);
    };
    collect(derived);
    expect(supers).toHaveLength(6);
  });

  test("every lowered class statement keeps its authored span", () => {
    const source = "const a = 1;\nexport class A { x = a; }\nclass B extends A {}\n";
    const statements = parseModuleToProto(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).proto
      .children;
    expect(statements.map((statement) => statement.kind)).toEqual([
      "VarDecl",
      "ClassDecl",
      "ClassDecl",
    ]);
    for (const [index, text] of [
      [1, "export class A { x = a; }"],
      [2, "class B extends A {}"],
    ] as const) {
      expect(statements[index]!.span).toMatchObject({
        start: source.indexOf(text),
        end: source.indexOf(text) + text.length,
      });
    }
  });
});

describe("class source-map spans", () => {
  // A member's function row starts after the member modifiers (accessibility, static, override),
  // at `async`, `*`, `get`/`set`, the key or `constructor`, as an object method's does.
  test("normalization of printed text issues the printer's source-map spans", async () => {
    const root = await lower(`class Base { m() { return 1; } }
export class Counter extends Base {
  private static count = 0;
  public constructor() { super(); }
  static create(): Counter { return new Counter(); }
  protected override async m() { return super.m(); }
  static async *ids() { yield 1; }
  *gen() { yield 2; }
  public static get total() { return Counter.count; }
  private set label(value: string) {}
  "a-b"() { return 3; }
}
`);
    const spans = new Map<string, readonly [number, number]>();
    const text = printModule(root, {
      specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
      onOccurrenceSpans: (printed) => {
        for (const span of printed)
          spans.set(span.occurrencePath, [span.startOffset, span.endOffset]);
      },
    });
    const trimmed = ([start, end]: readonly [number, number]): readonly [number, number] => {
      while (/\s/.test(text[start] ?? "") && start < end) start++;
      while (/\s/.test(text[end - 1] ?? "") && start < end) end--;
      return [start, end];
    };
    const rows: [string, string, string][] = [];
    const visit = (node: ProtoNode, path: string, inClass: boolean): void => {
      const span = node.span;
      if (inClass && span !== undefined) {
        const printed = spans.get(path);
        rows.push([
          `${path} ${node.kind}`,
          text.slice(span.start, span.end),
          printed === undefined ? "<none>" : text.slice(...trimmed(printed)),
        ]);
      }
      node.children.forEach((child, index) =>
        visit(child, `${path}.${index}`, inClass || node.kind === "ClassDecl"),
      );
    };
    visit(parseModuleToProto(text, { catalogRecords: EMPTY_CATALOG_RECORDS }).proto, "root", false);
    expect(rows.length).toBeGreaterThan(20);
    for (const [label, normalized, printed] of rows) expect(normalized, label).toBe(printed);
    expect(rows.map(([, normalized]) => normalized)).toContain(
      "create(): Counter {\n    return new Counter();\n  }",
    );
  });
});

describe("await placement in class members", () => {
  test("await in an async method admits", async () => {
    await expect(
      lower("export class A { async m(p: Promise<number>) { return await p; } }"),
    ).resolves.toBeDefined();
  });

  test.each([
    ["a sync method", "export class A { m(p: Promise<number>) { return await p; } }"],
    ["a field initializer", "export class A { x = await Promise.resolve(1); }"],
    ["a constructor", "export class A { constructor(p: Promise<number>) { await p; } }"],
    ["a getter", "export class A { get x() { return await 1; } }"],
  ])("await in %s refuses KST_UNSUPPORTED_SOURCE_FORM", async (_label, source) => {
    await expect(lower(source)).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
  });
});

describe("class forms outside the admitted declaration refuse KST_CLASS_FORM_UNSUPPORTED", () => {
  test.each([
    ["private-name", "class A { m(o: object) { return #x in o; } #x = 1; }", "#x", "m"],
    ["static-block", "class A { static { init(); } }", "static { init(); }", undefined],
    ["decorator", "@sealed class A {}", "@sealed", undefined],
    ["decorator", "class A { @log m() {} }", "@log", "m"],
    ["decorator", "class A { m(@inject x: number) {} }", "@inject", "m"],
    ["class-expression", "export const A = class {};", "class {}", undefined],
    ["class-expression", "class A { make() { return class {}; } }", "class {}", "make"],
    ["nested-class", "function f() { class Inner {} return Inner; }", "class Inner {}", undefined],
    ["nested-class", "class A { m() { class Inner {} } }", "class Inner {}", "m"],
    ["call-heritage", "class A extends mixin(Base) {}", "mixin(Base)", undefined],
    ["call-heritage", "class A extends mixin(Base).Inner {}", "mixin(Base).Inner", undefined],
    ["computed-key", "class A { [key]() {} }", "[key]", undefined],
    [
      "computed-key",
      "class A { [Symbol.toPrimitive]() { return 1; } }",
      "[Symbol.toPrimitive]",
      undefined,
    ],
    ["computed-key", "class A { static *[Symbol.iterator]() {} }", "[Symbol.iterator]", undefined],
    [
      "computed-key",
      "class A { static [Symbol.hasInstance]() { return true; } }",
      "[Symbol.hasInstance]",
      undefined,
    ],
    [
      "computed-key",
      "const Symbol = { iterator: 1 };\nclass A { *[Symbol.iterator]() {} }",
      "[Symbol.iterator]",
      undefined,
    ],
    [
      "parameter-property",
      "class A { constructor(private x: number) {} }",
      "private x: number",
      "constructor",
    ],
    ["auto-accessor", "class A { accessor x = 1; }", "accessor x = 1;", "x"],
    ["abstract", "abstract class A {}", "abstract class A {}", undefined],
    ["abstract", "class A { abstract m(): void; }", "abstract m(): void;", "m"],
    [
      "overload",
      "class A { #m(x: number): void; #m(x: unknown) {} }",
      "#m(x: number): void;",
      "#m",
    ],
    [
      "overload",
      "class A { [Symbol.iterator](): Iterator<number>; *[Symbol.iterator]() { yield 1; } }",
      "[Symbol.iterator](): Iterator<number>;",
      undefined,
    ],
    [
      "overload",
      "class A { constructor(x: number); constructor(x: unknown) {} }",
      "constructor(x: number);",
      "constructor",
    ],
    ["index-signature", "class A { [key: string]: number; }", "[key: string]: number;", undefined],
    ["declare-field", "class A { declare x: number; }", "declare x: number;", "x"],
    ["optional-method", "class A { m?() {} }", "m?() {}", "m"],
    [
      "optional-method",
      "class A { *[Symbol.iterator]?() {} }",
      "*[Symbol.iterator]?() {}",
      undefined,
    ],
    ["super-write", "class B {}\nclass A extends B { m() { super.x = 1; } }", "super.x", "m"],
    ["super-write", "class B {}\nclass A extends B { m() { super.x++; } }", "super.x", "m"],
    ["blocked-key", "class A { __proto__ = 1; }", "__proto__", "__proto__"],
    ["blocked-key", 'class A { "__proto__"() {} }', '"__proto__"', "__proto__"],
  ])("%s: %s", async (reason, source, span, member) => {
    const error = await refusal(source);
    expect(error).toBeInstanceOf(NormalizeError);
    const start = source.indexOf(span);
    expect(error).toMatchObject({
      code: "KST_CLASS_FORM_UNSUPPORTED",
      fault: "user",
      repair: {
        id: "rewrite-class-form",
        params: { reason, candidateStart: start, candidateEnd: start + span.length },
      },
    });
    expect((error as NormalizeError).repair.params?.member).toBe(member);
  });

  test("export default class keeps KST_IMPORT_EXPORT_FORM_UNSUPPORTED", async () => {
    await expect(refusal("export default class A {}")).resolves.toMatchObject({
      code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
    });
  });

  test("let x!: T stays refused", async () => {
    await expect(refusal("let x!: number;\nx = 1;")).resolves.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
    });
  });

  test.each([
    ["super outside a class", "export function f() { return super.x; }"],
    ["super at module top level", "super.x;"],
    ["super() in a class without extends", "class A { constructor() { super(); } }"],
    ["super() in a method", "class B {}\nclass A extends B { m() { super(); } }"],
    [
      "super in a nested function",
      "class B {}\nclass A extends B { m() { function g() { return super.x; } } }",
    ],
    ["super in an object method", "class A { m() { return { n() { return super.x; } }; } }"],
    ["an optional chain on super", "class B {}\nclass A extends B { m() { return super.m?.(); } }"],
    ["a field named constructor", "class A { 'constructor' = 1; }"],
    ["a static member named prototype", "class A { static prototype() {} }"],
    ["a getter with a parameter", "class A { get x(v: number) { return v; } }"],
    ["a setter with a return type", "class A { set x(v: number): void {} }"],
    ["a definite field with an initializer", "class A { x!: number = 1; }"],
    ["two constructors", "class A { constructor() {} constructor(x?: number) {} }"],
    ["a readonly method", "class A { readonly m() {} }"],
    ["an undeclared private name", "class A { m() { return this.#x; } }"],
    ["another class's private name", "class A { #x = 1; }\nclass B { m(a: A) { return a.#x; } }"],
    ["a private name declared twice", "class A { #x = 1; #x() {} }"],
    ["a string key spelling a private name", 'class A { "#x" = 1; }'],
    ["#constructor", "class A { #constructor() {} }"],
    ["a private member as a destructuring target", "class A { #x = 1; m() { [this.#x] = [2]; } }"],
    ["a generator overload signature", "class A { *m(): void; *m() {} }"],
    ["a nested function overload", "function f() { function g(): void; function g() {} }"],
    [
      "a component overload",
      "export function Comp(p: { a: string }): void;\nexport function Comp(p: { a: string }) {}",
    ],
    ["an async function overload", "async function g(): Promise<void>;\nasync function g() {}"],
  ])("%s refuses KST_UNSUPPORTED_SOURCE_FORM", async (_label, source) => {
    await expect(refusal(source)).resolves.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
  });
});

// Dialect Stage 7: `#private` members, `[Symbol.iterator]` members and bodiless overloads.
describe("private members, iteration keys and overloads", () => {
  const SOURCE = `export class Counter {
  #n = 0;
  #f?: () => void;
  static #made: number;
  get #double(): number {
    return this.#n * 2;
  }
  set #double(value: number) {
    this.#n = value / 2;
  }
  #bump(by: number): void {
    this.#n += by;
  }
  tick(): number {
    this.#n++;
    this.#f?.();
    this.#bump(2);
    Counter.#made = this.#double;
    return this.#double;
  }
  *[Symbol.iterator]() {
    yield this.#n;
  }
  [Symbol.asyncIterator]?: () => AsyncIterator<number>;
  add(a: string): this;
  protected add<T>(a: T, b: number): this;
  add(a: unknown, b?: number): this {
    return this;
  }
  maybe?(): void;
}
export function over(a: string): string;
function over(a: number): number;
export function over(a: string | number): string | number {
  return a;
}
`;

  test("they lower to their kinds and print back as written", async () => {
    const root = await lower(SOURCE);
    const [counter] = classes(root);
    expect(memberHeads(counter!)).toEqual([
      ["ClassField", "#n"],
      ["ClassField", "#f", "optional"],
      ["ClassField", "#made", "static"],
      ["ClassMethod", "#double", "get"],
      ["ClassMethod", "#double", "set"],
      ["ClassMethod", "#bump", "method"],
      ["ClassMethod", "tick", "method"],
      ["ClassComputedMethod", "method"],
      ["ClassComputedField", "optional"],
      ["ClassMethodOverload"],
      ["ClassMethodOverload", "protected"],
      ["ClassMethod", "add", "method"],
      ["ClassMethodOverload"],
    ]);
    expect(find(counter!, "PrivateMember")?.atoms).toEqual(["n"]);
    expect(
      root.children.filter((node) => node.kind === "FuncOverload").map((node) => node.atoms),
    ).toEqual([["over", "export"], ["over"]]);
    expect(printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(SOURCE);
  });
});
