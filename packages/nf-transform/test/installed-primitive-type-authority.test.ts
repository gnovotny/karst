/**
 * Checkout-mirror / generated-DTS seam. `typecheckProjectFiles` maps
 * `"solid-js"` to `packages/solid-kernel/types/solid/src/index.d.ts`, not
 * `node_modules`. Installed `solid-js` overload proof lives in
 * `packages/ts-checker/test/installed-primitive-type-authority.test.ts`.
 */
import ts from "@typescript/typescript6";
import { describe, expect, test } from "vitest";

import { emitProjectDialectDts } from "../src/dts";
import { formatDiagnostics, typecheckProjectFiles } from "../src/testing";

const DIALECT = emitProjectDialectDts({
  topicNames: ["catalog", "diagnostics", "storage"],
});

/** Native createEffect plus retired ambient aliases. */
const FORBIDDEN_AMBIENT_NAMES = [
  "createSignal",
  "createMemo",
  "createEffect",
  "effect",
  "onCleanup",
  "entity",
  "t",
] as const;

function declaredValueNames(source: string): ReadonlySet<string> {
  const file = ts.createSourceFile(
    "ambient.d.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      names.add(node.name.text);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

function assertNoPrimitiveAmbients(dts: string): void {
  const names = declaredValueNames(dts);
  for (const name of FORBIDDEN_AMBIENT_NAMES) {
    expect(names, name).not.toContain(name);
  }
  expect(dts).not.toContain('typeof import("solid-js").createSignal');
  expect(dts).not.toContain('typeof import("solid-js").createEffect');
}

describe("checkout-mirror Solid primitive type seam", () => {
  test("ambient name guard treats function and const/any forms as the same leak", () => {
    expect(declaredValueNames("declare function createEffect(): void;\n")).toContain(
      "createEffect",
    );
    expect(declaredValueNames("declare const createEffect: any;\n")).toContain("createEffect");
    expect(declaredValueNames("declare const createSignal: any;\n")).toContain("createSignal");
    expect(declaredValueNames("declare function effect(): void;\n")).toContain("effect");
    expect(declaredValueNames("declare const onCleanup: any;\n")).toContain("onCleanup");
  });

  test("generated dialect DTS omits primitive ambients", () => {
    assertNoPrimitiveAmbients(DIALECT);
    expect(DIALECT).not.toContain("declare function entity");
    expect(DIALECT).not.toContain("declare const t");
  });

  test("generated dialect gives canonical children the installed Solid element type", () => {
    expect(DIALECT).toContain('type Children = import("solid-js").Element;');
    const diagnostics = typecheckProjectFiles(
      [
        {
          path: "app/provider.tsx",
          text: [
            'import { createComponent, createContext } from "solid-js";',
            'const Context = createContext("light");',
            "export function Provider(props: { value: string; children?: Children }) {",
            "  const providerProps = Object.defineProperty(",
            "    { value: props.value, children: null },",
            '    "children",',
            "    { get: () => props.children },",
            "  );",
            "  return createComponent(Context, providerProps);",
            "}",
            "",
          ].join("\n"),
        },
      ],
      DIALECT,
      "karst-children-dialect-",
    );
    expect(diagnostics, formatDiagnostics(diagnostics)).toEqual([]);
  }, 30_000);

  test("unimported primitives are missing names, including native createEffect", () => {
    const files = [
      {
        path: "app/signal.ts",
        text: "const [n, setN] = createSignal(0);\nvoid n; void setN;\n",
        name: "createSignal",
      },
      {
        path: "app/memo.ts",
        text: "const value = createMemo(() => 1);\nvoid value;\n",
        name: "createMemo",
      },
      { path: "app/effect.ts", text: "createEffect(() => 1, () => {});\n", name: "createEffect" },
      { path: "app/retired-effect.ts", text: "effect(() => {});\n", name: "effect" },
      { path: "app/cleanup.ts", text: "onCleanup(() => {});\n", name: "onCleanup" },
      {
        path: "app/store.ts",
        text: "const store = createStore({ a: 1 });\nvoid store;\n",
        name: "createStore",
      },
    ] as const;
    const diagnostics = typecheckProjectFiles(
      files.map(({ path, text }) => ({ path, text })),
      DIALECT,
      "karst-primitive-unimported-",
    );
    expect(diagnostics.every((diagnostic) => diagnostic.code === 2304)).toBe(true);
    expect(diagnostics).toHaveLength(files.length);
    const rendered = formatDiagnostics(diagnostics);
    for (const file of files) {
      expect(rendered).toMatch(new RegExp(`Cannot find name '${file.name}'`));
    }
  }, 30_000);

  test("checkout declaration mirrors typecheck a public imported generic call", () => {
    const diagnostics = typecheckProjectFiles(
      [
        {
          path: "app/mirror-smoke.ts",
          text: [
            'import { createEffect as makeEffect, createOptimistic as makeOptimistic } from "solid-js";',
            "makeEffect<number>(() => 1, (value) => { const n: number = value; void n; });",
            "const [count, setCount] = makeOptimistic<number>(0);",
            "void count; void setCount;",
            "",
          ].join("\n"),
        },
      ],
      DIALECT,
      "karst-primitive-mirror-",
    );
    expect(diagnostics, formatDiagnostics(diagnostics)).toEqual([]);
  }, 30_000);
});
