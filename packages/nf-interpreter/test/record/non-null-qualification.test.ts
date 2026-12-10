import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  chainNonNullAssertionCount,
  type NfProjectEnvelope,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { coldAdmit, issuerQualify } from "./cold-link";

async function qualify(expression: string) {
  const normalized = await normalizeProjectModules(
    [
      {
        path: "app.tsx",
        source: `"use server";\n"use strict-profile";\nexport async function inspect(value) { return ${expression}; }`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const project: NfProjectEnvelope = {
    files: normalized.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
    exports: projectExportRowsV1(normalized.files),
  };
  const module = project.files[0]!.module;
  const declaration = module.children.find((node) => node.kind === "FuncDecl")!;
  const admitted = coldAdmit(project, {
    partitionId: "nf",
    projection: "server",
    ownedModules: [{ modulePath: "app.tsx", moduleId: module.id }],
    owned: [
      {
        modulePath: "app.tsx",
        localName: "inspect",
        nodeId: declaration.id,
        cellKind: "definition",
      },
    ],
    entries: [
      {
        entryId: "inspect",
        modulePath: "app.tsx",
        exportName: "inspect",
        callAbi: "linked-call/1",
      },
    ],
    externalPartitions: [],
    partitionDependencyEdges: [],
    environment: [],
  });
  expect(admitted.ok).toBe(true);
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
  return { module, result: issuerQualify(admitted) };
}

describe("non-null assertions refuse strict interpretation before activation", () => {
  it.each([
    "value?.member!.next",
    'value?.["member"]!!.next',
    "value?.()!.next",
    "value?.member.next!.last",
    "false ? value?.member!.next : null",
  ])("refuses retained assertion in %s", async (expression) => {
    const { module, result } = await qualify(expression);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("asserted chain qualified for strict interpretation");
    const marked = [];
    const pending = [module];
    for (const node of pending) {
      if ((chainNonNullAssertionCount(node) ?? 0) > 0) marked.push(node);
      pending.push(...node.children);
    }
    expect(marked).toHaveLength(1);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        fault: "user",
        reason: "unsupported-construct",
        repair: {
          id: "choose-supported-execution-profile",
          params: {
            reason: "unsupported-construct",
            kind: marked[0]!.kind,
            nodeId: marked[0]!.id,
          },
        },
      }),
    );
  });

  it("continues to qualify strict optional chaining", async () => {
    expect((await qualify("value?.member.next")).result.ok).toBe(true);
  });
});
