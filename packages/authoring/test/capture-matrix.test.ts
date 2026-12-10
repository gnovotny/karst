/**
 * Capture-plan conformance matrix — daemon derive layer (retained closure
 * dependencies and project-order identity). Tests-only.
 *
 * Retained compiled client values remain at their authored evaluation site and
 * expose resolved dependency facts; projected/injected rows retain their strict
 * capture and diagnostic controls elsewhere in this matrix.

 */
import { describe, expect, test } from "vitest";
import { memoLiftName, handlerLiftName, isMemoLiftRoot, printModule } from "@karst/nf-transform";
import type { ClosureAnalysisResult, NormNode } from "@karst/nf-core";
import { derive } from "../src/module";
import { deriveProject } from "../src/project-derive";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";

const MAIN = "app/main.tsx";

/** Fixed mint and project goldens for the NF v6 domain (collection options child). */
const STABLE = [
  'import { createSignal } from "solid-js";\nconst factor = 2;',
  "const [count, setCount] = createSignal(1);",
  "const root = <Text onTap={() => setCount(count() + 1)}>{count() * factor}</Text>;",
  "",
].join("\n");
/** A module-declared effect helper: an unbound `effect` read refuses as unbound (#1243). */
const EFFECT = "function effect(run: () => void): () => void { return run; }";
const GOLDEN_C_BARE = "__m_01fc912f551ae9f2074880a9197bce5a";
const GOLDEN_H_BARE = "__h_63706948d43e2ef4bf5d991d8225cf6c";
/** Multi-file golden uses an aliased `import { factor as f }` (imports ARE NF identity). */
const GOLDEN_PROJECT_ID = "prj_1aa20fb1342b2a1637972c24f03e2cba";
type Thrown = {
  readonly code?: string;
  readonly message?: string;
  readonly fault?: string;
  readonly repair?: { readonly id?: string; readonly params?: Record<string, unknown> };
};

/** Primitive: every daemon refusal assertion reaches this exact-code check. */
function expectRefusalCode(err: Thrown, code: string): void {
  expect(
    err.code,
    `exact refuse code ${code} required (non-null); got code=${err.code} msg=${(err.message ?? "").slice(0, 140)}`,
  ).toBe(code);
}

async function tryDerive(
  source: string | { path: string; source: string }[],
  /** Bare cross-file references resolve only through the opt-in repair. */
  autoRepair = false,
): Promise<
  | {
      ok: true;
      admittedClosures: Extract<ClosureAnalysisResult, { readonly status: "admitted" }>[];
      nfPrint?: string;
    }
  | { ok: false; err: Thrown }
> {
  try {
    if (Array.isArray(source)) {
      const p = await deriveProject(source, { routing: undefined, autoRepair });
      const admittedClosures = p.files.flatMap((f) => [...f.module.admittedClosures.values()]);
      return { ok: true, admittedClosures };
    }
    const m = await derive(source);
    return {
      ok: true,
      admittedClosures: [...m.admittedClosures.values()],
      nfPrint: printModule(m.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    };
  } catch (e) {
    return { ok: false, err: e as Thrown };
  }
}

function expectRetainedClosure(r: {
  ok: true;
  admittedClosures: Extract<ClosureAnalysisResult, { readonly status: "admitted" }>[];
}): void {
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.admittedClosures.length).toBeGreaterThanOrEqual(1);
  expect(r.admittedClosures.every((closure) => closure.disposition === "retained-compiled")).toBe(
    true,
  );
}

function expectRetainedDependency(
  r: {
    ok: true;
    admittedClosures: Extract<ClosureAnalysisResult, { readonly status: "admitted" }>[];
  },
  name: string,
): void {
  expectRetainedClosure(r);
  expect(
    r.admittedClosures.some((closure) =>
      closure.dependencies.some((dependency) => dependency.reference.name === name),
    ),
  ).toBe(true);
}

/** A row whose closure is retained with one named dependency. */
type RetainedRow = {
  readonly name: string;
  readonly source: string | { path: string; source: string }[];
  readonly dependency: string;
  readonly autoRepair?: boolean;
};

// ── Capture cross-product ───────────────────────────────────────────────

describe("capture matrix — daemon derive (origin × decl-kind × init × reach)", () => {
  describe("local · capturable → admit", () => {
    test.each<RetainedRow>([
      {
        name: "LIVE: local createSignal Binary lift admits computed",
        source: `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(1);\nconst root = <Text>{count() + 1}</Text>;\n`,
        dependency: "count",
      },
      {
        name: "LIVE: local closed-literal const admits",
        source: `import { createSignal } from "solid-js";
const factor = 2;\nconst [count, setCount] = createSignal(1);\nconst root = <Text>{count() * factor}</Text>;\n`,
        dependency: "factor",
      },
      {
        name: "LIVE: local FuncDecl admits",
        source: `function helper(n: number) { return n + 1; }\nconst root = <Text>{helper(1)}</Text>;\n`,
        dependency: "helper",
      },
      {
        name: "LIVE: local createMemo getter admits",
        source: `import { createMemo } from "solid-js";\nconst valid = createMemo(() => true);\nconst root = <Text>{valid() ? 1 : 0}</Text>;\n`,
        dependency: "valid",
      },
    ])("$name", async ({ source, dependency, autoRepair }) => {
      const r = await tryDerive(source, autoRepair);
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, dependency);
    });

    test("LIVE: genuine handler + ordinary createSignal write path admits handler+computed", async () => {
      const r = await tryDerive(
        [
          'import { createSignal } from "solid-js";\nconst [editing, setEditing] = createSignal(false);',
          "function save() { setEditing(true); }",
          "const root = <Text onTap={() => save()}>{editing() ? 1 : 0}</Text>;",
          "",
        ].join("\n"),
      );
      expect(r.ok).toBe(true);
      if (r.ok) {
        expectRetainedClosure(r);
        expect(r.admittedClosures.some((closure) => closure.occurrence.role === "callable")).toBe(
          true,
        );
        expect(r.admittedClosures.some((closure) => closure.occurrence.role === "read")).toBe(true);
      }
    });

    test("LIVE: effect body free-ref capture of closed-literal admits", async () => {
      // Lift capture is INSIDE the effect body (factor + count). Row fails if
      // ordinary effect capture is broken (would refuse or drop factor).
      const r = await tryDerive(
        [
          'import { createSignal } from "solid-js";\nconst factor = 2;',
          EFFECT,
          "const [count, setCount] = createSignal(0);",
          "const watch = effect(() => { count(); factor; });",
          "const root = <Text>{count() + factor}</Text>;",
          "",
        ].join("\n"),
      );
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "factor");
    });
  });

  describe("local · opaque values → retained compiled admission", () => {
    test.each<RetainedRow>([
      {
        name: "LIVE: local const x = compute() is retained",
        source: [
          "function compute() { return 1; }",
          "const x = compute();",
          "const root = <Text>{x + 0}</Text>;",
          "",
        ].join("\n"),
        dependency: "x",
      },
      {
        name: "LIVE: top-level let is retained",
        source: `let x = 1;\nconst root = <Text>{x + 0}</Text>;\n`,
        dependency: "x",
      },
    ])("$name", async ({ source, dependency, autoRepair }) => {
      const r = await tryDerive(source, autoRepair);
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, dependency);
    });

    // A module-scope JSX const is an ordinary value; reading it is ordinary client code.
    test("LIVE: an Element-init name is an ordinary value", async () => {
      const r = await tryDerive(
        `const view = <Text>hi</Text>;\nconst root = <Text>{view + 0}</Text>;\n`,
      );
      expect(r.ok).toBe(true);
    });
  });

  describe("local · ComponentDecl → retained compiled admission", () => {
    test("LIVE: local ComponentDecl name is retained", async () => {
      const r = await tryDerive(
        [
          "export function Card(props: { label: string }) {",
          "  return <Text>{props.label}</Text>;",
          "}",
          "const root = <Text>{Card + 0}</Text>;",
          "",
        ].join("\n"),
      );
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "Card");
    });
  });

  describe("import / bare-export · capturable → admit", () => {
    test.each<RetainedRow>([
      {
        name: "LIVE: imported ordinary createSignal admits",
        source: [
          {
            path: "app/state.tsx",
            source:
              'import { createSignal } from "solid-js";\nexport const [count, setCount] = createSignal(1);\n',
          },
          {
            path: MAIN,
            source: 'import { count as n } from "./state";\nconst root = <Text>{n() + 1}</Text>;\n',
          },
        ],
        dependency: "n",
      },
      {
        name: "LIVE: imported closed-literal const admits",
        source: [
          { path: "app/lib.tsx", source: "export const factor = 2;\n" },
          {
            path: MAIN,
            source:
              'import { createSignal } from "solid-js";\nimport { factor as f } from "./lib";\nconst [count, setCount] = createSignal(1);\nconst root = <Text>{count() * f}</Text>;\n',
          },
        ],
        dependency: "f",
      },
      {
        name: "LIVE: imported FuncDecl admits",
        source: [
          {
            path: "app/lib.tsx",
            source: "export function helper(n: number) { return n + 1; }\n",
          },
          {
            path: MAIN,
            source: 'import { helper as h } from "./lib";\nconst root = <Text>{h(1)}</Text>;\n',
          },
        ],
        dependency: "h",
      },
      {
        name: "LIVE: cross-file bare-export ordinary createSignal admits (NO import statement)",
        source: [
          {
            path: "app/state.tsx",
            source:
              'import { createSignal } from "solid-js";\nexport const [count, setCount] = createSignal(1);\n',
          },
          { path: MAIN, source: "const root = <Text>{count() + 1}</Text>;\n" },
        ],
        dependency: "count",
        autoRepair: true,
      },
      {
        name: "LIVE: cross-file bare-export FuncDecl admits (NO import)",
        source: [
          {
            path: "app/lib.tsx",
            source: "export function helper(n: number) { return n + 1; }\n",
          },
          { path: MAIN, source: "const root = <Text>{helper(1)}</Text>;\n" },
        ],
        dependency: "helper",
        autoRepair: true,
      },
      {
        name: "LIVE: cross-file bare-export closed-literal const admits (NO import)",
        source: [
          { path: "app/lib.tsx", source: "export const factor = 2;\n" },
          {
            path: MAIN,
            source:
              'import { createSignal } from "solid-js";\nconst [count, setCount] = createSignal(1);\nconst root = <Text>{count() * factor}</Text>;\n',
          },
        ],
        dependency: "factor",
        autoRepair: true,
      },
    ])("$name", async ({ source, dependency, autoRepair }) => {
      const r = await tryDerive(source, autoRepair);
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, dependency);
    });

    test("LIVE: imported handler admits", async () => {
      const r = await tryDerive([
        { path: "app/state.tsx", source: "export function save() {}\n" },
        {
          path: MAIN,
          source:
            'import { save as doSave } from "./state";\nconst root = <Text onTap={() => doSave()} />;\n',
        },
      ]);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expectRetainedClosure(r);
        expect(r.admittedClosures.some((closure) => closure.occurrence.role === "callable")).toBe(
          true,
        );
      }
    });
  });

  describe("import · opaque values → retained compiled admission", () => {
    test("LIVE: foreign export const x = compute() retains the import alias", async () => {
      const r = await tryDerive([
        {
          path: "app/state.tsx",
          source: "function compute(){return 1;}\nexport const x = compute();\n",
        },
        {
          path: MAIN,
          source: 'import { x as fx } from "./state";\nconst root = <Text>{fx + 0}</Text>;\n',
        },
      ]);
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "fx");
    });

    test("LIVE: foreign export let retains the import alias", async () => {
      const r = await tryDerive([
        { path: "app/state.tsx", source: "export let x = 1;\n" },
        {
          path: MAIN,
          source: 'import { x as fx } from "./state";\nconst root = <Text>{fx + 0}</Text>;\n',
        },
      ]);
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "fx");
    });

    test("LIVE: imported ComponentDecl retains the import alias", async () => {
      const r = await tryDerive([
        {
          path: "app/card.tsx",
          source:
            "export function Card(props: { label: string }) { return <Text>{props.label}</Text>; }\n",
        },
        {
          path: MAIN,
          source: 'import { Card as C } from "./card";\nconst root = <Text>{C + 0}</Text>;\n',
        },
      ]);
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "C");
    });

    test("LIVE: imported Element-init const retains the import alias", async () => {
      const r = await tryDerive([
        { path: "app/view.tsx", source: "export const view = <Text>hi</Text>;\n" },
        {
          path: MAIN,
          source: 'import { view as v } from "./view";\nconst root = <Text>{v + 0}</Text>;\n',
        },
      ]);
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "v");
    });

    test("LIVE: bare ComponentDecl free-ref is retained", async () => {
      const r = await tryDerive(
        [
          {
            path: "app/card.tsx",
            source:
              "export function Card(props: { label: string }) { return <Text>{props.label}</Text>; }\n",
          },
          { path: MAIN, source: "const root = <Text>{Card + 0}</Text>;\n" },
        ],
        true,
      );
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "Card");
    });

    test("LIVE: bare Element-init const is retained", async () => {
      const r = await tryDerive(
        [
          { path: "app/view.tsx", source: "export const view = <Text>hi</Text>;\n" },
          { path: MAIN, source: "const root = <Text>{view + 0}</Text>;\n" },
        ],
        true,
      );
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "view");
    });
  });

  describe("reach: transitive via helper", () => {
    test("LIVE: transitive store closure retains helper dependency", async () => {
      const r = await tryDerive(
        [
          'import { createSignal } from "solid-js";\nconst [count, setCount] = createSignal(1);',
          "function helper() { return count(); }",
          "const root = <Text>{helper() + 0}</Text>;",
          "",
        ].join("\n"),
      );
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "count");
    });

    test("LIVE: transitive function closure retains helper dependency", async () => {
      const r = await tryDerive(
        [
          "const factor = 2;",
          "function helper(n: number) { return n * factor; }",
          "const root = <Text>{helper(3)}</Text>;",
          "",
        ].join("\n"),
      );
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "factor");
    });

    test("LIVE: same-file helper closure records the transitive dep x", async () => {
      const r = await tryDerive(
        [
          "function compute() { return 1; }",
          "const x = compute();",
          "function helper() { return x; }",
          "const root = <Text>{helper() + 0}</Text>;",
          "",
        ].join("\n"),
      );
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "x");
    });

    test("LIVE: import-origin transitive helper records dep x", async () => {
      const r = await tryDerive([
        {
          path: "app/state.tsx",
          source:
            "function compute(){return 1;}\nexport const x = compute();\nexport function helper(){ return x; }\n",
        },
        {
          path: MAIN,
          source: 'import { helper as h } from "./state";\nconst root = <Text>{h() + 0}</Text>;\n',
        },
      ]);
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "x");
    });

    test("LIVE: bare-origin transitive helper records dep x", async () => {
      const r = await tryDerive(
        [
          {
            path: "app/state.tsx",
            source:
              "function compute(){return 1;}\nexport const x = compute();\nexport function helper(){ return x; }\n",
          },
          { path: MAIN, source: "const root = <Text>{helper() + 0}</Text>;\n" },
        ],
        true,
      );
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "x");
    });

    // Cross-file owner-private factor remains a dependency of the retained helper.
    test("LIVE: cross-file helper retains private owner factor", async () => {
      const r = await tryDerive([
        {
          path: "app/lib.tsx",
          source: "const factor = 2;\nexport function helper(n: number) { return n * factor; }\n",
        },
        {
          path: MAIN,
          source: 'import { helper as h } from "./lib";\nconst root = <Text>{h(1)}</Text>;\n',
        },
      ]);
      expect(r.ok).toBe(true);
      if (r.ok) expectRetainedDependency(r, "factor");
    });
  });

  describe("template-binder × module-capture (daemon derive pipeline)", () => {
    // Discriminating: binder shadows module `item`, so `item()` remains the
    // callback's ordinary expression. Installed project types own callability.
    test("LIVE: For binder shadows imported item — import control and binder call admit structurally", async () => {
      const state = {
        path: "app/state.tsx",
        source:
          'import { createSignal } from "solid-js";\nexport const [item, setItem] = createSignal(99);\nexport const [items, setItems] = createSignal([1, 2]);\n',
      };
      const importLine = 'import { item as modItem, items as list } from "./state";';

      // Import-alias severance control: modItem ≠ item and modItem() consumes the import.
      const control = await tryDerive([
        state,
        {
          path: MAIN,
          source: `${importLine}\nconst control = <Text>{modItem() + 0}</Text>;\n`,
        },
      ]);
      expect(control.ok).toBe(true);

      // Binder selection must stop resolving through the imported signal.
      const r = await tryDerive([
        state,
        {
          path: MAIN,
          source: [
            importLine,
            'import { For } from "solid-js";',
            "const root = <For each={list()} keyed={(x) => x}>{(modItem) => <Text>{modItem()}</Text>}</For>;",
            "",
          ].join("\n"),
        },
      ]);
      expect(r.ok).toBe(true);
    });

    test("LIVE: For binder shadows bare-export item — binder call admits structurally", async () => {
      const r = await tryDerive(
        [
          {
            path: "app/state.tsx",
            source:
              'import { createSignal } from "solid-js";\nexport const [item, setItem] = createSignal(99);\nexport const [items, setItems] = createSignal([1, 2]);\n',
          },
          {
            path: MAIN,
            source:
              "const root = <For each={items()} keyed={(x) => x}>{(item) => <Text>{item()}</Text>}</For>;\n",
          },
        ],
        true,
      );
      expect(r.ok).toBe(true);
    });
  });
});

describe("top-level declaration plan admission", () => {
  // Ordinary factory Call arguments are not lift bodies. Unbound names inside
  // createMemo/createEffect callbacks are not closure rows unless a retained
  // occurrence reaches them. Unbound names still use the graph diagnostic.
  test("LIVE: top-level handler with non-reserved unbound name refuses exact KST_UNRESOLVED_IDENTIFIER", async () => {
    const r = await tryDerive(
      ["function value() { missingXyz; }", "const root = <Text>x</Text>;", ""].join("\n"),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expectRefusalCode(r.err, "KST_UNRESOLVED_IDENTIFIER");
  });

  test("LIVE: top-level imported createMemo getter is retained", async () => {
    const r = await tryDerive(
      [
        'import { createMemo } from "solid-js";',
        "const value = createMemo(() => 1);",
        "const root = <Text>{value() ? 1 : 0}</Text>;",
        "",
      ].join("\n"),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expectRetainedClosure(r);
  });
});

describe("component-body declaration plan admission", () => {
  test("LIVE: body createMemo captures module closed-literal const", async () => {
    const r = await tryDerive(
      [
        'import { createMemo } from "solid-js";',
        "const factor = 3;",
        "export function Card(props: { label: string }) {",
        "  const value = createMemo(() => factor + 1);",
        "  return <Text>{props.label}{value()}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n"),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.nfPrint).toContain("const value = createMemo(() => factor + 1);");
  });

  test("LIVE: body createMemo captures module FuncDecl", async () => {
    const r = await tryDerive(
      [
        'import { createMemo } from "solid-js";',
        "function plusOne(n: number) { return n + 1; }",
        "export function Card(props: { label: string }) {",
        "  const value = createMemo(() => plusOne(4));",
        "  return <Text>{props.label}{value()}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n"),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.nfPrint).toContain("const value = createMemo(() => plusOne(4));");
  });

  test("LIVE: body store shadows same-name module store", async () => {
    const r = await tryDerive(
      [
        'import { createMemo, createSignal } from "solid-js";\nconst [count, setCount] = createSignal(100);',
        "export function Card(props: { label: string }) {",
        "  const [count, setCount] = createSignal(1);",
        "  const value = createMemo(() => count() + 1);",
        "  return <Text>{props.label}{value()}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n"),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.nfPrint).toContain("const value = createMemo(() => count() + 1);");
  });

  test("LIVE: body handler write-only store capture admits with body identity", async () => {
    const r = await tryDerive(
      [
        'import { createSignal } from "solid-js";\nexport function Card(props: { label: string }) {',
        "  const [count, setCount] = createSignal(0);",
        "  function save() { setCount(7); }",
        "  return <Text>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n"),
    );
    expect(r.ok).toBe(true);
    // The authored one-liner is accepted non-canonical input; the canonical print
    // of a `FuncDecl` breaks its `Block` across lines, which the `createMemo`
    // sibling above does not because its body is an expression Arrow. Asserting
    // the AUTHORED spelling here would be asserting that print is the identity on
    // whitespace, which it is not: canonical print normalizes formatting.
    if (r.ok) expect(r.nfPrint).toContain("function save() {\n    setCount(7);\n  }");
  });

  test("LIVE: body effect const/function capture admits with body identity", async () => {
    const r = await tryDerive(
      [
        'import { createSignal } from "solid-js";\nconst factor = 3;',
        EFFECT,
        "function plusOne(n: number) { return n + 1; }",
        "export function Card(props: { label: string }) {",
        "  const [seen, setSeen] = createSignal(0);",
        "  const watch = effect(() => { setSeen(plusOne(factor)); });",
        "  return <Text>{props.label}{seen()}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n"),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.nfPrint).toContain("const watch = effect(() => {");
      expect(r.nfPrint).toContain("setSeen(plusOne(factor));");
    }
  });

  test("LIVE: body opaque module value is retained with its dependency", async () => {
    const r = await tryDerive(
      [
        "function make() { return 1; }",
        "const dynamic = make();",
        "export function Card(props: { label: string }) {",
        "  return <Text>{props.label}{dynamic + 0}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n"),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expectRetainedDependency(r, "dynamic");
  });
});

// ── Project file-order ──────────────────────────────────────────────────

describe("project file-order — daemon derive identities", () => {
  test("LIVE: same multi-file project order-independent project id + closure identities", async () => {
    const files = [
      { path: "app/a.tsx", source: "export const factor = 2;\n" },
      {
        path: "app/b.tsx",
        source:
          'import { createSignal } from "solid-js";\nimport { factor as f } from "./a";\nconst [count, setCount] = createSignal(1);\nconst root = <Text>{count() * f}</Text>;\n',
      },
    ];
    const p1 = await deriveProject(files);
    const p2 = await deriveProject([files[1]!, files[0]!]);
    expect(p1.id).toBe(p2.id);
    const closures1 = p1.files.flatMap((f) => [...f.module.admittedClosures.keys()]).sort();
    const closures2 = p2.files.flatMap((f) => [...f.module.admittedClosures.keys()]).sort();
    expect(closures1).toEqual(closures2);
  });
});

// ── Stability baselines ─────────────────────────────────────────────────

describe("stability baselines — daemon NF / mints (fixed goldens)", () => {
  test("LIVE: __m_/__h_ mint agrees with graph mint on same NF bodies (fixed goldens)", async () => {
    const m = await derive(STABLE);
    const g = m.nf;
    const findTextChildBinary = (n: NormNode): NormNode | undefined => {
      if (n.kind === "Element") {
        for (const c of n.children) {
          if (c.kind === "Binary" && isMemoLiftRoot(c)) return c;
          if (c.kind !== "Attr") {
            const hit = findTextChildBinary(c);
            if (hit) return hit;
          }
        }
      }
      for (const c of n.children) {
        const hit = findTextChildBinary(c);
        if (hit) return hit;
      }
      return undefined;
    };
    const liftBin = findTextChildBinary(g);
    expect(liftBin).toBeDefined();
    const cBare = await memoLiftName(liftBin!, new Map());
    expect(cBare).toBe(GOLDEN_C_BARE);

    const arrows: NormNode[] = [];
    const walk = (n: NormNode): void => {
      if (
        n.kind === "Attr" &&
        /^on[A-Z]/.test(n.atoms[0] ?? "") &&
        n.children[0]?.kind === "Arrow"
      ) {
        arrows.push(n.children[0]!);
      }
      for (const c of n.children) walk(c);
    };
    walk(g);
    expect(arrows.length).toBe(1);
    const hBare = await handlerLiftName(arrows[0]!, new Map());
    expect(hBare).toBe(GOLDEN_H_BARE);
  });

  test("LIVE: projectIdOf stable — fixed golden", async () => {
    const files = [
      { path: "app/lib.tsx", source: "export const factor = 2;\n" },
      {
        path: MAIN,
        source:
          'import { createSignal } from "solid-js";\nimport { factor as f } from "./lib";\nconst [count, setCount] = createSignal(1);\nconst root = <Text>{count() * f}</Text>;\n',
      },
    ];
    expect((await deriveProject(files)).id).toBe(GOLDEN_PROJECT_ID);
  });
});
