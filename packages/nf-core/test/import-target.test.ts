import { describe, expect, test } from "vitest";

import {
  deriveImportManifestV1,
  exactImportSpecifier,
  importTargetOf,
  importTargetSpecifier,
  isImportStatement,
  resolveImportTarget,
} from "../src/index";

const known = new Set(["src/api.ts", "src/lib/util.tsx", "src/twin.ts", "src/twin.tsx"]);

describe("import targets", () => {
  test("resolveImportTarget: project module, CSS, package, unresolved and refusals", () => {
    expect(resolveImportTarget("src/app.tsx", "./api", known)).toEqual({
      kind: "project",
      target: "src/api.ts",
    });
    expect(resolveImportTarget("src/app.tsx", "./api.ts", known)).toEqual({
      kind: "project",
      target: "src/api.ts",
    });
    expect(resolveImportTarget("src/lib/x.ts", "./util", known)).toEqual({
      kind: "project",
      target: "src/lib/util.tsx",
    });
    expect(resolveImportTarget("src/app.tsx", "./app.css", known)).toEqual({
      kind: "project",
      target: "src/app.css",
    });
    expect(resolveImportTarget("src/app.tsx", "@solidjs/router", known)).toEqual({
      kind: "package",
      target: "@solidjs/router",
    });
    expect(resolveImportTarget("src/app.tsx", "./missing", known)).toEqual({
      kind: "unresolved",
      target: "src/missing",
    });
    expect(resolveImportTarget("src/app.tsx", "../src/./missing.ts", known)).toEqual({
      kind: "unresolved",
      target: "src/missing.ts",
    });
    expect(resolveImportTarget("src/app.tsx", "../../escape", known)).toEqual({
      refusal: "escape",
    });
    expect(resolveImportTarget("src/app.tsx", "/abs", known)).toEqual({
      refusal: "invalid-package",
    });
    // The save gate refuses twins (KST_MODULE_PATH_INVALID), so a path set holding both is a caller fault.
    expect(() => resolveImportTarget("src/app.tsx", "./twin", known)).toThrow(TypeError);
    // An explicit extension names one twin.
    expect(resolveImportTarget("src/app.tsx", "./twin.tsx", known)).toEqual({
      kind: "project",
      target: "src/twin.tsx",
    });
  });

  test("importTargetSpecifier: one spelling per target that resolves back to it", () => {
    const spell = (
      kind: "project" | "package" | "unresolved",
      target: string,
      from = "src/app.tsx",
    ) => importTargetSpecifier({ kind, target }, from, known);
    expect(spell("project", "src/api.ts")).toBe("./api");
    expect(spell("project", "src/lib/util.tsx")).toBe("./lib/util");
    expect(spell("project", "src/api.ts", "src/lib/x.ts")).toBe("../api");
    expect(spell("project", "src/twin.tsx")).toBe("./twin.tsx");
    expect(spell("project", "src/app.css")).toBe("./app.css");
    expect(spell("package", "solid-js")).toBe("solid-js");
    expect(spell("unresolved", "src/missing.ts")).toBe("./missing.ts");
    expect(spell("unresolved", "lib/missing", "app/main.tsx")).toBe("../lib/missing");
    for (const [kind, target] of [
      ["project", "src/api.ts"],
      ["project", "src/twin.tsx"],
      ["unresolved", "src/missing.ts"],
      ["package", "solid-js"],
    ] as const) {
      expect(resolveImportTarget("src/app.tsx", spell(kind, target), known)).toEqual({
        kind,
        target,
      });
    }
  });

  test("exactImportSpecifier: a spelling that names its target whatever twins exist", () => {
    const exact = (
      kind: "project" | "package" | "unresolved",
      target: string,
      from = "src/app.tsx",
    ) => exactImportSpecifier({ kind, target }, from);
    expect(exact("project", "src/api.ts")).toBe("./api.ts");
    expect(exact("project", "src/api.ts", "src/lib/x.ts")).toBe("../api.ts");
    expect(exact("project", "src/twin.tsx")).toBe("./twin.tsx");
    expect(exact("unresolved", "src/missing")).toBe("./missing");
    expect(exact("package", "solid-js")).toBe("solid-js");
    const withoutTwin = new Set(["src/api.ts"]);
    const withTwin = new Set(["src/api.ts", "src/api.tsx"]);
    for (const paths of [withoutTwin, withTwin]) {
      expect(resolveImportTarget("src/app.tsx", exact("project", "src/api.ts"), paths)).toEqual({
        kind: "project",
        target: "src/api.ts",
      });
    }
  });

  test("importTargetOf and isImportStatement read the import kinds only", () => {
    expect(
      importTargetOf({ kind: "SideEffectImport", atoms: ["project", "src/a.ts"], children: [] }),
    ).toEqual({ kind: "project", target: "src/a.ts" });
    expect(
      importTargetOf({ kind: "ImportType", atoms: ["package", "m", "type"], children: [] }),
    ).toEqual({ kind: "package", target: "m" });
    expect(importTargetOf({ kind: "VarDecl", atoms: ["const"], children: [] })).toBeUndefined();
    expect(isImportStatement({ kind: "SideEffectImport" })).toBe(true);
    expect(isImportStatement({ kind: "ImportType" })).toBe(false);
  });

  test("deriveImportManifestV1 routes through re-exports, reading each barrel's statements once", () => {
    type Node = { kind: string; atoms: string[]; exported?: boolean; children: Node[] };
    const node = (kind: string, atoms: string[], exported?: boolean): Node => ({
      kind,
      atoms,
      ...(exported ? { exported } : {}),
      children: [],
    });
    let barrelReads = 0;
    const barrelStatements = [
      node("ImportDecl", ["project", "src/a.ts", "value", "a", "a", "value", "b", "b"], true),
      node("ImportDecl", ["project", "src/c.ts", "value", "c", "c"], true),
      node("ImportDecl", ["package", "solid-js", "value", "createSignal", "createSignal"], true),
    ];
    const barrel: Node = {
      kind: "Module",
      atoms: [],
      children: new Proxy(barrelStatements, {
        get(target, key, receiver) {
          if (key === "slice") barrelReads += 1;
          return Reflect.get(target, key, receiver);
        },
      }),
    };
    const modules = new Map<string, Node>([
      ["src/barrel.ts", barrel],
      ["src/a.ts", { kind: "Module", atoms: [], children: [] }],
    ]);
    const main: Node = {
      kind: "Module",
      atoms: [],
      children: [
        node("ImportDecl", [
          "project",
          "src/barrel.ts",
          "value",
          "a",
          "a",
          "value",
          "b",
          "bb",
          "value",
          "c",
          "c",
          "value",
          "createSignal",
          "createSignal",
          "type",
          "T",
          "T",
        ]),
        node("NamespaceImportDecl", ["package", "solid-js/web", "value", "web"]),
      ],
    };
    // Project rows spell the exact path (`exactImportSpecifier`): no row depends on which twins exist.
    expect(deriveImportManifestV1("src/main.ts", main, (path) => modules.get(path))).toEqual([
      { local: "a", imported: "a", specifier: "./a.ts" },
      { local: "bb", imported: "b", specifier: "./a.ts" },
      // A hop outside the known modules ends the chain at that hop.
      { local: "c", imported: "c", specifier: "./c.ts" },
      // A re-export to a non-project target has no route; the row keeps its statement target.
      { local: "createSignal", imported: "createSignal", specifier: "./barrel.ts" },
      { local: "web", imported: "*", specifier: "solid-js/web" },
    ]);
    expect(barrelReads).toBe(1);
  });
});
