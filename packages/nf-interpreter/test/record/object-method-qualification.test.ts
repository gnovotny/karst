import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import type { NfProjectEnvelope } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { coldAdmit, issuerQualify } from "./cold-link";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

/** Strict: a `"use strict-profile"` server function. Relaxed: a client function under declaration grain. */
async function qualify(expression: string, relaxed: boolean) {
  const normalized = await normalizeProjectModules(
    [
      {
        path: "app.tsx",
        source: relaxed
          ? `export function inspect() { return ${expression}; }`
          : `"use server";\n"use strict-profile";\nexport async function inspect() { return ${expression}; }`,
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
  const admitted = coldAdmit(
    project,
    {
      partitionId: "nf",
      projection: relaxed ? "client" : "server",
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
    },
    relaxed ? { declarationOwnership: true, jsxTagReferences: true } : {},
  );
  expect(admitted.ok).toBe(true);
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
  return issuerQualify(admitted);
}

const METHODS = [
  "({ method() { return 1; } })",
  '({ ["method"]() { return 1; } })',
  "({ async method() { return 1; } })",
  "false ? ({ method() { return 1; } }) : null",
];

function refusal(kind: string, detail: Readonly<Record<string, unknown>> = {}) {
  return expect.objectContaining({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
    fault: "user",
    reason: "unsupported-construct",
    repair: {
      id: "choose-supported-execution-profile",
      params: expect.objectContaining({ reason: "unsupported-construct", kind, ...detail }),
    },
  });
}

describe("object method qualification", () => {
  it.each(METHODS)("strict refuses %s before activation", async (expression) => {
    const result = await qualify(expression, false);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("an object method qualified for strict interpretation");
    expect(result.diagnostics).toContainEqual(refusal("object-method"));
  });

  it.each(METHODS)("relaxed admits %s", async (expression) => {
    expect((await qualify(expression, true)).ok).toBe(true);
  });

  it("relaxed admits a sync generator method and refuses an async one by its flavor", async () => {
    expect((await qualify("({ *method() { yield 1; } })", true)).ok).toBe(true);
    const result = await qualify("({ async *method() {} })", true);
    expect(result.ok).toBe(false);
    if (result.ok)
      throw new Error("an async generator method qualified for relaxed interpretation");
    expect(result.diagnostics).toContainEqual(
      refusal("FunctionExpr", { flavor: "async-generator" }),
    );
  });

  it("strict refuses import.meta.env", async () => {
    // Strict interpretation reads no environment (the gate refuses KST_STRICT_MODULE_READS_ENV first).
    const result = await qualify("import.meta.env.PUBLIC_X", false);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("strict qualified import.meta.env");
    expect(result.diagnostics).toContainEqual(refusal("ImportMetaEnv"));
  });

  it.each([false, true])(
    "keeps function-valued properties supported (relaxed=%s)",
    async (relaxed) => {
      expect((await qualify("({ method: function () { return 1; } })", relaxed)).ok).toBe(true);
    },
  );

  it("relaxed admits import.meta.env", async () => {
    expect((await qualify("import.meta.env.PUBLIC_X", true)).ok).toBe(true);
  });
});
