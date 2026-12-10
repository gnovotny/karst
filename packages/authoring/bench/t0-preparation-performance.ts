import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, platform, totalmem } from "node:os";

import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import { acceptedProjectCorrespondence, acceptedProjectRevisionIdV2 } from "@karst/atlas";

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
  type DerivationWorkReport,
} from "../src/project-revision-preparer.js";
import type { CompleteCanonicalProjectAssetsV1 } from "../src/project-preparation-foundation.js";
import type { ResolvedDerivationContextV1 } from "../src/project-revision-values.js";

const E = new TextEncoder();
const D = new TextDecoder();
const command = "pnpm exec tsx packages/authoring/bench/t0-preparation-performance.ts";

const source = (...files: readonly [string, string][]) =>
  Object.freeze({
    revision: 1 as const,
    files: Object.freeze(
      files.map(([path, text]) =>
        Object.freeze({
          path,
          kind: "module" as const,
          bytes: E.encode(text),
        }),
      ),
    ),
  });

const assets: CompleteCanonicalProjectAssetsV1 = Object.freeze({
  revision: 1,
  assets: Object.freeze([]),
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
          name: `${kind}-t0-fixture`,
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

async function materialFromSource(
  projectSource: ColdAcceptedMaterial["source"],
  seq: number,
  prior?: ColdAcceptedMaterial,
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
    sessionId: "t0-session",
    walEpoch: "t0-wal",
    seq,
    projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
  });
  const endpointInput = {
    head,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: result.facts.normalized.revision.normalizedProjectRevisionId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2(endpointInput);
  const correspondence =
    prior === undefined
      ? undefined
      : acceptedProjectCorrespondence({
          fromHead: prior.accepted.head,
          toHead: head,
          previousRosterId: prior.accepted.authoredSites.rosterId,
          nextRosterId: hashCanonicalId("b3:", E.encode(`t0-roster:${seq}`)),
          declarations: Object.freeze([]),
          authoredSites: Object.freeze([]),
        });
  const rosterId =
    correspondence?.nextRosterId ?? hashCanonicalId("b3:", E.encode(`t0-roster:${seq}`));
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: derivationContext.admissionConfiguration,
    acceptedRevisionId,
    head,
    sourceManifestId: endpointInput.sourceManifestId,
    projectAssetManifestId: endpointInput.projectAssetManifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: endpointInput.normalizedProjectRevisionId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: derivationContext.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: hashCanonicalId("prep3_b3:", E.encode(`t0:${seq}`)),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: hashCanonicalId("aa2_b3:", E.encode(`t0:${seq}`)),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: {
      rosterId,
      lineageWitnessIds: [],
      ...(correspondence === undefined
        ? {}
        : { correspondenceId: correspondence.correspondenceId }),
    },
  });
  return Object.freeze({
    accepted,
    source: result.facts.source.source,
    assets: result.facts.assets.complete,
    normalized: result.facts.normalized,
    ...(correspondence === undefined ? {} : { correspondence }),
  });
}

function provider(current: ColdAcceptedMaterial): ColdFactProvider {
  return {
    readCatalogRecords: () => new Map(),
    accepted: () => current.accepted,
    async loadAccepted(selector) {
      const expected =
        selector.kind === "accepted-revision"
          ? selector.accepted.acceptedRevisionId
          : selector.endpoint.acceptedRevisionId;
      return expected === current.accepted.acceptedRevisionId
        ? { kind: "loaded", material: current }
        : { kind: "missing" };
    },
  };
}

function recoveryBasis(value: ColdAcceptedMaterial) {
  return {
    kind: "accepted-revision" as const,
    acceptedRevision: value.accepted,
    derivationContext: context(),
  };
}

async function replaceSourceRequest(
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
    contentProjection: {
      sourceViewReads: work.contentProjection.sourceViewReads,
      sourceViewRowsRead: work.contentProjection.sourceViewRowsRead,
      sourceViewIndexReads: work.contentProjection.sourceViewIndexReads,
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
      candidateDomainReads: work.resolution.candidateDomainReads,
      candidateDomainWrites: work.resolution.candidateDomainWrites,
      reverseEdgesRead: work.resolution.reverseEdgesRead,
      reverseEdgesWritten: work.resolution.reverseEdgesWritten,
      resolutionEdgesReused: work.resolution.resolutionEdgesReused,
      resolutionTreeNodesRead: work.resolution.resolutionTreeNodesRead,
      resolutionTreeNodesWritten: work.resolution.resolutionTreeNodesWritten,
      resolutionQueriesRead: work.resolution.resolutionQueriesRead,
      resolutionQueriesWritten: work.resolution.resolutionQueriesWritten,
      resolutionQueryRosterReads: work.resolution.resolutionQueryRosterReads,
      resolutionQueryRosterWrites: work.resolution.resolutionQueryRosterWrites,
      resolutionEdgeRosterReads: work.resolution.resolutionEdgeRosterReads,
      resolutionEdgeRosterWrites: work.resolution.resolutionEdgeRosterWrites,
      resolutionTargetHashes: work.resolution.resolutionTargetHashes,
      resolutionFactHashes: work.resolution.resolutionFactHashes,
      resolutionParseUnits: work.resolution.resolutionParseUnits,
      resolutionNormalizeUnits: work.resolution.resolutionNormalizeUnits,
    },
    changedSourceUnits: work.changedSourceUnits,
    changedAssetUnits: work.changedAssetUnits,
    parsedSourceUnits: work.parsedSourceUnits,
    affectedSourceUnits: work.affectedSourceUnits,
    normalizedLeavesWritten: work.normalizedLeavesWritten,
    normalizedTreeNodesWritten: work.normalizedTreeNodesWritten,
    declarationSummaryUnits: work.declarationSummaryUnits,
    correspondenceInventoryUnitsScanned: work.correspondenceInventoryUnitsScanned,
    affectedSubjects: work.affectedSubjects,
    reusedFactCount: work.reusedFactCount,
    candidateSourceUnitsScanned: work.candidateSourceUnitsScanned,
    candidateAdditions: work.candidateAdditions,
    wholeProjectAffected: work.wholeProjectAffected,
    semanticInventories: work.semanticInventories,
  };
}

async function scenario(
  initial: ColdAcceptedMaterial,
  name: string,
  path: string,
  next: string,
): Promise<Record<string, unknown>> {
  // This independent cold oracle is a correctness control, not part of the
  // recovery/edit timing. It catches a prepared successor with a wrong
  // normalized identity.
  const expectedSource = source(
    ...initial.source.files.map(
      (file) =>
        [file.path, file.path === path ? `${next}` : D.decode(file.bytes)] as [string, string],
    ),
  );
  const expected = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: expectedSource,
      assets,
      derivationContext: context(),
    },
    new AbortController().signal,
  );
  const expectedNormalizedProjectRevisionId =
    expected.facts.normalized.revision.normalizedProjectRevisionId;
  const preparer = createColdProjectRevisionPreparer(provider(initial));
  const started = process.hrtime.bigint();
  const recoveryStarted = process.hrtime.bigint();
  const recovered = await preparer.recover(
    recoveryBasis(initial),
    "accepted-facts-missing",
    new AbortController().signal,
  );
  const recoveryElapsedMs = Number(process.hrtime.bigint() - recoveryStarted) / 1_000_000;
  if (recovered.kind !== "recovered") throw new Error(`${name} recovery: ${recovered.kind}`);
  const request = await replaceSourceRequest(initial, path, next);
  const firstEditStarted = process.hrtime.bigint();
  const prepared = await preparer.prepare(request, new AbortController().signal);
  const firstEditElapsedMs = Number(process.hrtime.bigint() - firstEditStarted) / 1_000_000;
  if (prepared.kind !== "prepared") throw new Error(`${name} prepare: ${prepared.kind}`);
  const actualNormalizedProjectRevisionId =
    prepared.prepared.facts.normalized.revision.normalizedProjectRevisionId;
  if (actualNormalizedProjectRevisionId !== expectedNormalizedProjectRevisionId) {
    throw new Error(`${name} normalized successor identity mismatch`);
  }
  return {
    name,
    changedPath: path,
    elapsedMs: Number(process.hrtime.bigint() - started) / 1_000_000,
    recovery: {
      kind: recovered.kind,
      elapsedMs: recoveryElapsedMs,
      work: compactWork(recovered.work),
    },
    firstEdit: {
      kind: prepared.kind,
      mode: prepared.mode,
      elapsedMs: firstEditElapsedMs,
      expectedNormalizedProjectRevisionId,
      actualNormalizedProjectRevisionId,
      affectedPaths: prepared.prepared.facts.impact.affectedPaths,
      unchangedPaths: prepared.prepared.facts.impact.unchangedPaths,
      work: compactWork(prepared.work),
    },
  };
}

function gitRevision(): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  const processStarted = process.hrtime.bigint();
  const harnessSha256 = createHash("sha256")
    .update(readFileSync(new URL("./t0-preparation-performance.ts", import.meta.url)))
    .digest("hex");
  const fixture = source(
    ["app/dep.ts", "export const value = 1;\n"],
    ["app/main.ts", 'import { value } from "./dep";\nexport function answer() { return value; }\n'],
    ["app/stable.ts", "export const stable = 7;\n"],
  );
  const fixtureDigest = hashCanonicalId(
    "b3:",
    E.encode(
      JSON.stringify(
        fixture.files.map((file) => ({ path: file.path, text: D.decode(file.bytes) })),
      ),
    ),
  );
  const coldStarted = process.hrtime.bigint();
  const initialResult = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: fixture,
      assets,
      derivationContext: context(),
    },
    new AbortController().signal,
  );
  const initialColdElapsedMs = Number(process.hrtime.bigint() - coldStarted) / 1_000_000;
  const initial = await materialFromSource(fixture, 0);
  const receipt = {
    schema: "karst.t0-preparation-inventory.v1",
    revision: gitRevision(),
    command,
    startedAt,
    harnessSha256,
    node: process.version,
    platform: `${platform()} ${process.arch}`,
    logicalCpus: cpus().length,
    totalMemoryBytes: totalmem(),
    exitCode: 0,
    timingNote:
      "Wall times are bounded local observations while other agents may be active; they are not comparative performance claims.",
    fixture: {
      inputDigest: fixtureDigest,
      kind: "semantic-preparer-seam",
      admissionModel: "synthetic accepted revision; not a full admitted opening",
      sourcePaths: fixture.files.map((file) => file.path),
      sourceManifestId: initial.accepted.sourceManifestId,
      normalizedProjectRevisionId: initial.accepted.normalizedProjectRevisionId,
      acceptedRevisionId: initial.accepted.acceptedRevisionId,
    },
    initialColdDerivation: {
      elapsedMs: initialColdElapsedMs,
      work: compactWork(initialResult.work),
    },
    scenarios: [
      await scenario(initial, "private-edit", "app/stable.ts", "export const stable = 8;\n"),
      await scenario(initial, "dependency-wide-edit", "app/dep.ts", "export const value = 2;\n"),
    ],
    elapsedWallMs: Number(process.hrtime.bigint() - processStarted) / 1_000_000,
    resourceUsage: {
      userCPUTimeUs: process.resourceUsage().userCPUTime,
      systemCPUTimeUs: process.resourceUsage().systemCPUTime,
      rssBytes: process.memoryUsage().rss,
    },
  };
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
}

await main();
