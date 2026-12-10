import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { coldAdmit, issuerQualify } from "../../nf-interpreter/test/record/cold-link";
import { decode, encode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules, printProject } from "@karst/nf-transform";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";

const sources = ["schema", "operations", "data", "App"].map((name) => ({
  path: `src/${name}.tsx`,
  source: readFileSync(
    new URL(`./fixtures/native-csv-capture/${name}.tsx.txt`, import.meta.url),
    "utf8",
  ),
}));

test("exact batch22 CSV and callback tuples survive canonical source and native admission", async () => {
  // The original candidate, before ambient-name workarounds. This checks NF/
  // native admission; independent installed TypeScript errors remain separate.
  const project = await deriveProject(sources, {
    routing: undefined,
    artifactPins: {
      programId: "program:native-csv-capture",
      activationId: "activation:native-csv-capture",
    },
  });
  const normalized = {
    files: project.files.map(normalizedSourceFileForDerivedV1),
    autofixCount: project.autofixCount,
    rewrites: project.rewrites,
    classDegrades: [],
  };
  const reprinted = printProject({
    ...normalized,
    files: normalized.files.map((file) => ({ ...file, nf: decode(encode(file.nf)) })),
  });
  const reparsed = await deriveProject(
    reprinted.map(({ path, text: source }) => ({ path, source })),
    {
      routing: undefined,
      artifactPins: {
        programId: "program:native-csv-capture",
        activationId: "activation:native-csv-capture",
      },
    },
  );
  expect(
    reparsed.files.map(normalizedSourceFileForDerivedV1).map((file) => [file.path, file.nf.id]),
  ).toEqual(normalized.files.map((file) => [file.path, file.nf.id]));
  const client = await admittedNativeClientInput({
    project: normalized,
    projectId: "native-csv-capture",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
  });
  expect(client.revision.declarations.some((row) => row.source.includes("new Blob"))).toBe(true);
  expect(client.revision.declarations.some((row) => row.source.includes("as const"))).toBe(true);
});

test.each(["Blob", "File", "URL", "encodeURIComponent"])(
  "normal linked interpretation does not inherit browser ambient %s",
  async (name) => {
    const normalized = await normalizeProjectModules(
      [{ path: "capture.tsx", source: `export function capture() { return ${name}; }` }],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const file = normalized.files[0]!;
    const cold = coldAdmit(
      {
        files: [{ module: file.nf, path: file.path, imports: file.imports }],
        exports: [{ name: "capture", modulePath: file.path }],
      },
      {
        partitionId: "nf",
        projection: "server",
        ownedModules: [{ modulePath: file.path, moduleId: file.nf.id }],
        owned: [
          {
            modulePath: file.path,
            localName: "capture",
            nodeId: file.nf.children[0]!.id,
            cellKind: "definition",
          },
        ],
        entries: [
          {
            entryId: "capture",
            modulePath: file.path,
            exportName: "capture",
            callAbi: "linked-call/1",
          },
        ],
        externalPartitions: [],
        partitionDependencyEdges: [],
        environment: [],
      },
    );
    const result = cold.ok ? issuerQualify(cold) : cold;
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("normal linked interpretation inherited browser ambient");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "missing-binding",
        localName: name,
      }),
    );
  },
);
