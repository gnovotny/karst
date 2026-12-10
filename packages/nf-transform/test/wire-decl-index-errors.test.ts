import { expect, test } from "vitest";

import { normalizeProjectModules } from "../src/project";
import { admitWireProject, type WireAdmissionFile } from "../src/wire-admission";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const MAIN_PATH = "app/main.tsx";
const MAIN_SOURCE = `import { query } from "@solidjs/router";
import { TODOS_KEY as QUERY_KEY } from "./keys";
export const todos = query(async (projectId: string): Promise<string> => {
  "use server";
  return projectId;
}, QUERY_KEY);
`;

async function forgedImportedBinding(): Promise<readonly WireAdmissionFile[]> {
  const project = await normalizeProjectModules(
    [
      { path: "app/keys.ts", source: 'export const TODOS_KEY = "todos";\n' },
      { path: MAIN_PATH, source: MAIN_SOURCE },
    ],
    {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  );
  return project.files.map(({ path, nf, imports }) => ({
    path,
    nf,
    imports: imports.map((binding) =>
      binding.specifier === "./keys.ts" ? { ...binding, imported: "MISSING_KEY" } : binding,
    ),
  }));
}

test("a rebound carried import manifest is a user wire refusal", async () => {
  await expect(admitWireProject(await forgedImportedBinding(), "wire")).rejects.toMatchObject({
    code: "KST_MALFORMED_WIRE_INPUT",
    fault: "user",
    repair: { id: "refuse-wire" },
  });
});

test("a rebound carried import manifest is an internal system fault", async () => {
  await expect(admitWireProject(await forgedImportedBinding(), "internal")).rejects.toMatchObject({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    repair: { id: "report-system-fault" },
  });
});
