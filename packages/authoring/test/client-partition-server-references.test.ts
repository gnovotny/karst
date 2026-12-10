import { expect, test } from "vitest";
import { nativeFactsViewV1 } from "@karst/nf-transform";
import { asReleaseImageId } from "@karst/atlas";
import { clientOwnerCompilationFactsV1 } from "@karst/client-compiler/session-compile";
import { deriveProject } from "../src/project-derive.js";
import {
  clientRevisionClaimOwnerV1,
  compileRevisionImage,
  compileClientRevisionClaimPartitionV1,
} from "../src/client-revision-core.js";
import { nativeDataEvidenceV1 } from "../src/native-owner-evidence.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";

test("bounded client compilation retains and verifies required foreign server references", async () => {
  const sources = [
    {
      path: "app/api.tsx",
      source: 'export async function load(): Promise<string> { "use server"; return "ok"; }',
    },
    {
      path: "app/main.tsx",
      source:
        'import { load } from "./api"; export function App() { return <main>{load()}</main>; }',
    },
    {
      path: "app/spare.tsx",
      source:
        'export function Spare() { const other = async () => { "use server"; return 2; }; return <aside>{other()}</aside>; }',
    },
  ];
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "bounded-references", activationId: "bounded-activation" },
  });
  const project = {
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
    autofixCount: derived.autofixCount,
    rewrites: [],
    classDegrades: [],
  };
  const manifest = await compileRevisionImage({
    project,
    projectId: "bounded-references",
    admittedServerReferences: derived.nativeServerReferences,
    clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
    ports: { publish: async (modules) => ({ imageId: asReleaseImageId(modules[0]!.hash) }) },
  });
  const before = clientRevisionClaimOwnerV1(manifest);
  if (before === undefined || derived.nativeServerReferences === undefined)
    throw new Error("No native owner");
  expect(derived.nativeServerReferences.references.map((row) => row.modulePath)).toContain(
    "app/spare.tsx",
  );
  const file = project.files.find((row) => row.path === "app/main.tsx")!;
  const target = project.files.find((row) => row.path === "app/api.tsx")!;
  const declaration = target.nf.children.find((node) => node.atoms.includes("load"))!;
  const verificationFiles = [file, target];
  const view = nativeFactsViewV1({
    files: project.files.map((row) => ({ path: row.path, module: { nf: row.nf } })),
  });
  const currentCompilerFacts = {
    ownerProject: { ...project, files: [file], exports: new Map([["App", file.path]]) },
    verificationProject: {
      ...project,
      files: verificationFiles,
      exports: new Map([
        ["App", file.path],
        ["load", target.path],
      ]),
    },
    ownerCompilation: clientOwnerCompilationFactsV1({
      entry: before.entry,
      owner: file,
      resolvedTargets: [
        {
          routedSpecifier: "./api.tsx",
          targetPath: target.path,
          targetModuleId: target.nf.id,
          exports: [{ authored: "load", declaration }],
        },
      ],
    }),
    admittedEntityNames: [],
    sources: sources.filter((row) => row.path !== "app/spare.tsx"),
    nativeEvidence: nativeDataEvidenceV1(
      view,
      verificationFiles.map((row) => row.path),
    ),
    view,
  };
  const input = {
    before,
    file,
    generatedOwners: "unchanged" as const,
    entryOwner: "unchanged" as const,
    currentCompilerFacts,
    currentAdmittedServerReferences: derived.nativeServerReferences,
  };
  const compiled = await compileClientRevisionClaimPartitionV1(input);
  expect(compiled.path).toBe(file.path);
  const mismatched = {
    ...derived.nativeServerReferences,
    references: derived.nativeServerReferences.references.map((row) =>
      row.modulePath === target.path ? { ...row, declarationId: `b3:${"f".repeat(32)}` } : row,
    ),
  };
  await expect(
    compileClientRevisionClaimPartitionV1({
      ...input,
      currentAdmittedServerReferences: mismatched,
    }),
  ).rejects.toThrow("reference declaration has no exact NF correspondence");
}, 120_000);
