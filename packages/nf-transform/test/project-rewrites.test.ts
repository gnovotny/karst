import ts from "@typescript/typescript6";
import { relaxedAmbientNames, type NormNode } from "@karst/nf-core";
import { describe, expect, test, vi } from "vitest";

import { normalizeProjectModules, projectIdOf } from "../src/project";
import { printProject } from "../src/print-project";
import {
  applyProjectRewriteSourceEdits,
  collectUnboundComponentTags,
  createSourceBindingIndex,
  planKnownImportRewrites,
  planPreparseRewrites,
  projectRewriteSourceEdits,
  type ProjectRewrite,
} from "../src/project-rewrites";
import { enforceSourceAstDepthFromMeasuredBytes } from "../src/source-ast-depth";
import { sourceScanOf, type SourceScan } from "../src/source-scan";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

// These cases exercise the import repair roster itself, so auto-repair is enabled
// explicitly (the default is off; see the "with auto-repair off" cases).
const vehicleOptions = {
  admitsVehicleSpecifier: () => true,
  autoRepair: true,
};

function containsKind(node: NormNode, kind: string): boolean {
  return node.kind === kind || node.children.some((child) => containsKind(child, kind));
}

test("repairs a missing exact createSignal import after ordinary lowering", async () => {
  const source = [
    "const [count, setCount] = createSignal(0);",
    "export function read() { return count(); }",
    "export function retainType(value: typeof createSignal) { return value; }",
    "",
  ].join("\n");
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...vehicleOptions,
  });

  expect(project.autofixCount).toBe(1);
  expect(project.rewrites).toEqual([
    {
      kind: "import",
      rule: "missing-import",
      path: "app/main.tsx",
      source: "solid-known",
      binding: {
        local: "createSignal",
        imported: "createSignal",
        specifier: "solid-js",
      },
    },
  ]);
  const printed = printProject(project);
  expect(printed[0]!.text).toContain('import { createSignal } from "solid-js";');

  const reparsed = await normalizeProjectModules(
    printed.map((file) => ({ path: file.path, source: file.text })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...vehicleOptions },
  );
  expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
});

test("repairs a missing createMemo import from an ordinary call reference", async () => {
  const source = [
    "const doubled = createMemo(() => 2);",
    "export function read() { return doubled(); }",
    "",
  ].join("\n");
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...vehicleOptions,
  });

  expect(project.autofixCount).toBe(1);
  const doubled = project.files[0]!.nf.children.find(
    (node) => node.kind === "VarDecl" && node.children[0]?.atoms[0] === "doubled",
  );
  expect(doubled?.kind).toBe("VarDecl");
  expect(doubled === undefined ? false : containsKind(doubled, "Call")).toBe(true);
  expect(project.rewrites).toEqual([
    {
      kind: "import",
      rule: "missing-import",
      path: "app/main.tsx",
      source: "solid-known",
      binding: {
        local: "createMemo",
        imported: "createMemo",
        specifier: "solid-js",
      },
    },
  ]);
  const printed = printProject(project);
  expect(printed[0]!.text).toContain('import { createMemo } from "solid-js";');

  const reparsed = await normalizeProjectModules(
    printed.map((file) => ({ path: file.path, source: file.text })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...vehicleOptions },
  );
  expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
});

test("repairs a missing component-local createMemo import", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: [
          "export function Panel(props: {}) {",
          "  const value = createMemo(() => 1);",
          "  return <div>{value()}</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...vehicleOptions },
  );

  expect(containsKind(project.files[0]!.nf, "MemoDecl")).toBe(false);
  expect(printProject(project)[0]!.text).toContain('import { createMemo } from "solid-js";');
});

test("repairs createMemo at an unbound site despite a sibling parameter shadow", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: [
          "function local(createMemo: unknown) { return createMemo; }",
          "const value = createMemo(() => 1);",
          "",
        ].join("\n"),
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...vehicleOptions },
  );

  expect(project.rewrites).toContainEqual({
    kind: "import",
    rule: "missing-import",
    path: "app/main.tsx",
    source: "solid-known",
    binding: {
      local: "createMemo",
      imported: "createMemo",
      specifier: "solid-js",
    },
  });
  expect(containsKind(project.files[0]!.nf, "MemoDecl")).toBe(false);
});

test("repairs primitive imports independently of call and binding shape", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: [
          "const signalFactory = createSignal;",
          "const retainedPair = signalFactory(0);",
          "const [read] = createSignal(1);",
          "function makeMemo() { return createMemo(() => read()); }",
          "createMemo(() => retainedPair[0]());",
          "",
        ].join("\n"),
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...vehicleOptions },
  );

  expect(project.rewrites.filter((rewrite) => rewrite.kind === "import")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        binding: expect.objectContaining({ local: "createMemo", specifier: "solid-js" }),
      }),
      expect.objectContaining({
        binding: expect.objectContaining({ local: "createSignal", specifier: "solid-js" }),
      }),
    ]),
  );
  const printed = printProject(project)[0]!.text;
  expect(printed).toContain('import { createMemo, createSignal } from "solid-js";');
  expect(containsKind(project.files[0]!.nf, "SignalDecl")).toBe(false);
  expect(containsKind(project.files[0]!.nf, "MemoDecl")).toBe(false);
});

test("repairs lazy createMemo before checking a callback capture of a later const", async () => {
  const source = [
    "export function App(props: {}) {",
    "  const value = createMemo(() => later, { lazy: true });",
    "  const later = 1;",
    "  return <div>{value()}</div>;",
    "}",
    "",
  ].join("\n");
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...vehicleOptions,
  });

  expect(project.rewrites).toContainEqual(
    expect.objectContaining({
      kind: "import",
      source: "solid-known",
      binding: expect.objectContaining({ local: "createMemo", specifier: "solid-js" }),
    }),
  );
  const printed = printProject(project);
  const reparsed = await normalizeProjectModules(
    printed.map((file) => ({ path: file.path, source: file.text })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...vehicleOptions },
  );
  expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
});

test("repairs createSignal before validating a Show read slot", async () => {
  const source = [
    "export function App(props: {}) {",
    "  const [visible] = createSignal(true);",
    "  return <Show when={visible()}><div /></Show>;",
    "}",
    "",
  ].join("\n");
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...vehicleOptions,
  });

  expect(project.rewrites.filter((rewrite) => rewrite.kind === "import")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: "solid-known",
        binding: expect.objectContaining({ local: "Show", specifier: "solid-js" }),
      }),
      expect.objectContaining({
        source: "solid-known",
        binding: expect.objectContaining({ local: "createSignal", specifier: "solid-js" }),
      }),
    ]),
  );
  const printed = printProject(project);
  const reparsed = await normalizeProjectModules(
    printed.map((file) => ({ path: file.path, source: file.text })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...vehicleOptions },
  );
  expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
});

test.each([
  [
    "later lexical declaration",
    "const value = createMemo(() => 1); const createMemo = (callback: () => number) => callback;\n",
  ],
  ["foreign import", 'import { createSignal } from "other"; const value = createSignal(1);\n'],
] as const)("does not repair a primitive-like %s", async (_label, source) => {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...vehicleOptions,
  });

  expect(project.rewrites).not.toContainEqual(
    expect.objectContaining({
      kind: "import",
      source: "solid-known",
    }),
  );
  expect(printProject(project)[0]!.text).not.toContain('from "solid-js"');
});

test("does not assign primitive imports in the preparse rewrite roster", () => {
  const sourceFile = ts.createSourceFile(
    "app/main.tsx",
    "const [value] = createSignal(1); const memo = createMemo(() => value());\n",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const bindings = createSourceBindingIndex([sourceFile]);

  expect(
    planPreparseRewrites("app/main.tsx", sourceFile, {
      allowSolidImports: true,
      bindings,
    }),
  ).toEqual({ rewrites: [] });
});

test.each([
  {
    name: "createMemo",
    provider: "export function createMemo(callback: () => number) { return callback; }\n",
    consumer: "const value = createMemo(() => 1);\n",
  },
  {
    name: "createSignal",
    provider:
      "export function createSignal(value: number) { return [() => value, (next: number) => next]; }\n",
    consumer: "const [value, setValue] = createSignal(1);\n",
  },
] as const)("prefers a project-exported $name over Solid", async ({ name, provider, consumer }) => {
  const project = await normalizeProjectModules(
    [
      { path: "app/main.tsx", source: consumer },
      { path: "app/primitives.ts", source: provider },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...vehicleOptions },
  );

  expect(project.files[0]!.imports).toContainEqual({
    local: name,
    imported: name,
    specifier: "./primitives.ts",
  });
  expect(project.files[0]!.imports).not.toContainEqual(
    expect.objectContaining({
      local: name,
      specifier: "solid-js",
    }),
  );
  expect(project.rewrites).toContainEqual(
    expect.objectContaining({
      kind: "import",
      path: "app/main.tsx",
      source: "project-export",
    }),
  );
});

test("records className canonicalization in the project rewrite journal", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: 'const root = <div className="p-4"><span id="label" className="bold" /></div>;\n',
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );

  expect(project.autofixCount).toBe(0);
  expect(project.rewrites).toEqual([
    {
      kind: "attribute-alias",
      rule: "className-to-class",
      path: "app/main.tsx",
      occurrences: 2,
    },
  ]);
  expect(printProject(project)[0]!.text).not.toContain("className");
});

test("repairs exact Solid platform and catalog imports from fixed membership", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: [
          'const classes = cn("p-4");',
          "const cleanup = onCleanup;",
          "export function App(props: {}) {",
          "  return <Loading><Button class={classes}>Save</Button></Loading>;",
          "}",
          "",
        ].join("\n"),
      },
    ],
    {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...vehicleOptions,
      authorImportableMembership: new Map([["karst/catalog", new Set(["Button", "cn"])]]),
    },
  );

  expect(project.autofixCount).toBe(4);
  expect(project.files[0]!.imports).toEqual(
    expect.arrayContaining([
      { local: "Loading", imported: "Loading", specifier: "solid-js" },
      { local: "onCleanup", imported: "onCleanup", specifier: "solid-js" },
      { local: "Button", imported: "Button", specifier: "karst/catalog" },
      { local: "cn", imported: "cn", specifier: "karst/catalog" },
    ]),
  );
  const printed = printProject(project)[0]!.text;
  expect(printed).toContain('import { Loading, onCleanup } from "solid-js";');
  expect(printed).toContain('import { Button, cn } from "karst/catalog";');
});

test("journals the existing unique project-export import repair", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.ts",
        source: "export function label() { return formatLabel(); }\n",
      },
      {
        path: "app/format.ts",
        source: 'export function formatLabel() { return "ready"; }\n',
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS, autoRepair: true },
  );

  expect(project.rewrites).toContainEqual({
    kind: "import",
    rule: "missing-import",
    path: "app/main.ts",
    source: "project-export",
    binding: {
      local: "formatLabel",
      imported: "formatLabel",
      specifier: "./format",
    },
  });
});

// Globals never rebind (#1243): a free read of a global is offered to no provider, so it keeps
// reading the global whatever another module exports, with auto-repair on or off. The globals are
// the union of every table that admits a free read: `isKnownGlobal` (`confirm`, `fetch`, `focus`),
// the Node server tier (`process`, `escape`, `Function`) and the relaxed ambient table, which
// program modules read (`process`).
const GLOBAL_READS = [
  {
    label: "browser globals",
    reader:
      'export function ask() { return confirm("ok") && focus === focus && fetch === fetch; }\n',
    exporters: [
      "export function confirm() { return true; }\n",
      "export const fetch = 1;\n",
      "export const fetch = 2;\n",
    ],
    program: false,
  },
  {
    label: '"use esm" process',
    reader: '"use esm";\nexport function ask() { return process.env.X; }\n',
    exporters: ["export function process() { return 1; }\n"],
    program: false,
  },
  {
    label: '"use esm" "use server" escape and Function',
    reader:
      '"use esm";\nexport async function ask() { "use server"; return escape("a") + String(Function); }\n',
    exporters: ["export function escape() { return 1; }\nexport const Function = 1;\n"],
    program: false,
  },
  {
    label: "Program process",
    reader: 'export function ask() { return confirm("ok") && process.env.X; }\n',
    exporters: ["export function confirm() { return true; }\nexport const process = 1;\n"],
    program: true,
  },
] as const;

describe.each(GLOBAL_READS)("offers no provider for a free read of $label", (row) => {
  test.each([true, false])("auto-repair %s", async (autoRepair) => {
    const project = await normalizeProjectModules(
      [
        { path: "app/main.ts", source: row.reader },
        ...row.exporters.map((source, index) => ({ path: `app/e${index}.ts`, source })),
      ],
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
        authorImportableMembership: new Map([["karst/catalog", new Set(["focus"])]]),
        autoRepair,
        ...(row.program
          ? {
              programAmbient: {
                modulePaths: new Set(["app/main.ts"]),
                names: relaxedAmbientNames(),
              },
            }
          : {}),
      },
    );
    expect(project.rewrites).toEqual([]);
    expect(project.files.find((file) => file.path === "app/main.ts")!.imports).toEqual([]);
  });
});

// Node 26 defines `localStorage`; Node 24 does not. Server code admits only globals every supported
// Node defines, so the read refuses on every host.
test("a server body's read of a Node-26-only global refuses on every host", async () => {
  await expect(
    normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: 'export async function load() { "use server"; return localStorage.length; }\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IDENTIFIER",
    message: expect.stringContaining("unresolved identifier localStorage in server function load"),
    repair: { id: "declare-element-reference", params: { name: "localStorage" } },
  });
});

// A member tag reads its head as a value: unbound it refuses, and a project export is offered.
test("a JSX member tag's head is a free read", async () => {
  const main = {
    path: "app/main.tsx",
    source: "export function App() { return <zz.Foo />; }\n",
  };
  await expect(
    normalizeProjectModules([main], { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IDENTIFIER",
    repair: { id: "declare-element-reference", params: { name: "zz" } },
  });
  const provider = {
    path: "app/zz.tsx",
    source: "function Foo() { return <i />; }\nexport const zz = { Foo };\n",
  };
  const project = await normalizeProjectModules([main, provider], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    autoRepair: true,
  });
  expect(project.files.find((file) => file.path === main.path)!.imports).toEqual([
    { local: "zz", imported: "zz", specifier: "./zz.tsx" },
  ]);
});

// A name no table admits as a global (`status`, a deprecated DOM global) is still offered.
test.each([true, false])(
  "offers a provider for a free read outside every global table (auto-repair %s)",
  async (autoRepair) => {
    const run = normalizeProjectModules(
      [
        { path: "app/main.ts", source: "export function ask() { return status; }\n" },
        { path: "app/a.ts", source: "export const status = 1;\n" },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true, autoRepair },
    );
    if (!autoRepair) {
      await expect(run).rejects.toMatchObject({
        code: "KST_UNRESOLVED_IMPORT",
        repair: {
          id: "fix-import",
          params: expect.objectContaining({ name: "status", candidates: ["./a#status"] }),
        },
      });
      return;
    }
    expect((await run).files.find((file) => file.path === "app/main.ts")!.imports).toEqual([
      { local: "status", imported: "status", specifier: "./a.ts" },
    ]);
  },
);

test("leaves a known name unresolved when two packages claim it", () => {
  expect(
    planKnownImportRewrites({
      freeReferences: ["onCleanup"],
      componentTags: [],
      boundNames: new Set(),
      projectExportNames: new Set(),
      allowSolidImports: true,
      catalogMembership: new Set(["onCleanup"]),
    }),
  ).toEqual([]);
});

test("imports a platform tag only from solid-js, whatever the catalog lists", () => {
  // `<Switch>` renders Solid's control, and a catalog import of the name refuses KST_RESERVED_BINDING_NAME.
  expect(
    planKnownImportRewrites({
      freeReferences: [],
      componentTags: ["Switch"],
      boundNames: new Set(),
      projectExportNames: new Set(),
      allowSolidImports: true,
      catalogMembership: new Set(["Switch"]),
    }),
  ).toEqual([
    {
      binding: { local: "Switch", imported: "Switch", specifier: "solid-js" },
      source: "solid-known",
    },
  ]);
});

test("refuses a value repair whose local a type-only import already binds", async () => {
  // The repair inserts its own import statement; beside `import type { Button }` that
  // statement would bind `Button` twice, so the author changes the import instead.
  await expect(
    normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: [
            'import type { Button } from "karst/catalog";',
            "type Props = { component: Button };",
            "export function App(props: Props) { return <Button />; }",
            "",
          ].join("\n"),
        },
      ],
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...vehicleOptions,
        authorImportableMembership: new Map([["karst/catalog", new Set(["Button"])]]),
      },
    ),
  ).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IMPORT",
    message: expect.stringContaining("conflicts with its type import"),
    repair: {
      id: "fix-import",
      params: { name: "Button", candidates: ["karst/catalog#Button"] },
    },
  });
});

test.each(["createMemo", "createSignal"])(
  "offers %s as an ordinary known Solid value import",
  (name) => {
    expect(
      planKnownImportRewrites({
        freeReferences: [name],
        componentTags: [],
        boundNames: new Set(),
        projectExportNames: new Set(),
        allowSolidImports: true,
      }),
    ).toEqual([
      {
        source: "solid-known",
        binding: {
          local: name,
          imported: name,
          specifier: "solid-js",
        },
      },
    ]);
  },
);

describe("source binding queries", () => {
  const parse = (source: string) =>
    ts.createSourceFile(
      "app/bindings.tsx",
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
  /** Call heads named `name`, in source order. */
  const calls = (sourceFile: ts.SourceFile, name: string): ts.Identifier[] => {
    const found: ts.Identifier[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        if (node.expression.text === name) found.push(node.expression);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return found;
  };
  const checkersBuilt = (query: () => void): number => {
    let built = 0;
    const host = globalThis as Record<string, unknown>;
    const previous = host.__karstWorkSinkV1;
    host.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "nf.source-bindings.checkers") built += amount;
      },
      span: () => {},
      mark: () => {},
    };
    try {
      query();
    } finally {
      host.__karstWorkSinkV1 = previous;
    }
    return built;
  };

  test("the depth guard records the scan a standalone walk reads", () => {
    const source = [
      'import Default, { Button as Imported, type Shape } from "karst/catalog";',
      'import * as Controls from "solid-js";',
      "enum Mode { A, B = A }",
      "type Alias<T> = { [K in keyof T]: T[K] };",
      "const [first, { second = 1, ...rest }] = [0, {}];",
      "export function App({ label }: { label: string }, ...more: unknown[]) {",
      "  const local = function named() { return class Inner {}; };",
      "  try { local(); } catch (error) { for (const item of more) void item; }",
      '  return <div className="a"><Imported className={label} /><Controls.Show /><Missing /></div>;',
      "}",
    ].join("\n");
    const summary = (scan: SourceScan) => ({
      classNameSpans: scan.classNameSpans,
      componentTags: scan.componentTags.map((tag) => tag.text),
      declaredNames: [...scan.declaredNames]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, entry]) => [
          name,
          entry.count,
          entry.moduleDeclaration === undefined
            ? undefined
            : ts.SyntaxKind[entry.moduleDeclaration.kind],
          entry.imported,
        ]),
      identifiers: scan.identifiers.map((identifier) => [identifier.text, identifier.pos]),
    });
    const guarded = enforceSourceAstDepthFromMeasuredBytes(
      source,
      source.length,
      "app/a.tsx",
      true,
    ).sf;
    const walked = summary(sourceScanOf(parse(source)));
    expect(summary(sourceScanOf(guarded))).toEqual(walked);
    expect(walked.componentTags).toEqual(["Imported", "Missing"]);
    expect(walked.classNameSpans).toHaveLength(2);
    expect(walked.declaredNames).toContainEqual(["A", 1, undefined, false]);
    expect(walked.declaredNames.map(([name]) => name)).not.toContain("Button");
    expect(walked.declaredNames).toContainEqual(["Imported", 1, "ImportSpecifier", true]);
    expect(walked.declaredNames).toContainEqual(["second", 1, "BindingElement", false]);
    expect(walked.declaredNames).toContainEqual(["label", 1, undefined, false]);
  });

  test("names declared at most once at module scope resolve without a checker", () => {
    const sourceFile = parse(
      [
        'import { collection } from "karst/db";',
        'import { Button } from "karst/catalog";',
        'import type { Shape } from "./types";',
        "interface Panel {}",
        "const Card = () => null;",
        "export function App(row: number) {",
        "  collection(String(row));",
        "  return <><Button /><Card /><Panel /><Shape /><Missing /></>;",
        "}",
      ].join("\n"),
    );
    const bindings = createSourceBindingIndex([sourceFile]);
    let tags: readonly string[] = [];
    const imports: Array<ReturnType<typeof bindings.valueImport>> = [];
    const built = checkersBuilt(() => {
      tags = collectUnboundComponentTags(sourceFile, bindings);
      for (const name of ["collection", "String"]) {
        for (const head of calls(sourceFile, name)) imports.push(bindings.valueImport(head));
      }
    });
    expect(tags).toEqual(["Missing", "Panel", "Shape"]);
    expect(imports).toEqual([
      { local: "collection", imported: "collection", specifier: "karst/db" },
      undefined,
    ]);
    expect(built).toBe(0);
  });

  test("a name declared again in a nested scope resolves through the checker", () => {
    const sourceFile = parse(
      [
        'import { collection } from "karst/db";',
        'import { Button } from "karst/catalog";',
        "function make(collection: (name: string) => unknown) { return collection('inner'); }",
        "function View() { const Button = () => null; return <Button />; }",
        "function later() { const Inner = () => null; return Inner; }",
        "collection('outer');",
        "export function App() { return <><Button /><Inner /></>; }",
      ].join("\n"),
    );
    const bindings = createSourceBindingIndex([sourceFile]);
    let tags: readonly string[] = [];
    let imports: Array<ReturnType<typeof bindings.valueImport>> = [];
    const built = checkersBuilt(() => {
      tags = collectUnboundComponentTags(sourceFile, bindings);
      imports = calls(sourceFile, "collection").map((head) => bindings.valueImport(head));
    });
    expect(tags).toEqual(["Inner"]);
    expect(imports).toEqual([
      undefined,
      { local: "collection", imported: "collection", specifier: "karst/db" },
    ]);
    expect(built).toBe(1);
  });
});

test("source binding queries use only the supplied tree without filesystem discovery", () => {
  const sourceFile = ts.createSourceFile(
    "app/binding-host.tsx",
    [
      'import Default, { Button as Imported } from "karst/catalog";',
      'import type { TypeOnly } from "./types";',
      'import * as Controls from "solid-js";',
      "function local(Missing: unknown) { return <Missing />; }",
      "export function App() { return <><Default /><Imported /><TypeOnly /><Missing /></>; }",
    ].join("\n"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const directoryExists = vi.spyOn(ts.sys, "directoryExists");
  const getDirectories = vi.spyOn(ts.sys, "getDirectories");
  let probes: number;
  try {
    const bindings = createSourceBindingIndex([sourceFile]);
    expect(collectUnboundComponentTags(sourceFile, bindings)).toEqual(["Missing", "TypeOnly"]);
    const imported: Array<ReturnType<typeof bindings.valueImport>> = [];
    const visit = (node: ts.Node): void => {
      if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) {
        imported.push(bindings.valueImport(node.name));
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    expect(imported).toEqual([
      { local: "Imported", imported: "Button", specifier: "karst/catalog" },
      undefined,
      { local: "Controls", imported: "*", specifier: "solid-js" },
    ]);
    probes = directoryExists.mock.calls.length + getDirectories.mock.calls.length;
  } finally {
    directoryExists.mockRestore();
    getDirectories.mockRestore();
  }
  expect(probes).toBe(0);
});

test("repairs an unbound JSX tag despite a same-named binding in a sibling scope", () => {
  const sourceFile = ts.createSourceFile(
    "app/main.tsx",
    [
      "function local() { const Button = localButton; return <Button />; }",
      "function sibling() { return <Button />; }",
    ].join("\n"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const bindings = createSourceBindingIndex([sourceFile]);
  const localOnly = ts.createSourceFile(
    "app/local.tsx",
    "function local() { const Button = localButton; return <Button />; }",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  expect(collectUnboundComponentTags(localOnly, createSourceBindingIndex([localOnly]))).toEqual([]);
  expect(
    planKnownImportRewrites({
      freeReferences: [],
      componentTags: collectUnboundComponentTags(sourceFile, bindings),
      boundNames: new Set(),
      projectExportNames: new Set(),
      allowSolidImports: true,
      catalogMembership: new Set(["Button"]),
    }),
  ).toEqual([
    {
      source: "catalog-known",
      binding: {
        local: "Button",
        imported: "Button",
        specifier: "karst/catalog",
      },
    },
  ]);
});

// A server-tier file gets no Solid or catalog import, and a server body reads only server globals,
// so the free name refuses as unbound (#1243).
test.each(["onCleanup", "cn"])("does not synthesize %s into a server-tier file", async (name) => {
  const source = [
    "export async function run(): Promise<void> {",
    '  "use server";',
    `  ${name};`,
    "}",
    "",
  ].join("\n");
  await expect(
    normalizeProjectModules([{ path: "app/server.ts", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...vehicleOptions,
      admitsServerTierSpecifier: () => false,
      authorImportableMembership: new Map([["karst/catalog", new Set(["cn"])]]),
    }),
  ).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IDENTIFIER",
    repair: { id: "declare-element-reference", params: { name } },
  });
});

// An inline server function that reads a component local captures it (KST_SERVER_FUNCTION_INVALID), even when the
// module reads a global of the same name freely elsewhere: the local binds the server read, so it
// is no free read of the server body.
test("an inline server function's read of a component local named like a global is a capture", async () => {
  const source = [
    "export function App() {",
    "  const confirm = 1;",
    '  const go = async () => { "use server"; return confirm; };',
    "  return <button onClick={() => go()}>x</button>;",
    "}",
    'export function ask(): boolean { return typeof confirm === "function"; }',
    "",
  ].join("\n");
  await expect(
    normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...vehicleOptions,
    }),
  ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
});

test.each([
  {
    label: "a Solid helper",
    files: [
      {
        path: "app/main.tsx",
        source: "const [count] = createSignal(0);\nexport function read() { return count(); }\n",
      },
    ],
    options: { admitsVehicleSpecifier: () => true },
    name: "createSignal",
    candidate: "solid-js#createSignal",
  },
  {
    label: "a unique project export",
    files: [
      { path: "app/main.ts", source: "export function label() { return formatLabel(); }\n" },
      { path: "app/format.ts", source: 'export function formatLabel() { return "ready"; }\n' },
    ],
    options: {},
    name: "formatLabel",
    candidate: "./format#formatLabel",
  },
  {
    label: "a catalog component",
    files: [
      { path: "app/main.tsx", source: "export function App(props: {}) { return <Button />; }\n" },
    ],
    options: {
      admitsVehicleSpecifier: () => true,
      authorImportableMembership: new Map([["karst/catalog", new Set(["Button"])]]),
    },
    name: "Button",
    candidate: "karst/catalog#Button",
  },
  {
    label: "the catalog class helper",
    files: [
      {
        path: "app/main.tsx",
        source: 'export function App(props: {}) { return <div class={cn("p-4")} />; }\n',
      },
    ],
    options: {
      admitsVehicleSpecifier: () => true,
      authorImportableMembership: new Map([["karst/catalog", new Set(["cn"])]]),
    },
    name: "cn",
    candidate: "karst/catalog#cn",
  },
] as const)(
  "with auto-repair off, $label refuses KST_UNRESOLVED_IMPORT naming the exact provider",
  async ({ files, options, name, candidate }) => {
    // withCandidateFile names the file being normalized: repair.params.candidateFile and the
    // "(candidate <path>)" message suffix (docs/specs/diagnostics.md "Candidate refusal location
    // parameters").
    const refusal = {
      code: "KST_UNRESOLVED_IMPORT",
      fault: "user",
      message: expect.stringMatching(
        new RegExp(`\\(candidate ${files[0]!.path}:\\d+:\\d+\\)$`, "u"),
      ),
      repair: {
        id: "fix-import",
        params: { name, candidates: [candidate], candidateFile: files[0]!.path },
      },
    };
    await expect(
      normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS, ...options }),
    ).rejects.toMatchObject(refusal);
    await expect(
      normalizeProjectModules(files, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...options,
        autoRepair: false,
      }),
    ).rejects.toMatchObject(refusal);
  },
);

test("with auto-repair off, an explicit import admits and ambiguity still refuses", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source:
          'import { createSignal } from "solid-js";\nconst [count] = createSignal(0);\nexport function read() { return count(); }\n',
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  );
  expect(project.autofixCount).toBe(0);
  expect(project.rewrites).toEqual([]);
  await expect(
    normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: "export function App(props: {}) { onCleanup(() => {}); return <div />; }\n",
        },
      ],
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
        authorImportableMembership: new Map([["karst/catalog", new Set(["onCleanup"])]]),
      },
    ),
  ).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IMPORT",
    message: expect.stringContaining("(candidate app/main.tsx:1:"),
    repair: {
      id: "fix-import",
      params: {
        name: "onCleanup",
        candidates: ["solid-js#onCleanup", "karst/catalog#onCleanup"].sort(),
        candidateFile: "app/main.tsx",
      },
    },
  });
});

describe("repair span edits", () => {
  const importRow = (path: string, specifier: string, name: string, local = name): ProjectRewrite =>
    Object.freeze({
      kind: "import",
      rule: "missing-import",
      path,
      source: "solid-known",
      binding: Object.freeze({ local, imported: name, specifier }),
    });
  const aliasRow = (path: string): ProjectRewrite =>
    Object.freeze({ kind: "attribute-alias", rule: "className-to-class", path, occurrences: 1 });
  const repair = (path: string, source: string, rows: readonly ProjectRewrite[]): string =>
    applyProjectRewriteSourceEdits(source, projectRewriteSourceEdits(path, source, rows));

  test.each([
    [
      "no import: file start",
      "const a = 1;\n",
      'import { createSignal } from "solid-js";\nconst a = 1;\n',
    ],
    [
      "BOM stays first",
      "\ufeffconst a = 1;\n",
      '\ufeffimport { createSignal } from "solid-js";\nconst a = 1;\n',
    ],
    [
      "after a shebang",
      "#!/usr/bin/env node\nconst a = 1;\n",
      '#!/usr/bin/env node\nimport { createSignal } from "solid-js";\nconst a = 1;\n',
    ],
    [
      "after a file-level pragma",
      "// @ts-nocheck\nconst a = 1;\n",
      '// @ts-nocheck\nimport { createSignal } from "solid-js";\nconst a = 1;\n',
    ],
    [
      "after a detached header comment",
      "/* license */\n\nconst a = 1;\n",
      '/* license */\nimport { createSignal } from "solid-js";\n\nconst a = 1;\n',
    ],
    [
      "before a comment attached to the first statement",
      "/** a */\nconst a = 1;\n",
      'import { createSignal } from "solid-js";\n/** a */\nconst a = 1;\n',
    ],
    [
      "after the directive prologue",
      '"use server";\nconst a = 1;\n',
      '"use server";\nimport { createSignal } from "solid-js";\nconst a = 1;\n',
    ],
    [
      "after the last import and its trailing comment",
      'import { a } from "./a"; // note\n\nconst b = a;\n',
      'import { a } from "./a"; // note\nimport { createSignal } from "solid-js";\n\nconst b = a;\n',
    ],
    [
      "code after the import on its line",
      'import { a } from "./a"; const b = `x\ny`;\n',
      'import { a } from "./a"; \nimport { createSignal } from "solid-js";\nconst b = `x\ny`;\n',
    ],
    [
      "import at end of file",
      'import { a } from "./a";',
      'import { a } from "./a";\nimport { createSignal } from "solid-js";',
    ],
    [
      "CRLF source",
      'import { a } from "./a";\r\nconst b = a;\r\n',
      'import { a } from "./a";\r\nimport { createSignal } from "solid-js";\r\nconst b = a;\r\n',
    ],
  ])("inserts one import statement: %s", (_name, source, expected) => {
    expect(
      repair("app/main.ts", source, [importRow("app/main.ts", "solid-js", "createSignal")]),
    ).toBe(expected);
  });

  test("groups bindings per provider, renames className only, and ignores other paths", () => {
    const source = [
      "/** keep */",
      'export const View = () => <div className="a" data-className="b">{createMemo(() => 1)()}</div>;',
      "",
    ].join("\n");
    const rows = [
      importRow("app/main.tsx", "solid-js", "createMemo"),
      importRow("app/main.tsx", "solid-js", "createSignal", "signal"),
      importRow("app/main.tsx", "ui/catalog", "Button"),
      importRow("app/other.tsx", "solid-js", "onCleanup"),
      aliasRow("app/main.tsx"),
    ];
    expect(repair("app/main.tsx", source, rows)).toBe(
      [
        'import { createMemo, createSignal as signal } from "solid-js";',
        'import { Button } from "ui/catalog";',
        "/** keep */",
        'export const View = () => <div class="a" data-className="b">{createMemo(() => 1)()}</div>;',
        "",
      ].join("\n"),
    );
    expect(projectRewriteSourceEdits("app/unrelated.tsx", source, rows)).toEqual([]);
  });
});

describe("one validating lowering per module that needs no repair", () => {
  const sinkKey = "__karstWorkSinkV1";
  /** The lowerings `run` performs, and its outcome: the project, or the refusal's code, message and repair. */
  const lowerings = async (run: () => Promise<{ readonly files: readonly unknown[] }>) => {
    let count = 0;
    const host = globalThis as Record<string, unknown>;
    const previous = host[sinkKey];
    host[sinkKey] = {
      count: (name: string, amount: number) => {
        if (name === "nf.normalize-project.lowerings") count += amount;
      },
      span: () => {},
      mark: () => {},
    };
    try {
      const project = await run();
      return { count, files: project.files.length };
    } catch (error) {
      const { code, message, repair } = error as {
        code: string;
        message: string;
        repair: { id: string; params: { candidateFile?: string } };
      };
      return {
        count,
        code,
        message,
        repair: repair.id,
        candidateFile: repair.params.candidateFile,
      };
    } finally {
      host[sinkKey] = previous;
    }
  };
  const admitted = { admitsVehicleSpecifier: () => true };
  const counter = (name: string, imported: boolean) =>
    [
      ...(imported ? ['import { createSignal } from "solid-js";'] : []),
      `export function ${name}(props: {}) {`,
      "  const [n, setN] = createSignal(0);",
      "  return <button onClick={() => setN(n() + 1)}>{n()}</button>;",
      "}",
      "",
    ].join("\n");
  const useBeforeInit = [
    "export function App(props: {}) {",
    "  const a = b;",
    "  const b = 1;",
    "  return <div>{a}</div>;",
    "}",
    "",
  ].join("\n");

  test("a clean project lowers each module once", async () => {
    expect(
      await lowerings(() =>
        normalizeProjectModules(
          [
            { path: "app/a.tsx", source: counter("A", true) },
            { path: "app/b.tsx", source: counter("B", true) },
          ],
          { catalogRecords: EMPTY_CATALOG_RECORDS, ...admitted },
        ),
      ),
    ).toEqual({ count: 2, files: 2 });
  });

  test("a module the checks refuse is lowered without them and refused where validation was", async () => {
    expect(
      await lowerings(() =>
        normalizeProjectModules([{ path: "app/a.tsx", source: useBeforeInit }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          ...admitted,
        }),
      ),
    ).toEqual({
      count: 3,
      code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
      message:
        "KST_COMPONENT_DECLARATION_FORM_INVALID: component body declaration `b` is used before it is declared; move its declaration above this one (candidate app/a.tsx:1:1)",
      repair: "use-component-body",
      candidateFile: "app/a.tsx",
    });
  });

  test("a later module's lowering refusal precedes an earlier module's check refusal", async () => {
    expect(
      await lowerings(() =>
        normalizeProjectModules(
          [
            { path: "app/a.tsx", source: useBeforeInit },
            { path: "app/z.tsx", source: "export namespace Z {}\n" },
          ],
          { catalogRecords: EMPTY_CATALOG_RECORDS, ...admitted },
        ),
      ),
    ).toEqual({
      count: 4,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message:
        "KST_UNSUPPORTED_SOURCE_FORM: unsupported syntax in normal form v0.1: ModuleDeclaration (candidate app/z.tsx:1:1)",
      repair: "fix-parse-error",
      candidateFile: "app/z.tsx",
    });
  });

  test("a module's import refusal precedes its own check refusal", async () => {
    expect(
      await lowerings(() =>
        normalizeProjectModules(
          [
            {
              path: "app/a.tsx",
              source: `import { nope } from "./b";\n${useBeforeInit}export const y = nope;\n`,
            },
            { path: "app/b.tsx", source: counter("B", true) },
          ],
          { catalogRecords: EMPTY_CATALOG_RECORDS, ...admitted },
        ),
      ),
    ).toEqual({
      count: 3,
      code: "KST_UNRESOLVED_IMPORT",
      message:
        'KST_UNRESOLVED_IMPORT: import "nope" from "./b.tsx" does not resolve to an exported declaration (candidate app/a.tsx:1:10)',
      repair: "fix-import",
      candidateFile: "app/a.tsx",
    });
  });

  test("a repaired module is lowered again with its added import", async () => {
    expect(
      await lowerings(() =>
        normalizeProjectModules([{ path: "app/a.tsx", source: counter("A", false) }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          ...vehicleOptions,
        }),
      ),
    ).toEqual({ count: 2, files: 1 });
  });

  test("a source with parse diagnostics is lowered once", async () => {
    expect(
      await lowerings(() =>
        normalizeProjectModules(
          [{ path: "app/a.tsx", source: "export function App(props: {}) { return <div>; }\n" }],
          { catalogRecords: EMPTY_CATALOG_RECORDS, ...admitted },
        ),
      ),
    ).toEqual({
      count: 1,
      code: "KST_PARSE_ERROR",
      message:
        "KST_PARSE_ERROR: parse failed: Unexpected token. Did you mean `{'}'}` or `&rbrace;`?; related parser error: " +
        "JSX element 'div' has no corresponding closing tag. (candidate app/a.tsx:1:48)",
      repair: "fix-parse-error",
      candidateFile: "app/a.tsx",
    });
  });
});
