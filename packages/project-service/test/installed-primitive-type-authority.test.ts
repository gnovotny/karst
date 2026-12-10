/**
 * Product installed-checker dialect-composition / no-ambient seam.
 * `emitProjectDialectDts` of the serving projection must not redeclare
 * Solid primitives as ambient globals. Installed overload proof lives in
 * `packages/ts-checker/test/installed-primitive-type-authority.test.ts`.
 */
import ts from "@typescript/typescript6";
import { emitProjectDialectDts } from "@karst/nf-transform";
import { installedCheckerProjectDialectV1 } from "@karst/ts-checker";
import { describe, expect, test } from "vitest";

import { createProjectCatalogServing } from "../src/catalog-serving.js";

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
    "project-dialect.d.ts",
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

describe("product installed-checker dialect composition", () => {
  test("ambient name guard treats function and const/any forms as the same leak", () => {
    expect(declaredValueNames("declare function createEffect(): void;\n")).toContain(
      "createEffect",
    );
    expect(declaredValueNames("declare const createEffect: any;\n")).toContain("createEffect");
    expect(declaredValueNames("declare const effect: any;\n")).toContain("effect");
    expect(declaredValueNames("declare function onCleanup(): void;\n")).toContain("onCleanup");
  });

  test("product dialect omits primitive ambients, including createEffect", () => {
    const source = emitProjectDialectDts(createProjectCatalogServing().servingProjection);
    const dialect = installedCheckerProjectDialectV1(source);
    const names = declaredValueNames(dialect.source);
    for (const name of FORBIDDEN_AMBIENT_NAMES) {
      expect(names, name).not.toContain(name);
    }
    expect(dialect.source).not.toContain('typeof import("solid-js").createSignal');
    expect(dialect.source).not.toContain('typeof import("solid-js").createEffect');
    expect(dialect.path).toBe("__karst_checker__/project-dialect.d.ts");
    expect(dialect.source).not.toContain("declare function entity");
    expect(dialect.source).not.toContain("declare const t");
  });
});
