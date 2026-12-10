import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpus, platform, totalmem } from "node:os";
import { readFileSync } from "node:fs";

import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import { acceptedProjectRevisionIdV2 } from "@karst/atlas";

import type { PreparationRequest } from "../src/project-authoring-input.js";
import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
  type ColdPreparationAttempt,
  type DerivationWorkReport,
} from "../src/project-revision-preparer.js";
import type { CompleteCanonicalProjectAssetsV1 } from "../src/project-preparation-foundation.js";
import type { ResolvedDerivationContextV1 } from "../src/project-revision-values.js";

const E = new TextEncoder();
const D = new TextDecoder();
const command = "pnpm exec tsx packages/authoring/bench/t1-preparation-scaling.ts";
const SIZES = [4, 16, 64] as const;
const assets: CompleteCanonicalProjectAssetsV1 = Object.freeze({
  revision: 1,
  assets: Object.freeze([]),
});

const source = (...files: readonly [string, string][]) =>
  Object.freeze({
    revision: 1 as const,
    files: Object.freeze(
      files.map(([path, text]) =>
        Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
      ),
    ),
  });

function context(seed = 1): ResolvedDerivationContextV1 {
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
          name: `${kind}-t1-fixture`,
          version: `v${seed + offset}`,
          bytes: E.encode(`${kind}:${seed + offset}`),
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

function fixture(size: number) {
  const files: [string, string][] = [
    ["app/dep.ts", "export const value = 1;\n"],
    ["app/private.ts", "export const privateValue = 7;\n"],
  ];
  for (let index = 0; files.length < size; index += 1) {
    const name = `unit-${String(index).padStart(3, "0")}`;
    files.push([
      `app/${name}.ts`,
      `import { value } from "./dep";\nexport const ${name.replace("-", "_")} = value + ${index};\n`,
    ]);
  }
  return source(...files.sort(([left], [right]) => left.localeCompare(right)));
}

async function materialFromSource(
  projectSource: ColdAcceptedMaterial["source"],
  seq: number,
): Promise<ColdAcceptedMaterial> {
  const derivationContext = context();
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: projectSource,
      assets,
      derivationContext,
    },
    new AbortController().signal,
  );
  const head = Object.freeze({
    sessionId: "t1-session",
    walEpoch: "t1-wal",
    seq,
    projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
  });
  const endpoint = {
    head,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: result.facts.normalized.revision.normalizedProjectRevisionId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2(endpoint);
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: derivationContext.admissionConfiguration,
    acceptedRevisionId,
    head,
    sourceManifestId: endpoint.sourceManifestId,
    projectAssetManifestId: endpoint.projectAssetManifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: endpoint.normalizedProjectRevisionId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: derivationContext.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: hashCanonicalId("prep3_b3:", E.encode(`t1:${seq}`)),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: hashCanonicalId("aa2_b3:", E.encode(`t1:${seq}`)),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: {
      rosterId: hashCanonicalId("b3:", E.encode(`t1-roster:${seq}`)),
      lineageWitnessIds: [],
    },
  });
  return Object.freeze({
    accepted,
    source: result.facts.source.source,
    assets: result.facts.assets.complete,
    normalized: result.facts.normalized,
  });
}

function mutableProvider(
  initial: ColdAcceptedMaterial | null,
): ColdFactProvider & { set(value: ColdAcceptedMaterial): void } {
  let current = initial;
  return {
    readCatalogRecords: () => new Map(),
    accepted: () => current?.accepted ?? null,
    async loadAccepted(selector) {
      const expected =
        selector.kind === "accepted-revision"
          ? selector.accepted.acceptedRevisionId
          : selector.endpoint.acceptedRevisionId;
      return current !== null && current.accepted.acceptedRevisionId === expected
        ? { kind: "loaded", material: current }
        : { kind: "missing" };
    },
    set(value) {
      current = value;
    },
  };
}

async function editRequest(
  accepted: ColdAcceptedMaterial,
  path: string,
  next: string,
): Promise<PreparationRequest> {
  const prior = accepted.source.files.find((file) => file.path === path);
  if (prior === undefined) throw new Error(`fixture path missing: ${path}`);
  return {
    kind: "project-source",
    change: {
      kind: "source-change",
      version: 1,
      basis: {
        revision: 3,
        accepted: {
          acceptedRevisionId: accepted.accepted.acceptedRevisionId,
          acceptedRecordId: accepted.accepted.acceptedRecordId,
        },
        head: accepted.accepted.head,
        derivationContextId: context().id,
      },
      changes: [
        {
          operation: "replace-source-unit",
          path,
          expectedContentHash: await sourceContentHash(prior.bytes),
          source: E.encode(next),
        },
      ],
    },
    derivationContext: context(),
  } as unknown as PreparationRequest;
}

function compactWork(work: DerivationWorkReport): Record<string, unknown> {
  return {
    mode: work.mode,
    ...(work.mode === "cold" ? { coldReason: work.coldReason } : {}),
    phaseDurationsMs: work.phaseDurationsMs,
    changedSourceUnits: work.changedSourceUnits,
    parsedSourceUnits: work.parsedSourceUnits,
    affectedSourceUnits: work.affectedSourceUnits,
    affectedSubjects: work.affectedSubjects,
    reusedFactCount: work.reusedFactCount,
    wholeProjectAffected: work.wholeProjectAffected,
    contentProjection: {
      sourceUnitsEnumerated: work.contentProjection.sourceUnitsEnumerated,
      sourceUnitsCompared: work.contentProjection.sourceUnitsCompared,
      sourceUnitsHashed: work.contentProjection.sourceUnitsHashed,
      sourceTreeNodesRead: work.contentProjection.sourceTreeNodesRead,
      sourceTreeNodesWritten: work.contentProjection.sourceTreeNodesWritten,
      contentIndexUnitsRead: work.contentProjection.contentIndexUnitsRead,
      contentIndexNodesRead: work.contentProjection.contentIndexNodesRead,
      contentIndexNodesWritten: work.contentProjection.contentIndexNodesWritten,
    },
    resolution: {
      resolutionLookups: work.resolution.resolutionLookups,
      reverseEdgesRead: work.resolution.reverseEdgesRead,
      resolutionQueriesRead: work.resolution.resolutionQueriesRead,
      resolutionTreeNodesRead: work.resolution.resolutionTreeNodesRead,
      resolutionFactHashes: work.resolution.resolutionFactHashes,
      resolutionParseUnits: work.resolution.resolutionParseUnits,
    },
    semanticInventories: work.semanticInventories,
  };
}

function expectedSource(initial: ColdAcceptedMaterial, path: string, next: string) {
  return source(
    ...initial.source.files.map(
      (file) => [file.path, file.path === path ? next : D.decode(file.bytes)] as [string, string],
    ),
  );
}

async function prepareChecked(
  preparer: ReturnType<typeof createColdProjectRevisionPreparer>,
  request: PreparationRequest,
  expectedNormalizedProjectRevisionId: string,
) {
  const started = process.hrtime.bigint();
  const result = await preparer.prepare(request, new AbortController().signal);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
  if (result.kind !== "prepared") throw new Error(`prepare returned ${result.kind}`);
  const actual = result.prepared.facts.normalized.revision.normalizedProjectRevisionId;
  if (actual !== expectedNormalizedProjectRevisionId)
    throw new Error("normalized successor identity mismatch");
  return { elapsedMs, result };
}

async function scenario(
  initial: ColdAcceptedMaterial,
  fixtureSource: ColdAcceptedMaterial["source"],
  name: string,
  path: string,
  next: string,
  expectedId: string,
) {
  const freshProvider = mutableProvider(initial);
  const fresh = createColdProjectRevisionPreparer(freshProvider);
  const recoverStarted = process.hrtime.bigint();
  const recovery = await fresh.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: initial.accepted,
      derivationContext: context(),
    },
    "accepted-facts-missing",
    new AbortController().signal,
  );
  const recoveryElapsedMs = Number(process.hrtime.bigint() - recoverStarted) / 1_000_000;
  if (recovery.kind !== "recovered")
    throw new Error(`${name} fresh recovery returned ${recovery.kind}`);
  const freshEdit = await prepareChecked(fresh, await editRequest(initial, path, next), expectedId);

  const retainedProvider = mutableProvider(null);
  const retained = createColdProjectRevisionPreparer(retainedProvider);
  const initStarted = process.hrtime.bigint();
  const opening: ColdPreparationAttempt = await retained.prepare(
    { kind: "project-opening", source: fixtureSource, assets, derivationContext: context() },
    new AbortController().signal,
  );
  const initializationElapsedMs = Number(process.hrtime.bigint() - initStarted) / 1_000_000;
  if (opening.kind !== "prepared")
    throw new Error(`${name} retained opening returned ${opening.kind}`);
  retainedProvider.set(initial);
  retained.retainAccepted(opening.prepared, initial.accepted);
  const retainedEdit = await prepareChecked(
    retained,
    await editRequest(initial, path, next),
    expectedId,
  );
  return {
    name,
    changedPath: path,
    expectedNormalizedProjectRevisionId: expectedId,
    freshRecovery: { elapsedMs: recoveryElapsedMs, work: compactWork(recovery.work) },
    freshFirstEdit: {
      elapsedMs: freshEdit.elapsedMs,
      affectedPaths: freshEdit.result.prepared.facts.impact.affectedPaths,
      unchangedPaths: freshEdit.result.prepared.facts.impact.unchangedPaths,
      work: compactWork(freshEdit.result.work),
    },
    retainedInitialization: { elapsedMs: initializationElapsedMs, work: compactWork(opening.work) },
    retainedFirstEdit: {
      elapsedMs: retainedEdit.elapsedMs,
      affectedPaths: retainedEdit.result.prepared.facts.impact.affectedPaths,
      unchangedPaths: retainedEdit.result.prepared.facts.impact.unchangedPaths,
      work: compactWork(retainedEdit.result.work),
    },
  };
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  const processStarted = process.hrtime.bigint();
  const harnessSha256 = createHash("sha256")
    .update(readFileSync(new URL("./t1-preparation-scaling.ts", import.meta.url)))
    .digest("hex");
  const sizes: Record<string, unknown>[] = [];
  for (const size of SIZES) {
    const fixtureSource = fixture(size);
    const inputDigest = hashCanonicalId(
      "b3:",
      E.encode(
        JSON.stringify(
          fixtureSource.files.map((file) => ({ path: file.path, text: D.decode(file.bytes) })),
        ),
      ),
    );
    const coldStarted = process.hrtime.bigint();
    const cold = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: fixtureSource,
        assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const coldElapsedMs = Number(process.hrtime.bigint() - coldStarted) / 1_000_000;
    const initial = await materialFromSource(fixtureSource, 0);
    const privateNext = "export const privateValue = 8;\n";
    const dependencyNext = "export const value = 2;\n";
    const privateExpected = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: expectedSource(initial, "app/private.ts", privateNext),
        assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const dependencyExpected = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: expectedSource(initial, "app/dep.ts", dependencyNext),
        assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    sizes.push({
      projectSize: size,
      dependencyFanout: size - 2,
      inputDigest,
      initialIdentity: {
        sourceManifestId: initial.accepted.sourceManifestId,
        normalizedProjectRevisionId: initial.accepted.normalizedProjectRevisionId,
        acceptedRevisionId: initial.accepted.acceptedRevisionId,
      },
      coldInitialization: { elapsedMs: coldElapsedMs, work: compactWork(cold.work) },
      scenarios: [
        await scenario(
          initial,
          fixtureSource,
          "private-edit",
          "app/private.ts",
          privateNext,
          privateExpected.facts.normalized.revision.normalizedProjectRevisionId,
        ),
        await scenario(
          initial,
          fixtureSource,
          "dependency-fanout-edit",
          "app/dep.ts",
          dependencyNext,
          dependencyExpected.facts.normalized.revision.normalizedProjectRevisionId,
        ),
      ],
    });
  }
  const usage = process.resourceUsage();
  process.stdout.write(
    `${JSON.stringify({ schema: "karst.t1-preparation-scaling.v1", revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), command, startedAt, harnessSha256, node: process.version, platform: `${platform()} ${process.arch}`, logicalCpus: cpus().length, totalMemoryBytes: totalmem(), exitCode: 0, timingNote: "Bounded source-level seam measurements while other agents may be active; not installed timing and not a comparative benchmark.", fixtureModel: "synthetic accepted revision with empty claim indexes; semantic preparer seam only, not full admission", sizes, elapsedWallMs: Number(process.hrtime.bigint() - processStarted) / 1_000_000, resourceUsage: { userCPUTimeUs: usage.userCPUTime, systemCPUTimeUs: usage.systemCPUTime, rssBytes: process.memoryUsage().rss } }, null, 2)}\n`,
  );
}

await main();
