// Relaxed `import()` of a partition module: what preparation links and qualification admits.
import { describe, expect, it } from "vitest";

import { issuerOf, prepareIssuerCase, type IssuerSource } from "./issuer-qualification-fixture";

const MELTY = "export function createMelty() { return 1; }\nexport let count = 0;\n";

/** The Melty pattern (`CharacterSelectionSystem.tsx`): a module-scope memo starts the import. */
const SYSTEM = `import { createMemo, createSignal } from "solid-js";
export let readLib: () => unknown = () => undefined;
if (typeof window !== "undefined") {
  createMemo(() => {
    const [lib, setLib] = createSignal<unknown>(undefined);
    readLib = lib;
    import("./melty").then(setLib);
  });
}
`;

async function verdict(sources: readonly IssuerSource[], external: readonly string[] = []) {
  const prepared = await prepareIssuerCase(sources, { projection: "client", external });
  if (!prepared.ok) return { prepared, diagnostics: prepared.diagnostics };
  const issued = issuerOf(prepared);
  return { prepared, diagnostics: issued.ok ? [] : issued.diagnostics };
}

const refusals = (diagnostics: readonly { reason: string; repair: { params: unknown } }[]) =>
  diagnostics.map((row) => [row.reason, row.repair.params]);

describe("import() of a partition module", () => {
  it("admits a literal project target, also from a module-scope createMemo, and links it by path", async () => {
    const { prepared, diagnostics } = await verdict([
      { path: "src/system.tsx", source: SYSTEM },
      { path: "src/melty.ts", source: MELTY },
    ]);
    expect(diagnostics).toEqual([]);
    if (!prepared.ok) throw new Error("unreachable");
    // The target is reached only through `import()`, and is a unit of the partition.
    expect([...prepared.prepared.units.keys()].sort()).toEqual(["src/melty.ts", "src/system.tsx"]);
    const system = prepared.prepared.units.get("src/system.tsx")!;
    expect(system.unit.dynamicImports).toEqual([
      { specifier: "./melty", modulePath: "src/melty.ts" },
    ]);
    expect(system.unit.initDependencies).toEqual([]);
  });

  it("links a constant project specifier as its literal", async () => {
    const { prepared, diagnostics } = await verdict([
      {
        path: "src/system.tsx",
        source: SYSTEM.replace('import("./melty")', "import(MELTY)").replace(
          "export let readLib",
          'const MELTY = "./melty";\nexport let readLib',
        ),
      },
      { path: "src/melty.ts", source: MELTY },
    ]);
    expect(diagnostics).toEqual([]);
    if (!prepared.ok) throw new Error("unreachable");
    expect(prepared.prepared.units.get("src/system.tsx")!.unit.dynamicImports).toEqual([
      { specifier: "./melty", modulePath: "src/melty.ts" },
    ]);
  });

  it.each([
    [
      "a package specifier",
      'export const load = () => import("solid-js");',
      { specifier: "solid-js" },
    ],
    ["a computed specifier", "export const load = (name: string) => import(name);", {}],
    [
      "a constant package specifier",
      'const SOLID = "solid-js";\nexport const load = () => import(SOLID);',
      { specifier: "solid-js" },
    ],
  ])("refuses %s with use-static-import", async (_name, source, detail) => {
    const { diagnostics } = await verdict([{ path: "src/app.ts", source }]);
    expect(refusals(diagnostics)).toEqual([
      [
        "unsupported-construct",
        {
          reason: "unsupported-construct",
          kind: "DynamicImport",
          replacement: "use-static-import",
          ...detail,
          nodeId: expect.any(String),
        },
      ],
    ]);
  });

  it("refuses a target outside the partition with use-static-import", async () => {
    const { diagnostics } = await verdict(
      [
        {
          path: "src/app.ts",
          source:
            'import { createMelty } from "./melty";\nexport const make = () => createMelty();\n' +
            'export const load = () => import("./melty");\n',
        },
        { path: "src/melty.ts", source: MELTY },
      ],
      // An ESM module: a static import links it as a same-image external.
      ["src/melty.ts"],
    );
    expect(refusals(diagnostics)).toEqual([
      [
        "unsupported-construct",
        {
          reason: "unsupported-construct",
          kind: "DynamicImport",
          replacement: "use-static-import",
          specifier: "./melty",
          nodeId: expect.any(String),
        },
      ],
    ]);
  });

  it("refuses a target that declares a server function its client unit withholds", async () => {
    const { diagnostics } = await verdict([
      { path: "src/app.ts", source: 'export const load = () => import("./melty");' },
      {
        path: "src/melty.ts",
        source: `${MELTY}export async function save() { "use server"; return 1; }\n`,
      },
    ]);
    expect(refusals(diagnostics)).toEqual([
      [
        "unsupported-construct",
        {
          reason: "unsupported-construct",
          kind: "DynamicImport",
          replacement: "use-static-import",
          specifier: "./melty",
          binding: "save",
        },
      ],
    ]);
  });

  it("refuses a strict target with use-static-import: only a relaxed module has a namespace", async () => {
    const sources = [
      {
        path: "src/app.ts",
        source: 'export async function load() { "use server"; return import("./lib"); }\n',
      },
      { path: "src/lib.ts", source: '"use strict-profile";\nexport function f() { return 1; }\n' },
    ];
    const prepared = await prepareIssuerCase(sources, { projection: "server" });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));
    const issued = issuerOf(prepared);
    expect(refusals(issued.ok ? [] : issued.diagnostics)).toEqual([
      [
        "unsupported-construct",
        {
          reason: "unsupported-construct",
          kind: "DynamicImport",
          replacement: "use-static-import",
          specifier: "./lib",
          profile: "strict",
        },
      ],
    ]);
    // The same target relaxed admits. Server code reaches `f` statically: the projection walk does
    // not follow `import()`, and a declaration only the client owns refuses as above.
    const relaxed = await prepareIssuerCase(
      [
        {
          path: "src/app.ts",
          source:
            'import { f } from "./lib";\n' +
            'export async function load() { "use server"; f(); return import("./lib"); }\n',
        },
        { path: "src/lib.ts", source: "export function f() { return 1; }\n" },
      ],
      { projection: "server" },
    );
    if (!relaxed.ok) throw new Error(JSON.stringify(relaxed.diagnostics));
    const control = issuerOf(relaxed);
    expect(control.ok ? [] : refusals(control.diagnostics)).toEqual([]);
  });

  it("refuses a missing target KST_UNRESOLVED_IMPORT fix-import", async () => {
    await expect(
      prepareIssuerCase(
        [{ path: "src/app.ts", source: 'export const load = () => import("./gone");' }],
        {
          projection: "client",
        },
      ),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: { id: "fix-import", params: { specifier: "./gone", reason: "missing-module" } },
    });
  });
});
