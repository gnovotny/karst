import { printModule } from "@karst/nf-transform";
import type { NormNode } from "@karst/nf-core";
import { Attr, Element } from "@karst/nf-core/nodes";
import { describe, expect, test } from "vitest";

import { derive } from "../src/module.js";
import { deriveProject } from "../src/project-derive.js";
import { retainedCompiledCallableNodesOf } from "./retained-closure-test-support.js";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";

type Derived = Awaited<ReturnType<typeof derive>>;

function firstElement(node: NormNode): NormNode {
  const pending = [node];
  while (pending.length > 0) {
    const current = pending.shift()!;
    if (current.kind === "Element") return current;
    pending.unshift(...current.children);
  }
  throw new Error("fixture has no element");
}

function attrValue(element: NormNode, name: string): NormNode {
  const attr = Element.is(element)
    ? Element.attrs(element).find((child) => Attr.is(child) && Attr.name(child) === name)
    : undefined;
  const value = attr !== undefined && Attr.is(attr) ? Attr.value(attr) : undefined;
  if (value === undefined) throw new Error(`missing ${name} attribute`);
  return value;
}

function occurrenceNode(
  module: Derived,
  row: {
    readonly occurrence: {
      readonly owner: { readonly localName: string };
      readonly occurrencePath: readonly number[];
    };
  },
): NormNode {
  const owner =
    module.componentNodes.get(row.occurrence.owner.localName)?.nf ??
    module.fnNodes.get(row.occurrence.owner.localName);
  if (owner === undefined) throw new Error("closure owner is absent");
  return row.occurrence.occurrencePath.reduce((node, index) => node.children[index]!, owner);
}

function expectRetainedRead(
  module: Derived,
  occurrence: NormNode,
  dependencyNames: readonly string[],
): void {
  const rows = [...module.admittedClosures.values()].filter(
    (row) =>
      row.occurrence.role === "read" &&
      occurrenceNode(module, row) === occurrence &&
      row.disposition === "retained-compiled",
  );
  expect(rows).toHaveLength(1);
  const row = rows[0]!;
  expect(row.dependencies.map((dependency) => dependency.reference.name).sort()).toEqual(
    [...dependencyNames].sort(),
  );
  expect(
    row.dependencies.every(
      (dependency) =>
        dependency.reference.kind === "call" && dependency.reference.path.length === 0,
    ),
  ).toBe(true);
  expect(row.dependencies.every((dependency) => dependency.resolution.status === "bound")).toBe(
    true,
  );
  expect(row).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    occurrence: { role: "read" },
    deferredSemanticReferences: [],
  });
  expect(occurrenceNode(module, row)).toBe(occurrence);
}

function expectRetainedOccurrences(
  module: Derived,
  values: Readonly<Record<string, NormNode>>,
): void {
  expect(module.liftedNodes.size).toBe(0);
  expect(new Set(module.retainedCompiledExpressions ?? [])).toEqual(new Set(Object.values(values)));
}

describe("class/style derivation", () => {
  test("a zero-argument ordinary helper remains a retained compiled value, while a signal read stays a read edge", async () => {
    const module = await derive(
      [
        'import { createSignal } from "solid-js";',
        'function makeStyle() { return { color: "red" }; }',
        "export function App(props: {}) {",
        '  const [tone, setTone] = createSignal("blue");',
        "  return <div class={tone()} style={makeStyle()} />;",
        "}",
        "",
      ].join("\n"),
    );
    const element = firstElement(module.nf);
    const classCall = attrValue(element, "class");
    const styleCall = attrValue(element, "style");
    expectRetainedOccurrences(module, { class: classCall, style: styleCall });
    expectRetainedRead(module, classCall, ["tone"]);
    expectRetainedRead(module, styleCall, ["makeStyle"]);
  });

  test("lexical resolution retains the shadowing helper instead of borrowing an outer signal", async () => {
    const module = await derive(
      [
        'import { createSignal } from "solid-js";',
        'const [tone, setTone] = createSignal("outer");',
        "export function App(props: {}) {",
        '  function tone() { return "inner"; }',
        "  return <div class={tone()} />;",
        "}",
        "",
      ].join("\n"),
    );
    const element = firstElement(module.nf);
    const classCall = attrValue(element, "class");
    expectRetainedOccurrences(module, { class: classCall });
    expectRetainedRead(module, classCall, ["tone"]);
    expect([...retainedCompiledCallableNodesOf(module)]).toEqual([
      expect.objectContaining({ kind: "FuncDecl", atoms: ["tone"] }),
    ]);
  });

  test("immutable arrow and function-expression helpers retain exact calls and internal signal reads", async () => {
    const module = await derive(
      [
        'import { createSignal } from "solid-js";',
        "export function App(props: {}) {",
        "  const [active, setActive] = createSignal(true);",
        '  const makeClass = () => active() ? "active" : "inactive";',
        "  const makeStyle = function () { return { opacity: active() ? 1 : 0 }; };",
        "  return <button class={makeClass()} title={makeClass()} disabled={active()} style={makeStyle()} />;",
        "}",
        "",
      ].join("\n"),
    );
    const element = firstElement(module.nf);
    const values = {
      class: attrValue(element, "class"),
      title: attrValue(element, "title"),
      disabled: attrValue(element, "disabled"),
      style: attrValue(element, "style"),
    };
    expectRetainedOccurrences(module, values);
    expectRetainedRead(module, values.class, ["makeClass", "active"]);
    expectRetainedRead(module, values.title, ["makeClass", "active"]);
    expectRetainedRead(module, values.disabled, ["active"]);
    expectRetainedRead(module, values.style, ["makeStyle", "active"]);
  });

  test("a nested lexical helper shadow remains compiled in its authored block", async () => {
    const source = [
      'import { createSignal } from "solid-js";',
      'const [tone, setTone] = createSignal("outer");',
      "export function App(props: { nested: boolean }) {",
      "  if (props.nested) {",
      '    function tone() { return "inner"; }',
      "    return <div class={tone()} />;",
      "  }",
      "  return <div />;",
      "}",
      "",
    ].join("\n");
    const module = await derive(source);
    const retained = [...(module.retainedCompiledExpressions ?? [])];

    expect(module.liftedNodes.size).toBe(0);
    expect(retained).toEqual([
      expect.objectContaining({
        kind: "Call",
        children: [
          expect.objectContaining({ kind: "Ident", atoms: ["tone"] }),
          expect.objectContaining({ kind: "Missing" }),
        ],
      }),
    ]);
    expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "function tone()",
    );
    expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "class={tone()}",
    );
  });

  test("destructured and imported function helpers use the retained compiled lane", async () => {
    const destructured = await derive(
      [
        "export function App({ makeStyle }: { makeStyle: () => { color: string } }) {",
        "  return <div style={makeStyle()} />;",
        "}",
        "",
      ].join("\n"),
    );
    const destructuredElement = firstElement(destructured.nf);
    const destructuredStyle = attrValue(destructuredElement, "style");
    expectRetainedOccurrences(destructured, { style: destructuredStyle });
    expectRetainedRead(destructured, destructuredStyle, ["makeStyle"]);

    const project = await deriveProject([
      {
        path: "app/helpers.ts",
        source: 'export function makeClass() { return "p-4"; }\n',
      },
      {
        path: "app/main.tsx",
        source: [
          'import { makeClass } from "./helpers";',
          "export function App(props: {}) { return <div class={makeClass()} />; }",
          "",
        ].join("\n"),
      },
    ]);
    const main = project.files.find((file) => file.path === "app/main.tsx")!;
    const importedElement = firstElement(main.module.nf);
    const importedCall = attrValue(importedElement, "class");
    expectRetainedOccurrences(main.module, { class: importedCall });
    expectRetainedRead(main.module, importedCall, ["makeClass"]);
  });
});
