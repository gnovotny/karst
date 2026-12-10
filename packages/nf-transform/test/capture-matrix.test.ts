/**
 * Capture-plan conformance matrix — NF free-ref fence, lift-root classifier
 * congruence, project file-order, identity stability. Tests-only.
 *
 * Normalize admits shape-legal NF; refusals stay KST_INVALID_JSX_ATTRIBUTE_OR_CHILD/KST_UNRESOLVED_IDENTIFIER/KST_UNSUPPORTED_SOURCE_FORM. Capture-closure
 * refusals are daemon-lane KST_INLINE_HANDLER_INVALID — not asserted as graph refuse targets here.
 */
import { describe, expect, test } from "vitest";
import { deepEqualNode, type NormNode } from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import { memoLiftName, handlerLiftName } from "../src/lift-name";
import { isMemoLiftRoot } from "../src/lift-root";
import {
  normalizeSource,
  normalizeProjectModules,
  withSolidCreateSignalImport,
} from "./solid-source";
import { printModule } from "../src/print";
import { projectIdOf } from "../src/project";
import { proto } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const MAIN = "app/main.tsx";
const admitsSolidJs = (specifier: string) => specifier === "solid-js";

/**
 * Fixed goldens; ids re-pinned for the nf-v6 hash domain (collection options child) and for import
 * statements as NF nodes. Deliberate re-baseline requires editing these.
 */
const STABLE_SRC = [
  'import { createSignal } from "solid-js";',
  "const factor = 2;",
  "const [count, setCount] = createSignal(1);",
  "const root = <Text onTap={() => setCount(count() + 1)}>{count() * factor}</Text>;",
  "",
].join("\n");
const GOLDEN_NF_ID = "b3:ed33f9147151d701defac0bc63c2d2af";
const GOLDEN_NF_PRINT =
  'import { createSignal } from "solid-js";\n\n' +
  "const factor = 2;\nconst [count, setCount] = createSignal(1);\nconst root = (\n  <Text onTap={() => setCount(count() + 1)}>\n    {count() * factor}\n  </Text>\n);\n";
const GOLDEN_C_BARE = "__m_01fc912f551ae9f2074880a9197bce5a";
const GOLDEN_H_BARE = "__h_63706948d43e2ef4bf5d991d8225cf6c";
/** Multi-file golden uses an aliased `import { factor as f }` (imports ARE NF identity). */
const GOLDEN_PROJECT_ID = "prj_1aa20fb1342b2a1637972c24f03e2cba";

type ThrownDiag = {
  readonly code?: string;
  readonly message?: string;
  readonly repair?: { readonly id?: string; readonly params?: Record<string, unknown> };
};

/**
 * Exact-code law: refuse assertions require non-null exact `err.code`.
 * Message may be ADDITIONALLY inspected by the caller; never used as the match.
 */
async function expectRefuse(
  source: string | { path: string; source: string }[],
  code: string,
): Promise<ThrownDiag> {
  const thrown = await (
    Array.isArray(source)
      ? normalizeProjectModules(source, {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          admitsVehicleSpecifier: admitsSolidJs,
        })
      : normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS })
  ).then(
    () => undefined,
    (e: unknown) => e as ThrownDiag,
  );
  expect(thrown, `expected refuse ${code}`).toBeDefined();
  const err = thrown!;
  expect(
    err.code,
    `exact refuse code ${code} required (non-null); got code=${err.code} msg=${(err.message ?? "").slice(0, 120)}`,
  ).toBe(code);
  return err;
}

async function expectAdmit(
  source: string | { path: string; source: string }[],
  autoRepair = false,
): Promise<NormNode | Awaited<ReturnType<typeof normalizeProjectModules>>> {
  if (Array.isArray(source)) {
    return normalizeProjectModules(source, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: admitsSolidJs,
      autoRepair,
    });
  }
  return normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
}

function findAll(g: NormNode, kind: string): NormNode[] {
  const out: NormNode[] = [];
  const walk = (n: NormNode): void => {
    if (n.kind === kind) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(g);
  return out;
}

// ── Capture cross-product (graph free-ref fence / shape-legal admit) ────

describe("capture matrix — graph free-ref (origin × decl-kind × init × reach)", () => {
  describe("compiled-handler ambient shadows", () => {
    test("a retained local named Promise remains an authored binding", async () => {
      const graph = await expectAdmit(
        [
          "function compute() { return {}; }",
          "const Promise = compute();",
          "const root = <button onClick={async () => { await Promise; }} />;",
          "",
        ].join("\n"),
      );
      expect(
        printModule(graph as NormNode, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      ).toContain("await Promise");
    });

    test("an imported Promise shadow stays a resolved project binding at graph", async () => {
      const project = await expectAdmit([
        {
          path: "app/state.tsx",
          source: "export let Promise = 1;\n",
        },
        {
          path: MAIN,
          source:
            'import { Promise } from "./state";\nconst root = <button onClick={async () => { await Promise; }} />;\n',
        },
      ]);
      expect(
        "files" in project && project.files.find((file) => file.path === MAIN)?.imports,
      ).toContainEqual(expect.objectContaining({ local: "Promise", imported: "Promise" }));
    });
  });

  describe("local · capturable (LIVE admit)", () => {
    test("LIVE: local createSignal free ref in Binary lift admits", async () => {
      await expectAdmit(
        `import { createSignal } from "solid-js";\nconst [count, setCount] = createSignal(1);\nconst root = <Text>{count() + 1}</Text>;\n`,
      );
    });

    test("LIVE: local closed-literal const capture admits", async () => {
      await expectAdmit(`const factor = 2;\nconst root = <Text>{factor + 0}</Text>;\n`);
    });

    test("LIVE: local FuncDecl capture admits", async () => {
      await expectAdmit(
        `function helper(n: number) { return n + 1; }\nconst root = <Text>{helper(1)}</Text>;\n`,
      );
    });

    test("LIVE: local createMemo getter admits", async () => {
      await expectAdmit(
        `import { createMemo } from "solid-js";\nconst valid = createMemo(() => true);\nconst root = <Text>{valid() ? 1 : 0}</Text>;\n`,
      );
    });

    test("LIVE: local handler write path admits", async () => {
      await expectAdmit(
        [
          'import { createSignal } from "solid-js";',
          "const [editing, setEditing] = createSignal(false);",
          "function save() { setEditing(true); }",
          "const root = <Text onTap={() => save()}>{editing() ? 1 : 0}</Text>;",
          "",
        ].join("\n"),
      );
    });

    test("LIVE: local createEffect coexists with signal lift", async () => {
      await expectAdmit(
        [
          'import { createEffect, createSignal } from "solid-js";',
          "const [count, setCount] = createSignal(0);",
          "const watch = createEffect(() => count(), () => {});",
          "const root = <Text>{count() + 1}</Text>;",
          "",
        ].join("\n"),
      );
    });

    test("LIVE: a local createSignal lookalike remains an authored retained value", async () => {
      const graph = await expectAdmit(
        [
          "function createSignal(value: number) { return [() => value, (next: number) => next] as const; }",
          "const [count, setCount] = createSignal(1);",
          "const root = <Text>{count() + 1}</Text>;",
          "",
        ].join("\n"),
      );
      expect(
        printModule(graph as NormNode, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      ).toContain("function createSignal");
    });

    test("LIVE: an other-package createMemo lookalike remains an authored retained value", async () => {
      const graph = await expectAdmit(
        [
          'import { createMemo } from "other-pkg";',
          "const valid = createMemo(() => true);",
          "const root = <Text>{valid() ? 1 : 0}</Text>;",
          "",
        ].join("\n"),
      );
      expect(
        printModule(graph as NormNode, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      ).toContain("const valid = createMemo(() => true);");
    });
  });

  describe("local · opaque values (LIVE retained admission)", () => {
    test("LIVE: local const x = compute() is retained", async () => {
      await expectAdmit(
        [
          "function compute() { return 1; }",
          "const x = compute();",
          "const root = <Text>{x + 0}</Text>;",
          "",
        ].join("\n"),
      );
    });

    test("LIVE: top-level let is retained", async () => {
      await expectAdmit(`let x = 1;\nconst root = <Text>{x + 0}</Text>;\n`);
    });

    test("LIVE: Element-init name is an ordinary module value", async () => {
      await expectAdmit(`const view = <Text>hi</Text>;\nconst root = <Text>{view}</Text>;\n`);
    });
  });

  describe("local · ComponentDecl (retained compiled admission)", () => {
    test("LIVE: local ComponentDecl free-ref is retained at graph", async () => {
      await expectAdmit(
        [
          "export function Card(props: { label: string }) {",
          "  return <Text>{props.label}</Text>;",
          "}",
          "const root = <Text>{Card + 0}</Text>;",
          "",
        ].join("\n"),
      );
    });
  });

  describe("import · capturable (LIVE admit)", () => {
    test("LIVE: imported signal admits", async () => {
      await expectAdmit([
        {
          path: "app/state.tsx",
          source:
            'import { createSignal } from "solid-js";\nexport const [count, setCount] = createSignal(1);\n',
        },
        {
          path: MAIN,
          source: 'import { count as n } from "./state";\nconst root = <Text>{n() + 1}</Text>;\n',
        },
      ]);
    });

    test("LIVE: imported closed-literal const admits", async () => {
      await expectAdmit([
        { path: "app/lib.tsx", source: "export const factor = 2;\n" },
        {
          path: MAIN,
          source: 'import { factor as f } from "./lib";\nconst root = <Text>{f + 0}</Text>;\n',
        },
      ]);
    });

    test("LIVE: imported FuncDecl admits", async () => {
      await expectAdmit([
        {
          path: "app/lib.tsx",
          source: "export function helper(n: number) { return n + 1; }\n",
        },
        {
          path: MAIN,
          source: 'import { helper as h } from "./lib";\nconst root = <Text>{h(1)}</Text>;\n',
        },
      ]);
    });

    test("LIVE: imported handler admits", async () => {
      await expectAdmit([
        { path: "app/state.tsx", source: "export function save() {}\n" },
        {
          path: MAIN,
          source:
            'import { save as doSave } from "./state";\nconst root = <Text onTap={() => doSave()} />;\n',
        },
      ]);
    });
  });

  describe("import · opaque values (shape-legal graph admission)", () => {
    test("LIVE: foreign export const x = compute() admits at graph (shape-legal)", async () => {
      await expectAdmit([
        {
          path: "app/state.tsx",
          source: "function compute(){return 1;}\nexport const x = compute();\n",
        },
        {
          path: MAIN,
          source: 'import { x as fx } from "./state";\nconst root = <Text>{fx + 0}</Text>;\n',
        },
      ]);
    });

    test("LIVE: foreign export let admits at graph (shape-legal)", async () => {
      await expectAdmit([
        { path: "app/state.tsx", source: "export let x = 1;\n" },
        {
          path: MAIN,
          source: 'import { x as fx } from "./state";\nconst root = <Text>{fx + 0}</Text>;\n',
        },
      ]);
    });

    test("LIVE: imported ComponentDecl free-ref admits at graph (shape-legal)", async () => {
      await expectAdmit([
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
    });

    test("LIVE: imported Element-init const admits at graph (shape-legal)", async () => {
      await expectAdmit([
        { path: "app/view.tsx", source: "export const view = <Text>hi</Text>;\n" },
        {
          path: MAIN,
          source: 'import { view as v } from "./view";\nconst root = <Text>{v + 0}</Text>;\n',
        },
      ]);
    });
  });

  describe("bare-export real pipeline (cross-file, NO authored import)", () => {
    // Session-unique exports join the flat namespace; hybrid resolve
    // synthesizes imports. Same-file `export const count` + local use is local-origin.
    // That synthesis is the opt-in auto-repair, so these cases enable it.
    test("LIVE: cross-file bare-export signal free ref admits (no import statement)", async () => {
      await expectAdmit(
        [
          {
            path: "app/state.tsx",
            source:
              'import { createSignal } from "solid-js";\nexport const [count, setCount] = createSignal(1);\n',
          },
          { path: MAIN, source: "const root = <Text>{count() + 1}</Text>;\n" },
        ],
        true,
      );
    });

    test("LIVE: cross-file bare-export closed-literal const admits (no import)", async () => {
      await expectAdmit(
        [
          { path: "app/lib.tsx", source: "export const factor = 2;\n" },
          { path: MAIN, source: "const root = <Text>{factor + 0}</Text>;\n" },
        ],
        true,
      );
    });

    test("LIVE: cross-file bare-export FuncDecl admits (no import)", async () => {
      await expectAdmit(
        [
          {
            path: "app/lib.tsx",
            source: "export function helper(n: number) { return n + 1; }\n",
          },
          { path: MAIN, source: "const root = <Text>{helper(1)}</Text>;\n" },
        ],
        true,
      );
    });

    test("LIVE: same-file export let is retained", async () => {
      await expectAdmit(`export let x = 1;\nconst root = <Text>{x + 0}</Text>;\n`);
    });

    test("LIVE: bare ComponentDecl free-ref admits at graph (shape-legal)", async () => {
      await expectAdmit(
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
    });

    test("LIVE: bare Element-init const admits at graph (shape-legal cross-file)", async () => {
      await expectAdmit(
        [
          { path: "app/view.tsx", source: "export const view = <Text>hi</Text>;\n" },
          { path: MAIN, source: "const root = <Text>{view + 0}</Text>;\n" },
        ],
        true,
      );
    });
  });

  describe("template-binder × module-capture (real graph pipeline)", () => {
    // Template-item callability lives to the installed Solid type lane.
    // Graph still resolves the binder before a same-spelled module binding;
    // nf-core's capture matrix carries that discriminating resolution proof.
    test("LIVE: For binder/import name collision reaches the installed type lane", async () => {
      const state = {
        path: "app/state.tsx",
        source:
          'import { createSignal } from "solid-js";\nexport const [item, setItem] = createSignal(99);\nexport const [items, setItems] = createSignal([1, 2]);\n',
      };
      const importLine = 'import { item as modItem, items as list } from "./state";';

      // Severance control: local alias modItem ≠ export item, and the control
      // consumes modItem. Deleting the import makes this control stop admitting.
      await expectAdmit([
        state,
        {
          path: MAIN,
          source: `${importLine}\nconst control = <Text>{modItem() + 0}</Text>;\n`,
        },
      ]);

      await expectAdmit([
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
    });

    test("LIVE: For binder/bare-export name collision reaches the installed type lane", async () => {
      await expectAdmit(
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
    });
  });

  describe("reach: transitive via helper (graph admits shape-legal)", () => {
    test("LIVE: same-file helper() + non-capturable dep admits at graph", async () => {
      await expectAdmit(
        [
          "function compute() { return 1; }",
          "const x = compute();",
          "function helper() { return x; }",
          "const root = <Text>{helper() + 0}</Text>;",
          "",
        ].join("\n"),
      );
    });

    test("LIVE: cross-file helper with private owner factor admits at graph", async () => {
      await expectAdmit([
        {
          path: "app/lib.tsx",
          source: "const factor = 2;\nexport function helper(n: number) { return n * factor; }\n",
        },
        {
          path: MAIN,
          source: 'import { helper as h } from "./lib";\nconst root = <Text>{h(1)}</Text>;\n',
        },
      ]);
    });

    test("LIVE: transitive store closure (helper reads signal) admits", async () => {
      await expectAdmit(
        [
          'import { createSignal } from "solid-js";',
          "const [count, setCount] = createSignal(1);",
          "function helper() { return count(); }",
          "const root = <Text>{helper() + 0}</Text>;",
          "",
        ].join("\n"),
      );
    });

    test("LIVE: transitive function closure (helper reads closed-literal) admits", async () => {
      await expectAdmit(
        [
          "const factor = 2;",
          "function helper(n: number) { return n * factor; }",
          "const root = <Text>{helper(3)}</Text>;",
          "",
        ].join("\n"),
      );
    });

    test("LIVE: bare-origin transitive helper dep admits at graph (shape-legal)", async () => {
      // Cross-file bare export of helper whose body reads non-capturable x.
      // Graph admits; the daemon capture closure refuses.
      await expectAdmit(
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
    });
  });
});

// ── Lift classifier shape (hash isMemoLiftRoot) ───

describe("lift classifier — hash shape remains separate from retained admission", () => {
  test("LIVE: multi-arg Call remains retained while hash preserves its lift shape", async () => {
    await expectAdmit(
      [
        "let x = 1;",
        "function add(a: number, b: number) { return a + b; }",
        "const root = <Text>{add(x, 2)}</Text>;",
        "",
      ].join("\n"),
    );

    // Hash side, independently observed on an admitted control of the same
    // multi-arg Call shape.
    const g = await normalizeSource(
      `function add(a: number, b: number) { return a + b; }\nconst root = <Text>{add(1, 2)}</Text>;\n`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const calls = findAll(g, "Call").filter(
      (c) => c.children[0]?.kind === "Ident" && c.children[0].atoms[0] === "add",
    );
    expect(calls.length).toBe(1);
    expect(isMemoLiftRoot(calls[0]!)).toBe(true);
  });

  test("LIVE: constant computed expression admits and is non-lift in hash", async () => {
    // Normalize admits the constant inline; it is never a __m_ lift.
    await expect(
      normalizeSource("const root = <Text>{1 + 2}</Text>;\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toMatchObject({
      kind: "Module",
    });

    // Hash-side decision on the same structural shape, independent of normalize.
    const constant = proto("Binary", ["+"], [proto("NumLit", ["1"]), proto("NumLit", ["2"])]);
    expect(isMemoLiftRoot(constant)).toBe(false);
  });

  /**
   * Pure containers retain their source value while the hash classifier remains
   * independent of the compiled-client retention decision.
   */
  test("pure ObjectLit free Ident is NOT lift-capture-fenced (graph≡hash)", async () => {
    const source = [
      "export function Card(props: { data: { owner: unknown } }) {",
      "  return <Text>x</Text>;",
      "}",
      "function compute() { return 1; }",
      "const m7 = compute();",
      "const root = <Card data={{ owner: m7 }} />;",
      "",
    ].join("\n");
    const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const objs = findAll(g, "ObjectLit");
    expect(objs.length).toBeGreaterThanOrEqual(1);
    for (const o of objs) expect(isMemoLiftRoot(o)).toBe(false);
  });

  test("pure ArrayLit free Ident is NOT lift-capture-fenced (graph≡hash)", async () => {
    const source = [
      "export function Card(props: { items: unknown[] }) {",
      "  return <Text>x</Text>;",
      "}",
      "function compute() { return 1; }",
      "const m7 = compute();",
      "const root = <Card items={[m7]} />;",
      "",
    ].join("\n");
    const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    // Select ONLY the target attribute array `[m7]` (the row's subject).
    const arrs = findAll(g, "ArrayLit").filter((a) =>
      a.children.some((c) => c.kind === "Ident" && c.atoms[0] === "m7"),
    );
    expect(arrs.length).toBe(1);
    for (const a of arrs) expect(isMemoLiftRoot(a)).toBe(false);
  });

  /**
   * Binary remains a lift-shaped hash input, but a retained compiled source
   * occurrence does not require a projected capture recipe.
   */
  test("LIVE: Binary with non-capturable Ident is retained while hash keeps lift shape", async () => {
    await expectAdmit(`let x = 1;\nconst root = <Text>{x + 0}</Text>;\n`);
    // Hash side (admitted capturable control of the same Binary shape class):
    const g = await normalizeSource(
      `const factor = 2;\nconst root = <Text>{factor + 0}</Text>;\n`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const bins = findAll(g, "Binary");
    expect(bins.length).toBeGreaterThanOrEqual(1);
    for (const b of bins) expect(isMemoLiftRoot(b)).toBe(true);
  });
});

// ── Project file-order permutation ──────────────────────────────────────

describe("project file-order permutation", () => {
  const filesAB = [
    { path: "app/a.tsx", source: "export const factor = 2;\n" },
    {
      path: "app/b.tsx",
      source: 'import { factor as f } from "./a";\nconst root = <Text>{f + 0}</Text>;\n',
    },
  ];
  const filesBA = [filesAB[1]!, filesAB[0]!];

  test("LIVE: file order does not change per-file NF ids or print", async () => {
    const p1 = await normalizeProjectModules(filesAB, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: admitsSolidJs,
    });
    const p2 = await normalizeProjectModules(filesBA, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: admitsSolidJs,
    });
    expect(await projectIdOf(p1)).toBe(await projectIdOf(p2));
    for (const f of p1.files) {
      const g2 = p2.files.find((x) => x.path === f.path)!;
      expect(g2, f.path).toBeDefined();
      expect(f.nf.id, f.path).toBe(g2.nf.id);
      expect(printModule(f.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), f.path).toBe(
        printModule(g2.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      );
      expect(deepEqualNode(f.nf, g2.nf), f.path).toBe(true);
    }
  });
});

// ── Stability baselines (must be green NOW) ─────────────────────────────

describe("stability baselines — NF / mints (fixed goldens)", () => {
  test("LIVE: NF print round-trip matches fixed golden bytes", async () => {
    const g1 = await normalizeSource(STABLE_SRC, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(g1.id).toBe(GOLDEN_NF_ID);
    expect(printModule(g1, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(GOLDEN_NF_PRINT);
    const g2 = await normalizeSource(
      withSolidCreateSignalImport(printModule(g1, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(g2, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(GOLDEN_NF_PRINT);
    expect(deepEqualNode(g1, g2)).toBe(true);
  });

  test("LIVE: module content id is the fixed golden", async () => {
    const g1 = await normalizeSource(STABLE_SRC, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const g2 = await normalizeSource(STABLE_SRC, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(g1.id).toBe(GOLDEN_NF_ID);
    expect(g2.id).toBe(GOLDEN_NF_ID);
  });

  test("LIVE: project id is the fixed golden for the multi-file set", async () => {
    const files = [
      { path: "app/lib.tsx", source: "export const factor = 2;\n" },
      {
        path: MAIN,
        source:
          'import { createSignal } from "solid-js";\nimport { factor as f } from "./lib";\nconst [count, setCount] = createSignal(1);\nconst root = <Text>{count() * f}</Text>;\n',
      },
    ];
    const p1 = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: admitsSolidJs,
    });
    const p2 = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: admitsSolidJs,
    });
    expect(await projectIdOf(p1)).toBe(GOLDEN_PROJECT_ID);
    expect(await projectIdOf(p2)).toBe(GOLDEN_PROJECT_ID);
  });

  test("LIVE: __m_ / __h_ mint identities are the fixed goldens", async () => {
    const g = await normalizeSource(STABLE_SRC, { catalogRecords: EMPTY_CATALOG_RECORDS });
    // Text-child Binary (memo lift), not the Binary nested under onTap.
    const findTextChildBinary = (n: NormNode): NormNode | undefined => {
      if (Element.is(n)) {
        for (const c of Element.content(n)) {
          if (c.kind === "Binary" && isMemoLiftRoot(c)) return c;
          const hit = findTextChildBinary(c);
          if (hit) return hit;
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

  test("LIVE: __pm_ / __pc_ / __m_ / __h_ / __t_ authored prefixes refuse at NF (fence)", async () => {
    for (const prefix of ["__pm_", "__pc_", "__m_", "__h_", "__t_"] as const) {
      const name = `${prefix}0`;
      await expectRefuse(
        `const ${name} = 1;\nconst root = <Text>{${name} + 0}</Text>;\n`,
        "KST_RESERVED_BINDING_NAME",
      );
    }
  });
});

describe("pinned open-client ambients at the free-ref fence", () => {
  test("JSON.stringify of a memo read admits and round-trips", async () => {
    const g = (await expectAdmit(`
import { createMemo } from "solid-js";
export function App() {
  const rows = createMemo(() => [{ title: "a" }]);
  return <Text>{JSON.stringify(rows())}</Text>;
}
`)) as Awaited<ReturnType<typeof normalizeSource>>;
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "JSON.stringify(rows())",
    );
    const project = await normalizeProjectModules(
      // The import statement is an NF node and prints with the module.
      [{ path: MAIN, source: printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }) }],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: admitsSolidJs },
    );
    expect(project.files[0]!.nf.kind).toBe("Module");
  });

  test("an unknown global in the same child position still refuses KST_UNRESOLVED_IDENTIFIER", async () => {
    const refusal = await expectRefuse(
      `
import { createMemo } from "solid-js";
export function App() {
  const rows = createMemo(() => [{ title: "a" }]);
  return <Text>{NotAGlobal.stringify(rows())}</Text>;
}
`,
      "KST_UNRESOLVED_IDENTIFIER",
    );
    expect(refusal.repair).toEqual({
      id: "declare-element-reference",
      params: { name: "NotAGlobal" },
    });
  });

  describe("pinned open-client ambient shadows", () => {
    test("a retained local named JSON remains an authored binding", async () => {
      const graph = await expectAdmit(
        [
          "function compute() { return {}; }",
          "const JSON = compute();",
          "const root = <Text>{JSON + 0}</Text>;",
          "",
        ].join("\n"),
      );
      expect(
        printModule(graph as NormNode, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      ).toContain("const JSON = compute();");
    });

    test("a retained local named Math remains an authored binding", async () => {
      const graph = await expectAdmit(
        [
          "function compute() { return {}; }",
          "const Math = compute();",
          "const root = <Text>{Math + 0}</Text>;",
          "",
        ].join("\n"),
      );
      expect(
        printModule(graph as NormNode, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      ).toContain("const Math = compute();");
    });

    test("an imported JSON shadow stays a resolved project binding at graph", async () => {
      const project = await expectAdmit([
        {
          path: "app/state.tsx",
          source: "export let JSON = 1;\n",
        },
        {
          path: MAIN,
          source: 'import { JSON } from "./state";\nconst root = <Text>{JSON + 0}</Text>;\n',
        },
      ]);
      expect(
        "files" in project && project.files.find((file) => file.path === MAIN)?.imports,
      ).toContainEqual(expect.objectContaining({ local: "JSON", imported: "JSON" }));
    });
  });
});

describe("pinned open-client HTMLInputElement at the free-ref fence", () => {
  test("instanceof HTMLInputElement of a prop read admits and does not mint a capture", async () => {
    const g = (await expectAdmit(`
export function App(props: { value: unknown }) {
  return <Text>{props.value instanceof HTMLInputElement}</Text>;
}
`)) as Awaited<ReturnType<typeof normalizeSource>>;
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "props.value instanceof HTMLInputElement",
    );
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain("__pc_");
  });

  test("a retained local named HTMLInputElement remains an authored constructor binding", async () => {
    const graph = await expectAdmit(
      [
        "function compute() { return {}; }",
        "const HTMLInputElement = compute();",
        "const root = <Text>{HTMLInputElement + 0}</Text>;",
        "",
      ].join("\n"),
    );
    expect(
      printModule(graph as NormNode, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    ).toContain("const HTMLInputElement = compute();");
  });
});

describe("open-client browser globals in component-local functions", () => {
  test("ordinary Window values admit where the browser and the type checker resolve them", async () => {
    await expectAdmit(`
export function Remove() {
  function go() {
    if (!confirm("Remove?")) return;
    localStorage.setItem("removed", String(parseInt("1", 10)));
    setTimeout(() => { location.href = "/"; }, 0);
  }
  return <button onClick={go}>Remove</button>;
}
`);
  });

  test("an unknown name in a local function refuses KST_UNRESOLVED_IDENTIFIER naming the function and the documented repair", async () => {
    const source = `export function Remove() {
  function go() { notABrowserGlobal("x"); }
  return <button onClick={go}>Remove</button>;
}
`;
    const single = await expectRefuse(source, "KST_UNRESOLVED_IDENTIFIER");
    expect(single.message).toContain("unresolved identifier notABrowserGlobal in function go");
    expect(single.repair).toEqual({
      id: "declare-element-reference",
      params: { name: "notABrowserGlobal" },
    });

    const project = await expectRefuse([{ path: MAIN, source }], "KST_UNRESOLVED_IDENTIFIER");
    const start = source.indexOf("notABrowserGlobal");
    expect(project.repair).toMatchObject({
      id: "declare-element-reference",
      params: {
        name: "notABrowserGlobal",
        candidateFile: MAIN,
        candidateStart: start,
        candidateEnd: start + "notABrowserGlobal".length,
      },
    });
  });
});

describe("Relaxed ambient names at the free-ref fence", () => {
  const PROGRAM = "karst-programs/demo/Main.tsx";
  const programAmbient = {
    modulePaths: new Set([PROGRAM]),
    names: new Set(["process", "location", "console"]),
  };
  // `process` is a relaxed ambient row the pinned set lacks.
  const source =
    "export function View() { return <b title={process.env.X}>{location.href}</b>; }\n";
  const refusalCode = (run: Promise<unknown>) =>
    run.then(
      () => undefined,
      (error: { code?: string }) => error.code,
    );

  test("a program module admits a relaxed ambient name the pinned set lacks", async () => {
    const project = await normalizeProjectModules([{ path: PROGRAM, source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: admitsSolidJs,
      programAmbient,
    });
    expect(project.files[0]!.nf.kind).toBe("Module");
  });

  test("a program module refuses a pinned name the program table lacks", async () => {
    const pinnedOnly =
      "export function View(props: { v: unknown }) { return <b>{props.v instanceof HTMLInputElement}</b>; }\n";
    expect(
      await refusalCode(
        normalizeProjectModules([{ path: PROGRAM, source: pinnedOnly }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          admitsVehicleSpecifier: admitsSolidJs,
          programAmbient,
        }),
      ),
    ).toBe("KST_UNRESOLVED_IDENTIFIER");
  });

  test("application modules keep the pinned set, with or without the program option", async () => {
    for (const options of [
      { admitsVehicleSpecifier: admitsSolidJs },
      { admitsVehicleSpecifier: admitsSolidJs, programAmbient },
    ]) {
      expect(
        await refusalCode(
          normalizeProjectModules([{ path: MAIN, source }], {
            catalogRecords: EMPTY_CATALOG_RECORDS,
            ...options,
          }),
        ),
      ).toBe("KST_UNRESOLVED_IDENTIFIER");
    }
  });
});
