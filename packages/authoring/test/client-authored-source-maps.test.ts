import { expect, it } from "vitest";
import { nativeFactsViewV1, normalizeProjectModules, type NormProject } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import { asReleaseImageId, validateRevisionManifest } from "@karst/atlas";
import {
  canonicalEcosystemCandidateIdentity,
  clientOwnerCompilationFactsV1,
  restoreClientCompileJobsV1,
  type EcosystemBundleBuilder,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { originalPositionFor } from "../../client-compiler/src/compile/emit-revision-core";
import {
  clientRevisionClaimOwnerV1,
  clientRevisionClaimPartitionV1,
  clientRevisionCompileUnitsV1,
  clientRevisionSourceMapUpdateV1,
  compileClientRevisionClaimPartitionV1,
  compileRevisionImage,
  emitPreparedRevisionImageV1,
  isAuthenticClientEmittedModuleV1,
  materializeClientRevisionPublicationOwnerV1,
  prepareRevisionImageV1,
  transitionClientRevisionClaimOwnerV1,
  composeClientRevisionUiEmissionV1,
  type ClientRevisionClaimOwnerV1,
} from "../src/client-revision-core";
import { nativeDataEvidenceV1 } from "../src/native-owner-evidence";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { AUTHORED_MAP_SOURCES } from "../../client-compiler/test/authored-source-map-fixture";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture";
import {
  clientTransformPort,
  installClientTransformPort,
} from "../../client-compiler/src/compile/client-transform-port";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const projectId = "daemon-authored-maps";
const unchanged = Object.freeze({ kind: "unchanged" as const });
const current = Object.freeze({
  server: unchanged,
  native: unchanged,
  ecosystem: unchanged,
  compiler: unchanged,
});
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function inputFor(sources = AUTHORED_MAP_SOURCES) {
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: projectId,
    walEpoch: "authored-maps-v1",
    seq: 0,
    projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  });
  const library = await frozenClientLibraryFixture();
  const ecosystem = await frozenEcosystemModuleFixture();
  const builder = Object.assign(async () => ecosystem, { library });
  return { project, roster, builder };
}

async function factsForMaps(sources: typeof AUTHORED_MAP_SOURCES, authoredSourceMaps = true) {
  const { deriveColdProjectFacts } = await import("../src/project-revision-preparer");
  const { resolvedDerivationContextV1, derivationAuthorityV1, DEFAULT_ADMISSION_CONFIGURATION_V1 } =
    await import("../src/project-revision-codecs");
  const encode = (text: string) => new TextEncoder().encode(text);
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "authored-maps-v1", bytes: encode(kind) }],
    });
  const derivationContext = resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr: false,
      ...(authoredSourceMaps ? { authoredSourceMaps: true } : {}),
    },
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: {
          revision: 1,
          files: sources.map((file) => ({
            path: file.path,
            kind: "module",
            bytes: encode(file.source),
          })),
        },
        assets: { revision: 1, assets: [] },
        derivationContext,
      },
      new AbortController().signal,
    )
  ).facts;
}

async function ownerFor(input: Awaited<ReturnType<typeof inputFor>>, compileUiServer = false) {
  const manifest = await compileRevisionImage({
    preferredModule: "src/App.tsx",
    project: input.project,
    authoredSourceMaps: true,
    authoredSiteRoster: input.roster,
    projectId,
    clientEcosystemBuilder: input.builder,
    compileUiServer,
    ports: { publish: async (modules) => ({ imageId: asReleaseImageId(modules[0]!.hash) }) },
  });
  const owner = clientRevisionClaimOwnerV1(manifest);
  if (owner === undefined) throw new Error("compiler claim missing");
  return owner;
}

function rebind(before: ClientRevisionClaimOwnerV1, project: NormProject, path: string) {
  const file = project.files.find((row) => row.path === path);
  if (file === undefined) throw new Error("source file missing");
  return transitionClientRevisionClaimOwnerV1({
    before,
    current: {
      ...current,
      sourceMaps: { kind: "current", value: [clientRevisionSourceMapUpdateV1(before, file)] },
    },
    changes: [],
  });
}

function mappedThrow(
  module: Awaited<ReturnType<typeof materializeClientRevisionPublicationOwnerV1>>["cold"],
) {
  if (module === undefined) throw new Error("this CSR fixture requires a cold module");
  const source = decode(module.bytes);
  const offset = source.indexOf('new Error("authored-map-planted-throw")');
  expect(offset).toBeGreaterThan(0);
  const prefix = source.slice(0, offset).split("\n");
  const original = originalPositionFor(module.map, prefix.length, prefix.at(-1)!.length);
  if (original === undefined) throw new Error("planted throw has no authored mapping");
  return original;
}

it("rebinds retained owners through source-only A/B/C and restores B with current exact maps", async () => {
  const dynamicSources = AUTHORED_MAP_SOURCES.map((file) =>
    file.path.endsWith("App.tsx")
      ? {
          ...file,
          source: file.source.replace(
            "return <main>",
            "const load = () => import('./Card'); void load; return <main>",
          ),
        }
      : file,
  );
  const aInput = await inputFor(dynamicSources);
  const a = await ownerFor(aInput);
  const aPublication = await materializeClientRevisionPublicationOwnerV1(a);
  expect(aPublication.compilerExecutionId).toBe(a.artifactAuthorityId);
  const aBytes = decode(aPublication.cold!.bytes);
  expect(
    aPublication.authoredImportTables
      .flatMap((table) => table.entries)
      .some((entry) => entry.target.kind === "project-namespace"),
  ).toBe(true);
  expect(
    validateRevisionManifest({
      imageId: asReleaseImageId(aPublication.cold!.hash),
      projectId: aInput.roster.head.projectId,
      cold: { url: aPublication.cold!.url, hash: aPublication.cold!.hash },
      library: [{ url: aPublication.library.url, hash: aPublication.library.hash }],
      entry: aPublication.entry,
      ecosystemTouched: aPublication.ecosystemTouched,
      authoredImportTables: aPublication.authoredImportTables,
      projectNamespaces: aPublication.projectNamespaces,
    }),
  ).toEqual([]);
  const bSources = dynamicSources.map((file) =>
    file.path.endsWith("Card.tsx")
      ? { ...file, source: `// source-only B\r\n\r\n${file.source}` }
      : file,
  );
  const bInput = await inputFor(bSources);
  expect(bInput.project.files.map((file) => file.nf.id)).toEqual(
    aInput.project.files.map((file) => file.nf.id),
  );
  const previousPort = clientTransformPort();
  const operations: string[] = [];
  installClientTransformPort({
    run(op, job) {
      operations.push(op);
      return previousPort.run(op, job);
    },
  });
  let bPublication: Awaited<ReturnType<typeof materializeClientRevisionPublicationOwnerV1>>;
  let b: ClientRevisionClaimOwnerV1;
  try {
    b = rebind(a, bInput.project, "src/Card.tsx");
    bPublication = await materializeClientRevisionPublicationOwnerV1(b);
  } finally {
    installClientTransformPort(previousPort);
  }
  expect(operations).toEqual([]);
  expect(clientRevisionClaimPartitionV1(b!, "src/Card.tsx")).toBe(
    clientRevisionClaimPartitionV1(a, "src/Card.tsx"),
  );
  expect(b!.artifactAuthorityId).toBe(a.artifactAuthorityId);
  expect(bPublication!.compilerExecutionId).toBe(aPublication.compilerExecutionId);
  expect(bPublication!.cold!.hash).not.toBe(aPublication.cold!.hash);
  expect(decode(aPublication.cold!.bytes)).toBe(aBytes);
  expect(mappedThrow(bPublication!.cold).line).toBe(mappedThrow(aPublication.cold).line! + 2);
  expect(bPublication!.cold!.sourceMapWarnings).toEqual([]);
  const source = bPublication!.cold!.debugArtifacts!.find(
    (artifact) => artifact.kind === "source" && artifact.url.endsWith("Card.tsx"),
  )!;
  expect(decode(source.bytes)).toBe(bSources[0]!.source);
  source.bytes.fill(0);
  expect(decode(source.bytes)).toBe(bSources[0]!.source);
  expect(isAuthenticClientEmittedModuleV1(bPublication!.cold!)).toBe(true);
  const coldB = await ownerFor(bInput);
  const coldBPublication = await materializeClientRevisionPublicationOwnerV1(coldB);
  expect(coldBPublication.compilerExecutionId).toBe(bPublication!.compilerExecutionId);
  expect(coldBPublication.cold!.hash).toBe(bPublication!.cold!.hash);
  expect([...coldBPublication.deltas].map(([slot, module]) => [slot, module.hash])).toEqual(
    [...bPublication!.deltas].map(([slot, module]) => [slot, module.hash]),
  );

  const prepared = await prepareRevisionImageV1({
    project: bInput.project,
    preferredModule: "src/App.tsx",
    authoredSourceMaps: true,
    authoredSiteRoster: bInput.roster,
    projectId,
  });
  const restoredManifest = await emitPreparedRevisionImageV1(prepared, {
    clientEcosystemBuilder: bInput.builder,
    restoredCompileJobs: restoreClientCompileJobsV1(clientRevisionCompileUnitsV1(b!)),
    acceptedClientHash: bPublication!.compilerExecutionId,
    ports: { publish: async (modules) => ({ imageId: asReleaseImageId(modules[0]!.hash) }) },
  });
  const restored = clientRevisionClaimOwnerV1(restoredManifest)!;
  const restoredPublication = await materializeClientRevisionPublicationOwnerV1(restored);
  expect(restoredPublication.cold!.hash).toBe(bPublication!.cold!.hash);
  expect(restoredPublication.compilerExecutionId).toBe(bPublication!.compilerExecutionId);
  const cInput = await inputFor(
    bSources.map((file) =>
      file.path.endsWith("Card.tsx")
        ? { ...file, source: `// source-only C\r\n${file.source}` }
        : file,
    ),
  );
  const c = rebind(b!, cInput.project, "src/Card.tsx");
  const cPublication = await materializeClientRevisionPublicationOwnerV1(c);
  expect(cPublication.compilerExecutionId).toBe(bPublication!.compilerExecutionId);
  expect(cPublication.cold!.hash).not.toBe(bPublication!.cold!.hash);
  expect(mappedThrow(cPublication.cold).line).toBe(mappedThrow(bPublication!.cold).line! + 1);
  expect((await materializeClientRevisionPublicationOwnerV1(b!)).cold!.hash).toBe(
    bPublication!.cold!.hash,
  );
});

it("retains typed debug warnings without blocking an authenticated publication", async () => {
  const input = await inputFor();
  const owner = await ownerFor(input);
  const missing = transitionClientRevisionClaimOwnerV1({
    before: owner,
    changes: [],
    current: {
      ...current,
      sourceMaps: { kind: "current", value: [{ path: "src/Card.tsx", sourceOrigins: new Map() }] },
    },
  });
  const publication = await materializeClientRevisionPublicationOwnerV1(missing);
  expect(isAuthenticClientEmittedModuleV1(publication.cold!)).toBe(true);
  expect(publication.sourceMapWarnings).toContainEqual(
    expect.objectContaining({
      code: "KST_CLIENT_SOURCE_MAP_PARTIAL",
      severity: "warning",
      repair: expect.objectContaining({ id: "report-system-fault" }),
    }),
  );
});

it("binds projected SSR client islands and exposes their exact debug artifact supplier", async () => {
  const input = await inputFor();
  const owner = await ownerFor(input, true);
  const publication = await materializeClientRevisionPublicationOwnerV1(owner);
  expect(publication.uiBrowserModules).toBeUndefined();
  const ui = await composeClientRevisionUiEmissionV1(owner, {
    sourceRoster: input.roster,
    runtimeSpecifier: "./runtime.js",
    clientDeclarationSlots: ["src/Card.tsx#Card"],
    serverOwnedDeclarationSlots: ["src/App.tsx#App"],
  });
  expect(ui.browser.cold!.debugArtifacts?.some((artifact) => artifact.kind === "source-map")).toBe(
    true,
  );
  expect(
    ui.browser
      .cold!.debugArtifacts?.filter((artifact) => artifact.kind === "source")
      .map((artifact) => artifact.url.endsWith("Card.tsx")),
  ).toEqual([true]);
  expect(publication.uiBrowserModules?.map((module) => module.hash)).toContain(
    ui.browser.cold!.hash,
  );
  expect(publication.uiBrowserModules?.every(isAuthenticClientEmittedModuleV1)).toBe(true);
  expect(mappedThrow(ui.browser.cold).line).toBe(6);
});

it("refreshes source-only maps through the real bounded owner provider", async () => {
  const { createProjectOwnerProviderV1 } = await import("../src/project-owner-provider");
  const { BOUNDED_SERVER_NF_PROFILE } = await import("../src/publish");
  const { clientEcosystemBuilderFixture } = await import("./fixtures");
  const encode = (text: string) => new TextEncoder().encode(text);
  const aFacts = await factsForMaps(AUTHORED_MAP_SOURCES);
  const bSources = AUTHORED_MAP_SOURCES.map((file) =>
    file.path.endsWith("Card.tsx")
      ? { ...file, source: `// provider-only B\r\n${file.source}` }
      : file,
  );
  const bFacts = await factsForMaps(bSources);
  const base = await clientEcosystemBuilderFixture();
  const candidateFor: NonNullable<EcosystemBundleBuilder["candidateFor"]> = (options, module) =>
    canonicalEcosystemCandidateIdentity({
      revision: 1,
      ecosystemCandidateDigest: hashCanonicalId(
        "b3:",
        encode(JSON.stringify([options, module.hash])),
      ),
      installedGraphIdentity: `b3:${"a".repeat(32)}`,
      sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
      baseClientLibraryHash: options.libraryHash,
      ecosystemModuleHash: module.hash,
      ecosystemModuleUrl: module.url,
    });
  const builder = Object.assign((options: Parameters<EcosystemBundleBuilder>[0]) => base(options), {
    library: base.library,
    candidateFor,
  });
  const provider = createProjectOwnerProviderV1({
    projectId,
    tenantId: projectId,
    activationId: hashCanonicalId("b3:", encode("authored-maps-provider")),
    linkedProfile: BOUNDED_SERVER_NF_PROFILE,
    preferredModule: "src/App.tsx",
    clientEcosystemBuilder: builder,
    sourceRosterHead: (id) => ({
      sessionId: projectId,
      walEpoch: "authored-maps-v1",
      seq: 0,
      projectId: id,
    }),
    clientPorts: { publish: async (modules) => ({ imageId: asReleaseImageId(modules[0]!.hash) }) },
  });
  const signal = new AbortController().signal;
  const preparedA = await provider.prepare(aFacts, signal);
  if (preparedA.kind !== "prepared") throw new Error("opening owner preparation failed");
  const emittedA = await provider.emit(aFacts, preparedA.prepared, signal);
  if (emittedA.kind !== "prepared") throw new Error("opening owner emission failed");
  const aPublication = await materializeClientRevisionPublicationOwnerV1(emittedA.owners.client);
  const events: string[] = [];
  const preparedB = await provider.prepareAffected!(
    {
      beforeFacts: aFacts,
      before: emittedA.owners,
      prospective: bFacts,
      affectedPaths: [],
      currentEntryChanged: false,
      currentCompilerFacts: [],
      observe: (event) => events.push(event.kind),
    },
    signal,
  );
  if (preparedB.kind !== "prepared") throw new Error("source-only preparation failed");
  const emittedB = await provider.emit(bFacts, preparedB.prepared, signal, (event) =>
    events.push(event.kind),
  );
  if (emittedB.kind !== "prepared") throw new Error("source-only emission failed");
  const bPublication = await materializeClientRevisionPublicationOwnerV1(emittedB.owners.client);
  expect(bPublication.compilerExecutionId).toBe(aPublication.compilerExecutionId);
  expect(events).not.toContain("producer-compile");
  expect(events).not.toContain("producer-emit");
  expect(emittedB.owners.client.artifactAuthorityId).toBe(
    emittedA.owners.client.artifactAuthorityId,
  );
  expect(bPublication.cold!.hash).not.toBe(aPublication.cold!.hash);
  expect(mappedThrow(bPublication.cold).line).toBe(mappedThrow(aPublication.cold).line + 1);
});

it("uses B's current source binding as the predecessor of the next executable C owner", async () => {
  const aInput = await inputFor();
  const a = await ownerFor(aInput);
  const bSources = AUTHORED_MAP_SOURCES.map((file) =>
    file.path.endsWith("Card.tsx")
      ? { ...file, source: `// predecessor B\r\n${file.source}` }
      : file,
  );
  const bInput = await inputFor(bSources);
  const b = rebind(a, bInput.project, "src/Card.tsx");
  const bPublication = await materializeClientRevisionPublicationOwnerV1(b);
  const cSources = bSources.map((file) =>
    file.path.endsWith("Card.tsx")
      ? {
          ...file,
          source: file.source.replace("<article>", "<aside>").replace("</article>", "</aside>"),
        }
      : file,
  );
  const cInput = await inputFor(cSources);
  const file = cInput.project.files.find((row) => row.path === "src/Card.tsx")!;
  const cView = nativeFactsViewV1({
    files: cInput.project.files.map((row) => ({ path: row.path, module: { nf: row.nf } })),
  });
  const module = await compileClientRevisionClaimPartitionV1({
    before: b,
    file,
    generatedOwners: "unchanged",
    entryOwner: "unchanged",
    authoredSiteRoster: cInput.roster,
    currentCompilerFacts: {
      ownerProject: { ...cInput.project, files: [file] },
      verificationProject: cInput.project,
      ownerCompilation: clientOwnerCompilationFactsV1({
        entry: b.entry,
        owner: file,
        resolvedTargets: [],
      }),
      admittedEntityNames: [],
      sources: cSources,
      nativeEvidence: nativeDataEvidenceV1(
        cView,
        cSources.map((row) => row.path),
      ),
      view: cView,
    },
  });
  const c = transitionClientRevisionClaimOwnerV1({
    before: b,
    current,
    changes: [{ path: file.path, moduleId: file.nf.id as `b3:${string}`, module }],
  });
  const cPublication = await materializeClientRevisionPublicationOwnerV1(c);
  const coldC = await ownerFor(cInput);
  const coldCPublication = await materializeClientRevisionPublicationOwnerV1(coldC);
  expect(cPublication.cold!.hash).toBe(coldCPublication.cold!.hash);
  expect(cPublication.compilerExecutionId).not.toBe(bPublication.compilerExecutionId);
  expect(cPublication.compilerExecutionId).toBe(coldCPublication.compilerExecutionId);
  expect(cPublication.cold!.sourceMapWarnings).toEqual([]);
  expect(
    cPublication
      .cold!.debugArtifacts?.filter((artifact) => artifact.kind === "source")
      .map((artifact) => decode(artifact.bytes)),
  ).toContain(cSources[0]!.source);
  expect((await materializeClientRevisionPublicationOwnerV1(b)).cold!.hash).toBe(
    bPublication.cold!.hash,
  );
  const sharedSource = cPublication.cold!.debugArtifacts?.find(
    (artifact) => artifact.kind === "source" && artifact.url.endsWith("Card.tsx"),
  );
  const deltaSource = cPublication.deltas
    .get("src/Card.tsx#Card")
    ?.debugArtifacts?.find((artifact) => artifact.url === sharedSource?.url);
  expect(deltaSource).toBe(sharedSource);
});

it("preserves the complete dynamic namespace across a bounded importer edit and exact restart", async () => {
  const { currentOwnerCompilerFactsV1 } = await import("../src/project-revision-preparer-join");
  const aSources = AUTHORED_MAP_SOURCES.map((file) =>
    file.path.endsWith("Card.tsx")
      ? {
          ...file,
          source: `${file.source}\nexport function Other() { return <aside>other</aside>; }\n`,
        }
      : {
          ...file,
          source: file.source.replace(
            "return <main>",
            "const load = () => import('./Card'); void load; return <main>",
          ),
        },
  );
  const a = await ownerFor(await inputFor(aSources));
  const bSources = aSources.map((file) =>
    file.path.endsWith("App.tsx")
      ? { ...file, source: file.source.replace("'source-map'", "'semantic-successor'") }
      : file,
  );
  const bInput = await inputFor(bSources);
  const compilerFacts = currentOwnerCompilerFactsV1(
    await factsForMaps(bSources),
    ["src/App.tsx"],
    a.entry,
    () => {},
  )[0]!.client!;
  const file = compilerFacts.ownerProject.files[0]!;
  expect(
    compilerFacts.ownerCompilation.resolvedProjectSpecifiers[0]!.exports.map((row) => row.authored),
  ).toEqual(["Card", "Other"]);
  const module = await compileClientRevisionClaimPartitionV1({
    before: a,
    file,
    generatedOwners: "unchanged",
    entryOwner: "unchanged",
    authoredSiteRoster: bInput.roster,
    currentCompilerFacts: compilerFacts,
  });
  const b = transitionClientRevisionClaimOwnerV1({
    before: a,
    current,
    changes: [{ path: file.path, moduleId: file.nf.id as `b3:${string}`, module }],
  });
  const publication = await materializeClientRevisionPublicationOwnerV1(b);
  expect(publication.projectNamespaces[0]!.exports.map((row) => row.authored)).toEqual([
    "Card",
    "Other",
  ]);
  const cold = await ownerFor(bInput);
  expect((await materializeClientRevisionPublicationOwnerV1(cold)).cold!.hash).toBe(
    publication.cold!.hash,
  );
  const prepared = await prepareRevisionImageV1({
    project: bInput.project,
    preferredModule: "src/App.tsx",
    authoredSourceMaps: true,
    authoredSiteRoster: bInput.roster,
    projectId,
  });
  const restoredManifest = await emitPreparedRevisionImageV1(prepared, {
    clientEcosystemBuilder: bInput.builder,
    restoredCompileJobs: restoreClientCompileJobsV1(clientRevisionCompileUnitsV1(b)),
    acceptedClientHash: publication.compilerExecutionId,
    ports: { publish: async (modules) => ({ imageId: asReleaseImageId(modules[0]!.hash) }) },
  });
  expect(
    (
      await materializeClientRevisionPublicationOwnerV1(
        clientRevisionClaimOwnerV1(restoredManifest)!,
      )
    ).cold!.hash,
  ).toBe(publication.cold!.hash);
});

it.each([
  { acceptedMode: false, liveMode: true },
  { acceptedMode: true, liveMode: false },
])(
  "reconstructs accepted mode $acceptedMode before successor mode $liveMode",
  async ({ acceptedMode, liveMode }) => {
    const { createProjectOwnerProviderV1 } = await import("../src/project-owner-provider");
    const { BOUNDED_SERVER_NF_PROFILE } = await import("../src/publish");
    const { clientEcosystemBuilderFixture } = await import("./fixtures");
    const { acceptedProjectRevisionV3, acceptedAdmissionProofV3 } =
      await import("../src/project-revision-codecs");
    const { acceptedProjectRevisionIdV2 } = await import("@karst/atlas");
    const encode = (text: string) => new TextEncoder().encode(text);
    const id = <P extends string>(prefix: P, label: string): `${P}${string}` =>
      hashCanonicalId(prefix, encode(label));
    const savedFacts = await factsForMaps(AUTHORED_MAP_SOURCES, acceptedMode);
    const liveFacts = await factsForMaps(AUTHORED_MAP_SOURCES, liveMode);
    const head = {
      sessionId: projectId,
      walEpoch: "authored-maps-v1",
      seq: 0,
      projectId: savedFacts.normalized.revision.normalizedProjectRevisionId,
    };
    const base = await clientEcosystemBuilderFixture();
    const candidateFor: NonNullable<EcosystemBundleBuilder["candidateFor"]> = (options, module) =>
      canonicalEcosystemCandidateIdentity({
        revision: 1,
        ecosystemCandidateDigest: id("b3:", JSON.stringify([options, module.hash])),
        installedGraphIdentity: `b3:${"a".repeat(32)}`,
        sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
        baseClientLibraryHash: options.libraryHash,
        ecosystemModuleHash: module.hash,
        ecosystemModuleUrl: module.url,
      });
    const builder = Object.assign(
      (options: Parameters<EcosystemBundleBuilder>[0]) => base(options),
      { library: base.library, candidateFor },
    );
    const options = {
      projectId,
      tenantId: projectId,
      activationId: id("b3:", "map-mode-provider"),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      preferredModule: "src/App.tsx",
      clientEcosystemBuilder: builder,
      sourceRosterHead: (project: typeof head.projectId) => ({ ...head, projectId: project }),
      clientPorts: {
        publish: async (
          modules: Parameters<Parameters<typeof compileRevisionImage>[0]["ports"]["publish"]>[0],
        ) => ({ imageId: asReleaseImageId(modules[0]!.hash) }),
      },
    };
    // The callback represents the already verified delivery sidecars.
    const openingProvider = createProjectOwnerProviderV1({
      ...options,
      acceptedDelivery: async () => ({
        uiArtifact: false,
        helmRoot: false,
        authoredSourceMaps: acceptedMode,
      }),
    });
    const sourceManifestId = id("sm1_b3:", "source");
    const projectAssetManifestId = id("pam1_b3:", "assets");
    const acceptedRevisionId = acceptedProjectRevisionIdV2({
      head,
      sourceManifestId,
      projectAssetManifestId,
      normalizedProjectRevisionId: head.projectId,
    });
    const accepted = acceptedProjectRevisionV3({
      revision: 3,
      head,
      admissionConfiguration: savedFacts.admissionConfiguration,
      sourceManifestId,
      projectAssetManifestId,
      acceptedRevisionId,
      normalizedProjectRevisionId: head.projectId,
      derivedManifestId: savedFacts.normalized.manifest.manifestId,
      derivationAuthority: {
        kind: "derivation-context",
        derivationContextId: savedFacts.derivationContextId,
      },
      admission: acceptedAdmissionProofV3({
        revision: 3,
        preparedRevisionId: id("prep3_b3:", "prepared"),
        assessment: {
          kind: "admission-assessment",
          admissionAssessmentId: id("aa2_b3:", "assessment"),
        },
      }),
      authoredSites: {
        rosterId: deriveAuthenticatedAuthoredSiteRoster(savedFacts.derived, head).rosterId,
        lineageWitnessIds: [],
      },
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    });
    const signal = new AbortController().signal;
    const prepare = await openingProvider.prepareAccepted(
      savedFacts,
      head,
      signal,
      undefined,
      accepted,
    );
    if (prepare.kind !== "prepared") throw new Error(`accepted preparation ${prepare.kind}`);
    const opening = await openingProvider.emit(savedFacts, prepare.prepared, signal);
    if (opening.kind !== "prepared") throw new Error(`accepted emission ${opening.kind}`);
    const saved = await materializeClientRevisionPublicationOwnerV1(opening.owners.client);
    expect(saved.cold!.map.byteLength > 0).toBe(acceptedMode);
    const restartedProvider = createProjectOwnerProviderV1({
      ...options,
      acceptedDelivery: async () => ({
        uiArtifact: false,
        helmRoot: false,
        authoredSourceMaps: acceptedMode,
        clientHash: saved.compilerExecutionId,
      }),
    });
    const recovery = await restartedProvider.prepareAccepted(
      savedFacts,
      head,
      signal,
      undefined,
      accepted,
    );
    if (recovery.kind !== "prepared") throw new Error(`recovery preparation ${recovery.kind}`);
    const restored = await restartedProvider.emit(
      savedFacts,
      recovery.prepared,
      signal,
      undefined,
      {
        compileJobs: restoreClientCompileJobsV1(
          clientRevisionCompileUnitsV1(opening.owners.client),
        ),
      },
    );
    if (restored.kind !== "prepared") throw new Error(`recovery emission ${restored.kind}`);
    const recovered = await materializeClientRevisionPublicationOwnerV1(restored.owners.client);
    expect(recovered.cold!.hash).toBe(saved.cold!.hash);
    expect(recovered.cold!.bytes).toEqual(saved.cold!.bytes);
    expect(recovered.cold!.map).toEqual(saved.cold!.map);
    expect(accepted.admissionConfiguration.authoredSourceMaps === true).toBe(acceptedMode);
    const next = await restartedProvider.prepareAffected!(
      {
        beforeFacts: savedFacts,
        before: restored.owners,
        prospective: liveFacts,
        affectedPaths: [],
        currentEntryChanged: false,
        currentCompilerFacts: [],
        observe: () => {},
      },
      signal,
    );
    if (next.kind !== "prepared") throw new Error(`successor preparation ${next.kind}`);
    const successor = await restartedProvider.emit(liveFacts, next.prepared, signal);
    if (successor.kind !== "prepared") throw new Error(`successor emission ${successor.kind}`);
    const published = await materializeClientRevisionPublicationOwnerV1(successor.owners.client);
    expect(published.cold!.map.byteLength > 0).toBe(liveMode);
    expect(published.cold!.hash).not.toBe(saved.cold!.hash);
    expect(published.compilerExecutionId).toBe(recovered.compilerExecutionId);
    expect(
      (await materializeClientRevisionPublicationOwnerV1(restored.owners.client)).cold!.hash,
    ).toBe(saved.cold!.hash);
    // Formatting alone cannot invoke provenance rebinding or change a disabled artifact.
    if (!liveMode) {
      const formattedFacts = await factsForMaps(
        AUTHORED_MAP_SOURCES.map((file) => ({ ...file, source: `// moved\n${file.source}` })),
        false,
      );
      const events: string[] = [];
      const formatted = await restartedProvider.prepareAffected!(
        {
          beforeFacts: liveFacts,
          before: successor.owners,
          prospective: formattedFacts,
          affectedPaths: [],
          currentEntryChanged: false,
          currentCompilerFacts: [],
          observe: (event) => events.push(event.kind),
        },
        signal,
      );
      if (formatted.kind !== "prepared") throw new Error(`format preparation ${formatted.kind}`);
      const emitted = await restartedProvider.emit(
        formattedFacts,
        formatted.prepared,
        signal,
        (event) => events.push(event.kind),
      );
      if (emitted.kind !== "prepared") throw new Error(`format emission ${emitted.kind}`);
      expect(emitted.owners.client).toBe(successor.owners.client);
      expect(
        (await materializeClientRevisionPublicationOwnerV1(emitted.owners.client)).cold!.hash,
      ).toBe(published.cold!.hash);
      expect(events).not.toContain("producer-compile");
      expect(events).not.toContain("producer-emit");
    }
  },
);
