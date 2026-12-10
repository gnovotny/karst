/**
 * The binding model over lowered NF: scope chains with bindings (`walkBindingsV1`,
 * `scopeChainAtV1`) and cross-module value resolution (`resolveValueV1`, `resolveExportV1`).
 * Ports the lexical-use cases of the deleted `daemon/test/native-source-facts.test.ts` that
 * moved onto NF; forms NF refuses (`var`, labels) assert the lowering refusal
 * instead.
 */
import {
  bindingPathV1,
  nodeAtPath,
  referencesPackageExportV1,
  resolutionCacheV1,
  resolveExportV1,
  resolveValueV1,
  walkBindingsV1,
  type BindingV1,
  type DeclNode,
  type ResolutionProjectV1,
} from "@karst/nf-core";
import { Element, Ident } from "@karst/nf-core/nodes";
import { describe, expect, test } from "vitest";

import { parseModuleToProto } from "../src/normalize";
import { tagBindingRoot } from "../src/nf-operations/scope";
import { NormalizeError } from "../src/proto";
import { normalizeProjectModules } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** A fresh per-call resolution cache. */
const CACHE = () => ({ cache: resolutionCacheV1() });

const PATH = "app/source.tsx";

const lower = (source: string): DeclNode =>
  parseModuleToProto(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).proto;

const single = (module: DeclNode, path = PATH): ResolutionProjectV1 => ({
  moduleAt: (at) => (at === path ? module : undefined),
});

interface Reference {
  readonly name: string;
  readonly path: readonly number[];
  readonly binding: BindingV1 | undefined;
}

/** Value references: `Ident`s that are not their own binder, and JSX component tag roots. */
function references(module: DeclNode): Reference[] {
  const found: Reference[] = [];
  walkBindingsV1(module, (node, path, chain) => {
    if (Ident.is(node)) {
      const name = Ident.name(node);
      const binding = chain.lookup(name);
      if (binding === undefined || bindingPathV1(binding).join() !== path.join())
        found.push({ name, path, binding });
    } else if (Element.is(node)) {
      const root = tagBindingRoot(Element.tag(node));
      if (root !== undefined) found.push({ name: root, path, binding: chain.lookup(root) });
    }
  });
  return found;
}

function onlyReference(module: DeclNode, name: string): Reference {
  const matches = references(module).filter((reference) => reference.name === name);
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

/** The binder node a binding addresses. */
const binderNode = (module: DeclNode, binding: BindingV1): DeclNode =>
  nodeAtPath(module, bindingPathV1(binding))!;

/** Preorder paths of every node satisfying `match`. */
function pathsWhere(module: DeclNode, match: (node: DeclNode) => boolean): (readonly number[])[] {
  const out: (readonly number[])[] = [];
  const visit = (node: DeclNode, path: readonly number[]) => {
    if (match(node)) out.push(path);
    node.children.forEach((child, index) => visit(child, [...path, index]));
  };
  visit(module, []);
  return out;
}

/** The `index`-th call whose callee is `Ident callee`, as its path. */
function callPath(module: DeclNode, callee: string, index = 0): readonly number[] {
  const calls = pathsWhere(
    module,
    (node) =>
      node.kind === "Call" &&
      node.children[0]?.kind === "Ident" &&
      node.children[0].atoms[0] === callee,
  );
  return calls[index]!;
}

const argPath = (call: readonly number[], index: number): readonly number[] => [...call, 2 + index];

function refusal(run: () => unknown): NormalizeError {
  try {
    run();
  } catch (error) {
    if (error instanceof NormalizeError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("bindings at a reference", () => {
  test("a direct parameter binds to its Param, scoped to the arrow", () => {
    const module = lower("const run = (value: string) => value;");
    const { binding } = onlyReference(module, "value");

    expect(binding).toMatchObject({ kind: "parameter", scope: [0, 2] });
    expect(nodeAtPath(module, binding!.scope)!.kind).toBe("Arrow");
    expect(binderNode(module, binding!)).toMatchObject({ kind: "Param", atoms: ["value"] });
  });

  test("a renamed nested object parameter binds to the exact pattern Ident", () => {
    const module = lower("const run = ({ params: { projectId: id } }: any) => id;");
    const { binding } = onlyReference(module, "id");

    expect(binding).toMatchObject({ kind: "parameter", scope: [0, 2] });
    expect(binderNode(module, binding!)).toMatchObject({ kind: "Ident", atoms: ["id"] });
  });

  test("an array parameter with a hole binds to the third element", () => {
    const module = lower("const run = ([first, , third]: string[]) => third;");
    const { binding } = onlyReference(module, "third");

    expect(binding!.kind).toBe("parameter");
    expect(binderNode(module, binding!)).toMatchObject({ kind: "Ident", atoms: ["third"] });
    expect(binding!.binder.at(-1)).toBe(2);
  });

  test("rest bindings are parameters at their rest target", () => {
    for (const source of [
      "const run = ({ params: { ...rest } }: any) => rest;",
      "const run = (...rest: string[]) => rest;",
    ]) {
      const module = lower(source);
      const { binding } = onlyReference(module, "rest");
      expect(binding).toMatchObject({ kind: "parameter", scope: [0, 2] });
      expect(binderNode(module, binding!).kind).toMatch(/^(Ident|Param)$/u);
    }
  });

  test("a captured outer parameter keeps the outer arrow's scope", () => {
    const module = lower(
      [
        "const run = ({ params: { id } }: any) => {",
        "  const inner = () => id;",
        "  return inner();",
        "};",
      ].join("\n"),
    );
    const reference = onlyReference(module, "id");
    const arrows = pathsWhere(module, (node) => node.kind === "Arrow");

    expect(reference.binding).toMatchObject({ kind: "parameter", scope: arrows[0] });
    expect(reference.path.slice(0, arrows[1]!.length)).toEqual(arrows[1]);
  });

  test("an inner const shadows the outer parameter", () => {
    const module = lower(
      [
        "const run = ({ params: { id } }: any) => {",
        "  const inner = () => {",
        '    const id = "fixed";',
        "    return id;",
        "  };",
        "  return inner();",
        "};",
      ].join("\n"),
    );
    const { binding } = onlyReference(module, "id");
    const inner = pathsWhere(module, (node) => node.kind === "Arrow")[1]!;

    expect(binding!.kind).toBe("const");
    expect(nodeAtPath(module, binding!.scope)!.kind).toBe("Block");
    expect(binding!.scope.slice(0, inner.length)).toEqual(inner);
  });

  test("a same-spelled module constant binds at module scope", () => {
    const module = lower(
      ['const id = "fixed";', "const run = ({ params }: any) => id;"].join("\n"),
    );

    expect(onlyReference(module, "id").binding).toEqual({
      name: "id",
      kind: "const",
      scope: [],
      binder: [0, 0],
      atomIndex: 0,
    });
  });

  test("member reads reference only their root parameter", () => {
    const module = lower("const run = (input: any) => input.params.id;");

    expect(references(module).map((reference) => reference.name)).toEqual(["input"]);
    const member = pathsWhere(module, (node) => node.kind === "Member")[0]!;
    const root = onlyReference(module, "input");
    expect(resolveValueV1(single(module), PATH, root.path, CACHE()).value).toMatchObject({
      kind: "opaque",
      binding: { kind: "parameter" },
    });
    expect(resolveValueV1(single(module), PATH, member, CACHE()).value).toEqual({
      kind: "unresolved",
    });
  });

  test("NF refuses var, so no var binding reaches the model", () => {
    for (const source of [
      "function run() { if (true) { var value = 1; } return value; }",
      ["const value = 1;", "function run() { if (true) { var value = 2; } return value; }"].join(
        "\n",
      ),
    ]) {
      expect(refusal(() => lower(source)).code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    }
  });

  test("a JSX attribute name is not a reference", () => {
    const module = lower("const id = 1; const view = <div id={id} />;");
    const reference = onlyReference(module, "id");

    expect(reference.binding).toMatchObject({ kind: "const", scope: [] });
    expect(nodeAtPath(module, reference.path)!.kind).toBe("Ident");
  });

  test("NF refuses statement labels", () => {
    expect(refusal(() => lower("const id = 1; id: while (false) { break id; }")).code).toBe(
      "KST_UNSUPPORTED_SOURCE_FORM",
    );
  });

  test("type member names and typeof operands are below a type edge", () => {
    expect(references(lower("const id = 1; type Shape = { id: string };"))).toEqual([]);
    // NF admits `typeof` in an annotation; only the initializer read is a reference.
    const module = lower("const value = 1; const other: typeof value = value;");
    expect(onlyReference(module, "value").path).toEqual([1, 2]);
  });

  test("an intrinsic JSX tag is no reference; a component tag is", () => {
    expect(references(lower("const div = 1; const view = <div />;"))).toEqual([]);
    const module = lower("function Div() { return <p />; }\nconst view = <Div />;");
    const { binding } = onlyReference(module, "Div");
    expect(binding).toMatchObject({ kind: "function", scope: [], binder: [0] });
  });
});

describe("value resolution in one module", () => {
  test("const aliases reach the inline server function; a parameter shadow is opaque", () => {
    const module = lower(`import { action } from "@solidjs/router";
const echo = async (value: string): Promise<string> => { "use server"; return value; };
const send = action(echo, "echo");
const alias = echo;
const aliased = action(alias, "alias");
function shadow(echo: () => Promise<string>) { return action(echo, "shadow"); }`);
    const project = single(module);
    const resolve = (path: readonly number[]) => resolveValueV1(project, PATH, path, CACHE());

    for (const index of [0, 1]) {
      const { value, reads } = resolve(argPath(callPath(module, "action", index), 0));
      expect(value).toMatchObject({ kind: "node", path: PATH, occurrence: [1, 2] });
      expect(value.kind === "node" && value.node.kind).toBe("InlineServerFunction");
      expect(reads.size).toBe(0);
    }
    expect(resolve(argPath(callPath(module, "action", 2), 0)).value).toMatchObject({
      kind: "opaque",
      binding: { kind: "parameter", name: "echo" },
    });
    for (const index of [0, 1, 2]) {
      const callee = [...callPath(module, "action", index), 0];
      expect(resolve(callee).value).toEqual({
        kind: "package-export",
        package: "@solidjs/router",
        export: "action",
        origin: { path: PATH, local: "action" },
      });
      expect(
        referencesPackageExportV1(project, PATH, callee, "@solidjs/router", "action", CACHE()),
      ).toBe(true);
      expect(referencesPackageExportV1(project, PATH, callee, "solid-js", "action", CACHE())).toBe(
        false,
      );
    }
  });

  test("a package namespace resolves through an alias; members, string keys and dynamic keys", () => {
    const module = lower(`import * as R from "@solidjs/router";
const r = R;
export const viaAlias = r.query;
export const viaKey = R["action"];
const key = "query";
export const dynamic = R[key];
export function shadow(R: any) { return R.query; }`);
    const project = single(module);
    const init = (statement: number) =>
      resolveValueV1(project, PATH, [statement, 2], CACHE()).value;
    const origin = { path: PATH, local: "R" };

    expect(init(2)).toEqual({
      kind: "package-export",
      package: "@solidjs/router",
      export: "query",
      origin,
    });
    expect(init(3)).toEqual({
      kind: "package-export",
      package: "@solidjs/router",
      export: "action",
      origin,
    });
    expect(init(5)).toEqual({ kind: "package-member-dynamic", package: "@solidjs/router", origin });
    expect(resolveValueV1(project, PATH, [1, 2], CACHE()).value).toEqual({
      kind: "package-namespace",
      package: "@solidjs/router",
      origin,
    });
    const shadowed = pathsWhere(module, (node) => node.kind === "Member").at(-1)!;
    expect(resolveValueV1(project, PATH, shadowed, CACHE()).value).toEqual({ kind: "unresolved" });
    expect(resolveValueV1(project, PATH, [...shadowed, 0], CACHE()).value).toMatchObject({
      kind: "opaque",
      binding: { kind: "parameter", name: "R" },
    });
  });

  test("free names, let bindings and alias cycles", () => {
    const module = lower(
      "let mutable = 1;\nconst a = b;\nconst b = a;\nexport const read = [mutable, missing, a];",
    );
    const project = single(module);
    const element = (index: number) => resolveValueV1(project, PATH, [3, 2, index], CACHE()).value;

    expect(element(0)).toMatchObject({ kind: "opaque", binding: { kind: "let", name: "mutable" } });
    expect(element(1)).toEqual({ kind: "unresolved" });
    expect(element(2)).toEqual({ kind: "unresolved" });
  });
});

describe("value resolution across modules", () => {
  const files = [
    {
      path: "app/router.ts",
      source: 'import { query as q } from "@solidjs/router";\nexport const myQuery = q;\n',
    },
    { path: "app/hop.ts", source: 'export { myQuery } from "./router";\n' },
    {
      path: "app/server.ts",
      source:
        '"use server";\nexport async function load() { return 1; }\nconst impl = async () => 2;\nexport const loadAlias = impl;\n',
    },
    {
      path: "app/get.ts",
      source:
        'import { GET } from "@solidjs/web/server-functions";\nimport { load } from "./server";\nexport const getLoad = GET(load);\n',
    },
    {
      path: "app/main.ts",
      source: [
        'import { myQuery } from "./hop";',
        'import { getLoad } from "./get";',
        'import { loadAlias } from "./server";',
        "export const viaHop = myQuery;",
        "export const viaGet = getLoad;",
        "export const viaServerExport = loadAlias;",
        "",
      ].join("\n"),
    },
  ];

  test("re-export hops, GET wrappers and server-export consts report the modules they read", async () => {
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    const byPath = new Map(project.files.map((file) => [file.path, file.nf]));
    const resolution: ResolutionProjectV1 = { moduleAt: (path) => byPath.get(path) };
    const init = (statement: number) =>
      resolveValueV1(resolution, "app/main.ts", [statement, 2], CACHE());

    const hop = init(3);
    expect(hop.value).toEqual({
      kind: "package-export",
      package: "@solidjs/router",
      export: "query",
      origin: { path: "app/router.ts", local: "q" },
    });
    expect([...hop.reads].sort()).toEqual(["app/hop.ts", "app/router.ts"]);

    const get = init(4);
    expect(get.value).toMatchObject({ kind: "node", path: "app/get.ts" });
    expect(get.value.kind === "node" && get.value.node.kind).toBe("Call");
    expect([...get.reads]).toEqual(["app/get.ts"]);
    const call = get.value.kind === "node" ? get.value.occurrence : [];
    expect(
      referencesPackageExportV1(
        resolution,
        "app/get.ts",
        [...call, 0],
        "@solidjs/web/server-functions",
        "GET",
        CACHE(),
      ),
    ).toBe(true);
    const argument = resolveValueV1(resolution, "app/get.ts", argPath(call, 0), CACHE());
    expect(argument.value).toMatchObject({
      kind: "node",
      path: "app/server.ts",
      node: { kind: "FuncDecl", atoms: ["load", "server", "async"] },
    });
    expect([...argument.reads]).toEqual(["app/server.ts"]);

    const serverExport = init(5);
    expect(serverExport.value).toMatchObject({
      kind: "node",
      path: "app/server.ts",
      node: { kind: "VarDecl" },
    });
    expect(serverExport.value.kind === "node" && serverExport.value.node.atoms).toContain(
      "server-export",
    );

    const exported = resolveExportV1(resolution, "app/hop.ts", "myQuery", CACHE());
    expect(exported.value).toEqual(hop.value);
    expect([...exported.reads]).toEqual(["app/router.ts"]);
    expect(resolveExportV1(resolution, "app/router.ts", "missing", CACHE()).value).toEqual({
      kind: "unresolved",
    });
  });

  test("a re-export cycle, a missing module and an unresolved target are unresolved (KST_UNRESOLVED_IMPORT is admission's)", () => {
    const reExport = (target: string) => ({
      kind: "ImportDecl" as const,
      atoms: ["project", target, "value", "x", "x"],
      children: [],
      exported: true as const,
    });
    const modules = new Map<string, DeclNode>([
      ["app/a.ts", { kind: "Module", atoms: [], children: [reExport("app/b.ts")] }],
      ["app/b.ts", { kind: "Module", atoms: [], children: [reExport("app/a.ts")] }],
      [
        "app/main.ts",
        lower(
          "export const fromCycle = x;\nexport const fromMissing = y;\nexport const fromNowhere = z;",
        ),
      ],
    ]);
    // The single-module lowering cannot see the targets; bind the three imports by hand.
    const main = modules.get("app/main.ts")!;
    modules.set("app/main.ts", {
      ...main,
      children: [
        { kind: "ImportDecl", atoms: ["project", "app/a.ts", "value", "x", "x"], children: [] },
        { kind: "ImportDecl", atoms: ["project", "app/gone.ts", "value", "y", "y"], children: [] },
        {
          kind: "ImportDecl",
          atoms: ["unresolved", "app/nowhere", "value", "z", "z"],
          children: [],
        },
        ...main.children,
      ],
    });
    const project: ResolutionProjectV1 = { moduleAt: (path) => modules.get(path) };
    const init = (statement: number) =>
      resolveValueV1(project, "app/main.ts", [statement, 2], CACHE());

    const cycle = init(3);
    expect(cycle.value).toEqual({ kind: "unresolved" });
    expect([...cycle.reads].sort()).toEqual(["app/a.ts", "app/b.ts"]);
    const missing = init(4);
    expect(missing.value).toEqual({ kind: "unresolved" });
    expect([...missing.reads]).toEqual(["app/gone.ts"]);
    expect(init(5)).toEqual({ value: { kind: "unresolved" }, reads: new Set() });
  });
});
