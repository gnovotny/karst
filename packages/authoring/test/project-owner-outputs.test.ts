/**
 * The owner-output check (`withOwnerOutputsV1` / `checkOwnerOutputsV1`) over real producers: a
 * forged current source identity and a mixed NF/effect selection are refused.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { asReleaseImageId } from "@karst/atlas";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  clientRevisionClaimOwnerV1,
  clientRevisionClaimPartitionV1,
  compileRevisionImage,
  transitionClientRevisionClaimOwnerV1,
} from "../src/client-revision.js";
import {
  buildPartitionedVersionArtifact,
  partitionedArtifactLinkedOwnerSelectionV1,
  BOUNDED_SERVER_NF_PROFILE as PROFILE,
} from "../src/publish.js";
import {
  serverOperationClaimOwnerFromArtifactV1,
  serverOperationProgramIdV1,
} from "../src/server-operation-artifact.js";
import { deriveColdSemanticProject, deriveProject } from "../src/project-derive.js";
import { deriveColdProjectFacts, withOwnerOutputsV1 } from "../src/project-revision-preparer.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";

const E = new TextEncoder();

function context() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    offset: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        {
          revision: 1,
          name: `${kind}-owner-outputs`,
          version: `v${offset}`,
          bytes: E.encode(`${kind}:${offset}`),
        },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    parserCompiler: authority("parser-compiler", 1),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

/**
 * Facts and real producer outputs (client revision, partitioned server publisher) for a project
 * with a native server function; `interpreted` adds an interpreted route, so the publisher
 * selects a linked NF record and its effects.
 */
async function project(interpreted: boolean) {
  const sources = [
    {
      path: "app/caller.ts",
      source: 'export async function caller(): Promise<number> { "use server"; return 7; }',
    },
    { path: "app/main.tsx", source: "export function App() { return <div>owners</div>; }" },
    ...(interpreted
      ? [
          {
            path: "app/route.ts",
            source:
              '"use server"; "use interpreter"; export async function read(): Promise<number> { return 7; }',
          },
        ]
      : []),
  ];
  const { facts } = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: {
        revision: 1,
        files: sources.map(({ path, source }) => ({
          path,
          kind: "module",
          bytes: E.encode(source),
        })),
      },
      assets: { revision: 1, assets: [] },
      derivationContext: context(),
    },
    new AbortController().signal,
  );
  const semantic = await deriveColdSemanticProject(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: {
      programId: serverOperationProgramIdV1(semantic),
      activationId: hashCanonicalId("b3:", E.encode("owner-outputs")),
    },
    effectsAnalysis: true,
  });
  const manifest = await compileRevisionImage({
    project: {
      files: derived.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
      autofixCount: derived.autofixCount,
      rewrites: derived.rewrites,
      classDegrades: [],
    },
    projectId: "owner-outputs",
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
    clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
    ports: {
      publish: async (modules) => ({
        imageId: asReleaseImageId(
          hashCanonicalId(
            "b3:",
            Uint8Array.from(Buffer.concat(modules.map((module) => module.bytes))),
          ),
        ),
      }),
    },
  });
  const client = clientRevisionClaimOwnerV1(manifest);
  const carrier = derived.files.find((file) => file.path === "app/main.tsx");
  if (client === undefined || carrier === undefined || derived.serverOperations === undefined) {
    throw new Error("owner-output fixture producer missing");
  }
  const artifact = await buildPartitionedVersionArtifact({
    project: derived,
    tenantId: "owner-outputs",
    profile: PROFILE,
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      serverOperations: derived.serverOperations,
    },
  });
  const selection = partitionedArtifactLinkedOwnerSelectionV1(artifact);
  const server = serverOperationClaimOwnerFromArtifactV1(artifact);
  if (selection === undefined || server === undefined) {
    throw new Error("owner-output fixture server owner missing");
  }
  return { facts, outputs: { client, server, ...selection, capabilities: null } };
}

describe("owner-output check", () => {
  let native: Awaited<ReturnType<typeof project>>;
  let linked: Awaited<ReturnType<typeof project>>;
  beforeAll(async () => {
    [native, linked] = await Promise.all([project(false), project(true)]);
    // Both fixtures pass the check as produced.
    expect(native.outputs.nf).toBeNull();
    expect(linked.outputs.nf).not.toBeNull();
    withOwnerOutputsV1(native.facts, native.outputs, null);
    withOwnerOutputsV1(linked.facts, linked.outputs, null);
  }, 60_000);

  test("rejects an authenticated client owner carrying a forged current source identity", () => {
    const path = "app/main.tsx";
    const module = clientRevisionClaimPartitionV1(native.outputs.client, path);
    if (module === undefined) throw new Error("client source partition fixture is absent");
    const forged = transitionClientRevisionClaimOwnerV1({
      before: native.outputs.client,
      current: {
        server: { kind: "unchanged" },
        native: { kind: "unchanged" },
        ecosystem: { kind: "unchanged" },
        compiler: { kind: "unchanged" },
      },
      changes: [
        {
          path,
          moduleId: hashCanonicalId("b3:", E.encode("forged-current-source")),
          module,
        },
      ],
    });
    expect(() =>
      withOwnerOutputsV1(native.facts, { ...native.outputs, client: forged }, [path]),
    ).toThrow(/client compiler owner does not match current module app\/main\.tsx/);
  });

  test("rejects mixed NF/effect selections at the runtime boundary", () => {
    expect(() =>
      withOwnerOutputsV1(
        native.facts,
        // @ts-expect-error Mixed selections must also be unrepresentable to typed producers.
        { ...native.outputs, effects: linked.outputs.effects },
        null,
      ),
    ).toThrow(/absent NF/);
    expect(() =>
      withOwnerOutputsV1(
        linked.facts,
        // @ts-expect-error Positive NF requires the matching authentic effect projection.
        { ...linked.outputs, effects: null },
        null,
      ),
    ).toThrow(/effects join/);
  });
});
