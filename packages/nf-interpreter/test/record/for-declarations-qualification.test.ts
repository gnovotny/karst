import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";

import { coldAdmit, issuerQualify } from "./cold-link";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

test("relaxed qualification recognizes await in the shifted test and update slots", async () => {
  const normalized = await normalizeProjectModules(
    [
      {
        path: "app.tsx",
        source: `
export async function run(p: Promise<number>) {
  for (let i = await p, j = i, k = await p; i < await p; i += await p) {
    j += k;
  }
  return 0;
}`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const file = normalized.files[0]!;
  const declaration = file.nf.children[0]!;
  const admitted = coldAdmit(
    {
      files: [{ path: file.path, module: file.nf, imports: file.imports }],
      exports: [{ name: "run", modulePath: file.path }],
    },
    {
      partitionId: "nf",
      projection: "client",
      ownedModules: [{ modulePath: file.path, moduleId: file.nf.id }],
      owned: [
        { modulePath: file.path, localName: "run", nodeId: declaration.id, cellKind: "definition" },
      ],
      entries: [
        {
          entryId: "run",
          modulePath: file.path,
          exportName: "run",
          callAbi: "linked-call/1",
        },
      ],
      externalPartitions: [],
      partitionDependencyEdges: [],
      environment: [],
    },
    { declarationOwnership: true, jsxTagReferences: true },
  );
  expect(admitted.ok).toBe(true);
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
  const qualified = issuerQualify(admitted);
  expect(qualified.ok, qualified.ok ? undefined : JSON.stringify(qualified.diagnostics)).toBe(true);
});
