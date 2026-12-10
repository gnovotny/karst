/**
 * Native facts from NF, group b (docs/specs/nf-ir.md#native-facts): owners, value
 * references with their binding identity and resolved value, and export targets. Ports the
 * lexical-use cases of the deleted `daemon/test/native-source-facts.test.ts` onto the deriver;
 * the binding model itself is `binding-model.test.ts`. Forms NF refuses (`var`, labels) are
 * covered there.
 * Also: package-callee identity at a declaration's initializer.
 */
import {
  declarationLocalNames,
  decode,
  encode,
  moduleStatements,
  nodeAtPath,
  resolutionCacheV1,
} from "@karst/nf-core";
import { Block, ComponentDecl, FuncDecl, VarDecl } from "@karst/nf-core/nodes";
import { describe, expect, test } from "vitest";

import {
  nativeFactsViewV1,
  nativeModuleFactsV1,
  type NativeFactsViewV1,
  type NativeReferenceV1,
} from "../src/native-facts";
import { parseModuleToProto } from "../src/normalize";
import { declarationOccurrencesV1, initializerPackageCalleeV1 } from "../src/package-callee";
import { normalizeProjectModules } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const PATH = "app/source.tsx";

async function project(files: Readonly<Record<string, string>>): Promise<NativeFactsViewV1> {
  const normalized = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  );
  return nativeFactsViewV1({
    files: normalized.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
}

const single = (source: string): Promise<NativeFactsViewV1> => project({ [PATH]: source });

function only(view: NativeFactsViewV1, name: string, path = PATH): NativeReferenceV1 {
  const matches = view.references(path).filter((reference) => reference.name === name);
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

describe("native references: binding identity", () => {
  test("a direct parameter use binds to its parameter, owned by the arrow", async () => {
    const view = await single("export const run = (value: string) => value;");
    const use = only(view, "value");
    expect(use).toMatchObject({
      form: "ident",
      owner: [0, 2],
      binding: { kind: "parameter", owner: [0, 2], parameterIndex: 0, parameterPath: [] },
      value: { kind: "binding", path: PATH },
    });
  });

  test("a renamed nested object parameter keeps its static path", async () => {
    const view = await single("export const run = ({ params: { projectId: id } }: any) => id;");
    expect(only(view, "id").binding).toEqual({
      kind: "parameter",
      owner: [0, 2],
      parameterIndex: 0,
      parameterPath: ["params", "projectId"],
    });
  });

  test("an array parameter keeps its element index, holes included", async () => {
    const view = await single("export const run = ([first, , third]: string[]) => third;");
    expect(only(view, "third").binding).toMatchObject({ parameterIndex: 0, parameterPath: [2] });
  });

  test("rest binders have no static path", async () => {
    const nested = await single("export const run = ({ params: { ...rest } }: any) => rest;");
    expect(only(nested, "rest").binding).toMatchObject({
      kind: "parameter",
      parameterIndex: 0,
      parameterPath: null,
    });
    const top = await single("export const run = (...args: string[]) => args;");
    expect(only(top, "args").binding).toMatchObject({
      kind: "parameter",
      parameterIndex: 0,
      parameterPath: null,
    });
  });

  test("a captured outer parameter stays owned by the outer arrow; the use by the inner one", async () => {
    const view = await single(
      [
        "export const run = ({ params: { id } }: any) => {",
        "  const inner = () => id;",
        "  return inner();",
        "};",
      ].join("\n"),
    );
    const use = only(view, "id");
    expect(use.binding).toEqual({
      kind: "parameter",
      owner: [0, 2],
      parameterIndex: 0,
      parameterPath: ["params", "id"],
    });
    expect(use.owner).not.toEqual(use.binding!.owner);
    expect(nodeAtPath(view.moduleAt(PATH)!, use.owner)?.kind).toBe("Arrow");
  });

  test("an inner const shadows the parameter", async () => {
    const view = await single(
      [
        "export const run = ({ params: { id } }: any) => {",
        "  const inner = () => {",
        '    const id = "fixed";',
        "    return id;",
        "  };",
        "  return inner();",
        "};",
      ].join("\n"),
    );
    const use = only(view, "id");
    expect(use.binding).toMatchObject({
      kind: "variable",
      parameterIndex: null,
      parameterPath: null,
    });
    expect(use.binding!.owner).toEqual(use.owner);
    // A function-local const's value is its initializer, inside the top-level declaration.
    expect(use.value).toMatchObject({ kind: "decl", key: { modulePath: PATH, localName: "run" } });
  });

  test("a same-spelled module const is a module variable whose value is the declaration", async () => {
    const view = await single(
      ['const id = "fixed";', "export const run = ({ params }: any) => id;"].join("\n"),
    );
    expect(only(view, "id")).toMatchObject({
      binding: { kind: "variable", owner: [], parameterIndex: null, parameterPath: null },
      value: { kind: "decl", key: { modulePath: PATH, localName: "id" }, within: [] },
    });
  });

  test("member reads reference only their root", async () => {
    const view = await single("export const run = (input: any) => input.params.id;");
    expect(view.references(PATH).map((reference) => reference.name)).toEqual(["input"]);
  });

  test("a function's own name inside its body is the hoisted declaration's binding", async () => {
    const view = await single(
      "export function count(n: number): number { return n > 0 ? count(n - 1) : 0; }",
    );
    const uses = view.references(PATH).filter((reference) => reference.name === "count");
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({
      owner: [0],
      binding: { kind: "function", owner: [] },
      value: { kind: "decl", key: { localName: "count" }, within: [] },
    });
  });

  test("attribute names, intrinsic tags and type positions are no references", async () => {
    const view = await single(
      [
        "const id = 1;",
        "type Shape = { id: string };",
        "export function View() { return <div id={String(id)} />; }",
      ].join("\n"),
    );
    expect(view.references(PATH).filter((reference) => reference.name === "id")).toHaveLength(1);
    expect(view.references(PATH).some((reference) => reference.name === "div")).toBe(false);
  });
});

describe("native references: JSX, props and wrappers", () => {
  test("a component tag is a reference; a returned plain tag says so", async () => {
    const view = await single(
      [
        "function Card() { return <span>card</span>; }",
        "export function App() {",
        "  const kept = <Card />;",
        "  return <main><Card />{kept}</main>;",
        "}",
      ].join("\n"),
    );
    const tags = view.references(PATH).filter((reference) => reference.form === "jsx-tag");
    expect(tags.map((reference) => [reference.name, reference.returned ?? false])).toEqual([
      ["Card", false],
      ["Card", true],
    ]);
    expect(tags[1]).toMatchObject({
      owner: [1],
      binding: { kind: "function", owner: [] },
      value: { kind: "decl", key: { localName: "Card" } },
    });
  });

  test("a PropRead reads through the props parameter, a destructured alias or a template binder", async () => {
    const view = await single(
      [
        'import { For } from "solid-js";',
        "export function Label(props: { text: string }) { return <span>{props.text}</span>; }",
        "export function Alias({ text: label }: { text: string }) { return <b>{label}</b>; }",
        "export function List(props: { items: { name: string }[] }) {",
        "  return <ul><For each={props.items}>{(item) => <li>{item.name}</li>}</For></ul>;",
        "}",
      ].join("\n"),
    );
    const reads = view.references(PATH).filter((reference) => reference.form === "prop-read");
    expect(
      reads.map((reference) => [
        reference.name,
        reference.binding?.kind,
        reference.binding?.parameterPath,
      ]),
    ).toEqual([
      ["props", "parameter", []],
      ["label", "parameter", ["text"]],
      ["props", "parameter", []],
      ["item", "parameter", []],
    ]);
    expect(reads[3]!.binding!.owner).toEqual(reads[3]!.owner);
  });

  test("a Router declaration's wrapper handle is a use of the wrapper import", async () => {
    const view = await single(
      [
        'import { query } from "@solidjs/router";',
        'import { withLiveRefresh as live } from "karst/reactive-data";',
        'export const todos = live(query(async () => [], "todos"));',
      ].join("\n"),
    );
    expect(only(view, "live")).toMatchObject({
      form: "wrapper",
      occurrence: [2],
      binding: { kind: "import", owner: [] },
      value: { kind: "package", package: "karst/reactive-data", export: "withLiveRefresh" },
    });
  });
});

describe("native owners", () => {
  test("names come from the node, its VarDecl or its MethodProp key; capitals are components", async () => {
    const view = await single(
      [
        "export function helper() { return 1; }",
        "export const shout = (value: string) => value.toUpperCase();",
        "export const named = function inner() { return 2; };",
        "export const api = { load() { return 3; }, run: () => 4 };",
        "export function Card() { return <span>{[1].map((n) => n)}</span>; }",
      ].join("\n"),
    );
    expect(view.owners(PATH).map((owner) => [owner.kind, owner.name])).toEqual([
      ["module", null],
      ["function", "helper"],
      ["function", "shout"],
      ["function", "inner"],
      ["function", "load"],
      ["function", null],
      ["component", "Card"],
      ["function", null],
    ]);
    const card = view.owners(PATH).find((owner) => owner.name === "Card")!;
    const arrow = view.owners(PATH).at(-1)!;
    expect(view.ownerOf(PATH, arrow.occurrence)).toEqual(card.occurrence);
    expect(view.ownerOf(PATH, card.occurrence)).toEqual([]);
  });

  test("local facts are derived once per module object", async () => {
    const view = await single("export const run = (value: string) => value;");
    const module = view.moduleAt(PATH)!;
    expect(nativeModuleFactsV1(module)).toBe(nativeModuleFactsV1(module));
    expect(view.references(PATH)).toBe(view.references(PATH));
  });
});

describe("native values and export targets across modules", () => {
  test("imports resolve on read through const aliases and re-export hops; reads name the modules", async () => {
    const view = await project({
      "app/api.ts":
        "export function load() { return 1; }\nexport default function Home() { return 2; }\n",
      "app/barrel.ts": 'export { load } from "./api";\n',
      "app/main.ts": [
        'import { load } from "./barrel";',
        "const alias = load;",
        "export const out = [alias()];",
      ].join("\n"),
    });
    const target = {
      kind: "decl",
      key: { modulePath: "app/api.ts", localName: "load" },
      within: [],
    };
    expect(only(view, "load", "app/main.ts").value).toEqual(target);
    expect(only(view, "alias", "app/main.ts")).toMatchObject({
      binding: { kind: "variable", owner: [] },
      value: target,
    });
    expect([...view.reads("app/main.ts")].sort()).toEqual(["app/api.ts", "app/barrel.ts"]);
    // Reverse of the reference reads: every module whose value use resolves through a module.
    expect([...view.referenceReaders("app/api.ts")]).toEqual(["app/main.ts"]);
    expect([...view.referenceReaders("app/barrel.ts")]).toEqual(["app/main.ts"]);
    expect([...view.referenceReaders("app/main.ts")]).toEqual([]);
    expect(view.exportTarget("app/barrel.ts", "load")).toEqual(target);
    // Default imports are refused (KST_IMPORT_EXPORT_FORM_UNSUPPORTED); a default export still names its declaration.
    expect(view.exportTarget("app/api.ts", "default")).toMatchObject({
      kind: "decl",
      key: { localName: "Home" },
    });
    expect(view.exportTarget("app/api.ts", "missing")).toEqual({ kind: "unresolved" });
  });

  test("a body-level Router declaration's whole value names the declaration, as a top-level one does", async () => {
    const view = await single(
      [
        'import { query } from "@solidjs/router";',
        "async function load() { return 1; }",
        "export function Stable() {",
        '  const item = query(load, "stable");',
        "  const plain = load();",
        "  return <span>{item()}{plain}</span>;",
        "}",
      ].join("\n"),
    );
    const body = [2];
    expect(only(view, "item").value).toEqual({
      kind: "decl",
      key: { modulePath: PATH, localName: "Stable" },
      within: [...body, 0],
    });
    // A nested VarDecl keeps naming its initializer.
    expect(only(view, "plain").value).toEqual({
      kind: "decl",
      key: { modulePath: PATH, localName: "Stable" },
      within: [...body, 1, VarDecl.slots.init],
    });
    expect(view.targetAt(PATH, [2, ...body, 0, 0])).toEqual(only(view, "item").value);
  });

  test("a const whose initializer names nothing visible names its initializer, through aliases and imports", async () => {
    const view = await project({
      "app/lib.ts":
        "export const max = Math.max;\nexport const flag = (globalThis as { flag?: boolean }).flag;\n",
      "app/main.ts": [
        'import { max } from "./lib";',
        "export function pick(row: { id: string; name: string }, key: string, ns: Record<string, string>) {",
        "  const label = row.name;",
        "  const self = row;",
        "  const byKey = ns[key];",
        "  const copy = label;",
        "  const viaMax = max;",
        "  let open = row.id;",
        "  return { label, self, byKey, copy, viaMax, open };",
        "}",
      ].join("\n"),
    });
    const path = "app/main.ts";
    const local = (index: number) => ({
      kind: "decl",
      key: { modulePath: path, localName: "pick" },
      within: [FuncDecl.slots.body, index, VarDecl.slots.init],
    });
    const body = (name: string) =>
      view
        .references(path)
        .filter((reference) => reference.name === name)
        .at(-1)!;
    expect(body("label").value).toEqual(local(0));
    expect(body("self").value).toEqual(local(1));
    expect(body("byKey").value).toEqual(local(2));
    // An alias names the initializer its target names.
    expect(body("copy").value).toEqual(local(0));
    const max = { kind: "decl", key: { modulePath: "app/lib.ts", localName: "max" }, within: [] };
    expect(body("viaMax").value).toEqual(max);
    expect(body("max").value).toEqual(max);
    // A `let` stays opaque.
    expect(body("open").value).toMatchObject({ kind: "binding" });
    expect(view.exportTarget("app/lib.ts", "max")).toEqual(max);
    expect(view.exportTarget("app/lib.ts", "flag")).toEqual({
      kind: "decl",
      key: { modulePath: "app/lib.ts", localName: "flag" },
      within: [],
    });
  });

  test("a package import is a package target; a free name has no row", async () => {
    const view = await single(
      [
        'import { createSignal } from "solid-js";',
        "export const pair = createSignal(console.log.length);",
      ].join("\n"),
    );
    expect(only(view, "createSignal").value).toEqual({
      kind: "package",
      package: "solid-js",
      export: "createSignal",
    });
    expect(only(view, "console")).toMatchObject({ binding: null, value: { kind: "unresolved" } });
  });

  test("a later view reuses a module's resolved rows exactly while every module they read is unchanged", async () => {
    const files = await normalizeProjectModules(
      [
        { path: "app/api.ts", source: "export function load() { return 1; }\n" },
        {
          path: "app/main.ts",
          source: 'import { load } from "./api";\nexport const out = load();\n',
        },
        { path: "app/other.ts", source: "export const other = 1;\n" },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    const edited = await normalizeProjectModules(
      [
        { path: "app/api.ts", source: "export const load = () => 2;\n" },
        { path: "app/other.ts", source: "export const other = 2;\n" },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    const rows = (replace: readonly string[], drop: readonly string[] = []) =>
      nativeFactsViewV1({
        files: files.files
          .filter((file) => !drop.includes(file.path))
          .map((file) => ({
            path: file.path,
            module: {
              nf: (replace.includes(file.path)
                ? edited.files.find((row) => row.path === file.path)!
                : file
              ).nf,
            },
          })),
      });
    const before = rows([]);
    const references = before.references("app/main.ts");
    const calls = before.calls("app/main.ts");
    // An unrelated edit: the rows of main are the same objects.
    const unrelated = rows(["app/other.ts"]);
    expect(unrelated).not.toBe(before);
    expect(unrelated.references("app/main.ts")).toBe(references);
    expect(unrelated.calls("app/main.ts")).toBe(calls);
    // An edit to a module main reads: main resolves again, over the edited module.
    const read = rows(["app/api.ts"]);
    expect(read.references("app/main.ts")).not.toBe(references);
    expect(only(read, "load", "app/main.ts").value).toEqual({
      kind: "decl",
      key: { modulePath: "app/api.ts", localName: "load" },
      within: [],
    });
    expect(only(read, "load", "app/main.ts").value).toEqual(
      only(
        await project({
          "app/api.ts": "export const load = () => 2;\n",
          "app/main.ts": 'import { load } from "./api";\nexport const out = load();\n',
        }),
        "load",
        "app/main.ts",
      ).value,
    );
    // A module main reads disappears, then comes back: each view sees its own project.
    const missing = rows([], ["app/api.ts"]);
    expect(only(missing, "load", "app/main.ts").value).toEqual({ kind: "unresolved" });
    expect(rows([]).references("app/main.ts")).toEqual(references);
  });

  test("the deriver accepts unhashed lowering output", () => {
    const module = parseModuleToProto("export const run = (value: string) => value;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }).proto;
    expect(
      nativeModuleFactsV1(module as never).references.map((reference) => reference.name),
    ).toEqual(["value"]);
  });
});

describe("package callees", () => {
  const callee = (view: NativeFactsViewV1, declaration: string) => {
    const module = view.moduleAt(PATH)!;
    const statement = moduleStatements(module).find((node) =>
      declarationLocalNames(node).includes(declaration),
    )!;
    return initializerPackageCalleeV1(
      { moduleAt: (path) => view.moduleAt(path) },
      PATH,
      statement,
      { cache: resolutionCacheV1() },
      true,
    );
  };

  test("named imports, const aliases, namespace members and as-casts name the package export", async () => {
    const view = await single(
      [
        'import { createContext as make } from "solid-js";',
        'import * as solid from "solid-js";',
        "const alias = make;",
        "export const A = alias(1);",
        "export const B = solid.createContext(2) as unknown;",
        'export const C = solid["createSignal"](3);',
      ].join("\n"),
    );
    expect(callee(view, "A")).toMatchObject({
      package: "solid-js",
      export: "createContext",
      origin: { local: "make" },
    });
    expect(callee(view, "B")).toMatchObject({
      package: "solid-js",
      export: "createContext",
      origin: { local: "solid" },
    });
    expect(callee(view, "C")).toMatchObject({ package: "solid-js", export: "createSignal" });
  });

  test("a local lookalike names nothing", async () => {
    const view = await single(
      [
        "function createContext(value: number) { return value; }",
        "export const A = createContext(1);",
      ].join("\n"),
    );
    expect(callee(view, "A")).toBeUndefined();
  });

  test("component-body declarations are found by identity", async () => {
    const view = await single(
      [
        'import { createSignal } from "solid-js";',
        "export function Counter() {",
        "  const [count] = createSignal(0);",
        "  return <span>{count()}</span>;",
        "}",
      ].join("\n"),
    );
    const module = view.moduleAt(PATH)!;
    const component = moduleStatements(module)[1]!;
    const body = Block.statements(ComponentDecl.body(component as never));
    const [at] = declarationOccurrencesV1(module, body[0]!);
    expect(nodeAtPath(module, at!)).toBe(body[0]);
    expect(
      initializerPackageCalleeV1({ moduleAt: () => module }, PATH, body[0]!, {
        cache: resolutionCacheV1(),
      }),
    ).toMatchObject({ package: "solid-js", export: "createSignal" });
  });

  test("a decoded declaration shared by two bodies refuses KST_INTERNAL_FAULT when its callees differ", async () => {
    const source = (lookalike: string) =>
      [
        'import { createSignal } from "solid-js";',
        "export function A() {",
        "  const [b] = createSignal(1);",
        "  return <span>{b()}</span>;",
        "}",
        "export function B() {",
        lookalike,
        "  const [b] = createSignal(1);",
        "  return <span>{b()}</span>;",
        "}",
      ].join("\n");
    const shared = async (lookalike: string) => {
      const module = decode(encode((await single(source(lookalike))).moduleAt(PATH)! as never));
      const [, a, b] = moduleStatements(module);
      const declaration = Block.statements(ComponentDecl.body(a as never))[0]!;
      expect(Block.statements(ComponentDecl.body(b as never))).toContain(declaration);
      expect(declarationOccurrencesV1(module, declaration)).toHaveLength(2);
      return initializerPackageCalleeV1({ moduleAt: () => module }, PATH, declaration, {
        cache: resolutionCacheV1(),
      });
    };
    // Both occurrences name the solid-js export: one answer.
    expect(await shared("  const other = 1;")).toMatchObject({
      package: "solid-js",
      export: "createSignal",
    });
    // B's lookalike shadows the import at B's occurrence only.
    await expect(
      shared("  const createSignal = (value: number) => [() => value] as const;"),
    ).rejects.toMatchObject({ code: "KST_INTERNAL_FAULT", fault: "system" });
  });
});
