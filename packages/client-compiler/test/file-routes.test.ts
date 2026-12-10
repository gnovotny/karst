import { expect, test } from "vitest";
import {
  declarationLocalNames,
  moduleCodeStatementsV1,
  type NfProjectEnvelope,
} from "@karst/nf-core";
import { ArrayLit, ImportDecl, Module, VarDecl } from "@karst/nf-core/nodes";
import { fileRouteInventoryV1 } from "@karst/nf-transform";
import { fileRoutesView } from "../src/compile/file-routes";

const inventory = fileRouteInventoryV1({
  routing: { directory: "src/routes", pages: "files" },
  modules: [],
  reservedHostPath: () => undefined,
});

test.each([
  { atoms: [] },
  { atoms: ["lib", "dom", "path", "src/types.d.ts"] },
  { atoms: ["server-module", "lib", "dom", "path", "src/types.d.ts"] },
])("manifest replacement preserves module directives and references: $atoms", ({ atoms }) => {
  const declaration = ImportDecl.build(
    ["package", "virtual:file-routes", "value", "pageRoutes", "pageRoutes"],
    [],
  );
  const file: NfProjectEnvelope["files"][number] = {
    path: "src/router.ts",
    module: Module.build(atoms, [declaration]),
    imports: [{ specifier: "virtual:file-routes", imported: "pageRoutes", local: "pageRoutes" }],
  };
  const view = fileRoutesView(file, inventory, () => undefined);
  expect(view.module.atoms).toEqual(atoms);
  expect(view.module.id).not.toBe(file.module.id);
  expect(view.imports).toEqual([]);
  const statements = moduleCodeStatementsV1(view.module);
  expect(statements).toHaveLength(1);
  const manifest = statements[0]!;
  if (!VarDecl.is(manifest)) throw new Error("manifest is not a variable declaration");
  expect(declarationLocalNames(manifest)).toEqual(["pageRoutes"]);
  const init = VarDecl.init(manifest);
  if (init === undefined || !ArrayLit.is(init)) throw new Error("manifest is not an array");
  expect(ArrayLit.elementCount(init)).toBe(0);
  expect(moduleCodeStatementsV1(file.module)).toEqual([declaration]);
  expect(fileRoutesView(file, inventory, () => undefined)).toBe(view);
});
