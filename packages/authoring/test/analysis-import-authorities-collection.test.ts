import { expect, test } from "vitest";

import { analysisImportAuthoritiesOf } from "../src/analysis-import-authorities";
import { deriveColdSemanticProject } from "../src/project-derive";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

test("import authority uses the complete private collection roster and generated export names", async () => {
  const project = await deriveColdSemanticProject(
    [
      {
        path: "app/private.ts",
        source: `
import { collection } from "karst/db";
const LocalTasks = collection("tasks", { title: { type: "text" } });
`,
      },
      {
        path: "app/operations.ts",
        source: `
import { find as load, drizzle } from "karst/db";
import * as schema from "karst/db/schema";
export async function list() { "use server"; return load({ collection: "tasks" }); }
export async function raw() { "use server"; return String(drizzle); }
`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const file = project.files.find((row) => row.path === "app/operations.ts")!;
  const authority = analysisImportAuthoritiesOf(project, file.path, file.imports);
  expect(authority.collections.map((row) => row.name)).toEqual(["tasks"]);
  expect(authority.collectionOperationImports).toEqual([{ local: "load", operation: "find" }]);
  expect(authority.tableImports).toEqual([{ local: "schema", exported: "tasks", entity: "tasks" }]);
  // The import node keeps its bindings in canonical order, so the manifest lists `drizzle` first.
  expect(authority.capabilityImports).toEqual([
    { local: "drizzle", path: ["db"] },
    { local: "load", path: ["db"] },
  ]);
});
