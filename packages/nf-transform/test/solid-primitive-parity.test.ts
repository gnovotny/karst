import { describe, expect, test } from "vitest";
import { deepEqualNode, type NormNode } from "@karst/nf-core";
import { callParts, type CallParts } from "./support/node-parts";

import { NormalizeError } from "../src/proto";
import { printModule, printTopLevelDeclWithSites } from "../src/print";
import { printProject } from "../src/print-project";
import { normalizeProjectModules } from "../src/project";
import { normalizeSource } from "./solid-source";
import { typeText } from "./support/type-text";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const findKind = (node: NormNode, kind: string): NormNode | undefined => {
  if (node.kind === kind) return node;
  for (const child of node.children) {
    const hit = findKind(child, kind);
    if (hit !== undefined) return hit;
  }
  return undefined;
};

const findCalls = (node: NormNode, name: string): NormNode[] => {
  const hits: NormNode[] = [];
  const walk = (current: NormNode): void => {
    if (current.kind === "Call") {
      const parts = callParts(current);
      if (parts?.callee?.kind === "Ident" && parts.callee.atoms[0] === name) hits.push(current);
    }
    for (const child of current.children) walk(child);
  };
  walk(node);
  return hits;
};

const findMemberCalls = (node: NormNode, object: string, method: string): NormNode[] => {
  const hits: NormNode[] = [];
  const walk = (current: NormNode): void => {
    if (current.kind === "Call") {
      const parts = callParts(current);
      const callee = parts?.callee;
      if (callee?.kind === "Member" && callee.atoms[0] === method) {
        const receiver = callee.children[0];
        if (receiver?.kind === "Ident" && receiver.atoms[0] === object) hits.push(current);
      }
    }
    for (const child of current.children) walk(child);
  };
  walk(node);
  return hits;
};

/** `[callee, TypeArgs|Missing, ...args]`, or a ChainCall's `[TypeArgs|Missing, ...args]`. */
const expectCallLayout = (call: NormNode): CallParts => {
  const parts = callParts(call)!;
  const start = call.kind === "ChainCall" ? 0 : 1;
  if (call.kind === "ChainCall") expect(parts.callee).toBeUndefined();
  else expect(call.children[0]).toBe(parts.callee);
  const typeArgs = call.children[start]!;
  expect(typeArgs.kind).toBe(parts.typeArguments.length === 0 ? "Missing" : "TypeArgs");
  expect(typeArgs.children).toEqual(parts.typeArguments);
  expect(call.children.slice(start + 1)).toEqual(parts.runtimeArguments);
  return parts;
};

const siteIdAt = (
  printed: ReturnType<typeof printTopLevelDeclWithSites>,
  haystack: string,
  needle: string,
): string | undefined => {
  const index = haystack.indexOf(needle);
  expect(index).toBeGreaterThanOrEqual(0);
  const before = haystack.slice(0, index);
  const lines = before.split("\n");
  return printed.nfIdAt(lines.length, lines[lines.length - 1]!.length + 1);
};

const expectRoundTrip = async (source: string): Promise<NormNode> => {
  const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(reparsed.id).toBe(graph.id);
  expect(deepEqualNode(reparsed, graph)).toBe(true);
  expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
  return graph;
};

describe("generic ordinary Call representation", () => {
  test("createMemo<number>(() => 1) is a Call with a trailing TypeAnn, not MemoDecl", async () => {
    const graph = await expectRoundTrip(
      'import { createMemo } from "solid-js";\nconst n = createMemo<number>(() => 1);\n',
    );
    expect(findKind(graph, "MemoDecl")).toBeUndefined();
    const decl = graph.children.find((child) => child.kind === "VarDecl")!;
    const call = decl.children[2]!;
    expect(call.kind).toBe("Call");
    const parts = expectCallLayout(call);
    expect(parts.runtimeArguments.map((child) => child.kind)).toEqual(["Arrow"]);
    expect(parts.typeArguments.map(typeText)).toEqual(["number"]);
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toMatch(
      /createMemo<number>\(/,
    );
  });

  test("createEffect, createOptimistic, and createStore generic calls round-trip", async () => {
    const graph = await expectRoundTrip(
      [
        'import { createEffect, createOptimistic, createStore } from "solid-js";',
        "const result = createEffect<number>(() => 1, value => value);",
        "const optimistic = createOptimistic<number>(1);",
        "const store = createStore<{ a: number }>({ a: 1 });",
        "",
      ].join("\n"),
    );
    expect(findKind(graph, "EffectDecl")).toBeUndefined();
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toMatch(
      /createEffect<number>\(/,
    );
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toMatch(
      /createOptimistic<number>\(/,
    );
    const storeType = typeText(
      expectCallLayout(findCalls(graph, "createStore")[0]!).typeArguments[0]!,
    );
    expect(storeType).toMatch(/a:\s*number/);
    for (const name of ["createEffect", "createOptimistic", "createStore"] as const) {
      const call = findCalls(graph, name)[0]!;
      expect(expectCallLayout(call).typeArguments.length).toBeGreaterThan(0);
    }
  });

  test("an untyped Call stores Missing type arguments before its arguments", async () => {
    const graph = await expectRoundTrip(
      'import { createMemo } from "solid-js";\nconst n = createMemo(() => 1);\n',
    );
    const call = findCalls(graph, "createMemo")[0]!;
    expect(call.children.map((child) => child.kind)).toEqual(["Ident", "Missing", "Arrow"]);
    expect(callParts(call)!.typeArguments).toEqual([]);
  });

  test("generic and untyped createSignal calls hash distinctly, and type-arg order is identity-bearing", async () => {
    const typed = await normalizeSource(
      'import { createSignal } from "solid-js";\nconst [a, setA] = createSignal<number>(1);\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const untyped = await normalizeSource(
      'import { createSignal } from "solid-js";\nconst [a, setA] = createSignal(1);\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(typed.id).not.toBe(untyped.id);
    const ordered = await normalizeSource("const n = id<A, B>(1);\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const reordered = await normalizeSource("const n = id<B, A>(1);\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(ordered.id).not.toBe(reordered.id);
  });

  test("aliased and namespace generic Solid primitive calls round-trip with type-argument identity", async () => {
    const aliasedSource = [
      'import { createSignal as makeSignal } from "solid-js";',
      "const [a, setA] = makeSignal<number>(1);",
      "",
    ].join("\n");
    const aliased = await expectRoundTrip(aliasedSource);
    const namespaced = await expectRoundTrip(
      [
        'import * as Solid from "solid-js";',
        'const [b, setB] = Solid.createSignal<string>("x");',
        "",
      ].join("\n"),
    );
    const aliasedCall = findCalls(aliased, "makeSignal")[0]!;
    const namespacedCall = findMemberCalls(namespaced, "Solid", "createSignal")[0]!;
    expect(expectCallLayout(aliasedCall).typeArguments.map(typeText)).toEqual(["number"]);
    expect(expectCallLayout(namespacedCall).typeArguments.map(typeText)).toEqual(["string"]);
    expect(printModule(aliased, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toMatch(
      /makeSignal<number>\(/,
    );
    expect(printModule(namespaced, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toMatch(
      /Solid\.createSignal<string>\(/,
    );

    const aliasedOtherType = await normalizeSource(
      [
        'import { createSignal as makeSignal } from "solid-js";',
        "const [a, setA] = makeSignal<string>(1);",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const aliasedUntyped = await normalizeSource(
      [
        'import { createSignal as makeSignal } from "solid-js";',
        "const [a, setA] = makeSignal(1);",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(aliased.id).not.toBe(aliasedOtherType.id);
    expect(aliased.id).not.toBe(aliasedUntyped.id);
    expect(namespaced.id).not.toBe(aliased.id);

    const projectOptions = {
      admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js",
    };
    const project = await normalizeProjectModules(
      [{ path: "app/main.tsx", source: aliasedSource }],
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...projectOptions },
    );
    expect(project.files[0]!.imports).toEqual([
      { imported: "createSignal", local: "makeSignal", specifier: "solid-js" },
    ]);
    const printedProject = printProject(project);
    expect(printedProject).toHaveLength(1);
    expect(printedProject[0]!.text).toContain(
      'import { createSignal as makeSignal } from "solid-js";',
    );
    const reparsedProject = await normalizeProjectModules(
      printedProject.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...projectOptions },
    );
    expect(reparsedProject.files[0]!.imports).toEqual(project.files[0]!.imports);
    expect(reparsedProject.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
  });

  test("generic calls retain type imports and typeof namespace.member through print", async () => {
    const graph = await expectRoundTrip(
      [
        'import type { Accessor } from "solid-js";',
        'import * as Solid from "solid-js";',
        "const apply = (value) => value;",
        "const n = apply<Accessor<typeof Solid.createSignal>>(Solid.createSignal);",
        "",
      ].join("\n"),
    );
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain('import type { Accessor } from "solid-js"');
    expect(printed).toContain('import * as Solid from "solid-js"');
    const call = findCalls(graph, "apply")[0]!;
    const text = typeText(expectCallLayout(call).typeArguments[0]!);
    expect(text).toMatch(/Accessor/);
    expect(text).toMatch(/typeof Solid\.createSignal/);
  });

  test("optional and continuous generic ChainCall print type arguments before parentheses", async () => {
    const optional = await expectRoundTrip("const run = (fn) => fn?.<number>(1);\n");
    const optionalCall = findKind(optional, "ChainCall")!;
    const optionalParts = expectCallLayout(optionalCall);
    expect(optionalParts.callee).toBeUndefined();
    expect(optionalParts.runtimeArguments).toHaveLength(1);
    expect(optionalParts.typeArguments.map(typeText)).toEqual(["number"]);
    expect(printModule(optional, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toMatch(
      /fn\?\.<number>\(1\)/,
    );

    const continuous = await expectRoundTrip("const run = (obj) => obj?.fn<string>(1);\n");
    const continuousCall = findKind(continuous, "ChainCall")!;
    expect(continuousCall.atoms[0]).toBe("continuous");
    expect(expectCallLayout(continuousCall).typeArguments.map(typeText)).toEqual(["string"]);
    expect(printModule(continuous, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toMatch(
      /obj\?\.fn<string>\(1\)/,
    );
  });

  test("print maps callee, runtime operands, and type arguments onto their actual child paths", async () => {
    const graph = await expectRoundTrip("const n = f<number, string>(1);\n");
    const decl = graph.children.find((child) => child.kind === "VarDecl")!;
    const call = decl.children[2]!;
    const parts = expectCallLayout(call);
    const printed = printTopLevelDeclWithSites(decl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(siteIdAt(printed, printed.text, "f<")).toBe(parts.callee!.id);
    expect(siteIdAt(printed, printed.text, "1)")).toBe(parts.runtimeArguments[0]!.id);
    // A type argument's innermost node is its type node, inside the `TypeAnn`.
    expect(siteIdAt(printed, printed.text, "number")).toBe(parts.typeArguments[0]!.children[0]!.id);
    expect(siteIdAt(printed, printed.text, "string")).toBe(parts.typeArguments[1]!.children[0]!.id);
  });

  test("dynamic import stays a DynamicImport and refuses type arguments", async () => {
    const graph = await expectRoundTrip('const m = import("./x.js");\n');
    expect(findKind(graph, "DynamicImport")).toBeDefined();
    expect(findKind(graph, "Call")).toBeUndefined();
    await expect(
      normalizeSource('const m = import<number>("./x.js");\n', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
    } satisfies Partial<NormalizeError>);
  });
});

describe("ordinary native primitive bindings", () => {
  test("createSignal is ordinary VarDecl/Call, including prop initializers and options", async () => {
    const graph = await expectRoundTrip(
      [
        'import { createSignal } from "solid-js";',
        "export function Editor(props: { initial: string }) {",
        "  const [draft, setDraft] = createSignal(props.initial);",
        "  const [length] = createSignal(() => draft().length);",
        "  const pair = createSignal(0, { equals: false });",
        "  return draft();",
        "}",
        "",
      ].join("\n"),
    );
    expect(findKind(graph, "SignalDecl")).toBeUndefined();
    const calls = findCalls(graph, "createSignal");
    expect(calls).toHaveLength(3);
    expect(callParts(calls[0]!)!.runtimeArguments).toHaveLength(1);
    expect(callParts(calls[2]!)!.runtimeArguments).toHaveLength(2);
  });

  test("aliased, namespace, helper-returned, spread, and partial forms stay ordinary JS", async () => {
    const source = [
      'import { createSignal as makeSignal, createEffect } from "solid-js";',
      'import * as Solid from "solid-js";',
      "const helper = () => makeSignal(1);",
      "const [fromHelper] = helper();",
      "const [a, ...rest] = Solid.createSignal(0);",
      "createEffect(() => 1, value => value, { render: true });",
      "",
    ].join("\n");
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js",
    });
    const graph = project.files[0]!.nf;
    expect(findKind(graph, "SignalDecl")).toBeUndefined();
    expect(findKind(graph, "EffectDecl")).toBeUndefined();
    expect(findCalls(graph, "makeSignal")).toHaveLength(1);
    expect(findKind(graph, "ExprStmt")).toBeDefined();
  });

  test("bound createEffect with a parameterized callback is an ordinary Call", async () => {
    const graph = await expectRoundTrip(
      [
        'import { createEffect } from "solid-js";',
        "const result = createEffect(() => 1, value => value);",
        "",
      ].join("\n"),
    );
    expect(findKind(graph, "EffectDecl")).toBeUndefined();
    const call = findCalls(graph, "createEffect")[0]!;
    expect(callParts(call)!.runtimeArguments).toHaveLength(2);
  });

  test("direct and imported-alias lifecycle calls retain setup and cleanup callbacks", async () => {
    const graph = await expectRoundTrip(
      [
        'import { onSettled, onCleanup as registerCleanup } from "solid-js";',
        "const settle = onSettled;",
        "onSettled(() => { setup(); return () => dispose(); });",
        "settle(() => { aliasedSetup(); return () => aliasedDispose(); });",
        "registerCleanup(() => release());",
        "",
      ].join("\n"),
    );
    expect(findCalls(graph, "onSettled")).toHaveLength(1);
    expect(findCalls(graph, "settle")).toHaveLength(1);
    expect(findCalls(graph, "registerCleanup")).toHaveLength(1);
    for (const name of ["setup", "dispose", "aliasedSetup", "aliasedDispose", "release"]) {
      expect(findCalls(graph, name), name).toHaveLength(1);
    }
  });

  test("local functions named signal, invocation, or bindAction stay ordinary Call/VarDecl", async () => {
    const graph = await expectRoundTrip(
      [
        "function signal(value) { return value; }",
        "function invocation() { return 1; }",
        "function bindAction(fn) { return fn; }",
        "const n = signal(1);",
        "const result = invocation();",
        "const bound = bindAction(() => 1);",
        "",
      ].join("\n"),
    );
    expect(findKind(graph, "SignalDecl")).toBeUndefined();
    expect(findKind(graph, "MemoDecl")).toBeUndefined();
    expect(findKind(graph, "EffectDecl")).toBeUndefined();
    expect(findCalls(graph, "signal")).toHaveLength(1);
    expect(findCalls(graph, "invocation")).toHaveLength(1);
    expect(findCalls(graph, "bindAction")).toHaveLength(1);
    const nDecl = graph.children.find((child) => child.kind === "VarDecl")!;
    expect(nDecl.children[0]?.kind).toBe("Ident");
    expect(nDecl.children[0]?.atoms[0]).toBe("n");
    expect(nDecl.children[2]?.kind).toBe("Call");
  });

  test("tuple VarDecl binders from createSignal keep both names", async () => {
    const graph = await expectRoundTrip(
      'import { createSignal } from "solid-js";\nconst [draft, setDraft] = createSignal(0);\n',
    );
    const decl = graph.children.find((child) => child.kind === "VarDecl")!;
    expect(decl.children[0]?.kind).toBe("ArrayPattern");
    expect(decl.children[0]?.children.map((child) => child.atoms[0])).toEqual([
      "draft",
      "setDraft",
    ]);
    expect(findKind(graph, "SignalDecl")).toBeUndefined();
  });
});
