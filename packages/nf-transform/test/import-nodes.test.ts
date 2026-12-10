/**
 * Every import statement is an NF node: authored order and grouping,
 * unread bindings, re-exports, the entity marker local, synthesized repair imports and
 * triple-slash references print back from the nodes, and import targets refuse where they name
 * no module.
 */
import {
  deepEqualNode,
  deriveImportManifestV1,
  moduleStatements,
  moduleValueDeclarationsV1,
  moduleValueReadsV1,
  settledImportModeV1,
  type NormNode,
} from "@karst/nf-core";
import { ImportDecl } from "@karst/nf-core/nodes";
import { describe, expect, test, vi } from "vitest";

import { parseModuleToProtoForProject } from "../src/normalize";
import { authenticatedInlineServerFunctionSitesOf } from "../src/project";
import { printModule, printModuleDeclaration } from "../src/print";
import { printProject } from "../src/print-project";
import {
  normalizeProjectModules,
  normalizeProjectModulesForColdDerivation,
  type NormalizeProjectOptions,
  type NormProject,
  type ProjectSource,
} from "../src/project";
import { applyProjectRewriteSourceEdits, projectRewriteSourceEdits } from "../src/project-rewrites";
import { assignIds } from "../src/hash";
import { admitWireProject } from "../src/wire-admission";
import { answerOutsideImportsFrom } from "./outside-imports";
import { EMPTY_CATALOG_RECORDS, FIXTURE_CATALOG_RECORDS } from "./support/catalog-records";

vi.mock("@karst/nf-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/nf-core")>();
  return { ...actual, deriveImportManifestV1: vi.fn(actual.deriveImportManifestV1) };
});

const options: NormalizeProjectOptions = {
  catalogRecords: EMPTY_CATALOG_RECORDS,
  admitsVehicleSpecifier: () => true,
};
const MODULE_M = "export const a = 1;\nexport const b = 2;\nexport type T = { t: number };\n";

const main = (project: NormProject, path = "app/main.tsx") =>
  project.files.find((file) => file.path === path)!;
const printedOf = (project: NormProject, path = "app/main.tsx") =>
  printProject(project).find((file) => file.path === path)!.text;
const statementKinds = (module: NormNode) => module.children.map((node) => node.kind);

/** Print, reparse, and require the same module and a fixed-point print. */
async function roundTrip(
  files: ProjectSource,
  path = "app/main.tsx",
  normalize = options,
): Promise<string> {
  const project = await normalizeProjectModules(files, normalize);
  const printed = printProject(project);
  const again = await normalizeProjectModules(
    printed.map((file) => ({ path: file.path, source: file.text })),
    normalize,
  );
  expect(deepEqualNode(main(again, path).nf, main(project, path).nf)).toBe(true);
  expect(printProject(again)).toEqual(printed);
  return printed.find((file) => file.path === path)!.text;
}

describe("import statements print as authored nodes", () => {
  test("authored order and statement grouping survive print", async () => {
    const source = [
      'import { b } from "./m";',
      'import { createSignal } from "solid-js";',
      'import { a } from "./m";',
      "",
      "export const v = a + b + createSignal(1)[0]();",
      "",
    ].join("\n");
    const text = await roundTrip([
      { path: "app/m.ts", source: MODULE_M },
      { path: "app/main.tsx", source },
    ]);
    expect(text).toBe(source);
  });

  test("an unread package import and an unread type import survive print as type bindings", async () => {
    const source = [
      'import { type createMemo } from "solid-js";',
      'import type { T } from "./m";',
      "",
      "export const v = 1;",
      "",
    ].join("\n");
    const text = await roundTrip([
      { path: "app/m.ts", source: MODULE_M },
      { path: "app/main.tsx", source },
    ]);
    expect(text).toBe(source);
  });

  test("a re-export prints back and routes the importer's manifest to its origin", async () => {
    const files = [
      { path: "app/m.ts", source: MODULE_M },
      {
        path: "app/barrel.ts",
        source: 'export { a } from "./m";\nexport type { T } from "./m";\n',
      },
      { path: "app/main.tsx", source: 'import { a } from "./barrel";\n\nexport const v = a;\n' },
    ];
    expect(await roundTrip(files, "app/barrel.ts")).toBe(
      'export { a } from "./m";\nexport type { T } from "./m";\n',
    );
    const project = await normalizeProjectModules(files, options);
    expect(main(project).imports).toEqual([{ local: "a", imported: "a", specifier: "./m.ts" }]);
    expect(printedOf(project)).toBe('import { a } from "./barrel";\n\nexport const v = a;\n');
  });

  test("an aliased entity marker prints its declaration under the authored local", async () => {
    const source =
      'import { collection as c } from "karst/db";\n\nexport const Task = c("task", { title: { type: "text" } });\n';
    const project = await normalizeProjectModules([{ path: "app/main.ts", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const module = main(project, "app/main.ts").nf;
    expect(printedOf(project, "app/main.ts")).toBe(source);
    expect(
      printModuleDeclaration(module, module.children[1]!, {
        modulePath: "app/main.ts",
        knownPaths: new Set(["app/main.ts"]),
      }),
    ).toBe('export const Task = c("task", { title: { type: "text" } });');
  });

  test("triple-slash path and lib references are Module atoms and print back", async () => {
    const source =
      '/// <reference lib="DOM" />\n/// <reference path="./globals.d.ts" />\nexport const v = 1;\n';
    const project = await normalizeProjectModules([{ path: "app/main.ts", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const module = main(project, "app/main.ts").nf;
    // Sorted (kind, target) pairs: a lib name lowercased, a path joined against the module.
    expect(module.atoms).toEqual(["lib", "dom", "path", "app/globals.d.ts"]);
    expect(project.files[0]!.sourceComments?.rows ?? []).toEqual([]);
    const text = printedOf(project, "app/main.ts");
    expect(text).toBe(
      '/// <reference lib="dom" />\n/// <reference path="./globals.d.ts" />\nexport const v = 1;\n',
    );
    const again = await normalizeProjectModules([{ path: "app/main.ts", source: text }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(main(again, "app/main.ts").nf.id).toBe(module.id);
  });
});

test("normalization derives each file's import manifest once", async () => {
  const files = [
    { path: "app/m.ts", source: MODULE_M },
    { path: "app/barrel.ts", source: 'export { a } from "./m";\n' },
    {
      path: "app/main.tsx",
      source:
        'import { a } from "./barrel";\nimport { b } from "./m";\n\nexport const v = a + b;\n',
    },
  ];
  vi.mocked(deriveImportManifestV1).mockClear();
  const project = await normalizeProjectModules(files, options);
  expect(main(project).imports).toEqual([
    { local: "a", imported: "a", specifier: "./m.ts" },
    { local: "b", imported: "b", specifier: "./m.ts" },
  ]);
  expect(
    vi
      .mocked(deriveImportManifestV1)
      .mock.calls.map(([path]) => path)
      .sort(),
  ).toEqual(files.map((file) => file.path).sort());
});

test.each([
  ["app/main.ts", "../../x.ts", "escapes the project root"],
  ["main.ts", ".", "names no canonical project path"],
])(
  "a reference path naming no project path refuses with its reason: %s %j",
  async (path, reference, reason) => {
    await expect(
      normalizeProjectModules(
        [{ path, source: `/// <reference path="${reference}" />\nexport const v = 1;\n` }],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      message: expect.stringContaining(reason),
      repair: { id: "fix-import" },
    });
  },
);

describe("explicit extensions and twins", () => {
  // Exported names are unique across the project, so the twin exports its own.
  const api = (extension: string) => ({
    path: `app/api.${extension}`,
    source:
      extension === "ts"
        ? "export type Row = { id: string };\nexport const load = () => 1;\n"
        : "export const Panel = () => <div />;\n",
  });
  const importer = {
    path: "app/main.tsx",
    source:
      'import { load } from "./api.ts";\n\nexport type R = import("./api.ts").Row;\nexport const v = load();\n',
  };

  test("an explicit .ts import and import() type target the module and print without the extension", async () => {
    const project = await normalizeProjectModules([api("ts"), importer], options);
    const importTypes = (node: NormNode): NormNode[] => [
      ...(node.kind === "ImportType" ? [node] : []),
      ...node.children.flatMap(importTypes),
    ];
    expect(main(project).nf.children[0]!.atoms.slice(0, 2)).toEqual(["project", "app/api.ts"]);
    expect(importTypes(main(project).nf).map((node) => node.atoms.slice(0, 2))).toEqual([
      ["project", "app/api.ts"],
    ]);
    expect(printedOf(project)).toContain('import { load } from "./api";');
    expect(printedOf(project)).toContain('import("./api").Row');
  });

  // A project holds at most one of `x.ts` and `x.tsx`.
  const twin = {
    code: "KST_MODULE_PATH_INVALID",
    fault: "user",
    repair: {
      id: "fix-path",
      params: { path: "app/api.tsx", reason: "module-twin", otherPath: "app/api.ts" },
    },
  };

  test("a .ts module beside its .tsx twin refuses KST_MODULE_PATH_INVALID module-twin naming both; either alone is admitted", async () => {
    await expect(
      normalizeProjectModules([api("ts"), api("tsx"), importer], options),
    ).rejects.toMatchObject(twin);
    await expect(
      normalizeProjectModules([api("tsx"), importer, api("ts")], options),
    ).rejects.toMatchObject(twin);
    await expect(normalizeProjectModules([api("ts"), importer], options)).resolves.toBeDefined();
    await expect(normalizeProjectModules([api("tsx")], options)).resolves.toBeDefined();
  });

  test("bounded derivation refuses a twin outside the bound", async () => {
    await expect(
      normalizeProjectModulesForColdDerivation(
        [api("tsx")],
        options,
        () => {},
        () => {},
        new Set(["app/api.ts", "app/api.tsx", importer.path]),
      ),
    ).rejects.toMatchObject(twin);
    await expect(
      normalizeProjectModulesForColdDerivation(
        [api("tsx")],
        options,
        () => {},
        () => {},
        new Set(["app/api.tsx", importer.path]),
      ),
    ).resolves.toBeDefined();
  });

  test("an ImportType naming no module refuses outside cold derivation and is admitted in it", async () => {
    const files = [{ path: "app/main.tsx", source: 'export type R = import("./missing").Row;\n' }];
    await expect(normalizeProjectModules(files, options)).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      message: expect.stringContaining("does not resolve to a project module"),
      repair: { id: "fix-import", params: { name: "./missing" } },
    });
    const cold = await normalizeProjectModulesForColdDerivation(files, options, () => {});
    const importTypes = (node: NormNode): NormNode[] => [
      ...(node.kind === "ImportType" ? [node] : []),
      ...node.children.flatMap(importTypes),
    ];
    expect(importTypes(main(cold).nf).map((node) => node.atoms.slice(0, 2))).toEqual([
      ["unresolved", "app/missing"],
    ]);
  });
});

describe("bounded normalization asks for outside imports", () => {
  const files = [
    {
      path: "app/data.ts",
      source: "export const load = () => 1;\nexport type Row = { id: string };\n",
    },
    {
      path: "app/inner.ts",
      source: 'export { load } from "./data";\nexport type { Row } from "./data";\n',
    },
    { path: "app/api.ts", source: 'export { load, type Row } from "./inner";\n' },
  ];
  const all = (importer: { readonly path: string }) =>
    new Set([...files.map((file) => file.path), importer.path]);

  test("an import through unchanged re-exporting modules routes through support, as full normalization does", async () => {
    const importer = {
      path: "app/main.tsx",
      source:
        'import { load, type Row } from "./api";\nexport const v: Row = { id: String(load()) };\n',
    };
    const full = await normalizeProjectModules([...files, importer], options);
    const asked: unknown[] = [];
    const answer = answerOutsideImportsFrom(full, [importer.path]);
    const bounded = await normalizeProjectModulesForColdDerivation(
      [importer],
      {
        ...options,
        resolveOutsideImports(path, imports) {
          asked.push(...imports);
          return answer(path, imports);
        },
        outsideModules: () => full.files,
      },
      () => {},
      () => {},
      all(importer),
    );
    expect(asked).toEqual([
      { target: "app/api.ts", imported: "Row" },
      { target: "app/api.ts", imported: "load" },
      { target: "app/api.ts", imported: null },
    ]);
    expect(main(bounded).imports).toEqual(main(full).imports);
    expect(main(bounded).imports).toEqual([
      { local: "load", imported: "load", specifier: "./data.ts" },
    ]);
    expect(main(bounded).nf.id).toBe(main(full).nf.id);
  });

  test("a value import of a type-only re-export through an unchanged module refuses, as in full normalization", async () => {
    const importer = {
      path: "app/main.tsx",
      source: 'import { Row } from "./api";\nexport const v = [Row];\n',
    };
    const refusal = {
      code: "KST_UNRESOLVED_IMPORT",
      message: expect.stringContaining("names a type-only re-export"),
    };
    await expect(normalizeProjectModules([...files, importer], options)).rejects.toMatchObject(
      refusal,
    );
    const full = await normalizeProjectModules(files, options);
    await expect(
      normalizeProjectModulesForColdDerivation(
        [importer],
        {
          ...options,
          resolveOutsideImports: answerOutsideImportsFrom(full, [importer.path]),
          outsideModules: () => full.files,
        },
        () => {},
        () => {},
        all(importer),
      ),
    ).rejects.toMatchObject(refusal);
  });

  test("a handler and an element child calling outside helpers that read their modules' private bindings admit, as in full normalization (#1580, #1581)", async () => {
    const support = [
      {
        path: "app/tally.ts",
        source: "let total = 0;\nexport const tally = (): number => (total += 1);\n",
      },
      {
        path: "app/store.ts",
        source:
          'import { tally } from "./tally";\n' +
          'let state = "idle";\n' +
          "const listeners: (() => void)[] = [];\n" +
          "export const stateOf = (): string => state;\n" +
          "export const listen = (fn: () => void): void => void listeners.push(fn);\n" +
          "export const emit = (): number => {\n" +
          "  for (const fn of listeners) fn();\n" +
          "  return listeners.length + tally();\n" +
          "};\n",
      },
    ];
    const importer = {
      path: "app/main.tsx",
      source:
        'import { emit, stateOf } from "./store";\n' +
        "export function Page() {\n" +
        "  return <main><b>{stateOf()}</b><button onClick={() => emit()}>Emit</button></main>;\n" +
        "}\n",
    };
    const project = [...support, importer];
    const full = await normalizeProjectModules(project, options);
    const bounded = await normalizeProjectModulesForColdDerivation(
      [importer],
      {
        ...options,
        resolveOutsideImports: answerOutsideImportsFrom(full, [importer.path]),
        outsideModules: () => full.files,
      },
      () => {},
      () => {},
      new Set(project.map((file) => file.path)),
    );
    expect(main(bounded).nf.id).toBe(main(full).nf.id);
  });

  test("a handler calling an imported helper whose body an edit makes read a Node global: the store's edit admits warm as it does cold, since a client closure stops at its module", async () => {
    const store = (body: string) => ({
      path: "app/store.ts",
      source: `export const emit = (): number => ${body};\n`,
    });
    const importer = {
      path: "app/main.tsx",
      source:
        'import { emit } from "./store";\n' +
        "export function Page() {\n" +
        "  return <button onClick={() => emit()}>Emit</button>;\n" +
        "}\n",
    };
    const edited = store('Buffer.byteLength("x")');
    const cold = await normalizeProjectModules([edited, importer], options);
    const accepted = await normalizeProjectModules([store("1"), importer], options);
    const warm = await normalizeProjectModulesForColdDerivation(
      [edited],
      {
        ...options,
        resolveOutsideImports: answerOutsideImportsFrom(accepted, [edited.path]),
        outsideModules: () => accepted.files,
      },
      () => {},
      () => {},
      new Set([edited.path, importer.path]),
    );
    expect(main(warm, edited.path).nf.id).toBe(main(cold, edited.path).nf.id);
    expect(main(cold).nf.id).toBe(main(accepted).nf.id);
  });

  test("a handler still follows a helper of its own module: a Node global the helper reads refuses", async () => {
    await expect(
      normalizeProjectModules(
        [
          {
            path: "app/main.tsx",
            source:
              'const send = (): number => Buffer.byteLength("x");\n' +
              "export function Page() {\n" +
              "  return <button onClick={() => send()}>Send</button>;\n" +
              "}\n",
          },
        ],
        options,
      ),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      repair: { params: { name: "Buffer" } },
    });
  });

  test("a row no asked import routes to is a system fault", async () => {
    const importer = {
      path: "app/main.tsx",
      source: 'import { load } from "./api";\nexport const v = load();\n',
    };
    const full = await normalizeProjectModules(files, options);
    const answer = answerOutsideImportsFrom(full, [importer.path]);
    await expect(
      normalizeProjectModulesForColdDerivation(
        [importer],
        {
          ...options,
          resolveOutsideImports(path, imports) {
            const { rows, support } = answer(path, imports);
            // The declaring module, answered while the re-exporting module it is reached through is withheld.
            return { rows, support: support.filter((file) => file.path !== "app/inner.ts") };
          },
          outsideModules: () => full.files,
        },
        () => {},
        () => {},
        all(importer),
      ),
    ).rejects.toMatchObject({
      code: "KST_INTERNAL_FAULT",
      repair: { params: { reason: "invalid-deferred-project-import-resolution" } },
    });
  });
});

describe("stylesheet and path targets", () => {
  test.each([
    ['import { styles } from "./a.css";\n', "./a.css"],
    ['export type S = typeof import("./a.css");\n', "./a.css"],
  ])("a stylesheet named outside a side-effect import refuses: %j", async (source, name) => {
    await expect(
      normalizeProjectModules([{ path: "app/main.tsx", source }], options),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      message: expect.stringContaining("is a stylesheet"),
      repair: { id: "fix-import", params: { name } },
    });
  });

  test.each([
    ['import "./my file.css";\n', "./my file.css"],
    ['export type R = import(".").Row;\n', "."],
  ])(
    "a specifier that joins to no canonical path refuses with a coded diagnostic: %j",
    async (source, name) => {
      await expect(
        normalizeProjectModules([{ path: "main.tsx", source }], options),
      ).rejects.toMatchObject({
        code: "KST_UNRESOLVED_IMPORT",
        message: expect.stringContaining("names no canonical project module path"),
        repair: { id: "fix-import", params: { name } },
      });
    },
  );

  test("a side-effect stylesheet import is a SideEffectImport node and prints back", async () => {
    const source = 'import "./a.css";\nimport "./setup";\n\nexport const v = 1;\n';
    const files = [
      { path: "app/setup.ts", source: "export {};\n" },
      { path: "app/main.tsx", source },
    ];
    expect(await roundTrip(files)).toBe(source);
    const project = await normalizeProjectModules(files, options);
    expect(
      main(project)
        .nf.children.slice(0, 2)
        .map((node) => [node.kind, ...node.atoms]),
    ).toEqual([
      ["SideEffectImport", "project", "app/a.css"],
      ["SideEffectImport", "project", "app/setup.ts"],
    ]);
  });

  test("an empty named import is the side-effect import", async () => {
    const files = [{ path: "app/setup.ts", source: "export {};\n" }];
    const empty = await normalizeProjectModules(
      [...files, { path: "app/main.tsx", source: 'import {} from "./setup";\n' }],
      options,
    );
    const bare = await normalizeProjectModules(
      [...files, { path: "app/main.tsx", source: 'import "./setup";\n' }],
      options,
    );
    expect(main(empty).nf.id).toBe(main(bare).nf.id);
    expect(printedOf(empty)).toBe('import "./setup";\n');
  });

  test.each([
    ["a CSS Modules import", "", "./x.module.css", "KST_CSS_MODULES_UNSUPPORTED", "use-global-css"],
    [
      "a stylesheet escaping the root",
      "",
      "../../x.css",
      "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
      "remove-import",
    ],
    [
      "a stylesheet in a server module",
      '"use server";\n',
      "./a.css",
      "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
      "remove-import",
    ],
  ])(
    "the empty named import refuses as the side-effect import does: %s",
    async (_name, prologue, specifier, code, repair) => {
      for (const statement of [
        `import ${JSON.stringify(specifier)};`,
        `import {} from ${JSON.stringify(specifier)};`,
      ]) {
        await expect(
          normalizeProjectModules(
            [{ path: "app/main.tsx", source: `${prologue}${statement}\nexport const v = 1;\n` }],
            options,
          ),
        ).rejects.toMatchObject({ code, repair: { id: repair } });
      }
    },
  );
});

describe("synthesized repair imports", () => {
  const repair = { admitsVehicleSpecifier: () => true, autoRepair: true };

  test.each([
    [
      "after the last authored import",
      'import { a } from "./m";\n\nexport const v = a + createSignal(1)[0]();\n',
    ],
    ["after the directive prologue", '"use client";\nexport const v = createSignal(1)[0]();\n'],
    ["first without imports or directives", "export const v = createSignal(1)[0]();\n"],
  ])("the synthesized block sits where the repair edit writes it: %s", async (_name, source) => {
    const files = [
      { path: "app/m.ts", source: MODULE_M },
      { path: "app/main.tsx", source },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...repair,
    });
    expect(project.rewrites.length).toBeGreaterThan(0);
    const repaired = applyProjectRewriteSourceEdits(
      source,
      projectRewriteSourceEdits("app/main.tsx", source, project.rewrites),
    );
    const cold = await normalizeProjectModules(
      [files[0]!, { path: "app/main.tsx", source: repaired }],
      options,
    );
    expect(cold.rewrites).toEqual([]);
    expect(deepEqualNode(main(cold).nf, main(project).nf)).toBe(true);
    expect(main(project).imports).toEqual(main(cold).imports);
    expect(printedOf(cold)).toBe(printedOf(project));
  });

  test("inline server function sites keep their source offsets after the block is inserted", async () => {
    const source = [
      'import { a } from "./m";',
      "",
      "export const v = a + createSignal(1)[0]();",
      "export function App(props: {}) {",
      "  const load = async (id: string): Promise<string> => {",
      '    "use server";',
      '    return "task:" + id;',
      "  };",
      "  return <div>{String(load)}</div>;",
      "}",
      "",
    ].join("\n");
    const project = await normalizeProjectModules(
      [
        { path: "app/m.ts", source: MODULE_M },
        { path: "app/main.tsx", source },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...repair },
    );
    expect(project.rewrites.length).toBeGreaterThan(0);
    const module = main(project).nf;
    expect(statementKinds(module).slice(0, 2)).toEqual(["ImportDecl", "ImportDecl"]);
    const start = source.indexOf("async (id");
    const end = source.indexOf("};", start) + 1;
    expect(
      authenticatedInlineServerFunctionSitesOf(main(project))!.map((site) => [
        site.nodePath,
        site.startOffset,
        site.endOffset,
      ]),
    ).toEqual([[[3, 2, 0, 2], start, end]]);
  });
});

describe("printing requires the module's import-target spelling", () => {
  test("a declaration's import type spells from its own module path", async () => {
    const files = [
      { path: "lib/types.ts", source: "export type Row = { id: string };\n" },
      { path: "lib/use.ts", source: 'export type Alias = import("./types").Row;\n' },
    ];
    const project = await normalizeProjectModules(files, options);
    const module = main(project, "lib/use.ts").nf;
    const knownPaths = new Set(files.map((file) => file.path));
    expect(
      printModuleDeclaration(module, module.children[0]!, { modulePath: "lib/use.ts", knownPaths }),
    ).toBe('export type Alias = import("./types").Row;');
    expect(printModule(module, { specifiers: { modulePath: "app/deep/x.ts", knownPaths } })).toBe(
      'export type Alias = import("../../lib/types").Row;\n',
    );
  });
});

describe("an import binding's mode follows its use", () => {
  test("a binding no value position reads is a type binding; tags, calls and wrappers read", async () => {
    const files = [
      { path: "app/m.ts", source: MODULE_M },
      {
        path: "app/main.tsx",
        source: [
          'import { Accessor, Component, Show, createSignal, type JSX } from "solid-js";',
          'import { action } from "@solidjs/router";',
          'import { withOptimism } from "karst/reactive-data";',
          'import * as THREE from "three";',
          'import * as ui from "ui-kit";',
          'import { T, a, b } from "./m";',
          "type View = Component<{ mesh: THREE.Mesh; t: T }>;",
          "type B = typeof b;",
          'export const add = withOptimism(action(async (title: string) => title, "add"), { updates: [] });',
          "const read = (value: Accessor<number>): number => value() + a;",
          "export default function App(): JSX.Element {",
          "  const [n] = createSignal(1);",
          "  return <Show when={n()}><ui.Card>{read(n)}{typeof add}</ui.Card></Show>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await normalizeProjectModules(files, options);
    // A type reference and a `typeof` query read no value; a namespace import keeps its mode.
    expect(
      main(project)
        .imports.map((binding) => binding.local)
        .sort(),
    ).toEqual(["Show", "THREE", "a", "action", "createSignal", "ui", "withOptimism"]);
    const printed = await roundTrip(files);
    expect(printed).toContain(
      'import { type Accessor, type Component, type JSX, Show, createSignal } from "solid-js";',
    );
    expect(printed).toContain('import { type T, a, type b } from "./m";');
  });

  // Row 11: a plain import of a project interface, read only in annotations.
  test("a plain import of a project interface read only as a type saves; a value read refuses", async () => {
    const system = { path: "app/System.ts", source: "export interface System { name: string }\n" };
    const files = [
      system,
      {
        path: "app/main.tsx",
        source:
          'import { System } from "./System";\n' +
          "export function label(system: System): string { return system.name; }\n",
      },
    ];
    const project = await normalizeProjectModules(files, options);
    expect(main(project).imports).toEqual([]);
    expect(await roundTrip(files)).toContain('import { type System } from "./System";');
    await expect(
      normalizeProjectModules(
        [
          system,
          {
            path: "app/main.tsx",
            source: 'import { System } from "./System";\nexport const s = new System();\n',
          },
        ],
        options,
      ),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IMPORT", repair: { id: "fix-import" } });
  });

  // The injected `karst/catalog` membership holds runtime names; a type binding also reads the type roster.
  test("a karst/catalog type binding names the type roster beside the injected membership; a value import refuses", async () => {
    const catalog = {
      ...options,
      authorImportableMembership: new Map([["karst/catalog", new Set(["AppNav"])]]),
    };
    const admitted = async (source: string) =>
      main(await normalizeProjectModules([{ path: "app/main.tsx", source }], catalog)).imports;
    await expect(
      admitted(
        'import type { AppConfig } from "karst/catalog";\nexport const app: AppConfig = { name: "T" };\n',
      ),
    ).resolves.toEqual([]);
    await expect(
      admitted(
        'import { AppNav, type AppConfig } from "karst/catalog";\n' +
          "export const app: AppConfig = {};\nexport const nav = AppNav;\n",
      ),
    ).resolves.toEqual([{ local: "AppNav", imported: "AppNav", specifier: "karst/catalog" }]);
    await expect(
      admitted('import type * as K from "karst/catalog";\nexport type A = K.AppConfig;\n'),
    ).resolves.toEqual([]);
    // A plain import read only as a type settles to a type binding, as a project interface's does.
    const plain = 'import { AppConfig } from "karst/catalog";\nexport const app: AppConfig = {};\n';
    expect(
      await roundTrip([{ path: "app/main.tsx", source: plain }], "app/main.tsx", catalog),
    ).toContain('import { type AppConfig } from "karst/catalog";');
    await expect(
      admitted('import { AppConfig } from "karst/catalog";\nexport const app = AppConfig;\n'),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: { id: "fix-import", params: { name: "AppConfig" } },
    });
    await expect(
      admitted('import type { AppConfg } from "karst/catalog";\nexport type A = AppConfg;\n'),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: {
        id: "fix-import",
        params: { name: "AppConfg", candidates: ["AppConfig", "AppNav", "RecordColors"] },
      },
    });
  });

  // The checker refuses writing an import; the binding keeps its value mode, so it reports that write.
  test("a destructuring assignment uses an import binding it writes, as a plain `=` does", async () => {
    const imports = async (body: string) => {
      const project = await normalizeProjectModules(
        [
          { path: "app/m.ts", source: "export let a = 1;\nexport let b = 2;\n" },
          { path: "app/main.ts", source: `import { a, b } from "./m";\n${body}\n` },
        ],
        options,
      );
      return main(project, "app/main.ts").imports.map((binding) => binding.local);
    };
    expect(await imports("export function f() { a = 1; }")).toEqual(["a"]);
    expect(await imports("export function f() { [a] = [1]; }")).toEqual(["a"]);
    expect(await imports("export function f() { ({ k: b } = { k: 1 }); }")).toEqual(["b"]);
  });

  test("an unread default binding stays in its statement as `{ type default as X }`", async () => {
    const files = [
      { path: "app/m.ts", source: "export default function m() { return 1; }\n" },
      { path: "app/main.tsx", source: 'import m from "./m";\nexport type M = typeof m;\n' },
    ];
    expect(await roundTrip(files)).toContain('import { type default as m } from "./m";');
  });

  test("a read type binding outside `import type` settles to value; a declaration's read does not", async () => {
    const m = { path: "app/m.ts", source: MODULE_M };
    const read = await normalizeProjectModules(
      [
        m,
        {
          path: "app/main.tsx",
          source: 'import { type a, type b } from "./m";\nexport const v = a;\n',
        },
      ],
      options,
    );
    expect(main(read).imports.map((binding) => binding.local)).toEqual(["a"]);
    const declared = await normalizeProjectModules(
      [
        m,
        {
          path: "app/main.tsx",
          source: 'import { type a } from "./m";\nconst a = 2;\nexport const v = a;\n',
        },
      ],
      options,
    );
    expect(main(declared).imports).toEqual([]);
  });

  test("an intrinsic tag and a shadowed component tag read no import", async () => {
    const files = [
      {
        path: "app/m.ts",
        source: "export const title = 1;\nexport function Card() { return null; }\n",
      },
      {
        path: "app/main.tsx",
        source: [
          'import { Card, title } from "./m";',
          "export type T = typeof title | typeof Card;",
          "export function Page(props: { Card: () => null }) {",
          "  const Inner = props.Card;",
          "  return <title><Inner /></title>;",
          "}",
          "export function Other(Card: () => null) { return <Card />; }",
          "",
        ].join("\n"),
      },
    ];
    const project = await normalizeProjectModules(files, options);
    expect(main(project).imports).toEqual([]);
    expect(await roundTrip(files)).toContain('import { type Card, type title } from "./m";');
  });

  // Placement gathers the reads of locals no other declaration binds; a shadowable local takes the
  // scope-aware walk. Either way a mode is what `moduleValueReadsV1` gives the parsed module.
  test("settled modes are the scope-aware module reads, shadowed or not", () => {
    const m = 'import { a, b, Card, A, tip } from "./m";\n';
    const sources = [
      m + "export function f(a: number) { return a; }\nexport const g = () => b;\n",
      m + "export const f = ({ a }: { a: number }) => a;\n",
      m + "export function f() { { let a = 1; a; } return b; }\n",
      m + "export function f() { try { return 1; } catch (a) { return a; } }\n",
      m + "export const g = function a() { return a; };\n",
      m + "export function f(xs: number[]) { for (const a of xs) { console.log(a); } }\n",
      m + "export function f() { function a() { return 1; } return a(); }\n",
      m + "export function C({ Card }: { Card: () => null }) { return <Card />; }\n",
      m + "export function P(tip: number) { return <div use:tip={tip} />; }\n",
      m + "export function P() { return <Card><title>{b}</title></Card>; }\n",
      m + "export function P() { return <div use:tip={1} ref={a} />; }\n",
      'import * as ui from "ui-kit";\n' +
        m +
        "export function P() { return <ui.Card>{a}</ui.Card>; }\n",
      m + "export type T = typeof a;\nexport const t = typeof b;\nexport class B extends A {}\n",
      m + "export const o = { a, k: 1 };\nexport const p = o.k;\n",
      'import { collection as c } from "karst/db";\n' +
        'export const todos = c("todos", { title: { type: "text" } });\n',
      'import { collection } from "karst/db";\nexport const x = 1;\n',
      'import { action } from "@solidjs/router";\n' +
        'export const save = action(async (t: string) => t, "save");\n',
      'import d from "./d";\nexport type D = typeof d;\n',
      'import { A } from "./m";\nexport enum E { A = 1, B = A }\n',
      'import { A } from "./m";\nexport enum E { A = 1, B = A }\nexport const v = A;\n',
      m + "export function f(a: string): void;\nexport function f(x: string) { return x; }\n",
    ];
    for (const source of sources) {
      const { proto } = parseModuleToProtoForProject(source, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const reads = moduleValueReadsV1(proto);
      const declared = moduleValueDeclarationsV1(proto);
      for (const statement of moduleStatements(proto)) {
        if (!ImportDecl.is(statement)) continue;
        for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
          const local = ImportDecl.bindingLocal(statement, at);
          expect([source, local, ImportDecl.bindingMode(statement, at)]).toEqual([
            source,
            local,
            settledImportModeV1("value", local, reads, declared),
          ]);
        }
      }
    }
  });

  // A router declaration reads only its wrapper handle: its mode keyword (`optimism`) and its name
  // are no value reads, so an import local spelled like the keyword keeps the mode its uses give it.
  test("a router declaration reads its wrapper handle, not its mode keyword", async () => {
    const files = [
      { path: "app/m.ts", source: "export const optimism = 1;\n" },
      {
        path: "app/main.tsx",
        source: [
          'import { action, query } from "@solidjs/router";',
          'import { withLiveRefresh, withOptimism } from "karst/reactive-data";',
          'import { optimism } from "./m";',
          "export type O = typeof optimism;",
          'async function persist(): Promise<void> {\n  "use server";\n}',
          'async function load(): Promise<number> {\n  "use server";\n  return 1;\n}',
          "export const add = withOptimism(action(persist), { updates: [] });",
          'export const q = withLiveRefresh(query(load, "q"), {});',
          "",
        ].join("\n"),
      },
    ];
    const project = await normalizeProjectModules(files, {
      ...options,
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    const nf = main(project).nf;
    expect(
      moduleStatements(nf)
        .filter((node) => node.kind.startsWith("Router"))
        .map((node) => [node.kind, ...node.atoms]),
    ).toEqual([
      ["RouterServerActionDecl", "add", "optimism", "withOptimism"],
      ["RouterServerQueryDecl", "q", "live-refresh", "withLiveRefresh"],
    ]);
    const reads = moduleValueReadsV1(nf);
    const declared = moduleValueDeclarationsV1(nf);
    const modes = new Map<string, string>();
    for (const statement of moduleStatements(nf)) {
      if (!ImportDecl.is(statement)) continue;
      for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
        const local = ImportDecl.bindingLocal(statement, at);
        const stored = ImportDecl.bindingMode(statement, at);
        modes.set(local, stored);
        expect([local, settledImportModeV1(stored, local, reads, declared)]).toEqual([
          local,
          stored,
        ]);
      }
    }
    expect(modes.get("optimism")).toBe("type");
    expect(modes.get("withOptimism")).toBe("value");
    expect(modes.get("withLiveRefresh")).toBe("value");
    await expect(admitWireProject(project.files, "wire")).resolves.toBeDefined();
  });

  test("re-admitted NF whose value binding no value position reads refuses KST_MALFORMED_WIRE_INPUT", async () => {
    const files = [
      { path: "app/m.ts", source: MODULE_M },
      { path: "app/main.tsx", source: 'import { a, b } from "./m";\nexport const v = a;\n' },
    ];
    const project = await normalizeProjectModules(files, options);
    await expect(admitWireProject(project.files, "wire")).resolves.toBeDefined();
    const file = main(project);
    const statement = file.nf.children.find((node) => ImportDecl.is(node))!;
    const atoms = [...statement.atoms];
    expect(atoms).toEqual(["project", "app/m.ts", "value", "a", "a", "type", "b", "b"]);
    atoms[5] = "value";
    const forged = await assignIds({
      ...file.nf,
      id: undefined,
      children: file.nf.children.map((node) =>
        node === statement ? { ...node, atoms, id: undefined } : node,
      ),
    } as never);
    const wire = project.files.map((entry) =>
      entry === file
        ? {
            ...entry,
            nf: forged,
            imports: [...entry.imports, { local: "b", imported: "b", specifier: "./m" }],
          }
        : entry,
    );
    await expect(admitWireProject(wire, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      detail: expect.stringContaining('value import binding "b" that no value position reads'),
    });
    // The other direction: a type binding the module reads as a value.
    const read = [...statement.atoms];
    read[2] = "type";
    const typed = await assignIds({
      ...file.nf,
      id: undefined,
      children: file.nf.children.map((node) =>
        node === statement ? { ...node, atoms: read, id: undefined } : node,
      ),
    } as never);
    await expect(
      admitWireProject(
        project.files.map((entry) =>
          entry === file
            ? {
                ...entry,
                nf: typed,
                imports: entry.imports.filter((binding) => binding.local !== "a"),
              }
            : entry,
        ),
        "wire",
      ),
    ).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      detail: expect.stringContaining('type import binding "a" that a value position reads'),
    });
  });
});
