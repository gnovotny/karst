import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { normalizeProjectModules } from "@karst/nf-transform";
import { coldAdmit, issuerQualify } from "../../nf-interpreter/test/record/cold-link";
import { printModule } from "@karst/nf-transform/print";
import { decode, encode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { expect, test } from "vitest";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";

const source = `const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
export function App() {
  return <main title={money(1234.5)}><p>{money(12.5)}</p>
    <button onClick={() => console.log(money(1))}>Format</button></main>;
}`;

test("native Intl money formatting survives source, canonical wire and client admission", async () => {
  // Exact money helper from batch18 run5 call4, isolated from its independent
  // callback/type errors. Intl is browser ambient, not interpreted stdlib.
  const root = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  expect(
    await normalizeSource(
      printModule(decode(encode(root)), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    ),
  ).toEqual(root);
  const project = await deriveProject([{ path: "src/App.tsx", source }], {
    routing: undefined,
    artifactPins: { programId: "program:client-intl", activationId: "activation:client-intl" },
  });
  const client = await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "client-intl",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
  });
  expect(client.revision.declarations.some((row) => row.source.includes("Intl.NumberFormat"))).toBe(
    true,
  );
});

test("normal linked interpretation does not inherit the native Intl ambient", async () => {
  const normalized = await normalizeProjectModules(
    [
      {
        path: "amount.tsx",
        source: `export function amount(value: number) { return new Intl.NumberFormat("en-US").format(value); }`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const file = normalized.files[0]!;
  const cold = coldAdmit(
    {
      files: [{ module: file.nf, path: file.path, imports: file.imports }],
      exports: [{ name: "amount", modulePath: file.path }],
    },
    {
      partitionId: "nf",
      projection: "server",
      ownedModules: [{ modulePath: file.path, moduleId: file.nf.id }],
      owned: [
        {
          modulePath: file.path,
          localName: "amount",
          nodeId: file.nf.children[0]!.id,
          cellKind: "definition",
        },
      ],
      entries: [
        {
          entryId: "amount",
          modulePath: file.path,
          exportName: "amount",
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
  if (result.ok) throw new Error("normal linked interpretation admitted ambient Intl");
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      fault: "user",
      reason: "missing-binding",
      localName: "Intl",
      repair: {
        id: "choose-supported-execution-profile",
        params: { reason: "missing-binding", binding: "Intl" },
      },
    }),
  );
});
