import { describe, expect, test } from "vitest";
import { createClientRestoreGuardV1 } from "@karst/client-compiler/session-compile";
import { hashCanonicalId } from "@karst/crypto";
import { nativeFactsViewV1 } from "@karst/nf-transform";
import { buildDeclIndex, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { admitSelectedArtifactForServing, releaseImageIdOfArtifact } from "@karst/app-host";

import { committedEntities, projectEntityStatementsAtOwnerV1 } from "../src/entity-statement.js";
import {
  projectServerContributorProjectionOriginV1,
  projectServerContributorProjectionV1,
} from "../src/project-server-contributor-projection.js";
import {
  deriveProject,
  deriveColdSemanticProject,
  normalizedSourceFileForDerivedV1,
} from "../src/project-derive.js";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish.js";
import { serverInterpreterEnvironmentModulePath } from "@karst/app-host/publication";
import { planNativeServerReferences } from "../src/native-server-references.js";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree.js";
import {
  deriveServerOperations,
  mergeServerOperationDerivationRostersV1,
  serverOperationContributorPathsV1,
} from "../src/server-operation-derive.js";
import {
  rebindServerOperationArtifactUiV1,
  serverOperationClaimOwnerFromArtifactV1,
} from "../src/server-operation-artifact.js";
import { projectAdmissionServerCallableAnalysisV1 } from "../src/project-admission-policy-facts.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";

const PINS = Object.freeze({
  programId: "program:server-contributor-projection",
  activationId: "activation:server-contributor-projection",
});
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;

async function contributorProject() {
  const sources = [
    {
      path: "app/bare.tsx",
      source: "export function bareHelper(value) { return value + 1; }\n",
    },
    {
      path: "app/deep.tsx",
      source: "export function deepHelper(value) { return value * 2; }\n",
    },
    {
      path: "app/bridge.tsx",
      source: [
        'import { deepHelper as importedDeep } from "./deep";',
        "export function bridge(value) { return importedDeep(value); }",
        "",
      ].join("\n"),
    },
    {
      path: "app/entities.tsx",
      source: [
        'import { collection } from "karst/db";',
        'export const Company = collection("company", { name: { type: "text" } });',
        'export const Deal = collection("deal", { company: { type: "relationship", collection: "company" } });',
        "",
      ].join("\n"),
    },
    {
      path: "app/main.tsx",
      source: [
        'import { action } from "@solidjs/router";',
        'import { bridge as importedBridge } from "./bridge";',
        'import { Company } from "./entities";',
        'import { unrelated } from "./unrelated";',
        "function localHelper(value) { return importedBridge(value); }",
        'export const item = action(async (value: number): Promise<number> => { "use server"; Company; return localHelper(bareHelper(value)); });',
        "",
      ].join("\n"),
    },
    {
      path: "app/unrelated.tsx",
      source: "export function unrelated() { return 0; }\n",
    },
  ];
  // `bareHelper` is a bare cross-file export supplied by the opt-in import repair.
  const project = await deriveColdSemanticProject(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    autoRepair: true,
  });
  const normalizedFiles = project.files.map(normalizedSourceFileForDerivedV1);
  const operations = await deriveServerOperations(
    project,
    buildDeclIndex(
      normalizedFiles.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      })),
    ),
    PINS,
    planNativeServerReferences(nativeFactsViewV1(project), project),
  );
  return Object.freeze({
    ...project,
    serverOperations: operations.serverOperations,
    nativeRouterQueryCallables: operations.nativeRouterQueryCallables,
    serverCallableAnalysis: operations.callableAnalysis,
  });
}

describe("project server contributor projection", () => {
  test("supplies authentic policy callable analysis for an interpreted server publication", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source:
            '"use server";\n"use interpreter";\nexport function increment(value: number) { return value + 1; }\n',
        },
        {
          path: "app/client.tsx",
          source:
            'import { action } from "@solidjs/router";\nimport { increment } from "./main";\nexport const add = action(increment, "increment");\nexport function App() { return <main>client</main>; }\n',
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    const file = project.files.find((file) => file.path === "app/main.tsx")!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant:interpreted-contributor",
      profile: BOUNDED_SERVER_NF_PROFILE,
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      base: {
        modulePath: file.path,
        imports: file.imports,
        serverOperations: project.serverOperations,
      },
    });
    expect(artifact.serverRecordId).toBeDefined();
    // An interpreted server image carries the modules the server reads as analysis data, as an
    // ESM image does: the client module that names the action is not one of them.
    expect(artifact.canonicalProject?.files.map((entry) => entry.path)).toEqual(["app/main.tsx"]);
    const owner = serverOperationClaimOwnerFromArtifactV1(artifact)!;
    expect(owner.rows).toHaveLength(1);
    expect(projectAdmissionServerCallableAnalysisV1(owner)).toBe(project.serverCallableAnalysis);
    expect(() => projectAdmissionServerCallableAnalysisV1({ ...owner })).toThrow(
      "authenticated emitted output",
    );
  });

  test("a restore attempt's accepted server artifact id skips admission under its guard", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source:
            '"use server";\n"use interpreter";\nexport function increment(value: number) { return value + 1; }\n',
        },
        {
          path: "app/client.tsx",
          source:
            'import { action } from "@solidjs/router";\nimport { increment } from "./main";\nexport const add = action(increment, "increment");\nexport function App() { return <main>client</main>; }\n',
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    const file = project.files.find((file) => file.path === "app/main.tsx")!;
    /** One emission's owner, encoded under `restore`, with its admissions. */
    const emitted = async (
      restore?: Parameters<typeof serverOperationClaimOwnerFromArtifactV1>[1],
    ) => {
      const artifact = await buildPartitionedVersionArtifact({
        project,
        tenantId: "tenant:guarded-admission",
        profile: BOUNDED_SERVER_NF_PROFILE,
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        admission: "deferred",
        base: {
          modulePath: file.path,
          imports: file.imports,
          serverOperations: project.serverOperations,
        },
      });
      let admissions = 0;
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === "server-host.admit-preview-artifact") admissions += amount;
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        const owner = serverOperationClaimOwnerFromArtifactV1(artifact, restore)!;
        return { owner, admissions };
      } finally {
        delete global.__karstWorkSinkV1;
      }
    };
    const accepted = await emitted();
    expect(accepted.admissions).toBe(1);

    const matchGuard = createClientRestoreGuardV1();
    const match = await emitted({
      acceptedArtifactId: accepted.owner.artifactAuthorityId,
      guard: matchGuard,
    });
    expect(match.admissions).toBe(0);
    expect(matchGuard.used).toBe(true);
    expect(match.owner.artifactAuthorityId).toBe(accepted.owner.artifactAuthorityId);
    expect(match.owner.artifactBytes).toEqual(accepted.owner.artifactBytes);

    // Another id: the artifact is admitted, and the guard's comparison will reject it.
    const mismatchGuard = createClientRestoreGuardV1();
    const mismatch = await emitted({
      acceptedArtifactId: hashCanonicalId("b3:", new TextEncoder().encode("another artifact")),
      guard: mismatchGuard,
    });
    expect(mismatch.admissions).toBe(1);
    expect(mismatchGuard.used).toBe(false);
    expect(mismatch.owner.artifactAuthorityId).toBe(accepted.owner.artifactAuthorityId);
  });

  test("retains exact bare-export and transitive imported/local callable suppliers", async () => {
    const project = await contributorProject();
    const rows = mergeServerOperationDerivationRostersV1(
      project.serverOperations!,
      project.nativeRouterQueryCallables!,
    );
    expect(rows).toHaveLength(1);
    // The action reads `Company`, so its entity module is a contributor too.
    expect(serverOperationContributorPathsV1(rows[0]!)).toEqual([
      "app/bare.tsx",
      "app/bridge.tsx",
      "app/deep.tsx",
      "app/entities.tsx",
      "app/main.tsx",
    ]);

    const entityFile = project.files.find((file) => file.path === "app/entities.tsx")!;
    const entities = [...committedEntities(entityFile.module).values()];
    expect(entities.map((entity) => entity.name)).toEqual(["company", "deal"]);
    const projection = projectServerContributorProjectionV1({
      rows,
      entities,
      callableAnalysis: project.serverCallableAnalysis!,
      serverModules: undefined,
    });
    expect(projection).not.toBeNull();
    expect(projection!.contributorPaths).toEqual([
      "app/bare.tsx",
      "app/bridge.tsx",
      "app/deep.tsx",
      "app/entities.tsx",
      "app/main.tsx",
    ]);
    expect(projection!.entityPaths).toEqual(["app/entities.tsx"]);
    expect(projection!.canonicalProject.files.map((file) => file.path)).toEqual([
      "app/bare.tsx",
      "app/bridge.tsx",
      "app/deep.tsx",
      "app/entities.tsx",
      "app/main.tsx",
    ]);
    const projectedMain = projection!.canonicalProject.files.find(
      (file) => file.path === "app/main.tsx",
    )!;
    expect(projectedMain.imports.map((binding) => binding.local)).toEqual([
      "action",
      "importedBridge",
      "Company",
      "bareHelper",
    ]);
    expect(() => buildDeclIndex(projection!.canonicalProject.files)).not.toThrow();
    expect(projection!.canonicalProject.exports).toEqual([
      { name: "Company", modulePath: "app/entities.tsx" },
      { name: "Deal", modulePath: "app/entities.tsx" },
      { name: "bareHelper", modulePath: "app/bare.tsx" },
      { name: "bridge", modulePath: "app/bridge.tsx" },
      { name: "deepHelper", modulePath: "app/deep.tsx" },
      { name: "item", modulePath: "app/main.tsx" },
    ]);
    const origin = projectServerContributorProjectionOriginV1(projection!);
    expect(origin).toMatchObject({ rows });
    // The derivation records the project it ran over, before its server rosters were attached.
    expect(origin!.derivation.project).toEqual({
      id: project.id,
      files: project.files,
      rewrites: project.rewrites,
      autofixCount: project.autofixCount,
    });
    expect(origin!.derivation.project.files).toBe(project.files);
    expect(projectServerContributorProjectionOriginV1(projection!.canonicalProject)).toBe(
      projectServerContributorProjectionOriginV1(projection!),
    );
  });

  test("rejects rows without the exact derivation provenance", async () => {
    const project = await contributorProject();
    const row = project.serverOperations![0]!;
    expect(() =>
      projectServerContributorProjectionV1({
        rows: Object.freeze([Object.freeze({ ...row })]),
        entities: Object.freeze([]),
        callableAnalysis: project.serverCallableAnalysis!,
        serverModules: undefined,
      }),
    ).toThrow("authentic derivation roster");
  });

  test("admits an inline action that passes an imported project callable as data", async () => {
    // An imported function passed as a value is a call edge (effects admission plan, ruling 3).
    const project = await deriveProject(
      [
        {
          path: "app/helper.ts",
          source: "export function helper(): boolean { return true; }\n",
        },
        {
          path: "app/consumer.ts",
          source:
            "export function consume(callback: () => boolean): boolean { return callback(); }\n",
        },
        {
          path: "app/main.tsx",
          source: [
            'import { action } from "@solidjs/router";',
            'import { helper } from "./helper";',
            'import { consume } from "./consumer";',
            "export function __karst_inline_server_0(): boolean { return true; }",
            "export const run = action(async (): Promise<boolean> => {",
            '  "use server";',
            "  return consume(helper);",
            "});",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: PINS, effectsAnalysis: true },
    );
    expect(project.serverOperations!.map((row) => row.contract.effects)).toEqual([
      { direct: ["calls app/consumer.ts#consume (exact)"], transitive: [] },
    ]);
  });

  test("publishes an unreferenced use-server route from its retained exact callable closure", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'export async function route(): number { "use server"; return 1; }',
            "export function App() { return <main>client</main>; }",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    const file = project.files[0]!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant:unreferenced-route",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: file.path,
        imports: file.imports,
        serverOperations: project.serverOperations,
        publication: { versionId: file.module.nf.id, carrierPath: file.path },
      },
    });
    expect(artifact.routes.map((route) => route.path)).toEqual(["app/main.tsx/route"]);
    expect(artifact.serverModules?.["app/main.js"]).toContain("function route");
    expect(artifact.serverModules?.["app/main.js"]).not.toContain("function App");
  });

  test("publishes schema-only server authority without executing client modules", async () => {
    const project = await deriveProject(
      [
        {
          path: "src/schema.ts",
          source:
            'import { collection } from "karst/db";\nconst Task = collection("tasks", { title: { type: "text" } });\n',
        },
        {
          path: "src/App.tsx",
          source:
            'import { createSignal } from "solid-js";\nconst [title, setTitle] = createSignal("client-only");\nexport function App() { return <main>{title()}</main>; }\n',
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    const file = project.files.find((file) => file.path === "src/App.tsx")!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant:schema-only",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: file.path,
        imports: file.imports,
        serverOperations: project.serverOperations,
        publication: { versionId: file.module.nf.id, carrierPath: file.path },
      },
    });
    expect(artifact.routes).toEqual([]);
    expect(Object.keys(artifact.serverModules ?? {})).toEqual([
      "__karst/capabilities/auth.js",
      "__karst/capabilities/db.js",
      "__karst/capabilities/storage.js",
      "__karst/db-schema.js",
      serverInterpreterEnvironmentModulePath("karst/catalog/logic"),
    ]);
    expect(artifact.serverModules?.["__karst/db-schema.js"]).toContain("tasks");
    expect(artifact.serverPackages).toEqual(["drizzle-orm", "karst"]);
    expect(artifact.entities?.map((entity) => entity.name)).toEqual(["tasks"]);
    expect(Object.keys(artifact.serverCollectionFacts?.collections ?? {})).toEqual(["tasks"]);
    expect(artifact.canonicalProject?.files.map((entry) => entry.path)).toEqual(["src/schema.ts"]);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    expect([...selected.operationCatalog.keys()]).toEqual([]);
  });

  test("re-admits a projection whose contributor NF imports an unselected module and side-effect imports its setup", async () => {
    const sources = [
      {
        path: "src/helper.ts",
        source: "export function normalizeTitle(value: string): string { return value.trim(); }\n",
      },
      { path: "src/unrelated.ts", source: "export function unrelated(): number { return 0; }\n" },
      { path: "src/setup.ts", source: "export const boot = { ready: 1 };\n" },
      {
        path: "src/operations.ts",
        source: [
          '"use server";',
          '"use esm";',
          'import "./setup";',
          'import { unrelated } from "./unrelated";',
          'import { normalizeTitle } from "./helper";',
          "export async function addTask(title: string): Promise<boolean> { return normalizeTitle(title).length > 0; }",
          "",
        ].join("\n"),
      },
      {
        path: "src/App.tsx",
        source: [
          'import { action } from "@solidjs/router";',
          'import { addTask } from "./operations";',
          'export const add = action(addTask, "add-task");',
          "export function App(){ return <main>tasks</main>; }",
          "",
        ].join("\n"),
      },
    ];
    const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
    const rows = mergeServerOperationDerivationRostersV1(
      project.serverOperations!,
      project.nativeRouterQueryCallables!,
    );
    const operationFile = project.files.find((file) => file.path === "src/operations.ts")!;
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: "src/App.tsx#App",
      }),
      routerActions: project.nativeRouterActions!,
    });
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant:probe",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: operationFile.path,
        imports: operationFile.imports,
        serverOperations: rows,
        nativeSolidDataOperations,
        publication: { versionId: operationFile.module.nf.id, carrierPath: operationFile.path },
      },
    });
    // The emitted ESM graph evaluates `./setup`, so the projection carries it; the unused
    // `./unrelated` import stays an NF node but selects nothing. Server-host re-admission reads
    // the projection's carried manifest and declarations; it never re-lowers it.
    expect(
      Object.keys(artifact.serverModules ?? {}).filter((path) => path.startsWith("src/")),
    ).toEqual(["src/helper.js", "src/operations.js", "src/setup.js"]);
    expect(artifact.serverModules?.["src/operations.js"]).toContain('import "./setup.js";');
    expect(
      artifact.canonicalProject?.files.map((file) => [
        file.path,
        file.imports.map((row) => row.local),
      ]),
    ).toEqual([
      ["src/helper.ts", []],
      ["src/operations.ts", ["normalizeTitle"]],
      ["src/setup.ts", []],
    ]);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    expect([...selected.operationCatalog.keys()]).toEqual(["src/operations.ts#addTask"]);
  });

  test("retains compiled server-tier callable and collection contributor authority", async () => {
    const sources = [
      {
        path: "src/company.ts",
        source:
          'import { collection } from "karst/db";\nexport const Company = collection("company", { name: { type: "text" } });\n',
      },
      {
        path: "src/schema.ts",
        source: [
          'import { Company as Client } from "./company";',
          'import { collection } from "karst/db";',
          'export const Task = collection("task", { company: { type: "relationship", collection: "company" }, title: { type: "text" } });',
          "",
        ].join("\n"),
      },
      {
        path: "src/helper.ts",
        source: "export function normalizeTitle(value: string): string { return value.trim(); }\n",
      },
      {
        path: "src/operations.ts",
        source: [
          '"use server";',
          '"use esm";',
          'import { create } from "karst/db";',
          'import { Task } from "./schema";',
          'import { normalizeTitle } from "./helper";',
          "export async function addTask(title: string): Promise<boolean> {",
          "  const normalized = normalizeTitle(title);",
          '  await create({ collection: "task", data: { title: normalized } });',
          "  return normalized.length > 0;",
          "}",
          "",
        ].join("\n"),
      },
      {
        path: "src/App.tsx",
        source: [
          'import { action } from "@solidjs/router";',
          'import { addTask } from "./operations";',
          'export const add = action(addTask, "add-task");',
          "export function App(){ return <main>tasks</main>; }",
          "",
        ].join("\n"),
      },
    ];
    // Analysis on: the admitted contract's effects below are the analysis' own.
    const project = await deriveProject(sources, {
      routing: undefined,
      artifactPins: PINS,
      effectsAnalysis: true,
    });
    const rows = mergeServerOperationDerivationRostersV1(
      project.serverOperations!,
      project.nativeRouterQueryCallables!,
    );
    expect(rows).toHaveLength(1);
    expect(serverOperationContributorPathsV1(rows[0]!)).toEqual([
      "src/helper.ts",
      "src/operations.ts",
    ]);

    const entities = Object.freeze(
      project.files.flatMap((file) => [
        ...projectEntityStatementsAtOwnerV1(project, file.path).values(),
      ]),
    );
    expect(entities.find((entity) => entity.name === "task")?.fields.companyId).toEqual({
      type: { kind: "reference", entity: "company" },
      optional: true,
    });
    const projection = projectServerContributorProjectionV1({
      rows,
      entities,
      callableAnalysis: project.serverCallableAnalysis!,
      serverModules: undefined,
    });
    expect(projection).toMatchObject({
      contributorPaths: ["src/helper.ts", "src/operations.ts"],
      entityPaths: ["src/company.ts", "src/schema.ts"],
    });
    expect(projection!.canonicalProject.files.map((file) => file.path)).toEqual(
      ["src/helper.ts", "src/operations.ts", "src/company.ts", "src/schema.ts"].sort(),
    );

    const operationFile = project.files.find((file) => file.path === "src/operations.ts")!;
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: "src/App.tsx#App",
      }),
      routerActions: project.nativeRouterActions!,
    });
    const artifact = await buildPartitionedVersionArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId: "tenant:compiled-contributor",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: operationFile.path,
        imports: operationFile.imports,
        serverOperations: rows,
        nativeSolidDataOperations,
        publication: {
          versionId: operationFile.module.nf.id,
          carrierPath: operationFile.path,
        },
      },
    });
    expect(artifact.canonicalProject).toEqual(projection!.canonicalProject);
    const beforeOwner = serverOperationClaimOwnerFromArtifactV1(artifact)!;
    const rebound = rebindServerOperationArtifactUiV1(
      artifact,
      artifact.uiArtifact,
      artifact.assets,
    );
    const work = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => work.set(name, (work.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const afterOwner = serverOperationClaimOwnerFromArtifactV1(rebound)!;
      expect(afterOwner.rows[0]).toBe(beforeOwner.rows[0]);
      expect(afterOwner.artifactBytes).toEqual(beforeOwner.artifactBytes);
      expect(work.get("server-host.artifact-piece-encode.bytes") ?? 0).toBe(0);
      expect(work.get("server-host.artifact-blob-hash.bytes") ?? 0).toBe(0);
    } finally {
      delete global.__karstWorkSinkV1;
    }

    expect(artifact.entities?.find((entity) => entity.name === "task")?.fields.companyId).toEqual({
      type: { kind: "reference", entity: "company" },
      optional: true,
    });
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    expect([...selected.operationCatalog.keys()]).toEqual(["src/operations.ts#addTask"]);
    expect(selected.operationCatalog.get("src/operations.ts#addTask")).toMatchObject({
      operationVersion: rows[0]!.operationVersion,
      contract: {
        effects: expect.objectContaining({
          direct: expect.arrayContaining(["writes task.title (exact)"]),
        }),
      },
    });
    const forged = Object.freeze({
      ...artifact,
      entities: Object.freeze(
        artifact.entities?.map((entity) =>
          entity.name !== "task"
            ? entity
            : Object.freeze({
                ...entity,
                fields: Object.freeze({
                  ...entity.fields,
                  companyId: Object.freeze({
                    ...entity.fields.companyId,
                    type: Object.freeze({ kind: "reference" as const, entity: "task" }),
                  }),
                }),
              }),
        ),
      ),
    });
    await expect(
      admitSelectedArtifactForServing({
        artifact: forged,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(forged),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        },
      }),
    ).rejects.toMatchObject({
      failures: [
        expect.objectContaining({ message: expect.stringContaining("serverCollectionFacts") }),
      ],
    });
  });
});
